import { jarFileFor, nativeAsset } from "@tipjar/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evmSigner, jarBody, setup, type Signer } from "../helpers.js";

let s: Awaited<ReturnType<typeof setup>>;
let owner: Signer & { kind: "evm" };
beforeEach(async () => {
  s = await setup();
  owner = evmSigner();
});
afterEach(async () => {
  await s.close();
});

const TOKEN = "0x532f27101965dd16442E59d40670FaF5eBB142E4";
const HASH = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const TIPPER = "0x1111111111111111111111111111111111111111";

async function makeJar(burn: Record<string, unknown> | null = { chain: "base", token: TOKEN }, slug = "acme") {
  const jar = { ...jarBody(slug, owner.address), ...(burn ? { burn } : {}) };
  const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(owner, "create", jar)] });
  expect(res.status).toBe(201);
  await s.verifications.settled();
  return jar;
}

const burnClaim = (tx: string, extra: Record<string, unknown> = {}) => s.call("POST", "/api/tips", { slug: "acme", chain: "base", kind: "burn", tx, ...extra });
const burned = (over: Record<string, unknown> = {}) => ({ status: "confirmed" as const, asset: nativeAsset("base"), amount: 2n * 10n ** 15n, burned: 5_000_000_000n, from: TIPPER, blockTime: s.clock.now(), ...over });

