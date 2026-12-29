/**
 * Buy & burn on Solana against a REAL Jupiter route, executed on a local
 * solana-test-validator that holds clones of every mainnet account the route touches.
 * Nothing is sent to a real network: mainnet is only read (Jupiter's API, account clones).
 *
 *   npm run test:fork -w @tipjar/core
 *
 * Jupiter's keyless API allows 0.5 requests per second: calls here are spaced 2.6 s apart.
 * The quote is narrowed to one direct Whirlpool pool (JUP_FORK_DEXES, default "Whirlpool")
 * so the set of programs to clone stays small; the transaction itself is built by
 * buildSolanaBurn, unchanged.
 */
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AddressLookupTableAccount, ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, TransactionMessage, VersionedTransaction, type AccountInfo } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSolanaBurn, checkSolanaBurn, nativeAsset, WSOL_MINT, type SolanaBurnQuote } from "../../src/index.js";
import { startCloneValidator, type LocalChain } from "./forkProcs.js";

const MAINNET = process.env.SOLANA_FORK_RPC || "https://api.mainnet-beta.solana.com";
const SLUG = "fork-test";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const AMOUNT_IN = 10_000_000n; // 0.01 SOL
const PORT = 18960;
const DEXES = process.env.JUP_FORK_DEXES ?? "Whirlpool";
/**
 * A funded mainnet wallet (read only: cloned into the local validator, never signed for).
 * Jupiter simulates its own swap for a funded wallet and sets a tight compute limit; this
 * checks the appended burn still fits. Its transaction is only simulated, without signatures.
 */
const FUNDED = process.env.SOLANA_FUNDED_WALLET || "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";

const UPGRADEABLE_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
/** Already in the test validator's genesis: never cloned. */
const BUILTIN = new Set([
  "11111111111111111111111111111111",
  "ComputeBudget111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
  "AddressLookupTab1e1111111111111111111111111",
  UPGRADEABLE_LOADER,
]);

const running: LocalChain[] = [];
afterAll(async () => {
  for (const c of running.splice(0)) await c.stop();
});

/* ---- Jupiter's real API, spaced for the keyless limit, recorded so a build can be replayed */

let lastJupiterCall = 0;
type Recorded = { quote?: string; instructions?: string };

function jupiterFetch(record: Recorded, replay?: Recorded): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    let url = String(input);
    const kind = url.includes("/swap-instructions") ? "instructions" : "quote";
    if (replay?.[kind]) {
      record[kind] = replay[kind];
      return new Response(replay[kind], { status: 200, headers: { "content-type": "application/json" } });
    }
    if (kind === "quote" && DEXES) url += `&onlyDirectRoutes=true&dexes=${encodeURIComponent(DEXES)}`;
    const wait = lastJupiterCall + 2600 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastJupiterCall = Date.now();
    const res = await fetch(url, init);
    const text = await res.text();
    if (res.status === 200) record[kind] = text;
    else console.log(`[jupiter] ${kind} ${res.status}: ${text.slice(0, 300)}`);
    return new Response(text, { status: res.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

interface JupIx {
  programId: string;
  accounts: { pubkey: string }[];
}

/** Every account the recorded Jupiter build names: instruction programs and accounts, and its lookup tables. */
function accountsOf(rec: Recorded): { all: string[]; tables: string[] } {
  const b = JSON.parse(rec.instructions!) as Record<string, unknown>;
  const ixs = [
    ...((b.computeBudgetInstructions as JupIx[]) ?? []),
    ...((b.setupInstructions as JupIx[]) ?? []),
    ...((b.otherInstructions as JupIx[]) ?? []),
    b.swapInstruction as JupIx,
    ...(b.cleanupInstruction ? [b.cleanupInstruction as JupIx] : []),
  ];
  const tables = (b.addressLookupTableAddresses as string[]) ?? [];
  const all = new Set<string>([BONK, WSOL_MINT, ...tables]);
  for (const ix of ixs) {
    all.add(ix.programId);
    for (const a of ix.accounts) all.add(a.pubkey);
  }
  return { all: [...all], tables };
}

async function infos(conn: Connection, keys: string[]): Promise<(AccountInfo<Buffer> | null)[]> {
  const out: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) out.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 100).map((k) => new PublicKey(k)))));
  return out;
}

