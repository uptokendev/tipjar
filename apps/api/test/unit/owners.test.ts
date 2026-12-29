import { jarFileFor, nativeAsset } from "@tipjar/core";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { createOwnerRegistry, OWNER_FAILED_TTL_MS, OWNER_MAX_BYTES, OWNER_TTL_MS, type OwnerRegistry, type TokenOwner } from "../../src/owners.js";
import { MAX_PENDING_PER_JAR } from "../../src/tips.js";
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
  const registry: OwnerRegistry = {
    async owners(chain, token) {
      asked.push(`${chain}:${token}`);
      return known.get(`${chain}:${token}`) ?? [];
    },
  };
  return { registry, known, asked };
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

  it("the tipjar.json rule still proves the token without the registry", async () => {
    s = await setup();
    const { jar } = await makeJar("acme", { chain: "base", token: TOKEN });
    s.web.set("https://example.org/.well-known/tipjar.json", jarFileFor(jar as never));
    s.clock.advance(31_000);
    await s.call("POST", "/api/jars/acme/verification");
    expect(await get("acme")).toMatchObject({ burnProven: true, burnProof: "file", tipsAllowed: true });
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
    expect(s.checks).toEqual([]); // never read from chain
    expect((await plain("acme", HASH(1))).body.status).toBe("rejected");
    expect((await s.call("GET", `/api/jars/acme/tips/base/${HASH(1)}`)).body).toMatchObject({ status: "rejected", reason: REFUSED });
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

  it("refused claims are capped per jar", async () => {
    s = await setup();
    await makeJar("acme", { chain: "base", token: TOKEN });
    const id = (await s.db.query<{ id: string }>("select id from jars")).rows[0]!.id;
    for (let i = 0; i < MAX_PENDING_PER_JAR; i++) await s.tips.claim({ jarId: id, chain: "base", hash: HASH(i + 10), recipient: OTHER, refuse: REFUSED });
    expect((await plain("acme", HASH(1))).status).toBe(503);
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
  it("lists the jars of one coin, newest first, with their proof", async () => {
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
    expect(jars.map((j) => j.slug)).toEqual(["second", "first"]);
    expect(jars[0]).toMatchObject({ burnProven: false, burnProof: null, tipsAllowed: false, verified: [] });
    expect(jars[1]).toMatchObject({ burnProven: true, burnProof: "registry", tipsAllowed: true });
    expect((await s.call("GET", `/api/jars?token=bnb:${TOKEN}`)).body).toEqual({ jars: [] });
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
    expect(both[0]).toEqual(good.owners);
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
    expect(await r.owners("base", TOKEN)).toEqual([]);
    up = true;
    expect(await r.owners("base", TOKEN)).toEqual([]);
    expect(calls).toHaveLength(1);
    advance(OWNER_FAILED_TTL_MS);
    expect(await r.owners("base", TOKEN)).toEqual(good.owners);
  });

  it.each([
    ["an error status", () => answer(good, 500)],
    ["not JSON", () => answer("<html>")],
    ["null", () => answer("null")],
    ["no list", () => answer({ owners: "x" })],
    ["a bad address", () => answer({ owners: [{ address: "0x1", source: "claim" }] })],
    ["a bad source", () => answer({ owners: [{ address: OWNER, source: "guess" }] })],
    ["one bad entry among good ones", () => answer({ owners: [...good.owners, null] })],
    ["too large", () => answer(JSON.stringify(good) + " ".repeat(OWNER_MAX_BYTES))],
  ])("refuses %s", async (_name, respond) => {
    expect(await registry(respond).r.owners("base", TOKEN)).toEqual([]);
  });

  it("gives up after the timeout", async () => {
    const { r } = registry((_url, init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))), 20);
    expect(await r.owners("base", TOKEN)).toEqual([]);
  });

  it("needs https on mainnet", () => {
    const rpc = Object.fromEntries(["ETHEREUM", "BASE", "ARBITRUM", "BNB", "ROBINHOOD", "SOLANA"].map((k) => [`RPC_${k}`, "https://rpc.example"]));
    expect(() => loadConfig({ ...rpc, NETWORK: "mainnet", OWNER_REGISTRY_URL: "http://x.example/o" })).toThrow(/https/);
    expect(loadConfig({ ...rpc, NETWORK: "mainnet", OWNER_REGISTRY_URL: "https://x.example/o" }).ownerRegistryUrl).toBe("https://x.example/o");
    expect(loadConfig({ OWNER_REGISTRY_URL: "http://localhost:3000/o" }).ownerRegistryUrl).toBe("http://localhost:3000/o");
    expect(loadConfig({}).ownerRegistryUrl).toBeUndefined();
  });
});
