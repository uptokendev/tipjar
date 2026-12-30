import { nativeAsset } from "@tipjar/core";
import { afterEach, describe, expect, it } from "vitest";
import type { OfficialX } from "../../src/officialx.js";
import type { OwnerRegistry, TokenOwner } from "../../src/owners.js";
import { getJar } from "../../src/store.js";
import { STALE_MS, UNREADABLE_LAPSE_MS, X_RECHECK_MS, X_RETRY_MS } from "../../src/xapprovals.js";
import { X_CALLS_PER_HOUR } from "../../src/xowner.js";
import { X_STATE_TTL_MS } from "../../src/xauth.js";
import { evmSigner, jarBody, ORIGIN, setup, solanaSigner, X_APP } from "../helpers.js";

const TOKEN = "0x532f27101965dd16442E59d40670FaF5eBB142E4";
const OTHER_TOKEN = "0x4200000000000000000000000000000000000042";
const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const COIN = `base:${TOKEN}`;
const HASH = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const TIPPER = "0x1111111111111111111111111111111111111111";
const REFUSED = "This jar takes Buy & burn only until its owner is verified for its coin";
const OFFICIAL: OfficialX = { status: "found", handle: "CoinOfficial", source: "dexscreener" };
const OWNER = { id: "1234567890", username: "coinofficial" }; // X gives the name in its own case; any case matches
const SITE = "https://buymeabeer.xyz"; // PUBLIC_URL in the test config: the only origin that may start a sign-in

let s: Awaited<ReturnType<typeof setup>> | undefined;
afterEach(async () => {
  await s?.close();
  s = undefined;
});

function fakeRegistry() {
  const known = new Map<string, TokenOwner[]>();
  const state = { down: false };
  const registry: OwnerRegistry = {
    async owners(chain, token) {
      return state.down ? { owners: [], failed: true } : { owners: known.get(`${chain}:${token}`) ?? [], failed: false };
    },
  };
  return { registry, known, state };
}

async function start(opts: { registry?: OwnerRegistry; x?: boolean } = {}) {
  s = await setup({ config: opts.x === false ? {} : { x: X_APP }, ownerRegistry: opts.registry });
  s.officialXs.set(COIN, OFFICIAL);
  return s;
}

