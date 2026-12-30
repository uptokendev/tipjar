import { centsToUnits, findAsset, nativeAsset, type TipCheck } from "@tipjar/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

const HASH = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const TIPPER = "0x1111111111111111111111111111111111111111";
const usdc = findAsset("base", "testnet", "usdc")!;

async function makeJar(slug = "my-project", signer: Signer = owner) {
  const jar = jarBody(slug, signer.kind === "evm" ? signer.address : undefined, signer.kind === "solana" ? signer.address : undefined);
  const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(signer, "create", jar)] });
  expect(res.status).toBe(201);
  return jar;
}

const confirmed = (over: Partial<Extract<TipCheck, { status: "confirmed" }>> = {}): TipCheck => ({
  status: "confirmed",
  asset: usdc,
  amount: 5_000_000n,
  from: TIPPER,
  to: owner.address,
  blockTime: s.clock.now(),
  ...over,
});

const claim = (body: Record<string, unknown>) => s.call("POST", "/api/tips", { slug: "my-project", chain: "base", ...body });

describe("record a tip", () => {
  it("a claim waits for the chain, then counts with its name and message", async () => {
    await makeJar();
    const first = await claim({ tx: HASH(1), name: "Ana", message: "Thanks for the docs" });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ status: "pending", reason: "Not on chain yet" });
    expect(s.checks).toEqual([`base:${HASH(1)}:${owner.address}`]); // checked against the jar wallet

    s.chainTx.set(`base:${HASH(1)}`, confirmed());
    s.clock.advance(5_000);
    const again = await claim({ tx: HASH(1).toUpperCase().replace("0X", "0x") });
    expect(again.body.status).toBe("confirmed");
    expect(again.body.tip).toMatchObject({ usdCents: 500, symbol: "USDC", name: "Ana", message: "Thanks for the docs", from: TIPPER });

    const feed = await s.call("GET", "/api/jars/my-project/tips");
    expect(feed.body.total).toEqual({ usdCents: 500, count: 1 });
    expect(feed.body.tips).toHaveLength(1);
    expect(feed.body.tips[0].txUrl).toBe(`https://sepolia.basescan.org/tx/${HASH(1)}`);
  });

  it("a second claim with other text while the tip is open blanks both: nobody can put words on someone's tip", async () => {
    await makeJar();
    await claim({ tx: HASH(2), name: "Ana", message: "first" });
    const copy = await claim({ tx: HASH(2), name: "Bot", message: "spam from someone else" });
    expect(copy.body.tip).toMatchObject({ name: null, message: null });
    s.chainTx.set(`base:${HASH(2)}`, confirmed());
    s.clock.advance(5_000);
    const res = await claim({ tx: HASH(2), name: "Ana", message: "first" }); // too late to restore
    expect(res.body).toMatchObject({ status: "confirmed", tip: { name: null, message: null, usdCents: 500 } });
  });

  it("the page following its own claim (no text) does not blank it", async () => {
    await makeJar();
    await claim({ tx: HASH(56), message: "mine" });
    await claim({ tx: HASH(56) });
    await claim({ tx: HASH(56), message: "mine" });
    s.chainTx.set(`base:${HASH(56)}`, confirmed());
    s.clock.advance(5_000);
    expect((await claim({ tx: HASH(56) })).body.tip.message).toBe("mine");
  });

  it("text brought after the grace window is ignored", async () => {
    await makeJar();
    await claim({ tx: HASH(57), message: "mine" });
    s.chainTx.set(`base:${HASH(57)}`, confirmed());
    s.clock.advance(5_000);
    await claim({ tx: HASH(57) });
    s.clock.advance(3 * 60_000);
    expect((await claim({ tx: HASH(57), message: "late spam" })).body.tip.message).toBe("mine");
  });

  it("drops the text of a claim made long after the transaction was mined", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(3)}`, confirmed({ blockTime: new Date(s.clock.now().getTime() - 10 * 60_000) }));
    const res = await claim({ tx: HASH(3), name: "Copycat", message: "my words on your tip" });
    expect(res.body.status).toBe("confirmed");
    expect(res.body.tip).toMatchObject({ usdCents: 500, name: null, message: null });
  });

  it("keeps the text when the claim came before the block", async () => {
    await makeJar();
    await claim({ tx: HASH(4), message: "sent from the page" });
    s.clock.advance(30_000);
    s.chainTx.set(`base:${HASH(4)}`, confirmed({ blockTime: new Date(s.clock.now().getTime() - 20_000) }));
    const res = await claim({ tx: HASH(4) });
    expect(res.body.tip.message).toBe("sent from the page");
  });

  it("refuses transfers older than 24 hours", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(5)}`, confirmed({ blockTime: new Date(s.clock.now().getTime() - 25 * 3600_000) }));
    const res = await claim({ tx: HASH(5) });
    expect(res.body).toMatchObject({ status: "rejected", reason: "Only tips from the last 24 hours can be recorded" });
    expect((await s.call("GET", "/api/jars/my-project/tips")).body.total.count).toBe(0);
  });

  it("passes on what the chain says is wrong", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(6)}`, { status: "rejected", reason: "This transaction is not a beer for this jar" });
    const res = await claim({ tx: HASH(6) });
    expect(res.body).toMatchObject({ status: "rejected", reason: "This transaction is not a beer for this jar" });
    // Rejected for good: a later claim does not read the chain again.
    s.chainTx.set(`base:${HASH(6)}`, confirmed());
    s.clock.advance(5_000);
    expect((await claim({ tx: HASH(6) })).body.status).toBe("rejected");
  });

  it("prices native coins with the oracle: $1 counts, 90 cents does not", async () => {
    await makeJar();
    const eth = nativeAsset("base");
    const price = { price: s.price.ETH!, expo: -8, publishTime: 0 };
    s.chainTx.set(`base:${HASH(7)}`, confirmed({ asset: eth, amount: centsToUnits(100n, eth, price) }));
    s.chainTx.set(`base:${HASH(8)}`, confirmed({ asset: eth, amount: centsToUnits(90n, eth, price) }));
    expect((await claim({ tx: HASH(7) })).body.tip.usdCents).toBe(100);
    expect((await claim({ tx: HASH(8) })).body).toMatchObject({ status: "rejected", reason: "Below the $1 minimum" });
  });

  it("allows 5% for the price to move between sending and checking", async () => {
    await makeJar();
    const eth = nativeAsset("base");
    s.chainTx.set(`base:${HASH(9)}`, confirmed({ asset: eth, amount: centsToUnits(100n, eth, { price: s.price.ETH!, expo: -8, publishTime: 0 }) }));
    s.price.ETH = (s.price.ETH! * 96n) / 100n; // ETH fell 4% meanwhile
    const res = await claim({ tx: HASH(9) });
    expect(res.body.status).toBe("confirmed");
    expect(res.body.tip.usdCents).toBe(96);
  });

  it("a stablecoin tip below $1 does not count", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(10)}`, confirmed({ amount: 999_999n }));
    expect((await claim({ tx: HASH(10) })).body.reason).toBe("Below the $1 minimum");
  });

  it("our own RPC or price trouble never rejects a tip within a day", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(50)}`, () => {
      throw new Error("rpc down");
    });
    await claim({ tx: HASH(50) });
    for (let i = 0; i < 12; i++) {
      s.clock.advance(10 * 60_000);
      await s.tips.recheckPending();
    }
    expect((await s.call("GET", `/api/jars/my-project/tips/base/${HASH(50)}`)).body.status).toBe("pending"); // 2 hours in
    s.chainTx.set(`base:${HASH(50)}`, confirmed({ blockTime: new Date(s.clock.now().getTime() - 2 * 3600_000) }));
    s.clock.advance(10 * 60_000);
    await s.tips.recheckPending();
    expect((await s.call("GET", `/api/jars/my-project/tips/base/${HASH(50)}`)).body.status).toBe("confirmed");
  });

  it("waits longer between reads of a claim each time (10 s, 20 s, 40 s ...)", async () => {
    await makeJar();
    await claim({ tx: HASH(51) }); // read 1
    s.clock.advance(10_000);
    await s.tips.recheckPending(); // read 2 (due after 10 s)
    s.clock.advance(15_000);
    await s.tips.recheckPending(); // not due: next read 20 s after the last
    s.clock.advance(6_000);
    await s.tips.recheckPending(); // read 3
    expect(s.checks.filter((c) => c.includes(HASH(51)))).toHaveLength(3);
  });

  it("a transfer above $10,000 is not a tip (an exchange withdrawal, say)", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(52)}`, confirmed({ amount: 50_000_000_000n }));
    expect((await claim({ tx: HASH(52) })).body).toMatchObject({ status: "rejected", reason: "Above the $10,000 limit for one tip" });
  });

  it("refuses new claims when too many are waiting", async () => {
    await makeJar();
    const jarId = (await s.db.query<{ id: string }>("select id from jars where slug = 'my-project'")).rows[0]!.id;
    await s.db.query(
      `insert into tips (jar_id, chain, tx_hash, status, to_address, received_at, pending_since, next_check_at)
       select $1, 'base', '0x' || lpad(to_hex(g), 64, '0'), 'pending', $2, $3, $3, $3 from generate_series(1000, 1199) g`,
      [jarId, owner.address, s.clock.now()],
    );
    const res = await claim({ tx: HASH(53) });
    expect(res.status).toBe(503);
  });

  it("the page follows a claim with GET, which has its own budget", async () => {
    await makeJar();
    await claim({ tx: HASH(54) });
    s.chainTx.set(`base:${HASH(54)}`, confirmed());
    s.clock.advance(5_000);
    const res = await s.call("GET", `/api/jars/my-project/tips/base/${HASH(54)}`);
    expect(res.body.status).toBe("confirmed");
    expect((await s.call("GET", `/api/jars/my-project/tips/base/${HASH(55)}`)).status).toBe(404);
  });

  it("keeps waiting when there is no price or the chain cannot be read", async () => {
    await makeJar();
    s.price.ETH = null;
    s.chainTx.set(`base:${HASH(11)}`, confirmed({ asset: nativeAsset("base"), amount: 10n ** 18n }));
    expect((await claim({ tx: HASH(11) })).body).toMatchObject({ status: "pending", reason: "No price right now" });
    s.chainTx.set(`base:${HASH(12)}`, () => {
      throw new Error("rpc down");
    });
    expect((await claim({ tx: HASH(12) })).body).toMatchObject({ status: "pending", reason: "Could not read the chain right now" });
  });

  it("the background pass confirms claims of closed tabs and gives up after an hour", async () => {
    await makeJar();
    await claim({ tx: HASH(13), message: "closed the tab" });
    await claim({ tx: HASH(14) });
    s.chainTx.set(`base:${HASH(13)}`, confirmed({ blockTime: new Date(s.clock.now().getTime() + 5_000) }));
    s.clock.advance(15_000);
    expect(await s.tips.recheckPending()).toBe(2);
    const feed = (await s.call("GET", "/api/jars/my-project/tips")).body;
    expect(feed.tips.map((t: { message: string }) => t.message)).toEqual(["closed the tab"]);

    s.clock.advance(61 * 60_000);
    await s.tips.recheckPending();
    const row = (await s.db.query<{ status: string; reason: string }>("select status, reason from tips where tx_hash = $1", [HASH(14)])).rows[0]!;
    expect(row).toEqual({ status: "rejected", reason: "Not confirmed on chain within an hour" });
    // The tipper's page (or anyone) claiming it again reopens it, and it confirms.
    s.chainTx.set(`base:${HASH(14)}`, confirmed());
    expect((await claim({ tx: HASH(14) })).body.status).toBe("confirmed");
  });

  it("does not read the chain more than once per 3 seconds per claim", async () => {
    await makeJar();
    await claim({ tx: HASH(15) });
    await claim({ tx: HASH(15) });
    await claim({ tx: HASH(15) });
    expect(s.checks).toHaveLength(1);
  });

  it("a transaction counts on one jar only", async () => {
    await makeJar("first-jar");
    await makeJar("second-jar"); // same owner wallet on both
    s.chainTx.set(`base:${HASH(16)}`, confirmed());
    expect((await claim({ slug: "first-jar", tx: HASH(16) })).body.status).toBe("confirmed");
    expect((await claim({ slug: "second-jar", tx: HASH(16) })).body).toMatchObject({ status: "rejected", reason: "This transaction is already recorded on a jar" });
  });

  it("checks the input", async () => {
    await makeJar();
    expect((await claim({ chain: "solana", tx: HASH(17) })).body.error).toBe("This jar does not take tips on that network");
    expect((await claim({ chain: "dogechain", tx: HASH(17) })).status).toBe(400);
    expect((await claim({ tx: "0x1234" })).body.error).toBe("That is not a transaction hash");
    expect((await claim({ tx: HASH(17), message: "visit scam.xyz now" })).body.error).toBe("Links are not allowed in the message");
    expect((await claim({ tx: HASH(17), message: "x".repeat(141) })).body.error).toBe("The message can be at most 140 characters");
    expect((await claim({ slug: "nobody-here", tx: HASH(17) })).status).toBe(404);
    expect((await s.call("POST", "/api/tips", { slug: "my-project", chain: "base", tx: HASH(17) }, { origin: "https://evil.example" })).status).toBe(403);
    expect(s.checks).toEqual([]);
  });

  it("Solana jars take base58 signatures", async () => {
    const sol = solanaSigner();
    await makeJar("sol-jar", sol);
    const sig = "5".repeat(88);
    const res = await s.call("POST", "/api/tips", { slug: "sol-jar", chain: "solana", tx: sig });
    expect(res.body.status).toBe("pending");
    expect(s.checks).toEqual([`solana:${sig}:${sol.address}`]);
    expect((await s.call("POST", "/api/tips", { slug: "sol-jar", chain: "solana", tx: HASH(1) })).status).toBe(400);
  });

  it("the feed pages backwards", async () => {
    await makeJar();
    for (let i = 20; i < 25; i++) {
      s.chainTx.set(`base:${HASH(i)}`, confirmed());
      await claim({ tx: HASH(i) });
    }
    const p1 = (await s.call("GET", "/api/jars/my-project/tips?limit=2")).body;
    expect(p1.tips.map((t: { tx: string }) => t.tx)).toEqual([HASH(24), HASH(23)]);
    const p2 = (await s.call("GET", `/api/jars/my-project/tips?limit=2&before=${p1.next}`)).body;
    expect(p2.tips.map((t: { tx: string }) => t.tx)).toEqual([HASH(22), HASH(21)]);
    expect(p1.total).toEqual({ usdCents: 2500, count: 5 });
    const p3 = (await s.call("GET", `/api/jars/my-project/tips?limit=2&before=${p2.next}`)).body;
    expect(p3.next).toBeNull();
  });
});

