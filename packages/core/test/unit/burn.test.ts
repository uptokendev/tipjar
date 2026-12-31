import { createBurnCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { createApproveInstruction, createCloseAccountInstruction, createSyncNativeInstruction, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { concatHex, encodeFunctionData, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import {
  anchorSighash,
  BurnError,
  buildEvmBurn,
  buildSolanaBurn,
  checkEvmBurn,
  checkKyberBurnCall,
  checkSolanaBurn,
  burnTag,
  DEAD_ADDRESS,
  decodeJupiterRoute,
  evmBurnSuffix,
  KYBER_EXECUTOR,
  MEMO_PROGRAM,
  describeBurn,
  JUPITER_PROGRAM,
  KYBER_ABI,
  KYBER_NATIVE,
  KYBER_ROUTER,
  nativeAsset,
  parseJar,
  parseJarBurn,
  priceImpactBps,
  usdImpactBps,
  proofStatement,
  walletsIntent,
  WSOL_MINT,
} from "../../src/index.js";

const TOKEN = "0x532f27101965dd16442E59d40670FaF5eBB142E4";
const SENDER = "0x1111111111111111111111111111111111111111";

const ZERO = "0x0000000000000000000000000000000000000000";
function kyberCall(over: Record<string, unknown> = {}, flags = 0n, exec: { callTarget?: string; approveTarget?: string } = {}) {
  const desc = {
    srcToken: KYBER_NATIVE,
    dstToken: TOKEN,
    srcReceivers: [] as `0x${string}`[],
    srcAmounts: [] as bigint[],
    feeReceivers: [] as `0x${string}`[],
    feeAmounts: [] as bigint[],
    dstReceiver: DEAD_ADDRESS,
    amount: 10n ** 16n,
    minReturnAmount: 99_000n,
    flags,
    permit: "0x" as Hex,
    ...over,
  };
  return encodeFunctionData({ abi: KYBER_ABI, functionName: "swap", args: [{ callTarget: (exec.callTarget ?? KYBER_EXECUTOR) as Hex, approveTarget: (exec.approveTarget ?? ZERO) as Hex, targetData: "0x", desc: desc as never, clientData: "0x" }] });
}

describe("KyberSwap Buy & burn call", () => {
  const ok = { to: KYBER_ROUTER, value: 10n ** 16n, token: TOKEN, amountIn: 10n ** 16n };
  it("accepts native in, the token out, everything to the dead address, no fee", () => {
    expect(checkKyberBurnCall({ ...ok, data: kyberCall() })).toBe(99_000n);
  });
  it("refuses anything else", () => {
    const cases: [string, Parameters<typeof checkKyberBurnCall>[0]][] = [
      ["router", { ...ok, to: SENDER, data: kyberCall() }],
      // the router hands the whole coin to callTarget: an attacker's contract there keeps it
      ["executor", { ...ok, data: kyberCall({}, 0n, { callTarget: SENDER }) }],
      ["executor", { ...ok, data: kyberCall({}, 0n, { approveTarget: SENDER }) }],
      ["value", { ...ok, value: 1n, data: kyberCall() }],
      ["receiver", { ...ok, data: kyberCall({ dstReceiver: SENDER }) }],
      ["tokens", { ...ok, data: kyberCall({ dstToken: SENDER }) }],
      ["tokens", { ...ok, data: kyberCall({ srcToken: TOKEN }) }],
      ["amount", { ...ok, data: kyberCall({ amount: 1n }) }],
      ["amount pulled", { ...ok, data: kyberCall({ srcReceivers: [SENDER], srcAmounts: [5n] }) }],
      ["fee", { ...ok, data: kyberCall({ feeReceivers: [SENDER], feeAmounts: [10n] }) }],
      ["flags", { ...ok, data: kyberCall({}, 0x01n) }],
      ["flags", { ...ok, data: kyberCall({}, 0x08n) }],
      ["permit", { ...ok, data: kyberCall({ permit: "0x1234" }) }],
      ["minimum", { ...ok, data: kyberCall({ minReturnAmount: 0n }) }],
      ["not a swap call", { ...ok, data: "0xdeadbeef" }],
    ];
    for (const [why, args] of cases) expect(() => checkKyberBurnCall(args), why).toThrow(`(${why})`);
  });
});

describe("price impact", () => {
  it("compares the rate of the buy with a small one", () => {
    expect(priceImpactBps({ in: 100n, out: 1000n }, { in: 1n, out: 10n })).toBe(0);
    expect(priceImpactBps({ in: 100n, out: 940n }, { in: 1n, out: 10n })).toBe(600);
    expect(priceImpactBps({ in: 100n, out: 1000n }, { in: 1n, out: 0n })).toBe(10_000);
  });
});

function fakeFetch(routes: Record<string, unknown | ((body: any, url: string) => unknown)>) {
  const calls: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k))!;
    const v = routes[key];
    const body = typeof v === "function" ? (v as (b: any, u: string) => unknown)(init?.body ? JSON.parse(String(init.body)) : null, url) : v;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("building an EVM Buy & burn", () => {
  const routes = (outBig: bigint, built: Record<string, unknown> = {}) =>
    fakeFetch({
      "/routes?": (_b: unknown, url: string) => {
        const amount = BigInt(new URL(url).searchParams.get("amountIn")!);
        const out = amount === 10n ** 16n ? outBig : 1000n * amount / 10n ** 14n;
        return { code: 0, data: { routerAddress: KYBER_ROUTER, routeSummary: { amountIn: String(amount), amountOut: String(out) } } };
      },
      "/route/build": (body: any) => {
        expect(body.recipient).toBe(DEAD_ADDRESS);
        expect(body.slippageTolerance).toBe(100);
        return { code: 0, data: { routerAddress: KYBER_ROUTER, data: kyberCall(), amountOut: String(outBig), transactionValue: String(10n ** 16n), ...built } };
      },
    });

  it("quotes, checks the impact, builds to the dead address and checks the call", async () => {
    const { f, calls } = routes(100_000n);
    const q = await buildEvmBurn({ chain: "base", token: TOKEN, amountIn: 10n ** 16n, sender: SENDER, slug: "acme", fetch: f });
    expect(q).toMatchObject({ minOut: 99_000n, amountOut: 100_000n, priceImpactBps: 0, tx: { to: KYBER_ROUTER, value: 10n ** 16n } });
    // the jar's tag follows the router call
    expect(q.tx.data).toBe(concatHex([kyberCall(), evmBurnSuffix("acme")]));
    expect(calls[0]).toContain("aggregator-api.kyberswap.com/base/api/v1/routes");
    // No dollar values from the service: a second, small route is the reference.
    expect(calls.filter((c) => c.includes("/routes?"))).toHaveLength(2);
  });

  it("uses the route's own dollar values when the service gives them, with one route", async () => {
    const withUsd = (inUsd: string, outUsd: string) =>
      fakeFetch({
        "/routes?": (_b: unknown, url: string) => {
          const amount = BigInt(new URL(url).searchParams.get("amountIn")!);
          // The small route goes through a mispriced pool: it must not be asked for.
          return { code: 0, data: { routerAddress: KYBER_ROUTER, routeSummary: { amountIn: String(amount), amountOut: "100000", amountInUsd: inUsd, amountOutUsd: outUsd } } };
        },
        "/route/build": { code: 0, data: { routerAddress: KYBER_ROUTER, data: kyberCall(), amountOut: "100000", transactionValue: String(10n ** 16n) } },
      });
    const ok = withUsd("40.00", "39.70");
    const q = await buildEvmBurn({ chain: "base", token: TOKEN, amountIn: 10n ** 16n, sender: SENDER, slug: "acme", fetch: ok.f });
    expect(q.priceImpactBps).toBe(75);
    expect(ok.calls.filter((c) => c.includes("/routes?"))).toHaveLength(1);
    await expect(buildEvmBurn({ chain: "base", token: TOKEN, amountIn: 10n ** 16n, sender: SENDER, slug: "acme", fetch: withUsd("40", "37.6").f })).rejects.toThrow(/6\.0%/);
    expect(usdImpactBps({ amountInUsd: "0", amountOutUsd: "1" })).toBeNull();
    expect(usdImpactBps({ amountInUsd: "2", amountOutUsd: "2.1" })).toBe(0);
  });

  it("refuses a buy that moves the price by more than 5%", async () => {
    const { f } = routes(94_000n);
    await expect(buildEvmBurn({ chain: "bnb", token: TOKEN, amountIn: 10n ** 16n, sender: SENDER, slug: "acme", fetch: f })).rejects.toThrow(/6.0%. The limit is 5%/);
  });

  it("refuses a minimum below the quoted route less 1%", async () => {
    const { f } = routes(100_000n, { data: kyberCall({ minReturnAmount: 50_000n }) });
    await expect(buildEvmBurn({ chain: "base", token: TOKEN, amountIn: 10n ** 16n, sender: SENDER, slug: "acme", fetch: f })).rejects.toThrow(/minimum below the quote/);
  });

  it("refuses a build that pays someone else", async () => {
    const { f } = routes(100_000n, { data: kyberCall({ dstReceiver: SENDER }) });
    await expect(buildEvmBurn({ chain: "base", token: TOKEN, amountIn: 10n ** 16n, sender: SENDER, slug: "acme", fetch: f })).rejects.toThrow(BurnError);
  });
});

/* Solana */

const payer = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const usdc = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const wsolAta = getAssociatedTokenAddressSync(new PublicKey(WSOL_MINT), payer, true, TOKEN_PROGRAM_ID);
const userAta = getAssociatedTokenAddressSync(mint, payer, true, TOKEN_PROGRAM_ID);
const rand = () => Keypair.generate().publicKey;

function routeData(kind: "route" | "shared_accounts_route", inAmount: bigint, quotedOut: bigint, slippage = 100, fee = 0) {
  const head = anchorSighash(kind);
  const plan = new Uint8Array([1, 0, 0, 0, 7, 100, 0, 1]); // stands in for the route plan
  const tail = new Uint8Array(19);
  const v = new DataView(tail.buffer);
  v.setBigUint64(0, inAmount, true);
  v.setBigUint64(8, quotedOut, true);
  v.setUint16(16, slippage, true);
  tail[18] = fee;
  return Uint8Array.from([...head, ...(kind === "shared_accounts_route" ? [3] : []), ...plan, ...tail]);
}
const routeAccounts = (over: Partial<Record<"authority" | "source" | "destination" | "outputMint" | "override" | "feeAccount", PublicKey>> = {}) => [
  TOKEN_PROGRAM_ID,
  over.authority ?? payer,
  over.source ?? wsolAta,
  over.destination ?? userAta,
  over.override ?? new PublicKey(JUPITER_PROGRAM), // destination_token_account: none, so the output goes to user_destination
  over.outputMint ?? mint,
  over.feeAccount ?? new PublicKey(JUPITER_PROGRAM), // platform_fee_account: none
  rand(),
  new PublicKey(JUPITER_PROGRAM),
];

describe("Jupiter route instruction", () => {
  it("reads the exact-in route's accounts and amounts, minimum after slippage", () => {
    const r = decodeJupiterRoute(routeData("route", 10_000_000n, 31_729n), routeAccounts())!;
    expect(r.authority.equals(payer) && r.source.equals(wsolAta) && r.destination.equals(userAta) && r.outputMint.equals(mint)).toBe(true);
    expect(r.inAmount).toBe(10_000_000n);
    expect(r.minOut).toBe(31_411n); // 31729 * 0.99, rounded down like the program
  });
  it("reads the shared-accounts route", () => {
    const acc = [TOKEN_PROGRAM_ID, rand(), payer, wsolAta, rand(), rand(), userAta, new PublicKey(WSOL_MINT), mint, new PublicKey(JUPITER_PROGRAM)];
    const r = decodeJupiterRoute(routeData("shared_accounts_route", 5n, 100n), acc)!;
    expect(r.sourceMint!.toBase58()).toBe(WSOL_MINT);
    expect(r.destination.equals(userAta)).toBe(true);
  });
  it("refuses other instructions and any platform fee", () => {
    expect(decodeJupiterRoute(routeData("route", 1n, 1n, 100, 50), routeAccounts())).toBeNull();
    expect(decodeJupiterRoute(Uint8Array.from([...anchorSighash("exact_out_route"), ...new Uint8Array(30)]), routeAccounts())).toBeNull();
    // a platform fee account on either route
    expect(decodeJupiterRoute(routeData("route", 1n, 1n), routeAccounts({ feeAccount: rand() }))).toBeNull();
    const shared = [TOKEN_PROGRAM_ID, rand(), payer, wsolAta, rand(), rand(), userAta, new PublicKey(WSOL_MINT), mint, rand()];
    expect(decodeJupiterRoute(routeData("shared_accounts_route", 5n, 100n), shared)).toBeNull();
  });
  it("refuses a route whose output goes to another account than the tipper's", () => {
    // `route` sends the output to destination_token_account when it is set
    expect(decodeJupiterRoute(routeData("route", 1n, 1n), routeAccounts({ override: rand() }))).toBeNull();
    expect(decodeJupiterRoute(routeData("route", 1n, 1n), routeAccounts({ override: userAta }))).not.toBeNull();
  });
});

function jupIx(programId: string, keys: PublicKey[], data: Uint8Array) {
  return { programId, accounts: keys.map((k) => ({ pubkey: k.toBase58(), isSigner: k.equals(payer), isWritable: true })), data: Buffer.from(data).toString("base64") };
}

const asJup = (ix: TransactionInstruction) => ({ programId: ix.programId.toBase58(), accounts: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(ix.data).toString("base64") });
/** What Jupiter sends around a SOL-paid swap: limit + price, wrap the tip, close the wrapped account. */
const solSetup = () => ({
  computeBudget: [asJup(ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 })), asJup(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000 }))],
  setup: [
    asJup(createAssociatedTokenAccountIdempotentInstruction(payer, wsolAta, payer, new PublicKey(WSOL_MINT))),
    asJup(SystemProgram.transfer({ fromPubkey: payer, toPubkey: wsolAta, lamports: 10_000_000n })),
    asJup(createSyncNativeInstruction(wsolAta)),
    asJup(createAssociatedTokenAccountIdempotentInstruction(payer, userAta, payer, mint)),
  ],
  cleanup: asJup(createCloseAccountInstruction(wsolAta, payer, payer)),
});

