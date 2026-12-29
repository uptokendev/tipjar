/**
 * Buy & burn: a tip that buys the jar's token and burns it, in one transaction the
 * tipper signs. No contract of ours, no fee, nobody holds the money or the tokens.
 *
 *   EVM     KyberSwap's router swaps the native coin (ETH/BNB) into the token and pays it
 *           straight to 0x…dEaD. Most tokens refuse a transfer to 0x0, so the dead address
 *           is the burn every explorer counts.
 *   Solana  Jupiter swaps SOL/USDC/USDT into the tipper's token account, then an SPL
 *           `burnChecked` of exactly the swap's guaranteed minimum, in the same
 *           transaction: supply really goes down. A better fill leaves the small extra
 *           (at most the 1% slippage) with the tipper.
 *
 * The page builds the swap with the aggregator's public API (no key), then checks it here
 * before the wallet sees it: a swap that pays anyone but the dead address, runs anything but
 * the aggregator's own executor, takes more than the tip, or adds a fee is refused. Every
 * Buy & burn carries the jar's tag (`tipjar:<slug>`: a Memo on Solana, bytes after the call
 * on EVM), so only that jar can record it. The API later reads the transaction back from chain.
 *
 * What the checks cannot see: which pools KyberSwap's executor trades through. The router
 * enforces the minimum at the dead address on chain, and the page refuses a minimum below
 * 99% of the route it was quoted, so the aggregator is trusted for the route's price only.
 */

import { createBurnCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type ParsedInstruction,
  type PartiallyDecodedInstruction,
} from "@solana/web3.js";
import { concatHex, decodeFunctionData, getAddress, stringToHex, keccak256, parseAbi, sha256, toBytes, TransactionNotFoundError, TransactionReceiptNotFoundError, type Hex, type PublicClient } from "viem";
import type { Asset } from "./assets.js";
import { CHAINS, type ChainKey, type EvmChainKey } from "./chains.js";
import { EVM_CONFIRMATIONS } from "./verify.js";

export const DEAD_ADDRESS = "0x000000000000000000000000000000000000dEaD";
/** KyberSwap MetaAggregationRouterV2: the same address on all five EVM chains (checked 2026-12-29). */
export const KYBER_ROUTER = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";
/** The executor the router hands the coin to; the same on all five chains (read from live builds 2026-12-29). */
export const KYBER_EXECUTOR = "0x8F10B468b06c6FD214B65F87778827F7D113f996";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const KYBER_NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
export const KYBER_API = "https://aggregator-api.kyberswap.com";
export const JUPITER_API = "https://api.jup.ag/swap/v1";
export const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
/** Wallets (Phantom, Solflare) may add Lighthouse assertions; they check state and move nothing. */
export const LIGHTHOUSE_PROGRAM = "L2TExMFKdjpN9kozasaurPtfVSDY9h5kjDBDvwjk3oBd";
/** Most the priority fee of a Solana Buy & burn may cost the tipper (0.001 SOL). */
export const MAX_PRIORITY_FEE_LAMPORTS = 1_000_000n;
/** Slippage for every Buy & burn: what is burned is the minimum this still guarantees. */
export const BURN_SLIPPAGE_BPS = 100;
/** Founder 2026-12-29: refuse a Buy & burn that would move the price by more than 5%. */
export const MAX_PRICE_IMPACT_BPS = 500;

/** The text that ties a Buy & burn to one jar. Slugs never change, so neither does the tag. */
export const burnTag = (slug: string) => `tipjar:${slug}`;
/** EVM: the tag as bytes after the router call. Solidity ignores calldata after the arguments. */
export const evmBurnSuffix = (slug: string): Hex => stringToHex(burnTag(slug));

const KYBER_CHAIN: Record<EvmChainKey, string> = { ethereum: "ethereum", bnb: "bsc", base: "base", arbitrum: "arbitrum", robinhood: "robinhood" };

export class BurnError extends Error {}

type Fetch = typeof fetch;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/* ------------------------------------------------------------------ EVM: KyberSwap */