async function makeJar(slug: string, coin: Record<string, unknown> | null = { chain: "base", token: TOKEN }, wallet = evmSigner(), extra: Record<string, unknown> = {}) {
  const jar = { ...jarBody(slug, wallet.address), ...(coin ? { coin } : {}), ...extra };
  const res = await s!.call("POST", "/api/jars", { jar, proofs: [await s!.prove(wallet, "create", jar)] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await s!.verifications.settled();
  return { jar, wallet };
}

const get = async (slug: string) => (await s!.call("GET", `/api/jars/${slug}`)).body;
const xStatus = async (slug: string) => (await s!.call("GET", `/api/jars/${slug}/x`)).body;

async function startSignIn(slug: string, opts: { version?: number; origin?: string | null } = {}) {
  const version = opts.version ?? (await xStatus(slug)).version;
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
  if (opts.origin !== null) headers.origin = opts.origin ?? SITE;
  const res = await s!.app.request("/api/x/start", { method: "POST", headers, body: new URLSearchParams({ slug, version: String(version) }).toString() });
  const location = res.headers.get("location") ?? "";
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, location, setCookie, cookie: setCookie?.split(";")[0], state: location.startsWith("https://x.com/") ? new URL(location).searchParams.get("state")! : null };
}

async function callback(params: Record<string, string>, cookie?: string) {
  const res = await s!.app.request(`/api/x/callback?${new URLSearchParams(params)}`, { headers: cookie ? { cookie } : {} });
  const location = res.headers.get("location") ?? "";
  return { status: res.status, location, setCookie: res.headers.get("set-cookie"), result: Object.fromEntries(new URL(location).searchParams), path: new URL(location).pathname };
}

let codes = 0;
/** Starts and finishes a sign-in as `user`. */
async function signIn(slug: string, user = OWNER) {
  const st = await startSignIn(slug);
  expect(st.state, st.location).toBeTruthy();
  const code = `code-${++codes}`;
  s!.xUsers.set(code, user);
  return callback({ code, state: st.state! }, st.cookie);
}

const confirmed = () => ({ status: "confirmed" as const, asset: nativeAsset("base"), amount: 2n * 10n ** 15n, from: TIPPER, to: TIPPER, blockTime: s!.clock.now() });
const plain = (slug: string, tx: string) => s!.call("POST", "/api/tips", { slug, chain: "base", tx });

describe("X sign-in is off without X_CLIENT_ID", () => {
  it("no routes, and a stored approval opens nothing", async () => {
    await start({ x: false });
    await makeJar("acme");
    // The jar editor reads this to leave X sign-in out of its text.
    expect((await s!.call("GET", "/api/health")).body).toMatchObject({ ok: true, xSignIn: false });
    expect((await s!.call("GET", "/api/jars/acme/x")).status).toBe(404);
    expect((await startSignIn("acme", { version: 1 })).status).toBe(404);
    expect((await s!.app.request("/api/x/callback?code=c&state=acme.x")).status).toBe(404);
    const id = (await s!.db.query<{ id: string }>("select id from jars where slug = 'acme'")).rows[0]!.id;
    await s!.db.query(
      `insert into x_approvals (jar_id, chain, token, x_user_id, x_username, source, official_handle, wallets, approved_at, checked_at, next_check_at)
       select id, 'base', $2, '1', 'CoinOfficial', 'dexscreener', 'CoinOfficial', 'evm:' || lower(evm_address), $3, $3, $3 from jars where id = $1`,
      [id, TOKEN, new Date(s!.clock.now().getTime() + 1000)],
    );
    expect(await get("acme")).toMatchObject({ tipsAllowed: false, ownerProof: null, ownerX: null });
    expect(await s!.xCheck.approvals.recheckDue()).toBe(0);
  });
});

describe("starting a sign-in", () => {
  it("shows the coin, the official X and the jar's version for the confirm screen", async () => {
    await start();
    expect((await s!.call("GET", "/api/health")).body).toMatchObject({ ok: true, xSignIn: true });
    await makeJar("acme");
    expect(await xStatus("acme")).toEqual({ coin: { chain: "base", token: TOKEN }, version: 1, wallets: { solana: null, evm: expect.any(Object) }, official: OFFICIAL, approval: null });
    s!.officialXs.set(COIN, { status: "failed", reason: "Solana RPC: https://secret-rpc.example answered 401" });
    expect(await xStatus("acme")).toMatchObject({ official: { status: "failed" } });
    expect(JSON.stringify(await xStatus("acme"))).not.toContain("secret-rpc");
    await makeJar("no-coin", null);
    expect((await s!.call("GET", "/api/jars/no-coin/x")).status).toBe(404);
  });

  it("sends the browser to X with a signed cookie for the callback path only", async () => {
    await start();
    await makeJar("acme");
    const st = await startSignIn("acme");
    expect(st.status).toBe(303);
    const url = new URL(st.location);
    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(X_APP.redirectUri);
    expect(url.searchParams.get("scope")).toBe("users.read tweet.read");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(st.state).toMatch(/^acme\./);
    expect(st.setCookie).toMatch(/^__Secure-tipjar_x=[^;]+; Path=\/api\/x\/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
  });

  it("only from this site's own pages", async () => {
    await start();
    await makeJar("acme");
    expect((await startSignIn("acme", { origin: "https://evil.example" })).status).toBe(403);
    expect((await startSignIn("acme", { origin: null })).status).toBe(403);
  });

  it("not from another site in WEB_ORIGINS: only PUBLIC_URL shows the confirm screen", async () => {
    s = await setup({ config: { x: X_APP, webOrigins: [ORIGIN, "https://partner.example"] } });
    s.officialXs.set(COIN, OFFICIAL);
    await makeJar("acme");
    for (const origin of ["https://partner.example", ORIGIN]) {
      const st = await startSignIn("acme", { origin });
      expect([st.status, st.setCookie], origin).toEqual([403, null]);
      expect(st.location, origin).not.toMatch(/^https:\/\/x\.com\//);
    }
    expect((await startSignIn("acme")).location).toMatch(/^https:\/\/x\.com\//);
  });

  it("the confirm screen's wallets come with the version, from the same read of the jar", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    expect(await xStatus("acme")).toMatchObject({ version: 1, wallets: { solana: null, evm: { address: wallet.address, chains: jar.wallets.evm!.chains } } });
    const other = evmSigner();
    const moved = { ...jar, wallets: { evm: { address: other.address, chains: ["base"] } } };
    expect((await s!.call("PUT", "/api/jars/acme", { jar: moved, proofs: [await s!.prove(wallet, "edit", moved), await s!.prove(other, "edit", moved)] })).status).toBe(200);
    expect(await xStatus("acme")).toMatchObject({ version: 2, wallets: { solana: null, evm: { address: other.address, chains: ["base"] } } });
  });

  it("says in /api/health where X sends the browser back", async () => {
    await start();
    expect((await s!.call("GET", "/api/health")).body).toEqual({ ok: true, network: "testnet", xSignIn: true, xCallback: X_APP.redirectUri });
  });

  it("goes back to the jar instead when the jar changed, or the coin has no official X", async () => {
    await start();
    await makeJar("acme");
    let st = await startSignIn("acme", { version: 2 });
    expect([st.status, st.location, st.setCookie]).toEqual([303, "https://buymeabeer.xyz/acme?x=changed", null]);
    s!.officialXs.set(COIN, { status: "none", reason: "community" });
    st = await startSignIn("acme");
    expect([st.location, st.setCookie]).toEqual(["https://buymeabeer.xyz/acme?x=none&why=community", null]);
    s!.officialXs.set(COIN, { status: "failed", reason: "down" });
    expect((await startSignIn("acme")).location).toBe("https://buymeabeer.xyz/acme?x=failed");
  });

  it("is rate limited per visitor", async () => {
    await start();
    await makeJar("acme");
    for (let i = 0; i < 10; i++) expect((await startSignIn("acme", { version: 1 })).location).toMatch(/^https:\/\/x\.com\//);
    expect((await startSignIn("acme", { version: 1 })).location).toBe("https://buymeabeer.xyz/acme?x=busy");
  });
});

describe("finishing a sign-in", () => {
  it("the coin's official X account opens beers on the jar", async () => {
    await start();
    const { wallet } = await makeJar("acme");
    expect(await get("acme")).toMatchObject({ tipsAllowed: false, ownerProof: null, ownerX: null });
    const done = await signIn("acme");
    expect(done.status).toBe(303);
    expect(done.location).toBe("https://buymeabeer.xyz/acme?x=approved");
    expect(done.setCookie).toMatch(/^__Secure-tipjar_x=; Path=\/api\/x\/callback; Max-Age=0/);
    expect(await get("acme")).toMatchObject({ tipsAllowed: true, ownerProof: "x", ownerX: "CoinOfficial", burnProof: null });
    // The answer that approved it was read fresh, not from a cache.
    expect(s!.officialAsked.at(-1)).toEqual({ key: COIN, fresh: true });
    const row = (await s!.db.query("select * from x_approvals")).rows[0];
    expect(row).toMatchObject({ chain: "base", token: TOKEN, x_user_id: "1234567890", x_username: "coinofficial", source: "dexscreener", official_handle: "CoinOfficial", wallets: `evm:${wallet.address.toLowerCase()}`, lapsed_at: null });
    expect(await xStatus("acme")).toMatchObject({ approval: { handle: "CoinOfficial", live: true, lapseReason: null } });
  });

  it("another X account cannot: the page says who signed in", async () => {
    await start();
    await makeJar("acme");
    const done = await signIn("acme", { id: "99", username: "SomeoneElse" });
    expect(done.result).toEqual({ x: "wrong", as: "SomeoneElse" });
    expect(await get("acme")).toMatchObject({ tipsAllowed: false, ownerProof: null });
    expect((await s!.db.query("select count(*)::int as n from x_approvals")).rows[0]).toEqual({ n: 0 });
  });

  it("without the cookie (another browser) it says so and asks X nothing", async () => {
    await start();
    await makeJar("acme");
    const st = await startSignIn("acme");
    s!.xUsers.set("c", OWNER);
    const done = await callback({ code: "c", state: st.state! });
    expect(done.location).toBe("https://buymeabeer.xyz/acme?x=no_cookie");
    expect(s!.xCalls).toEqual([]);
    // A made-up state cannot point the browser anywhere but a jar path on this site.
    expect((await callback({ code: "c", state: "../../evil.example/x.y" })).location).toBe("https://buymeabeer.xyz/?x=no_cookie");
    expect((await callback({ code: "c" })).location).toBe("https://buymeabeer.xyz/?x=no_cookie");
  });

  it("refuses a forged cookie, a cookie for another sign-in, and an expired one", async () => {
    await start();
    await makeJar("acme");
    await makeJar("other");
    s!.xUsers.set("c", OWNER);
    const a = await startSignIn("acme");
    const b = await startSignIn("other");
    // The state of one sign-in with the cookie of another.
    expect((await callback({ code: "c", state: a.state! }, b.cookie)).location).toBe("https://buymeabeer.xyz/other?x=invalid");
    // A cookie whose jar was changed by hand.
    const [name, value] = a.cookie!.split("=");
    const [body, sig] = value!.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), jarId: "2", slug: "other" })).toString("base64url");
    expect((await callback({ code: "c", state: a.state! }, `${name}=${forged}.${sig}`)).result).toEqual({ x: "invalid" });
    // Ten minutes later.
    const late = await startSignIn("acme");
    s!.clock.advance(X_STATE_TTL_MS);
    expect((await callback({ code: "c", state: late.state! }, late.cookie)).location).toBe("https://buymeabeer.xyz/acme?x=expired");
    expect(s!.xCalls).toEqual([]);
    expect((await s!.db.query("select count(*)::int as n from x_approvals")).rows[0]).toEqual({ n: 0 });
  });

  it("works once: the same cookie and state again is refused", async () => {
    await start();
    await makeJar("acme");
    const st = await startSignIn("acme");
    s!.xUsers.set("c1", { id: "99", username: "SomeoneElse" });
    s!.xUsers.set("c2", OWNER);
    expect((await callback({ code: "c1", state: st.state! }, st.cookie)).result).toMatchObject({ x: "wrong" });
    expect((await callback({ code: "c2", state: st.state! }, st.cookie)).result).toEqual({ x: "used" });
    expect(s!.xCalls).toHaveLength(1);
    expect((await get("acme")).tipsAllowed).toBe(false);
  });

  it("codes X refuses do not use up the site-wide cap: it counts users/me calls only", async () => {
    await start();
    await makeJar("acme");
    const owner = s!.xCheck.owner!;
    const row = (await getJar(s!.db, "acme"))!;
    const cookieOf = (c: string | undefined) => c!.split(";")[0]!;
    const attempt = async (code: string) => {
      const st = await owner.start(row, row.version);
      return new URL((await owner.callback({ code, state: new URL(st.location).searchParams.get("state")! }, cookieOf(st.cookie))).location).searchParams.get("x");
    };
    // A script can start and finish sign-ins with made-up codes: X gives no token, and that is free.
    for (let i = 0; i < X_CALLS_PER_HOUR + 20; i++) expect(await attempt("made-up")).toBe("x_error");
    s!.xUsers.set("real", OWNER);
    expect(await attempt("real")).toBe("approved");
    // The cap still holds for calls that reach users/me.
    for (let i = 1; i < X_CALLS_PER_HOUR; i++) {
      s!.xUsers.set(`w${i}`, { id: "99", username: "SomeoneElse" });
      expect(await attempt(`w${i}`)).toBe("wrong");
    }
    s!.xUsers.set("over", OWNER);
    expect(await attempt("over")).toBe("busy");
    s!.clock.advance(60 * 60_000);
    expect(await attempt("over")).toBe("approved");
  }, 120_000);

  it("a cancelled sign-in on X changes nothing", async () => {
    await start();
    await makeJar("acme");
    const st = await startSignIn("acme");
    expect((await callback({ error: "access_denied", state: st.state! }, st.cookie)).result).toEqual({ x: "cancelled" });
    expect(s!.xCalls).toEqual([]);
  });

  it("refuses when the jar's wallets or coin changed after the confirm screen", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    const st = await startSignIn("acme");
    const next = { ...jar, wallets: { evm: { address: wallet.address, chains: ["base"] } } };
    expect((await s!.call("PUT", "/api/jars/acme", { jar: next, proofs: [await s!.prove(wallet, "edit", next)] })).status).toBe(200);
    s!.xUsers.set("c", OWNER);
    expect((await callback({ code: "c", state: st.state! }, st.cookie)).result).toEqual({ x: "changed" });
    expect(s!.xCalls).toEqual([]);
    expect((await get("acme")).tipsAllowed).toBe(false);
  });

  it("uses the coin's X as it is at the callback, not as it was at the start", async () => {
    await start();
    await makeJar("acme");
    const st = await startSignIn("acme");
    s!.officialXs.set(COIN, { status: "found", handle: "NewOwner", source: "dexscreener" });
    s!.xUsers.set("c", OWNER);
    expect((await callback({ code: "c", state: st.state! }, st.cookie)).result).toEqual({ x: "wrong", as: "coinofficial" });
  });

  it("keeps beers closed when the coin's X cannot be read, or X does not answer", async () => {
    await start();
    await makeJar("acme");
    let st = await startSignIn("acme");
    s!.officialXs.set(COIN, { status: "failed", reason: "DexScreener answered 503" });
    s!.xUsers.set("c", OWNER);
    expect((await callback({ code: "c", state: st.state! }, st.cookie)).result).toEqual({ x: "failed" });
    expect(s!.xCalls).toEqual([]);
    s!.officialXs.set(COIN, OFFICIAL);
    st = await startSignIn("acme");
    s!.officialXs.set(COIN, { status: "none", reason: "post" });
    expect((await callback({ code: "c", state: st.state! }, st.cookie)).result).toEqual({ x: "none", why: "post" });
    s!.officialXs.set(COIN, OFFICIAL);
    st = await startSignIn("acme");
    s!.xUsers.set("down", new Error("X answered 503"));
    expect((await callback({ code: "down", state: st.state! }, st.cookie)).result).toEqual({ x: "x_error" });
    expect((await get("acme")).tipsAllowed).toBe(false);
  });

  it("a Solana coin jar works the same", async () => {
    await start();
    const sol = solanaSigner();
    const jar = { ...jarBody("sol-coin", undefined, sol.address), coin: { chain: "solana", token: MINT } };
    expect((await s!.call("POST", "/api/jars", { jar, proofs: [await s!.prove(sol, "create", jar)] })).status).toBe(201);
    s!.officialXs.set(`solana:${MINT}`, { status: "found", handle: "SolCoin", source: "metadata" });
    expect((await signIn("sol-coin", { id: "5", username: "SolCoin" })).result).toEqual({ x: "approved" });
    expect(await get("sol-coin")).toMatchObject({ tipsAllowed: true, ownerProof: "x", ownerX: "SolCoin" });
  });
});