function solanaSetup(over: { swap?: ReturnType<typeof jupIx>; quote?: Record<string, unknown>; extra?: ReturnType<typeof jupIx>[]; computeBudget?: ReturnType<typeof jupIx>[]; setup?: ReturnType<typeof jupIx>[]; cleanup?: ReturnType<typeof jupIx> | null } = {}) {
  const swap = over.swap ?? jupIx(JUPITER_PROGRAM, routeAccounts(), routeData("route", 10_000_000n, 31_729n));
  const { f } = fakeFetch({
    "/quote?": { inAmount: "10000000", outAmount: "31729", otherAmountThreshold: "31411", swapMode: "ExactIn", priceImpactPct: "0.001", outputMint: mint.toBase58(), ...over.quote },
    "/swap-instructions": { computeBudgetInstructions: over.computeBudget ?? [], setupInstructions: over.setup ?? [], swapInstruction: swap, cleanupInstruction: over.cleanup ?? null, otherInstructions: over.extra ?? [], addressLookupTableAddresses: [] },
  });
  const mintData = Buffer.alloc(82);
  mintData[44] = 6;
  const connection = {
    getAccountInfo: async () => ({ owner: TOKEN_PROGRAM_ID, data: mintData, executable: false, lamports: 1 }),
    getAddressLookupTable: async () => ({ value: null }),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
  };
  return { f, connection: connection as never };
}

