import { jarFileFor } from "@tipjar/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BADGE_GRACE_MS, RECHECK_MS, RETRY_UNREACHABLE_MS } from "../../src/verifications.js";
import { FetchFailure } from "../../src/safefetch.js";
import { evmSigner, jarBody, setup, solanaSigner, type Signer } from "../helpers.js";

let s: Awaited<ReturnType<typeof setup>>;
let owner: Signer & { kind: "evm" };
beforeEach(async () => {
  s = await setup();
  owner = evmSigner();
});
afterEach(async () => {
  await s.close();
});

const SITE_FILE = "https://example.org/.well-known/tipjar.json";
const REPO_FILE = "https://raw.githubusercontent.com/acme/tool/HEAD/tipjar.json";

async function makeJar(slug = "acme", links: Record<string, string> = { website: "https://example.org", github: "https://github.com/acme/tool" }) {
  const jar = { ...jarBody(slug, owner.address), links };
  const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(owner, "create", jar)] });
  expect(res.status).toBe(201);
  await s.verifications.settled();
  return jar;
}

const fileFor = (slug = "acme", address = owner.address) => jarFileFor({ slug, wallets: { evm: { address, chains: ["base"] } } });
const getJar = async (slug = "acme") => (await s.call("GET", `/api/jars/${slug}`)).body;
const check = (slug = "acme") => s.call("POST", `/api/jars/${slug}/verification`);

