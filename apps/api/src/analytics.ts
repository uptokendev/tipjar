/**
 * First-party analytics: what the page reports (POST /api/events), how often link preview
 * pictures are fetched, and the numbers the operator reads (GET /api/admin/stats).
 *
 * No IP address or user agent is stored. A visitor who said yes is a random id from their own
 * browser. Everyone else is a hash of IP and user agent with a salt that changes every UTC day
 * and is then deleted.
 *
 * Every field of an event comes from a stranger: it is checked against a list or a pattern, or
 * dropped. Beer and jar numbers come from the tips and jars tables, never from events.
 */

import { createHash, randomBytes } from "node:crypto";
import { isChainKey, SLUG_RE } from "@tipjar/core";
import type { Db } from "./db.js";
import type { JarRow } from "./store.js";
import type { VerificationService } from "./verifications.js";
import type { XLinks } from "./xlink.js";

export const EVENT_MAX_BYTES = 2048;
export const VISIT_GAP_MS = 30 * 60_000;
export const RAW_MONTHS = 13;
export const MAX_RANGE_DAYS = 400;
export const DEFAULT_RANGE_DAYS = 30;
const DAY_MS = 86_400_000;
const TOP = 50;
const MAX_ENGAGED_SECONDS = 1800;
const MAX_PATH = 200;

export type EventType = "pageview" | "engaged" | "wallet_connect" | "beer_started" | "beer_sent" | "jar_created" | "share_click" | "consent";
const TYPES: readonly string[] = ["pageview", "engaged", "wallet_connect", "beer_started", "beer_sent", "jar_created", "share_click", "consent"];
type Consent = "yes" | "no" | "unanswered";
export type CardKind = "jar" | "beer" | "default";

export interface ParsedEvent {
  type: EventType;
  path: string;
  consent: Consent;
  vid: string | null;
  utm: { source: string | null; medium: string | null; campaign: string | null };
  /** The referring site's host, without www. */
  referrer: string | null;
  seconds: number | null;
  kind: string | null;
  chain: string | null;
  asset: string | null;
  usdCents: number | null;
  slug: string | null;
}

export class EventError extends Error {}

const BOTS = /(?<!cu)bot\b|bot[\/_-]|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|whatsapp|embedly|phantomjs|puppeteer|playwright|selenium|curl\/|wget|python|node-fetch|axios|go-http|java\/|okhttp|monitoring|uptime/i;

/** Browsers name themselves "Mozilla/..."; scripts mostly do not. */
export const isBot = (ua: string) => !ua.startsWith("Mozilla/") || BOTS.test(ua);

export function deviceOf(ua: string): "mobile" | "tablet" | "desktop" {
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobi/i.test(ua))) return "tablet";
  return /Mobi|iPhone|iPod|Android/i.test(ua) ? "mobile" : "desktop";
}