/** All keys a v0 transaction loads: static plus resolved from its lookup tables. */
function loadedKeys(q: SolanaBurnQuote, tables: AddressLookupTableAccount[]): string[] {
  const msg = q.tx.message;
  const keys = msg.staticAccountKeys.map((k) => k.toBase58());
  for (const l of msg.addressTableLookups) {
    const t = tables.find((x) => x.key.equals(l.accountKey));
    if (!t) throw new Error(`lookup table ${l.accountKey.toBase58()} not loaded`);
    for (const i of [...l.writableIndexes, ...l.readonlyIndexes]) keys.push(t.state.addresses[i]!.toBase58());
  }
  return keys;
}


/** The compute-unit limit and price a transaction sets, if any. */
function computeBudget(tx: VersionedTransaction): { limit?: number; microLamports?: bigint } {
  const msg = tx.message;
  const out: { limit?: number; microLamports?: bigint } = {};
  for (const ix of msg.compiledInstructions) {
    if (!msg.staticAccountKeys[ix.programIdIndex]!.equals(ComputeBudgetProgram.programId)) continue;
    const d = Buffer.from(ix.data);
    if (d[0] === 2) out.limit = d.readUInt32LE(1);
    if (d[0] === 3) out.microLamports = d.readBigUInt64LE(1);
  }
  return out;
}

const shape = (tx: VersionedTransaction) => {
  const msg = tx.message;
  const writable = msg.staticAccountKeys.filter((_, i) => msg.isAccountWritable(i)).length + msg.addressTableLookups.reduce((s, l) => s + l.writableIndexes.length, 0);
  const looked = msg.addressTableLookups.reduce((s, l) => s + l.writableIndexes.length + l.readonlyIndexes.length, 0);
  return (
    `${tx.serialize().length} bytes, ${msg.compiledInstructions.length} instructions, ${msg.addressTableLookups.length} lookup tables, ` +
    `${msg.staticAccountKeys.length} static + ${looked} looked-up accounts, ${writable} writable; ` +
    `programs: ${msg.compiledInstructions.map((ix) => msg.staticAccountKeys[ix.programIdIndex]!.toBase58().slice(0, 6)).join(",")}`
  );
};

/* ---- shared setup: learn the accounts from mainnet builds, then one cloned validator */

const main = new Connection(MAINNET, "confirmed");
const payer = Keypair.generate();
const owner = payer.publicKey.toBase58();
const rec1: Recorded = {};
const recFunded: Recorded = {};
let v: LocalChain;
let local: Connection;
let localTables: AddressLookupTableAccount[] = [];
const cloned = new Set<string>();

/** Builds with buildSolanaBurn against the local validator; Jupiter live, or replayed if the live route needs accounts that were not cloned. */
async function buildLocal(who: string, replay: Recorded): Promise<SolanaBurnQuote> {
  const q = await buildSolanaBurn({ connection: local, payer: who, mint: BONK, inputMint: WSOL_MINT, amountIn: AMOUNT_IN, slug: SLUG, fetch: jupiterFetch({}) });
  const keys = loadedKeys(q, localTables);
  const mainOnly = keys.filter((k) => !cloned.has(k) && !BUILTIN.has(k) && !k.startsWith("Sysvar") && k !== who);
  const live = mainOnly.length ? await infos(main, mainOnly) : [];
  const notCloned = mainOnly.filter((_, i) => live[i] !== null);
  if (!notCloned.length) return q;
  console.log(`[solana] live rebuild for ${who} touches accounts that were not cloned (${notCloned.join(", ")}); replaying the first Jupiter answer`);
  return buildSolanaBurn({ connection: local, payer: who, mint: BONK, inputMint: WSOL_MINT, amountIn: AMOUNT_IN, slug: SLUG, fetch: jupiterFetch({}, replay) });
}

