/**
 * Reads a tip transaction from chain and says whether it paid the jar.
 *
 * What counts:
 *   EVM     native coin: a top-level value transfer to the jar wallet.
 *           tokens: `Transfer` events of an allowlisted token into the jar wallet, minus any
 *           out of it in the same transaction (so smart-wallet tippers and routers work).
 *           A token that emits no event counts only as an exact `transfer(jar, amount)` call.
 *   Solana  top-level System `transfer` to the jar wallet, or `transferChecked` of an
 *           allowlisted mint into the jar wallet's associated token account, capped at what
 *           the account really gained in the transaction.
 *
 * Money that comes in and goes back out in the same transaction (a flash loan through the
 * jar) never counts: totals cannot be inflated without really sending the money.
 */

import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { Connection, ParsedInstruction, PartiallyDecodedInstruction } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";
import { decodeFunctionData, getAddress, keccak256, toBytes, TransactionNotFoundError, TransactionReceiptNotFoundError, type Hex, type PublicClient } from "viem";
import type { Asset } from "./assets.js";
import { CHAINS, type ChainKey, type EvmChainKey } from "./chains.js";
import { ERC20_TRANSFER_ABI } from "./evm.js";

export type TipCheck =
  | { status: "pending"; reason: string }
  | { status: "rejected"; reason: string }
  | { status: "confirmed"; asset: Asset; amount: bigint; from: string; to: string; blockTime: Date | null };

/** Blocks on top of the tip's block before it counts. Rollups confirm through their sequencer. */
export const EVM_CONFIRMATIONS: Record<EvmChainKey, bigint> = {
  ethereum: 3n,
  bnb: 3n,
  base: 1n,
  arbitrum: 1n,
  robinhood: 1n,
};

const EVM_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const SOLANA_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export class TipHashError extends Error {}

const TRANSFER_TOPIC = keccak256(toBytes("Transfer(address,address,uint256)"));
const NOT_A_TIP = { status: "rejected", reason: "This transaction is not a beer for this jar" } as const;
const TWO_COINS = { status: "rejected", reason: "This transaction pays the jar in more than one coin" } as const;

/** Canonical form of a transaction id: EVM lowercase hex, Solana base58 as given. */
export function normalizeTxHash(chain: ChainKey, input: unknown): string {
  const s = typeof input === "string" ? input.trim() : "";
  if (CHAINS[chain].kind === "evm") {
    if (!EVM_HASH_RE.test(s)) throw new TipHashError("That is not a transaction hash");
    return s.toLowerCase();
  }
  if (!SOLANA_SIG_RE.test(s)) throw new TipHashError("That is not a Solana transaction signature");
  return s;
}

type EvmReader = Pick<PublicClient, "getTransaction" | "getTransactionReceipt" | "getBlockNumber" | "getBlock">;

export async function checkEvmTip(args: {
  client: EvmReader;
  chain: EvmChainKey;
  chainId: number;
  hash: string;
  recipient: string;
  /** What the jar accepts on this chain (normally `assetsFor(chain, network)`). */
  assets: Asset[];
  confirmations?: bigint;
}): Promise<TipCheck> {
  const { client, hash } = args;
  const recipient = getAddress(args.recipient);
  const need = args.confirmations ?? EVM_CONFIRMATIONS[args.chain];

  let tx: Awaited<ReturnType<EvmReader["getTransaction"]>>;
  try {
    tx = await client.getTransaction({ hash: hash as Hex });
  } catch (e) {
    if (e instanceof TransactionNotFoundError) return { status: "pending", reason: "Not on chain yet" };
    throw e;
  }
  if (tx.chainId !== undefined && tx.chainId !== args.chainId) return { status: "rejected", reason: "This transaction is on another network" };
  if (tx.blockNumber === null) return { status: "pending", reason: "Waiting to be included in a block" };

  let receipt: Awaited<ReturnType<EvmReader["getTransactionReceipt"]>>;
  try {
    receipt = await client.getTransactionReceipt({ hash: hash as Hex });
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return { status: "pending", reason: "Waiting to be included in a block" };
    throw e;
  }
  if (receipt.status !== "success") return { status: "rejected", reason: "The transaction failed on chain" };

  const latest = await client.getBlockNumber({ cacheTime: 0 }); // viem caches it for 4 s by default
  if (latest - receipt.blockNumber + 1n < need) return { status: "pending", reason: "Waiting for confirmations" };

  const txFrom = getAddress(tx.from);
  if (txFrom === recipient) return { status: "rejected", reason: "A wallet cannot buy itself a beer" };

  // Native coin: only a top-level value transfer (internal transfers are not in the receipt).
  const paid: { asset: Asset; amount: bigint; from: string }[] = [];
  const native = args.assets.find((a) => a.kind === "native");
  if (native && tx.to && getAddress(tx.to) === recipient && tx.value > 0n) paid.push({ asset: native, amount: tx.value, from: txFrom });

  // Tokens: Transfer events into the jar wallet, minus out of it.
  const word = (t: Hex) => getAddress(`0x${t.slice(26)}`);
  for (const token of args.assets) {
    if (token.kind !== "erc20") continue;
    const address = getAddress(token.address);
    let into = 0n;
    let out = 0n;
    let events = 0;
    const senders = new Set<string>();
    for (const log of receipt.logs) {
      if (getAddress(log.address) !== address) continue;
      events++;
      if (log.topics.length !== 3 || log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC || log.data.length !== 66) continue;
      const src = word(log.topics[1]!);
      const dst = word(log.topics[2]!);
      const value = BigInt(log.data);
      if (dst === recipient && src !== recipient) {
        into += value;
        senders.add(src);
      } else if (src === recipient && dst !== recipient) out += value;
    }
    if (into > out) {
      paid.push({ asset: token, amount: into - out, from: senders.size === 1 ? [...senders][0]! : txFrom });
      continue;
    }
    // A token that emits nothing: only the exact direct call transfer(jar, amount) counts.
    if (events === 0 && tx.to && getAddress(tx.to) === address && tx.input.length === 2 + 8 + 128 && tx.input.slice(0, 10).toLowerCase() === "0xa9059cbb") {
      const { args: callArgs } = decodeFunctionData({ abi: ERC20_TRANSFER_ABI, data: tx.input });
      const [dest, value] = callArgs as readonly [Hex, bigint];
      if (getAddress(dest) === recipient && value > 0n) paid.push({ asset: token, amount: value, from: txFrom });
    }
  }
  if (paid.length === 0) return NOT_A_TIP;
  if (paid.length > 1) return TWO_COINS;
  const { asset, amount, from } = paid[0]!;

  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  return { status: "confirmed", asset, amount, from, to: recipient, blockTime: new Date(Number(block.timestamp) * 1000) };
}