export function browserOf(ua: string): string {
  if (/Edg(e|A|iOS)?\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/SamsungBrowser\//.test(ua)) return "Samsung Internet";
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox";
  if (/Chrome\/|CriOS\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "Other";
}

/** A campaign tag: short and plain, else not kept. */
const tag = (v: string | null) => (v && /^[\p{L}\p{N} _.:+-]{1,60}$/u.test(v) ? v.toLowerCase() : null);

/**
 * The page's path without its query and hash, lowercase, at most 200 characters, with
 * transaction ids and addresses replaced. utm_source, utm_medium and utm_campaign are read
 * from the query and kept apart.
 */
export function normalizePath(raw: unknown): { path: string; utm: ParsedEvent["utm"] } {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.length > 1500) throw new EventError("path");
  const [noHash = ""] = raw.split("#");
  const q = noHash.indexOf("?");
  const pathname = q < 0 ? noHash : noHash.slice(0, q);
  const params = new URLSearchParams(q < 0 ? "" : noHash.slice(q + 1));
  const parts = pathname.split("/").filter(Boolean);
  const cleaned = parts.map((part, i) => {
    // /<jar>/beer/<chain>/<transaction>
    if (i === 3 && parts[1]?.toLowerCase() === "beer") return ":tx";
    if (/0x[0-9a-f]{40,}/i.test(part)) return ":hex";
    if (/^[1-9A-HJ-NP-Za-km-z]{43,}$/.test(part)) return ":tx";
    return part.toLowerCase().replace(/[^a-z0-9._~%:-]/g, "");
  });
  return {
    path: `/${cleaned.join("/")}`.slice(0, MAX_PATH),
    utm: { source: tag(params.get("utm_source")), medium: tag(params.get("utm_medium")), campaign: tag(params.get("utm_campaign")) },
  };
}

/** The host of the page that linked here, or null (none, unreadable, or this site itself). */
export function referrerHost(raw: unknown, own: readonly string[]): string | null {
  if (typeof raw !== "string" || !raw || raw.length > 1000) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "android-app:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!/^[a-z0-9._-]{1,100}$/.test(host) || own.includes(host)) return null;
  return host;
}

/** Checks one event. Throws EventError for anything that is not exactly what the page sends. */
export function parseEvent(body: unknown, ownHosts: readonly string[]): ParsedEvent {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new EventError("body");
  const b = body as Record<string, unknown>;
  const type = b.type as EventType;
  if (typeof b.type !== "string" || !TYPES.includes(b.type)) throw new EventError("type");
  const consent = (b.consent ?? "unanswered") as Consent;
  if (consent !== "yes" && consent !== "no" && consent !== "unanswered") throw new EventError("consent");
  if (type === "consent" && consent === "unanswered") throw new EventError("consent");
  // An id counts only with a yes; without one it is not even looked at.
  let vid: string | null = null;
  if (consent === "yes") {
    if (typeof b.vid !== "string" || !/^[a-f0-9]{32}$/.test(b.vid)) throw new EventError("vid");
    vid = b.vid;
  }
  const { path, utm } = normalizePath(b.path);
  const out: ParsedEvent = { type, path, consent, vid, utm, referrer: referrerHost(b.referrer, ownHosts), seconds: null, kind: null, chain: null, asset: null, usdCents: null, slug: null };
  const oneOf = (v: unknown, allowed: string[], name: string) => {
    if (typeof v !== "string" || !allowed.includes(v)) throw new EventError(name);
    return v;
  };
  const int = (v: unknown, min: number, max: number, name: string) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new EventError(name);
    return v;
  };
  if (type === "engaged") out.seconds = int(b.seconds, 1, MAX_ENGAGED_SECONDS, "seconds");
  if (type === "wallet_connect") out.kind = oneOf(b.kind, ["evm", "solana"], "kind");
  if (type === "share_click") out.kind = oneOf(b.what, ["jar", "beer"], "what");
  if (type === "beer_started" || type === "beer_sent") {
    if (!isChainKey(b.chain)) throw new EventError("chain");
    out.chain = b.chain;
    if (typeof b.asset !== "string" || !/^[A-Za-z0-9]{1,12}$/.test(b.asset)) throw new EventError("asset");
    out.asset = b.asset;
  }
  if (type === "beer_sent") {
    out.usdCents = int(b.usdCents, 0, 1_100_000, "usdCents");
    if (typeof b.slug !== "string" || !SLUG_RE.test(b.slug)) throw new EventError("slug");
    out.slug = b.slug;
  }
  return out;
}

export interface Visitor {
  ip: string;
  ua: string;
  /** Two letters from the proxy in front (cf-ipcountry), if it gives one. */
  country?: string;
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);
const validDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(dayStart(v).getTime()) && dayOf(dayStart(v)) === v;

/** from and to (both included) as the stats route takes them; null: not a usable range. */
export function statsRange(from: string | undefined, to: string | undefined, now: Date): { from: string; to: string } | null {
  const end = to ?? dayOf(now);
  if (!validDay(end)) return null;
  const start = from ?? dayOf(new Date(dayStart(end).getTime() - (DEFAULT_RANGE_DAYS - 1) * DAY_MS));
  if (!validDay(start)) return null;
  const days = (dayStart(end).getTime() - dayStart(start).getTime()) / DAY_MS + 1;
  return days >= 1 && days <= MAX_RANGE_DAYS ? { from: start, to: end } : null;
}

const SQL_DAY = (column: string) => `to_char(${column} at time zone 'utc', 'YYYY-MM-DD')`;

interface VisitRow {
  day: string;
  pageviews: number;
  seconds: number;
  source: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  device: string;
  browser: string;
  country: string | null;
}

interface DayTotals {
  visitors: number;
  visits: number;
  pageviews: number;
  bounces: number;
  visitSeconds: number;
  shareClicks: number;
}

const isBounce = (v: VisitRow) => v.pageviews === 1 && v.seconds < 10;
const num = (v: unknown) => Number(v ?? 0);