export const KYBER_ABI = parseAbi([
  "struct SwapDescriptionV2 { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }",
  "struct SwapExecutionParams { address callTarget; address approveTarget; bytes targetData; SwapDescriptionV2 desc; bytes clientData; }",
  "function swap(SwapExecutionParams execution) payable returns (uint256 returnAmount, uint256 gasUsed)",
]);
// PARTIAL_FILL | REQUIRES_EXTRA_ETH | BURN_FROM_MSG_SENDER | BURN_FROM_TX_ORIGIN
const KYBER_FORBIDDEN_FLAGS = 0x01n | 0x02n | 0x08n | 0x10n;

/**
 * Throws unless `data` is KyberSwap's `swap` of exactly `amountIn` native coin into
 * `token`, everything paid to the dead address, no fee to anyone, nothing else pulled
 * from the wallet. Returns the router's guaranteed minimum.
 */
export function checkKyberBurnCall(args: { to: string; data: Hex; value: bigint; token: string; amountIn: bigint }): bigint {
  const fail = (why: string): never => {
    throw new BurnError(`The swap service sent a transaction we do not sign (${why}).`);
  };
  if (!same(args.to, KYBER_ROUTER)) fail("router");
  if (args.value !== args.amountIn || args.amountIn <= 0n) fail("value");
  let desc: { srcToken: string; dstToken: string; srcReceivers: readonly string[]; srcAmounts: readonly bigint[]; feeReceivers: readonly string[]; feeAmounts: readonly bigint[]; dstReceiver: string; amount: bigint; minReturnAmount: bigint; flags: bigint; permit: Hex };
  let execution: { callTarget: string; approveTarget: string };
  try {
    const decoded = decodeFunctionData({ abi: KYBER_ABI, data: args.data });
    execution = decoded.args[0] as typeof execution;
    desc = (decoded.args[0] as { desc: typeof desc }).desc;
  } catch {
    return fail("not a swap call");
  }
  // The router sends the whole coin to callTarget: only KyberSwap's own executor may get it.
  if (!same(execution!.callTarget, KYBER_EXECUTOR) || !same(execution!.approveTarget, ZERO_ADDRESS)) fail("executor");
  if (!same(desc.srcToken, KYBER_NATIVE) || !same(desc.dstToken, args.token)) fail("tokens");
  if (!same(desc.dstReceiver, DEAD_ADDRESS)) fail("receiver");
  if (desc.amount !== args.amountIn) fail("amount");
  // With the native coin in, the router pulls nothing from the wallet.
  if (desc.srcAmounts.reduce((s, x) => s + x, 0n) !== 0n || desc.srcReceivers.length !== desc.srcAmounts.length) fail("amount pulled");
  if (desc.feeReceivers.length !== 0 || desc.feeAmounts.length !== 0) fail("fee");
  if ((desc.flags & KYBER_FORBIDDEN_FLAGS) !== 0n) fail("flags");
  if (desc.permit !== "0x") fail("permit");
  if (desc.minReturnAmount <= 0n) fail("minimum");
  return desc.minReturnAmount;
}

interface KyberRoute {
  routeSummary: { amountIn: string; amountOut: string; amountInUsd?: string; amountOutUsd?: string; [k: string]: unknown };
  routerAddress: string;
}

async function kyberRoute(f: Fetch, chain: EvmChainKey, token: string, amountIn: bigint): Promise<KyberRoute> {
  const q = new URLSearchParams({ tokenIn: KYBER_NATIVE, tokenOut: token, amountIn: amountIn.toString(), gasInclude: "true" });
  const res = await f(`${KYBER_API}/${KYBER_CHAIN[chain]}/api/v1/routes?${q}`, { headers: { "x-client-id": "tipjar" } });
  const json = (await res.json().catch(() => null)) as { code?: number; message?: string; data?: KyberRoute } | null;
  if (res.status === 429) throw new BurnError("The swap service is busy. Try again in a few seconds.");
  if (!json?.data?.routeSummary) throw new BurnError(json?.message === "route not found" || json?.code === 4008 ? "No route to buy this token" : "The swap service did not answer. Try again.");
  return json.data;
}

/**
 * Price impact from the route's own dollar values (what goes in against what comes out, pool fees
 * included), or null when the swap service gave none. One route is used on purpose: two routes of
 * different sizes can go through different pools, so their rates differ even when the buy hardly
 * moves the price.
 */
