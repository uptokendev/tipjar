/**
 * Recording tips. No indexer: the jar page posts the transaction id right after the
 * wallet returns it, and the API reads that transaction from chain.
 *
 * A claim is stored at once as `pending`, then checked (on the request, and by a loop
 * for tabs that were closed). It becomes `confirmed` only if the chain shows a plain
 * tip of at least $1 to the jar wallet (see core verify.ts), else `rejected`.
 *
 * Who wrote the message: anyone can post a transaction id. The first claim's name and
 * message are kept only when it arrived before the transaction was mined or within
 * MESSAGE_GRACE_MS after; the tipper's own page posts as soon as the wallet returns the
 * id. If another claim brings different text while the tip is still open, both texts
 * are dropped. So a copycat can at worst blank a message, never put words on someone
 * else's tip. The tip itself always counts.
 */

import {
  assetsFor,
  CHAINS,
  checkEvmTip,
  checkSolanaTip,
  explorerTxUrl,
  fetchPrices,
  MAX_TIP_CENTS,
  networkInfo,
  rpcUrl,
  unitsToCents,
  type Asset,
  type ChainKey,
  type EvmChainKey,
  type Network,
  type PriceSymbol,
  type TipCheck,
  type UsdPrice,
} from "@tipjar/core";
import { Connection } from "@solana/web3.js";
import { createPublicClient, http, type PublicClient } from "viem";
import type { Db, Queryable } from "./db.js";

export const CLAIM_WINDOW_MS = 24 * 60 * 60_000; // older transfers are not recorded
export const MESSAGE_GRACE_MS = 2 * 60_000;
export const PENDING_TTL_MS = 60 * 60_000; // the chain has not shown it after an hour: give up (a new claim reopens it)
export const FAILING_TTL_MS = 24 * 60 * 60_000; // RPC or price failures: keep trying for a day
export const RECHECK_MIN_MS = 3_000; // at most one chain read per claim per 3 s
/** Native coins are sent at the page's price, rounded up; allow 5% for the price to move before we read it. */
export const NATIVE_MIN_CENTS = 95n;
export const STABLE_MIN_CENTS = 100n;
/** Same cap as the page. A bigger transfer to the jar wallet (an exchange withdrawal, say) is not a tip. */
export const MAX_RECORDED_CENTS = MAX_TIP_CENTS;
export const MAX_PENDING_TOTAL = 5_000;
export const MAX_PENDING_PER_JAR = 200;

/** Backoff between chain reads of one claim: 10 s, 20 s, 40 s ... at most 10 minutes. */
export const backoffMs = (checks: number) => Math.min(10_000 * 2 ** Math.min(checks, 6), 10 * 60_000);

export class TipBusyError extends Error {}

export interface TipChecker {
  check(chain: ChainKey, hash: string, recipient: string): Promise<TipCheck>;
}

export interface PriceSource {
  price(symbol: PriceSymbol): Promise<UsdPrice>;
}

/** Reads tips over each chain's RPC. */
export function rpcTipChecker(network: Network, overrides: Partial<Record<ChainKey, string>> = {}): TipChecker {
  const evm = new Map<EvmChainKey, PublicClient>();
  let sol: Connection | undefined;
  return {
    async check(chain, hash, recipient) {
      const assets = assetsFor(chain, network);
      if (CHAINS[chain].kind === "solana") {
        sol ??= new Connection(rpcUrl("solana", network, overrides), "confirmed");
        return checkSolanaTip({ connection: sol, signature: hash, recipient, assets });
      }
      const key = chain as EvmChainKey;
      let client = evm.get(key);
      if (!client) {
        client = createPublicClient({ transport: http(rpcUrl(key, network, overrides), { timeout: 15_000 }) }) as PublicClient;
        evm.set(key, client);
      }
      return checkEvmTip({ client, chain: key, chainId: networkInfo(key, network).chainId!, hash, recipient, assets });
    },
  };
}

