/**
 * What a shared link and a search engine see: each page's head tags and its content as HTML,
 * the preview pictures at /og/<slug>.png and /og/beer/<chain>/<tx>.png, sitemap.xml and
 * llms.txt. Read-only: it shows what the database holds, and never reads a chain.
 */

import { createHash } from "node:crypto";
import { andList, beerLine, CHAINS, chainNames, isChainKey, isReservedSlug, jarChains, jarCoin, networkInfo, normalizeTxHash, SITE_NAME, SLUG_RE, type ChainKey, type Jar, type Network } from "@tipjar/core";
import { beerCardSvg, defaultCardSvg, jarCardSvg, renderPng, type CardBeer, type CardJar } from "./card.js";
import type { Db } from "./db.js";
import { fetchLogoFile, logoDataUri, ownLogoId, type LogoFetcher } from "./logo.js";
import { beerHtml, homeHtml, jarHtml, newJarHtml, shell, type JarView } from "./pagehtml.js";
import { DEFAULT_DESCRIPTION, headTags, homeJsonLd, jarJsonLd, llmsTxt, robotsTxt, sitemapXml, STATIC_PAGES, type Head, type ListedJar } from "./seo.js";
import { getJar, getLogo, rowToJar, type JarRow } from "./store.js";
import type { PublicTip, TipRow, TipService } from "./tips.js";
import type { VerificationService } from "./verifications.js";
import type { XLinks } from "./xlink.js";

export const META_START = "<!--meta-start-->";
export const META_END = "<!--meta-end-->";

const LOOKUP_MS = 30_000;
const MISS_MS = 5_000;
const LOOKUP_MAX = 500;
const PNG_MS = 5 * 60_000;
const PNG_MAX = 200;
const LISTING_MS = 5 * 60_000;
/** A sitemap may name 50,000 pages. */
const LISTING_MAX = 45_000;
const PAGE_BEERS = 10;
const ROOT = '<div id="root"></div>';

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

/** A jar's card (ShareInfo) and what its page says. */
interface JarInfo extends ShareInfo, JarView {
  jar: Jar;
  updatedAt: string;
  indexable: boolean;
}

export interface ShareService {
  /**
   * index.html with the page's own tags between the meta markers and, unless `bare` (the
   * small window a website button opens), its content inside #root.
   */
  page(path: string, html: string, options?: { bare?: boolean }): Promise<string>;
  /** The preview picture of a jar, or null if there is no such jar. */
  jarPng(slug: string): Promise<Uint8Array<ArrayBuffer> | null>;
  /** The preview picture of one listed beer, or null. */
  beerPng(chain: string, tx: string): Promise<Uint8Array<ArrayBuffer> | null>;
  robotsTxt(): string;
  sitemapXml(): Promise<string>;
  llmsTxt(full?: boolean): Promise<string>;
  defaultPng(): Promise<Uint8Array<ArrayBuffer>>;
}