describe("one jar per coin", () => {
  it("approving another jar moves the approval; the first jar closes", async () => {
    await start();
    await makeJar("first");
    await makeJar("second");
    expect((await signIn("first")).result).toEqual({ x: "approved" });
    expect((await get("first")).tipsAllowed).toBe(true);
    expect((await signIn("second")).result).toEqual({ x: "approved" });
    expect(await get("second")).toMatchObject({ tipsAllowed: true, ownerProof: "x" });
    expect(await get("first")).toMatchObject({ tipsAllowed: false, ownerProof: null });
    expect(await xStatus("first")).toMatchObject({ approval: { live: false, lapseReason: "moved" } });
    // And back again.
    expect((await signIn("first")).result).toEqual({ x: "approved" });
    expect((await get("first")).tipsAllowed).toBe(true);
    expect((await get("second")).tipsAllowed).toBe(false);
  });

  it("the moved-from jar stays open when the registry still names its wallet", async () => {
    const r = fakeRegistry();
    await start({ registry: r.registry });
    const { wallet } = await makeJar("first");
    await makeJar("second");
    r.known.set(COIN, [{ address: wallet.address, source: "launch" }]);
    await signIn("first");
    await signIn("second");
    expect(await get("first")).toMatchObject({ tipsAllowed: true, ownerProof: "registry" });
    expect(await get("second")).toMatchObject({ tipsAllowed: true, ownerProof: "x" });
  });

  it("lists the registry's jar first, then the X-approved one, then the rest", async () => {
    const r = fakeRegistry();
    await start({ registry: r.registry });
    const { wallet } = await makeJar("registry-jar");
    s!.clock.advance(1000);
    await makeJar("x-jar");
    s!.clock.advance(1000);
    await makeJar("newest");
    const list = async () => (await s!.call("GET", `/api/jars?token=${COIN}`)).body.jars.map((j: { slug: string }) => j.slug);
    expect(await list()).toEqual(["newest", "x-jar", "registry-jar"]);
    await signIn("x-jar");
    expect(await list()).toEqual(["x-jar", "newest", "registry-jar"]);
    r.known.set(COIN, [{ address: wallet.address, source: "launch" }]);
    expect(await list()).toEqual(["registry-jar", "x-jar", "newest"]);
  });
});