describe("hide a tip message", () => {
  async function tipWithMessage(n: number, message: string) {
    s.chainTx.set(`base:${HASH(n)}`, confirmed());
    const res = await claim({ tx: HASH(n), name: "Troll", message });
    return res.body.tip.id as string;
  }

  it("the jar's wallet hides and shows a message", async () => {
    await makeJar();
    const id = await tipWithMessage(30, "rude words");
    const proof = await s.prove(owner, "hide", { slug: "my-project", tipId: id });
    expect(proof.message).toContain(`hide the message of tip #${id} on the tip jar "my-project"`);
    const res = await s.call("POST", `/api/jars/my-project/tips/${id}/visibility`, { state: "hidden", proof });
    expect(res.status).toBe(200);
    expect(res.body.tip).toMatchObject({ hidden: true, message: null, name: null, usdCents: 500 });
    expect((await s.call("GET", "/api/jars/my-project/tips")).body.tips[0].message).toBeNull();

    const show = await s.prove(owner, "show", { slug: "my-project", tipId: id });
    const back = await s.call("POST", `/api/jars/my-project/tips/${id}/visibility`, { state: "visible", proof: show });
    expect(back.body.tip.message).toBe("rude words");
  });

  it("a stranger cannot get a message to sign", async () => {
    await makeJar();
    const id = await tipWithMessage(31, "fine");
    const ch = await s.call("POST", "/api/challenges", { kind: "evm", address: evmSigner().address, action: "hide", slug: "my-project", tipId: id });
    expect(ch.status).toBe(403);
  });

  it("a signature for one tip cannot hide another, or be used twice", async () => {
    await makeJar();
    const a = await tipWithMessage(32, "a");
    const b = await tipWithMessage(33, "b");
    const proofA = await s.prove(owner, "hide", { slug: "my-project", tipId: a });
    expect((await s.call("POST", `/api/jars/my-project/tips/${b}/visibility`, { state: "hidden", proof: proofA })).body.error).toBe("This signature is for another tip. Sign again.");
    // A "hide" signature cannot show it again either.
    expect((await s.call("POST", `/api/jars/my-project/tips/${a}/visibility`, { state: "visible", proof: proofA })).status).toBe(400);
    expect((await s.call("POST", `/api/jars/my-project/tips/${a}/visibility`, { state: "hidden", proof: proofA })).status).toBe(200);
    expect((await s.call("POST", `/api/jars/my-project/tips/${a}/visibility`, { state: "hidden", proof: proofA })).status).toBe(409);
  });

  it("a hide signature cannot change the jar", async () => {
    const jar = await makeJar();
    const id = await tipWithMessage(34, "x");
    const proof = await s.prove(owner, "hide", { slug: "my-project", tipId: id });
    const res = await s.call("PUT", "/api/jars/my-project", { jar: { ...jar, name: "Hijacked" }, proofs: [proof] });
    expect(res.status).toBe(400);
  });

  it("a wallet removed from the jar can no longer hide", async () => {
    const jar = await makeJar();
    const id = await tipWithMessage(35, "x");
    const proof = await s.prove(owner, "hide", { slug: "my-project", tipId: id });
    const sol = solanaSigner();
    const next = jarBody("my-project", undefined, sol.address);
    const edit = await s.call("PUT", "/api/jars/my-project", { jar: { ...jar, wallets: next.wallets }, proofs: [await s.prove(owner, "edit", next), await s.prove(sol, "edit", next)] });
    expect(edit.status).toBe(200);
    expect((await s.call("POST", `/api/jars/my-project/tips/${id}/visibility`, { state: "hidden", proof })).status).toBe(403);
  });
});

