/**
 * The X badge for a jar without a coin: "✓ @handle on X". The jar's X link names a profile,
 * that account signed in with X (xowner.ts) and approved the jar's wallets. It says nothing
 * more than that, and opens nothing: a coin jar never gets it.
 *
 * It lapses when the jar's wallets, chains or X link change, when the jar gets a coin, when
 * the account's handle changes (read once a day with the app's bearer token), or when X has
 * said for UNREADABLE_LAPSE_MS that the account is gone or suspended. A lapse is for good:
 * sign in again. When X does not answer us at all (bad token, no credits, outage), nothing
 * lapses: the badge is only hidden after STALE_MS without a read.
 */

import { jarCoin, walletsIntent, type Jar } from "@tipjar/core";
import type { Db, Queryable } from "./db.js";
import { getJarById, rowToJar, type JarRow } from "./store.js";
import { STALE_MS, UNREADABLE_LAPSE_MS, X_RECHECK_MS, X_RETRY_MS } from "./xapprovals.js";
import { parseXLink, sameHandle, X_HANDLE_RE } from "./xhandle.js";

export type LinkLapseReason = "wallets_changed" | "link_changed" | "coin_added" | "handle_changed" | "unreadable";

export interface XLinkRow {
  jar_id: string;
  x_user_id: string;
  handle: string;
  wallets: string;
  approved_at: Date;
  checked_at: Date;
  next_check_at: Date;
  lapsed_at: Date | null;
  lapse_reason: LinkLapseReason | null;
  /** Since when X has been saying this account is gone or suspended. */
  gone_since: Date | null;
}

/** The handle a jar can get the badge for: its X link is a profile link and it names no coin. */
export function linkHandle(jar: Jar): string | null {
  if (jarCoin(jar)) return null;
  const link = parseXLink(jar.links?.x);
  return link?.ok ? link.handle : null;
}

export function linkState(a: XLinkRow, row: JarRow, now?: Date): { live: true } | { live: false; reason: LinkLapseReason } {
  if (a.lapsed_at) return { live: false, reason: a.lapse_reason ?? "handle_changed" };
  const jar = rowToJar(row);
  if (jarCoin(jar)) return { live: false, reason: "coin_added" };
  const handle = linkHandle(jar);
  if (!handle || !sameHandle(handle, a.handle)) return { live: false, reason: "link_changed" };
  if (walletsIntent(jar.wallets) !== a.wallets) return { live: false, reason: "wallets_changed" };
  if (row.wallets_changed_at && new Date(row.wallets_changed_at).getTime() >= new Date(a.approved_at).getTime()) return { live: false, reason: "wallets_changed" };
  if (now && now.getTime() - new Date(a.checked_at).getTime() > STALE_MS) return { live: false, reason: "unreadable" };
  return { live: true };
}

/** In the caller's transaction, with the jar row locked. */
export async function saveLinkApproval(q: Queryable, a: { jarId: string; xUserId: string; handle: string; wallets: string }, now: Date): Promise<void> {
  await q.query(
    `insert into x_link_approvals (jar_id, x_user_id, handle, wallets, approved_at, checked_at, next_check_at, lapsed_at, lapse_reason)
     values ($1, $2, $3, $4, $5, $5, $6, null, null)
     on conflict (jar_id) do update set x_user_id = excluded.x_user_id, handle = excluded.handle, wallets = excluded.wallets,
       approved_at = excluded.approved_at, checked_at = excluded.checked_at, next_check_at = excluded.next_check_at,
       lapsed_at = null, lapse_reason = null, gone_since = null`,
    [a.jarId, a.xUserId, a.handle, a.wallets, now, new Date(now.getTime() + X_RECHECK_MS)],
  );
}