describe("a reused handle", () => {
  // X hands a released name to a new account: the same handle, another X user id.
  const NEWCOMER = { id: "9999", username: "CoinOfficial" };
  const holder = async (slug: string) =>
    (await s!.db.query<{ x_user_id: string; lapsed_at: Date | null; lapse_reason: string | null }>("select x_user_id, lapsed_at, lapse_reason from x_approvals a join jars j on j.id = a.jar_id where j.slug = $1", [slug])).rows[0];

  it("another X account cannot move or replace a live approval", async () => {
    await start();
    await makeJar("first");
    await makeJar("second");
    expect((await signIn("first")).result).toEqual({ x: "approved" });
    s!.clock.advance(1000);
    expect((await signIn("second", NEWCOMER)).result).toEqual({ x: "taken" });
    expect((await signIn("first", NEWCOMER)).result).toEqual({ x: "taken" });
    expect(await get("first")).toMatchObject({ tipsAllowed: true, ownerProof: "x", ownerX: "CoinOfficial" });
    expect((await get("second")).tipsAllowed).toBe(false);
    expect(await holder("first")).toMatchObject({ x_user_id: OWNER.id, lapsed_at: null });
    expect(await holder("second")).toBeUndefined();
    expect((await s!.call("GET", `/api/jars?token=${COIN}`)).body.jars[0].slug).toBe("first");
  });

  it("the coin's new official X replaces an approval by the former one", async () => {
    await start();
    await makeJar("first");
    await makeJar("second");
    expect((await signIn("first")).result).toEqual({ x: "approved" });
    // The coin's X moved to another account; no daily check has run yet.
    s!.officialXs.set(COIN, { status: "found", handle: "NewOfficial", source: "dexscreener" });
    expect((await signIn("second", { id: "999", username: "newofficial" })).result).toEqual({ x: "approved" });
    expect(await get("second")).toMatchObject({ tipsAllowed: true, ownerX: "NewOfficial" });
    expect((await get("first")).tipsAllowed).toBe(false);
    expect(await holder("first")).toMatchObject({ lapse_reason: "handle_changed" });
  });

  it("the same X account may still move it to another jar", async () => {
    await start();
    await makeJar("first");
    await makeJar("second");
    await signIn("first");
    s!.clock.advance(1000);
    // Renamed on X since: the user id is what counts.
    expect((await signIn("second", { id: OWNER.id, username: "CoinOfficial" })).result).toEqual({ x: "approved" });
    expect((await get("second")).tipsAllowed).toBe(true);
    expect(await holder("first")).toMatchObject({ lapse_reason: "moved" });
  });

  it("another account may approve once the earlier approval lapsed, for any reason", async () => {
    await start();
    const { jar, wallet } = await makeJar("first");
    await makeJar("second");
    await signIn("first");
    // Lapsed by a wallet change that no recheck has written down yet.
    s!.clock.advance(1000);
    const other = evmSigner();
    const moved = { ...jar, wallets: { evm: { address: other.address, chains: ["base", "ethereum"] } } };
    expect((await s!.call("PUT", "/api/jars/first", { jar: moved, proofs: [await s!.prove(wallet, "edit", moved), await s!.prove(other, "edit", moved)] })).status).toBe(200);
    expect(await holder("first")).toMatchObject({ lapsed_at: null });
    s!.clock.advance(1000);
    expect((await signIn("second", NEWCOMER)).result).toEqual({ x: "approved" });
    expect(await get("second")).toMatchObject({ tipsAllowed: true, ownerProof: "x" });
    // Written down with its own reason, not as moved.
    expect(await holder("first")).toMatchObject({ lapse_reason: "wallets_changed" });
    expect(await holder("second")).toMatchObject({ x_user_id: NEWCOMER.id, lapsed_at: null });
    // Now the newcomer holds it: the first account is the one turned away.
    s!.clock.advance(1000);
    expect((await signIn("first")).result).toEqual({ x: "taken" });

    // Lapsed by the daily check (the coin's X was gone for a day), then the handle is back.
    s!.officialXs.set(COIN, { status: "none", reason: "none" });
    s!.clock.advance(X_RECHECK_MS + 1000);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(1);
    expect(await holder("second")).toMatchObject({ lapse_reason: "no_official_x" });
    s!.officialXs.set(COIN, OFFICIAL);
    expect((await signIn("second")).result).toEqual({ x: "approved" });
    expect(await holder("second")).toMatchObject({ x_user_id: OWNER.id, lapsed_at: null });
  });
});

