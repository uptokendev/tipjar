import { afterEach, describe, expect, it } from "vitest";
import { STALE_MS, UNREADABLE_LAPSE_MS, X_RECHECK_MS, X_RETRY_MS } from "../../src/xapprovals.js";
import { X_CALLS_PER_HOUR } from "../../src/xowner.js";
import { evmSigner, jarBody, setup, X_APP } from "../helpers.js";

const SITE = "https://buymeabeer.xyz";
const APP = { ...X_APP, bearerToken: "bearer" };
const USER = { id: "777", username: "AcmeProject" };
const LINK = "https://x.com/acmeproject";

let s: Awaited<ReturnType<typeof setup>> | undefined;
afterEach(async () => {
  await s?.close();
  s = undefined;
});

const start = async (x: typeof APP | typeof X_APP = APP) => (s = await setup({ config: { x } }));

async function makeJar(slug: string, extra: Record<string, unknown> = {}, wallet = evmSigner()) {
  const jar = { ...jarBody(slug, wallet.address), links: { x: LINK } as Record<string, string>, ...extra };
  const res = await s!.call("POST", "/api/jars", { jar, proofs: [await s!.prove(wallet, "create", jar)] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await s!.verifications.settled();
  return { jar, wallet };
}

async function edit(jar: Record<string, unknown> & { slug: string }, wallet: ReturnType<typeof evmSigner>) {
  const res = await s!.call("PUT", `/api/jars/${jar.slug}`, { jar, proofs: [await s!.prove(wallet, "edit", jar)] });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await s!.verifications.settled();
}

const get = async (slug: string) => (await s!.call("GET", `/api/jars/${slug}`)).body;
const badge = async (slug: string) => ((await get(slug)).verified as { kind: string; label: string; url: string }[]).filter((v) => v.kind === "x");
const linkStatus = async (slug: string) => (await s!.call("GET", `/api/jars/${slug}/x-link`)).body;

async function startSignIn(slug: string, version?: number) {
  const res = await s!.app.request("/api/x/start", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: SITE },
    body: new URLSearchParams({ slug, version: String(version ?? (await linkStatus(slug)).version), purpose: "link" }).toString(),
  });
  const location = res.headers.get("location") ?? "";
  return { status: res.status, location, cookie: res.headers.get("set-cookie")?.split(";")[0], state: location.startsWith("https://x.com/") ? new URL(location).searchParams.get("state")! : null };
}

let codes = 0;
async function finish(st: { state: string | null; cookie?: string }, user = USER) {
  const code = `code-${++codes}`;
  s!.xUsers.set(code, user);
  s!.xHandles.set(user.id, user.username);
  const res = await s!.app.request(`/api/x/callback?${new URLSearchParams({ code, state: st.state! })}`, { headers: { cookie: st.cookie! } });
  return res.headers.get("location") ?? "";
}
const signIn = async (slug: string, user = USER) => finish(await startSignIn(slug), user);

