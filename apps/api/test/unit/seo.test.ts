import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { faq, jarFileFor, TOKENS, type TipCheck } from "@tipjar/core";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { beerCardSvg } from "../../src/card.js";
import { serveWeb } from "../../src/web.js";
import { evmSigner, jarBody, setup } from "../helpers.js";

const GENERIC = '<title>Buy me a beer</title><meta property="og:image" content="/og/default.png">';
const INDEX = `<!doctype html><head><meta charset="utf-8"><!--meta-start-->${GENERIC}<!--meta-end--></head><body><div id="root"></div></body>`;
const ORIGIN_URL = "https://buymeabeer.xyz";
const hash = (n: number) => `0x${String(n).padStart(64, "0")}`;

let s: Awaited<ReturnType<typeof setup>>;
let app: Hono;

beforeEach(async () => {
  s = await setup();
  const dir = await mkdtemp(join(tmpdir(), "tipjar-seo-"));
  await writeFile(join(dir, "index.html"), INDEX);
  app = new Hono();
  app.route("/", s.app);
  await serveWeb(app, dir, s.share);
});
afterEach(async () => {
  await s.close();
});

async function makeJar(slug = "my-project", over: Record<string, unknown> = {}) {
  const owner = evmSigner();
  const jar = { ...jarBody(slug, owner.address), ...over };
  const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(owner, "create", jar)] });
  expect(res.status).toBe(201);
  await s.verifications.settled();
  return { jar, owner };
}

async function beer(slug: string, to: string, n: number, text: { name?: string; message?: string } = {}) {
  const check: TipCheck = {
    status: "confirmed",
    asset: TOKENS.base.testnet.find((t) => t.symbol === "USDC")!,
    amount: 8_000_000n,
    from: "0x1111111111111111111111111111111111111111",
    to,
    blockTime: new Date(s.clock.now().getTime() - 60_000),
  };
  s.chainTx.set(`base:${hash(n)}`, check);
  const res = await s.call("POST", "/api/tips", { slug, chain: "base", tx: hash(n), ...text });
  expect(res.body.status).toBe("confirmed");
  return res.body.tip.id as string;
}

/** Past the server's caches. */
const later = () => s.clock.advance(6 * 60_000);
const get = async (path: string) => (await app.request(path)).text();
const jsonLd = (html: string) => JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)![1]!)["@graph"] as any[];
const NOINDEX = '<meta name="robots" content="noindex,follow">';
const png = async (path: string) => {
  const res = await app.request(path);
  return { res, bytes: Buffer.from(await res.arrayBuffer()) };
};

describe("which jar pages are indexed", () => {
  it("not a new jar; yes with a confirmed beer; not again when that beer is removed", async () => {
    const { owner } = await makeJar();
    let html = await get("/my-project");
    expect(html).toContain(NOINDEX);
    expect(html).not.toContain("application/ld+json");
    expect(await get("/sitemap.xml")).not.toContain("my-project");

    later();
    const id = await beer("my-project", owner.address, 1);
    html = await get("/my-project");
    expect(html).not.toContain('name="robots"');
    expect(await get("/sitemap.xml")).toContain(`<loc>${ORIGIN_URL}/my-project</loc><lastmod>2026-12-28T12:06:00.000Z</lastmod>`);

    await s.db.query("update tips set removed = true where id = $1", [id]);
    later();
    expect(await get("/my-project")).toContain(NOINDEX);
    expect(await get("/sitemap.xml")).not.toContain("my-project");
  });

  it("yes with a verified website, and only then is the site named as the project's", async () => {
    const { jar } = await makeJar();
    expect(await get("/my-project")).toContain(NOINDEX);
    s.web.set("https://example.org/.well-known/tipjar.json", jarFileFor(jar as any));
    later();
    await s.call("POST", "/api/jars/my-project/verification");
    later();
    const html = await get("/my-project");
    expect(html).not.toContain('name="robots"');
    expect(html).toContain("✓ Verified example.org");
    const about = jsonLd(html).find((n) => n["@type"] === "WebPage").about;
    expect(about.sameAs).toEqual(["https://example.org"]);
    expect(await get("/sitemap.xml")).toContain(`${ORIGIN_URL}/my-project<`);
    expect(await get("/llms.txt")).toContain(`- [My Project](${ORIGIN_URL}/my-project): verified as example.org`);
  });

  it("an unverified jar's links are not sameAs and pass no ranking", async () => {
    const { owner } = await makeJar();
    await beer("my-project", owner.address, 1);
    const html = await get("/my-project");
    expect(jsonLd(html).find((n) => n["@type"] === "WebPage").about.sameAs).toBeUndefined();
    expect(html).toContain('<a href="https://example.org/" target="_blank" rel="noreferrer noopener nofollow ugc">Website</a>');
  });

  it("keeps wallet, edit, preview, share and unknown pages out, with a canonical address each", async () => {
    const { owner } = await makeJar();
    await beer("my-project", owner.address, 1);
    for (const [path, canonical] of [
      ["/mine", "/mine"],
      ["/preview?evm=0x1", "/preview"],
      ["/My-Project/edit", "/my-project/edit"],
      ["/my-project/share", "/my-project/share"],
      ["/nobody", "/nobody"],
      ["/a/b/c", "/a/b/c"],
    ] as const) {
      const html = await get(path);
      expect(html, path).toContain(NOINDEX);
      expect(html, path).toContain(`<link rel="canonical" href="${ORIGIN_URL}${canonical}">`);
    }
    expect(await get("/MY-PROJECT/?x=1")).toContain(`<link rel="canonical" href="${ORIGIN_URL}/my-project">`);
  });
});

