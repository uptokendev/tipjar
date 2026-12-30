/**
 * What a shared jar link shows: the meta tags X, Discord and Telegram read from the page,
 * and the preview picture at /og/<slug>.png. Read-only: it shows totals, never changes them.
 */

import { createHash } from "node:crypto";
import { CHAINS, isReservedSlug, jarChains, jarCoin, SLUG_RE } from "@tipjar/core";
import { defaultCardSvg, jarCardSvg, renderPng, type CardJar } from "./card.js";
import type { Db } from "./db.js";
import { fetchLogoFile, logoDataUri, ownLogoId, type LogoFetcher } from "./logo.js";
import { getJar, getLogo, rowToJar, type JarRow } from "./store.js";
import type { TipService } from "./tips.js";
import type { VerificationService } from "./verifications.js";
import type { XLinks } from "./xlink.js";

export const META_START = "<!--meta-start-->";
export const META_END = "<!--meta-end-->";

const LOOKUP_MS = 30_000;
const MISS_MS = 5_000;
const LOOKUP_MAX = 500;
const PNG_MS = 5 * 60_000;
const PNG_MAX = 200;

/** What a jar has received, as the badge and the card show it. A burn-only jar counts its burns. */
export async function raised(tips: TipService, row: JarRow): Promise<{ usdCents: number; count: number }> {
  return row.burn?.tipsOff ? tips.burnTotals(row.id, row.burn.token) : tips.totals(row.id);
}

export interface ShareInfo {
  slug: string;
  name: string;
  description: string;
  usdCents: number;
  count: number;
  verified: string | null;
  logoUrl: string | null;
}

export interface ShareService {
  /** index.html with the jar's own tags between the meta markers, for /<slug> and /<slug>/share. */
  page(path: string, html: string): Promise<string>;
  /** The preview picture of a jar, or null if there is no such jar. */
  jarPng(slug: string): Promise<Uint8Array<ArrayBuffer> | null>;
  defaultPng(): Promise<Uint8Array<ArrayBuffer>>;
}

export interface ShareDeps {
  db: Db;
  tips: TipService;
  verifications: VerificationService;
  xLinks?: XLinks;
  publicUrl: string;
  /** With publicUrl, the origins whose /logos/ links are read from the database. */
  webOrigins?: string[];
  now?: () => Date;
  fetchLogo?: LogoFetcher;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? ""));

/** A small LRU whose entries live as long as `lifetime(value)` says. A failure is not kept. */
function cache<T>(max: number, now: () => number, lifetime: (value: T) => number) {
  const entries = new Map<string, { until: number; value: Promise<T> }>();
  return (key: string, make: () => Promise<T>): Promise<T> => {
    const hit = entries.get(key);
    entries.delete(key);
    if (hit && hit.until > now()) {
      entries.set(key, hit); // most recently used last
      return hit.value;
    }
    const value = make();
    const entry = { until: Infinity, value }; // while it loads, everyone waits for the same one
    entries.set(key, entry);
    if (entries.size > max) entries.delete(entries.keys().next().value!);
    value.then(
      (v) => (entry.until = now() + lifetime(v)),
      () => {
        if (entries.get(key) === entry) entries.delete(key);
      },
    );
    return value;
  };
}