beforeAll(async () => {
  // 1. Build against mainnet (read only) to learn every account the route touches: once for
  //    the throwaway tipper, once for the funded wallet.
  const first = await buildSolanaBurn({ connection: main, payer: owner, mint: BONK, inputMint: WSOL_MINT, amountIn: AMOUNT_IN, slug: SLUG, fetch: jupiterFetch(rec1) });
  await buildSolanaBurn({ connection: main, payer: FUNDED, mint: BONK, inputMint: WSOL_MINT, amountIn: AMOUNT_IN, slug: SLUG, fetch: jupiterFetch(recFunded) });
  const route = JSON.parse(rec1.quote!) as { routePlan: { swapInfo: { label: string; ammKey: string } }[] };
  console.log(`[solana] route: ${route.routePlan.map((s) => `${s.swapInfo.label} ${s.swapInfo.ammKey}`).join(" -> ")}; first build burn ${first.burnAmount}`);
  const a = accountsOf(rec1);
  const b = accountsOf(recFunded);
  const tables = [...new Set([...a.tables, ...b.tables])];
  const wanted = [...new Set([...a.all, ...b.all])].filter((k) => !BUILTIN.has(k) && !k.startsWith("Sysvar") && k !== owner);
  const mainInfos = await infos(main, wanted);
  const clone: string[] = [];
  const cloneUpgradeable: string[] = [];
  const maybeClone: string[] = [];
  wanted.forEach((k, i) => {
    const info = mainInfos[i];
    if (!info) maybeClone.push(k);
    else if (info.executable && info.owner.toBase58() === UPGRADEABLE_LOADER) cloneUpgradeable.push(k);
    else if (info.owner.toBase58() === "NativeLoader1111111111111111111111111111111") return;
    else clone.push(k);
  });
  for (const k of [...clone, ...cloneUpgradeable]) cloned.add(k);
  console.log(`[solana] cloning ${clone.length} accounts, ${cloneUpgradeable.length} upgradeable programs (${cloneUpgradeable.join(", ")}), ${maybeClone.length} maybe (${maybeClone.join(", ")})`);

  // 2. Local validator with those clones, warped to mainnet's slot.
  v = await startCloneValidator({ port: PORT, url: MAINNET, clone, cloneUpgradeable, maybeClone });
  running.push(v);
  local = new Connection(v.url, "confirmed");
  console.log(`[solana] validator pid ${v.pid} at slot ${await local.getSlot()}, lookup tables ${tables.join(", ")}`);

  // Cloned lookup tables must be active and complete locally.
  for (const t of tables) {
    const [l, m] = [(await local.getAddressLookupTable(new PublicKey(t))).value, (await main.getAddressLookupTable(new PublicKey(t))).value];
    expect(l, `lookup table ${t} cloned`).not.toBeNull();
    expect(l!.isActive()).toBe(true);
    expect(l!.state.addresses.length).toBe(m!.state.addresses.length);
    localTables.push(l!);
  }
}, 600_000);