describe("content in the HTML", () => {
  it("home: the text, the questions and matching structured data", async () => {
    const html = await get("/");
    expect(html).toContain('<div id="root"><div class="shell">');
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN_URL}/">`);
    expect(html).toContain("<h1>Buy me a beer</h1>");
    expect(html).toContain("No fee is taken from a beer.");
    expect(html).not.toContain('name="robots"');
    const graph = jsonLd(html);
    expect(graph.map((n) => n["@type"])).toEqual(["Organization", "WebSite", "WebApplication", "FAQPage"]);
    expect(graph[0].sameAs).toEqual(["https://github.com/uptokendev/tipjar"]);
    const questions = graph[3].mainEntity.map((q: any) => q.name);
    expect(questions).toEqual(faq("testnet").map((f) => f.q));
    for (const q of faq("testnet")) expect(html).toContain(`<h3>${q.q.replace("&", "&amp;")}</h3>`);
    expect(await get("/index.html")).toContain(`<link rel="canonical" href="${ORIGIN_URL}/">`);
    expect(await get("/new")).toContain("<h1>Make your own jar</h1>");
  });

  it("jar: name, description, chains, wallets, totals and the latest beers", async () => {
    const { owner } = await makeJar();
    await beer("my-project", owner.address, 1, { name: "Ann", message: "Great work" });
    const html = await get("/my-project");
    for (const part of ["<h1>Buy My Project a beer</h1>", "Makes things.", "Takes beers on Ethereum Sepolia", "$8", "from 1 beer", "<strong>Ann</strong> bought a beer", "Great work", owner.address])
      expect(html, part).toContain(part.replace("Ethereum Sepolia", "Sepolia and Base Sepolia"));
    expect(await get("/my-project?embed=1")).toContain('<div id="root"></div>');
  });

  it("escapes hostile names and messages in HTML, JSON-LD and llms.txt", async () => {
    const name = `</script><img src=x>"$&' [a](b)`;
    const { owner } = await makeJar("my-project", { name, description: "<!--<script>\nx</script>" });
    await beer("my-project", owner.address, 1, { name: "<i>x</i>", message: "</script><b>hi $1" });
    for (const path of ["/my-project", `/my-project/beer/base/${hash(1)}`]) {
      const html = await get(path);
      expect(html, path).not.toContain("<img src=x>");
      expect(html, path).not.toContain("<b>hi");
      expect(html, path).not.toContain("<i>x</i>");
      expect(html, path).not.toContain("<!--<script>");
      expect(html, path).toContain("&lt;/script&gt;&lt;img src=x&gt;&quot;$&amp;&#39;");
      expect(html.match(/<\/script>/g)?.length ?? 0, path).toBe(path === "/my-project" ? 1 : 0);
    }
    const about = jsonLd(await get("/my-project")).find((n) => n["@type"] === "WebPage").about;
    expect(about.name).toBe(name);
    const llms = await get("/llms.txt");
    expect(llms).toContain("\\[a\\]\\(b\\)");
    expect(llms).not.toContain("<img");
  });
});

describe("robots, sitemap, llms.txt", () => {
  it("serves them as files, not as the app", async () => {
    const robots = await app.request("/robots.txt");
    expect(robots.headers.get("content-type")).toContain("text/plain");
    const text = await robots.text();
    for (const bot of ["*", "GPTBot", "OAI-SearchBot", "ClaudeBot", "PerplexityBot", "Google-Extended"]) expect(text).toContain(`User-agent: ${bot}\n`);
    expect(text).toContain("Disallow: /api/\n");
    expect(text).toContain("Allow: /api/jars/\n");
    expect(text).toContain(`Sitemap: ${ORIGIN_URL}/sitemap.xml`);

    const sitemap = await app.request("/sitemap.xml");
    expect(sitemap.headers.get("content-type")).toContain("application/xml");
    const xml = await sitemap.text();
    expect(xml).toContain(`<loc>${ORIGIN_URL}/</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN_URL}/new</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN_URL}/privacy</loc>`);

    const llms = await get("/llms.txt");
    expect(llms.startsWith("# Buy me a beer\n\n> ")).toBe(true);
    expect(llms).toContain("https://github.com/uptokendev/tipjar");
    expect(llms).not.toContain("## Jars");
    expect(await get("/llms-full.txt")).toContain("### Is there a fee?");
    expect((await app.request("/api/jars/nobody")).headers.get("x-robots-tag")).toBe("noindex");
  });
});

