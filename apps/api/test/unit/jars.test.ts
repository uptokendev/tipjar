import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evmSigner, jarBody, setup, solanaSigner } from "../helpers.js";

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  s = await setup();
});
afterEach(async () => {
  await s.close();
});

describe("create a jar", () => {
  it("creates a jar when every wallet is proven, and stores the proofs", async () => {
    const evm = evmSigner();
    const sol = solanaSigner();
    const jar = jarBody("my-project", evm.address.toLowerCase(), sol.address);
    const proofs = [await s.prove(evm, "create", jar), await s.prove(sol, "create", jar)];
    const res = await s.call("POST", "/api/jars", { jar, proofs });
    expect(res.status).toBe(201);
    expect(res.body.wallets.evm.address).toBe(evm.address); // checksummed
    expect(res.body.walletsChangedAt).toBeNull();

    const got = await s.call("GET", "/api/jars/my-project");
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ slug: "my-project", name: "My Project", wallets: { solana: { address: sol.address } } });

    const rows = (await s.db.query<{ kind: string; method: string }>("select kind, method from wallet_proofs order by kind")).rows;
    expect(rows).toEqual([{ kind: "evm", method: "eoa" }, { kind: "solana", method: "ed25519" }]);
    const used = (await s.db.query<{ n: number }>("select count(*)::int as n from challenges where used_at is not null")).rows[0]!.n;
    expect(used).toBe(2);
    expect(s.onChainCalls).toEqual([]); // a key signature needs no RPC
  });

  it("names the receiving wallets in the message the wallet shows", async () => {
    const evm = evmSigner();
    const sol = solanaSigner();
    const jar = jarBody("my-project", evm.address, sol.address, ["base"]);
    const { message } = await s.prove(evm, "create", jar);
    expect(message).toContain(`Tips will go to: EVM ${evm.address} on Base Sepolia; Solana ${sol.address}.`);
    expect(message.split("\n")[0]).toBe("localhost:5173 wants you to sign in with your Ethereum account:");
    expect(message).toContain("Chain ID: 11155111");
  });

  it("refuses when a wallet on the jar is not proven", async () => {
    const evm = evmSigner();
    const sol = solanaSigner();
    const jar = jarBody("my-project", evm.address, sol.address);
    const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(evm, "create", jar)] });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Solana wallet/);
  });

  it("refuses a signature made for other wallets than the jar has", async () => {
    const evm = evmSigner();
    const sol = solanaSigner();
    const signedFor = jarBody("my-project", evm.address, undefined, ["base"]);
    const proof = await s.prove(evm, "create", signedFor);
    // Same wallet, but the submitted jar sends tips on more chains than were signed for.
    const res = await s.call("POST", "/api/jars", { jar: jarBody("my-project", evm.address, undefined, ["base", "ethereum"]), proofs: [proof] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/wallets changed after you signed/);
    // ...or adds a wallet the signer never saw.
    const proof2 = await s.prove(evm, "create", signedFor);
    const jar2 = jarBody("my-project", evm.address, sol.address, ["base"]);
    const res2 = await s.call("POST", "/api/jars", { jar: jar2, proofs: [proof2, await s.prove(sol, "create", jar2)] });
    expect(res2.status).toBe(400);
  });

  it("will not hand out a create challenge for a wallet that is not on the jar", async () => {
    const evm = evmSigner();
    const other = evmSigner();
    const res = await s.call("POST", "/api/challenges", { kind: "evm", address: other.address, action: "create", slug: "my-project", wallets: jarBody("my-project", evm.address).wallets });
    expect(res.status).toBe(400);
  });

  it("refuses a signature from a different key", async () => {
    const evm = evmSigner();
    const other = evmSigner();
    const jar = jarBody("my-project", evm.address);
    const ch = await s.call("POST", "/api/challenges", { kind: "evm", address: evm.address, action: "create", slug: "my-project", wallets: jar.wallets });
    const signature = await other.sign(ch.body.message);
    const res = await s.call("POST", "/api/jars", { jar, proofs: [{ nonce: ch.body.nonce, signature }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/does not match/);
  });

  it("refuses a Solana signature over a different message", async () => {
    const sol = solanaSigner();
    const jar = jarBody("my-project", undefined, sol.address);
    const ch = await s.call("POST", "/api/challenges", { kind: "solana", address: sol.address, action: "create", slug: "my-project", wallets: jar.wallets });
    const signature = await sol.sign(ch.body.message.replace("my-project", "other"));
    const res = await s.call("POST", "/api/jars", { jar, proofs: [{ nonce: ch.body.nonce, signature }] });
    expect(res.status).toBe(400);
  });

  it("refuses an expired signature (10 minutes)", async () => {
    const evm = evmSigner();
    const jar = jarBody("my-project", evm.address);
    const proof = await s.prove(evm, "create", jar);
    s.clock.advance(10 * 60_000 + 1);
    const res = await s.call("POST", "/api/jars", { jar, proofs: [proof] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/expired/);
  });

  it("refuses a signature made for another jar", async () => {
    const evm = evmSigner();
    const proof = await s.prove(evm, "create", jarBody("jar-a", evm.address));
    const res = await s.call("POST", "/api/jars", { jar: jarBody("jar-b", evm.address), proofs: [proof] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/does not belong to this jar/);
  });

  it("refuses a taken name and reserved names", async () => {
    const evm = evmSigner();
    const jar = jarBody("my-project", evm.address);
    await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(evm, "create", jar)] });
    const again = await s.call("POST", "/api/challenges", { kind: "evm", address: evm.address, action: "create", slug: "my-project", wallets: jar.wallets });
    expect(again.status).toBe(409);
    const reserved = await s.call("POST", "/api/challenges", { kind: "evm", address: evm.address, action: "create", slug: "admin", wallets: jar.wallets });
    expect(reserved.status).toBe(400);
  });

  it("only hands out challenges to our own site", async () => {
    const evm = evmSigner();
    const res = await s.call("POST", "/api/challenges", { kind: "evm", address: evm.address, action: "create", slug: "my-project", wallets: jarBody("my-project", evm.address).wallets }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });
});

describe("slug check", () => {
  it("reports free, taken, reserved and invalid names", async () => {
    const evm = evmSigner();
    expect((await s.call("GET", "/api/slugs/my-project")).body).toEqual({ available: true });
    const jar = jarBody("my-project", evm.address);
    await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(evm, "create", jar)] });
    expect((await s.call("GET", "/api/slugs/my-project")).body.available).toBe(false);
    expect((await s.call("GET", "/api/slugs/new")).body.reason).toMatch(/reserved/);
    expect((await s.call("GET", "/api/slugs/A_B")).body.available).toBe(false);
  });
});