/** A change to the jar ends the badge for good, also if it is changed back later. */
export async function lapseChangedLink(q: Queryable, jarId: string, before: Jar, after: Jar, now: Date): Promise<void> {
  const reason: LinkLapseReason | null = jarCoin(after)
    ? "coin_added"
    : walletsIntent(before.wallets) !== walletsIntent(after.wallets)
      ? "wallets_changed"
      : before.links?.x !== after.links?.x
        ? "link_changed"
        : null;
  if (reason) await q.query("update x_link_approvals set lapsed_at = $2, lapse_reason = $3 where jar_id = $1 and lapsed_at is null", [jarId, now, reason]);
}

/**
 * The handles of X accounts now, by number. null: X says the account is gone or suspended.
 * A number left out: X said nothing about it. Throws XUnanswered when X did not answer us.
 */
export type XUsersReader = (xUserIds: string[]) => Promise<Map<string, string | null>>;

/** X did not answer: not about any one account. status is null without an HTTP answer. */
export class XUnanswered extends Error {
  constructor(readonly status: number | null) {
    super(status === null ? "X did not answer" : `X answered ${status}`);
  }
}

/** The most accounts X takes in one read. */
export const X_USERS_PER_READ = 100;

/** The problem types X uses for an account that does not exist or is suspended. */
const GONE_TYPE = /\/(resource-not-found|not-authorized-for-resource)$/;

interface UsersBody {
  data?: { id?: unknown; username?: unknown }[];
  errors?: { resource_id?: unknown; value?: unknown; type?: unknown }[];
}