export function usdImpactBps(summary: { amountInUsd?: unknown; amountOutUsd?: unknown }): number | null {
  const inUsd = Number(summary.amountInUsd);
  const outUsd = Number(summary.amountOutUsd);
  if (!Number.isFinite(inUsd) || !Number.isFinite(outUsd) || inUsd <= 0 || outUsd <= 0) return null;
  return Math.max(0, Math.min(10_000, Math.round((1 - outUsd / inUsd) * 10_000)));
}

/** Fallback: amountOut per amountIn of a big buy against a small one. */
export function priceImpactBps(big: { in: bigint; out: bigint }, small: { in: bigint; out: bigint }): number {
  if (small.out <= 0n || big.in <= 0n) return 10_000;
  const ratio = (big.out * small.in * 10_000n) / (small.out * big.in);
  return Math.max(0, 10_000 - Number(ratio));
}

export interface EvmBurnQuote {
  chain: EvmChainKey;
  token: string;
  amountIn: bigint;
  amountOut: bigint;
  minOut: bigint;
  priceImpactBps: number;
  tx: { to: `0x${string}`; data: Hex; value: bigint };
}

/** Quotes and builds a Buy & burn on an EVM chain, checked before it is returned. */
export async function buildEvmBurn(args: { chain: EvmChainKey; token: string; amountIn: bigint; sender: string; slug: string; fetch?: Fetch }): Promise<EvmBurnQuote> {
  const f = args.fetch ?? fetch;
  const token = getAddress(args.token);
  const route = await kyberRoute(f, args.chain, token, args.amountIn);
  let impact = usdImpactBps(route.routeSummary);
  if (impact === null) {
    const small = args.amountIn / 100n > 0n ? args.amountIn / 100n : 1n;
    const ref = await kyberRoute(f, args.chain, token, small);
    impact = priceImpactBps({ in: args.amountIn, out: BigInt(route.routeSummary.amountOut) }, { in: small, out: BigInt(ref.routeSummary.amountOut) });
  }
  if (impact > MAX_PRICE_IMPACT_BPS) throw new BurnError(`This buy would move the price by ${(impact / 100).toFixed(1)}%. The limit is 5%: pick a smaller amount.`);
  const res = await f(`${KYBER_API}/${KYBER_CHAIN[args.chain]}/api/v1/route/build`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-id": "tipjar" },
    body: JSON.stringify({ routeSummary: route.routeSummary, sender: args.sender, recipient: DEAD_ADDRESS, slippageTolerance: BURN_SLIPPAGE_BPS, source: "tipjar" }),
  });
  const json = (await res.json().catch(() => null)) as { data?: { data: Hex; routerAddress: string; amountOut: string; transactionValue?: string } ; message?: string } | null;
  if (!json?.data?.data) throw new BurnError(json?.message ? `The swap service refused: ${json.message}` : "The swap service did not answer. Try again.");
  const call = { to: getAddress(json.data.routerAddress), data: json.data.data, value: BigInt(json.data.transactionValue ?? args.amountIn) };
  const minOut = checkKyberBurnCall({ ...call, token, amountIn: args.amountIn });
  // The minimum must be the quoted route less our 1% slippage (a little rounding allowed), never lower.
  const quotedOut = BigInt(route.routeSummary.amountOut);
  if (minOut * 10_000n < quotedOut * BigInt(10_000 - BURN_SLIPPAGE_BPS - 10)) throw new BurnError("The swap service sent a transaction we do not sign (minimum below the quote).");
  const tx = { ...call, data: concatHex([call.data, evmBurnSuffix(args.slug)]) };
  return { chain: args.chain, token, amountIn: args.amountIn, amountOut: BigInt(json.data.amountOut), minOut, priceImpactBps: impact, tx };
}

/* ------------------------------------------------------------------ Solana: Jupiter + burn */

export const anchorSighash = (name: string) => toBytes(sha256(toBytes(`global:${name}`))).slice(0, 8);
/** Jupiter v6 exact-in routes. Their last 19 bytes are in_amount u64, quoted_out u64, slippage u16, fee u8. */
const JUP_ROUTE = anchorSighash("route");
const JUP_SHARED_ROUTE = anchorSighash("shared_accounts_route");

const eq8 = (a: Uint8Array, b: Uint8Array) => a.length >= 8 && b.every((x, i) => a[i] === x);
const readU64 = (d: Uint8Array, at: number) => new DataView(d.buffer, d.byteOffset + at, 8).getBigUint64(0, true);

