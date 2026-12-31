import { PGlite } from "@electric-sql/pglite";
import { pgliteDb } from "../src/pglite.js";
import { ed25519 } from "@noble/curves/ed25519";
import { Keypair } from "@solana/web3.js";
import type { BurnCheck, ChainKey, EvmChainKey, TipCheck, UsdPrice } from "@tipjar/core";
import type { TokenInfo } from "../src/tokens.js";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { migrate, pgDb, type Db } from "../src/db.js";
import type { EvmVerifier } from "../src/proofs.js";
import { RateLimiter } from "../src/ratelimit.js";
import { createTipService, type TipChecker } from "../src/tips.js";
import { createRpcProxy } from "../src/rpcproxy.js";
import { createShare } from "../src/share.js";
import type { LogoFetcher } from "../src/logo.js";
import type { OwnerRegistry } from "../src/owners.js";
import type { FetchedFile } from "../src/safefetch.js";
import { createVerificationService, type FileFetcher } from "../src/verifications.js";
import type { OfficialX, OfficialXService } from "../src/officialx.js";
import type { XClient, XUser } from "../src/xauth.js";
import { createXCheck } from "../src/xowner.js";

export const ORIGIN = "http://localhost:5173";

export type Signer =
  | { kind: "evm"; address: string; sign: (message: string) => Promise<string>; account: PrivateKeyAccount }
  | { kind: "solana"; address: string; sign: (message: string) => Promise<string> };

export function evmSigner(): Signer & { kind: "evm" } {
  const account = privateKeyToAccount(generatePrivateKey());
  return { kind: "evm", address: account.address, account, sign: (message) => account.signMessage({ message }) };
}

export function solanaSigner(): Signer {
  const kp = Keypair.generate();
  return {
    kind: "solana",
    address: kp.publicKey.toBase58(),
    sign: async (message) => Buffer.from(ed25519.sign(new TextEncoder().encode(message), kp.secretKey.slice(0, 32))).toString("base64"),
  };
}

export const X_APP = { clientId: "test-client", clientSecret: "test-secret", redirectUri: "https://buymeabeer.xyz/api/x/callback" };