/** Chainlink prices, cached for a minute. */
export function chainlinkPrices(rpcUrlForPrices: string, ttlMs = 60_000): PriceSource {
  const cache = new Map<PriceSymbol, { at: number; price: UsdPrice }>();
  return {
    async price(symbol) {
      const hit = cache.get(symbol);
      if (hit && Date.now() - hit.at < ttlMs) return hit.price;
      const price = (await fetchPrices([symbol], { rpcUrl: rpcUrlForPrices })).get(symbol)!;
      cache.set(symbol, { at: Date.now(), price });
      return price;
    },
  };
}

export interface TipRow {
  id: string;
  jar_id: string;
  chain: ChainKey;
  tx_hash: string;
  status: "pending" | "confirmed" | "rejected";
  reason: string | null;
  to_address: string;
  from_address: string | null;
  asset: string | null;
  symbol: string | null;
  decimals: number | null;
  amount: string | null;
  usd_cents: string | null;
  name: string | null;
  message: string | null;
  hidden: boolean;
  removed: boolean;
  text_contested: boolean;
  retryable: boolean;
  check_count: number;
  pending_since: Date;
  next_check_at: Date | null;
  block_time: Date | null;
  received_at: Date;
  checked_at: Date | null;
  confirmed_at: Date | null;
}

export interface PublicTip {
  id: string;
  chain: ChainKey;
  tx: string;
  txUrl: string;
  from: string | null;
  symbol: string | null;
  decimals: number | null;
  amount: string | null;
  usdCents: number | null;
  name: string | null;
  /** Null when the tipper left none, the project hid it, or two claims brought different text. */
  message: string | null;
  hidden: boolean;
  removed: boolean;
  time: string;
}

export interface ClaimResult {
  status: TipRow["status"];
  reason?: string;
  tip: PublicTip;
}

export function rowToPublicTip(r: TipRow, network: Network): PublicTip {
  return {
    id: String(r.id),
    chain: r.chain,
    tx: r.tx_hash,
    txUrl: explorerTxUrl(r.chain, network, r.tx_hash),
    from: r.from_address,
    symbol: r.symbol,
    decimals: r.decimals,
    amount: r.amount === null ? null : String(r.amount),
    usdCents: r.usd_cents === null ? null : Number(r.usd_cents),
    name: r.hidden || r.text_contested ? null : r.name,
    message: r.hidden || r.text_contested ? null : r.message,
    hidden: r.hidden,
    removed: r.removed,
    time: new Date(r.block_time ?? r.received_at).toISOString(),
  };
}

export type TipState = "visible" | "hidden" | "removed";