/** The parts of a Jupiter exact-in route instruction we rely on, or null if it is not one. */
export function decodeJupiterRoute(
  data: Uint8Array,
  accounts: PublicKey[],
): { authority: PublicKey; source: PublicKey; destination: PublicKey; outputMint: PublicKey; sourceMint?: PublicKey; inAmount: bigint; quotedOut: bigint; slippageBps: number; minOut: bigint } | null {
  const shared = eq8(data, JUP_SHARED_ROUTE);
  if (!shared && !eq8(data, JUP_ROUTE)) return null;
  if (data.length < 8 + 19) return null;
  const tail = data.length - 19;
  const inAmount = readU64(data, tail);
  const quotedOut = readU64(data, tail + 8);
  const slippage = BigInt(new DataView(data.buffer, data.byteOffset + tail + 16, 2).getUint16(0, true));
  if (data[tail + 18] !== 0) return null; // a platform fee: not ours, never signed
  if (slippage > 10_000n) return null;
  const minOut = (quotedOut * (10_000n - slippage)) / 10_000n;
  const amounts = { inAmount, quotedOut, slippageBps: Number(slippage), minOut };
  // An optional account Jupiter leaves out is passed as its own program id.
  const none = (k: PublicKey | undefined) => k !== undefined && k.toBase58() === JUPITER_PROGRAM;
  // shared_accounts_route: token_program, program_authority, user_transfer_authority, source, program_source,
  //   program_destination, destination, source_mint, destination_mint, platform_fee_account?, token_2022_program?, ...
  if (shared) {
    if (accounts.length < 10 || !none(accounts[9])) return null; // a platform fee account
    return { authority: accounts[2]!, source: accounts[3]!, destination: accounts[6]!, outputMint: accounts[8]!, sourceMint: accounts[7]!, ...amounts };
  }
  // route: token_program, user_transfer_authority, user_source, user_destination, destination?, destination_mint,
  //   platform_fee_account?, ... When `destination` is set the output goes there, not to user_destination.
  if (accounts.length < 7 || !none(accounts[6])) return null;
  if (!none(accounts[4]) && !accounts[4]!.equals(accounts[3]!)) return null;
  return { authority: accounts[1]!, source: accounts[2]!, destination: accounts[3]!, outputMint: accounts[5]!, ...amounts };
}

const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
/** Programs a recorded Buy & burn may call at the top level. Anything else (a flash loan, a second DEX) is refused. */
const RECORD_PROGRAMS = new Set([
  ComputeBudgetProgram.programId.toBase58(),
  SystemProgram.programId.toBase58(),
  TOKEN_PROGRAM_ID.toBase58(),
  TOKEN_2022_PROGRAM_ID.toBase58(),
  ATA_PROGRAM,
  JUPITER_PROGRAM,
  MEMO_PROGRAM,
  LIGHTHOUSE_PROGRAM,
]);

interface JupIx {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}
const toIx = (i: JupIx) =>
  new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(i.data, "base64") });

/** Extra compute units we add to Jupiter's limit for the burn and the memo. */
const BURN_EXTRA_CU = 15_000;

/**
 * The instructions Jupiter puts around its swap, each checked for its exact shape: compute
 * budget (priority fee capped), creating the tipper's own token accounts, wrapping exactly the
 * tip into the tipper's wrapped-SOL account, and closing that account back to the tipper.
 * Anything else, even from an allowed program (a transfer, an approve, a close to someone
 * else), is refused. Returns the instructions with our compute margin added.
 */