describe("a jar with Buy & burn", () => {
  it("names the token in the signed message and stores it", async () => {
    const jar = { ...jarBody("acme", owner.address), burn: { chain: "base", token: TOKEN.toLowerCase() } };
    const proof = await s.prove(owner, "create", jar);
    expect(proof.message).toContain(`Buy & burn: token ${TOKEN} on Base Sepolia.`);
    const res = await s.call("POST", "/api/jars", { jar, proofs: [proof] });
    expect(res.body.burn).toEqual({ chain: "base", token: TOKEN });
    expect((await s.call("GET", "/api/jars/acme")).body).toMatchObject({ burn: { chain: "base", token: TOKEN }, burnProven: false });
  });

  it("a signature made without the token cannot set one", async () => {
    const plain = jarBody("acme", owner.address);
    const proof = await s.prove(owner, "create", plain);
    const res = await s.call("POST", "/api/jars", { jar: { ...plain, burn: { chain: "base", token: TOKEN } }, proofs: [proof] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/changed after you signed/);
  });

  it("setting or changing the token warns tippers for 7 days, like a new wallet", async () => {
    const jar = await makeJar(null);
    const changed = { ...jar, burn: { chain: "base", token: TOKEN } };
    const res = await s.call("PUT", "/api/jars/acme", { jar: changed, proofs: [await s.prove(owner, "edit", changed)] });
    expect(res.status).toBe(200);
    expect(res.body.walletsChangedAt).toBe(s.clock.now().toISOString());
  });

  it("a stablecoin or the network's coin cannot be the burn token", async () => {
    const jar = { ...jarBody("acme", owner.address), burn: { chain: "base", token: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" } };
    const ch = await s.call("POST", "/api/challenges", { kind: "evm", address: owner.address, action: "create", slug: "acme", wallets: jar.wallets, burn: jar.burn });
    expect(ch.status).toBe(400);
  });

  it("the token is shown as the project's when its tipjar.json lists it", async () => {
    const jar = await makeJar();
    s.web.set("https://example.org/.well-known/tipjar.json", jarFileFor(jar as never));
    s.clock.advance(31_000);
    await s.call("POST", "/api/jars/acme/verification");
    expect((await s.call("GET", "/api/jars/acme")).body.burnProven).toBe(true);
  });
});

describe("recording a Buy & burn", () => {
  it("a burn claim is read back as a burn of the jar's token, with its own total", async () => {
    await makeJar();
    const first = await burnClaim(HASH(1), { name: "Ana", message: "To the moon" });
    expect(first.body.status).toBe("pending");
    expect(s.checks).toEqual([`burn:base:${HASH(1)}:${TOKEN}:acme`]); // read back with the jar's tag

    s.chainBurn.set(`base:${HASH(1)}`, burned());
    s.clock.advance(5_000);
    const done = await burnClaim(HASH(1));
    expect(done.body.status).toBe("confirmed");
    expect(done.body.tip).toMatchObject({ kind: "burn", usdCents: 600, name: "Ana", burn: { token: TOKEN, amount: "5000000000", decimals: 9, symbol: "BURN" } });

    const feed = await s.call("GET", "/api/jars/acme/tips");
    expect(feed.body.burned).toEqual({ usdCents: 600, count: 1, amount: "5000000000" });
    expect(feed.body.total).toEqual({ usdCents: 0, count: 0 }); // plain tips: none
    expect(feed.body.tips[0].kind).toBe("burn");
  });

  it("refuses a burn claim on another network, or on a jar without Buy & burn", async () => {
    await makeJar();
    expect((await burnClaim(HASH(2), { chain: "ethereum" })).status).toBe(400);
    await makeJar(null, "plain");
    expect((await s.call("POST", "/api/tips", { slug: "plain", chain: "base", kind: "burn", tx: HASH(3) })).status).toBe(400);
  });

  it("a jar with plain tips off takes no plain tips", async () => {
    await makeJar({ chain: "base", token: TOKEN, tipsOff: true });
    const res = await s.call("POST", "/api/tips", { slug: "acme", chain: "base", tx: HASH(4) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/does not take tips/);
  });

  it("the $1 minimum and the chain's verdict apply to burns too", async () => {
    await makeJar();
    s.chainBurn.set(`base:${HASH(5)}`, burned({ amount: 10n ** 14n })); // $0.30
    expect((await burnClaim(HASH(5))).body).toMatchObject({ status: "rejected", reason: "Below the $1 minimum" });
    s.chainBurn.set(`base:${HASH(6)}`, { status: "rejected", reason: "This transaction is not a Buy & burn of this jar's token" });
    expect((await burnClaim(HASH(6))).body.status).toBe("rejected");
  });
});

describe("what a burn is listed at", () => {
  it("what was paid, unless the burned tokens are worth much less: then what they are worth", async () => {
    await makeJar();
    // Paid $6. The burned tokens sell for $3: the money went somewhere else, only dust was burned.
    s.burnWorth.value = 10n ** 15n;
    s.chainBurn.set(`base:${HASH(10)}`, burned());
    expect((await burnClaim(HASH(10))).body).toMatchObject({ status: "confirmed", tip: { usdCents: 300 } });
    // Worth $4.80 of $6 (80%): a normal buy's fees and impact, listed at what was paid.
    s.burnWorth.value = 16n * 10n ** 14n;
    s.chainBurn.set(`base:${HASH(11)}`, burned());
    expect((await burnClaim(HASH(11))).body).toMatchObject({ status: "confirmed", tip: { usdCents: 600 } });
  });

  it("refuses dust and waits when the token cannot be priced", async () => {
    await makeJar();
    s.burnWorth.value = 2n * 10n ** 14n; // $0.60
    s.chainBurn.set(`base:${HASH(12)}`, burned());
    expect((await burnClaim(HASH(12))).body).toMatchObject({ status: "rejected", reason: "The burned tokens are worth less than $1" });
    s.burnWorth.value = new Error("service down");
    s.chainBurn.set(`base:${HASH(13)}`, burned());
    expect((await burnClaim(HASH(13))).body).toMatchObject({ status: "pending", reason: "No price for the token right now" });
  });

  it("a database hiccup while saving keeps the claim open", async () => {
    await makeJar();
    s.chainBurn.set(`base:${HASH(15)}`, burned());
    const real = s.db.query.bind(s.db);
    let fail = true;
    s.db.query = (async (sql: string, params?: unknown[]) => {
      if (fail && sql.includes("set status = 'confirmed'")) {
        fail = false;
        throw Object.assign(new Error("connection reset"), { code: "08006" });
      }
      return real(sql, params);
    }) as typeof s.db.query;
    expect((await burnClaim(HASH(15))).body).toMatchObject({ status: "pending", reason: "Could not be saved right now" });
    s.clock.advance(60_000);
    expect((await burnClaim(HASH(15))).body.status).toBe("confirmed");
  });

  it("a number the database cannot hold rejects the claim instead of keeping it open", async () => {
    await makeJar();
    s.chainBurn.set(`base:${HASH(14)}`, burned({ burned: 2n ** 300n }));
    expect((await burnClaim(HASH(14))).body).toMatchObject({ status: "rejected", reason: "This transaction could not be recorded" });
  });
});

describe("token facts", () => {
  it("answers for a token and refuses stablecoins", async () => {
    const ok = await s.call("GET", `/api/tokens/base/${TOKEN}`);
    expect(ok.body).toMatchObject({ chain: "base", token: TOKEN, symbol: "BURN", decimals: 9, refused: null });
    expect((await s.call("GET", "/api/tokens/base/0x036CbD53842c5426634e7929541eC2318f3dCF7e")).status).toBe(400);
  });
});
