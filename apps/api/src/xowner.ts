/**
 * "Prove with X": the coin's official X account opens beers on a coin jar.
 *
 *   POST /api/x/start      (form: slug, version) from the jar page's confirm screen; sets the
 *                          sign-in cookie and sends the browser to X
 *   GET  /api/x/callback   X sends the browser back here; the jar page then shows the result
 *
 * Anyone may start a sign-in for any coin jar; only the coin's official X account (officialx.ts)
 * completes it. The confirm screen named the jar's receiving wallets, and the sign-in is bound to
 * the jar's version at that moment, so an approval always covers exactly the wallets shown.
 *
 * Results go back to the jar page as ?x=<result>: approved, taken (another X account, by X user
 * id, holds a live approval for the coin: saveApproval), wrong (&as=<who signed in>), none
 * (&why=<reason>), failed (the coin's X could not be read), cancelled, no_cookie (another
 * browser), expired, invalid, used, changed (the jar changed meanwhile), x_error (X did not
 * answer), busy. The page reads the coin's X from the API, never from the link.
 */

import { jarAddressKey, jarCoin, SLUG_RE, walletsIntent } from "@tipjar/core";
import type { Db } from "./db.js";
import type { Config } from "./config.js";
import { createOfficialX, rpcSolanaAccounts, type OfficialX, type OfficialXService } from "./officialx.js";
import { RateLimiter } from "./ratelimit.js";
import { getJarById, rowToJar, type JarRow } from "./store.js";
import { createXLinks, linkHandle, saveLinkApproval, xUserReader, type LinkLapseReason, type XLinks, type XUsersReader } from "./xlink.js";
import { createXApprovals, saveApproval, type XApprovals } from "./xapprovals.js";
import {
  authorizeUrl,
  clearSignInCookie,
  cookieKey,
  newSignIn,
  openSignIn,
  readCookie,
  sameState,
  sealSignIn,
  signInCookie,
  stateHash,
  X_COOKIE,
  XBusyError,
  createXClient,
  type XAppConfig,
  type XClient,
} from "./xauth.js";
import { sameHandle } from "./xhandle.js";

export type XResult = "approved" | "taken" | "wrong" | "none" | "failed" | "cancelled" | "no_cookie" | "expired" | "invalid" | "used" | "changed" | "x_error" | "busy";

/** What the jar page shows about the X check of a coin jar. */
export interface XStatus {
  coin: { chain: string; token: string };
  /** The jar's version: the confirm screen sends it back, so the sign-in covers the wallets it showed. */
  version: number;
  /** The jar's receiving wallets at that version: the confirm screen shows these, from this one answer. */
  wallets: { solana: { address: string } | null; evm: { address: string; chains: string[] } | null };
  official: { status: "found"; handle: string; source: "metadata" | "dexscreener" } | { status: "none"; reason: string } | { status: "failed" };
  approval: { handle: string; approvedAt: string; live: boolean; lapseReason: string | null } | null;
}

/** What the page shows about the X badge of a jar without a coin. */
export interface XLinkStatus {
  /** From the jar's X link; null: the link is empty or not a profile link. */
  handle: string | null;
  version: number;
  wallets: XStatus["wallets"];
  approval: { handle: string; approvedAt: string; live: boolean; lapseReason: LinkLapseReason | null } | null;
}

export interface XOwner {
  status(row: JarRow): Promise<XStatus | null>;
  /** null: the badge is off here, or the jar names a coin. */
  linkStatus(row: JarRow): Promise<XLinkStatus | null>;
  /** Like start(), for the X badge. */
  startLink(row: JarRow, version: number): { location: string; cookie?: string };
  /** Starts a sign-in. Returns where to send the browser and, when it goes to X, the cookie to set. */
  start(row: JarRow, version: number): Promise<{ location: string; cookie?: string }>;
  /** Finishes one. Always returns where to send the browser; the cookie is cleared. */
  callback(params: { code?: string; state?: string; error?: string }, cookieHeader: string | undefined): Promise<{ location: string; cookie: string }>;
  /** Where to send a browser that was turned away before anything ran (rate limits). */
  resultUrl(state: string | undefined, result: XResult): string;
}

