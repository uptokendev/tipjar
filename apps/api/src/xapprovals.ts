/**
 * X approvals: the coin's official X account signed in and approved a jar for the coin (xowner.ts
 * does the sign-in). An approval opens beers on that jar only while it is live:
 *
 * - the jar still names the same coin, and its receiving wallets are the ones it had when it was
 *   approved (and have not changed since, even if changed back: wallets_changed_at);
 * - the coin's official handle has not changed (read again once a day, no X call needed);
 * - no other jar was approved for the coin since (one jar per coin; only the same X account can
 *   move it while it is live, see saveApproval);
 * - X sign-in is set up on this instance (no X_CLIENT_ID: approvals count for nothing).
 *
 * A lapse is for good: the X owner can approve again. A daily read that fails keeps the approval
 * (it is tried again hourly) until the handle has not been read for UNREADABLE_LAPSE_MS.
 */

import { jarAddressKey, jarCoin, type ChainKey } from "@tipjar/core";
import type { Db, Queryable } from "./db.js";
import type { OfficialX, OfficialXService, OfficialXSource } from "./officialx.js";
import { getJarById, rowToJar, type JarRow } from "./store.js";
import { sameHandle } from "./xhandle.js";

export const X_RECHECK_MS = 24 * 60 * 60_000;
export const X_RETRY_MS = 60 * 60_000;
/** A handle that cannot be read for this long no longer holds a jar open. */
export const UNREADABLE_LAPSE_MS = 3 * 24 * 60 * 60_000;

export type LapseReason = "wallets_changed" | "coin_changed" | "handle_changed" | "no_official_x" | "moved" | "unreadable";

export interface XApprovalRow {
  jar_id: string;
  chain: string;
  token: string;
  x_user_id: string;
  x_username: string;
  source: OfficialXSource;
  official_handle: string;
  wallets: string;
  approved_at: Date;
  checked_at: Date;
  next_check_at: Date;
  lapsed_at: Date | null;
  lapse_reason: LapseReason | null;
}

/**
 * Not read for this long: the daily recheck has not run (worker stopped, X switched off for a
 * while), so the approval stops opening beers until a recheck reads the handle again.
 */
export const STALE_MS = UNREADABLE_LAPSE_MS + X_RECHECK_MS;

/**
 * Is this approval live for the jar as it is now? Else why not. With `now`, an approval whose
 * handle was last read more than STALE_MS ago is not live either ("unreadable"); the recheck
 * leaves `now` out, so it reads the handle again instead of ending the approval for that.
 */
export function approvalState(a: XApprovalRow, row: JarRow, now?: Date): { live: true } | { live: false; reason: LapseReason } {
  if (a.lapsed_at) return { live: false, reason: a.lapse_reason ?? "handle_changed" };
  const jar = rowToJar(row);
  const coin = jarCoin(jar);
  if (!coin || coin.chain !== a.chain || coin.token !== a.token) return { live: false, reason: "coin_changed" };
  // A change in the same millisecond as the approval counts as after it.
  if (row.wallets_changed_at && new Date(row.wallets_changed_at).getTime() >= new Date(a.approved_at).getTime()) return { live: false, reason: "wallets_changed" };
  if (jarAddressKey(jar) !== a.wallets) return { live: false, reason: "wallets_changed" };
  if (now && now.getTime() - new Date(a.checked_at).getTime() > STALE_MS) return { live: false, reason: "unreadable" };
  return { live: true };
}

export interface XApprovalInput {
  jarId: string;
  chain: string;
  token: string;
  xUserId: string;
  xUsername: string;
  source: OfficialXSource;
  officialHandle: string;
  wallets: string;
}

export async function approvalFor(q: Queryable, jarId: string): Promise<XApprovalRow | null> {
  const { rows } = await q.query<XApprovalRow>("select * from x_approvals where jar_id = $1", [jarId]);
  return rows[0] ?? null;
}

/**
 * Stores an approval in the caller's transaction (with the jar row locked). A coin has one
 * X-approved jar:
 *
 * - a live approval by another X account (another x_user_id, even under the same handle: X
 *   hands a released name to someone new) stays, and nothing is stored: "taken". Only once it has
 *   lapsed, for any reason, may another account approve;
 * - the same X account may approve another jar: its earlier approval lapses ("moved").
 *
 * An approval that the stored row still shows as current but that no longer holds (approvalState)
 * is written as lapsed here first, with its reason.
 */
export async function saveApproval(q: Queryable, a: XApprovalInput, now: Date): Promise<"saved" | "taken"> {
  // Locked: two sign-ins for the same coin wait for each other here (the unique index backs this up).
  const { rows: current } = await q.query<XApprovalRow>("select * from x_approvals where chain = $1 and token = $2 and lapsed_at is null for update", [a.chain, a.token]);
  for (const held of current) {
    const jar = await getJarById(q, held.jar_id);
    const state = jar ? approvalState(held, jar) : ({ live: false, reason: "coin_changed" } as const);
    // The handle was just read fresh: an approval by a former official account no longer holds.
    const reason = !state.live ? state.reason : !sameHandle(held.official_handle, a.officialHandle) ? "handle_changed" : null;
    if (reason) {
      await q.query("update x_approvals set lapsed_at = $3, lapse_reason = $4 where jar_id = $1 and approved_at = $2 and lapsed_at is null", [held.jar_id, held.approved_at, now, reason]);
      continue;
    }
    if (held.x_user_id !== a.xUserId) return "taken";
  }
  await q.query("update x_approvals set lapsed_at = $4, lapse_reason = 'moved' where chain = $1 and token = $2 and jar_id <> $3 and lapsed_at is null", [a.chain, a.token, a.jarId, now]);
  await q.query(
    `insert into x_approvals (jar_id, chain, token, x_user_id, x_username, source, official_handle, wallets, approved_at, checked_at, next_check_at, lapsed_at, lapse_reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, null, null)
     on conflict (jar_id) do update set chain = excluded.chain, token = excluded.token, x_user_id = excluded.x_user_id,
       x_username = excluded.x_username, source = excluded.source, official_handle = excluded.official_handle,
       wallets = excluded.wallets, approved_at = excluded.approved_at, checked_at = excluded.checked_at,
       next_check_at = excluded.next_check_at, lapsed_at = null, lapse_reason = null`,
    [a.jarId, a.chain, a.token, a.xUserId, a.xUsername, a.source, a.officialHandle, a.wallets, now, new Date(now.getTime() + X_RECHECK_MS)],
  );
  return "saved";
}

