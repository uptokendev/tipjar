import { jarFileFor, nativeAsset } from "@tipjar/core";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { createOwnerRegistry, dbOwnerStore, OWNER_FAILED_TTL_MS, OWNER_MAX_BYTES, OWNER_STALE_MS, OWNER_TTL_MS, type OwnerRegistry, type TokenOwner } from "../../src/owners.js";
import { FAILING_TTL_MS } from "../../src/tips.js";
import { evmSigner, jarBody, ORIGIN, setup, solanaSigner } from "../helpers.js";

const TOKEN = "0x532f27101965dd16442E59d40670FaF5eBB142E4";
const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const HASH = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const TIPPER = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const REFUSED = "This jar takes Buy & burn only until its owner is verified for its coin";

let s: Awaited<ReturnType<typeof setup>> | undefined;
afterEach(async () => {
  await s?.close();
  s = undefined;
});

/** A registry the test fills: `${chain}:${token}` -> owners. */
function fakeRegistry() {
  const known = new Map<string, TokenOwner[]>();
  const asked: string[] = [];
  const state = { down: false };
  const registry: OwnerRegistry = {
    async owners(chain, token) {
      asked.push(`${chain}:${token}`);
      return state.down ? { owners: [], failed: true } : { owners: known.get(`${chain}:${token}`) ?? [], failed: false };
    },
  };
  return { registry, known, asked, state };
}

const owns = (address: string): TokenOwner[] => [{ address, source: "launch" }];

async function makeJar(slug: string, burn: Record<string, unknown> | null, wallet = evmSigner()) {
  const jar = { ...jarBody(slug, wallet.address), ...(burn ? { burn } : {}) };
  const res = await s!.call("POST", "/api/jars", { jar, proofs: [await s!.prove(wallet, "create", jar)] });
  expect(res.status).toBe(201);
  await s!.verifications.settled();
  return { jar, wallet, created: res.body };
}

const get = async (slug: string) => (await s!.call("GET", `/api/jars/${slug}`)).body;
const plain = (slug: string, tx: string) => s!.call("POST", "/api/tips", { slug, chain: "base", tx });
const confirmed = () => ({ status: "confirmed" as const, asset: nativeAsset("base"), amount: 2n * 10n ** 15n, from: TIPPER, to: OTHER, blockTime: s!.clock.now() });

describe("owner proof from the registry", () => {
  it("a jar without a token is unchanged and the registry is not asked", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { created } = await makeJar("acme", null);
    expect(created).toMatchObject({ burnProven: false, burnProof: null, tipsAllowed: true });
    expect(await get("acme")).toMatchObject({ burnProven: false, burnProof: null, tipsAllowed: true });
    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    expect((await plain("acme", HASH(1))).body.status).toBe("confirmed");
    expect(r.asked).toEqual([]);
  });

  it("is proven when the jar's wallet is an owner, in any letter case on EVM", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const wallet = evmSigner();
    r.known.set(`base:${TOKEN}`, owns(wallet.address.toLowerCase()));
    const { created } = await makeJar("acme", { chain: "base", token: TOKEN.toLowerCase() }, wallet);
    expect(created).toMatchObject({ burnProven: true, burnProof: "registry", tipsAllowed: true });
    expect(await get("acme")).toMatchObject({ burnProven: true, burnProof: "registry", tipsAllowed: true });
    expect(r.asked[0]).toBe(`base:${TOKEN}`);
  });

  it("is not proven by someone else's wallet, or for a chain the jar's wallet is not on", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const wallet = evmSigner();
    r.known.set(`base:${TOKEN}`, owns(OTHER));
    r.known.set(`bnb:${TOKEN}`, owns(wallet.address)); // the jar lists base and ethereum
    await makeJar("acme", { chain: "base", token: TOKEN }, wallet);
    await makeJar("acme-bnb", { chain: "bnb", token: TOKEN }, wallet);
    expect(await get("acme")).toMatchObject({ burnProven: false, burnProof: null, tipsAllowed: false });
    expect(await get("acme-bnb")).toMatchObject({ burnProven: false, tipsAllowed: false });
  });

  it("matches a Solana owner exactly", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const sol = solanaSigner();
    const jar = { ...jarBody("acme", undefined, sol.address), burn: { chain: "solana", token: MINT } };
    await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(sol, "create", jar)] });
    r.known.set(`solana:${MINT}`, owns(sol.address.toLowerCase()));
    expect((await get("acme")).tipsAllowed).toBe(false);
    r.known.set(`solana:${MINT}`, owns(sol.address));
    expect(await get("acme")).toMatchObject({ burnProof: "registry", tipsAllowed: true });
  });

  it("a tipjar.json proves the token but does not open beers", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { jar, wallet } = await makeJar("acme", { chain: "base", token: TOKEN });
    s.web.set("https://example.org/.well-known/tipjar.json", jarFileFor(jar as never));
    s.clock.advance(31_000);
    await s.call("POST", "/api/jars/acme/verification");
    expect(await get("acme")).toMatchObject({ burnProven: true, burnProof: "file", tipsAllowed: false });
    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    expect((await plain("acme", HASH(1))).body).toMatchObject({ status: "rejected", reason: REFUSED });
    // With the registry too, the registry is the proof that counts.
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    expect(await get("acme")).toMatchObject({ burnProven: true, burnProof: "registry", tipsAllowed: true });
  });

  it("a jar that switched plain tips off stays off when proven", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const wallet = evmSigner();
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    await makeJar("acme", { chain: "base", token: TOKEN, tipsOff: true }, wallet);
    expect(await get("acme")).toMatchObject({ burnProven: true, tipsAllowed: false });
  });
});

