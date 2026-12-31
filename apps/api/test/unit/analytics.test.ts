import { jarFileFor } from "@tipjar/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { browserOf, createAnalytics, deviceOf, isBot, normalizePath, parseEvent, referrerHost, statsRange } from "../../src/analytics.js";
import { loadConfig } from "../../src/config.js";
import { evmSigner, jarBody, ORIGIN, setup } from "../helpers.js";

const TOKEN = "t".repeat(40);
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const VID = "a".repeat(32);
const MIN = 60_000;
const DAY = 86_400_000;

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  s = await setup({ config: { adminStatsToken: TOKEN, trustProxy: true } });
});
afterEach(async () => {
  await s.close();
});

/** One event as the page posts it. */
async function send(event: Record<string, unknown> | string, over: { ip?: string; ua?: string; origin?: string | null; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = {
    "content-type": "text/plain;charset=UTF-8",
    "user-agent": over.ua ?? CHROME,
    "x-forwarded-for": over.ip ?? "203.0.113.1",
    ...over.headers,
  };
  if (over.origin !== null) headers.origin = over.origin ?? ORIGIN;
  return s.app.request("/api/events", { method: "POST", headers, body: typeof event === "string" ? event : JSON.stringify({ type: "pageview", path: "/", ...event }) });
}

const rows = async () => (await s.db.query<Record<string, any>>("select * from analytics_events order by id")).rows;
const get = async (query = "", token: string | null = TOKEN) => {
  const res = await s.app.request(`/api/admin/stats${query}`, { headers: token === null ? {} : { authorization: `Bearer ${token}` } });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};

describe("checking what the page sends", () => {
  it("normalises paths and keeps only campaign tags", () => {
    expect(normalizePath("/My-Project?edit=1&utm_source=X&utm_medium=social&utm_campaign=Launch#top")).toEqual({ path: "/my-project", utm: { source: "x", medium: "social", campaign: "launch" } });
    expect(normalizePath(`/acme/beer/base/0x${"a".repeat(64)}`).path).toBe("/acme/beer/base/:tx");
    expect(normalizePath(`/acme/beer/solana/${"5".repeat(88)}`).path).toBe("/acme/beer/solana/:tx");
    expect(normalizePath(`/x/0x${"a".repeat(40)}`).path).toBe("/x/:hex");
    expect(normalizePath(`/${"B".repeat(70)}`).path).toBe("/:tx");
    expect(normalizePath("//a//<script>/").path).toBe("/a/script");
    expect(normalizePath(`/${"a/".repeat(400)}`).path).toHaveLength(200);
    expect(normalizePath("/?utm_source=<b>").utm.source).toBeNull();
    for (const bad of [undefined, 3, "", "my-project", "https://evil.example/", `/${"a".repeat(2000)}`]) expect(() => normalizePath(bad)).toThrow();
  });

  it("keeps the referring host only, never this site's own", () => {
    expect(referrerHost("https://www.X.com/status/1?s=2", ["buymeabeer.xyz"])).toBe("x.com");
    expect(referrerHost("https://buymeabeer.xyz/acme", ["buymeabeer.xyz"])).toBeNull();
    expect(referrerHost("javascript:alert(1)", [])).toBeNull();
    expect(referrerHost("not a url", [])).toBeNull();
  });

  it("refuses unknown types, wrong fields and ids without a yes", () => {
    const ok = (e: Record<string, unknown>) => parseEvent({ path: "/acme", ...e }, []);
    expect(ok({ type: "pageview", vid: VID }).vid).toBeNull(); // no yes: the id is not kept
    expect(ok({ type: "beer_sent", chain: "base", asset: "USDC", usdCents: 500, slug: "acme" })).toMatchObject({ chain: "base", usdCents: 500 });
    for (const bad of [
      null,
      [],
      "x",
      { type: "sql" },
      { type: "toString" },
      { type: "pageview", consent: "maybe" },
      { type: "pageview", consent: "yes" },
      { type: "pageview", consent: "yes", vid: "../x" },
      { type: "consent" },
      { type: "engaged", seconds: -1 },
      { type: "engaged", seconds: 1e9 },
      { type: "engaged", seconds: "5" },
      { type: "wallet_connect", kind: "btc" },
      { type: "share_click", what: "all" },
      { type: "beer_started", chain: "doge", asset: "USDC" },
      { type: "beer_started", chain: "base", asset: "x".repeat(50) },
      { type: "beer_sent", chain: "base", asset: "ETH", usdCents: 1e12, slug: "acme" },
      { type: "beer_sent", chain: "base", asset: "ETH", usdCents: 5, slug: "A B" },
    ]) {
      expect(() => ok(bad as never), JSON.stringify(bad)).toThrow();
    }
  });

  it("tells bots, devices and browsers apart", () => {
    for (const ua of ["", "curl/8.0", "Twitterbot/1.0", "Mozilla/5.0 (compatible; Googlebot/2.1)", "Mozilla/5.0 HeadlessChrome/130.0", "Mozilla/5.0 (compatible; bingbot/2.0)", "WhatsApp/2.23"]) expect(isBot(ua), ua).toBe(true);
    // A wallet's own browser is a person.
    for (const ua of [CHROME, IPHONE, `${IPHONE} Phantom/ios`, "Mozilla/5.0 (Linux; Android 12; CUBOT P50) Chrome/120 Mobile"]) expect(isBot(ua), ua).toBe(false);
    expect([deviceOf(IPHONE), deviceOf(CHROME), deviceOf("Mozilla/5.0 (iPad)"), deviceOf("Mozilla/5.0 (Linux; Android 14)")]).toEqual(["mobile", "desktop", "tablet", "tablet"]);
    expect([browserOf(CHROME), browserOf(IPHONE), browserOf(`${CHROME} Edg/130.0`), browserOf("Mozilla/5.0 Firefox/131.0")]).toEqual(["Chrome", "Safari", "Edge", "Firefox"]);
  });
});

describe("POST /api/events", () => {
  it("stores an event without the address or the user agent", async () => {
    const res = await send({ path: "/acme?utm_source=x&secret=1", referrer: "https://t.co/abc" }, { headers: { "cf-ipcountry": "NL" } });
    expect(res.status).toBe(204);
    const [row] = await rows();
    expect(row).toMatchObject({ type: "pageview", path: "/acme", source: "x", utm_source: "x", consent: "unanswered", consented: false, device: "desktop", browser: "Chrome", country: "NL" });
    expect(row!.visitor).toMatch(/^h:[0-9a-f]{32}$/);
    const stored = JSON.stringify([await rows(), (await s.db.query("select * from analytics_salts")).rows]);
    expect(stored).not.toContain("203.0.113.1");
    expect(stored).not.toContain("Mozilla");
    expect(stored).not.toContain("secret");
  });

  it("is for this site's pages, small, and ignores bots", async () => {
    expect((await send({}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await send({}, { origin: null })).status).toBe(403);
    expect((await send({ path: "/", pad: "x".repeat(3000) })).status).toBe(413);
    expect((await send("not json")).status).toBe(400);
    expect((await send({ type: "drop table" })).status).toBe(400);
    expect((await send({}, { ua: "Googlebot" })).status).toBe(204);
    expect(await rows()).toEqual([]);
  });

  it("limits one address", async () => {
    for (let i = 0; i < 120; i++) expect((await send({})).status).toBe(204);
    expect((await send({})).status).toBe(429);
    expect((await send({}, { ip: "203.0.113.2" })).status).toBe(204);
    s.clock.advance(MIN);
    expect((await send({})).status).toBe(204);
  });

  it("changes the hash every day and deletes the old salt", async () => {
    await send({});
    await send({});
    await send({}, { ua: IPHONE });
    const salt = (await s.db.query<{ salt: string }>("select salt from analytics_salts")).rows[0]!.salt;
    s.clock.advance(DAY);
    await send({});
    const visitors = (await rows()).map((r) => r.visitor);
    expect(visitors[0]).toBe(visitors[1]);
    expect(visitors[2]).not.toBe(visitors[0]);
    expect(visitors[3]).not.toBe(visitors[0]);
    const { rows: salts } = await s.db.query<{ salt: string }>("select salt from analytics_salts");
    expect(salts).toHaveLength(1);
    expect(salts[0]!.salt).not.toBe(salt);
  });

  it("counts a yes by the id, and moves the visit so far to it", async () => {
    await send({ path: "/acme" });
    await send({ type: "consent", path: "/acme", consent: "yes", vid: VID });
    await send({ path: "/mine", consent: "yes", vid: VID });
    expect((await rows()).map((r) => [r.visitor, r.consented, r.consent])).toEqual(Array(3).fill([`i:${VID}`, true, "yes"]));
  });

  it("keeps no id after a no", async () => {
    await send({ type: "consent", consent: "no", vid: VID });
    const [row] = await rows();
    expect(row).toMatchObject({ consent: "no", consented: false });
    expect(row!.visitor).toMatch(/^h:/);
  });
});

describe("GET /api/admin/stats", () => {
  it("needs the token", async () => {
    expect((await get("", null)).status).toBe(401);
    expect((await get("", "wrong")).status).toBe(401);
    expect((await get("", `${TOKEN}x`)).status).toBe(401);
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
  });

  it("does not exist without ADMIN_STATS_TOKEN", async () => {
    const off = await setup();
    try {
      const res = await off.app.request("/api/admin/stats", { headers: { authorization: `Bearer ${TOKEN}` } });
      expect(res.status).toBe(404);
    } finally {
      await off.close();
    }
  });

  it("refuses a short token at start and reads a long one", () => {
    expect(() => loadConfig({ ADMIN_STATS_TOKEN: "short" })).toThrow(/32/);
    expect(loadConfig({ ADMIN_STATS_TOKEN: TOKEN }).adminStatsToken).toBe(TOKEN);
    expect(loadConfig({}).adminStatsToken).toBeUndefined();
  });

  it("checks the range and is rate limited", async () => {
    const now = new Date("2026-12-31T12:00:00Z");
    expect(statsRange(undefined, undefined, now)).toEqual({ from: "2026-12-02", to: "2026-12-31" });
    expect(statsRange("2025-11-27", "2026-12-31", now)).not.toBeNull(); // 400 days
    expect(statsRange("2025-11-26", "2026-12-31", now)).toBeNull();
    for (const q of ["?from=2026-13-01", "?from=2026-02-30", "?from=2026-12-02&to=2026-12-01", "?to=today"]) expect((await get(q)).status, q).toBe(400);
    for (let i = 0; i < 70; i++) await get("?to=x", "wrong");
    expect((await get()).status).toBe(429);
  });

  it("gives every day, zero filled, and empty lists when there is nothing", async () => {
    const { body } = await get("?from=2026-12-26&to=2026-12-28");
    expect(body.range).toEqual({ from: "2026-12-26", to: "2026-12-28" });
    expect(body.traffic.daily).toEqual(["2026-12-26", "2026-12-27", "2026-12-28"].map((day) => ({ day, visitors: 0, visits: 0, pageviews: 0 })));
    expect(body.beers.daily).toEqual(["2026-12-26", "2026-12-27", "2026-12-28"].map((day) => ({ day, count: 0, usdCents: 0 })));
    expect(body.jars.daily.map((d: any) => d.created)).toEqual([0, 0, 0]);
    expect(body.traffic.totals).toEqual({ visitors: 0, visits: 0, pageviews: 0, bounceRate: 0, avgVisitSeconds: 0, returningVisitors: 0, consent: { yes: 0, no: 0, unanswered: 0 } });
    expect(body.funnel).toEqual(["jar_view", "wallet_connect", "beer_started", "beer_sent"].map((step) => ({ step, visitors: 0 })));
    expect(body.shares).toEqual({ beerCardViews: 0, jarCardViews: 0, shareClicks: 0 });
    expect(body.beers.byChain).toEqual([]);
  });

  it("counts traffic, the funnel, beers, jars and shares", async () => {
    const owner = evmSigner();
    const jar = jarBody("acme", owner.address);
    s.web.set("https://example.org/.well-known/tipjar.json", jarFileFor(jar as never));
    expect((await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(owner, "create", jar)] })).status).toBe(201);
    await s.verifications.settled();

    // Yesterday: the consenting visitor was here before the range.
    s.clock.advance(-DAY);
    await send({ path: "/", consent: "yes", vid: VID });
    s.clock.advance(DAY);

    // One visitor with a yes: two pages, then a beer. From X with a campaign.
    const me = { consent: "yes", vid: VID };
    await send({ ...me, path: "/?utm_source=x&utm_medium=social&utm_campaign=launch" });
    await send({ ...me, type: "engaged", path: "/", seconds: 20 });
    s.clock.advance(MIN);
    await send({ ...me, path: "/acme" });
    await send({ ...me, type: "wallet_connect", path: "/acme", kind: "evm" });
    await send({ ...me, type: "beer_started", path: "/acme", chain: "base", asset: "USDC" });
    await send({ ...me, type: "beer_sent", path: "/acme", chain: "base", asset: "USDC", usdCents: 999_999, slug: "acme" });
    await send({ ...me, type: "share_click", path: "/acme", what: "beer" });
    // Another, without an answer, on a phone: one look and gone. A wallet on /mine is not a funnel step.
    const phone = { ua: IPHONE, ip: "198.51.100.7" };
    await send({ path: "/acme", referrer: "https://t.co/x" }, phone);
    await send({ type: "wallet_connect", path: "/mine", kind: "solana" }, phone);
    // The same phone 31 minutes later: a second visit.
    s.clock.advance(31 * MIN);
    await send({ path: "/mine" }, phone);

    await s.app.request("/og/acme.png");
    await s.app.request("/og/default.png");
    await s.app.request("/og/nobody.png"); // 404: not a card view

    const tip = (tx: string, o: { status?: string; kind?: string; cents: number; from?: string; symbol?: string; chain?: string; at?: Date }) =>
      s.db.query(
        `insert into tips (jar_id, chain, tx_hash, status, to_address, from_address, symbol, usd_cents, kind, pending_since, received_at, block_time)
         select id, $1, $2, $3, '0xabc', $4, $5, $6, $7, $8, $8, $8 from jars where slug = 'acme'`,
        [o.chain ?? "base", tx, o.status ?? "confirmed", o.from ?? "0xAA", o.symbol ?? "USDC", o.cents, o.kind ?? "tip", o.at ?? s.clock.now()],
      );
    await tip("1", { cents: 500 });
    await tip("2", { cents: 100, from: "0xaa" }); // the same payer in another case
    await tip("3", { cents: 2000, chain: "solana", symbol: "SOL", from: "Sol1" });
    await tip("4", { cents: 700, status: "pending" });
    await tip("5", { cents: 700, status: "rejected" });
    await tip("6", { cents: 300, kind: "burn" });
    await tip("7", { cents: 900, at: new Date("2026-12-01T00:00:00Z") }); // outside the range

    const { body } = await get("?from=2026-12-28&to=2026-12-28");
    expect(body).toEqual({
      range: { from: "2026-12-28", to: "2026-12-28" },
      generatedAt: s.clock.now().toISOString(),
      traffic: {
        totals: { visitors: 2, visits: 3, pageviews: 4, bounceRate: 0.667, avgVisitSeconds: 7, returningVisitors: 1, consent: { yes: 1, no: 0, unanswered: 1 } },
        daily: [{ day: "2026-12-28", visitors: 2, visits: 3, pageviews: 4 }],
        pages: [
          { path: "/acme", pageviews: 2, visitors: 2 },
          { path: "/", pageviews: 1, visitors: 1 },
          { path: "/mine", pageviews: 1, visitors: 1 },
        ],
        sources: [
          { source: "direct", visits: 1 },
          { source: "t.co", visits: 1 },
          { source: "x", visits: 1 },
        ],
        campaigns: [{ source: "x", medium: "social", campaign: "launch", visits: 1 }],
        devices: [
          { device: "mobile", visits: 2 },
          { device: "desktop", visits: 1 },
        ],
        browsers: [
          { browser: "Safari", visits: 2 },
          { browser: "Chrome", visits: 1 },
        ],
        countries: [],
      },
      funnel: [
        { step: "jar_view", visitors: 2 },
        { step: "wallet_connect", visitors: 1 },
        { step: "beer_started", visitors: 1 },
        { step: "beer_sent", visitors: 1 },
      ],
      beers: {
        totals: { count: 3, usdCents: 2600, payers: 2, avgUsdCents: 867, jarsTipped: 1 },
        daily: [{ day: "2026-12-28", count: 3, usdCents: 2600 }],
        byChain: [
          { chain: "solana", count: 1, usdCents: 2000 },
          { chain: "base", count: 2, usdCents: 600 },
        ],
        byAsset: [
          { chain: "solana", symbol: "SOL", count: 1, usdCents: 2000 },
          { chain: "base", symbol: "USDC", count: 2, usdCents: 600 },
        ],
        topJars: [{ slug: "acme", name: "My Project", count: 3, usdCents: 2600 }],
        burns: { count: 1, usdCents: 300 },
      },
      jars: {
        totals: { all: 1, createdInRange: 1, verified: 1, xBadge: 0, coinJars: 0, withBeers: 1 },
        daily: [{ day: "2026-12-28", created: 1 }],
      },
      shares: { beerCardViews: 0, jarCardViews: 1, shareClicks: 1 },
    });
  });

  it("counts beer cards apart, whatever handles them", async () => {
    const analytics = createAnalytics({ db: s.db, now: s.clock.now, verifications: s.verifications });
    await analytics.countCard("beer");
    await analytics.countCard("beer");
    expect((await get()).body.shares).toEqual({ beerCardViews: 2, jarCardViews: 0, shareClicks: 0 });
  });
});