function checkAroundSwap(ixs: TransactionInstruction[], ctx: { payer: PublicKey; inputMint: PublicKey; amountIn: bigint }, fail: (why: string) => never): TransactionInstruction[] {
  const wsolAta = getAssociatedTokenAddressSync(new PublicKey(WSOL_MINT), ctx.payer, true, TOKEN_PROGRAM_ID);
  const payingSol = ctx.inputMint.toBase58() === WSOL_MINT;
  let limit: number | null = null;
  let microLamports = 0n;
  const out: TransactionInstruction[] = [];
  for (const ix of ixs) {
    const program = ix.programId.toBase58();
    const d = ix.data;
    const keys = ix.keys.map((k) => k.pubkey);
    const view = new DataView(d.buffer, d.byteOffset, d.length);
    if (program === ComputeBudgetProgram.programId.toBase58()) {
      if (keys.length !== 0) fail("compute budget");
      if (d[0] === 2 && d.length === 5) {
        limit = Math.min(1_400_000, view.getUint32(1, true) + BURN_EXTRA_CU);
        const data = Buffer.alloc(5);
        data[0] = 2;
        data.writeUInt32LE(limit, 1);
        out.push(new TransactionInstruction({ programId: ix.programId, keys: [], data }));
        continue;
      }
      if (d[0] === 3 && d.length === 9) microLamports = view.getBigUint64(1, true);
      else if (!((d[0] === 1 || d[0] === 4) && d.length === 5)) fail("compute budget");
    } else if (program === ATA_PROGRAM) {
      // Create (or create-if-missing) the tipper's own token account, paid by the tipper.
      if (!(d.length === 0 || (d.length === 1 && (d[0] === 0 || d[0] === 1))) || keys.length !== 6) fail("token account");
      const [funder, ata, owner, mint, system, tokenProgram] = keys as [PublicKey, PublicKey, PublicKey, PublicKey, PublicKey, PublicKey];
      if (!funder.equals(ctx.payer) || !owner.equals(ctx.payer) || !system.equals(SystemProgram.programId)) fail("token account");
      if (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) fail("token account");
      if (!ata.equals(getAssociatedTokenAddressSync(mint, ctx.payer, true, tokenProgram))) fail("token account");
    } else if (program === SystemProgram.programId.toBase58()) {
      // Wrapping SOL: exactly the tip, from the tipper to the tipper's own wrapped-SOL account.
      const ok = payingSol && d.length === 12 && view.getUint32(0, true) === 2 && view.getBigUint64(4, true) === ctx.amountIn && keys.length === 2 && keys[0]!.equals(ctx.payer) && keys[1]!.equals(wsolAta);
      if (!ok) fail("transfer");
    } else if (program === TOKEN_PROGRAM_ID.toBase58()) {
      const syncNative = d.length === 1 && d[0] === 17 && keys.length === 1 && keys[0]!.equals(wsolAta);
      const closeWsol = d.length === 1 && d[0] === 9 && keys.length === 3 && keys[0]!.equals(wsolAta) && keys[1]!.equals(ctx.payer) && keys[2]!.equals(ctx.payer);
      if (!payingSol || !(syncNative || closeWsol)) fail("token instruction");
    } else {
      fail(`program ${program}`);
    }
    out.push(ix);
  }
  const fee = (BigInt(limit ?? 1_400_000) * microLamports + 999_999n) / 1_000_000n;
  if (fee > MAX_PRIORITY_FEE_LAMPORTS) fail("priority fee");
  return out;
}

export interface SolanaBurnQuote {
  mint: string;
  inputMint: string;
  amountIn: bigint;
  amountOut: bigint;
  /** Exactly this is burned. */
  burnAmount: bigint;
  decimals: number;
  priceImpactBps: number;
  tx: VersionedTransaction;
  /** The blockhash the transaction expires with, to confirm it against. */
  blockhash: string;
  lastValidBlockHeight: number;
}

/**
 * Quotes a Buy & burn on Solana and builds the one transaction: Jupiter's swap into the
 * tipper's token account, then `burnChecked` of the guaranteed minimum. Checked before it
 * is returned: only known programs, a Jupiter exact-in route spending exactly the tip from
 * the tipper into the jar's token, and the burn.
 */