describe("change a jar", () => {
  async function createJar() {
    const evm = evmSigner();
    const sol = solanaSigner();
    const jar = jarBody("my-project", evm.address, sol.address);
    const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(evm, "create", jar), await s.prove(sol, "create", jar)] });
    expect(res.status).toBe(201);
    return { evm, sol, jar };
  }

  it("an owner can change the text; wallets unchanged means no warning", async () => {
    const { sol, jar } = await createJar();
    const next = { ...jar, name: "New Name" };
    const res = await s.call("PUT", "/api/jars/my-project", { jar: next, proofs: [await s.prove(sol, "edit", next)] });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe("New Name");
    expect(res.body.walletsChangedAt).toBeNull();
  });

  it("a stranger cannot change it, even by proving their own wallet", async () => {
    const { sol } = await createJar();
    const thief = evmSigner();
    const next = jarBody("my-project", thief.address, sol.address);
    const res = await s.call("PUT", "/api/jars/my-project", { jar: next, proofs: [await s.prove(thief, "edit", next)] });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/on this jar now/);
  });

  it("a new wallet must prove itself too, and the change is flagged", async () => {
    const { sol } = await createJar();
    const next = evmSigner();
    const nextJar = jarBody("my-project", next.address, sol.address);
    const ownerOnly = await s.call("PUT", "/api/jars/my-project", { jar: nextJar, proofs: [await s.prove(sol, "edit", nextJar)] });
    expect(ownerOnly.status).toBe(403);
    expect(ownerOnly.body.error).toMatch(/each new wallet/);

    const both = await s.call("PUT", "/api/jars/my-project", { jar: nextJar, proofs: [await s.prove(sol, "edit", nextJar), await s.prove(next, "edit", nextJar)] });
    expect(both.status).toBe(200);
    expect(both.body.wallets.evm.address).toBe(next.address);
    expect(both.body.walletsChangedAt).toBe("2026-12-28T12:00:00.000Z");
  });

  it("an owner's signature for one change cannot be used for another (wallets are named)", async () => {
    const { sol, jar } = await createJar();
    const thief = evmSigner();
    // The owner signs a harmless text change...
    const ownerProof = await s.prove(sol, "edit", { ...jar, name: "Harmless" });
    // ...and someone holding that signature tries to swap in their own EVM wallet with it.
    const evil = jarBody("my-project", thief.address, sol.address);
    const res = await s.call("PUT", "/api/jars/my-project", { jar: evil, proofs: [ownerProof, await s.prove(thief, "edit", evil)] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/wallets changed after you signed/);
    expect((await s.call("GET", "/api/jars/my-project")).body.wallets.evm.address).toBe(jar.wallets.evm!.address);
  });

  it("a signature can be used once", async () => {
    const { sol, jar } = await createJar();
    const proof = await s.prove(sol, "edit", jar);
    expect((await s.call("PUT", "/api/jars/my-project", { jar: { ...jar, name: "One" }, proofs: [proof] })).status).toBe(200);
    const replay = await s.call("PUT", "/api/jars/my-project", { jar: { ...jar, name: "Two" }, proofs: [proof] });
    expect(replay.status).toBe(409);
    expect((await s.call("GET", "/api/jars/my-project")).body.name).toBe("One");
  });

  it("a create signature cannot be used to edit", async () => {
    const { sol, jar } = await createJar();
    const res = await s.call("PUT", "/api/jars/my-project", { jar, proofs: [await s.prove(sol, "create", { ...jar, slug: "other-name" })] });
    expect(res.status).toBe(400);
  });

  it("the name in the URL wins over a name in the body", async () => {
    const { sol, jar } = await createJar();
    const res = await s.call("PUT", "/api/jars/my-project", { jar: { ...jar, slug: "renamed" }, proofs: [await s.prove(sol, "edit", jar)] });
    expect(res.status).toBe(200);
    expect(res.body.slug).toBe("my-project");
  });
});

