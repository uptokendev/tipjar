/**
 * The Tip Jar API.
 *
 *   GET  /api/health
 *   GET  /api/jars/:slug              public jar
 *   GET  /api/jars?token=<chain>:<address>     jars for this coin (their coin or Buy & burn token)
 *   GET  /api/jars?wallet=<address>            jars with this receiving wallet (My jars)
 *   GET  /api/slugs/:slug             is this name free?
 *   POST /api/logos                   upload a jar logo: the image file is the request body
 *   GET  /logos/:hash.png             an uploaded logo
 *   POST /api/challenges              message to sign for one wallet, one action, one jar
 *   POST /api/jars                    create a jar: every wallet on it must be proven
 *   PUT  /api/jars/:slug              change a jar: signed by a wallet already on it,
 *                                     and every newly added wallet proven too
 *   POST /api/tips                    record a tip: the page posts the transaction id
 *   GET  /api/jars/:slug/tips         recent tips and the total
 *   GET  /api/jars/:slug/tips/:chain/:tx       where one claimed tip stands (the page polls this)
 *   POST /api/jars/:slug/tips/:id/visibility   hide or show a message, or remove a tip (signed by the jar)
 *   GET  /api/jars/:slug/verification          website and GitHub verification, per place
 *   POST /api/jars/:slug/verification          read the tipjar.json files again now
 *   GET  /api/tokens/:chain/:address           a Buy & burn token: symbol, decimals, honeypot check
 *   GET  /badge/:slug.svg             README badge
 *   GET  /og/:slug.png                link preview picture (default.png: the generic one)
 *   GET  /og/beer/:chain/:tx.png      link preview picture of one listed beer
 *   POST /api/events                  analytics: what the page reports (analytics.ts)
 *   GET  /api/admin/stats             analytics numbers, with ADMIN_STATS_TOKEN only
 *
 * Money never passes through here. The worst a bug could do is point a jar at the
 * wrong wallet, so every rule below is about who may set a receiving address.
 *
 *   GET  /api/jars/:slug/x            the X check of a coin jar: the coin's official X, the approval
 *   POST /api/x/start                 Sign in with X to approve a coin jar (form post from the jar page)
 *   GET  /api/x/callback              X sends the browser back here
 *   GET  /api/jars/:slug/x-link       the X badge of a jar without a coin (xlink.ts); the same
 *                                     start and callback, with purpose=link
 *
 * A jar that names a coin (`coin`, or a Buy & burn token) takes plain beers only once the owner
 * registry names one of its wallets as that coin's owner, or the coin's official X account
 * signed in and approved the jar (xowner.ts).
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  buildProofMessage,
  CHAINS,
  cleanTipText,
  parseJarCoin,
  jarCoin,
  isChainKey,
  jarChains,
  jarRecipient,
  normalizeTxHash,
  proofIntent,
  TipHashError,
  TipTextError,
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
  type ChainKey,
  type EvmChainKey,
  type Jar,
  type ProofAction,
  type ProofKind,
  walletsIntent,
} from "@tipjar/core";
import { createAnalytics, EVENT_MAX_BYTES, EventError, isBot, parseEvent, statsRange, type Analytics } from "./analytics.js";
import { badgeSvg, compactUsd } from "./badge.js";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import type { Config } from "./config.js";
import type { Db, Queryable } from "./db.js";
import { ProofError, verifyEvmProof, verifySolanaProof, type EvmVerifier } from "./proofs.js";
import { LogoError, makeLogo, ownLogoId, UPLOAD_MAX_BYTES } from "./logo.js";
import { RateLimiter } from "./ratelimit.js";
import { createRpcProxy, rpcCallCount, RpcProxyError, type RpcProxy } from "./rpcproxy.js";
import { createShare, raised, type ShareService } from "./share.js";
import {
  getChallenges,
  getJar,
  getLogo,
  insertChallenge,
  insertJar,
  insertProof,
  latestProof,
  markChallengesUsed,
  rowToJar,
  rowToPublicJar,
  jarsByCoin,
  jarsByWallet,
  releaseLogo,
  saveLogo,
  updateJar,
  useLogo,
  type ChallengeRow,
  type JarRow,
} from "./store.js";
import { TipBusyError, UNPROVEN_TIP_REASON, type TipGate, type TipService, type TipState } from "./tips.js";
import type { TokenInfoService } from "./tokens.js";
import type { OwnerAnswer } from "./owners.js";
import type { KnownXApproval, VerificationRow, VerificationService } from "./verifications.js";
import type { XApprovals } from "./xapprovals.js";
import type { XOwner } from "./xowner.js";
import { lapseChangedLink, type XLinkRow, type XLinks } from "./xlink.js";
import { clearSignInCookie } from "./xauth.js";

export class ApiError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 415 | 429 | 503, message: string) {
    super(message);
  }
}

export interface AppDeps {
  db: Db;
  config: Config;
  evmVerifier: EvmVerifier;
  tips: TipService;
  verifications: VerificationService;
  tokens: TokenInfoService;
  now?: () => Date;
  limiter?: RateLimiter;
  /** RPC for the browser; defaults to the instance's own providers. */
  rpcProxy?: RpcProxy;
  /** Link previews; pass the same one to serveWeb so pages and pictures agree. */
  share?: ShareService;
  /** "Prove with X" (config.x set): the sign-in, and the approvals it stores. */
  xOwner?: XOwner;
  xApprovals?: XApprovals;
  /** The X badge of jars without a coin (X_BEARER_TOKEN set). */
  xLinks?: XLinks;
  /** Pass the same one as the cleanup job. */
  analytics?: Analytics;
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