describe("the X badge of a jar without a coin", () => {
  it("is off without X_BEARER_TOKEN", async () => {
    await start(X_APP);
    await makeJar("acme");
    expect((await s!.call("GET", "/api/health")).body.xLink).toBeUndefined();
    expect((await s!.call("GET", "/api/jars/acme/x-link")).status).toBe(404);
    expect((await startSignIn("acme", 1)).status).toBe(404);
  });

  it("shows the handle and wallets, and the X account's sign-in adds the badge", async () => {
    await start();
    expect((await s!.call("GET", "/api/health")).body).toMatchObject({ xSignIn: true, xLink: true });
    const { wallet } = await makeJar("acme");
    expect(await linkStatus("acme")).toMatchObject({ handle: "acmeproject", version: 1, wallets: { evm: { address: wallet.address } }, approval: null });
    expect(await badge("acme")).toEqual([]);
    expect(await signIn("acme")).toBe("https://buymeabeer.xyz/acme?x=approved");
    // X's own spelling of the name; the link's case does not matter.
    expect(await badge("acme")).toMatchObject([{ kind: "x", label: "@AcmeProject", url: "https://x.com/AcmeProject" }]);
    expect(await get("acme")).toMatchObject({ ownerProof: null, ownerX: null });
    expect((await s!.call("GET", `/api/jars?wallet=${wallet.address}`)).body.jars[0].verified).toMatchObject([{ kind: "x" }]);
  });

  it("refuses another account", async () => {
    await start();
    await makeJar("acme");
    expect(await signIn("acme", { id: "8", username: "impostor" })).toBe("https://buymeabeer.xyz/acme?x=wrong&as=impostor");
    expect(await badge("acme")).toEqual([]);
  });

  it("needs a profile link", async () => {
    await start();
    await makeJar("acme", { links: { x: "https://x.com/acme/status/1" } });
    expect(await linkStatus("acme")).toMatchObject({ handle: null });
    expect((await startSignIn("acme", 1)).location).toBe("https://buymeabeer.xyz/acme?x=changed");
    await makeJar("bare", { links: {} });
    expect(await linkStatus("bare")).toMatchObject({ handle: null });
  });

  it("does not apply to a jar changed after the sign-in started", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    const st = await startSignIn("acme");
    await edit({ ...jar, name: "Renamed" }, wallet);
    expect(await finish(st)).toBe("https://buymeabeer.xyz/acme?x=changed");
    expect(await badge("acme")).toEqual([]);
  });

  it("stays through a change of name, and lapses for good on a wallet or chain change", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    await signIn("acme");
    await edit({ ...jar, name: "Renamed" }, wallet);
    expect(await badge("acme")).toHaveLength(1);
    await edit({ ...jar, wallets: { evm: { address: wallet.address, chains: ["base"] } } }, wallet);
    expect(await badge("acme")).toEqual([]);
    await edit(jar, wallet); // back as it was
    expect(await badge("acme")).toEqual([]);
    expect(await linkStatus("acme")).toMatchObject({ approval: { live: false, lapseReason: "wallets_changed" } });
  });

  it("lapses for good when the X link changes, also when it is changed back", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    await signIn("acme");
    await edit({ ...jar, links: { x: "https://x.com/someoneelse" } }, wallet);
    expect(await badge("acme")).toEqual([]);
    await edit(jar, wallet);
    expect(await badge("acme")).toEqual([]);
    expect(await linkStatus("acme")).toMatchObject({ approval: { live: false, lapseReason: "link_changed" } });
  });

  it("lapses when the jar gets a coin", async () => {
    await start();
    const { jar, wallet } = await makeJar("acme");
    await signIn("acme");
    await edit({ ...jar, coin: { chain: "base", token: "0x532f27101965dd16442E59d40670FaF5eBB142E4" } }, wallet);
    expect(await badge("acme")).toEqual([]);
    expect((await s!.call("GET", "/api/jars/acme/x-link")).status).toBe(404);
  });

  it("never applies to a coin jar", async () => {
    await start();
    await makeJar("coin", { coin: { chain: "base", token: "0x532f27101965dd16442E59d40670FaF5eBB142E4" } });
    expect((await s!.call("GET", "/api/jars/coin/x-link")).status).toBe(404);
    expect((await startSignIn("coin", 1)).location).toBe("https://buymeabeer.xyz/coin?x=changed");
    expect(await badge("coin")).toEqual([]);
  });

  it("lapses when the account's handle changed at the daily read", async () => {
    await start();
    await makeJar("acme");
    await signIn("acme");
    s!.clock.advance(X_RECHECK_MS);
    expect(await s!.xCheck.links.recheckDue()).toBe(1);
    expect(await badge("acme")).toHaveLength(1);
    s!.clock.advance(X_RECHECK_MS);
    s!.xHandles.set(USER.id, "renamed");
    await s!.xCheck.links.recheckDue();
    expect(await badge("acme")).toEqual([]);
    expect(await linkStatus("acme")).toMatchObject({ approval: { lapseReason: "handle_changed" } });
  });

  it("keeps trying an unreadable account hourly and lapses after 3 days", async () => {
    await start();
    await makeJar("acme");
    await signIn("acme");
    s!.xHandles.clear();
    s!.clock.advance(X_RECHECK_MS);
    await s!.xCheck.links.recheckDue();
    expect(await badge("acme")).toHaveLength(1);
    s!.clock.advance(X_RETRY_MS);
    expect(await s!.xCheck.links.recheckDue()).toBe(1);
    s!.clock.advance(UNREADABLE_LAPSE_MS);
    await s!.xCheck.links.recheckDue();
    expect(await linkStatus("acme")).toMatchObject({ approval: { live: false, lapseReason: "unreadable" } });
  });

  it("stops showing when the daily read has not run for 4 days", async () => {
    await start();
    await makeJar("acme");
    await signIn("acme");
    s!.clock.advance(STALE_MS + 1);
    expect(await badge("acme")).toEqual([]);
  });

  it("shares the hourly cap on X calls with the coin check", async () => {
    await start();
    await makeJar("acme");
    const made: string[] = [];
    // Refused accounts still cost a users/me call. Fresh visitors, so only the site-wide cap counts.
    for (let i = 0; i < X_CALLS_PER_HOUR; i++) {
      const owner = s!.xCheck.owner!;
      const row = (await s!.db.query("select * from jars where slug = 'acme'")).rows[0] as never;
      const st = owner.startLink(row, 1);
      const code = `cap-${i}`;
      s!.xUsers.set(code, { id: "8", username: "impostor" });
      made.push((await owner.callback({ code, state: new URL(st.location).searchParams.get("state")! }, st.cookie!.split(";")[0])).location);
    }
    expect(made.every((l) => l.includes("x=wrong"))).toBe(true);
    expect(await signIn("acme")).toBe("https://buymeabeer.xyz/acme?x=busy");
  });
});