export function createShare(deps: ShareDeps): ShareService {
  const { db, tips, verifications, publicUrl } = deps;
  const now = () => (deps.now ?? (() => new Date()))().getTime();
  const fetchLogo = deps.fetchLogo ?? fetchLogoFile;
  const host = new URL(publicUrl).host;
  // Every page view and picture asks for the jar; an unknown name is remembered only briefly.
  const lookups = cache<ShareInfo | null>(LOOKUP_MAX, now, (v) => (v ? LOOKUP_MS : MISS_MS));
  const pngs = cache<Uint8Array<ArrayBuffer>>(PNG_MAX, now, () => PNG_MS);
  let fallback: Promise<Uint8Array<ArrayBuffer>> | undefined;

  async function load(slug: string): Promise<ShareInfo | null> {
    const row = await getJar(db, slug);
    if (!row) return null;
    const jar = rowToJar(row);
    const chains = jarChains(jar);
    // A jar with a coin takes beers only once its owner is confirmed (tipsAllowed on the API).
    const beers = async () => chains.length > 0 && (!jarCoin(jar) || (await verifications.ownership(row)) === "yes");
    const [total, verified, beersOpen, links] = await Promise.all([raised(tips, row), verifications.publicFor(row), beers(), deps.xLinks?.liveForJars([row])]);
    // The same badges as the jar page: website and GitHub first, then the X account.
    const x = links?.get(String(row.id));
    const said = beersOpen
      ? `Buy ${jar.name} a beer from $1 on ${list(chains.map((c) => CHAINS[c].name))}`
      : jar.burn
        ? `Buy & burn ${jar.name}'s token on ${CHAINS[jar.burn.chain].name}`
        : `Beers for ${jar.name} open once the owner of its coin is confirmed`;
    return {
      slug: row.slug,
      name: jar.name,
      description: jar.description ?? said,
      usdCents: total.usdCents,
      count: total.count,
      verified: verified[0]?.label ?? (x ? `@${x.handle} on X` : null),
      logoUrl: jar.logoUrl ?? null,
    };
  }

  async function info(slug: string): Promise<ShareInfo | null> {
    if (!SLUG_RE.test(slug) || isReservedSlug(slug)) return null;
    return lookups(slug, () => load(slug));
  }

  /** Everything drawn on the card: it names the cached picture and the ?v= in the link. */
  const drawn = (i: ShareInfo) => JSON.stringify([i.slug, i.name, i.usdCents, i.count, i.verified, i.logoUrl, host]);
  const version = (i: ShareInfo) => createHash("sha256").update(drawn(i)).digest("hex").slice(0, 10);

  function tags(i: ShareInfo): string {
    const title = `Buy ${i.name} a beer`;
    const url = `${publicUrl}/${i.slug}`;
    const image = `${publicUrl}/og/${i.slug}.png?v=${version(i)}`;
    const meta = (attr: "name" | "property", key: string, value: string) => `<meta ${attr}="${key}" content="${esc(value)}">`;
    return [
      `<title>${esc(title)}</title>`,
      meta("name", "description", i.description),
      meta("property", "og:type", "website"),
      meta("property", "og:site_name", "Buy me a beer"),
      meta("property", "og:title", title),
      meta("property", "og:description", i.description),
      meta("property", "og:url", url),
      meta("property", "og:image", image),
      meta("property", "og:image:width", "1200"),
      meta("property", "og:image:height", "630"),
      meta("property", "og:image:alt", title),
      meta("name", "twitter:card", "summary_large_image"),
      meta("name", "twitter:title", title),
      meta("name", "twitter:description", i.description),
      meta("name", "twitter:image", image),
    ].join("\n    ");
  }

  // Drawing a card takes most of a second of CPU and a logo download: two at a time, the rest wait.
  let drawing = 0;
  const waiting: (() => void)[] = [];
  async function oneAtATime<T>(job: () => Promise<T>): Promise<T> {
    if (drawing >= 2) await new Promise<void>((go) => waiting.push(go)); // the slot is handed over
    else drawing++;
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else drawing--;
    }
  }

  async function render(card: ShareInfo): Promise<Uint8Array<ArrayBuffer>> {
    return oneAtATime(() => draw(card));
  }

  /** An uploaded logo straight from the database; an outside one over the network. */
  async function logoFor(url: string): Promise<string | null> {
    const id = ownLogoId(url, [publicUrl, ...(deps.webOrigins ?? [])]);
    if (id === null) return logoDataUri(url, fetchLogo);
    const png = id ? await getLogo(db, id) : null;
    return png ? `data:image/png;base64,${png.toString("base64")}` : null;
  }

  async function draw(card: ShareInfo): Promise<Uint8Array<ArrayBuffer>> {
    const jar: CardJar = { ...card, logo: card.logoUrl ? await logoFor(card.logoUrl) : null };
    try {
      return await renderPng(jarCardSvg(jar, host));
    } catch (e) {
      if (!jar.logo) throw e;
      return renderPng(jarCardSvg({ ...jar, logo: null }, host)); // a picture the renderer cannot read
    }
  }

  return {
    async page(path, html) {
      // The generic card: link previews need a full address, the page ships a relative one.
      html = html.split('content="/og/default.png"').join(`content="${publicUrl}/og/default.png"`);
      const match = /^\/([^/]+)(?:\/share)?\/?$/.exec(path);
      const start = html.indexOf(META_START);
      const end = html.indexOf(META_END, start + META_START.length);
      if (!match || start < 0 || end < 0) return html;
      const found = await info(match[1]!.toLowerCase());
      if (!found) return html;
      return `${html.slice(0, start + META_START.length)}\n    ${tags(found)}\n    ${html.slice(end)}`;
    },
    async jarPng(slug) {
      const found = await info(slug);
      return found ? pngs(drawn(found), () => render(found)) : null;
    },
    defaultPng() {
      return (fallback ??= renderPng(defaultCardSvg(host)));
    },
  };
}