/**
 * The rate-limit key for an address. One IPv6 user usually holds a whole /64, so limits
 * apply per /64; IPv4 (also IPv4-mapped IPv6) per address.
 */
export function limitKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export function createApp(deps: AppDeps) {
  const { db, config, evmVerifier, tips, verifications, tokens } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = deps.limiter ?? new RateLimiter();
  const rpcProxy = deps.rpcProxy ?? createRpcProxy({ network: config.network, overrides: config.rpcOverrides });
  const share = deps.share ?? createShare({ db, tips, verifications, publicUrl: config.publicUrl, network: config.network, webOrigins: config.webOrigins, now, xLinks: deps.xLinks });
  const analytics = deps.analytics ?? createAnalytics({ db, now, verifications, xLinks: deps.xLinks });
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
  // API answers are data, not pages: a crawler may read them (robots.txt) but not list them.
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("x-robots-tag", "noindex");
  });
  const smallBody = bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ error: "Request too large" }, 413) });
  app.use("/api/*", (c, next) => (c.req.path === "/api/logos" ? next() : smallBody(c, next))); // /api/logos has its own cap

  const clientIp = (c: Context) => {
    let ip: string | undefined;
    if (config.trustProxy) {
      // The entry our own proxy appended is the last one; anything before it is client-supplied.
      ip = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
    }
    if (!ip) {
      const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
      ip = env?.incoming?.socket?.remoteAddress ?? "local";
    }
    return limitKey(ip);
  };
  const limit = (c: Context, bucket: string, max: number, windowMs: number) => {
    if (!limiter.take(`${bucket}:${clientIp(c)}`, max, windowMs)) throw new ApiError(429, "Too many requests. Wait a few minutes and try again.");
  };

  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json({ error: err.message }, err.status);
    if (err instanceof RpcProxyError) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: err.message } }, err.status);
    if (err instanceof LogoError) return c.json({ error: err.message }, err.status);
    if (err instanceof TipBusyError) return c.json({ error: err.message }, 503);
    if (
      err instanceof JarError ||
      err instanceof ProofError ||
      err instanceof EvmTipError ||
      err instanceof SolanaTipError ||
      err instanceof TipTextError ||
      err instanceof TipHashError
    ) {
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof EventError) return c.json({ error: `Bad event: ${err.message}` }, 400);
    if (err instanceof SyntaxError) return c.json({ error: "Body must be JSON" }, 400);
    console.error(err);
    return c.json({ error: "Something went wrong on our side" }, 500);
  });

  // How often link preview pictures are fetched (crawlers included: they are what shows a card).
  // Wraps every /og/ route; a failed count never touches the picture.
  app.use("/og/*", async (c, next) => {
    await next();
    if (c.req.method !== "GET" || c.res.status !== 200) return;
    const path = c.req.path.toLowerCase();
    const kind = path.startsWith("/og/beer/") ? "beer" : path === "/og/default.png" ? "default" : "jar";
    await analytics.countCard(kind).catch((e) => console.error("card count", e));
  });

  // What the page reports about its own visit. Public, so: this site's pages only, small,
  // rate limited, every field checked (analytics.ts). Bots are answered and not counted.
  const ownHosts = [config.publicUrl, ...config.webOrigins].map((o) => new URL(o).hostname.replace(/^www\./, ""));
  app.post("/api/events", bodyLimit({ maxSize: EVENT_MAX_BYTES, onError: (c) => c.json({ error: "Request too large" }, 413) }), async (c) => {
    const origin = c.req.header("origin");
    if (!origin || !config.webOrigins.includes(origin)) throw new ApiError(403, "Unknown site");
    const ua = c.req.header("user-agent") ?? "";
    if (isBot(ua)) return c.body(null, 204);
    limit(c, "events", 120, 60_000);
    limit(c, "events-day", 5_000, 24 * 60 * 60_000);
    // All visitors together: the most a day of made-up events can add to the database.
    if (!limiter.take("events-all", 500_000, 24 * 60 * 60_000)) throw new ApiError(429, "Too many requests");
    // sendBeacon posts the JSON as text, so the content type is not looked at.
    const event = parseEvent(JSON.parse(await c.req.text()), ownHosts);
    const country = config.trustProxy ? c.req.header("cf-ipcountry") : undefined;
    await analytics.record(event, { ip: clientIp(c), ua, country });
    return c.body(null, 204);
  });

  // For the operator's own dashboard. Without ADMIN_STATS_TOKEN the route does not exist.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  app.get("/api/admin/stats", async (c) => {
    if (!config.adminStatsToken) return c.json({ error: "Not found" }, 404);
    limit(c, "stats", 60, 60_000);
    c.header("cache-control", "private, no-store");
    const given = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    // Digests have one length, so the comparison takes the same time for any guess.
    if (!timingSafeEqual(digest(given), digest(config.adminStatsToken))) throw new ApiError(401, "Wrong token");
    const range = statsRange(c.req.query("from"), c.req.query("to"), now());
    if (!range) throw new ApiError(400, "from and to must be days (YYYY-MM-DD), from first, at most 400 days");
    return c.json(await analytics.stats(range));
  });

  // xSignIn: "Prove with X" is set up here (X_CLIENT_ID); the jar editor only mentions it then.
  // xCallback: where X sends the browser back. The page offers X sign-in only when it runs on that
  // origin and its API on that host, since the sign-in cookie must reach the callback.
  app.get("/api/health", (c) => {
    const x = config.x && deps.xOwner ? config.x : undefined;
    // xLink: the X badge for jars without a coin is on (only said when it is), and how its
    // daily read of X is doing: a dead X_BEARER_TOKEN or no credits shows as failingSince.
    return c.json({ ok: true, network: config.network, xSignIn: !!x, xCallback: x?.redirectUri ?? null, ...(x && deps.xLinks?.enabled ? { xLink: true, xLinkRecheck: deps.xLinks.health() } : {}) });
  });

  /** A jar as the site and other services read it. Computed on every read, so a new proof shows by itself. */
  async function publicJar(row: JarRow, answer?: OwnerAnswer, rows?: VerificationRow[], x?: KnownXApproval, links?: Map<string, XLinkRow>) {
    rows ??= (await verifications.rowsForJars([row.id])).get(String(row.id))!;
    links ??= config.x ? await deps.xLinks?.liveForJars([row]) : undefined;
    const link = links?.get(String(row.id));
    const [places, burnProof, owner] = await Promise.all([
      verifications.publicFor(row, rows),
      verifications.burnProof(row, answer, rows, x),
      verifications.ownerProof(row, answer, x),
    ]);
    // The X badge of a jar without a coin sits with the website and GitHub ones.
    const verified = link
      ? [...places, { kind: "x" as const, label: `@${link.handle}`, url: `https://x.com/${link.handle}`, verifiedAt: new Date(link.approved_at).toISOString() }]
      : places;
    // No networks: the jar switched plain tips off itself. With a coin: only for its owner, as
    // the registry knows it or as the coin's X account approved. A tipjar.json does not prove that.
    const jar = rowToJar(row);
    const tipsAllowed = jarChains(jar).length > 0 && (!jarCoin(jar) || owner !== null);
    return {
      ...rowToPublicJar(row),
      verified,
      burnProven: burnProof !== null,
      burnProof,
      tipsAllowed,
      ownerProof: owner?.proof ?? null,
      ownerX: owner?.proof === "x" ? owner.handle : null,
    };
  }

  /** Several jars at once: the verification rows and X approvals of all of them, one query each. */
  async function publicJars(rows: JarRow[], answer?: OwnerAnswer) {
    const [checks, xLive, links] = await Promise.all([
      verifications.rowsForJars(rows.map((r) => r.id)),
      deps.xApprovals?.liveForJars(rows),
      config.x ? deps.xLinks?.liveForJars(rows) : undefined,
    ]);
    return Promise.all(rows.map((r) => publicJar(r, answer, checks.get(String(r.id)), xLive ? (xLive.get(String(r.id)) ?? null) : undefined, links ?? new Map())));
  }

  // No signature: which wallets a jar pays is public already (on its page).
  async function walletJars(c: Context, wallet: string) {
    limit(c, "wallet", 60, 60_000);
    const value = wallet.trim();
    const kind: ProofKind = value.startsWith("0x") ? "evm" : "solana";
    // A bad address throws, which answers 400.
    const address = kind === "evm" ? normalizeEvmAddress(value) : parseSolanaAddress(value).toBase58();
    const jars = await publicJars(await jarsByWallet(db, kind, address));
    c.header("cache-control", "public, max-age=0, s-maxage=30");
    return c.json({ jars });
  }

  app.get("/api/jars", async (c) => {
    const wallet = c.req.query("wallet");
    if (wallet !== undefined && c.req.query("token") === undefined) return walletJars(c, wallet);
    limit(c, "read", 600, 60_000);
    const value = c.req.query("token") ?? "";
    const at = value.indexOf(":");
    if (at < 0) throw new ApiError(400, "token must be <network>:<address>");
    // Validated and normalised like a jar's coin.
    const coin = parseJarCoin({ chain: value.slice(0, at), token: value.slice(at + 1) })!;
    let rows = await jarsByCoin(db, coin.chain, coin.token);
    let answer: OwnerAnswer | undefined;
    if (rows.length) {
      // One registry lookup for the request: every row is for the same coin.
      answer = await verifications.owners(coin.chain, coin.token);
      const xJar = (await deps.xApprovals?.liveJarForCoin(coin.chain, coin.token)) ?? null;
      if (answer.owners.length || xJar) rows = await jarsByCoin(db, coin.chain, coin.token, answer.owners.map((o) => o.address), 20, xJar);
    }
    const jars = await publicJars(rows, answer);
    c.header("cache-control", "public, max-age=0, s-maxage=30");
    return c.json({ jars });
  });

  app.get("/api/jars/:slug", async (c) => {
    limit(c, "read", 600, 60_000);
    const row = await getJar(db, c.req.param("slug").toLowerCase());
    if (!row) throw new ApiError(404, "There is no jar with that name");
    c.header("cache-control", "public, max-age=0, s-maxage=30"); // browsers always ask again: a change shows at once
    return c.json(await publicJar(row));
  });

  // "Prove with X" (xowner.ts). Off (404) unless X_CLIENT_ID is set.
  const xOwner = config.x ? deps.xOwner : undefined;
  const xOff = () => new ApiError(404, "Sign in with X is not set up on this site");

  app.get("/api/jars/:slug/x", async (c) => {
    limit(c, "read", 600, 60_000);
    if (!xOwner) throw xOff();
    const row = await getJar(db, c.req.param("slug").toLowerCase());
    if (!row) throw new ApiError(404, "There is no jar with that name");
    const status = await xOwner.status(row);
    if (!status) throw new ApiError(404, "This jar names no coin");
    c.header("cache-control", "no-store");
    return c.json(status);
  });

  app.get("/api/jars/:slug/x-link", async (c) => {
    limit(c, "read", 600, 60_000);
    if (!xOwner) throw xOff();
    const row = await getJar(db, c.req.param("slug").toLowerCase());
    if (!row) throw new ApiError(404, "There is no jar with that name");
    const status = await xOwner.linkStatus(row);
    if (!status) throw new ApiError(404, "This jar cannot get the X badge");
    c.header("cache-control", "no-store");
    return c.json(status);
  });

  // A form post from the jar page's confirm screen (a top-level navigation, so the cookie is set
  // and the browser follows to X). Only this site's own pages (PUBLIC_URL, not every WEB_ORIGINS
  // entry): another page cannot send a visitor straight to X with our app, past the screen that
  // names the wallets.
  const xStartOrigin = new URL(config.publicUrl).origin;
  app.post("/api/x/start", async (c) => {
    if (!xOwner) throw xOff();
    if (c.req.header("origin") !== xStartOrigin) throw new ApiError(403, "Unknown site");
    const form = await c.req.parseBody();
    const slug = typeof form.slug === "string" ? form.slug.toLowerCase() : "";
    const version = typeof form.version === "string" && /^[0-9]{1,9}$/.test(form.version) ? Number(form.version) : NaN;
    if (!limiter.take(`x-start:${clientIp(c)}`, 10, 10 * 60_000)) return c.redirect(xOwner.resultUrl(`${slug}.`, "busy"), 303);
    const row = SLUG_RE.test(slug) ? await getJar(db, slug) : null;
    if (!row || !Number.isInteger(version)) throw new ApiError(404, "There is no jar with that name");
    // purpose=link: the X badge of a jar without a coin. Else the coin check.
    const link = form.purpose === "link";
    if (link && !deps.xLinks?.enabled) throw xOff();
    const next = link ? xOwner.startLink(row, version) : await xOwner.start(row, version);
    c.header("cache-control", "no-store");
    if (next.cookie) c.header("set-cookie", next.cookie);
    return c.redirect(next.location, 303);
  });

  app.get("/api/x/callback", async (c) => {
    if (!xOwner) throw xOff();
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer"); // the code is in this page's address
    const q = c.req.query();
    if (!limiter.take(`x-callback:${clientIp(c)}`, 10, 10 * 60_000)) return c.redirect(xOwner.resultUrl(q.state, "busy"), 303);
    try {
      const done = await xOwner.callback({ code: q.code, state: q.state, error: q.error }, c.req.header("cookie"));
      c.header("set-cookie", done.cookie);
      return c.redirect(done.location, 303);
    } catch (e) {
      // A browser is waiting on this page: send it back to the jar, never a bare error.
      console.error("x callback", (e as Error).message);
      c.header("set-cookie", clearSignInCookie());
      return c.redirect(xOwner.resultUrl(q.state, "failed"), 303);
    }
  });

  app.get("/api/tokens/:chain/:address", async (c) => {
    limit(c, "read", 600, 60_000);
    const chain = c.req.param("chain");
    // Validated like a jar's coin (also refuses stablecoins and native coins).
    const coin = parseJarCoin({ chain, token: c.req.param("address") })!;
    c.header("cache-control", "public, max-age=300");
    return c.json(await tokens.info(coin.chain, coin.token));
  });

  app.get("/api/jars/:slug/verification", async (c) => {
    limit(c, "read", 600, 60_000);
    const row = await getJar(db, c.req.param("slug").toLowerCase());
    if (!row) throw new ApiError(404, "There is no jar with that name");
    c.header("cache-control", "no-store");
    return c.json({ places: await verifications.statusFor(row) });
  });

  // No signature: the files are public and a check only reads them. Each jar is read at
  // most once per 30 s however many people press the button.
  app.post("/api/jars/:slug/verification", async (c) => {
    limit(c, "verify", 10, 10 * 60_000);
    const origin = c.req.header("origin");
    if (!origin || !config.webOrigins.includes(origin)) throw new ApiError(403, "Unknown site");
    const row = await getJar(db, checkSlug(c.req.param("slug").toLowerCase()));
    if (!row) throw new ApiError(404, "There is no jar with that name");
    c.header("cache-control", "no-store");
    if (!limiter.take(`verify-jar:${row.id}`, 1, 30_000)) return c.json({ places: await verifications.statusFor(row), recent: true });
    return c.json({ places: await verifications.checkJar(row, { fresh: true }) });
  });

  app.get("/api/slugs/:slug", async (c) => {
    limit(c, "read", 600, 60_000);
    const slug = c.req.param("slug").toLowerCase();
    if (!SLUG_RE.test(slug)) return c.json({ available: false, reason: "Use a-z, 0-9 and dashes, 3 to 40 characters" });
    if (isReservedSlug(slug)) return c.json({ available: false, reason: "That name is reserved" });
    const taken = await getJar(db, slug);
    return c.json(taken ? { available: false, reason: "That name is taken" } : { available: true });
  });

  // The request body is the image file itself; its content-type is ignored (the bytes decide).
  // Who is asking is checked before any of it is read.
  app.post(
    "/api/logos",
    async (c, next) => {
      const origin = c.req.header("origin");
      if (!origin || !config.webOrigins.includes(origin)) throw new ApiError(403, "Unknown site");
      limit(c, "logo", 20, 10 * 60_000);
      if (!limiter.take("logo-all", 2000, 60 * 60_000)) throw new ApiError(503, "The site is busy. Try again in a while.");
      await next();
    },
    bodyLimit({ maxSize: UPLOAD_MAX_BYTES, onError: (c) => c.json({ error: "The image is larger than 2 MB" }, 413) }),
    async (c) => {
      const { id, png } = await makeLogo(Buffer.from(await c.req.arrayBuffer()));
      await saveLogo(db, id, png, now());
      return c.json({ id, url: `${config.publicUrl}/logos/${id}.png` }, 201);
    },
  );

  const logoOrigins = [config.publicUrl, ...config.webOrigins];
  const logoId = (url: string | null | undefined) => (url ? ownLogoId(url, logoOrigins) : null);
  /** In the jar's write transaction: a link to a logo here must name one that exists, and keeps it. */
  async function keepLogo(q: Queryable, url: string | undefined) {
    const id = logoId(url);
    if (id !== null && (id === "" || !(await useLogo(q, id)))) throw new ApiError(400, "That logo is not on this site any more. Upload it again.");
  }

  app.post("/api/challenges", async (c) => {
    limit(c, "challenge", 30, 10 * 60_000);
    const origin = c.req.header("origin");
    if (!origin || !config.webOrigins.includes(origin)) throw new ApiError(403, "Unknown site");
    const body = (await c.req.json()) as Record<string, unknown>;

    const kind = body.kind;
    if (kind !== "evm" && kind !== "solana") throw new ApiError(400, "kind must be evm or solana");
    const action = body.action;
    if (action !== "create" && action !== "edit" && action !== "hide" && action !== "show" && action !== "remove") {
      throw new ApiError(400, "action must be create, edit, hide, show or remove");
    }
    const slug = checkSlug(typeof body.slug === "string" ? body.slug.toLowerCase() : body.slug);
    const address = kind === "evm" ? normalizeEvmAddress(String(body.address ?? "")) : parseSolanaAddress(String(body.address ?? "")).toBase58();

    let subject: { wallets?: Jar["wallets"]; burn?: Jar["burn"]; coin?: Jar["coin"]; tipId?: string };
    if (action === "hide" || action === "show" || action === "remove") {
      // Hiding a message or removing a tip: a wallet on the jar now signs for one tip of this jar.
      const current = await getJar(db, slug);
      if (!current) throw new ApiError(404, "There is no jar with that name");
      if (!jarWallets(rowToJar(current)).some((w) => w.kind === kind && w.address === address)) {
        throw new ApiError(403, "Sign with a wallet that is on this jar now");
      }
      const tip = await tips.get(db, current.id, String(body.tipId ?? ""));
      if (!tip || tip.status !== "confirmed") throw new ApiError(404, "There is no such tip on this jar");
      subject = { tipId: String(tip.id) };
    } else {
      // The receiving wallets the jar will have after this action. They are written into
      // the message, and the signature later only counts for a jar with exactly these.
      const next = parseJar({ slug, name: "x", wallets: body.wallets, burn: body.burn, coin: body.coin });
      subject = { wallets: next.wallets, ...(next.burn ? { burn: next.burn } : {}), ...(next.coin ? { coin: next.coin } : {}) };
    }
    const onNew = subject.wallets ? jarWallets({ slug, name: "x", wallets: subject.wallets }).some((w) => w.kind === kind && w.address === address) : false;

    if (action === "create") {
      if (isReservedSlug(slug)) throw new ApiError(400, "That name is reserved");
      if (await getJar(db, slug)) throw new ApiError(409, "That name is taken");
      if (!onNew) throw new ApiError(400, "This wallet is not one of the jar's wallets");
    } else if (action === "edit") {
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
    const message = buildProofMessage({ kind, address, action, slug, nonce, origin, evmChainId, network: config.network, ...subject, issuedAt, expiresAt });
    await insertChallenge(db, { nonce, kind, address, action, slug, message, intent: proofIntent(action, subject), expires_at: expiresAt }, issuedAt);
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
    slug: string,
    intent: string,
    chainsFor: (address: string) => EvmChainKey[],
  ): Promise<VerifiedProof[]> {
    const challenges = await getChallenges(db, inputs.map((p) => p.nonce));
    const byNonce = new Map(challenges.map((ch) => [ch.nonce, ch]));
    const t = now();
    const out: VerifiedProof[] = [];
    for (const input of inputs) {
      const ch = byNonce.get(input.nonce);
      if (!ch || ch.action !== action || ch.slug !== slug) throw new ApiError(400, "A signature does not belong to this jar. Sign again.");
      if (ch.used_at) throw new ApiError(409, "A signature was already used. Sign again.");
      if (new Date(ch.expires_at) <= t) throw new ApiError(400, "A signature expired (10 minutes). Sign again.");
      if (ch.intent !== intent) {
        throw new ApiError(400, action === "create" || action === "edit" ? "The wallets changed after you signed. Sign again." : "This signature is for another tip. Sign again.");
      }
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
    const proofs = await verifyProofs(inputs, "create", jar.slug, walletsIntent(jar.wallets, jar.burn, jar.coin), () => evmChains);

    // Every wallet on the jar is proven, and no proof is for a wallet that is not on it.
    const proven = new Set(proofs.map((p) => walletKey(p.challenge.kind, p.challenge.address)));
    const wanted = jarWallets(jar).map((w) => walletKey(w.kind, w.address));
    for (const w of wanted) if (!proven.has(w)) throw new ApiError(403, `Sign with the ${w.startsWith("evm") ? "EVM" : "Solana"} wallet to prove it is yours`);
    for (const p of proven) if (!wanted.includes(p)) throw new ApiError(400, "A signature is for a wallet that is not on this jar");

    const row = await db
      .tx(async (q) => {
        await consumeChallenges(q, proofs);
        await keepLogo(q, jar.logoUrl);
        const created = await insertJar(q, jar, now());
        await saveProofs(q, created.id, proofs);
        return created;
      })
      .catch((e: { code?: string }) => {
        if (e?.code === "23505") throw new ApiError(409, "That name is taken");
        throw e;
      });
    verifications.checkLater(row); // the project may have put the file up already
    return c.json(await publicJar(row), 201);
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
    const proofs = await verifyProofs(inputs, "edit", slug, walletsIntent(jar.wallets, jar.burn, jar.coin), (address) => {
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
    // Tippers' money buys the Buy & burn token: a new one is flagged like a new wallet. So is
    // another coin for the jar (or none), which changes who may take beers on it.
    const other = (a?: { chain: string; token: string }, b?: { chain: string; token: string }) => a?.chain !== b?.chain || a?.token !== b?.token;
    const coinChanged = other(before.burn, jar.burn) || other(jarCoin(before), jarCoin(jar));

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
      const walletsChanged = addressesChanged || coinChanged || (chainsChanged && contractWallet);
      await consumeChallenges(q, proofs);
      await keepLogo(q, jar.logoUrl);
      const updated = await updateJar(q, current.id, current.version, jar, now(), walletsChanged);
      if (!updated) throw new ApiError(409, "This jar changed while you were editing. Reload and try again.");
      await saveProofs(q, current.id, proofs);
      await lapseChangedLink(q, current.id, rowToJar(locked), jar, now());
      const oldLogo = logoId(current.logo_url);
      if (oldLogo && current.logo_url !== updated.logo_url) await releaseLogo(q, oldLogo);
      return updated;
    });
    // New wallets or links lose the badge until the files are read again: do that now.
    verifications.checkLater(row);
    return c.json(await publicJar(row));
  });

  app.post("/api/tips", async (c) => {
    limit(c, "tip", 60, 10 * 60_000);
    const origin = c.req.header("origin");
    if (!origin || !config.webOrigins.includes(origin)) throw new ApiError(403, "Unknown site");
    const body = (await c.req.json()) as Record<string, unknown>;
    const slug = checkSlug(typeof body.slug === "string" ? body.slug.toLowerCase() : body.slug);
    const row = await getJar(db, slug);
    if (!row) throw new ApiError(404, "There is no jar with that name");
    const jar = rowToJar(row);
    const chain = body.chain;
    const kind = body.kind === "burn" ? "burn" : "tip";
    if (kind === "burn") {
      if (!jar.burn || chain !== jar.burn.chain) throw new ApiError(400, "This jar does not take Buy & burn on that network");
    } else if (!isChainKey(chain) || !jarChains(jar).includes(chain)) {
      throw new ApiError(400, "This jar does not take tips on that network");
    }
    const hash = normalizeTxHash(chain as ChainKey, body.tx);
    const name = cleanTipText(body.name, "name");
    const message = cleanTipText(body.message, "message");
    const recipient = kind === "burn" ? jar.burn!.token : jarRecipient(jar, chain as ChainKey)!;
    // A jar with a coin takes beers only once its owner is verified for it. Burns are not affected.
    const gate: TipGate = kind === "tip" && jarCoin(jar) ? await verifications.tipGate(row.id) : "yes";
    const tip = await tips.claim({ jarId: row.id, chain: chain as ChainKey, hash, recipient, kind, name, message, gate });
    // Refused and not stored: it can be sent again once the jar takes beers.
    if (!tip) return c.json({ status: "rejected", reason: UNPROVEN_TIP_REASON });
    return c.json({ status: tip.status, ...(tip.reason ? { reason: tip.reason } : {}), tip: tips.toPublic(tip) });
  });

  app.get("/api/jars/:slug/tips", async (c) => {
    limit(c, "read", 600, 60_000);
    const row = await getJar(db, c.req.param("slug").toLowerCase());
    if (!row) throw new ApiError(404, "There is no jar with that name");
    const before = c.req.query("before") ?? null;
    if (before !== null && !/^[0-9]{1,18}$/.test(before)) throw new ApiError(400, "before must be a tip id");
    const max = Math.min(Math.max(Number(c.req.query("limit") ?? 20) || 20, 1), 50);
    // include=removed: for the jar's edit page, so a removed tip can be put back. Public, so removed
    // tips come without their name and message (rowToPublicTip).
    const list$ = c.req.query("include") === "removed" ? tips.manageFeed(row.id, before, max + 1) : tips.feed(row.id, before, max + 1);
    const burnToken = row.burn?.token;
    const [list, total, burned] = await Promise.all([list$, tips.totals(row.id), burnToken ? tips.burnTotals(row.id, burnToken) : null]);
    const page = list.slice(0, max);
    c.header("cache-control", "public, max-age=0, s-maxage=10");
    return c.json({ total, burned, tips: page.map(tips.toPublic), next: list.length > max ? String(page.at(-1)!.id) : null });
  });

  app.get("/api/jars/:slug/tips/:chain/:tx", async (c) => {
    limit(c, "read", 600, 60_000);
    const row = await getJar(db, c.req.param("slug").toLowerCase());
    if (!row) throw new ApiError(404, "There is no jar with that name");
    const chain = c.req.param("chain");
    if (!isChainKey(chain)) throw new ApiError(400, "Unknown network");
    const tip = await tips.status(row.id, chain, normalizeTxHash(chain, c.req.param("tx")));
    if (!tip) throw new ApiError(404, "This transaction was not claimed on this jar");
    c.header("cache-control", "no-store");
    return c.json({ status: tip.status, ...(tip.reason ? { reason: tip.reason } : {}), tip: tips.toPublic(tip) });
  });

  app.post("/api/jars/:slug/tips/:id/visibility", async (c) => {
    limit(c, "write", 20, 60 * 60_000);
    const slug = checkSlug(c.req.param("slug").toLowerCase());
    const current = await getJar(db, slug);
    if (!current) throw new ApiError(404, "There is no jar with that name");
    const body = (await c.req.json()) as Record<string, unknown>;
    const state = body.state as TipState;
    if (state !== "visible" && state !== "hidden" && state !== "removed") throw new ApiError(400, "state must be visible, hidden or removed");
    const action: ProofAction = state === "visible" ? "show" : state === "hidden" ? "hide" : "remove";
    const tip = await tips.get(db, current.id, c.req.param("id"));
    if (!tip || tip.status !== "confirmed") throw new ApiError(404, "There is no such tip on this jar");
    const inputs = parseProofInputs([body.proof]);
    const jar = rowToJar(current);
    const proofs = await verifyProofs(inputs, action, slug, proofIntent(action, { tipId: String(tip.id) }), () => jar.wallets.evm?.chains ?? []);

    const updated = await db.tx(async (q) => {
      // The signer must still be on the jar when the change is written.
      const locked = await getJar(q, slug, true);
      const onJar = new Set(jarWallets(rowToJar(locked!)).map((w) => walletKey(w.kind, w.address)));
      if (!proofs.every((p) => onJar.has(walletKey(p.challenge.kind, p.challenge.address)))) {
        throw new ApiError(403, "Sign with a wallet that is on this jar now");
      }
      if (locked!.evm_address && proofs.some((p) => p.method === "erc1271" && p.challenge.address === locked!.evm_address)) {
        const missing = locked!.evm_chains.filter((ch) => !proofs.some((p) => p.verifiedChains.includes(ch)));
        if (missing.length) throw new ApiError(409, "This jar changed while you were signing. Sign again.");
      }
      await consumeChallenges(q, proofs);
      await saveProofs(q, current.id, proofs);
      return tips.setState(q, tip.id, state);
    });
    return c.json({ tip: tips.toPublic(updated) });
  });

  // The page's chain reads and sends, through the instance's own RPC (keys stay on the server).
  // Confirming a transaction polls about once a second, so the limit leaves room for a few at once.
  // Only this site's pages: an Origin from the list and a JSON body (a cross-site page cannot send
  // that without a CORS preflight, which is refused). Every call in a batch counts, per visitor and
  // in total, so the provider quota cannot be spent by one visitor or by a crowd.
  app.post("/api/rpc/:chain", async (c) => {
    const origin = c.req.header("origin");
    if (!origin || !config.webOrigins.includes(origin)) throw new ApiError(403, "Unknown site");
    if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json")) throw new ApiError(415, "Send JSON");
    const body = await c.req.json();
    const calls = rpcCallCount(body);
    for (let i = 0; i < calls; i++) {
      limit(c, "rpc", 300, 60_000);
      if (!limiter.take("rpc-all", config.rpcProxyPerMinute, 60_000)) throw new ApiError(503, "The site is busy. Try again in a minute.");
    }
    return c.json(await rpcProxy.forward(c.req.param("chain"), body));
  });

  app.get("/badge/:file", async (c) => {
    limit(c, "read", 600, 60_000);
    const file = c.req.param("file").toLowerCase();
    const slug = file.endsWith(".svg") ? file.slice(0, -4) : "";
    const row = SLUG_RE.test(slug) ? await getJar(db, slug) : null;
    c.header("content-type", "image/svg+xml; charset=utf-8");
    c.header("x-content-type-options", "nosniff");
    if (!row) {
      c.header("cache-control", "public, max-age=60");
      return c.body(badgeSvg("not found", { found: false }), 404);
    }
    const total = await raised(tips, row);
    c.header("cache-control", "public, max-age=300");
    return c.body(badgeSvg(total.count > 0 ? `${compactUsd(total.usdCents)} from ${total.count}` : "buy one"));
  });

  app.get("/logos/:file{[0-9a-f]{64}\\.png}", async (c) => {
    limit(c, "logos", 1200, 60_000);
    c.header("x-content-type-options", "nosniff");
    const png = await getLogo(db, c.req.param("file").slice(0, -4));
    if (!png) return c.json({ error: "Not found" }, 404);
    c.header("content-type", "image/png");
    c.header("cache-control", "public, max-age=31536000, immutable");
    return c.body(new Uint8Array(png));
  });
  app.get("/logos/*", (c) => c.json({ error: "Not found" }, 404));

  app.get("/og/beer/:chain/:file", async (c) => {
    limit(c, "og", 240, 60_000);
    const file = c.req.param("file"); // a Solana signature is case sensitive
    const png = file.endsWith(".png") ? await share.beerPng(c.req.param("chain").toLowerCase(), file.slice(0, -4)) : null;
    c.header("content-type", "image/png");
    c.header("x-content-type-options", "nosniff");
    c.header("cache-control", png ? "public, max-age=300" : "public, max-age=60");
    return c.body(png ?? (await share.defaultPng()), png ? 200 : 404);
  });

  app.get("/og/:file", async (c) => {
    limit(c, "og", 240, 60_000);
    const file = c.req.param("file").toLowerCase();
    const slug = file.endsWith(".png") ? file.slice(0, -4) : "";
    const jar = slug && slug !== "default" ? await share.jarPng(slug) : null;
    const found = jar !== null || slug === "default";
    c.header("content-type", "image/png");
    c.header("x-content-type-options", "nosniff");
    c.header("cache-control", found ? "public, max-age=300" : "public, max-age=60");
    return c.body(jar ?? (await share.defaultPng()), found ? 200 : 404);
  });

  return app;
}