describe("building a Solana Buy & burn", () => {
  it("is Jupiter's swap followed by a burn of exactly the guaranteed minimum", async () => {
    const { f, connection } = solanaSetup();
    const q = await buildSolanaBurn({ connection, payer: payer.toBase58(), mint: mint.toBase58(), inputMint: WSOL_MINT, amountIn: 10_000_000n, slug: "acme", fetch: f });
    expect(q).toMatchObject({ burnAmount: 31_411n, decimals: 6, priceImpactBps: 10 });
    const ixs = q.tx.message.compiledInstructions;
    const keys = q.tx.message.staticAccountKeys;
    const burn = ixs.at(-2)!;
    const expected = createBurnCheckedInstruction(userAta, mint, payer, 31_411n, 6, [], TOKEN_PROGRAM_ID);
    expect(keys[burn.programIdIndex]!.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(Buffer.from(burn.data).equals(expected.data)).toBe(true);
    // then the jar's tag
    const memo = ixs.at(-1)!;
    expect(keys[memo.programIdIndex]!.toBase58()).toBe(MEMO_PROGRAM);
    expect(Buffer.from(memo.data).toString()).toBe(burnTag("acme"));
    expect(keys[0]!.equals(payer)).toBe(true); // the tipper pays and signs
  });

  it("refuses a swap that is not the tipper's exact-in route into this token", async () => {
    const bad: [string, ReturnType<typeof jupIx>][] = [
      ["authority", jupIx(JUPITER_PROGRAM, routeAccounts({ authority: rand() }), routeData("route", 10_000_000n, 31_729n))],
      ["output", jupIx(JUPITER_PROGRAM, routeAccounts({ outputMint: rand() }), routeData("route", 10_000_000n, 31_729n))],
      ["destination", jupIx(JUPITER_PROGRAM, routeAccounts({ destination: rand() }), routeData("route", 10_000_000n, 31_729n))],
      ["source", jupIx(JUPITER_PROGRAM, routeAccounts({ source: rand() }), routeData("route", 10_000_000n, 31_729n))],
      ["amount", jupIx(JUPITER_PROGRAM, routeAccounts(), routeData("route", 20_000_000n, 31_729n))],
      ["not an exact-in Jupiter route", jupIx(JUPITER_PROGRAM, routeAccounts(), routeData("route", 10_000_000n, 31_729n, 100, 25))],
      ["not an exact-in Jupiter route", jupIx(rand().toBase58(), routeAccounts(), routeData("route", 10_000_000n, 31_729n))],
    ];
    for (const [why, swap] of bad) {
      const { f, connection } = solanaSetup({ swap });
      await expect(buildSolanaBurn({ connection, payer: payer.toBase58(), mint: mint.toBase58(), inputMint: WSOL_MINT, amountIn: 10_000_000n, slug: "acme", fetch: f }), why).rejects.toThrow(`(${why})`);
    }
  });

  it("accepts Jupiter's wrap, token accounts and close, and adds compute room for the burn", async () => {
    const x = solSetup();
    const { f, connection } = solanaSetup({ computeBudget: x.computeBudget, setup: x.setup, cleanup: x.cleanup });
    const q = await buildSolanaBurn({ connection, payer: payer.toBase58(), mint: mint.toBase58(), inputMint: WSOL_MINT, amountIn: 10_000_000n, slug: "acme", fetch: f });
    const first = q.tx.message.compiledInstructions[0]!;
    expect(Buffer.from(first.data).readUInt32LE(1)).toBe(75_000); // 60k from Jupiter + 15k for the burn and memo
    expect(q.tx.message.compiledInstructions).toHaveLength(2 + 4 + 1 + 1 + 2);
  });

  it("refuses anything around the swap that moves the tipper's money elsewhere", async () => {
    const attacker = rand();
    const attackerAta = getAssociatedTokenAddressSync(mint, attacker, true, TOKEN_PROGRAM_ID);
    const x = solSetup();
    const bad: [string, Parameters<typeof solanaSetup>[0]][] = [
      ["transfer", { setup: [asJup(SystemProgram.transfer({ fromPubkey: payer, toPubkey: attacker, lamports: 10_000_000n }))] }],
      ["transfer", { setup: [asJup(SystemProgram.transfer({ fromPubkey: payer, toPubkey: wsolAta, lamports: 99_000_000n }))] }],
      ["token instruction", { setup: [asJup(createApproveInstruction(userAta, attacker, payer, 1n))] }],
      ["token instruction", { cleanup: asJup(createCloseAccountInstruction(wsolAta, attacker, payer)) }],
      ["token account", { setup: [asJup(createAssociatedTokenAccountIdempotentInstruction(payer, attackerAta, attacker, mint))] }],
      ["priority fee", { computeBudget: [x.computeBudget[0]!, asJup(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000_000 }))] }],
      ["priority fee", { computeBudget: [asJup(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }))] }], // no limit: 1.4M CU
    ];
    for (const [why, over] of bad) {
      const { f, connection } = solanaSetup(over);
      await expect(buildSolanaBurn({ connection, payer: payer.toBase58(), mint: mint.toBase58(), inputMint: WSOL_MINT, amountIn: 10_000_000n, slug: "acme", fetch: f }), why).rejects.toThrow(`(${why})`);
    }
    // wrapping SOL is only allowed when the tipper pays with SOL
    const usdcPaid = solanaSetup({ setup: [x.setup[1]!], swap: jupIx(JUPITER_PROGRAM, routeAccounts({ source: getAssociatedTokenAddressSync(usdc, payer, true, TOKEN_PROGRAM_ID) }), routeData("route", 10_000_000n, 31_729n)) });
    await expect(buildSolanaBurn({ connection: usdcPaid.connection, payer: payer.toBase58(), mint: mint.toBase58(), inputMint: usdc.toBase58(), amountIn: 10_000_000n, slug: "acme", fetch: usdcPaid.f })).rejects.toThrow("(transfer)");
  });

  it("refuses a route whose slippage or quoted amount is not the one we asked for", async () => {
    for (const swap of [jupIx(JUPITER_PROGRAM, routeAccounts(), routeData("route", 10_000_000n, 31_729n, 9_000)), jupIx(JUPITER_PROGRAM, routeAccounts(), routeData("route", 10_000_000n, 300n))]) {
      const { f, connection } = solanaSetup({ swap });
      await expect(buildSolanaBurn({ connection, payer: payer.toBase58(), mint: mint.toBase58(), inputMint: WSOL_MINT, amountIn: 10_000_000n, slug: "acme", fetch: f })).rejects.toThrow("(minimum)");
    }
  });

  it("refuses unknown programs next to the swap, and a price impact over 5%", async () => {
    const other = solanaSetup({ extra: [jupIx(rand().toBase58(), [payer], new Uint8Array([1]))] });
    await expect(buildSolanaBurn({ connection: other.connection, payer: payer.toBase58(), mint: mint.toBase58(), inputMint: WSOL_MINT, amountIn: 10_000_000n, slug: "acme", fetch: other.f })).rejects.toThrow(/program/);
    const steep = solanaSetup({ quote: { priceImpactPct: "0.06" } });
    await expect(buildSolanaBurn({ connection: steep.connection, payer: payer.toBase58(), mint: mint.toBase58(), inputMint: WSOL_MINT, amountIn: 10_000_000n, slug: "acme", fetch: steep.f })).rejects.toThrow(/6.0%/);
  });
});