describe("an approval lapses", () => {
  it("when the jar's wallets change, also when changed back", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    await signIn("acme");
    s!.clock.advance(1000);
    const other = evmSigner();
    const moved = { ...jar, wallets: { evm: { address: other.address, chains: ["base", "ethereum"] } } };
    expect((await s!.call("PUT", "/api/jars/acme", { jar: moved, proofs: [await s!.prove(wallet, "edit", moved), await s!.prove(other, "edit", moved)] })).status).toBe(200);
    expect(await get("acme")).toMatchObject({ tipsAllowed: false, ownerProof: null });
    expect(await xStatus("acme")).toMatchObject({ approval: { live: false, lapseReason: "wallets_changed" } });
    s!.clock.advance(1000);
    expect((await s!.call("PUT", "/api/jars/acme", { jar, proofs: [await s!.prove(other, "edit", jar), await s!.prove(wallet, "edit", jar)] })).status).toBe(200);
    expect((await get("acme")).tipsAllowed).toBe(false);
    // The X owner approves the jar as it is now.
    s!.clock.advance(1000);
    expect((await signIn("acme")).result).toEqual({ x: "approved" });
    expect((await get("acme")).tipsAllowed).toBe(true);
  });

  it("when the jar names another coin, also when it names the first again", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    await signIn("acme");
    s!.officialXs.set(`base:${OTHER_TOKEN}`, OFFICIAL);
    s!.clock.advance(1000);
    const other = { ...jar, coin: { chain: "base", token: OTHER_TOKEN } };
    expect((await s!.call("PUT", "/api/jars/acme", { jar: other, proofs: [await s!.prove(wallet, "edit", other)] })).status).toBe(200);
    expect(await get("acme")).toMatchObject({ tipsAllowed: false, ownerProof: null });
    s!.clock.advance(1000);
    expect((await s!.call("PUT", "/api/jars/acme", { jar, proofs: [await s!.prove(wallet, "edit", jar)] })).status).toBe(200);
    expect((await get("acme")).tipsAllowed).toBe(false);
  });

  it("a name or description change keeps it", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    await signIn("acme");
    s!.clock.advance(1000);
    const renamed = { ...jar, name: "Acme Two", description: "New words." };
    expect((await s!.call("PUT", "/api/jars/acme", { jar: renamed, proofs: [await s!.prove(wallet, "edit", renamed)] })).status).toBe(200);
    expect(await get("acme")).toMatchObject({ tipsAllowed: true, ownerProof: "x" });
  });

  it("when the daily check finds another handle, or none", async () => {
    await start();
    await makeJar("acme");
    await makeJar("beta", { chain: "base", token: OTHER_TOKEN });
    s!.officialXs.set(`base:${OTHER_TOKEN}`, { status: "found", handle: "BetaCoin", source: "dexscreener" });
    await signIn("acme");
    await signIn("beta", { id: "2", username: "BetaCoin" });
    // Not due yet: nothing is read.
    s!.officialAsked.length = 0;
    s!.clock.advance(X_RECHECK_MS - 1000);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(0);
    expect(s!.officialAsked).toEqual([]);
    s!.officialXs.set(COIN, { status: "found", handle: "Takeover", source: "dexscreener" });
    s!.officialXs.set(`base:${OTHER_TOKEN}`, { status: "none", reason: "community" });
    s!.clock.advance(2000);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(2);
    expect(s!.officialAsked.every((a) => a.fresh)).toBe(true);
    expect(await xStatus("acme")).toMatchObject({ approval: { live: false, lapseReason: "handle_changed" } });
    expect(await xStatus("beta")).toMatchObject({ approval: { live: false, lapseReason: "no_official_x" } });
    expect((await get("acme")).tipsAllowed).toBe(false);
    expect((await get("beta")).tipsAllowed).toBe(false);
    // The same handle back does not reopen it by itself.
    s!.officialXs.set(COIN, OFFICIAL);
    s!.clock.advance(X_RECHECK_MS);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(0);
    expect((await get("acme")).tipsAllowed).toBe(false);
  });

  it("the same handle in another letter case, or from the other source, keeps it", async () => {
    await start();
    await makeJar("acme");
    await signIn("acme");
    s!.officialXs.set(COIN, { status: "found", handle: "COINOFFICIAL", source: "metadata" });
    s!.clock.advance(X_RECHECK_MS);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(1);
    expect((await get("acme")).tipsAllowed).toBe(true);
    expect((await s!.db.query("select source from x_approvals")).rows[0]).toEqual({ source: "metadata" });
  });

  it("not when one daily check fails: tried hourly, and lapses only after 3 days unread", async () => {
    await start();
    await makeJar("acme");
    await signIn("acme");
    s!.officialXs.set(COIN, { status: "failed", reason: "DexScreener answered 503" });
    s!.clock.advance(X_RECHECK_MS);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(1);
    expect((await get("acme")).tipsAllowed).toBe(true);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(0); // next try in an hour
    s!.clock.advance(X_RETRY_MS);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(1);
    expect((await get("acme")).tipsAllowed).toBe(true);
    // Still unread 3 days after the last good read.
    s!.clock.advance(UNREADABLE_LAPSE_MS - X_RECHECK_MS);
    expect(await s!.xCheck.approvals.recheckDue()).toBe(1);
    expect(await xStatus("acme")).toMatchObject({ approval: { live: false, lapseReason: "unreadable" } });
  });

  it("not read for over 4 days (the daily check did not run): beers close until a check reads it", async () => {
    await start();
    await makeJar("acme");
    await signIn("acme");
    s!.clock.advance(STALE_MS - 1000);
    expect((await get("acme")).tipsAllowed).toBe(true);
    s!.clock.advance(2000);
    expect(await get("acme")).toMatchObject({ tipsAllowed: false, ownerProof: null });
    expect(await xStatus("acme")).toMatchObject({ approval: { live: false, lapseReason: "unreadable" } });
    expect((await s!.call("GET", `/api/jars?token=${COIN}`)).body.jars[0]).toMatchObject({ slug: "acme", tipsAllowed: false });
    // Stale, not ended: a check that reads the same handle opens it again.
    expect(await s!.xCheck.approvals.recheckDue()).toBe(1);
    expect(await get("acme")).toMatchObject({ tipsAllowed: true, ownerProof: "x" });
  });

  it("an approval checked every day stays open", async () => {
    await start();
    await makeJar("acme");
    await signIn("acme");
    for (let day = 0; day < 10; day++) {
      s!.clock.advance(X_RECHECK_MS + 1000);
      expect(await s!.xCheck.approvals.recheckDue()).toBe(1);
      expect((await get("acme")).tipsAllowed, `day ${day}`).toBe(true);
    }
  });

  it("a good read in between restarts the 3 days", async () => {
    await start();
    await makeJar("acme");
    await signIn("acme");
    s!.clock.advance(X_RECHECK_MS);
    await s!.xCheck.approvals.recheckDue(); // good
    s!.officialXs.set(COIN, { status: "failed", reason: "down" });
    s!.clock.advance(UNREADABLE_LAPSE_MS);
    await s!.xCheck.approvals.recheckDue();
    expect((await get("acme")).tipsAllowed).toBe(true);
  });
});

