import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jarFileFor, TOKENS, type TipCheck } from "@tipjar/core";
import { Hono } from "hono";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drawable, jarCardSvg, totalsLine } from "../../src/card.js";
import { loadConfig } from "../../src/config.js";
import { logoDataUri } from "../../src/logo.js";
import { safeFetch, type FetchedFile } from "../../src/safefetch.js";
import { serveWeb } from "../../src/web.js";
import { evmSigner, jarBody, setup } from "../helpers.js";

const LOGO = "https://example.org/logo.webp";
const GENERIC = '<title>Buy me a beer</title><meta property="og:image" content="/og/default.png">';
const INDEX = `<!doctype html><head><meta charset="utf-8"><!--meta-start-->${GENERIC}<!--meta-end--></head><body></body>`;
const HASH = `0x${"7".padStart(64, "0")}`;

let s: Awaited<ReturnType<typeof setup>>;
let logo: () => Promise<FetchedFile>;
let logoAsked: string[];
beforeEach(async () => {
  logoAsked = [];
  logo = async () => ({ status: 404, body: "", url: LOGO });
  s = await setup({ fetchLogo: (url) => (logoAsked.push(url), logo()) });
});
afterEach(async () => {
  await s.close();
});

async function makeJar(over: Record<string, unknown> = {}, slug = "my-project") {
  const owner = evmSigner();
  const jar = { ...jarBody(slug, owner.address), ...over };
  const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(owner, "create", jar)] });
  expect(res.status).toBe(201);
  await s.verifications.settled();
  return { jar, owner };
}

async function tip(to: string, amount: bigint) {
  const check: TipCheck = {
    status: "confirmed",
    asset: TOKENS.base.testnet.find((t) => t.symbol === "USDC")!,
    amount,
    from: "0x1111111111111111111111111111111111111111",
    to,
    blockTime: new Date(s.clock.now().getTime() - 60_000),
  };
  s.chainTx.set(`base:${HASH}`, check);
  const res = await s.call("POST", "/api/tips", { slug: "my-project", chain: "base", tx: HASH });
  expect(res.body.status).toBe("confirmed");
}

async function web(html = INDEX) {
  const dir = await mkdtemp(join(tmpdir(), "tipjar-share-"));
  await writeFile(join(dir, "index.html"), html);
  const app = new Hono();
  app.route("/", s.app);
  await serveWeb(app, dir, s.share);
  return app;
}

const png = async (path: string) => {
  const res = await s.app.request(path);
  const bytes = Buffer.from(await res.arrayBuffer());
  return { res, bytes };
};
const expectCard = (bytes: Buffer) => {
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
};

describe("link preview tags", () => {
  it("gives a jar page its own title and picture, with every value escaped", async () => {
    await makeJar({ name: `<script>"Ann's" & co`, description: 'Beer "$&" <b>' });
    const app = await web();
    for (const path of ["/my-project", "/my-project/share", "/My-Project/"]) {
      const res = await app.request(path);
      const html = await res.text();
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(html).toContain("<title>Buy &lt;script&gt;&quot;Ann&#39;s&quot; &amp; co a beer</title>");
      expect(html).not.toContain("<script>");
      expect(html).not.toContain("<b>");
      expect(html).toContain('<meta name="description" content="Beer &quot;$&amp;&quot; &lt;b&gt;">');
      expect(html).toContain('<meta property="og:url" content="https://buymeabeer.xyz/my-project">');
      expect(html).toMatch(/<meta property="og:image" content="https:\/\/buymeabeer\.xyz\/og\/my-project\.png\?v=[0-9a-f]{10}">/);
      expect(html).toMatch(/<meta name="twitter:image" content="https:\/\/buymeabeer\.xyz\/og\/my-project\.png\?v=[0-9a-f]{10}">/);
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
      expect(html).not.toContain(GENERIC);
      expect(html).toContain('<meta charset="utf-8"><!--meta-start-->');
      expect(html).toContain("<!--meta-end--></head>");
    }
  });

  it("writes a description when the jar has none, and a new ?v= when the total changes", async () => {
    const { owner } = await makeJar({ description: undefined });
    const app = await web();
    const before = await (await app.request("/my-project")).text();
    expect(before).toContain('content="Buy My Project a beer from $1 on Ethereum and Base"');
    await tip(owner.address, 5_000_000n);
    s.clock.advance(31_000);
    const after = await (await app.request("/my-project")).text();
    const version = (html: string) => /\?v=([0-9a-f]{10})/.exec(html)![1];
    expect(version(after)).not.toBe(version(before));
  });

  it("a coin jar whose owner is not confirmed is not described as taking beers", async () => {
    const token = "0x532f27101965dd16442E59d40670FaF5eBB142E4";
    await makeJar({ description: undefined, burn: { chain: "base", token } });
    await makeJar({ description: undefined, burn: { chain: "base", token } }, "coin-only");
    await s.db.query("update jars set coin = burn, burn = null where slug = 'coin-only'");
    const burnPage = await s.share.page("/my-project", INDEX);
    expect(burnPage).toContain('content="Buy &amp; burn My Project');
    expect(burnPage).toContain("token on Base");
    expect(burnPage).not.toContain("a beer from $1");
    const coinPage = await s.share.page("/coin-only", INDEX);
    expect(coinPage).toContain("Beers for My Project open once the owner of its coin is confirmed");
  });

  it("keeps the generic card for pages that are not a jar, and touches nothing without markers", async () => {
    await makeJar();
    const app = await web();
    for (const path of ["/", "/nobody", "/new", "/my-project/edit"]) {
      const html = await (await app.request(path)).text();
      expect(html, path).toContain('<meta property="og:image" content="https://buymeabeer.xyz/og/default.png">');
      expect(html, path).not.toContain("My Project");
    }
    expect(await (await app.request("/og")).text()).toContain('content="https://buymeabeer.xyz/og/default.png"');
    const plain = await web("<!doctype html><title>Plain</title>");
    expect(await (await plain.request("/my-project")).text()).toBe("<!doctype html><title>Plain</title>");
  });

  it("leaves the API, the badge and the pictures to their own routes", async () => {
    await makeJar();
    const app = await web();
    expect((await app.request("/api/jars/my-project")).headers.get("content-type")).toContain("json");
    expect((await app.request("/badge/my-project.svg")).headers.get("content-type")).toContain("svg");
    expect((await app.request("/og/my-project.png")).headers.get("content-type")).toBe("image/png");
    expect((await app.request("/og/a/b")).status).toBe(404);
  });

  it("uses PUBLIC_URL, else the first web origin", () => {
    expect(loadConfig({ WEB_ORIGINS: "http://localhost:5173,http://127.0.0.1:5173" }).publicUrl).toBe("http://localhost:5173");
    expect(loadConfig({ PUBLIC_URL: "https://buymeabeer.xyz/" }).publicUrl).toBe("https://buymeabeer.xyz");
  });
});

