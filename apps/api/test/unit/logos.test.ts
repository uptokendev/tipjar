import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJar } from "@tipjar/core";
import { Hono } from "hono";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FetchedFile } from "../../src/safefetch.js";
import { deleteUnusedLogos } from "../../src/store.js";
import { serveWeb } from "../../src/web.js";
import { evmSigner, jarBody, ORIGIN, setup } from "../helpers.js";

const SITE = "https://buymeabeer.xyz";
const DAY = 86_400_000;

let s: Awaited<ReturnType<typeof setup>>;
let fetched: string[];
beforeEach(async () => {
  fetched = [];
  s = await setup({ fetchLogo: async (url): Promise<FetchedFile> => (fetched.push(url), { status: 404, body: "", url }) });
});
afterEach(async () => {
  await s.close();
});

const picture = (color = "#0000ff", width = 40, height = 30) => sharp({ create: { width, height, channels: 3, background: color } });
const png = (color?: string) => picture(color).png().toBuffer();

async function upload(bytes: Buffer, headers: Record<string, string> = {}) {
  const res = await s.app.request("/api/logos", { method: "POST", headers: { origin: ORIGIN, "content-type": "image/png", ...headers }, body: new Uint8Array(bytes) });
  return { status: res.status, body: (await res.json()) as { id: string; url: string; error?: string } };
}
const count = async () => (await s.db.query<{ n: number }>("select count(*)::int as n from logos")).rows[0]!.n;
const used = async (id: string) => (await s.db.query<{ used: boolean }>("select used from logos where id = $1", [id])).rows[0]?.used;

async function createJar(logoUrl: string | undefined, slug = "my-project") {
  const owner = evmSigner();
  const jar = { ...jarBody(slug, owner.address), logoUrl };
  const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(owner, "create", jar)] });
  await s.verifications.settled();
  return { res, jar, owner };
}

async function editJar(made: Awaited<ReturnType<typeof createJar>>, logoUrl: string | undefined) {
  const jar = { ...made.jar, logoUrl };
  const res = await s.call("PUT", `/api/jars/${jar.slug}`, { jar, proofs: [await s.prove(made.owner, "edit", jar)] });
  await s.verifications.settled();
  return res;
}

describe("upload a logo", () => {
  it("takes PNG, JPEG and WebP and stores a 256x256 PNG without metadata", async () => {
    const files = [
      await png("#ff0000"),
      await picture("#00ff00").jpeg().withExif({ IFD0: { Copyright: "secret-owner" } }).toBuffer(),
      await picture("#0000ff", 900, 300).webp().toBuffer(),
    ];
    for (const file of files) {
      const res = await upload(file, { "content-type": "text/plain" }); // never trusted
      expect(res.status).toBe(201);
      expect(res.body.id).toMatch(/^[0-9a-f]{64}$/);
      expect(res.body.url).toBe(`${SITE}/logos/${res.body.id}.png`);
      const got = await s.app.request(`/logos/${res.body.id}.png`);
      const bytes = Buffer.from(await got.arrayBuffer());
      expect(bytes.subarray(12, 16).toString()).toBe("IHDR");
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([256, 256]);
      expect((await sharp(bytes).metadata()).exif).toBeUndefined();
      expect(bytes.includes("secret-owner")).toBe(false);
    }
    expect(await count()).toBe(3);
  });

  it("gives the same picture the same id", async () => {
    const file = await png();
    const a = await upload(file);
    const b = await upload(file);
    expect(b.body.id).toBe(a.body.id);
    expect(await count()).toBe(1);
  });

  it("drops anything hidden after the picture", async () => {
    const res = await upload(Buffer.concat([await png(), Buffer.from("<script>alert(1)</script>")]));
    expect(res.status).toBe(201);
    const bytes = Buffer.from(await (await s.app.request(`/logos/${res.body.id}.png`)).arrayBuffer());
    expect(bytes.includes("<script>")).toBe(false);
  });

  it("refuses other formats by their first bytes, whatever they claim to be", async () => {
    const gif = await picture().gif().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    const html = Buffer.from("<!doctype html><script>alert(1)</script>");
    const polyglot = Buffer.concat([Buffer.from("<html><body>"), await png()]);
    for (const file of [gif, svg, html, polyglot, Buffer.alloc(0)]) expect((await upload(file)).status).toBe(415);
    const broken = await upload((await png()).subarray(0, 30));
    expect(broken.status).toBe(400);
    expect(broken.body.error).toBe("That image could not be read");
    expect(await count()).toBe(0);
  });

  it("refuses a file over 2 MB and a picture with too many pixels", async () => {
    const big = Buffer.concat([await png(), Buffer.alloc(2 * 1024 * 1024)]);
    expect((await upload(big)).status).toBe(413);
    expect((await upload(big, { "content-length": String(big.length) })).status).toBe(413);
    const bomb = await picture("#000000", 7000, 7000).png().toBuffer(); // a small file, 49 megapixels
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const res = await upload(bomb);
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("too many pixels");
    expect(await count()).toBe(0);
  });

  it("takes uploads from this site only, and only so many", async () => {
    const file = await png();
    expect((await upload(file, { origin: "https://evil.example" })).status).toBe(403);
    const none = await s.app.request("/api/logos", { method: "POST", body: new Uint8Array(file) });
    expect(none.status).toBe(403);
    for (let i = 0; i < 20; i++) expect((await upload(file)).status).toBe(201);
    expect((await upload(file)).status).toBe(429);
    s.clock.advance(10 * 60_000);
    expect((await upload(file)).status).toBe(201);
  });

  it("keeps the small body cap on the other routes", async () => {
    expect((await s.call("POST", "/api/jars", { pad: "x".repeat(40_000) })).status).toBe(413);
  });
});

