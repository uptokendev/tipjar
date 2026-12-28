/**
 * The Tip Jar API.
 *
 *   GET  /api/health
 *   GET  /api/jars/:slug              public jar
 *   GET  /api/slugs/:slug             is this name free?
 *   POST /api/challenges              message to sign for one wallet, one action, one jar
 *   POST /api/jars                    create a jar: every wallet on it must be proven
 *   PUT  /api/jars/:slug              change a jar: signed by a wallet already on it,
 *                                     and every newly added wallet proven too
 *
 * Money never passes through here. The worst a bug could do is point a jar at the
 * wrong wallet, so every rule below is about who may set a receiving address.
 */

import { randomBytes } from "node:crypto";
import {
  buildProofMessage,
  CHAINS,
  EVM_CHAIN_KEYS,
  EvmTipError,
  isReservedSlug,
  JarError,
  networkInfo,
  normalizeEvmAddress,
  parseJar,
  parseSolanaAddress,
  PROOF_TTL_SECONDS,
  SLUG_RE,
  SolanaTipError,
  type EvmChainKey,
  type Jar,
  type ProofAction,
  type ProofKind,
  walletsIntent,
} from "@tipjar/core";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import type { Config } from "./config.js";
import type { Db, Queryable } from "./db.js";
import { ProofError, verifyEvmProof, verifySolanaProof, type EvmVerifier } from "./proofs.js";
import { RateLimiter } from "./ratelimit.js";
import {
  getChallenges,
  getJar,
  insertChallenge,
  insertJar,
  insertProof,
  latestProof,
  markChallengesUsed,
  rowToJar,
  rowToPublicJar,
  updateJar,
  type ChallengeRow,
} from "./store.js";

export class ApiError extends Error {
  constructor(public status: 400 | 403 | 404 | 409 | 429, message: string) {
    super(message);
  }
}

export interface AppDeps {
  db: Db;
  config: Config;
  evmVerifier: EvmVerifier;
  now?: () => Date;
  limiter?: RateLimiter;
}

interface ProofInput {
  nonce: string;
  signature: string;
}

interface VerifiedProof {
  challenge: ChallengeRow;
  signature: string;
  method: "eoa" | "erc1271" | "ed25519";
  verifiedChains: EvmChainKey[];
}

const walletKey = (kind: ProofKind, address: string) => `${kind}:${address}`;

function jarWallets(jar: Jar): { kind: ProofKind; address: string }[] {
  const out: { kind: ProofKind; address: string }[] = [];
  if (jar.wallets.evm) out.push({ kind: "evm", address: jar.wallets.evm.address });
  if (jar.wallets.solana) out.push({ kind: "solana", address: jar.wallets.solana.address });
  return out;
}

function checkSlug(slug: unknown): string {
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) throw new ApiError(400, "Names may only use a-z, 0-9 and dashes, 3 to 40 characters");
  return slug;
}

function parseProofInputs(value: unknown): ProofInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new ApiError(400, "Sign with your wallet first");
  if (value.length > 4) throw new ApiError(400, "Too many signatures");
  const out = value.map((p) => {
    const nonce = (p as ProofInput)?.nonce;
    const signature = (p as ProofInput)?.signature;
    if (typeof nonce !== "string" || typeof signature !== "string" || signature.length > 20_000) throw new ApiError(400, "Malformed signature");
    return { nonce, signature };
  });
  if (new Set(out.map((p) => p.nonce)).size !== out.length) throw new ApiError(400, "The same signature was sent twice");
  return out;
}

