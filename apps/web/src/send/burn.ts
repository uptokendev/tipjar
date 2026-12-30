/**
 * Sending a Buy & burn. The swap is built from the aggregator's public API in this
 * browser and checked by core (burn.ts) before the wallet sees it; then simulated, so a
 * route that would fail is refused before anyone signs.
 */
import { buildEvmBurn, buildSolanaBurn, formatUnits, networkInfo, type EvmBurnQuote, type EvmChainKey, type SolanaBurnQuote } from "@tipjar/core";
import type { WalletContextState } from "@solana/wallet-adapter-react";
import type { Connection } from "@solana/web3.js";
import type { Hex } from "viem";
import { getAccount, getPublicClient, sendTransaction, switchChain, waitForTransactionReceipt } from "wagmi/actions";
import { NETWORK } from "../config";
import { wagmiConfig } from "../wallet/wagmi";
import { TipCheckError } from "./errors";
import { confirmSignature } from "./confirm";
import type { SendStatus } from "./evm";

const FRESH_MS = 15_000;

/** A quote younger than 15 s is used as is; older ones are built again before signing. */
export const isFresh = (at: number) => Date.now() - at < FRESH_MS;

export async function quoteEvmBurn(chain: EvmChainKey, token: string, amountIn: bigint, slug: string): Promise<EvmBurnQuote> {
  const account = getAccount(wagmiConfig);
  if (!account.address) throw new TipCheckError("Connect a wallet first.");
  return buildEvmBurn({ chain, token, amountIn, sender: account.address, slug });
}

export async function sendEvmBurn(args: {
  quote: EvmBurnQuote;
  onStatus: (s: SendStatus) => void;
  onSent?: (hash: Hex) => void;
}): Promise<Hex> {
  const { quote, onStatus } = args;
  const account = getAccount(wagmiConfig);
  if (!account.address) throw new TipCheckError("Connect a wallet first.");
  onStatus("checking");
  const chainId = networkInfo(quote.chain, NETWORK).chainId!;
  if (account.chainId !== chainId) await switchChain(wagmiConfig, { chainId });
  const client = getPublicClient(wagmiConfig, { chainId });
  if (!client) throw new TipCheckError("This network is not available right now.");

  // A smart-contract wallet (Safe, 4337) sends through its own contract: the burn would happen
  // but could never be listed on the jar. An EOA with an EIP-7702 delegation sends directly.
  const code = await client.getCode({ address: account.address });
  if (code && code !== "0x" && !code.toLowerCase().startsWith("0xef0100")) {
    throw new TipCheckError("This is a smart-contract wallet. Its Buy & burn would go through but could not be listed on the jar. Use a regular wallet.");
  }
  const native = await client.getBalance({ address: account.address });
  if (native < quote.amountIn) {
    throw new TipCheckError(`This wallet has ${formatUnits(native, 18)} ${quote.chain === "bnb" ? "BNB" : "ETH"}. The buy needs ${formatUnits(quote.amountIn, 18)} plus the network fee.`);
  }
  // A gas estimate runs the whole swap: a route that would revert stops here.
  let gas: bigint;
  try {
    gas = await client.estimateGas({ account: account.address, ...quote.tx });
  } catch {
    throw new TipCheckError("This buy would fail right now (the price moved or the token refuses it). Try again or pick another amount.");
  }

  onStatus("wallet");
  const hash = await sendTransaction(wagmiConfig, { account: account.address, chainId, ...quote.tx, gas: (gas * 13n) / 10n });
  args.onSent?.(hash);
  onStatus("confirming");
  const receipt = await waitForTransactionReceipt(wagmiConfig, {
    chainId,
    hash,
    onReplaced: (r) => {
      if (r.reason !== "cancelled") args.onSent?.(r.transaction.hash);
    },
  });
  if (receipt.status !== "success") throw new TipCheckError("The transaction failed on chain. Nothing was bought.");
  return hash;
}

export async function quoteSolanaBurn(connection: Connection, payer: string, mint: string, inputMint: string, amountIn: bigint, slug: string): Promise<SolanaBurnQuote> {
  return buildSolanaBurn({ connection, payer, mint, inputMint, amountIn, slug });
}

export async function sendSolanaBurn(args: {
  connection: Connection;
  wallet: Pick<WalletContextState, "publicKey" | "sendTransaction">;
  quote: SolanaBurnQuote;
  onStatus: (s: SendStatus) => void;
  onSent?: (signature: string) => void;
}): Promise<string> {
  const { connection, wallet, quote, onStatus } = args;
  if (!wallet.publicKey) throw new TipCheckError("Connect a wallet first.");
  onStatus("checking");
  const sim = await connection.simulateTransaction(quote.tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  if (sim.value.err) {
    const short = JSON.stringify(sim.value.err).includes("InsufficientFunds") || (sim.value.logs ?? []).some((l) => /insufficient/i.test(l));
    throw new TipCheckError(short ? "This wallet does not have enough for this buy plus the network fee." : "This buy would fail right now (the price moved). Try again or pick another amount.");
  }
  onStatus("wallet");
  const signature = await wallet.sendTransaction(quote.tx, connection, { preflightCommitment: "confirmed" });
  args.onSent?.(signature);
  onStatus("confirming");
  // Confirm against the blockhash the transaction carries, so a dropped one gives up when it expires.
  const res = await confirmSignature(connection, signature, quote.lastValidBlockHeight);
  if (res.err) throw new TipCheckError("The transaction failed on chain. Nothing was bought.");
  return signature;
}