describe("limits", () => {
  it("rate limits challenges per caller", async () => {
    const evm = evmSigner();
    const wallets = jarBody("my-project", evm.address).wallets;
    const ask = () => s.call("POST", "/api/challenges", { kind: "evm", address: evm.address, action: "create", slug: "my-project", wallets });
    for (let i = 0; i < 30; i++) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
    s.clock.advance(10 * 60_000);
    expect((await ask()).status).toBe(200);
  });

  it("behind a proxy, uses the address the proxy appended, not one the client made up", async () => {
    const t = await setup({ config: { trustProxy: true } });
    try {
      const evm = evmSigner();
      const wallets = jarBody("my-project", evm.address).wallets;
      const ask = (fake: string) => t.call("POST", "/api/challenges", { kind: "evm", address: evm.address, action: "create", slug: "my-project", wallets }, { "x-forwarded-for": `${fake}, 203.0.113.7` });
      for (let i = 0; i < 30; i++) expect((await ask(`10.0.0.${i}`)).status).toBe(200);
      expect((await ask("10.0.0.99")).status).toBe(429);
    } finally {
      await t.close();
    }
  });

  it("refuses large bodies", async () => {
    const res = await s.call("POST", "/api/jars", { jar: { name: "x".repeat(40_000) }, proofs: [] });
    expect(res.status).toBe(413);
  });

  it("answers CORS preflight only for our site", async () => {
    const ok = await s.app.request("/api/jars", { method: "OPTIONS", headers: { origin: "http://localhost:5173", "access-control-request-method": "POST" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const bad = await s.app.request("/api/jars", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });
});