describe("plain tips on a jar with a coin", () => {
  it("are refused until the owner is verified, then accepted", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { wallet } = await makeJar("acme", { chain: "base", token: TOKEN });
    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    s.chainTx.set(`base:${HASH(2)}`, confirmed());

    const no = await plain("acme", HASH(1));
    expect(no.status).toBe(200);
    expect(no.body).toMatchObject({ status: "rejected", reason: REFUSED });
    expect(no.body.tip).toBeUndefined();
    expect(s.checks).toEqual([]); // never read from chain
    expect((await plain("acme", HASH(1))).body.status).toBe("rejected");
    // Not stored: nothing to look up, and nothing an attacker's junk can fill up.
    expect((await s.call("GET", `/api/jars/acme/tips/base/${HASH(1)}`)).status).toBe(404);
    expect((await s.db.query("select count(*)::int as n from tips")).rows[0]).toEqual({ n: 0 });
    expect((await s.call("GET", "/api/jars/acme/tips")).body.total).toEqual({ usdCents: 0, count: 0 });

    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    expect((await plain("acme", HASH(2))).body.status).toBe("confirmed");
    // The refused claim can be sent again and is then checked like any other.
    expect((await plain("acme", HASH(1))).body.status).toBe("confirmed");
  });

  it("a claim already confirmed stays when the proof goes away", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { wallet } = await makeJar("acme", { chain: "base", token: TOKEN });
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    expect((await plain("acme", HASH(1))).body.status).toBe("confirmed");
    r.known.clear();
    expect((await plain("acme", HASH(1))).body.status).toBe("confirmed");
  });

  it("many refused claims store nothing and never block the jar", async () => {
    s = await setup();
    await makeJar("acme", { chain: "base", token: TOKEN });
    for (let i = 0; i < 250; i++) expect((await s.tips.claim({ jarId: (await s.db.query<{ id: string }>("select id from jars")).rows[0]!.id, chain: "base", hash: HASH(i + 10), recipient: OTHER, gate: "no" }))).toBeNull();
    expect((await s.db.query("select count(*)::int as n from tips")).rows[0]).toEqual({ n: 0 });
    expect((await plain("acme", HASH(1))).body).toMatchObject({ status: "rejected", reason: REFUSED });
  });

  it("stays pending while the registry cannot be asked, and counts once it names the owner", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { wallet } = await makeJar("acme", { chain: "base", token: TOKEN });
    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    r.state.down = true;

    expect((await plain("acme", HASH(1))).body.status).toBe("pending");
    s.clock.advance(60_000);
    await s.tips.recheckPending();
    expect((await plain("acme", HASH(1))).body).toMatchObject({ status: "pending", reason: "Could not check the coin's owner right now" });
    expect(s.checks.length).toBeGreaterThan(0); // read from chain like any tip; the owner decides last

    r.state.down = false;
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    s.clock.advance(10 * 60_000);
    await s.tips.recheckPending();
    expect((await s.call("GET", `/api/jars/acme/tips/base/${HASH(1)}`)).body.status).toBe("confirmed");
  });

  it("is rejected once the registry answers without the jar's wallet", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    await makeJar("acme", { chain: "base", token: TOKEN });
    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    r.state.down = true;
    expect((await plain("acme", HASH(1))).body.status).toBe("pending");
    r.state.down = false;
    s.clock.advance(60_000);
    await s.tips.recheckPending();
    expect((await s.call("GET", `/api/jars/acme/tips/base/${HASH(1)}`)).body).toMatchObject({ status: "rejected", reason: REFUSED });
  });

  it("a made-up hash claimed while the registry cannot be asked ends after an hour, like on any jar", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    await makeJar("acme", { chain: "base", token: TOKEN });
    r.state.down = true;
    expect((await plain("acme", HASH(1))).body.status).toBe("pending");
    for (let i = 0; i < 13; i++) {
      s.clock.advance(5 * 60_000);
      await s.tips.recheckPending();
    }
    expect((await s.call("GET", `/api/jars/acme/tips/base/${HASH(1)}`)).body).toMatchObject({ status: "rejected", reason: "Not confirmed on chain within an hour" });
  });

  it("a copycat's text on a refused claim is blanked when the tipper's own text comes, and does not come back", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { wallet } = await makeJar("acme", { chain: "base", token: TOKEN });
    s.chainTx.set(`base:${HASH(5)}`, confirmed());
    const copycat = { slug: "acme", chain: "base", tx: HASH(5), name: "copycat", message: "words the tipper never wrote" };
    // Claimed first by a copycat while the registry is down, then refused once it answers.
    r.state.down = true;
    expect((await s.call("POST", "/api/tips", copycat)).body.status).toBe("pending");
    r.state.down = false;
    s.clock.advance(60_000);
    await s.tips.recheckPending();
    expect((await s.call("GET", `/api/jars/acme/tips/base/${HASH(5)}`)).body.status).toBe("rejected");
    // The tipper's own claim brings other text: neither is kept.
    expect((await s.call("POST", "/api/tips", { slug: "acme", chain: "base", tx: HASH(5), name: "alice", message: "cheers" })).body.status).toBe("rejected");
    expect((await s.db.query("select name, message, text_contested from tips")).rows[0]).toEqual({ name: null, message: null, text_contested: true });
    // The owner is confirmed and the copycat sends it again: it counts, without words.
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    s.clock.advance(60_000);
    expect((await s.call("POST", "/api/tips", copycat)).body.status).toBe("confirmed");
    const { tips } = (await s.call("GET", "/api/jars/acme/tips")).body;
    expect(tips.map((t: { name: string | null; message: string | null }) => [t.name, t.message])).toEqual([[null, null]]);
  });

  it("a copycat who claims after the owner is confirmed, past the grace, gets no words on the tip", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { wallet } = await makeJar("acme", { chain: "base", token: TOKEN });
    s.chainTx.set(`base:${HASH(5)}`, confirmed());
    const copycat = { slug: "acme", chain: "base", tx: HASH(5), name: "copycat", message: "words the tipper never wrote" };
    expect((await s.call("POST", "/api/tips", copycat)).body.status).toBe("rejected"); // refused, not stored
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    s.clock.advance(5 * 60_000);
    expect((await s.call("POST", "/api/tips", copycat)).body.status).toBe("confirmed");
    const { tips } = (await s.call("GET", "/api/jars/acme/tips")).body;
    expect(tips.map((t: { name: string | null; message: string | null }) => [t.name, t.message])).toEqual([[null, null]]);
  });

  it("after a day of outage the claim ends, and can be sent again", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { wallet } = await makeJar("acme", { chain: "base", token: TOKEN });
    r.state.down = true;
    await plain("acme", HASH(1));
    s.clock.advance(FAILING_TTL_MS + 1);
    await s.tips.recheckPending();
    expect((await s.call("GET", `/api/jars/acme/tips/base/${HASH(1)}`)).body.status).toBe("rejected");
    r.state.down = false;
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    expect((await plain("acme", HASH(1))).body.status).toBe("confirmed");
  });

  it("Buy & burn claims are not affected", async () => {
    s = await setup();
    await makeJar("acme", { chain: "base", token: TOKEN });
    s.chainBurn.set(`base:${HASH(1)}`, { ...confirmed(), burned: 5_000_000_000n });
    const res = await s.call("POST", "/api/tips", { slug: "acme", chain: "base", kind: "burn", tx: HASH(1) });
    expect(res.body.status).toBe("confirmed");
  });
});

