import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evmSigner, setup, solanaSigner } from "../helpers.js";

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  s = await setup();
});
afterEach(async () => {
  await s.close();
});

/** A jar straight into the database: creating through the API is covered in jars.test.ts. */
async function add(slug: string, evm: string | null, sol: string | null, minute = 0) {
  await s.db.query("insert into jars (slug, name, evm_address, evm_chains, solana_address, created_at, updated_at) values ($1, $1, $2, $3::text[], $4, $5, $5)", [
    slug,
    evm,
    evm ? ["base"] : [],
    sol,
    new Date(Date.UTC(2026, 0, 1, 0, minute)),
  ]);
}

const list = (wallet: string) => s.call("GET", `/api/jars?wallet=${encodeURIComponent(wallet)}`);
const slugs = (res: { body: any }) => res.body.jars.map((j: { slug: string }) => j.slug);

describe("GET /api/jars?wallet=", () => {
  it("matches an EVM address in any case, newest first, and lists no other jars", async () => {
    const evm = evmSigner();
    const other = evmSigner();
    await add("old-jar", evm.address, null, 1);
    await add("new-jar", evm.address, solanaSigner().address, 2);
    await add("not-mine", other.address, null, 3);
    for (const given of [evm.address, evm.address.toLowerCase(), `0x${evm.address.slice(2).toUpperCase()}`]) {
      const res = await list(given);
      expect(res.status).toBe(200);
      expect(slugs(res)).toEqual(["new-jar", "old-jar"]);
    }
  });

  it("answers the same public jar shape as one jar", async () => {
    const evm = evmSigner();
    await add("my-jar", evm.address, null);
    const one = await s.call("GET", "/api/jars/my-jar");
    expect((await list(evm.address)).body).toEqual({ jars: [one.body] });
  });

  it("matches a Solana address exactly", async () => {
    const sol = solanaSigner();
    await add("sol-jar", null, sol.address);
    await add("other-jar", null, solanaSigner().address);
    expect(slugs(await list(sol.address))).toEqual(["sol-jar"]);
    // Another case is another address, if it is one at all.
    const swapped = sol.address.replace(/[a-z]/i, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
    const res = await list(swapped);
    expect(res.status === 400 || res.body.jars.length === 0).toBe(true);
  });

  it("is empty for a wallet on no jar", async () => {
    await add("some-jar", evmSigner().address, null);
    expect((await list(evmSigner().address)).body).toEqual({ jars: [] });
  });

  it("refuses an address that is not one", async () => {
    const evm = evmSigner().address;
    // One letter in the other case: the checksum no longer matches.
    const typo = evm.replace(/[a-f](?=.*[A-F])|[A-F](?=.*[a-f])/, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
    for (const bad of ["", "abc", "0x1234", "%", "' or 1=1 --", typo]) {
      const res = await list(bad);
      expect([bad, res.status]).toEqual([bad, 400]);
    }
  });

  it("returns at most 50, the newest", async () => {
    const sol = solanaSigner();
    for (let i = 0; i < 53; i++) await add(`jar-${i}`, null, sol.address, i);
    const got = slugs(await list(sol.address));
    expect(got).toHaveLength(50);
    expect(got[0]).toBe("jar-52");
    expect(got.at(-1)).toBe("jar-3");
  });

  it("is rate limited and cached briefly", async () => {
    const evm = evmSigner().address;
    const res = await s.app.request(`/api/jars?wallet=${evm}`);
    expect(res.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=30");
    for (let i = 1; i < 60; i++) expect((await list(evm)).status).toBe(200);
    expect((await list(evm)).status).toBe(429);
    s.clock.advance(60_000);
    expect((await list(evm)).status).toBe(200);
  });

  it("leaves ?token= as it was", async () => {
    const res = await s.call("GET", "/api/jars");
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("token must be <network>:<address>");
  });
});