export function xUserReader(bearerToken: string, f: typeof fetch = fetch): XUsersReader {
  return async (ids) => {
    let status: number | null = null;
    let body: UsersBody;
    try {
      const res = await f(`https://api.x.com/2/users?ids=${ids.map(encodeURIComponent).join(",")}`, {
        headers: { authorization: `Bearer ${bearerToken}`, accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new XUnanswered(status);
      }
      body = (await res.json()) as UsersBody;
    } catch (e) {
      // The status or the kind of failure only: never the request, which carries the token.
      console.error(`x user read failed: ${status ?? (e as Error).name}`);
      throw new XUnanswered(status);
    }
    const out = new Map<string, string | null>();
    for (const e of body.errors ?? []) {
      const id = String(e.resource_id ?? e.value ?? "");
      if (ids.includes(id) && GONE_TYPE.test(String(e.type))) out.set(id, null);
    }
    for (const u of body.data ?? []) {
      if (typeof u.id === "string" && ids.includes(u.id) && typeof u.username === "string" && X_HANDLE_RE.test(u.username)) out.set(u.id, u.username);
    }
    return out;
  };
}

/** How the daily read is doing, for /api/health. Since the server started. */
export interface XRecheckHealth {
  lastReadAt: string | null;
  failingSince: string | null;
  /** The HTTP status of the last failure; null without one. */
  lastStatus: number | null;
}

export interface XLinks {
  /** On with X sign-in and X_BEARER_TOKEN: without the daily read a badge could not be kept. */
  enabled: boolean;
  liveForJars(rows: JarRow[]): Promise<Map<string, XLinkRow>>;
  stateFor(row: JarRow): Promise<{ approval: XLinkRow; state: ReturnType<typeof linkState> } | null>;
  /** One read of X for the approvals that are due. Returns how many were handled. */
  recheckDue(): Promise<number>;
  health(): XRecheckHealth;
}

/** The longest wait between tries while X is not answering. */
export const X_BACKOFF_MAX_MS = 12 * X_RETRY_MS;

export function createXLinks(deps: { db: Db; now: () => Date; readUsers?: XUsersReader }): XLinks {
  const { db, now, readUsers } = deps;
  const enabled = !!readUsers;
  let lastReadAt: Date | null = null;
  let failingSince: Date | null = null;
  let lastStatus: number | null = null;
  let failures = 0;
  let notBefore = 0;
  const where = "where jar_id = $1 and approved_at = $2 and lapsed_at is null";
  const lapse = (a: XLinkRow, reason: LinkLapseReason) => db.query(`update x_link_approvals set lapsed_at = $3, lapse_reason = $4 ${where}`, [a.jar_id, a.approved_at, now(), reason]);
  const later = (ms: number) => new Date(now().getTime() + ms);

  /** What one answer of X means for one approval. */
  async function apply(a: XLinkRow, handle: string | null | undefined): Promise<void> {
    if (handle === undefined) {
      await db.query(`update x_link_approvals set next_check_at = $3 ${where}`, [a.jar_id, a.approved_at, later(X_RETRY_MS)]);
    } else if (handle === null) {
      const since = a.gone_since ? new Date(a.gone_since) : now();
      if (now().getTime() - since.getTime() > UNREADABLE_LAPSE_MS) await lapse(a, "unreadable");
      else await db.query(`update x_link_approvals set gone_since = $3, next_check_at = $4 ${where}`, [a.jar_id, a.approved_at, since, later(X_RETRY_MS)]);
    } else if (!sameHandle(handle, a.handle)) {
      await lapse(a, "handle_changed");
    } else {
      await db.query(`update x_link_approvals set checked_at = $3, next_check_at = $4, gone_since = null ${where}`, [a.jar_id, a.approved_at, now(), later(X_RECHECK_MS)]);
    }
  }

  /** The due approvals, with others coming due within the hour in the same read. */
  async function batch(): Promise<XLinkRow[]> {
    const { rows } = await db.query<XLinkRow>(
      `select * from x_link_approvals where lapsed_at is null and (next_check_at <= $1 or (gone_since is null and next_check_at <= $2))
       order by next_check_at limit $3`,
      [now(), later(X_RETRY_MS), X_USERS_PER_READ],
    );
    return rows[0] && new Date(rows[0].next_check_at).getTime() <= now().getTime() ? rows : [];
  }

  async function recheckDue(): Promise<number> {
    if (!readUsers || now().getTime() < notBefore) return 0;
    const rows = await batch();
    const ask: XLinkRow[] = [];
    for (const a of rows) {
      const row = await getJarById(db, a.jar_id);
      if (!row) continue;
      const state = linkState(a, row);
      if (state.live) ask.push(a);
      else await lapse(a, state.reason);
    }
    if (!ask.length) return rows.length;
    let handles: Map<string, string | null>;
    try {
      handles = await readUsers([...new Set(ask.map((a) => a.x_user_id))]);
    } catch (e) {
      // Nothing about any account: leave them due and wait longer each time.
      failures++;
      failingSince ??= now();
      lastStatus = e instanceof XUnanswered ? e.status : null;
      notBefore = now().getTime() + Math.min(X_RETRY_MS * 2 ** (failures - 1), X_BACKOFF_MAX_MS);
      return 0;
    }
    failures = notBefore = 0;
    failingSince = lastStatus = null;
    lastReadAt = now();
    for (const a of ask) await apply(a, handles.get(a.x_user_id)).catch((e) => console.error("x link recheck", a.jar_id, e));
    return rows.length;
  }

  return {
    enabled,
    async liveForJars(rows) {
      const out = new Map<string, XLinkRow>();
      if (!enabled || !rows.length) return out;
      const { rows: found } = await db.query<XLinkRow>("select * from x_link_approvals where jar_id = any($1::bigint[]) and lapsed_at is null", [rows.map((r) => r.id)]);
      const t = now();
      for (const a of found) {
        const row = rows.find((r) => String(r.id) === String(a.jar_id));
        if (row && linkState(a, row, t).live) out.set(String(row.id), a);
      }
      return out;
    },
    async stateFor(row) {
      if (!enabled) return null;
      const a = (await db.query<XLinkRow>("select * from x_link_approvals where jar_id = $1", [row.id])).rows[0];
      return a ? { approval: a, state: linkState(a, row, now()) } : null;
    },
    recheckDue,
    health: () => ({ lastReadAt: lastReadAt?.toISOString() ?? null, failingSince: failingSince?.toISOString() ?? null, lastStatus }),
  };
}