describe("jars by token", () => {
  it("lists the jars of one coin, the owner's first, with their proof", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { wallet } = await makeJar("first", { chain: "base", token: TOKEN });
    s.clock.advance(1_000);
    await makeJar("second", { chain: "base", token: TOKEN });
    await makeJar("elsewhere", { chain: "ethereum", token: TOKEN });
    await makeJar("plain", null);
    r.known.set(`base:${TOKEN}`, owns(wallet.address));

    const res = await s.app.request(`/api/jars?token=base:${TOKEN.toLowerCase()}`, { headers: { origin: ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=30");
    const { jars } = (await res.json()) as { jars: Record<string, unknown>[] };
    expect(jars.map((j) => j.slug)).toEqual(["first", "second"]); // the owner's first, though it is older
    expect(jars[0]).toMatchObject({ burnProven: true, burnProof: "registry", tipsAllowed: true });
    expect(jars[1]).toMatchObject({ burnProven: false, burnProof: null, tipsAllowed: false, verified: [] });
    // Each entry is exactly what the jar's own page gets.
    for (const j of jars) expect(j).toEqual((await s.call("GET", `/api/jars/${j.slug}`)).body);
    expect((await s.call("GET", `/api/jars?token=bnb:${TOKEN}`)).body).toEqual({ jars: [] });
  });

  it("the owner's jar stays on the list however many newer ones name the coin, with one lookup", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const { wallet } = await makeJar("owner", { chain: "base", token: TOKEN });
    await s.db.query(
      `insert into jars (slug, name, evm_address, evm_chains, burn, created_at, updated_at)
       select 'jar-' || n, 'x', $1, '{base}', $2::jsonb, $3::timestamptz + n * interval '1 second', $3 from generate_series(1, 25) n`,
      [OTHER, JSON.stringify({ chain: "base", token: TOKEN }), s.clock.now()],
    );
    r.known.set(`base:${TOKEN}`, owns(wallet.address.toLowerCase()));
    r.asked.length = 0;
    const { jars } = (await s.call("GET", `/api/jars?token=base:${TOKEN}`)).body;
    expect(jars).toHaveLength(20);
    expect(jars.slice(0, 3).map((j: { slug: string }) => j.slug)).toEqual(["owner", "jar-25", "jar-24"]);
    expect(jars[0].tipsAllowed).toBe(true);
    expect(r.asked).toEqual([`base:${TOKEN}`]);
  });

  it("returns at most 20", async () => {
    s = await setup();
    await s.db.query(
      `insert into jars (slug, name, evm_address, evm_chains, burn, created_at, updated_at)
       select 'jar-' || n, 'x', $1, '{base}', $2::jsonb, now(), now() from generate_series(1, 25) n`,
      [OTHER, JSON.stringify({ chain: "base", token: TOKEN })],
    );
    expect((await s.call("GET", `/api/jars?token=base:${TOKEN}`)).body.jars).toHaveLength(20);
  });

  it("refuses bad input", async () => {
    s = await setup();
    for (const q of ["", "?token=", `?token=${TOKEN}`, `?token=moon:${TOKEN}`, "?token=base:nope", "?token=base:0x036CbD53842c5426634e7929541eC2318f3dCF7e"]) {
      expect((await s.call("GET", `/api/jars${q}`)).status, q).toBe(400);
    }
  });
});

describe("a jar for a coin", () => {
  const coin = { chain: "base", token: TOKEN };

  async function coinJar(slug: string, extra: Record<string, unknown> = { coin }, wallet = evmSigner()) {
    const jar = { ...jarBody(slug, wallet.address), ...extra };
    const res = await s!.call("POST", "/api/jars", { jar, proofs: [await s!.prove(wallet, "create", jar)] });
    return { jar, wallet, res };
  }

  // The helper's prove() does not send `coin`; these ask for the message themselves.
  async function prove(wallet: ReturnType<typeof evmSigner>, action: "create" | "edit", jar: Record<string, any>) {
    const ch = await s!.call("POST", "/api/challenges", { kind: "evm", address: wallet.address, action, slug: jar.slug, wallets: jar.wallets, burn: jar.burn, coin: jar.coin });
    expect(ch.status).toBe(200);
    return { nonce: ch.body.nonce as string, signature: await wallet.sign(ch.body.message), message: ch.body.message as string };
  }

  it("is stored, named in the signed message and takes beers only for its owner", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const wallet = evmSigner();
    const jar = { ...jarBody("acme", wallet.address), coin: { chain: "base", token: TOKEN.toLowerCase() } };
    const proof = await prove(wallet, "create", jar);
    expect(proof.message).toContain(`This jar is for the coin: token ${TOKEN} on Base Sepolia.`);
    const res = await s.call("POST", "/api/jars", { jar, proofs: [proof] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ coin, burnProven: false, burnProof: null, tipsAllowed: false });
    expect(res.body.burn).toBeUndefined();

    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    expect((await plain("acme", HASH(1))).body).toMatchObject({ status: "rejected", reason: REFUSED });
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    expect(await get("acme")).toMatchObject({ coin, burnProof: null, tipsAllowed: true });
    expect((await plain("acme", HASH(1))).body.status).toBe("confirmed");
  });

  it("may name the same token as Buy & burn, not another one", async () => {
    s = await setup();
    const wallet = evmSigner();
    const jar = { ...jarBody("acme", wallet.address), coin, burn: coin };
    const res = await s.call("POST", "/api/jars", { jar, proofs: [await prove(wallet, "create", jar)] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ coin, burn: coin, tipsAllowed: false });

    for (const other of [{ chain: "bnb", token: TOKEN }, { chain: "base", token: OTHER }]) {
      const bad = { ...jarBody("other", wallet.address), coin: other, burn: coin };
      const ch = await s.call("POST", "/api/challenges", { kind: "evm", address: wallet.address, action: "create", slug: "other", wallets: bad.wallets, burn: bad.burn, coin: bad.coin });
      expect(ch.status).toBe(400);
      expect(ch.body.error).toMatch(/must be the same/);
      expect((await s.call("POST", "/api/jars", { jar: bad, proofs: [{ nonce: "x", signature: "x" }] })).body.error).toMatch(/must be the same/);
    }
  });

  it("a signature for one coin, or none, cannot set another", async () => {
    s = await setup();
    const wallet = evmSigner();
    const jar = { ...jarBody("acme", wallet.address), coin };
    for (const signed of [{ ...jar, coin: { chain: "base", token: OTHER } }, { ...jar, coin: undefined }]) {
      const res = await s.call("POST", "/api/jars", { jar, proofs: [await prove(wallet, "create", signed)] });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/changed after you signed/);
    }
    // Nor can a signature that named the coin make a jar without it, which would take beers.
    const res = await s.call("POST", "/api/jars", { jar: { ...jar, coin: undefined }, proofs: [await prove(wallet, "create", jar)] });
    expect(res.status).toBe(400);
  });

  it("changing or removing the coin warns for 7 days; naming the burn token as the coin does not", async () => {
    s = await setup();
    const wallet = evmSigner();
    const base = { ...jarBody("acme", wallet.address), burn: coin };
    await s.call("POST", "/api/jars", { jar: base, proofs: [await prove(wallet, "create", base)] });
    const put = async (jar: Record<string, unknown>) => (await s!.call("PUT", "/api/jars/acme", { jar, proofs: [await prove(wallet, "edit", jar as never)] })).body;

    expect((await put({ ...base, coin })).walletsChangedAt).toBeNull();
    s.clock.advance(1_000);
    const moved = await put({ ...base, burn: undefined, coin: { chain: "base", token: OTHER } });
    expect(moved).toMatchObject({ coin: { chain: "base", token: OTHER } });
    expect(moved.walletsChangedAt).toBe(s.clock.now().toISOString());
    s.clock.advance(1_000);
    const gone = await put({ ...base, burn: undefined });
    expect(gone.coin).toBeUndefined();
    expect(gone).toMatchObject({ tipsAllowed: true, walletsChangedAt: s.clock.now().toISOString() });
  });

  it("is found by its coin, the owner's first", async () => {
    const r = fakeRegistry();
    s = await setup({ ownerRegistry: r.registry });
    const wallet = evmSigner();
    const mine = { ...jarBody("owned", wallet.address), coin };
    await s.call("POST", "/api/jars", { jar: mine, proofs: [await prove(wallet, "create", mine)] });
    s.clock.advance(1_000);
    await coinJar("burner", { burn: coin });
    r.known.set(`base:${TOKEN}`, owns(wallet.address));
    const { jars } = (await s.call("GET", `/api/jars?token=base:${TOKEN}`)).body;
    expect(jars.map((j: { slug: string }) => j.slug)).toEqual(["owned", "burner"]);
    expect(jars[0]).toMatchObject({ coin, tipsAllowed: true });
    expect(jars[1]).toMatchObject({ tipsAllowed: false });
  });
});

