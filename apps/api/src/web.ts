/**
 * Serves the built web app (apps/web/dist) from the API, so one service on one origin runs
 * the whole site. Files under /assets/ have content hashes in their names and are cached for
 * a year; everything else is revalidated. Any other page path gets index.html (the app
 * routes in the browser). Pages may not be framed: the jar page asks wallets to sign.
 * With `share`, each page gets its own head tags and its content (link previews and most
 * crawlers do not run the app, so they must be in the HTML), and the site gets robots.txt,
 * sitemap.xml and llms.txt.
 */

import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { Hono } from "hono";
import type { ShareService } from "./share.js";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
};

const PAGE_HEADERS = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

export async function serveWeb(app: Hono, dir: string, share?: ShareService) {
  const root = resolve(dir);
  const index = await readFile(join(root, "index.html"), "utf8");

  const page = async (path: string, bare: boolean) => {
    let html = index;
    try {
      if (share) html = await share.page(path, index, { bare });
    } catch (e) {
      console.error("link preview tags", e); // the page itself must still load
    }
    return new Response(html, { headers: { ...PAGE_HEADERS, "content-type": TYPES[".html"]!, "cache-control": "no-cache" } });
  };

  if (share) {
    const text = (body: string, type: string) => new Response(body, { headers: { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "public, max-age=300" } });
    app.get("/robots.txt", () => text(share.robotsTxt(), TYPES[".txt"]!));
    app.get("/sitemap.xml", async () => text(await share.sitemapXml(), "application/xml; charset=utf-8"));
    app.get("/llms.txt", async () => text(await share.llmsTxt(), TYPES[".txt"]!));
    app.get("/llms-full.txt", async () => text(await share.llmsTxt(true), TYPES[".txt"]!));
  }

  app.get("*", async (c) => {
    const path = c.req.path;
    if (path.startsWith("/api/") || path.startsWith("/badge/") || path.startsWith("/og/") || path.startsWith("/logos/")) return c.json({ error: "Not found" }, 404);
    let rel: string;
    try {
      rel = decodeURIComponent(path);
    } catch {
      return c.json({ error: "Not found" }, 404);
    }
    const file = resolve(root, `.${rel}`);
    // Never outside the web folder.
    if (file !== root && !file.startsWith(root + sep)) return c.json({ error: "Not found" }, 404);
    const type = TYPES[extname(file).toLowerCase()];
    if (file !== root && type && type !== TYPES[".html"]) {
      const info = await stat(file).catch(() => null);
      if (info?.isFile()) {
        const hashed = rel.startsWith("/assets/");
        return new Response(await readFile(file), {
          headers: {
            "content-type": type,
            "x-content-type-options": "nosniff",
            "cache-control": hashed ? "public, max-age=31536000, immutable" : "public, max-age=300",
          },
        });
      }
      // A missing file is a 404, not the app: a broken script tag should fail loudly.
      if (extname(file)) return c.json({ error: "Not found" }, 404);
    }
    return page(rel, c.req.query("embed") !== undefined);
  });
}