describe("cleanup", () => {
  it("keeps daily totals and deletes events older than 13 months and old salts", async () => {
    const analytics = createAnalytics({ db: s.db, now: s.clock.now, verifications: s.verifications });
    const today = s.clock.now(); // 2026-12-28
    s.clock.advance(new Date("2025-11-27T12:00:00Z").getTime() - today.getTime());
    await send({ path: "/" });
    await send({ type: "share_click", path: "/", what: "jar" });
    s.clock.advance(DAY); // 2025-11-28: exactly 13 months before today, still kept
    await send({ path: "/" });
    s.clock.advance(today.getTime() - s.clock.now().getTime());
    await send({ path: "/" });

    const before = (await get("?from=2025-11-27&to=2026-12-28")).body;
    await analytics.cleanup();
    await analytics.cleanup(); // again: nothing doubles
    expect((await rows()).map((r) => r.ts.toISOString().slice(0, 10))).toEqual(["2025-11-28", "2026-12-28"]);
    const { rows: daily } = await s.db.query<{ day: string }>("select to_char(day, 'YYYY-MM-DD') as day from analytics_daily order by 1");
    expect(daily.map((d) => d.day)).toEqual(["2025-11-27", "2025-11-28"]); // today is not over
    expect((await s.db.query("select * from analytics_salts")).rows).toHaveLength(1);
    const after = (await get("?from=2025-11-27&to=2026-12-28")).body;
    expect(after.traffic.daily).toEqual(before.traffic.daily);
    expect(after.traffic.totals).toMatchObject({ visitors: 3, visits: 3, pageviews: 3 });
    expect(after.shares.shareClicks).toBe(1);
  });
});