const programIdFor = (asset: Extract<Asset, { kind: "spl" }>) => (asset.tokenProgram === "token-2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID);

export async function checkSolanaTip(args: {
  connection: Pick<Connection, "getParsedTransaction">;
  signature: string;
  recipient: string;
  assets: Asset[];
}): Promise<TipCheck> {
  const recipient = new PublicKey(args.recipient);
  const tx = await args.connection.getParsedTransaction(args.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx || !tx.meta) return { status: "pending", reason: "Not on chain yet" };
  if (tx.meta.err) return { status: "rejected", reason: "The transaction failed on chain" };

  const keys = tx.transaction.message.accountKeys;
  const from = keys[0]!.pubkey.toBase58();
  if (from === recipient.toBase58()) return { status: "rejected", reason: "A wallet cannot buy itself a beer" };
  // A transaction the jar wallet signed can move money in and straight back out.
  if (keys.some((k) => k.signer && k.pubkey.equals(recipient))) return { status: "rejected", reason: "The jar wallet signed this transaction" };

  // What an account really gained in the transaction (lamports, or token base units).
  const indexOf = (pk: string) => keys.findIndex((k) => k.pubkey.toBase58() === pk);
  const gained = (asset: Asset): bigint => {
    if (asset.kind === "native") {
      const i = indexOf(recipient.toBase58());
      return i < 0 ? 0n : BigInt(tx.meta!.postBalances[i]!) - BigInt(tx.meta!.preBalances[i]!);
    }
    if (asset.kind !== "spl") return 0n;
    const ata = getAssociatedTokenAddressSync(new PublicKey(asset.address), recipient, true, programIdFor(asset)).toBase58();
    const i = indexOf(ata);
    if (i < 0) return 0n;
    const bal = (list: typeof tx.meta.preTokenBalances) => BigInt(list?.find((b) => b.accountIndex === i && b.mint === asset.address)?.uiTokenAmount.amount ?? "0");
    return bal(tx.meta!.postTokenBalances) - bal(tx.meta!.preTokenBalances);
  };

  // Expected destination per accepted asset.
  const native = args.assets.find((a) => a.kind === "native");
  const tokenDest = new Map<string, Extract<Asset, { kind: "spl" }>>();
  for (const a of args.assets) {
    if (a.kind !== "spl") continue;
    const ata = getAssociatedTokenAddressSync(new PublicKey(a.address), recipient, true, programIdFor(a));
    tokenDest.set(`${programIdFor(a).toBase58()}:${a.address}:${ata.toBase58()}`, a);
  }

  const totals = new Map<Asset, bigint>();
  const add = (a: Asset, v: bigint) => totals.set(a, (totals.get(a) ?? 0n) + v);
  for (const ix of tx.transaction.message.instructions as (ParsedInstruction | PartiallyDecodedInstruction)[]) {
    if (!("parsed" in ix) || typeof ix.parsed !== "object" || ix.parsed === null) continue;
    const { type, info } = ix.parsed as { type?: string; info?: Record<string, unknown> };
    if (!info) continue;
    if (ix.program === "system" && type === "transfer" && native) {
      if (info.destination === recipient.toBase58() && info.source !== recipient.toBase58()) add(native, BigInt(String(info.lamports)));
    } else if ((ix.program === "spl-token" || ix.program === "spl-token-2022") && type === "transferChecked") {
      const asset = tokenDest.get(`${ix.programId.toBase58()}:${String(info.mint)}:${String(info.destination)}`);
      const tokenAmount = info.tokenAmount as { amount?: string; decimals?: number } | undefined;
      // The jar moving its own tokens is not a tip.
      const own = info.authority === recipient.toBase58() || info.multisigAuthority === recipient.toBase58() || info.source === info.destination;
      if (asset && !own && tokenAmount?.amount && tokenAmount.decimals === asset.decimals) add(asset, BigInt(tokenAmount.amount));
    }
  }

  // Count no more than the account really gained (nothing that left again in the same transaction).
  const paid = [...totals]
    .map(([a, v]) => [a, v < gained(a) ? v : gained(a)] as const)
    .filter(([, v]) => v > 0n);
  if (paid.length === 0) return NOT_A_TIP;
  if (paid.length > 1) return TWO_COINS;
  const [asset, amount] = paid[0]!;
  return { status: "confirmed", asset, amount, from, to: recipient.toBase58(), blockTime: tx.blockTime ? new Date(tx.blockTime * 1000) : null };
}