describe("verify a jar with a file on the website or in the repo", () => {
  it("a new jar is checked at once, and is unverified without a file", async () => {
    await makeJar();
    expect(s.fetched.sort()).toEqual([SITE_FILE, REPO_FILE]);
    expect((await getJar()).verified).toEqual([]);
    const status = await s.call("GET", "/api/jars/acme/verification");
    expect(status.body.places).toEqual([
      { kind: "domain", label: "example.org", fileUrl: SITE_FILE, viewUrl: SITE_FILE, verified: false, reason: `No file at ${SITE_FILE}`, checkedAt: s.clock.now().toISOString() },
      { kind: "github", label: "github.com/acme/tool", fileUrl: REPO_FILE, viewUrl: "https://github.com/acme/tool", verified: false, reason: `No file at ${REPO_FILE}`, checkedAt: s.clock.now().toISOString() },
    ]);
  });

  it("the file put up later verifies the jar for that site and that repo", async () => {
    await makeJar();
    s.web.set(SITE_FILE, fileFor());
    s.clock.advance(31_000);
    const res = await check();
    expect(res.status).toBe(200);
    expect(res.body.places.map((p: any) => [p.label, p.verified])).toEqual([["example.org", true], ["github.com/acme/tool", false]]);
    expect((await getJar()).verified).toEqual([{ kind: "domain", label: "example.org", url: "https://example.org", verifiedAt: s.clock.now().toISOString() }]);

    s.web.set(REPO_FILE, fileFor());
    s.clock.advance(31_000);
    await check();
    expect((await getJar()).verified.map((v: any) => v.label)).toEqual(["example.org", "github.com/acme/tool"]);
  });

  it("a file for another jar or another wallet does not verify", async () => {
    await makeJar();
    s.web.set(SITE_FILE, fileFor("other"));
    s.web.set(REPO_FILE, fileFor("acme", "0x2222222222222222222222222222222222222222"));
    s.clock.advance(31_000);
    const res = await check();
    expect(res.body.places.map((p: any) => p.reason)).toEqual(['The file does not list the jar "acme"', "The file lists another EVM wallet than the jar has"]);
    expect((await getJar()).verified).toEqual([]);
  });

  it("a jar with a Solana wallet too needs both in the file", async () => {
    const sol = solanaSigner();
    const jar = { ...jarBody("both", owner.address, sol.address), links: { website: "https://example.org" } };
    const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(owner, "create", jar), await s.prove(sol, "create", jar)] });
    expect(res.status).toBe(201);
    s.web.set(SITE_FILE, fileFor("both"));
    s.clock.advance(31_000);
    expect((await check("both")).body.places[0].reason).toBe("The file does not list the jar's Solana wallet");
    s.web.set(SITE_FILE, jarFileFor(jar as any));
    s.clock.advance(31_000);
    expect((await check("both")).body.places[0].verified).toBe(true);
  });

  it("each jar is read at most once per 30 s, however often the button is pressed", async () => {
    await makeJar();
    s.fetched.length = 0;
    s.clock.advance(26_000); // past the file cache of the create check
    await check();
    expect(s.fetched).toHaveLength(2);
    const again = await check();
    expect(again.body.recent).toBe(true);
    expect(again.body.places).toHaveLength(2); // the last result, not read again
    expect(s.fetched).toHaveLength(2);
    s.clock.advance(31_000);
    await check();
    expect(s.fetched).toHaveLength(4);
  });

  it("the button reads fresh: a file put up right after the jar was made counts at once", async () => {
    await makeJar(); // its check just read (and cached) "no file"
    s.web.set(SITE_FILE, fileFor());
    expect((await check()).body.places[0].verified).toBe(true);
  });

  it("rate limits the button per caller", async () => {
    await makeJar();
    for (let i = 0; i < 10; i++) await check("nope-" + i);
    expect((await check()).status).toBe(429);
  });

  it("only our own site can ask for a check", async () => {
    await makeJar();
    const res = await s.call("POST", "/api/jars/acme/verification", undefined, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("a jar with no website or GitHub link has nothing to verify", async () => {
    await makeJar("plain", {});
    expect(s.fetched).toEqual([]);
    expect((await s.call("GET", "/api/jars/plain/verification")).body.places).toEqual([]);
  });
});

describe("keeping the badge honest", () => {
  async function verifiedJar() {
    const jar = await makeJar();
    s.web.set(SITE_FILE, fileFor());
    s.clock.advance(31_000);
    await check();
    expect((await getJar()).verified).toHaveLength(1);
    return jar;
  }

  it("changing the receiving wallet drops the badge until the file names the new one", async () => {
    const jar = await verifiedJar();
    const next = evmSigner();
    const changed = { ...jar, wallets: { evm: { address: next.address, chains: ["base", "ethereum"] } } };
    const res = await s.call("PUT", "/api/jars/acme", { jar: changed, proofs: [await s.prove(owner, "edit", changed), await s.prove(next, "edit", changed)] });
    expect(res.status).toBe(200);
    expect(res.body.verified).toEqual([]); // at once, before any new read
    await s.verifications.settled();
    expect((await getJar()).verified).toEqual([]);

    s.web.set(SITE_FILE, fileFor("acme", next.address));
    s.clock.advance(31_000);
    await check();
    expect((await getJar()).verified).toHaveLength(1);
  });

  it("changing the website link drops the badge for the old site", async () => {
    const jar = await verifiedJar();
    const changed = { ...jar, links: { website: "https://other.example.org" } };
    const res = await s.call("PUT", "/api/jars/acme", { jar: changed, proofs: [await s.prove(owner, "edit", changed)] });
    expect(res.body.verified).toEqual([]);
    await s.verifications.settled();
    expect(s.fetched).toContain("https://other.example.org/.well-known/tipjar.json");
    const places = (await s.call("GET", "/api/jars/acme/verification")).body.places;
    expect(places).toHaveLength(1); // the GitHub link was removed, and its result with it
    expect(places[0]).toMatchObject({ label: "other.example.org", verified: false });
  });

  it("a text-only change keeps the badge", async () => {
    const jar = await verifiedJar();
    const changed = { ...jar, description: "New words." };
    const res = await s.call("PUT", "/api/jars/acme", { jar: changed, proofs: [await s.prove(owner, "edit", changed)] });
    expect(res.body.verified).toHaveLength(1);
    await s.verifications.settled();
    expect((await getJar()).verified).toHaveLength(1);
  });

  it("the file taken down: the daily check drops the badge", async () => {
    await verifiedJar();
    s.web.delete(SITE_FILE);
    s.clock.advance(RECHECK_MS - 60_000);
    expect(await s.verifications.recheckDue()).toBe(0); // not due yet
    s.clock.advance(120_000);
    expect(await s.verifications.recheckDue()).toBe(1);
    expect((await getJar()).verified).toEqual([]);
  });

  it("a site that is down keeps the badge for 3 days, retried hourly, then drops it", async () => {
    await verifiedJar();
    s.web.set(SITE_FILE, () => {
      throw new FetchFailure("The site took too long to answer", false);
    });
    s.clock.advance(RECHECK_MS + 1_000);
    await s.verifications.recheckDue();
    expect((await getJar()).verified).toHaveLength(1);
    const status = (await s.call("GET", "/api/jars/acme/verification")).body.places[0];
    expect(status).toMatchObject({ verified: true, reason: "Last check could not read the file: The site took too long to answer" });

    s.clock.advance(RETRY_UNREACHABLE_MS + 1_000);
    expect(await s.verifications.recheckDue()).toBe(1); // hourly while it fails
    s.web.set(SITE_FILE, () => ({ status: 503, body: "", url: SITE_FILE }));
    s.clock.advance(BADGE_GRACE_MS);
    await s.verifications.recheckDue();
    expect((await getJar()).verified).toEqual([]);
  });

  it("a site that is back in time keeps it, and the warning goes", async () => {
    await verifiedJar();
    s.web.set(SITE_FILE, () => ({ status: 502, body: "", url: SITE_FILE }));
    s.clock.advance(RECHECK_MS + 1_000);
    await s.verifications.recheckDue();
    s.web.set(SITE_FILE, fileFor());
    s.clock.advance(RETRY_UNREACHABLE_MS + 1_000);
    await s.verifications.recheckDue();
    const status = (await s.call("GET", "/api/jars/acme/verification")).body.places[0];
    expect(status).toMatchObject({ verified: true, reason: null });
  });

  it("an answer that the file is not there drops it at once, even inside the 3 days", async () => {
    await verifiedJar();
    s.web.delete(SITE_FILE);
    s.clock.advance(31_000);
    await check();
    expect((await getJar()).verified).toEqual([]);
  });

  it("a bot wall (403) or 408 counts as unreachable, not as gone", async () => {
    await verifiedJar();
    for (const status of [403, 408]) {
      s.web.set(SITE_FILE, () => ({ status, body: "", url: SITE_FILE }));
      s.clock.advance(31_000);
      const r = await check();
      expect(r.body.places[0]).toMatchObject({ verified: true, reason: `Last check could not read the file: The site answered ${status}` });
    }
  });

  it("a jar that was never checked (made before this version, or its check was lost) is picked up", async () => {
    await makeJar();
    s.web.set(SITE_FILE, fileFor());
    await s.db.query("delete from jar_verifications");
    await s.db.query("update jars set verify_checked_at = null");
    s.clock.advance(26_000); // past the file cache
    expect(await s.verifications.recheckDue()).toBe(1);
    expect((await getJar()).verified).toHaveLength(1);
    expect(await s.verifications.recheckDue()).toBe(0); // and then not again until tomorrow
  });

  it("a link that gives nothing to check is not read again every minute", async () => {
    await makeJar("odd", { github: "https://gitlab.com/acme/tool" });
    s.clock.advance(60_000);
    expect(await s.verifications.recheckDue()).toBe(0);
  });

  it("a queued check of an older copy of the jar writes the jar as it is now", async () => {
    const jar = await verifiedJar();
    const old = (await s.db.query<any>("select * from jars where slug = 'acme'")).rows[0];
    const next = evmSigner();
    const changed = { ...jar, wallets: { evm: { address: next.address, chains: ["base", "ethereum"] } } };
    await s.call("PUT", "/api/jars/acme", { jar: changed, proofs: [await s.prove(owner, "edit", changed), await s.prove(next, "edit", changed)] });
    await s.verifications.settled();
    s.web.set(SITE_FILE, fileFor("acme", next.address));
    s.clock.advance(31_000);
    await check();
    expect((await getJar()).verified).toHaveLength(1);
    s.clock.advance(31_000);
    await s.verifications.checkJar(old); // a slow background pass that started before the change
    expect((await getJar()).verified).toHaveLength(1);
    const v = (await s.db.query<any>("select addresses from jar_verifications where kind = 'domain'")).rows[0];
    expect(v.addresses).toBe(`evm:${next.address.toLowerCase()}`);
  });

  it("many jars on one site cost that site one read", async () => {
    const a = await makeJar("one", { website: "https://example.org" });
    const b = await makeJar("two", { website: "https://example.org" });
    s.web.set(SITE_FILE, JSON.stringify({ jars: [{ slug: "one", evm: owner.address }, { slug: "two", evm: owner.address }] }));
    s.clock.advance(RECHECK_MS + 1_000);
    s.fetched.length = 0;
    expect(await s.verifications.recheckDue()).toBe(2);
    expect(s.fetched).toEqual([SITE_FILE]);
    expect((await getJar("one")).verified).toHaveLength(1);
    expect((await getJar("two")).verified).toHaveLength(1);
    void a, b;
  });

  it("an unverified jar is read again daily, so a file put up later is found", async () => {
    await makeJar();
    s.web.set(SITE_FILE, fileFor());
    s.clock.advance(RECHECK_MS + 1_000);
    await s.verifications.recheckDue();
    expect((await getJar()).verified).toHaveLength(1);
  });
});