/** Counts rows by a key, biggest first, at most 50. */
function ranked<T>(rows: T[], key: (row: T) => string | null): { key: string; n: number }[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const k = key(row);
    if (k !== null) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key)).slice(0, TOP);
}

export interface AnalyticsDeps {
  db: Db;
  now: () => Date;
  verifications: Pick<VerificationService, "publicFor" | "rowsForJars">;
  xLinks?: XLinks;
}

export function createAnalytics({ db, now, verifications, xLinks }: AnalyticsDeps) {
  let salt: { day: string; value: Promise<string> } | null = null;

  /** Today's salt, made once per UTC day. Making one deletes the older ones. */
  function saltFor(day: string): Promise<string> {
    if (salt?.day !== day) {
      const value = (async () => {
        await db.query("delete from analytics_salts where day < $1::date", [day]);
        await db.query("insert into analytics_salts (day, salt) values ($1::date, $2) on conflict (day) do nothing", [day, randomBytes(32).toString("hex")]);
        return (await db.query<{ salt: string }>("select salt from analytics_salts where day = $1::date", [day])).rows[0]!.salt;
      })();
      salt = { day, value };
      value.catch(() => (salt = null));
    }
    return salt.value;
  }

  async function record(e: ParsedEvent, visitor: Visitor): Promise<void> {
    const t = now();
    const hash = `h:${createHash("sha256").update(`${await saltFor(dayOf(t))}\n${visitor.ip}\n${visitor.ua}`).digest("hex").slice(0, 32)}`;
    const key = e.vid ? `i:${e.vid}` : hash;
    // The yes comes after the first page was counted without an id: move this visit to the id,
    // or every person who says yes is counted twice.
    if (e.type === "consent" && e.vid) {
      await db.query("update analytics_events set visitor = $1, consented = true, consent = 'yes' where visitor = $2 and consent = 'unanswered' and ts > $3", [key, hash, new Date(t.getTime() - VISIT_GAP_MS)]);
    }
    const country = visitor.country && /^[A-Z]{2}$/.test(visitor.country) && visitor.country !== "XX" ? visitor.country : null;
    await db.query(
      `insert into analytics_events (ts, type, visitor, consented, consent, path, source, utm_source, utm_medium, utm_campaign, device, browser, country, seconds, kind, chain, asset, usd_cents, slug)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [t, e.type, key, !!e.vid, e.consent, e.path, e.utm.source ?? e.referrer, e.utm.source, e.utm.medium, e.utm.campaign, deviceOf(visitor.ua), browserOf(visitor.ua), country, e.seconds, e.kind, e.chain, e.asset, e.usdCents, e.slug],
    );
  }

  async function countCard(kind: CardKind): Promise<void> {
    await db.query("insert into analytics_cards (day, kind, views) values ($1::date, $2, 1) on conflict (day, kind) do update set views = analytics_cards.views + 1", [dayOf(now()), kind]);
  }

  /** One row per visit: the same visitor with less than 30 minutes off screen in between. */
  async function visits(start: Date, end: Date): Promise<VisitRow[]> {
    const { rows } = await db.query<VisitRow>(
      `with e as (
         select *, ts - make_interval(secs => coalesce(seconds, 0)) - lag(ts) over (partition by visitor order by ts, id) as gap
         from analytics_events where ts >= $1 and ts < $2
       ), s as (
         select *, sum(case when gap is null or gap > make_interval(mins => ${VISIT_GAP_MS / 60_000}) then 1 else 0 end) over (partition by visitor order by ts, id) as visit
         from e
       )
       select ${SQL_DAY("min(ts)")} as day,
         (count(*) filter (where type = 'pageview'))::int as pageviews,
         coalesce(sum(seconds) filter (where type = 'engaged'), 0)::int as seconds,
         (array_agg(source order by ts, id) filter (where type = 'pageview'))[1] as source,
         (array_agg(utm_source order by ts, id) filter (where type = 'pageview'))[1] as utm_source,
         (array_agg(utm_medium order by ts, id) filter (where type = 'pageview'))[1] as utm_medium,
         (array_agg(utm_campaign order by ts, id) filter (where type = 'pageview'))[1] as utm_campaign,
         (array_agg(device order by ts, id))[1] as device,
         (array_agg(browser order by ts, id))[1] as browser,
         (array_agg(country order by ts, id))[1] as country
       from s group by visitor, visit
       having count(*) filter (where type = 'pageview') > 0`,
      [start, end],
    );
    return rows;
  }

  /** The daily totals of the raw events in a range, only for days that have events. */
  async function rawDays(start: Date, end: Date, found?: VisitRow[]): Promise<Map<string, DayTotals>> {
    const days = new Map<string, DayTotals>();
    const { rows } = await db.query<{ day: string; visitors: string; pageviews: string; share_clicks: string }>(
      `select ${SQL_DAY("ts")} as day, count(distinct visitor) as visitors,
         count(*) filter (where type = 'pageview') as pageviews, count(*) filter (where type = 'share_click') as share_clicks
       from analytics_events where ts >= $1 and ts < $2 group by 1`,
      [start, end],
    );
    for (const r of rows) days.set(r.day, { visitors: num(r.visitors), pageviews: num(r.pageviews), shareClicks: num(r.share_clicks), visits: 0, bounces: 0, visitSeconds: 0 });
    for (const v of found ?? (await visits(start, end))) {
      const d = days.get(v.day)!;
      d.visits++;
      d.visitSeconds += v.seconds;
      if (isBounce(v)) d.bounces++;
    }
    return days;
  }

  async function storedDays(from: string, to: string): Promise<Map<string, DayTotals>> {
    const { rows } = await db.query<Record<string, unknown>>(
      "select to_char(day, 'YYYY-MM-DD') as day, visitors, visits, pageviews, bounces, visit_seconds, share_clicks from analytics_daily where day between $1::date and $2::date",
      [from, to],
    );
    return new Map(rows.map((r) => [String(r.day), { visitors: num(r.visitors), visits: num(r.visits), pageviews: num(r.pageviews), bounces: num(r.bounces), visitSeconds: num(r.visit_seconds), shareClicks: num(r.share_clicks) }]));
  }

  /**
   * Writes the daily totals of ended days, then deletes events older than 13 months (whole
   * days) and old salts. Run every hour.
   */
  async function cleanup(): Promise<void> {
    const t = now();
    const today = dayOf(t);
    const { rows } = await db.query<{ day: string }>(
      `select distinct ${SQL_DAY("e.ts")} as day from analytics_events e
       where e.ts < $1 and not exists (select 1 from analytics_daily d where d.day = (e.ts at time zone 'utc')::date)
       order by 1`,
      [dayStart(today)],
    );
    for (const { day } of rows) {
      const d = (await rawDays(dayStart(day), new Date(dayStart(day).getTime() + DAY_MS))).get(day)!;
      await db.query(
        `insert into analytics_daily (day, visitors, visits, pageviews, bounces, visit_seconds, share_clicks) values ($1::date, $2, $3, $4, $5, $6, $7)
         on conflict (day) do nothing`,
        [day, d.visitors, d.visits, d.pageviews, d.bounces, d.visitSeconds, d.shareClicks],
      );
    }
    const cutoff = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - RAW_MONTHS, t.getUTCDate()));
    await db.query("delete from analytics_events where ts < $1", [cutoff]);
    await db.query("delete from analytics_salts where day < $1::date", [today]);
  }

  async function traffic(from: string, to: string, days: string[], start: Date, end: Date) {
    const found = await visits(start, end);
    const raw = await rawDays(start, end, found);
    const stored = await storedDays(from, to);
    // A day whose events are gone comes from its stored totals.
    const perDay = days.map((day) => ({ day, ...(raw.get(day) ?? stored.get(day) ?? { visitors: 0, visits: 0, pageviews: 0, bounces: 0, visitSeconds: 0, shareClicks: 0 }) }));
    const sum = (key: keyof DayTotals, list = perDay) => list.reduce((n, d) => n + d[key], 0);
    const old = perDay.filter((d) => !raw.has(d.day));

    const one = async (sql: string, params: unknown[] = [start, end]) => num((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
    const inRange = "analytics_events where ts >= $1 and ts < $2";
    const [visitors, returning, consentRows, pages, funnel] = await Promise.all([
      one(`select count(distinct visitor) as n from ${inRange}`),
      one(`select count(distinct a.visitor) as n from analytics_events a where a.ts >= $1 and a.ts < $2 and a.consented
           and exists (select 1 from analytics_events b where b.visitor = a.visitor and b.ts < $1)`),
      db.query<{ consent: Consent; n: string }>(
        `select consent, count(*) as n from (select distinct on (visitor) visitor, consent from ${inRange} order by visitor, ts desc, id desc) latest group by consent`,
        [start, end],
      ),
      db.query<{ path: string; pageviews: string; visitors: string }>(
        `select path, count(*) as pageviews, count(distinct visitor) as visitors from ${inRange} and type = 'pageview' group by path order by 2 desc, 1 limit ${TOP}`,
        [start, end],
      ),
      // jar_view: a jar's own page. A wallet counts when it was connected on one.
      db.query<{ step: string; n: string }>(
        `with jar_paths as (select '/' || slug as path from jars),
         steps as (
           select case when type = 'pageview' then 'jar_view' else type end as step, visitor from analytics_events
           where ts >= $1 and ts < $2 and (type in ('beer_started', 'beer_sent') or (type in ('pageview', 'wallet_connect') and path in (select path from jar_paths)))
         )
         select step, count(distinct visitor) as n from steps group by step`,
        [start, end],
      ),
    ]);
    const consent = { yes: 0, no: 0, unanswered: 0 };
    for (const r of consentRows.rows) consent[r.consent] = num(r.n);
    const allVisits = sum("visits");
    const campaigns = ranked(found, (v) => (v.utm_source || v.utm_medium || v.utm_campaign ? JSON.stringify([v.utm_source ?? "", v.utm_medium ?? "", v.utm_campaign ?? ""]) : null));
    return {
      shareClicks: sum("shareClicks"),
      traffic: {
        totals: {
          visitors: visitors + sum("visitors", old),
          visits: allVisits,
          pageviews: sum("pageviews"),
          bounceRate: allVisits ? Math.round((sum("bounces") / allVisits) * 1000) / 1000 : 0,
          avgVisitSeconds: allVisits ? Math.round(sum("visitSeconds") / allVisits) : 0,
          returningVisitors: returning,
          consent,
        },
        daily: perDay.map((d) => ({ day: d.day, visitors: d.visitors, visits: d.visits, pageviews: d.pageviews })),
        pages: pages.rows.map((r) => ({ path: r.path, pageviews: num(r.pageviews), visitors: num(r.visitors) })),
        sources: ranked(found, (v) => v.source ?? "direct").map((r) => ({ source: r.key, visits: r.n })),
        campaigns: campaigns.map((r) => {
          const [source, medium, campaign] = JSON.parse(r.key) as [string, string, string];
          return { source, medium, campaign, visits: r.n };
        }),
        devices: ranked(found, (v) => v.device).map((r) => ({ device: r.key, visits: r.n })),
        browsers: ranked(found, (v) => v.browser).map((r) => ({ browser: r.key, visits: r.n })),
        countries: ranked(found, (v) => v.country).map((r) => ({ country: r.key, visits: r.n })),
      },
      funnel: ["jar_view", "wallet_connect", "beer_started", "beer_sent"].map((step) => ({ step, visitors: num(funnel.rows.find((r) => r.step === step)?.n) })),
    };
  }

  /** From the tips table: confirmed only. A beer's day is when it was mined. */
  async function beers(days: string[], start: Date, end: Date) {
    const when = "coalesce(t.block_time, t.received_at)";
    const where = `from tips t where t.status = 'confirmed' and ${when} >= $1 and ${when} < $2`;
    const q = async <T>(sql: string) => (await db.query<T>(sql, [start, end])).rows;
    const money = "count(*) as count, coalesce(sum(t.usd_cents), 0) as cents";
    const plain = `${where} and t.kind = 'tip'`;
    const [totals, daily, byChain, byAsset, topJars, burns] = await Promise.all([
      q<{ count: string; cents: string; payers: string; jars: string }>(
        `select ${money}, count(distinct case when t.from_address like '0x%' then lower(t.from_address) else t.from_address end) as payers, count(distinct t.jar_id) as jars ${plain}`,
      ),
      q<{ day: string; count: string; cents: string }>(`select ${SQL_DAY(when)} as day, ${money} ${plain} group by 1`),
      q<{ chain: string; count: string; cents: string }>(`select t.chain, ${money} ${plain} group by 1 order by 3 desc, 1 limit ${TOP}`),
      q<{ chain: string; symbol: string | null; count: string; cents: string }>(`select t.chain, t.symbol, ${money} ${plain} group by 1, 2 order by 4 desc, 1, 2 limit ${TOP}`),
      q<{ slug: string; name: string; count: string; cents: string }>(
        `select j.slug, j.name, ${money} from tips t join jars j on j.id = t.jar_id
         where t.status = 'confirmed' and t.kind = 'tip' and ${when} >= $1 and ${when} < $2 group by j.id order by 4 desc, 1 limit ${TOP}`,
      ),
      q<{ count: string; cents: string }>(`select ${money} ${where} and t.kind = 'burn'`),
    ]);
    const amount = (r: { count: string; cents: string } | undefined) => ({ count: num(r?.count), usdCents: num(r?.cents) });
    const all = totals[0]!;
    return {
      totals: {
        ...amount(all),
        payers: num(all.payers),
        avgUsdCents: num(all.count) ? Math.round(num(all.cents) / num(all.count)) : 0,
        jarsTipped: num(all.jars),
      },
      daily: days.map((day) => ({ day, ...amount(daily.find((r) => r.day === day)) })),
      byChain: byChain.map((r) => ({ chain: r.chain, ...amount(r) })),
      byAsset: byAsset.map((r) => ({ chain: r.chain, symbol: r.symbol ?? "", ...amount(r) })),
      topJars: topJars.map((r) => ({ slug: r.slug, name: r.name, ...amount(r) })),
      burns: amount(burns[0]),
    };
  }

  /** Jars whose website or GitHub badge shows right now, by the same rule as the jar page. */
  async function verifiedCount(): Promise<number> {
    const { rows } = await db.query<JarRow>("select * from jars where id in (select jar_id from jar_verifications where status = 'verified')");
    const checks = await verifications.rowsForJars(rows.map((r) => r.id));
    let n = 0;
    for (const row of rows) if ((await verifications.publicFor(row, checks.get(String(row.id)))).length) n++;
    return n;
  }

  async function xBadgeCount(): Promise<number> {
    const { rows } = await db.query<JarRow>("select * from jars where id in (select jar_id from x_link_approvals where lapsed_at is null)");
    return (await xLinks?.liveForJars(rows))?.size ?? 0;
  }

  async function jars(days: string[], start: Date, end: Date) {
    const { rows } = await db.query<{ total: string; coin: string; with_beers: string }>(
      `select count(*) as total, count(*) filter (where coalesce(coin, burn) is not null) as coin,
         count(*) filter (where exists (select 1 from tips t where t.jar_id = jars.id and t.kind = 'tip' and t.status = 'confirmed')) as with_beers
       from jars`,
    );
    const daily = (await db.query<{ day: string; created: string }>(`select ${SQL_DAY("created_at")} as day, count(*) as created from jars where created_at >= $1 and created_at < $2 group by 1`, [start, end])).rows;
    const perDay = days.map((day) => ({ day, created: num(daily.find((r) => r.day === day)?.created) }));
    const [verified, xBadge] = await Promise.all([verifiedCount(), xBadgeCount()]);
    return {
      totals: {
        all: num(rows[0]!.total),
        createdInRange: perDay.reduce((n, d) => n + d.created, 0),
        verified,
        xBadge,
        coinJars: num(rows[0]!.coin),
        withBeers: num(rows[0]!.with_beers),
      },
      daily: perDay,
    };
  }

  async function stats(range: { from: string; to: string }) {
    const { from, to } = range;
    const start = dayStart(from);
    const end = new Date(dayStart(to).getTime() + DAY_MS);
    const days: string[] = [];
    for (let t = start.getTime(); t < end.getTime(); t += DAY_MS) days.push(dayOf(new Date(t)));
    const [seen, tipped, jarNumbers, cards] = await Promise.all([
      traffic(from, to, days, start, end),
      beers(days, start, end),
      jars(days, start, end),
      db.query<{ kind: CardKind; views: string }>("select kind, sum(views) as views from analytics_cards where day between $1::date and $2::date group by kind", [from, to]),
    ]);
    const views = (kind: CardKind) => num(cards.rows.find((r) => r.kind === kind)?.views);
    return {
      range: { from, to },
      generatedAt: now().toISOString(),
      traffic: seen.traffic,
      funnel: seen.funnel,
      beers: tipped,
      jars: jarNumbers,
      shares: { beerCardViews: views("beer"), jarCardViews: views("jar"), shareClicks: seen.shareClicks },
    };
  }

  return { record, countCard, cleanup, stats };
}

export type Analytics = ReturnType<typeof createAnalytics>;