describe("remove a tip", () => {
  it("takes it off the list and the total; showing it again puts it back", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(60)}`, confirmed());
    s.chainTx.set(`base:${HASH(61)}`, confirmed({ amount: 2_000_000n }));
    const id = (await claim({ tx: HASH(60) })).body.tip.id;
    await claim({ tx: HASH(61) });
    const proof = await s.prove(owner, "remove", { slug: "my-project", tipId: id });
    expect(proof.message).toContain(`remove tip #${id} from the list and the total`);
    expect((await s.call("POST", `/api/jars/my-project/tips/${id}/visibility`, { state: "removed", proof })).body.tip.removed).toBe(true);
    let feed = (await s.call("GET", "/api/jars/my-project/tips")).body;
    expect(feed.total).toEqual({ usdCents: 200, count: 1 });
    expect(feed.tips.map((t: { tx: string }) => t.tx)).toEqual([HASH(61)]);
    expect((await s.call("GET", "/api/jars/my-project/tips?include=removed")).body.tips).toHaveLength(2);
    const show = await s.prove(owner, "show", { slug: "my-project", tipId: id });
    await s.call("POST", `/api/jars/my-project/tips/${id}/visibility`, { state: "visible", proof: show });
    feed = (await s.call("GET", "/api/jars/my-project/tips")).body;
    expect(feed.total).toEqual({ usdCents: 700, count: 2 });
  });

  it("a removed tip shows no name or message to anyone, and removing keeps a hidden message hidden", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(63)}`, confirmed());
    s.chainTx.set(`base:${HASH(64)}`, confirmed());
    const abusive = (await claim({ tx: HASH(63), name: "Troll", message: "abuse" })).body.tip.id;
    const hiddenFirst = (await claim({ tx: HASH(64), name: "Troll", message: "more abuse" })).body.tip.id;
    const set = async (id: string, state: string, action: "hide" | "show" | "remove") =>
      (await s.call("POST", `/api/jars/my-project/tips/${id}/visibility`, { state, proof: await s.prove(owner, action, { slug: "my-project", tipId: id }) })).body.tip;
    const listed = async () => (await s.call("GET", "/api/jars/my-project/tips?include=removed")).body.tips as { id: string; name: string | null; message: string | null; hidden: boolean; removed: boolean }[];

    // Removed straight away: no text in the answer, the public list or the claim status.
    expect(await set(abusive, "removed", "remove")).toMatchObject({ removed: true, hidden: false, name: null, message: null });
    expect((await listed()).find((t) => t.id === abusive)).toMatchObject({ removed: true, name: null, message: null });
    expect((await s.call("GET", `/api/jars/my-project/tips/base/${HASH(63)}`)).body.tip).toMatchObject({ name: null, message: null });
    expect(JSON.stringify((await claim({ tx: HASH(63), name: "Troll", message: "abuse" })).body)).not.toContain("abuse");

    // Hidden, then removed: it stays hidden, and comes back hidden.
    await set(hiddenFirst, "hidden", "hide");
    expect(await set(hiddenFirst, "removed", "remove")).toMatchObject({ removed: true, hidden: true, message: null });
    expect(JSON.stringify(await listed())).not.toContain("abuse");
    expect(await set(hiddenFirst, "hidden", "hide")).toMatchObject({ removed: false, hidden: true, message: null });
    expect((await s.call("GET", "/api/jars/my-project/tips")).body.tips.find((t: { id: string }) => t.id === hiddenFirst)).toMatchObject({ hidden: true, message: null, name: null });

    // Only an explicit "show" brings the text back.
    expect(await set(abusive, "visible", "show")).toMatchObject({ removed: false, hidden: false, message: "abuse", name: "Troll" });
  });

  it("a hide signature cannot remove", async () => {
    await makeJar();
    s.chainTx.set(`base:${HASH(62)}`, confirmed());
    const id = (await claim({ tx: HASH(62) })).body.tip.id;
    const proof = await s.prove(owner, "hide", { slug: "my-project", tipId: id });
    expect((await s.call("POST", `/api/jars/my-project/tips/${id}/visibility`, { state: "removed", proof })).status).toBe(400);
  });
});

describe("badge", () => {
  it("shows the total, and a plain badge for unknown jars", async () => {
    await makeJar();
    let res = await s.app.request("/badge/my-project.svg");
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(await res.text()).toContain(">buy one<");
    s.chainTx.set(`base:${HASH(40)}`, confirmed({ amount: 1_250_000_000n }));
    await claim({ tx: HASH(40) });
    res = await s.app.request("/badge/my-project.svg");
    expect(await res.text()).toContain(">$1.2k from 1<");
    const missing = await s.app.request("/badge/nobody.svg");
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("not found");
  });
});