describe("serving a logo", () => {
  it("sends the PNG with long cache headers, and 404 for one it does not have", async () => {
    const { body } = await upload(await png());
    const res = await s.app.request(`/logos/${body.id}.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    for (const path of [`/logos/${"0".repeat(64)}.png`, "/logos/nope.png"]) expect((await s.app.request(path)).status).toBe(404);
  });

  it("is not swallowed by the web app", async () => {
    const { body } = await upload(await png());
    const dir = await mkdtemp(join(tmpdir(), "tipjar-logo-"));
    await writeFile(join(dir, "index.html"), "<!doctype html>app");
    const app = new Hono();
    app.route("/", s.app);
    await serveWeb(app, dir, s.share);
    expect((await app.request(`/logos/${body.id}.png`)).headers.get("content-type")).toBe("image/png");
    for (const path of [`/logos/${"0".repeat(64)}.png`, "/logos/nope.png", "/logos/x"]) expect((await app.request(path)).status, path).toBe(404);
  });
});

describe("a jar with an uploaded logo", () => {
  it("marks the logo used on create and on edit, and frees a replaced one", async () => {
    const first = (await upload(await png("#ff0000"))).body;
    const second = (await upload(await png("#00ff00"))).body;
    expect(await used(first.id)).toBe(false);
    const made = await createJar(first.url);
    expect(made.res.status).toBe(201);
    expect(made.res.body.logoUrl).toBe(first.url);
    expect(await used(first.id)).toBe(true);

    expect((await editJar(made, second.url)).status).toBe(200);
    expect(await used(second.id)).toBe(true);
    expect(await used(first.id)).toBe(false);

    expect((await editJar(made, undefined)).status).toBe(200);
    expect(await used(second.id)).toBe(false);
  });

  it("keeps a logo another jar still uses", async () => {
    const logo = (await upload(await png())).body;
    const a = await createJar(logo.url, "jar-a");
    await createJar(logo.url, "jar-b");
    await editJar(a, undefined);
    expect(await used(logo.id)).toBe(true);
    expect(await deleteUnusedLogos(s.db, new Date(s.clock.now().getTime() + 2 * DAY))).toBe(0);
  });

  it("refuses a logo link to this site that names nothing here", async () => {
    for (const url of [`${SITE}/logos/${"a".repeat(64)}.png`, `${SITE}/logos/nope.png`]) {
      const { res } = await createJar(url);
      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Upload it again");
    }
    expect((await s.call("GET", "/api/jars/my-project")).status).toBe(404);
    const made = await createJar(undefined);
    expect((await editJar(made, `${SITE}/logos/${"a".repeat(64)}.png`)).status).toBe(400);
  });

  it("still takes an outside link", async () => {
    const { res } = await createJar("https://example.org/logos/me.png");
    expect(res.status).toBe(201);
  });

  it("accepts the http link of a copy run on this machine, and no other http link", async () => {
    const local = await setup({ config: { publicUrl: "http://localhost:5173" } });
    try {
      const file = await png();
      const up = await local.app.request("/api/logos", { method: "POST", headers: { origin: ORIGIN }, body: new Uint8Array(file) });
      const { url } = (await up.json()) as { url: string };
      const owner = evmSigner();
      const jar = { ...jarBody("my-project", owner.address), logoUrl: url };
      const res = await local.call("POST", "/api/jars", { jar, proofs: [await local.prove(owner, "create", jar)] });
      expect(res.status).toBe(201);
    } finally {
      await local.close();
    }
    for (const logoUrl of ["http://example.org/logo.png", `http://example.org/logos/${"a".repeat(64)}.png`]) {
      expect(() => parseJar({ ...jarBody("other-jar", evmSigner().address), logoUrl })).toThrow("https://");
    }
  });

  it("deletes only logos older than a day that no jar uses", async () => {
    const unused = (await upload(await png("#ff0000"))).body;
    const kept = (await upload(await png("#00ff00"))).body;
    await createJar(kept.url);
    const t = s.clock.now().getTime();
    expect(await deleteUnusedLogos(s.db, new Date(t + DAY - 1000))).toBe(0);
    s.clock.advance(DAY - 1000);
    const fresh = (await upload(await png("#0000ff"))).body;
    expect(await deleteUnusedLogos(s.db, new Date(t + DAY + 1000))).toBe(1);
    expect((await s.app.request(`/logos/${unused.id}.png`)).status).toBe(404);
    for (const logo of [kept, fresh]) expect((await s.app.request(`/logos/${logo.id}.png`)).status).toBe(200);
  });

  it("draws it on the link card from the database, without the network", async () => {
    const logo = (await upload(await png("#0000ff"))).body;
    await createJar(logo.url);
    const res = await s.app.request("/og/my-project.png");
    const card = Buffer.from(await res.arrayBuffer());
    expect(res.status).toBe(200);
    expect(fetched).toEqual([]);
    // The logo box shows the logo's blue.
    const { data, info } = await sharp(card).raw().toBuffer({ resolveWithObject: true });
    const blue = Array.from({ length: info.height }, (_, y) => y).find((y) => data[(y * info.width + 108) * info.channels + 2]! > 240 && data[(y * info.width + 108) * info.channels]! < 20);
    expect(blue).toBeGreaterThan(40);
  });
});