export interface XApprovals {
  /** The live approval of this jar, if any. */
  live(row: JarRow): Promise<{ handle: string } | null>;
  /** live() for many jars in one query (a list of jars). */
  liveForJars(rows: JarRow[]): Promise<Map<string, { handle: string } | null>>;
  /** The approval of this jar (live or not) and its state, for the jar page. */
  stateFor(row: JarRow): Promise<{ approval: XApprovalRow; state: ReturnType<typeof approvalState> } | null>;
  /** The jar the coin's X owner approved, if that approval is live. */
  liveJarForCoin(chain: string, token: string): Promise<string | null>;
  /** One pass of the daily recheck. Returns how many approvals it looked at. */
  recheckDue(limit?: number): Promise<number>;
}

export function createXApprovals(deps: { db: Db; officialX: OfficialXService; now: () => Date; enabled: boolean }): XApprovals {
  const { db, officialX, now } = deps;

  // Every write names the approval it read (approved_at), so a fresh approval made meanwhile is left alone.
  const lapse = (a: XApprovalRow, reason: LapseReason) =>
    db.query("update x_approvals set lapsed_at = $3, lapse_reason = $4 where jar_id = $1 and approved_at = $2 and lapsed_at is null", [a.jar_id, a.approved_at, now(), reason]);

  async function recheck(a: XApprovalRow): Promise<void> {
    const row = await getJarById(db, a.jar_id);
    if (!row) return; // deleted with the jar
    const state = approvalState(a, row);
    if (!state.live) {
      await lapse(a, state.reason);
      return;
    }
    // Live: the jar's coin is this chain and token.
    const official = await officialX.lookup(a.chain as ChainKey, a.token, { fresh: true }).catch((): OfficialX => ({ status: "failed", reason: "lookup threw" }));
    const t = now();
    if (official.status === "failed") {
      if (t.getTime() - new Date(a.checked_at).getTime() > UNREADABLE_LAPSE_MS) await lapse(a, "unreadable");
      else await db.query("update x_approvals set next_check_at = $3 where jar_id = $1 and approved_at = $2 and lapsed_at is null", [a.jar_id, a.approved_at, new Date(t.getTime() + X_RETRY_MS)]);
      return;
    }
    if (official.status === "none") return void (await lapse(a, "no_official_x"));
    if (!sameHandle(official.handle, a.official_handle)) return void (await lapse(a, "handle_changed"));
    await db.query("update x_approvals set checked_at = $3, next_check_at = $4, source = $5 where jar_id = $1 and approved_at = $2 and lapsed_at is null", [
      a.jar_id,
      a.approved_at,
      t,
      new Date(t.getTime() + X_RECHECK_MS),
      official.source,
    ]);
  }

  return {
    async live(row) {
      if (!deps.enabled) return null;
      const a = await approvalFor(db, row.id);
      return a && approvalState(a, row, now()).live ? { handle: a.official_handle } : null;
    },
    async liveForJars(rows) {
      const out = new Map<string, { handle: string } | null>(rows.map((r) => [String(r.id), null]));
      if (!deps.enabled || !rows.length) return out;
      const { rows: found } = await db.query<XApprovalRow>("select * from x_approvals where jar_id = any($1::bigint[])", [rows.map((r) => r.id)]);
      const t = now();
      for (const a of found) {
        const row = rows.find((r) => String(r.id) === String(a.jar_id));
        if (row && approvalState(a, row, t).live) out.set(String(row.id), { handle: a.official_handle });
      }
      return out;
    },
    async stateFor(row) {
      if (!deps.enabled) return null;
      const a = await approvalFor(db, row.id);
      return a ? { approval: a, state: approvalState(a, row, now()) } : null;
    },
    async liveJarForCoin(chain, token) {
      if (!deps.enabled) return null;
      const { rows } = await db.query<XApprovalRow>("select * from x_approvals where chain = $1 and token = $2 and lapsed_at is null", [chain, token]);
      const a = rows[0];
      if (!a) return null;
      const row = await getJarById(db, a.jar_id);
      return row && approvalState(a, row, now()).live ? String(a.jar_id) : null;
    },
    async recheckDue(limit = 20) {
      if (!deps.enabled) return 0;
      const { rows } = await db.query<XApprovalRow>("select * from x_approvals where lapsed_at is null and next_check_at <= $1 order by next_check_at limit $2", [now(), limit]);
      for (const a of rows) await recheck(a).catch((e) => console.error("x approval recheck", a.jar_id, e));
      return rows.length;
    },
  };
}