describe("from another allowed site", () => {
  const OTHER_SITE = "https://memewar.zone";

  it("can look jars up and create one", async () => {
    s = await setup({ config: { webOrigins: [ORIGIN, OTHER_SITE] } });
    const look = await s.app.request(`/api/jars?token=base:${TOKEN}`, { headers: { origin: OTHER_SITE } });
    expect(look.headers.get("access-control-allow-origin")).toBe(OTHER_SITE);
    const pre = await s.app.request("/api/jars", { method: "OPTIONS", headers: { origin: OTHER_SITE, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
    expect(pre.headers.get("access-control-allow-origin")).toBe(OTHER_SITE);
    expect(pre.headers.get("access-control-allow-methods")).toContain("POST");

    const wallet = evmSigner();
    const jar = { ...jarBody("acme", wallet.address), burn: { chain: "base", token: TOKEN } };
    const from = { origin: OTHER_SITE };
    const ch = await s.call("POST", "/api/challenges", { kind: "evm", address: wallet.address, action: "create", slug: "acme", wallets: jar.wallets, burn: jar.burn }, from);
    expect(ch.status).toBe(200);
    const res = await s.call("POST", "/api/jars", { jar, proofs: [{ nonce: ch.body.nonce, signature: await wallet.sign(ch.body.message) }] }, from);
    expect(res.status).toBe(201);
    expect(res.body.tipsAllowed).toBe(false);

    const stranger = await s.app.request(`/api/jars?token=base:${TOKEN}`, { headers: { origin: "https://evil.example" } });
    expect(stranger.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("asking the registry", () => {
  const OWNER = OTHER;
  const answer = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const good = { owners: [{ address: OWNER, source: "claim" }] };
  const failed = { owners: [], failed: true };

  function registry(respond: (url: string, init: RequestInit) => Response | Promise<Response>, timeoutMs?: number) {
    const calls: string[] = [];
    let t = 0;
    const r = createOwnerRegistry({
      url: "https://launchpad.example/api/beer/owners",
      now: () => t,
      timeoutMs,
      fetch: (async (url: string, init: RequestInit) => {
        calls.push(url);
        return respond(url, init);
      }) as unknown as typeof fetch,
    });
    return { r, calls, advance: (ms: number) => (t += ms) };
  }

  it("sends chain and token, and keeps a good answer for 5 minutes", async () => {
    const { r, calls, advance } = registry(() => answer(good));
    const both = await Promise.all([r.owners("base", TOKEN), r.owners("base", TOKEN)]);
    expect(both[0]).toEqual({ owners: good.owners, failed: false });
    expect(calls).toEqual([`https://launchpad.example/api/beer/owners?chain=base&token=${TOKEN}`]);
    advance(OWNER_TTL_MS - 1);
    await r.owners("base", TOKEN);
    expect(calls).toHaveLength(1);
    advance(1);
    await r.owners("base", TOKEN);
    expect(calls).toHaveLength(2);
  });

  it("counts a failure as no owner and asks again after 30 seconds", async () => {
    let up = false;
    const { r, calls, advance } = registry(() => {
      if (!up) throw new Error("down");
      return answer(good);
    });
    expect(await r.owners("base", TOKEN)).toEqual(failed);
    up = true;
    expect(await r.owners("base", TOKEN)).toEqual(failed);
    expect(calls).toHaveLength(1);
    advance(OWNER_FAILED_TTL_MS);
    expect(await r.owners("base", TOKEN)).toEqual({ owners: good.owners, failed: false });
  });

  it("uses the last good answer for an hour while the registry fails", async () => {
    let up = true;
    const { r, calls, advance } = registry(() => (up ? answer(good) : answer("", 502)));
    await r.owners("base", TOKEN);
    up = false;
    advance(OWNER_TTL_MS);
    expect(await r.owners("base", TOKEN)).toEqual({ owners: good.owners, failed: true });
    advance(OWNER_STALE_MS - OWNER_TTL_MS);
    expect(await r.owners("base", TOKEN)).toEqual({ owners: good.owners, failed: true });
    advance(OWNER_FAILED_TTL_MS);
    expect(await r.owners("base", TOKEN)).toEqual(failed);
    expect(calls).toHaveLength(4);
  });

  it.each([
    ["an error status", () => answer(good, 500)],
    ["not JSON", () => answer("<html>")],
    ["null", () => answer("null")],
    ["no list", () => answer({ owners: "x" })],
    ["too large", () => answer(JSON.stringify(good) + " ".repeat(OWNER_MAX_BYTES))],
  ])("refuses %s", async (_name, respond) => {
    expect(await registry(respond).r.owners("base", TOKEN)).toEqual(failed);
  });

  it("leaves out entries that are not an owner on the token's chain, and keeps the rest", async () => {
    const solana = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const mixed = { owners: [null, { address: "0x1", source: "claim" }, { address: OWNER, source: "guess" }, { address: solana, source: "launch" }, ...good.owners] };
    expect(await registry(() => answer(mixed)).r.owners("base", TOKEN)).toEqual({ owners: good.owners, failed: false });
    expect(await registry(() => answer({ owners: [{ address: OWNER, source: "claim" }] })).r.owners("solana", solana)).toEqual({ owners: [], failed: false });
  });

  it("keeps the last good answer in the database, so a restart during an outage keeps a proven jar open for the hour", async () => {
    s = await setup();
    let up = true;
    let t = 1_000_000;
    const make = () =>
      createOwnerRegistry({
        url: "https://launchpad.example/api/beer/owners",
        now: () => t,
        store: dbOwnerStore(s!.db),
        fetch: (async () => (up ? answer(good) : answer("", 502))) as unknown as typeof fetch,
      });
    expect(await make().owners("base", TOKEN)).toEqual({ owners: good.owners, failed: false });
    up = false;
    t += 10 * 60_000;
    // A new instance (a restarted server) has nothing in memory.
    expect(await make().owners("base", TOKEN)).toEqual({ owners: good.owners, failed: true });
    t += OWNER_STALE_MS;
    expect(await make().owners("base", TOKEN)).toEqual(failed);
    // A newer good answer replaces it.
    up = true;
    expect(await make().owners("base", TOKEN)).toEqual({ owners: good.owners, failed: false });
    expect((await s.db.query("select count(*)::int as n from owner_answers")).rows[0]).toEqual({ n: 1 });
  });

  it("gives up after the timeout", async () => {
    const { r } = registry((_url, init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))), 20);
    expect(await r.owners("base", TOKEN)).toEqual(failed);
  });

  it("needs https on mainnet", () => {
    const rpc = Object.fromEntries(["ETHEREUM", "BASE", "ARBITRUM", "BNB", "ROBINHOOD", "SOLANA"].map((k) => [`RPC_${k}`, "https://rpc.example"]));
    expect(() => loadConfig({ ...rpc, NETWORK: "mainnet", OWNER_REGISTRY_URL: "http://x.example/o" })).toThrow(/https/);
    expect(loadConfig({ ...rpc, NETWORK: "mainnet", OWNER_REGISTRY_URL: "https://x.example/o" }).ownerRegistryUrl).toBe("https://x.example/o");
    expect(loadConfig({ OWNER_REGISTRY_URL: "http://localhost:3000/o" }).ownerRegistryUrl).toBe("http://localhost:3000/o");
    expect(loadConfig({}).ownerRegistryUrl).toBeUndefined();
  });
});