export function createXOwner(deps: {
  db: Db;
  app: XAppConfig;
  officialX: OfficialXService;
  approvals: XApprovals;
  links: XLinks;
  client: XClient;
  publicUrl: string;
  now: () => Date;
  /** Asked once X gave a token, right before the paid users/me call (a site-wide cap); false: "busy". */
  mayCallX?: () => boolean;
}): XOwner {
  const { db, app, officialX, approvals, links, client, publicUrl, now } = deps;
  const key = cookieKey(app.clientSecret);

  const to = (slug: string | undefined, result: XResult, extra: Record<string, string> = {}) => {
    const q = new URLSearchParams({ x: result, ...extra });
    return slug && SLUG_RE.test(slug) ? `${publicUrl}/${slug}?${q}` : `${publicUrl}/?${q}`;
  };
  // The jar name at the front of a state: only ever used to pick which page to send the browser to.
  const slugOf = (state: string | undefined) => (typeof state === "string" && state.includes(".") ? state.slice(0, state.indexOf(".")) : undefined);
  const noneParams = (o: Extract<OfficialX, { status: "none" }>) => ({ why: o.reason });

  const walletsOf = (row: JarRow): XStatus["wallets"] => {
    const { wallets } = rowToJar(row);
    return {
      solana: wallets.solana ? { address: wallets.solana.address } : null,
      evm: wallets.evm ? { address: wallets.evm.address, chains: [...wallets.evm.chains] } : null,
    };
  };

  async function linkStatus(row: JarRow): Promise<XLinkStatus | null> {
    const jar = rowToJar(row);
    if (!links.enabled || jarCoin(jar)) return null;
    const found = await links.stateFor(row);
    return {
      handle: linkHandle(jar),
      version: row.version,
      wallets: walletsOf(row),
      approval: found && {
        handle: found.approval.handle,
        approvedAt: new Date(found.approval.approved_at).toISOString(),
        live: found.state.live,
        lapseReason: found.state.live ? null : found.state.reason,
      },
    };
  }

  function startLink(row: JarRow, version: number) {
    if (row.version !== version || !linkHandle(rowToJar(row))) return { location: to(row.slug, "changed") };
    const { signIn, challenge } = newSignIn({ jarId: String(row.id), slug: row.slug, version: row.version, chain: "", token: "", purpose: "link" }, now().getTime());
    return { location: authorizeUrl(app, signIn.state, challenge), cookie: signInCookie(sealSignIn(signIn, key)) };
  }

  /** Who signed in, counted against the site's hourly cap; else the result to show. */
  async function signedIn(slug: string, code: string, verifier: string): Promise<{ user: { id: string; username: string } } | { result: XResult }> {
    try {
      // The site-wide cap counts users/me calls only: a code X refuses costs nothing and does not count.
      const user = await client.whoSignedIn(code, verifier, () => {
        if (deps.mayCallX && !deps.mayCallX()) throw new XBusyError("too many X calls this hour");
      });
      return { user };
    } catch (e) {
      if (e instanceof XBusyError) return { result: "busy" };
      console.warn("x sign-in", slug, (e as Error).message);
      return { result: "x_error" };
    }
  }

  async function finishLink(s: { jarId: string; slug: string; version: number; verifier: string }, code: string): Promise<{ result: XResult; extra?: Record<string, string> }> {
    const fits = (row: JarRow | null): row is JarRow => !!row && row.slug === s.slug && row.version === s.version && !!linkHandle(rowToJar(row));
    const row = await getJarById(db, s.jarId);
    if (!links.enabled || !fits(row)) return { result: "changed" };
    const who = await signedIn(s.slug, code, s.verifier);
    if ("result" in who) return who;
    const { user } = who;
    if (!sameHandle(user.username, linkHandle(rowToJar(row))!)) return { result: "wrong", extra: { as: user.username } };
    const saved = await db.tx(async (q) => {
      const locked = (await q.query<JarRow>("select * from jars where id = $1 for update", [s.jarId])).rows[0] ?? null;
      if (!fits(locked)) return false;
      await saveLinkApproval(q, { jarId: String(locked.id), xUserId: user.id, handle: user.username, wallets: walletsIntent(rowToJar(locked).wallets) }, now());
      return true;
    });
    if (!saved) return { result: "changed" };
    console.log("x link approval", JSON.stringify({ jar: s.slug, x: user.username, xId: user.id }));
    return { result: "approved" };
  }

  async function status(row: JarRow): Promise<XStatus | null> {
    const jar = rowToJar(row);
    const coin = jarCoin(jar);
    if (!coin) return null;
    const [official, approval] = await Promise.all([officialX.lookup(coin.chain, coin.token), approvals.stateFor(row)]);
    return {
      coin,
      version: row.version,
      wallets: walletsOf(row),
      // Why a read failed stays in the server log: it can name the RPC provider.
      official: official.status === "failed" ? { status: "failed" } : official,
      approval: approval && {
        handle: approval.approval.official_handle,
        approvedAt: new Date(approval.approval.approved_at).toISOString(),
        live: approval.state.live,
        lapseReason: approval.state.live ? null : approval.state.reason,
      },
    };
  }

  async function start(row: JarRow, version: number) {
    const coin = jarCoin(rowToJar(row));
    if (!coin || row.version !== version) return { location: to(row.slug, "changed") };
    const official = await officialX.lookup(coin.chain, coin.token);
    if (official.status === "failed") return { location: to(row.slug, "failed") };
    if (official.status === "none") return { location: to(row.slug, "none", noneParams(official)) };
    const { signIn, challenge } = newSignIn({ jarId: String(row.id), slug: row.slug, version: row.version, chain: coin.chain, token: coin.token }, now().getTime());
    return { location: authorizeUrl(app, signIn.state, challenge), cookie: signInCookie(sealSignIn(signIn, key)) };
  }

  async function callback(params: { code?: string; state?: string; error?: string }, cookieHeader: string | undefined): Promise<{ location: string; cookie: string }> {
    const cookie = clearSignInCookie();
    const done = (slug: string | undefined, result: XResult, extra?: Record<string, string>) => {
      // Every way a sign-in ends, so a project that says "I signed in" can be answered from the logs.
      // Only the result, the jar and what the result page shows (an X username at most): never a code or token.
      if (result !== "approved") console.log("x sign-in result", JSON.stringify({ jar: slug ?? null, result, ...(extra ?? {}) }));
      return { location: to(slug, result, extra), cookie };
    };
    const state = typeof params.state === "string" && params.state.length <= 300 ? params.state : undefined;
    const sealed = readCookie(cookieHeader, X_COOKIE);
    if (!sealed) return done(slugOf(state), "no_cookie");
    const opened = openSignIn(sealed, key, now().getTime());
    if (!opened.ok) return done(slugOf(state), opened.why);
    const s = opened.signIn;
    if (!state || !sameState(state, s.state)) return done(s.slug, "invalid");
    // One use: recorded before anything else runs, so a replay of the same cookie and state stops here.
    const t = now();
    await db.query("delete from x_oauth_used where expires_at < $1", [t]);
    const fresh = await db.query("insert into x_oauth_used (state_hash, expires_at) values ($1, $2) on conflict do nothing returning state_hash", [stateHash(s.state), new Date(s.expires)]);
    if (!fresh.rows.length) return done(s.slug, "used");
    if (params.error !== undefined) return done(s.slug, "cancelled");
    if (typeof params.code !== "string" || !params.code || params.code.length > 1000) return done(s.slug, "invalid");

    if (s.purpose === "link") {
      const end = await finishLink(s, params.code);
      return done(s.slug, end.result, end.extra);
    }

    // The jar must still be the one the confirm screen showed.
    const fits = (row: JarRow | null): row is JarRow => {
      if (!row || row.slug !== s.slug || row.version !== s.version) return false;
      const coin = jarCoin(rowToJar(row));
      return !!coin && coin.chain === s.chain && coin.token === s.token;
    };
    const row = await getJarById(db, s.jarId);
    if (!fits(row)) return done(s.slug, "changed");
    // Fresh: a cached answer must not approve a handle the coin no longer names.
    const official = await officialX.lookup(jarCoin(rowToJar(row))!.chain, s.token, { fresh: true });
    if (official.status === "failed") return done(s.slug, "failed");
    if (official.status === "none") return done(s.slug, "none", noneParams(official));

    const who = await signedIn(s.slug, params.code, s.verifier);
    if ("result" in who) return done(s.slug, who.result);
    const { user } = who;
    if (!sameHandle(user.username, official.handle)) return done(s.slug, "wrong", { as: user.username });

    let saved: "saved" | "taken" | "changed";
    try {
      saved = await db.tx(async (q) => {
        const locked = (await q.query<JarRow>("select * from jars where id = $1 for update", [s.jarId])).rows[0] ?? null;
        if (!fits(locked)) return "changed" as const;
        return saveApproval(
          q,
          { jarId: String(locked.id), chain: s.chain, token: s.token, xUserId: user.id, xUsername: user.username, source: official.source, officialHandle: official.handle, wallets: jarAddressKey(rowToJar(locked)) },
          now(),
        );
      });
    } catch (e) {
      // Two approvals of the same coin at the same moment: the other one won.
      if ((e as { code?: string })?.code === "23505") return done(s.slug, "failed");
      throw e;
    }
    if (saved === "changed") return done(s.slug, "changed");
    if (saved === "taken") {
      console.log("x approval refused", JSON.stringify({ jar: s.slug, coin: `${s.chain}:${s.token}`, x: user.username, xId: user.id, why: "another X account holds the coin" }));
      return done(s.slug, "taken");
    }
    console.log("x approval", JSON.stringify({ jar: s.slug, coin: `${s.chain}:${s.token}`, x: user.username, xId: user.id, source: official.source }));
    return done(s.slug, "approved");
  }

  return { status, linkStatus, start, startLink, callback, resultUrl: (state, result) => to(slugOf(state), result) };
}