describe("Buy & burn on a Solana mainnet clone", () => {
  it(
    "Jupiter's real SOL→BONK route plus burnChecked of the minimum runs on the local validator",
    async () => {
      const air = await local.requestAirdrop(payer.publicKey, 2 * LAMPORTS_PER_SOL);
      await local.confirmTransaction({ signature: air, ...(await local.getLatestBlockhash("confirmed")) }, "confirmed");
      const supplyBefore = BigInt((await local.getTokenSupply(new PublicKey(BONK))).value.amount);

      // The transaction under test: buildSolanaBurn against the LOCAL validator, Jupiter live.
      const q = await buildLocal(owner, rec1);
      console.log(`[solana] compute budget set by Jupiter for the throwaway tipper: ${JSON.stringify(computeBudget(q.tx), (_, x) => (typeof x === "bigint" ? x.toString() : x))}`);

      q.tx.sign([payer]);
      const raw = q.tx.serialize();
      console.log(`[solana] tx ${shape(q.tx)}`);

      let sig: string;
      try {
        sig = await local.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: "confirmed" });
      } catch (e) {
        const sim = await local.simulateTransaction(q.tx, { sigVerify: false }).catch(() => null);
        console.log(`[solana] send failed: ${String(e)}\nlogs:\n${(sim?.value.logs ?? []).join("\n")}\nvalidator:\n${v.logTail(20)}`);
        throw e;
      }
      const conf = await local.confirmTransaction({ signature: sig, ...(await local.getLatestBlockhash("confirmed")) }, "confirmed");
      expect(conf.value.err).toBeNull();

      const supplyAfter = BigInt((await local.getTokenSupply(new PublicKey(BONK))).value.amount);
      const userAta = getAssociatedTokenAddressSync(new PublicKey(BONK), payer.publicKey, false, TOKEN_PROGRAM_ID);
      const left = BigInt((await local.getTokenAccountBalance(userAta, "confirmed")).value.amount);
      const txInfo = await local.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      // What left the pool's vault(s): the amount the swap really delivered.
      let received = 0n;
      const pre = txInfo!.meta!.preTokenBalances ?? [];
      for (const p of txInfo!.meta!.postTokenBalances ?? []) {
        if (p.mint !== BONK || p.owner === owner) continue;
        const before = pre.find((x) => x.accountIndex === p.accountIndex);
        received += BigInt(before?.uiTokenAmount.amount ?? "0") - BigInt(p.uiTokenAmount.amount);
      }
      console.log(
        `[solana] sig ${sig}: amountIn ${AMOUNT_IN}, quoted ${q.amountOut}, burnAmount ${q.burnAmount}, received ${received}, ` +
          `left with tipper ${left} (${(Number((left * 1_000_000n) / received) / 10_000).toFixed(4)}% of received), supply ${supplyBefore} -> ${supplyAfter}, ` +
          `price impact ${q.priceImpactBps} bps, CU ${txInfo!.meta!.computeUnitsConsumed}`,
      );

      expect(supplyBefore - supplyAfter).toBe(q.burnAmount);
      expect(received).toBeGreaterThanOrEqual(q.burnAmount);
      expect(left).toBe(received - q.burnAmount);
      expect(left * 10_000n).toBeLessThanOrEqual(received * 150n); // the slippage margin, ~1%
      // The WSOL account was closed again: the tipper keeps no wrapped SOL.
      expect(await local.getAccountInfo(getAssociatedTokenAddressSync(new PublicKey(WSOL_MINT), payer.publicKey))).toBeNull();

      const check = await checkSolanaBurn({ connection: local, signature: sig, mint: BONK, slug: SLUG, inputs: [{ mint: WSOL_MINT, asset: nativeAsset("solana") }] });
      expect(check.status).toBe("confirmed");
      if (check.status !== "confirmed") return;
      expect(check.amount).toBe(AMOUNT_IN);
      expect(check.burned).toBe(q.burnAmount);
      expect(check.from).toBe(owner);
      expect(check.asset).toEqual(nativeAsset("solana"));
      // Another jar cannot record it.
      expect(await checkSolanaBurn({ connection: local, signature: sig, mint: BONK, slug: "someone-else", inputs: [{ mint: WSOL_MINT, asset: nativeAsset("solana") }] })).toMatchObject({ status: "rejected", reason: "This Buy & burn was made for another jar" });
      // Another mint is refused.
      expect((await checkSolanaBurn({ connection: local, signature: sig, mint: WSOL_MINT, slug: SLUG, inputs: [{ mint: WSOL_MINT, asset: nativeAsset("solana") }] })).status).toBe("rejected");
    },
    600_000,
  );

  it(
    "for a funded wallet, Jupiter's compute limit still covers the appended burn (simulated, unsigned)",
    async () => {
      const q = await buildLocal(FUNDED, recFunded);
      const budget = computeBudget(q.tx);
      // The same transaction without our burn: what Jupiter sized its limit for.
      const msg = TransactionMessage.decompile(q.tx.message, { addressLookupTableAccounts: localTables });
      const withoutBurn = new VersionedTransaction(new TransactionMessage({ ...msg, instructions: msg.instructions.slice(0, -1) }).compileToV0Message(localTables));
      const opts = { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" as const };
      const [simWith, simWithout] = [await local.simulateTransaction(q.tx, opts), await local.simulateTransaction(withoutBurn, opts)];
      console.log(
        `[solana] funded ${FUNDED}: Jupiter limit ${budget.limit}, price ${budget.microLamports} µlamports/CU; ` +
          `CU without burn ${simWithout.value.unitsConsumed} (err ${JSON.stringify(simWithout.value.err)}), with burn ${simWith.value.unitsConsumed} (err ${JSON.stringify(simWith.value.err)}); tx ${shape(q.tx)}`,
      );
      if (simWith.value.err) console.log((simWith.value.logs ?? []).slice(-12).join("\n"));
      expect(simWithout.value.err).toBeNull();
      expect(simWith.value.err).toBeNull();
    },
    600_000,
  );
});
