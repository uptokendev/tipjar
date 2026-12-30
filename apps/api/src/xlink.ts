/**
 * The X badge for a jar without a coin: "✓ @handle on X". The jar's X link names a profile,
 * that account signed in with X (xowner.ts) and approved the jar's wallets. It says nothing
 * more than that, and opens nothing: a coin jar never gets it.
 *
 * It lapses when the jar's wallets, chains or X link change, when the jar gets a coin, when
 * the account's handle changes (read once a day with the app's bearer token), or when the
 * account could not be read for UNREADABLE_LAPSE_MS. A lapse is for good: sign in again.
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
       lapsed_at = null, lapse_reason = null`,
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

/** The handle of an X account now, by its number. null: X did not say (gone, suspended, no answer). */
export type XUserReader = (xUserId: string) => Promise<string | null>;

export function xUserReader(bearerToken: string, f: typeof fetch = fetch): XUserReader {
  return async (id) => {
    const res = await f(`https://api.x.com/2/users/${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${bearerToken}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    const body = res.ok ? ((await res.json()) as { data?: { id?: unknown; username?: unknown } }) : null;
    const name = body?.data?.id === id ? body.data.username : null;
    if (typeof name === "string" && X_HANDLE_RE.test(name)) return name;
    await res.body?.cancel().catch(() => {});
    return null;
  };
}

export interface XLinks {
  /** On with X sign-in and X_BEARER_TOKEN: without the daily read a badge could not be kept. */
  enabled: boolean;
  liveForJars(rows: JarRow[]): Promise<Map<string, XLinkRow>>;
  stateFor(row: JarRow): Promise<{ approval: XLinkRow; state: ReturnType<typeof linkState> } | null>;
  recheckDue(limit?: number): Promise<number>;
}

export function createXLinks(deps: { db: Db; now: () => Date; readUser?: XUserReader }): XLinks {
  const { db, now, readUser } = deps;
  const enabled = !!readUser;
  const lapse = (a: XLinkRow, reason: LinkLapseReason) =>
    db.query("update x_link_approvals set lapsed_at = $3, lapse_reason = $4 where jar_id = $1 and approved_at = $2 and lapsed_at is null", [a.jar_id, a.approved_at, now(), reason]);

  async function recheck(a: XLinkRow): Promise<void> {
    const row = await getJarById(db, a.jar_id);
    if (!row) return;
    const state = linkState(a, row);
    if (!state.live) return void (await lapse(a, state.reason));
    const handle = await readUser!(a.x_user_id).catch(() => null);
    const t = now();
    if (handle === null) {
      if (t.getTime() - new Date(a.checked_at).getTime() > UNREADABLE_LAPSE_MS) await lapse(a, "unreadable");
      else await db.query("update x_link_approvals set next_check_at = $3 where jar_id = $1 and approved_at = $2 and lapsed_at is null", [a.jar_id, a.approved_at, new Date(t.getTime() + X_RETRY_MS)]);
      return;
    }
    if (!sameHandle(handle, a.handle)) return void (await lapse(a, "handle_changed"));
    await db.query("update x_link_approvals set checked_at = $3, next_check_at = $4 where jar_id = $1 and approved_at = $2 and lapsed_at is null", [
      a.jar_id,
      a.approved_at,
      t,
      new Date(t.getTime() + X_RECHECK_MS),
    ]);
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
    async recheckDue(limit = 20) {
      if (!enabled) return 0;
      const { rows } = await db.query<XLinkRow>("select * from x_link_approvals where lapsed_at is null and next_check_at <= $1 order by next_check_at limit $2", [now(), limit]);
      for (const a of rows) await recheck(a).catch((e) => console.error("x link recheck", a.jar_id, e));
      return rows.length;
    },
  };
}