describe("tipsAllowed with the registry and X", () => {
  it("every combination", async () => {
    const r = fakeRegistry();
    await start({ registry: r.registry });
    const { wallet } = await makeJar("acme");
    await makeJar("plain", null);
    await makeJar("burn-only", null, evmSigner(), { burn: { chain: "base", token: OTHER_TOKEN, tipsOff: true } });
    s!.officialXs.set(`base:${OTHER_TOKEN}`, OFFICIAL);
    const view = async (slug = "acme") => {
      const j = await get(slug);
      return [j.tipsAllowed, j.ownerProof, j.ownerX];
    };
    // No coin: always open, no proof needed.
    expect(await view("plain")).toEqual([true, null, null]);
    // Neither.
    expect(await view()).toEqual([false, null, null]);
    r.state.down = true;
    expect(await view()).toEqual([false, null, null]);
    r.state.down = false;
    // Registry only.
    r.known.set(COIN, [{ address: wallet.address, source: "claim" }]);
    expect(await view()).toEqual([true, "registry", null]);
    // Both: the registry is named.
    await signIn("acme");
    expect(await view()).toEqual([true, "registry", null]);
    // X only.
    r.known.delete(COIN);
    expect(await view()).toEqual([true, "x", "CoinOfficial"]);
    // X, while the registry cannot be asked.
    r.state.down = true;
    expect(await view()).toEqual([true, "x", "CoinOfficial"]);
    // A jar that switched beers off stays off, proof or not.
    await signIn("burn-only");
    expect(await get("burn-only")).toMatchObject({ tipsAllowed: false, ownerProof: "x", burnProof: "x", burnProven: true });
  });
});