describe("one beer", () => {
  it("has its own page, out of search, with its own card", async () => {
    const { owner } = await makeJar();
    await beer("my-project", owner.address, 1, { name: "Ann", message: "Great work" });
    const html = await get(`/My-Project/beer/BASE/${hash(1)}`);
    expect(html).toContain("<title>Ann bought My Project an $8 beer</title>");
    expect(html).toContain(NOINDEX);
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN_URL}/my-project/beer/base/${hash(1)}">`);
    expect(html).toMatch(new RegExp(`<meta property="og:image" content="${ORIGIN_URL}/og/beer/base/${hash(1)}\\.png\\?v=[0-9a-f]{10}">`));
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('<div class="card shadow beer-receipt"><h2>Ann bought My Project an $8 beer</h2>');

    const { res, bytes } = await png(`/og/beer/base/${hash(1)}.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(bytes.equals((await png("/og/my-project.png")).bytes)).toBe(false);
  });

  it("shows no hidden text, and nothing once removed", async () => {
    const { owner } = await makeJar();
    const id = await beer("my-project", owner.address, 1, { name: "Ann", message: "Great work" });
    const url = `/my-project/beer/base/${hash(1)}`;
    const image = (html: string) => /og\/beer\/base\/0x0+1\.png\?v=([0-9a-f]{10})/.exec(html)?.[1];
    const before = image(await get(url));
    await s.db.query("update tips set hidden = true where id = $1", [id]);
    later();
    const hidden = await get(url);
    expect(hidden).toContain("<title>Someone bought My Project an $8 beer</title>");
    expect(hidden).not.toContain("Great work");
    expect(image(hidden)).not.toBe(before);

    await s.db.query("update tips set removed = true where id = $1", [id]);
    later();
    expect(await get(url)).toContain("<title>Buy My Project a beer</title>");
    expect((await png(`/og/beer/base/${hash(1)}.png`)).res.status).toBe(404);
  });

  it("answers anything else with the jar's tags and the generic card, without reading a chain", async () => {
    const { owner } = await makeJar();
    await makeJar("other-jar");
    await beer("my-project", owner.address, 1);
    const pending = await s.call("POST", "/api/tips", { slug: "my-project", chain: "base", tx: hash(2) });
    expect(pending.body.status).toBe("pending");
    s.clock.advance(60_000);
    const reads = s.checks.length;
    for (const [path, slug] of [
      [`/my-project/beer/base/${hash(2)}`, "my-project"],
      [`/my-project/beer/base/${hash(9)}`, "my-project"],
      [`/my-project/beer/nochain/${hash(1)}`, "my-project"],
      ["/my-project/beer/base/junk", "my-project"],
      [`/other-jar/beer/base/${hash(1)}`, "other-jar"],
    ] as const) {
      const html = await get(path);
      expect(html, path).toContain(`<link rel="canonical" href="${ORIGIN_URL}/${slug}">`);
      expect(html, path).toContain(`/og/${slug}.png?v=`);
      expect(html, path).toContain(NOINDEX);
      expect(html, path).not.toContain("beer-receipt");
    }
    const generic = (await png("/og/default.png")).bytes;
    for (const path of [`/og/beer/base/${hash(2)}.png`, `/og/beer/base/${hash(9)}.png`, `/og/beer/nochain/${hash(1)}.png`, "/og/beer/base/junk.png", `/og/beer/base/${hash(1)}`]) {
      const { res, bytes } = await png(path);
      expect(res.status, path).toBe(404);
      expect(bytes.equals(generic), path).toBe(true);
    }
    expect(s.checks.length).toBe(reads);
  });

  it("shortens a long name, never the amount", () => {
    const card = beerCardSvg({ slug: "long-one", jarName: "The Extraordinarily Long Named Community Project Of Everything", logo: null, who: "A supporter with a long name ok", usdCents: 800_000, message: null, chainName: "Base", symbol: "USDC" }, "x.y");
    expect(card).toContain("$8,000\u00a0beer");
    expect(card).toContain("…");
  });

  it("says what a Buy & burn did, and keeps long text inside the card", () => {
    const card = beerCardSvg({ slug: "w".repeat(40), jarName: "W".repeat(60), logo: null, who: "M".repeat(32), usdCents: 500, burnSymbol: "BEER", message: "m".repeat(140), chainName: "Robinhood Chain", symbol: "ETH" }, "buymeabeer.xyz");
    expect(card).toContain("ETH on Robinhood Chain");
    expect(card).toContain("…");
    expect(beerCardSvg({ slug: "a-jar", jarName: "Acme", logo: null, who: null, usdCents: 500, burnSymbol: null, message: null, chainName: "Base", symbol: "ETH" }, "x.y")).toContain("Someone burned $5");
  });
});