export interface ShareDeps {
  db: Db;
  tips: TipService;
  verifications: VerificationService;
  xLinks?: XLinks;
  publicUrl: string;
  network: Network;
  /** With publicUrl, the origins whose /logos/ links are read from the database. */
  webOrigins?: string[];
  now?: () => Date;
  fetchLogo?: LogoFetcher;
}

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
  const { db, tips, verifications, publicUrl, network } = deps;
  const now = () => (deps.now ?? (() => new Date()))().getTime();
  const fetchLogo = deps.fetchLogo ?? fetchLogoFile;
  const host = new URL(publicUrl).host;
  // Every page view and picture asks for the jar; an unknown name is remembered only briefly.
  const lookups = cache<JarInfo | null>(LOOKUP_MAX, now, (v) => (v ? LOOKUP_MS : MISS_MS));
  const beers = cache<Beer | null>(LOOKUP_MAX, now, (v) => (v ? LOOKUP_MS : MISS_MS));
  const pngs = cache<Uint8Array<ArrayBuffer>>(PNG_MAX, now, () => PNG_MS);
  const listing = cache<ListedJar[]>(1, now, () => LISTING_MS);
  let fallback: Promise<Uint8Array<ArrayBuffer>> | undefined;

  async function load(slug: string): Promise<JarInfo | null> {
    const row = await getJar(db, slug);
    if (!row) return null;
    const jar = rowToJar(row);
    const chains = jarChains(jar);
    // A jar with a coin takes beers only once its owner is confirmed (tipsAllowed on the API).
    const open = async () => chains.length > 0 && (!jarCoin(jar) || (await verifications.ownership(row)) === "yes");
    const [total, verified, beersOpen, links, plain, burned, feed, owner] = await Promise.all([
      raised(tips, row),
      verifications.publicFor(row),
      open(),
      deps.xLinks?.liveForJars([row]),
      tips.totals(row.id),
      row.burn ? tips.burnTotals(row.id, row.burn.token) : null,
      tips.feed(row.id, null, PAGE_BEERS),
      jarCoin(jar) ? verifications.ownerProof(row) : null,
    ]);
    // The same badges as the jar page: website and GitHub first, then the X account.
    const x = links?.get(String(row.id));
    const badges: JarView["badges"] = [...verified, ...(x ? [{ kind: "x" as const, label: `@${x.handle}`, url: `https://x.com/${x.handle}` }] : [])];
    const ownerX = owner?.proof === "x" ? owner.handle : null;
    const said = beersOpen
      ? `Buy ${jar.name} a beer from $1 on ${andList(chains.map((c) => CHAINS[c].name))}`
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
      jar,
      badges,
      ownerX,
      beersOpen,
      walletsChangedAt: row.wallets_changed_at ? new Date(row.wallets_changed_at).toISOString() : null,
      total: plain,
      burned,
      tips: feed.map(tips.toPublic),
      updatedAt: new Date(row.updated_at).toISOString(),
      // Indexed: a verified badge or at least one listed beer. Anyone can make a jar, scams too.
      indexable: badges.length > 0 || ownerX !== null || feed.length > 0,
    };
  }

  async function info(slug: string): Promise<JarInfo | null> {
    if (!SLUG_RE.test(slug) || isReservedSlug(slug)) return null;
    return lookups(slug, () => load(slug));
  }

  interface Beer {
    tip: PublicTip;
    slug: string;
  }

  /** A listed beer, from the database only: nothing here reads a chain. */
  async function findBeer(chain: string, tx: string): Promise<Beer | null> {
    if (!isChainKey(chain)) return null;
    let hash: string;
    try {
      hash = normalizeTxHash(chain, tx);
    } catch {
      return null;
    }
    return beers(`${chain}:${hash}`, async () => {
      const { rows } = await db.query<TipRow & { jar_slug: string }>(
        "select t.*, j.slug as jar_slug from tips t join jars j on j.id = t.jar_id where t.chain = $1 and t.tx_hash = $2 and t.status = 'confirmed' and not t.removed",
        [chain, hash],
      );
      return rows[0] ? { tip: tips.toPublic(rows[0]), slug: rows[0].jar_slug } : null;
    });
  }

  const headline = (tip: PublicTip, jarName: string) =>
    beerLine({ who: tip.name, jarName, usdCents: tip.usdCents ?? 0, ...(tip.kind === "burn" ? { burnSymbol: tip.burn?.symbol ?? null } : {}) });

  const cardBeer = (tip: PublicTip, i: ShareInfo): Omit<CardBeer, "logo"> => ({
    slug: i.slug,
    jarName: i.name,
    who: tip.name,
    usdCents: tip.usdCents ?? 0,
    ...(tip.kind === "burn" ? { burnSymbol: tip.burn?.symbol ?? null } : {}),
    message: tip.message,
    chainName: networkInfo(tip.chain, network).name,
    symbol: tip.symbol,
  });

  /** The ?v= of a beer's picture: a hidden message gets a new link. */
  const beerDrawn = (tip: PublicTip, i: ShareInfo) => JSON.stringify(["beer", tip.chain, tip.tx, cardBeer(tip, i), i.logoUrl, host]);

  /** Everything drawn on the card: it names the cached picture and the ?v= in the link. */
  const drawn = (i: ShareInfo) => JSON.stringify([i.slug, i.name, i.usdCents, i.count, i.verified, i.logoUrl, host]);
  const version = (i: ShareInfo) => createHash("sha256").update(drawn(i)).digest("hex").slice(0, 10);

  const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 10);

  function jarHead(i: JarInfo, url: string, noindex: boolean): Head {
    const title = `Buy ${i.name} a beer`;
    const image = `${publicUrl}/og/${i.slug}.png?v=${version(i)}`;
    const verifiedLinks = [...i.badges.map((b) => b.url), ...(i.ownerX ? [`https://x.com/${i.ownerX}`] : [])];
    const jsonLd = noindex
      ? undefined
      : jarJsonLd({ publicUrl, url, title, name: i.name, description: i.description, logoUrl: i.logoUrl, verifiedLinks, updatedAt: i.updatedAt });
    return { title, description: i.description, url, image, imageAlt: title, noindex, jsonLd };
  }

  /** The head tags and the content of one path. */
  async function view(path: string): Promise<{ head: Head; main: string | null }> {
    const parts = path.split("/").filter(Boolean);
    const first = (parts[0] ?? "").toLowerCase();
    const generic = { description: DEFAULT_DESCRIPTION, image: `${publicUrl}/og/default.png`, imageAlt: SITE_NAME };
    const hidden = (title: string, at: string) => ({ head: { ...generic, title, url: `${publicUrl}${at}`, noindex: true }, main: null });

    const fixed = first === "index.html" ? "/" : `/${parts.length > 1 ? parts.join("/") : first}`;
    const page = STATIC_PAGES.find((p) => p.path === fixed);
    if (page) {
      const jsonLd = page.path === "/" ? homeJsonLd(publicUrl, network) : undefined;
      const main = page.path === "/" ? homeHtml(network, host) : page.path === "/new" ? newJarHtml(host) : null;
      return { head: { ...generic, title: page.title, description: page.description, url: `${publicUrl}${page.path}`, jsonLd }, main };
    }
    if (first === "mine") return hidden(`My jars | ${SITE_NAME}`, "/mine");
    if (first === "preview") return hidden(`Preview jar | ${SITE_NAME}`, "/preview");

    const second = (parts[1] ?? "").toLowerCase();
    const found = await info(first);
    if (parts.length === 1) {
      if (!found) return hidden(`Jar not found | ${SITE_NAME}`, `/${encodeURIComponent(first)}`);
      return { head: jarHead(found, `${publicUrl}/${found.slug}`, !found.indexable), main: jarHtml(found, network, now()) };
    }
    if (parts.length === 2 && (second === "edit" || second === "share")) {
      // A shared /share link shows the jar's card.
      if (found && second === "share") return { head: { ...jarHead(found, `${publicUrl}/${found.slug}`, true), canonical: `${publicUrl}/${found.slug}/share` }, main: null };
      return hidden(`${second === "edit" ? "Change a jar" : "Share your jar"} | ${SITE_NAME}`, `/${encodeURIComponent(first)}/${second}`);
    }
    if (parts.length === 4 && second === "beer" && found) {
      const beer = await findBeer(parts[2]!.toLowerCase(), parts[3]!);
      // Not a listed beer of this jar: the jar's own tags.
      if (!beer || beer.slug !== found.slug) return { head: jarHead(found, `${publicUrl}/${found.slug}`, true), main: jarHtml(found, network, now()) };
      const { tip } = beer;
      const title = headline(tip, found.name);
      const where = `Paid in ${tip.symbol} on ${networkInfo(tip.chain, network).name}.`;
      const head: Head = {
        title,
        description: tip.message ? `“${tip.message}” ${where}` : `${where} ${found.description}`,
        url: `${publicUrl}/${found.slug}/beer/${tip.chain}/${tip.tx}`,
        image: `${publicUrl}/og/beer/${tip.chain}/${tip.tx}.png?v=${hash(beerDrawn(tip, found))}`,
        imageAlt: title,
        noindex: true,
      };
      return { head, main: beerHtml(tip, title, network) + jarHtml(found, network, now()) };
    }
    return hidden(`Page not found | ${SITE_NAME}`, `/${parts.map(encodeURIComponent).join("/")}`);
  }

  /** The jars search engines may index, newest change first. */
  async function indexableJars(): Promise<ListedJar[]> {
    const { rows } = await db.query<JarRow & { last_beer: Date | null; cents: string | null }>(
      `with beers as (select jar_id, max(confirmed_at) as last_beer, sum(usd_cents) as cents from tips where status = 'confirmed' and not removed group by jar_id),
       badged as (select jar_id from jar_verifications where status = 'verified'
         union select jar_id from x_link_approvals where lapsed_at is null
         union select jar_id from x_approvals where lapsed_at is null)
       select j.*, b.last_beer, b.cents from jars j left join beers b on b.jar_id = j.id
       where b.jar_id is not null or j.id in (select jar_id from badged)
       order by greatest(j.updated_at, coalesce(b.last_beer, j.updated_at)) desc, j.id desc limit $1`,
      [LISTING_MAX],
    );
    const ids = rows.map((r) => r.id);
    const [checks, links] = await Promise.all([verifications.rowsForJars(ids), deps.xLinks?.liveForJars(rows)]);
    const out: ListedJar[] = [];
    for (const row of rows) {
      if (isReservedSlug(row.slug)) continue;
      // A row in the database is not yet a live badge: the same checks as the jar page.
      const [place] = await verifications.publicFor(row, checks.get(String(row.id)) ?? []);
      const x = links?.get(String(row.id));
      let verified = place?.label ?? (x ? `@${x.handle} on X` : null);
      if (!verified && jarCoin(rowToJar(row))) {
        const owner = await verifications.ownerProof(row);
        if (owner?.proof === "x") verified = `@${owner.handle} on X`;
      }
      if (!verified && !row.last_beer) continue;
      const lastmod = Math.max(new Date(row.updated_at).getTime(), row.last_beer ? new Date(row.last_beer).getTime() : 0);
      out.push({ slug: row.slug, name: row.name, lastmod: new Date(lastmod).toISOString(), usdCents: Number(row.cents ?? 0), verified });
    }
    return out;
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
    return paint(jar.logo, (logo) => jarCardSvg({ ...jar, logo }, host));
  }

  async function paint(logo: string | null, svg: (logo: string | null) => string): Promise<Uint8Array<ArrayBuffer>> {
    try {
      return await renderPng(svg(logo));
    } catch (e) {
      if (!logo) throw e;
      return renderPng(svg(null)); // a picture the renderer cannot read
    }
  }

  return {
    async page(path, html, options) {
      // The generic card: link previews need a full address, the page ships a relative one.
      html = html.split('content="/og/default.png"').join(`content="${publicUrl}/og/default.png"`);
      const start = html.indexOf(META_START);
      const end = html.indexOf(META_END, start + META_START.length);
      if (start < 0 || end < 0) return html;
      const { head, main } = await view(path);
      html = `${html.slice(0, start + META_START.length)}\n    ${headTags(head)}\n    ${html.slice(end)}`;
      // A function, so "$&" in a jar's text is not read as a replacement pattern.
      return main && !options?.bare ? html.replace(ROOT, () => `<div id="root">${shell(main, network)}</div>`) : html;
    },
    async jarPng(slug) {
      const found = await info(slug);
      return found ? pngs(drawn(found), () => render(found)) : null;
    },
    async beerPng(chain, tx) {
      const beer = await findBeer(chain, tx);
      const found = beer && (await info(beer.slug));
      if (!beer || !found) return null;
      return pngs(beerDrawn(beer.tip, found), () =>
        oneAtATime(async () => {
          const logo = found.logoUrl ? await logoFor(found.logoUrl) : null;
          return paint(logo, (l) => beerCardSvg({ ...cardBeer(beer.tip, found), logo: l }, host));
        }),
      );
    },
    defaultPng() {
      return (fallback ??= renderPng(defaultCardSvg(host)));
    },
    robotsTxt: () => robotsTxt(publicUrl),
    sitemapXml: async () => sitemapXml(publicUrl, await listing("jars", indexableJars)),
    llmsTxt: async (full) => llmsTxt(publicUrl, network, await listing("jars", indexableJars), full),
  };
}