export async function setup(
  opts: { onChain?: EvmVerifier["verifyOnChain"]; config?: Partial<Config>; checker?: TipChecker; start?: Date; fetchFile?: FileFetcher; fetchLogo?: LogoFetcher; ownerRegistry?: OwnerRegistry; officialX?: OfficialXService; xClient?: XClient; readXUsers?: (ids: string[]) => Promise<Map<string, string | null>> } = {},
) {
  // TEST_DATABASE_URL runs the same tests on a real Postgres with the production driver.
  // The schema is wiped first, so point it only at a throwaway database.
  let db: Db;
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    db = pgDb(url);
    await db.exec("drop schema if exists public cascade; create schema public;");
  } else {
    db = pgliteDb(new PGlite());
  }
  await migrate(db);
  let t = opts.start ?? new Date("2026-12-28T12:00:00.000Z");
  const clock = { now: () => t, advance: (ms: number) => (t = new Date(t.getTime() + ms)) };
  const onChainCalls: EvmChainKey[] = [];
  const config: Config = { network: "testnet", webOrigins: [ORIGIN], publicUrl: "https://buymeabeer.xyz", rpcProxyPerMinute: 3000, port: 0, trustProxy: false, rpcOverrides: {}, priceRpc: "", ...opts.config };
  // Fake chain: tests put what the chain "says" about a transaction here.
  const chainTx = new Map<string, TipCheck | (() => TipCheck)>();
  // Buy & burns the fake chain knows, by `${chain}:${hash}`.
  const chainBurn = new Map<string, BurnCheck>();
  const tokenInfo = new Map<string, Partial<TokenInfo>>();
  // What burned tokens sell for, in native units; default: plenty (worth what was paid). An Error: the service is down.
  const burnWorth: { value: bigint | Error } = { value: 10n ** 30n };
  const checks: string[] = [];
  const price = { ETH: 300_000_000_000n, BNB: 60_000_000_000n, SOL: 15_000_000_000n } as Record<string, bigint | null>; // $3000, $600, $150
  // Fake web: tests put what a URL serves here (a string is a 200, a function can throw or give any status).
  const web = new Map<string, string | (() => FetchedFile | Promise<FetchedFile>)>();
  const fetched: string[] = [];
  // Fake official X per coin (`${chain}:${token}`) and fake X sign-ins (code -> who signed in).
  const officialXs = new Map<string, OfficialX>();
  const officialAsked: { key: string; fresh: boolean }[] = [];
  const xUsers = new Map<string, XUser | Error>();
  const xCalls: string[] = [];
  const xHandles = new Map<string, string>();
  const xCheck = createXCheck({
    db,
    config,
    now: clock.now,
    // Who each X account number is now (the daily read of the X badge); missing: gone.
    readXUsers: opts.readXUsers ?? (async (ids) => new Map(ids.map((id) => [id, xHandles.get(id) ?? null]))),
    officialX: opts.officialX ?? {
      async lookup(chain, token, o) {
        officialAsked.push({ key: `${chain}:${token}`, fresh: !!o?.fresh });
        return officialXs.get(`${chain}:${token}`) ?? { status: "none", reason: "none" };
      },
    },
    client: opts.xClient ?? {
      async whoSignedIn(code, verifier, beforeMe) {
        xCalls.push(`${code}:${verifier}`);
        const u = xUsers.get(code);
        if (!u) throw new Error("unknown code"); // X refuses the code: no token, no users/me call
        beforeMe?.();
        if (u instanceof Error) throw u;
        return u;
      },
    },
  });
  const verifications = createVerificationService({
    db,
    xApprovals: xCheck.approvals,
    ownerRegistry: opts.ownerRegistry,
    now: clock.now,
    fetchFile:
      opts.fetchFile ??
      (async (url) => {
        fetched.push(url);
        const v = web.get(url);
        if (v === undefined) return { status: 404, body: "", url };
        return typeof v === "string" ? { status: 200, body: v, url } : v();
      }),
  });
  const tips = createTipService({
    db,
    tipGate: (jarId) => verifications.tipGate(jarId),
    network: "testnet",
    now: clock.now,
    checker: opts.checker ?? {
      async check(chain: ChainKey, hash: string, recipient: string) {
        checks.push(`${chain}:${hash}:${recipient}`);
        const v = chainTx.get(`${chain}:${hash}`);
        if (!v) return { status: "pending", reason: "Not on chain yet" };
        return typeof v === "function" ? v() : v;
      },
      async checkBurn(chain: ChainKey, hash: string, token: string, slug: string) {
        checks.push(`burn:${chain}:${hash}:${token}:${slug}`);
        return chainBurn.get(`${chain}:${hash}`) ?? { status: "pending", reason: "Not on chain yet" };
      },
    },
    burnValue: async () => {
      if (burnWorth.value instanceof Error) throw burnWorth.value;
      return burnWorth.value;
    },
    tokenMeta: async (chain, token) => ({ decimals: tokenInfo.get(`${chain}:${token}`)?.decimals ?? 9, symbol: tokenInfo.get(`${chain}:${token}`)?.symbol ?? "BURN" }),
    prices: {
      async price(symbol): Promise<UsdPrice> {
        const p = price[symbol];
        if (!p) throw new Error("no price");
        return { price: p, expo: -8, publishTime: 0 };
      },
    },
  });
  const tokens = {
    async info(chain: ChainKey, token: string): Promise<TokenInfo> {
      return { chain, token, exists: true, symbol: "BURN", name: "Burn Token", decimals: 9, risk: null, refused: null, ...tokenInfo.get(`${chain}:${token}`) };
    },
  };
  // Fake chain RPC behind the browser proxy: records what was passed on.
  const rpcForwarded: { url: string; body: unknown }[] = [];
  const rpcProxy = createRpcProxy({
    network: "testnet",
    overrides: {},
    fetch: (async (url: string, init: RequestInit) => {
      rpcForwarded.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x2a" }));
    }) as unknown as typeof fetch,
  });
  const share = createShare({ db, tips, verifications, publicUrl: config.publicUrl, network: config.network, webOrigins: config.webOrigins, now: clock.now, fetchLogo: opts.fetchLogo, xLinks: xCheck.links });
  const app = createApp({
    xOwner: xCheck.owner,
    xApprovals: xCheck.approvals,
    xLinks: xCheck.links,
    share,
    rpcProxy,
    tips,
    verifications,
    tokens,
    db,
    config,
    now: clock.now,
    limiter: new RateLimiter(() => t.getTime()),
    evmVerifier: {
      verifyOnChain: async (chain, address, message, signature) => {
        onChainCalls.push(chain);
        return opts.onChain ? opts.onChain(chain, address, message, signature) : false;
      },
    },
  });

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.request(path, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as any;
    return { status: res.status, body: json };
  }

  /** Gets a challenge for the signer, naming the jar's intended wallets, and signs it. */
  async function prove(signer: Signer, action: "create" | "edit" | "hide" | "show" | "remove", jar: { slug: string; wallets?: unknown; tipId?: string; [k: string]: unknown }) {
    const ch = await call("POST", "/api/challenges", { kind: signer.kind, address: signer.address, action, slug: jar.slug, wallets: jar.wallets, burn: jar.burn, coin: jar.coin, tipId: jar.tipId });
    if (ch.status !== 200) throw new Error(`challenge failed: ${ch.status} ${JSON.stringify(ch.body)}`);
    return { nonce: ch.body.nonce as string, signature: await signer.sign(ch.body.message), message: ch.body.message as string };
  }

  return { db, app, share, call, prove, clock, xCheck, officialXs, officialAsked, xUsers, xCalls, xHandles, config, onChainCalls, tips, chainTx, checks, price, verifications, web, fetched, chainBurn, tokenInfo, burnWorth, rpcForwarded, close: async () => {
    await verifications.settled(); // background checks after create/edit
    await db.close();
  } };
}

export function jarBody(slug: string, evm?: string, sol?: string, chains: EvmChainKey[] = ["base", "ethereum"]) {
  return {
    slug,
    name: "My Project",
    description: "Makes things.",
    links: { website: "https://example.org" },
    wallets: {
      ...(evm ? { evm: { address: evm, chains } } : {}),
      ...(sol ? { solana: { address: sol } } : {}),
    },
  };
}