/** Most X users/me calls an hour, all visitors together (X API is paid per use). Counted only after X gave a token. */
export const X_CALLS_PER_HOUR = 300;

/**
 * The X check as a server runs it: the official-X reader, the approvals, and (with config.x) the
 * sign-in. Without config.x approvals count for nothing and the routes are off.
 */
export function createXCheck(deps: { db: Db; config: Config; now: () => Date; officialX?: OfficialXService; client?: XClient; readXUsers?: XUsersReader }) {
  const { db, config, now } = deps;
  const officialX = deps.officialX ?? createOfficialX({ network: config.network, solanaAccounts: rpcSolanaAccounts(config.network, config.rpcOverrides) });
  const approvals = createXApprovals({ db, officialX, now, enabled: !!config.x });
  const bearer = config.x?.bearerToken;
  const links = createXLinks({ db, now, readUsers: bearer ? (deps.readXUsers ?? xUserReader(bearer)) : undefined });
  const calls = new RateLimiter(() => now().getTime());
  const owner = config.x
    ? createXOwner({
        db,
        app: config.x,
        officialX,
        approvals,
        links,
        client: deps.client ?? createXClient(config.x),
        publicUrl: config.publicUrl,
        now,
        mayCallX: () => calls.take("x-calls", X_CALLS_PER_HOUR, 60 * 60_000),
      })
    : undefined;
  return { officialX, approvals, links, owner };
}