describe("plain tips on an X-approved jar", () => {
  it("are refused before the approval, recorded after, refused again once it lapses", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    for (let i = 1; i <= 3; i++) s!.chainTx.set(`base:${HASH(i)}`, confirmed());
    expect((await plain("acme", HASH(1))).body).toMatchObject({ status: "rejected", reason: REFUSED });
    await signIn("acme");
    expect((await plain("acme", HASH(2))).body.status).toBe("confirmed");
    s!.clock.advance(1000);
    const moved = { ...jar, wallets: { evm: { address: wallet.address, chains: ["base"] } }, coin: { chain: "base", token: TOKEN } };
    const other = evmSigner();
    const next = { ...moved, wallets: { evm: { address: other.address, chains: ["base"] } } };
    expect((await s!.call("PUT", "/api/jars/acme", { jar: next, proofs: [await s!.prove(wallet, "edit", next), await s!.prove(other, "edit", next)] })).status).toBe(200);
    expect((await plain("acme", HASH(3))).body).toMatchObject({ status: "rejected", reason: REFUSED });
  });

  it("a tip claimed while the registry is down is recorded when the jar is X-approved", async () => {
    const r = fakeRegistry();
    await start({ registry: r.registry });
    await makeJar("acme");
    await signIn("acme");
    r.state.down = true;
    s!.chainTx.set(`base:${HASH(1)}`, confirmed());
    expect((await plain("acme", HASH(1))).body.status).toBe("confirmed");
  });

  it("a tip waiting on the registry is recorded once the jar is X-approved", async () => {
    const r = fakeRegistry();
    await start({ registry: r.registry });
    await makeJar("acme");
    r.state.down = true;
    // Claimed while the registry is down: pending until it answers.
    expect((await plain("acme", HASH(1))).body.status).toBe("pending");
    await signIn("acme");
    s!.chainTx.set(`base:${HASH(1)}`, confirmed());
    s!.clock.advance(5_000);
    expect((await s!.call("GET", `/api/jars/acme/tips/base/${HASH(1)}`)).body.status).toBe("confirmed");
  });
});

describe("link previews", () => {
  it("describe an X-approved coin jar as taking beers", async () => {
    await start();
    await makeJar("acme", { chain: "base", token: TOKEN }, evmSigner(), { description: undefined });
    const html = `<!doctype html><head><!--meta-start--><title>x</title><!--meta-end--></head>`;
    expect(await s!.share.page("/acme", html)).toContain("Beers for My Project open once the owner of its coin is confirmed");
    await signIn("acme");
    s!.clock.advance(31_000); // the preview's own cache
    expect(await s!.share.page("/acme", html)).toContain("Buy My Project a beer from $1 on Ethereum and Base");
  });
});