export async function buildSolanaBurn(args: {
  connection: Pick<Connection, "getAccountInfo" | "getAddressLookupTable" | "getLatestBlockhash">;
  payer: string;
  mint: string;
  /** What the tipper pays with: wrapped SOL for SOL, else USDC/USDT. */
  inputMint: string;
  amountIn: bigint;
  /** The jar's slug: the transaction carries it in a Memo. */
  slug: string;
  fetch?: Fetch;
  apiBase?: string;
}): Promise<SolanaBurnQuote> {
  const f = args.fetch ?? fetch;
  const base = args.apiBase ?? JUPITER_API;
  const payer = new PublicKey(args.payer);
  const mint = new PublicKey(args.mint);
  const mintInfo = await args.connection.getAccountInfo(mint);
  if (!mintInfo) throw new BurnError("This token does not exist on Solana");
  const tokenProgram = mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : mintInfo.owner.equals(TOKEN_PROGRAM_ID) ? TOKEN_PROGRAM_ID : null;
  if (!tokenProgram || mintInfo.data.length < 45) throw new BurnError("This address is not a token");
  const decimals = mintInfo.data[44]!;

  const q = new URLSearchParams({
    inputMint: args.inputMint,
    outputMint: mint.toBase58(),
    amount: args.amountIn.toString(),
    slippageBps: String(BURN_SLIPPAGE_BPS),
    swapMode: "ExactIn",
    restrictIntermediateTokens: "true",
  });
  const quoteRes = await f(`${base}/quote?${q}`);
  if (quoteRes.status === 429) throw new BurnError("The swap service is busy. Try again in a few seconds.");
  const quote = (await quoteRes.json().catch(() => null)) as { inAmount?: string; outAmount?: string; otherAmountThreshold?: string; swapMode?: string; priceImpactPct?: string; outputMint?: string; error?: string } | null;
  if (!quote?.outAmount) throw new BurnError(quote?.error ? "No route to buy this token" : "The swap service did not answer. Try again.");
  if (quote.swapMode !== "ExactIn" || quote.outputMint !== mint.toBase58() || BigInt(quote.inAmount!) !== args.amountIn) throw new BurnError("The swap service answered for another trade");
  const impact = Math.round(Number(quote.priceImpactPct ?? "1") * 10_000);
  if (!(impact <= MAX_PRICE_IMPACT_BPS)) throw new BurnError(`This buy would move the price by ${(impact / 100).toFixed(1)}%. The limit is 5%: pick a smaller amount.`);

  const ixRes = await f(`${base}/swap-instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: payer.toBase58(),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: Number(MAX_PRIORITY_FEE_LAMPORTS) / 2, priorityLevel: "high" } },
    }),
  });
  const built = (await ixRes.json().catch(() => null)) as {
    computeBudgetInstructions?: JupIx[];
    setupInstructions?: JupIx[];
    swapInstruction?: JupIx;
    cleanupInstruction?: JupIx | null;
    otherInstructions?: JupIx[];
    addressLookupTableAddresses?: string[];
    error?: string;
  } | null;
  if (!built?.swapInstruction) throw new BurnError("The swap service did not answer. Try again.");

  const userAta = getAssociatedTokenAddressSync(mint, payer, true, tokenProgram);
  const swap = toIx(built.swapInstruction);
  const route = decodeJupiterRoute(swap.data, swap.keys.map((k) => k.pubkey));
  const fail = (why: string): never => {
    throw new BurnError(`The swap service sent a transaction we do not sign (${why}).`);
  };
  if (!swap.programId.equals(new PublicKey(JUPITER_PROGRAM)) || !route) fail("not an exact-in Jupiter route");
  if (!route!.authority.equals(payer)) fail("authority");
  if (!route!.outputMint.equals(mint)) fail("output");
  if (route!.inAmount !== args.amountIn) fail("amount");
  if (route!.slippageBps !== BURN_SLIPPAGE_BPS || route!.quotedOut !== BigInt(quote.outAmount)) fail("minimum");
  if (route!.minOut <= 0n) fail("minimum");
  const sourceAta = getAssociatedTokenAddressSync(new PublicKey(args.inputMint), payer, true, TOKEN_PROGRAM_ID);
  if (!route!.source.equals(sourceAta)) fail("source");
  if (!route!.destination.equals(userAta)) fail("destination");

  const ctx = { payer, inputMint: new PublicKey(args.inputMint), amountIn: args.amountIn };
  const before = checkAroundSwap(
    [...(built.computeBudgetInstructions ?? []), ...(built.setupInstructions ?? []), ...(built.otherInstructions ?? [])].map(toIx),
    ctx,
    fail,
  );
  const after = checkAroundSwap(built.cleanupInstruction ? [toIx(built.cleanupInstruction)] : [], ctx, fail);
  const ixs = [
    ...before,
    swap,
    ...after,
    // The burn: exactly the minimum the route guarantees, from the tipper's own token account.
    createBurnCheckedInstruction(userAta, mint, payer, route!.minOut, decimals, [], tokenProgram),
    new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM), keys: [], data: Buffer.from(burnTag(args.slug), "utf8") }),
  ];

  const tables = (
    await Promise.all((built.addressLookupTableAddresses ?? []).map(async (a) => (await args.connection.getAddressLookupTable(new PublicKey(a))).value))
  ).filter((t): t is AddressLookupTableAccount => t !== null);
  const { blockhash, lastValidBlockHeight } = await args.connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(tables);
  return {
    mint: mint.toBase58(),
    inputMint: args.inputMint,
    amountIn: args.amountIn,
    amountOut: BigInt(quote.outAmount),
    burnAmount: route!.minOut,
    decimals,
    priceImpactBps: impact,
    tx: new VersionedTransaction(message),
    blockhash,
    lastValidBlockHeight,
  };
}

/* ------------------------------------------------------------------ reading a burn back from chain */

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Base58 to bytes (parsed transactions give instruction data in base58). */
export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const v = B58.indexOf(ch);
    if (v < 0) throw new Error("not base58");
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of s) {
    if (ch !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

export type BurnCheck =
  | { status: "pending"; reason: string }
  | { status: "rejected"; reason: string }
  | { status: "confirmed"; asset: Asset; amount: bigint; burned: bigint; from: string; blockTime: Date | null };

const NOT_A_BURN = { status: "rejected", reason: "This transaction is not a Buy & burn of this jar's token" } as const;
const OTHER_JAR = { status: "rejected", reason: "This Buy & burn was made for another jar" } as const;
const MAX_UINT256 = (1n << 256n) - 1n;
const TRANSFER_TOPIC = keccak256(toBytes("Transfer(address,address,uint256)"));
const DEAD_TOPIC = `0x${DEAD_ADDRESS.slice(2).toLowerCase().padStart(64, "0")}`;

/**
 * EVM: the transaction must be a successful KyberSwap swap of native coin into the
 * jar's token, through KyberSwap's executor, paid to the dead address (checked from its own
 * calldata), tagged for this jar, and at least the swap's minimum must have arrived there.
 * Counts the native coin paid and the tokens that reached 0x…dEaD.
 */
export async function checkEvmBurn(args: {
  client: Pick<PublicClient, "getTransaction" | "getTransactionReceipt" | "getBlockNumber" | "getBlock">;
  chain: EvmChainKey;
  chainId: number;
  hash: Hex;
  token: string;
  /** The jar's slug, which the call must end with. */
  slug: string;
  native: Asset;
  confirmations?: bigint;
}): Promise<BurnCheck> {
  let tx, receipt;
  try {
    [tx, receipt] = await Promise.all([args.client.getTransaction({ hash: args.hash }), args.client.getTransactionReceipt({ hash: args.hash })]);
  } catch (e) {
    if (e instanceof TransactionNotFoundError || e instanceof TransactionReceiptNotFoundError) return { status: "pending", reason: "Not on chain yet" };
    throw e;
  }
  if (tx.chainId !== undefined && tx.chainId !== args.chainId) return NOT_A_BURN;
  if (receipt.status !== "success") return { status: "rejected", reason: "The transaction failed on chain" };
  const need = args.confirmations ?? EVM_CONFIRMATIONS[args.chain];
  const head = await args.client.getBlockNumber({ cacheTime: 0 });
  if (head - receipt.blockNumber + 1n < need) return { status: "pending", reason: "Waiting for confirmations" };
  if (!tx.to) return NOT_A_BURN;
  const suffix = evmBurnSuffix(args.slug).slice(2).toLowerCase();
  const input = tx.input.toLowerCase();
  let minReturn: bigint;
  try {
    // Kyber's call is ABI-encoded in 32-byte words after the selector; the tag follows it.
    if (!input.endsWith(suffix) || (input.length - 2 - 8 - suffix.length) % 64 !== 0) {
      checkKyberBurnCall({ to: tx.to, data: tx.input, value: tx.value, token: args.token, amountIn: tx.value });
      return OTHER_JAR; // a real Buy & burn, but not tagged for this jar
    }
    minReturn = checkKyberBurnCall({ to: tx.to, data: `0x${input.slice(2, input.length - suffix.length)}`, value: tx.value, token: args.token, amountIn: tx.value });
  } catch {
    return NOT_A_BURN;
  }
  let burned = 0n;
  for (const log of receipt.logs) {
    if (!same(log.address, args.token) || log.topics[0] !== TRANSFER_TOPIC || log.topics[2]?.toLowerCase() !== DEAD_TOPIC) continue;
    if (log.data.length !== 66) continue; // not a standard Transfer(uint256)
    burned += BigInt(log.data);
  }
  if (burned <= 0n || burned < minReturn || burned > MAX_UINT256) return NOT_A_BURN;
  const block = await args.client.getBlock({ blockNumber: receipt.blockNumber });
  return { status: "confirmed", asset: args.native, amount: tx.value, burned, from: getAddress(tx.from), blockTime: new Date(Number(block.timestamp) * 1000) };
}

/**
 * Solana: one top-level Jupiter exact-in route signed by the tipper (the fee payer),
 * spending one of the jar's allowed coins (SOL/USDC/USDT) into the jar's token, a top-level
 * burn of at least the route's minimum by the tipper, this jar's Memo, and no other program
 * at the top level. Counts the route's in-amount and the burn.
 */
export async function checkSolanaBurn(args: {
  connection: Pick<Connection, "getParsedTransaction">;
  signature: string;
  mint: string;
  /** The jar's slug, which the transaction's Memo must carry. */
  slug: string;
  /** Coins a tipper may pay with, by mint (wrapped SOL for SOL). */
  inputs: { mint: string; asset: Asset }[];
}): Promise<BurnCheck> {
  const tx = await args.connection.getParsedTransaction(args.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx) return { status: "pending", reason: "Not on chain yet" };
  if (tx.meta?.err) return { status: "rejected", reason: "The transaction failed on chain" };
  const keys = tx.transaction.message.accountKeys;
  const payer = keys[0]!.pubkey;
  const top = tx.transaction.message.instructions as (ParsedInstruction | PartiallyDecodedInstruction)[];
  if (top.some((ix) => !RECORD_PROGRAMS.has(ix.programId.toBase58()))) return NOT_A_BURN;

  const routes = top.filter((ix): ix is PartiallyDecodedInstruction => ix.programId.toBase58() === JUPITER_PROGRAM && "data" in ix);
  if (routes.length !== 1) return NOT_A_BURN;
  const route = decodeJupiterRoute(base58Decode(routes[0]!.data), routes[0]!.accounts);
  if (!route || !route.authority.equals(payer) || route.outputMint.toBase58() !== args.mint) return NOT_A_BURN;
  const input = args.inputs.find((i) => getAssociatedTokenAddressSync(new PublicKey(i.mint), payer, true, TOKEN_PROGRAM_ID).equals(route.source));
  if (!input || (route.sourceMint && route.sourceMint.toBase58() !== input.mint)) return NOT_A_BURN;

  let burned = 0n;
  for (const ix of top) {
    if (!("parsed" in ix) || (ix.program !== "spl-token" && ix.program !== "spl-token-2022")) continue;
    const p = ix.parsed as { type?: string; info?: { mint?: string; authority?: string; amount?: string; tokenAmount?: { amount: string } } };
    if (p.type !== "burn" && p.type !== "burnChecked") continue;
    if (p.info?.mint !== args.mint || p.info?.authority !== payer.toBase58()) continue;
    burned += BigInt(p.info.amount ?? p.info.tokenAmount?.amount ?? "0");
  }
  if (burned <= 0n || burned < route.minOut) return NOT_A_BURN;
  const memos = top.filter((ix) => ix.programId.toBase58() === MEMO_PROGRAM);
  const memoText = (ix: ParsedInstruction | PartiallyDecodedInstruction) =>
    "parsed" in ix ? (typeof ix.parsed === "string" ? ix.parsed : null) : new TextDecoder().decode(base58Decode(ix.data));
  if (memos.length !== 1 || memoText(memos[0]!) !== burnTag(args.slug)) return OTHER_JAR;
  return { status: "confirmed", asset: input.asset, amount: route.inAmount, burned, from: payer.toBase58(), blockTime: tx.blockTime ? new Date(tx.blockTime * 1000) : null };
}

/** Which chains can Buy & burn on a network: the aggregators run on mainnets only. */
export function burnSupported(chain: ChainKey, network: string): boolean {
  return network === "mainnet" && (CHAINS[chain].kind === "solana" || chain in KYBER_CHAIN);
}