export function createTipService(deps: { db: Db; checker: TipChecker; prices: PriceSource; network: Network; now: () => Date }) {
  const { db, checker, prices, network, now } = deps;
  const age = (row: TipRow) => now().getTime() - new Date(row.pending_since).getTime();
  const reload = async (row: TipRow): Promise<TipRow> => (await db.query<TipRow>("select * from tips where id = $1", [row.id])).rows[0]!;

  const reject = async (row: TipRow, reason: string, retryable = false): Promise<TipRow> => {
    const { rows } = await db.query<TipRow>(
      "update tips set status = 'rejected', reason = $2, retryable = $3, checked_at = $4, next_check_at = null where id = $1 and status = 'pending' returning *",
      [row.id, reason, retryable, now()],
    );
    return rows[0] ?? (await reload(row));
  };

  /**
   * Not decided yet: read again later, waiting longer each time. Only the chain saying
   * "not there" for an hour ends a claim; our own RPC or price trouble never does (for a day).
   */
  const later = async (row: TipRow, reason: string, chainSaysPending: boolean): Promise<TipRow> => {
    if (chainSaysPending && age(row) > PENDING_TTL_MS) return reject(row, "Not confirmed on chain within an hour", true);
    if (!chainSaysPending && age(row) > FAILING_TTL_MS) return reject(row, "Could not be checked for a day", true);
    const t = now();
    const { rows } = await db.query<TipRow>(
      "update tips set reason = $2, checked_at = $3, check_count = check_count + 1, next_check_at = $4 where id = $1 and status = 'pending' returning *",
      [row.id, reason, t, new Date(t.getTime() + backoffMs(row.check_count))],
    );
    return rows[0] ?? (await reload(row));
  };

  async function usdCents(asset: Asset, amount: bigint, chain: ChainKey): Promise<bigint> {
    if (asset.usdPegged) return unitsToCents(amount, asset);
    return unitsToCents(amount, asset, await prices.price(CHAINS[chain].native.priceSymbol));
  }

  /** Reads the claim's transaction from chain once and moves it on if the chain has decided. */
  async function process(row: TipRow): Promise<TipRow> {
    if (row.status !== "pending") return row;
    if (row.checked_at && now().getTime() - new Date(row.checked_at).getTime() < RECHECK_MIN_MS) return row;

    let check: TipCheck;
    try {
      check = await checker.check(row.chain, row.tx_hash, row.to_address);
    } catch {
      return later(row, "Could not read the chain right now", false);
    }
    if (check.status === "pending") return later(row, check.reason, true);
    if (check.status === "rejected") return reject(row, check.reason);

    const receivedAt = new Date(row.received_at).getTime();
    const blockTime = check.blockTime ?? now();
    if (blockTime.getTime() < receivedAt - CLAIM_WINDOW_MS) return reject(row, "Only tips from the last 24 hours can be recorded");

    let cents: bigint;
    try {
      cents = await usdCents(check.asset, check.amount, row.chain);
    } catch {
      return later(row, "No price right now", false);
    }
    if (cents < (check.asset.usdPegged ? STABLE_MIN_CENTS : NATIVE_MIN_CENTS)) return reject(row, "Below the $1 minimum");
    if (cents > (check.asset.usdPegged ? MAX_RECORDED_CENTS : (MAX_RECORDED_CENTS * 105n) / 100n)) return reject(row, "Above the $10,000 limit for one tip");

    const keepText = receivedAt <= blockTime.getTime() + MESSAGE_GRACE_MS;
    try {
      const { rows } = await db.query<TipRow>(
        `update tips set status = 'confirmed', reason = null, from_address = $2, asset = $3, symbol = $4, decimals = $5,
           amount = $6, usd_cents = $7, block_time = $8, checked_at = $9, confirmed_at = $9, next_check_at = null,
           name = case when $10 then name else null end, message = case when $10 then message else null end
         where id = $1 and status = 'pending' returning *`,
        [row.id, check.from, check.asset.id, check.asset.symbol, check.asset.decimals, check.amount.toString(), cents.toString(), blockTime, now(), keepText],
      );
      return rows[0] ?? (await reload(row));
    } catch (e) {
      if ((e as { code?: string })?.code === "23505") return reject(row, "This transaction is already recorded on a jar");
      throw e;
    }
  }

  const find = async (q: Queryable, jarId: string, chain: ChainKey, hash: string) =>
    (await q.query<TipRow>("select * from tips where jar_id = $1 and chain = $2 and tx_hash = $3", [jarId, chain, hash])).rows[0] ?? null;

  return {
    process,

    /**
     * Stores a claim and checks it once. For a transaction already claimed on this jar:
     * a later claim never replaces the first one's text. If it brings other text while
     * the tip is still open (pending, or within the grace after its block), both texts
     * are dropped: a copycat can at worst blank a message, never put words on someone
     * else's tip. A claim that expired unseen is reopened.
     */
    async claim(args: { jarId: string; chain: ChainKey; hash: string; recipient: string; name?: string; message?: string }): Promise<TipRow> {
      const t = now();
      let row = await find(db, args.jarId, args.chain, args.hash);
      if (!row) {
        const { rows: counts } = await db.query<{ total: string; jar: string }>(
          "select count(*) as total, count(*) filter (where jar_id = $1) as jar from tips where status = 'pending'",
          [args.jarId],
        );
        if (Number(counts[0]!.total) >= MAX_PENDING_TOTAL || Number(counts[0]!.jar) >= MAX_PENDING_PER_JAR) {
          throw new TipBusyError("Too many tips are waiting to be checked. Try again in a few minutes.");
        }
        const inserted = await db.query<TipRow>(
          `insert into tips (jar_id, chain, tx_hash, status, to_address, name, message, received_at, pending_since, next_check_at)
           values ($1, $2, $3, 'pending', $4, $5, $6, $7, $7, $7)
           on conflict (jar_id, chain, tx_hash) do nothing returning *`,
          [args.jarId, args.chain, args.hash, args.recipient, args.name ?? null, args.message ?? null, t],
        );
        if (inserted.rows[0]) return process(inserted.rows[0]);
        row = (await find(db, args.jarId, args.chain, args.hash))!;
      }

      if (row.status === "rejected" && row.retryable) {
        const { rows } = await db.query<TipRow>(
          "update tips set status = 'pending', retryable = false, reason = null, check_count = 0, checked_at = null, pending_since = $2, next_check_at = $2 where id = $1 and status = 'rejected' returning *",
          [row.id, t],
        );
        row = rows[0] ?? (await reload(row));
      }

      const bringsText = args.name !== undefined || args.message !== undefined;
      const sameText = (args.name ?? null) === row.name && (args.message ?? null) === row.message;
      const open = row.status === "pending" || (row.block_time !== null && t.getTime() <= new Date(row.block_time).getTime() + MESSAGE_GRACE_MS);
      if (bringsText && !sameText && !row.text_contested && open) {
        const { rows } = await db.query<TipRow>("update tips set name = null, message = null, text_contested = true where id = $1 returning *", [row.id]);
        row = rows[0]!;
      }
      return process(row);
    },

    /** The claim for one transaction on a jar, checked again if due. */
    async status(jarId: string, chain: ChainKey, hash: string): Promise<TipRow | null> {
      const row = await find(db, jarId, chain, hash);
      return row ? process(row) : null;
    },

    /** One pass over open claims that are due; run every few seconds. Returns how many were checked. */
    async recheckPending(limit = 50): Promise<number> {
      const t = now();
      // Housekeeping: rejected claims are kept a week for questions, then dropped.
      await db.query("delete from tips where status = 'rejected' and received_at < $1", [new Date(t.getTime() - 7 * 86_400_000)]);
      const { rows } = await db.query<TipRow>(
        "select * from tips where status = 'pending' and (next_check_at is null or next_check_at <= $1) order by next_check_at nulls first limit $2",
        [t, limit],
      );
      for (const row of rows) await process(row).catch((e) => console.error("tip recheck", row.id, e));
      return rows.length;
    },

    async feed(jarId: string, before: string | null, limit: number) {
      const { rows } = await db.query<TipRow>(
        "select * from tips where jar_id = $1 and status = 'confirmed' and not removed and ($2::bigint is null or id < $2::bigint) order by id desc limit $3",
        [jarId, before, limit],
      );
      return rows;
    },

    /** For the jar's own wallets: every confirmed tip, removed ones too. */
    async manageFeed(jarId: string, before: string | null, limit: number) {
      const { rows } = await db.query<TipRow>(
        "select * from tips where jar_id = $1 and status = 'confirmed' and ($2::bigint is null or id < $2::bigint) order by id desc limit $3",
        [jarId, before, limit],
      );
      return rows;
    },

    async totals(jarId: string): Promise<{ usdCents: number; count: number }> {
      const { rows } = await db.query<{ cents: string; count: string }>(
        "select coalesce(sum(usd_cents), 0) as cents, count(*) as count from tips where jar_id = $1 and status = 'confirmed' and not removed",
        [jarId],
      );
      return { usdCents: Number(rows[0]!.cents), count: Number(rows[0]!.count) };
    },

    async get(q: Queryable, jarId: string, id: string, forUpdate = false): Promise<TipRow | null> {
      if (!/^[0-9]{1,18}$/.test(id)) return null;
      const { rows } = await q.query<TipRow>(`select * from tips where jar_id = $1 and id = $2${forUpdate ? " for update" : ""}`, [jarId, id]);
      return rows[0] ?? null;
    },

    async setState(q: Queryable, id: string, state: TipState): Promise<TipRow> {
      const { rows } = await q.query<TipRow>("update tips set hidden = $2, removed = $3 where id = $1 returning *", [id, state === "hidden", state === "removed"]);
      return rows[0]!;
    },

    toPublic: (r: TipRow) => rowToPublicTip(r, network),
  };
}

export type TipService = ReturnType<typeof createTipService>;