describe("reading a burn back from chain", () => {
  const transferToDead = (amount: bigint, token = TOKEN) => ({
    address: token,
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", `0x${"0".repeat(64)}`, `0x${DEAD_ADDRESS.slice(2).toLowerCase().padStart(64, "0")}`],
    data: `0x${amount.toString(16).padStart(64, "0")}`,
  });
  const tagged = (call: Hex, slug = "acme") => concatHex([call, evmBurnSuffix(slug)]);
  const client = (over: { input?: Hex; to?: string; value?: bigint; status?: string; logs?: unknown[] } = {}) =>
    ({
      getTransaction: async () => ({ chainId: 8453, to: over.to ?? KYBER_ROUTER, input: over.input ?? tagged(kyberCall()), value: over.value ?? 10n ** 16n, from: SENDER }),
      getTransactionReceipt: async () => ({ status: over.status ?? "success", blockNumber: 10n, logs: over.logs ?? [transferToDead(100_000n)] }),
      getBlockNumber: async () => 20n,
      getBlock: async () => ({ timestamp: 1_800_000_000n }),
    }) as never;
  const args = { chain: "base" as const, chainId: 8453, hash: `0x${"1".repeat(64)}` as Hex, token: TOKEN, slug: "acme", native: nativeAsset("base") };

  it("EVM: counts the native coin paid and the tokens that reached the dead address", async () => {
    expect(await checkEvmBurn({ ...args, client: client() })).toMatchObject({ status: "confirmed", amount: 10n ** 16n, burned: 100_000n, from: SENDER });
  });
  it("EVM: only the jar named in the call can record it", async () => {
    expect(await checkEvmBurn({ ...args, client: client({ input: kyberCall() }) })).toMatchObject({ status: "rejected", reason: "This Buy & burn was made for another jar" });
    expect(await checkEvmBurn({ ...args, client: client({ input: tagged(kyberCall(), "other") }) })).toMatchObject({ status: "rejected", reason: "This Buy & burn was made for another jar" });
  });
  it("EVM: another executor, less than the minimum burned, or odd logs: not counted", async () => {
    expect((await checkEvmBurn({ ...args, client: client({ input: tagged(kyberCall({}, 0n, { callTarget: SENDER })) }) })).status).toBe("rejected");
    expect((await checkEvmBurn({ ...args, client: client({ logs: [transferToDead(98_999n)] }) })).status).toBe("rejected");
    const odd = { ...transferToDead(0n), data: `0x${"f".repeat(80)}` };
    expect(await checkEvmBurn({ ...args, client: client({ logs: [odd, transferToDead(100_000n)] }) })).toMatchObject({ status: "confirmed", burned: 100_000n });
  });
  it("EVM: not a KyberSwap burn, nothing burned, or failed: not counted", async () => {
    expect((await checkEvmBurn({ ...args, client: client({ input: tagged(kyberCall({ dstReceiver: SENDER })) }) })).status).toBe("rejected");
    expect((await checkEvmBurn({ ...args, client: client({ logs: [transferToDead(5n, SENDER)] }) })).status).toBe("rejected");
    expect((await checkEvmBurn({ ...args, client: client({ status: "reverted" }) })).status).toBe("rejected");
  });

  const parsedTx = (over: { burnMint?: string; burnAuthority?: string; routeData?: Uint8Array; err?: unknown; memo?: string | null; burned?: string; extra?: unknown[] } = {}) =>
    ({
      getParsedTransaction: async () => ({
        blockTime: 1_800_000_000,
        meta: { err: over.err ?? null },
        transaction: {
          message: {
            accountKeys: [{ pubkey: payer }],
            instructions: [
              { programId: SystemProgram.programId, program: "system", parsed: { type: "transfer", info: {} } },
              { programId: new PublicKey(JUPITER_PROGRAM), accounts: routeAccounts(), data: base58(over.routeData ?? routeData("route", 10_000_000n, 31_729n)) },
              { programId: TOKEN_PROGRAM_ID, program: "spl-token", parsed: { type: "burnChecked", info: { mint: over.burnMint ?? mint.toBase58(), authority: over.burnAuthority ?? payer.toBase58(), tokenAmount: { amount: over.burned ?? "31411" } } } },
              ...(over.memo === null ? [] : [{ programId: new PublicKey(MEMO_PROGRAM), program: "spl-memo", parsed: over.memo ?? "tipjar:acme" }]),
              ...(over.extra ?? []),
            ],
          },
        },
      }),
    }) as never;
  const inputs = [{ mint: WSOL_MINT, asset: nativeAsset("solana") }];

  it("Solana: counts the route's in-amount and the tipper's burn of the jar's mint", async () => {
    expect(await checkSolanaBurn({ connection: parsedTx(), signature: "x", mint: mint.toBase58(), slug: "acme", inputs })).toMatchObject({ status: "confirmed", amount: 10_000_000n, burned: 31_411n, from: payer.toBase58() });
  });
  it("Solana: counts a burn with the Lighthouse checks Phantom adds", async () => {
    // The real Lighthouse program id, as in the DerpyAF burn of 2026-12-31 that was refused while
    // this constant held a wrong id. Written out here so the constant cannot drift again.
    const lighthouse = { programId: new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"), accounts: [payer], data: "Bh57PKcy4G" };
    expect(await checkSolanaBurn({ connection: parsedTx({ extra: [lighthouse, lighthouse] }), signature: "x", mint: mint.toBase58(), slug: "acme", inputs })).toMatchObject({ status: "confirmed" });
  });
  it("Solana: only the jar named in the Memo can record it", async () => {
    for (const memo of [null, "tipjar:other"]) {
      expect(await checkSolanaBurn({ connection: parsedTx({ memo }), signature: "x", mint: mint.toBase58(), slug: "acme", inputs })).toMatchObject({ status: "rejected", reason: "This Buy & burn was made for another jar" });
    }
  });
  it("Solana: another mint, another burner, a fee route or a failed tx: not counted", async () => {
    for (const over of [{ burnMint: rand().toBase58() }, { burnAuthority: rand().toBase58() }, { routeData: routeData("route", 1n, 1n, 100, 9) }, { err: { x: 1 } }]) {
      expect((await checkSolanaBurn({ connection: parsedTx(over), signature: "x", mint: mint.toBase58(), slug: "acme", inputs })).status, JSON.stringify(over)).toBe("rejected");
    }
    // less than the route's minimum burned
    expect((await checkSolanaBurn({ connection: parsedTx({ burned: "31410" }), signature: "x", mint: mint.toBase58(), slug: "acme", inputs })).status).toBe("rejected");
    // another program at the top level (a flash loan, a second DEX)
    const loan = { programId: rand(), accounts: [payer], data: "1" };
    expect((await checkSolanaBurn({ connection: parsedTx({ extra: [loan] }), signature: "x", mint: mint.toBase58(), slug: "acme", inputs })).status).toBe("rejected");
    // paid with a coin that is not ours (not SOL/USDC/USDT)
    expect((await checkSolanaBurn({ connection: parsedTx(), signature: "x", mint: mint.toBase58(), slug: "acme", inputs: [{ mint: usdc.toBase58(), asset: nativeAsset("solana") }] })).status).toBe("rejected");
  });
});

describe("a jar's Buy & burn setting", () => {
  it("is validated and named in what the owner signs", () => {
    const jar = parseJar({ slug: "acme", name: "Acme", wallets: { evm: { address: SENDER, chains: ["base"] } }, burn: { chain: "base", token: TOKEN.toLowerCase(), tipsOff: true } });
    expect(jar.burn).toEqual({ chain: "base", token: TOKEN, tipsOff: true });
    expect(walletsIntent(jar.wallets, jar.burn)).not.toBe(walletsIntent(jar.wallets));
    expect(walletsIntent(jar.wallets, undefined)).toBe(walletsIntent(jar.wallets)); // jars without it sign what they signed before
    expect(proofStatement("edit", "acme", { wallets: jar.wallets, burn: jar.burn }, "mainnet")).toContain(`Buy & burn: token ${TOKEN} on Base, plain tips switched off.`);
    expect(describeBurn(undefined, "mainnet")).toBe("No Buy & burn.");
  });
  it("refuses stablecoins, native coins and bad addresses", () => {
    expect(() => parseJarBurn({ chain: "base", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" })).toThrow(/not a stablecoin/);
    expect(() => parseJarBurn({ chain: "bnb", token: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c" })).toThrow(/not a stablecoin/);
    expect(() => parseJarBurn({ chain: "solana", token: WSOL_MINT })).toThrow(/not a stablecoin/);
    expect(() => parseJarBurn({ chain: "base", token: "0x532f27101965dd16442E59d40670FaF5eBB142E5" })).toThrow(/checksum/);
    expect(() => parseJarBurn({ chain: "mars", token: TOKEN })).toThrow(/network/);
  });
});

function base58(bytes: Uint8Array): string {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let s = "";
  while (n > 0n) {
    s = A[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}
