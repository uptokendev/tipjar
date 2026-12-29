import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serveWeb } from "../../src/web.js";
import { ORIGIN, setup } from "../helpers.js";

describe("RPC for the browser", () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    s = await setup();
  });
  afterEach(async () => {
    await s.close();
  });
  const rpc = (chain: string, body: unknown) => s.call("POST", `/api/rpc/${chain}`, body);

  it("passes the page's read and send calls on to the chain's RPC", async () => {
    const res = await rpc("base", { jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: ["0x1111111111111111111111111111111111111111", "latest"] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ jsonrpc: "2.0", id: 1, result: "0x2a" });
    expect(s.rpcForwarded[0]!.url).toBe("https://sepolia.base.org");
    await rpc("solana", [{ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash" }, { jsonrpc: "2.0", id: 2, method: "getSignatureStatuses", params: [["x"]] }]);
    expect(s.rpcForwarded[1]!.url).toBe("https://api.devnet.solana.com");
  });

  it("refuses other methods, unknown networks, big batches and non JSON-RPC", async () => {
    for (const [chain, body, status] of [
      ["base", { jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [] }, 400],
      ["base", { jsonrpc: "2.0", id: 1, method: "debug_traceTransaction", params: [] }, 400],
      ["solana", { jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: [] }, 400],
      ["solana", { jsonrpc: "2.0", id: 1, method: "eth_call" }, 400],
      ["mars", { jsonrpc: "2.0", id: 1, method: "eth_call" }, 404],
      ["base", Array.from({ length: 11 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "eth_chainId" })), 400],
      ["base", { id: 1, method: "eth_chainId" }, 400],
    ] as const) {
      const res = await rpc(chain, body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(status);
      expect(res.body.error.message).toBeTruthy();
    }
    expect(s.rpcForwarded).toHaveLength(0);
  });

  it("limits each visitor", async () => {
    let last = 0;
    for (let i = 0; i < 301; i++) last = (await rpc("base", { jsonrpc: "2.0", id: 1, method: "eth_chainId" })).status;
    expect(last).toBe(429);
  });
});

describe("serving the web app", () => {
  let app: Hono;
  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), "tipjar-web-"));
    await mkdir(join(dir, "assets"));
    await writeFile(join(dir, "index.html"), "<!doctype html><title>Tip Jar</title>");
    await writeFile(join(dir, "assets", "app-abc123.js"), "console.log(1)");
    await writeFile(join(dir, "embed.js"), "/* embed */");
    await writeFile(join(dir, "..", "secret.txt"), "no");
    app = new Hono();
    app.get("/api/jars/:slug", (c) => c.json({ ok: true }));
    await serveWeb(app, dir);
  });
  const get = (path: string) => app.request(path);

  it("serves files with the right cache, and the app for page paths", async () => {
    const asset = await get("/assets/app-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(asset.headers.get("content-type")).toContain("javascript");
    expect((await get("/embed.js")).headers.get("cache-control")).toBe("public, max-age=300");
    for (const path of ["/", "/acme", "/acme/edit", "/new"]) {
      const page = await get(path);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<title>Tip Jar</title>");
      expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(page.headers.get("cache-control")).toBe("no-cache");
    }
  });

  it("keeps API routes first, 404s missing files and never leaves the folder", async () => {
    expect(await (await get("/api/jars/acme")).json()).toEqual({ ok: true });
    expect((await get("/api/nothing")).status).toBe(404);
    expect((await get("/assets/missing.js")).status).toBe(404);
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt"]) {
      const res = await get(path);
      expect(await res.text(), path).not.toBe("no");
    }
  });
});

void ORIGIN;