describe("link preview picture", () => {
  it("draws a 1200x630 PNG for a jar and the generic one, with cache headers", async () => {
    await makeJar();
    for (const path of ["/og/my-project.png", "/og/default.png"]) {
      const { res, bytes } = await png(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
      expectCard(bytes);
    }
  });

  it("answers 404 with the generic card for a name that is not a jar", async () => {
    const generic = (await png("/og/default.png")).bytes;
    for (const path of ["/og/nobody.png", "/og/admin.png", "/og/nobody", "/og/a.png"]) {
      const { res, bytes } = await png(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("cache-control")).toBe("public, max-age=60");
      expect(bytes.equals(generic)).toBe(true);
    }
  });

  it("draws the logo, WebP too, and reads it once", async () => {
    const webp = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#0000ff" } }).webp().toBuffer();
    logo = async () => ({ status: 200, body: "", url: LOGO, bytes: webp, contentType: "image/webp" });
    await makeJar({ logoUrl: LOGO });
    const first = (await png("/og/my-project.png")).bytes;
    expectCard(first);
    await png("/og/my-project.png");
    expect(logoAsked).toEqual([LOGO]);
    // The middle of the logo box is the logo's blue.
    const { data, info } = await sharp(first).raw().toBuffer({ resolveWithObject: true });
    const top = Array.from({ length: info.height }, (_, y) => y).find((y) => data[(y * info.width + 108) * info.channels + 2]! > 240 && data[(y * info.width + 108) * info.channels]! < 20);
    expect(top).toBeGreaterThan(40);
  });

  it("falls back to initials when the logo cannot be used", async () => {
    await makeJar({ logoUrl: "https://127.0.0.1/logo.png" });
    const refused = await s.app.request("/og/my-project.png");
    expect(refused.status).toBe(200);
    // The real reader refuses a private address before any connection is made.
    await expect(safeFetch("https://127.0.0.1/logo.png", { binary: true })).rejects.toThrow("not a public address");
    expect(await logoDataUri("https://127.0.0.1/logo.png", (url) => safeFetch(url, { binary: true }))).toBeNull();

    const file = (bytes: Buffer, contentType: string): Promise<FetchedFile> => Promise.resolve({ status: 200, body: "", url: LOGO, bytes, contentType });
    const small = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).png().toBuffer();
    const huge = await sharp({ create: { width: 5000, height: 5000, channels: 3, background: "red" } }).png().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    expect(await logoDataUri(LOGO, () => file(small, "image/png; charset=binary"))).toMatch(/^data:image\/png;base64,/);
    expect(await logoDataUri(LOGO, () => file(small, "text/html"))).toBeNull();
    expect(await logoDataUri(LOGO, () => file(svg, "image/png"))).toBeNull();
    expect(await logoDataUri(LOGO, () => file(huge, "image/png"))).toBeNull();
    expect(await logoDataUri(LOGO, () => file(small.subarray(0, 20), "image/png"))).toBeNull();
    expect(await logoDataUri(LOGO, () => Promise.reject(new Error("timeout")))).toBeNull();
  });

  it("limits each visitor", async () => {
    let last = 0;
    for (let i = 0; i < 241; i++) last = (await s.app.request("/og/default.png")).status;
    expect(last).toBe(429);
  });

  it("shows the verified domain and the total", async () => {
    const { jar, owner } = await makeJar();
    s.web.set("https://example.org/.well-known/tipjar.json", jarFileFor(jar as any));
    s.clock.advance(31_000);
    await s.call("POST", "/api/jars/my-project/verification");
    await tip(owner.address, 1_284_000_000n);
    expect(totalsLine(128_400, 312)).toBe("$1,284 from 312 beers");
    expect(totalsLine(500, 1)).toBe("$5 from 1 beer");
    expect(totalsLine(0, 0)).toBe("Be the first to buy one");
    expectCard((await png("/og/my-project.png")).bytes);
  });

  it("keeps any name drawable", () => {
    expect(drawable("Acme 🚀 Tools\u202e\u0007", "acme")).toBe("Acme Tools");
    expect(drawable("Zoë & Ωmega © Жар", "z")).toBe("Zoë & Ωmega © Жар");
    expect(drawable("啤酒", "pijiu")).toBe("pijiu");
    expect(drawable("🍺🍺", "cheers")).toBe("cheers");
    const card = jarCardSvg({ slug: "w".repeat(40), name: "W".repeat(60), usdCents: 0, count: 0, verified: `${"long-".repeat(20)}.example`, logo: null }, "buymeabeer.xyz");
    expect(card).toContain("Be the first to buy one");
  });
});