export function createApp(deps: AppDeps) {
  const { db, config, evmVerifier } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = deps.limiter ?? new RateLimiter();
  const app = new Hono();

  app.use(
    "/api/*",
    cors({
      origin: (origin) => (config.webOrigins.includes(origin) ? origin : null),
      allowMethods: ["GET", "POST", "PUT"],
      allowHeaders: ["content-type"],
      maxAge: 600,
    }),
  );
  app.use("/api/*", bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ error: "Request too large" }, 413) }));

  const clientIp = (c: Context) => {
    if (config.trustProxy) {
      // The entry our own proxy appended is the last one; anything before it is client-supplied.
      const fwd = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
      if (fwd) return fwd;
    }
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
    return env?.incoming?.socket?.remoteAddress ?? "local";
  };
  const limit = (c: Context, bucket: string, max: number, windowMs: number) => {
    if (!limiter.take(`${bucket}:${clientIp(c)}`, max, windowMs)) throw new ApiError(429, "Too many requests. Wait a few minutes and try again.");
  };

  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json({ error: err.message }, err.status);
    if (err instanceof JarError || err instanceof ProofError || err instanceof EvmTipError || err instanceof SolanaTipError) {
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof SyntaxError) return c.json({ error: "Body must be JSON" }, 400);
    console.error(err);
    return c.json({ error: "Something went wrong on our side" }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true, network: config.network }));

  app.get("/api/jars/:slug", async (c) => {
    limit(c, "read", 600, 60_000);
    const row = await getJar(db, c.req.param("slug").toLowerCase());
    if (!row) throw new ApiError(404, "There is no jar with that name");
    c.header("cache-control", "public, max-age=30");
    return c.json(rowToPublicJar(row));
  });

  app.get("/api/slugs/:slug", async (c) => {
    limit(c, "read", 600, 60_000);
    const slug = c.req.param("slug").toLowerCase();
    if (!SLUG_RE.test(slug)) return c.json({ available: false, reason: "Use a-z, 0-9 and dashes, 3 to 40 characters" });
    if (isReservedSlug(slug)) return c.json({ available: false, reason: "That name is reserved" });
    const taken = await getJar(db, slug);
    return c.json(taken ? { available: false, reason: "That name is taken" } : { available: true });
  });

  app.post("/api/challenges", async (c) => {
    limit(c, "challenge", 30, 10 * 60_000);
    const origin = c.req.header("origin");
    if (!origin || !config.webOrigins.includes(origin)) throw new ApiError(403, "Unknown site");
    const body = (await c.req.json()) as Record<string, unknown>;

    const kind = body.kind;
    if (kind !== "evm" && kind !== "solana") throw new ApiError(400, "kind must be evm or solana");
    const action = body.action;
    if (action !== "create" && action !== "edit") throw new ApiError(400, "action must be create or edit");
    const slug = checkSlug(typeof body.slug === "string" ? body.slug.toLowerCase() : body.slug);
    const address = kind === "evm" ? normalizeEvmAddress(String(body.address ?? "")) : parseSolanaAddress(String(body.address ?? "")).toBase58();
    // The receiving wallets the jar will have after this action. They are written into
    // the message, and the signature later only counts for a jar with exactly these.
    const wallets = parseJar({ slug, name: "x", wallets: body.wallets }).wallets;
    const onNew = jarWallets({ slug, name: "x", wallets }).some((w) => w.kind === kind && w.address === address);

    if (action === "create") {
      if (isReservedSlug(slug)) throw new ApiError(400, "That name is reserved");
      if (await getJar(db, slug)) throw new ApiError(409, "That name is taken");
      if (!onNew) throw new ApiError(400, "This wallet is not one of the jar's wallets");
    } else {
      const current = await getJar(db, slug);
      if (!current) throw new ApiError(404, "There is no jar with that name");
      const onCurrent = jarWallets(rowToJar(current)).some((w) => w.kind === kind && w.address === address);
      if (!onNew && !onCurrent) throw new ApiError(400, "This wallet is not on the jar now and is not being added");
    }

    const ourChainIds = EVM_CHAIN_KEYS.map((k) => networkInfo(k, config.network).chainId!);
    const requested = Number(body.evmChainId);
    const evmChainId = ourChainIds.includes(requested) ? requested : networkInfo("ethereum", config.network).chainId!;

    const issuedAt = now();
    const expiresAt = new Date(issuedAt.getTime() + PROOF_TTL_SECONDS * 1000);
    const nonce = randomBytes(16).toString("hex");
    const message = buildProofMessage({ kind, address, action, slug, nonce, origin, evmChainId, network: config.network, wallets, issuedAt, expiresAt });
    await insertChallenge(db, { nonce, kind, address, action, slug, message, intent: walletsIntent(wallets), expires_at: expiresAt }, issuedAt);
    return c.json({ nonce, message, expiresAt: expiresAt.toISOString() });
  });

  /**
   * Checks each signature against its stored challenge. `chainsFor` gives the EVM chains
   * a wallet must be proven on (used for smart-contract wallets). Read-only: the
   * challenges are locked and consumed later, inside the write transaction.
   */
  async function verifyProofs(
    inputs: ProofInput[],
    action: ProofAction,
    jar: Jar,
    chainsFor: (address: string) => EvmChainKey[],
  ): Promise<VerifiedProof[]> {
    const slug = jar.slug;
    const intent = walletsIntent(jar.wallets);
    const challenges = await getChallenges(db, inputs.map((p) => p.nonce));
    const byNonce = new Map(challenges.map((ch) => [ch.nonce, ch]));
    const t = now();
    const out: VerifiedProof[] = [];
    for (const input of inputs) {
      const ch = byNonce.get(input.nonce);
      if (!ch || ch.action !== action || ch.slug !== slug) throw new ApiError(400, "A signature does not belong to this jar. Sign again.");
      if (ch.used_at) throw new ApiError(409, "A signature was already used. Sign again.");
      if (new Date(ch.expires_at) <= t) throw new ApiError(400, "A signature expired (10 minutes). Sign again.");
      if (ch.intent !== intent) throw new ApiError(400, "The wallets changed after you signed. Sign again.");
      if (ch.kind === "evm") {
        const r = await verifyEvmProof({ address: ch.address, message: ch.message, signature: input.signature, chains: chainsFor(ch.address), network: config.network, verifier: evmVerifier });
        out.push({ challenge: ch, signature: input.signature, ...r });
      } else {
        verifySolanaProof({ address: ch.address, message: ch.message, signature: input.signature });
        out.push({ challenge: ch, signature: input.signature, method: "ed25519", verifiedChains: [] });
      }
    }
    if (new Set(out.map((p) => walletKey(p.challenge.kind, p.challenge.address))).size !== out.length) {
      throw new ApiError(400, "Two signatures are for the same wallet");
    }
    return out;
  }

  /** Locks the challenges, refuses if any was used or expired meanwhile, then marks them used. */
  async function consumeChallenges(q: Queryable, proofs: VerifiedProof[]) {
    const nonces = proofs.map((p) => p.challenge.nonce);
    const locked = await getChallenges(q, nonces, true);
    const t = now();
    if (locked.length !== nonces.length || locked.some((ch) => ch.used_at || new Date(ch.expires_at) <= t)) {
      throw new ApiError(409, "A signature was already used or expired. Sign again.");
    }
    await markChallengesUsed(q, nonces, t);
  }

  async function saveProofs(q: Queryable, jarId: string, proofs: VerifiedProof[]) {
    const t = now();
    for (const p of proofs) {
      await insertProof(
        q,
        { jarId, kind: p.challenge.kind, address: p.challenge.address, action: p.challenge.action, nonce: p.challenge.nonce, message: p.challenge.message, signature: p.signature, method: p.method, verifiedChains: p.verifiedChains },
        t,
      );
    }
  }

  app.post("/api/jars", async (c) => {
    limit(c, "write", 20, 60 * 60_000);
    const body = (await c.req.json()) as Record<string, unknown>;
    const jar = parseJar(body.jar);
    if (isReservedSlug(jar.slug)) throw new ApiError(400, "That name is reserved");
    const inputs = parseProofInputs(body.proofs);
    if (await getJar(db, jar.slug)) throw new ApiError(409, "That name is taken");

    const evmChains = jar.wallets.evm?.chains ?? [];
    const proofs = await verifyProofs(inputs, "create", jar, () => evmChains);

    // Every wallet on the jar is proven, and no proof is for a wallet that is not on it.
    const proven = new Set(proofs.map((p) => walletKey(p.challenge.kind, p.challenge.address)));
    const wanted = jarWallets(jar).map((w) => walletKey(w.kind, w.address));
    for (const w of wanted) if (!proven.has(w)) throw new ApiError(403, `Sign with the ${w.startsWith("evm") ? "EVM" : "Solana"} wallet to prove it is yours`);
    for (const p of proven) if (!wanted.includes(p)) throw new ApiError(400, "A signature is for a wallet that is not on this jar");

    const row = await db
      .tx(async (q) => {
        await consumeChallenges(q, proofs);
        const created = await insertJar(q, jar, now());
        await saveProofs(q, created.id, proofs);
        return created;
      })
      .catch((e: { code?: string }) => {
        if (e?.code === "23505") throw new ApiError(409, "That name is taken");
        throw e;
      });
    return c.json(rowToPublicJar(row), 201);
  });

  app.put("/api/jars/:slug", async (c) => {
    limit(c, "write", 20, 60 * 60_000);
    const slug = checkSlug(c.req.param("slug").toLowerCase());
    const current = await getJar(db, slug);
    if (!current) throw new ApiError(404, "There is no jar with that name");
    const body = (await c.req.json()) as Record<string, unknown>;
    const jar = parseJar({ ...(body.jar as object), slug }); // the name of a jar never changes
    const inputs = parseProofInputs(body.proofs);

    const before = rowToJar(current);
    const newEvm = jar.wallets.evm;
    // An EVM proof is checked on every chain the wallet is on now AND every chain it will
    // be on. A smart-contract wallet only authorises a change if it passes on the chains
    // the jar lists today (the request cannot pick easier ones), and covers the new ones.
    const proofs = await verifyProofs(inputs, "edit", jar, (address) => {
      const chains = new Set<EvmChainKey>();
      if (address === before.wallets.evm?.address) before.wallets.evm.chains.forEach((c) => chains.add(c));
      if (address === newEvm?.address) newEvm.chains.forEach((c) => chains.add(c));
      return EVM_CHAIN_KEYS.filter((k) => chains.has(k));
    });

    const currentKeys = new Set(jarWallets(before).map((w) => walletKey(w.kind, w.address)));
    const proven = new Set(proofs.map((p) => walletKey(p.challenge.kind, p.challenge.address)));
    if (![...proven].some((k) => currentKeys.has(k))) {
      throw new ApiError(403, "Sign with a wallet that is on this jar now to change it");
    }
    const newKeys = jarWallets(jar).map((w) => walletKey(w.kind, w.address));
    for (const k of newKeys) {
      if (!currentKeys.has(k) && !proven.has(k)) throw new ApiError(403, "Sign with each new wallet to prove it is yours");
    }
    for (const k of proven) {
      if (!currentKeys.has(k) && !newKeys.includes(k)) throw new ApiError(400, "A signature is for a wallet that is not on this jar");
    }

    const addressesChanged = before.wallets.evm?.address !== newEvm?.address || before.wallets.solana?.address !== jar.wallets.solana?.address;
    const chainsChanged = walletsIntent(before.wallets) !== walletsIntent(jar.wallets);

    const row = await db.tx(async (q) => {
      const locked = await getJar(q, slug, true);
      if (!locked || locked.version !== current.version) {
        throw new ApiError(409, "This jar changed while you were editing. Reload and try again.");
      }
      let contractWallet = proofs.some((p) => p.challenge.kind === "evm" && p.method === "erc1271" && p.challenge.address === newEvm?.address);
      // A smart-contract EVM wallet kept from before, which did not sign now, must already
      // be proven on every chain it will be on. No record of its proof: refuse.
      if (newEvm && newEvm.address === before.wallets.evm?.address && !proven.has(walletKey("evm", newEvm.address))) {
        const last = await latestProof(q, current.id, "evm", newEvm.address);
        if (!last) throw new ApiError(403, "Sign again with the EVM wallet to keep it on this jar");
        if (last.method === "erc1271") {
          contractWallet = true;
          const missing = newEvm.chains.filter((ch) => !last.verified_chains.includes(ch));
          if (missing.length) {
            throw new ApiError(403, `This smart-contract wallet is not proven on ${missing.map((m) => CHAINS[m].name).join(", ")}. Sign again with it.`);
          }
        }
      }
      // For a smart-contract wallet, another chain can mean another owner: warn like a new wallet.
      const walletsChanged = addressesChanged || (chainsChanged && contractWallet);
      await consumeChallenges(q, proofs);
      const updated = await updateJar(q, current.id, current.version, jar, now(), walletsChanged);
      if (!updated) throw new ApiError(409, "This jar changed while you were editing. Reload and try again.");
      await saveProofs(q, current.id, proofs);
      return updated;
    });
    return c.json(rowToPublicJar(row));
  });

  return app;
}
