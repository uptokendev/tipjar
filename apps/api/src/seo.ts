/**
 * What search engines and AI tools read: the head tags of each page, the structured data
 * (schema.org JSON-LD), robots.txt, sitemap.xml and llms.txt. Everything here is text built
 * from values passed in; share.ts reads the database.
 */

import { chainCoins, faq, FEE_NOTE, HOW_IT_WORKS, OPEN_SOURCE_NOTE, SITE_MAKER, SITE_NAME, SITE_REPO_URL, siteLead, type Network } from "@tipjar/core";

export const DEFAULT_DESCRIPTION =
  "Buy a project a beer from $1 on Solana, BNB Chain, Robinhood Chain, Ethereum, Base or Arbitrum. It goes straight to the project's wallet.";

/**
 * Pages of the site that are not a jar and may be indexed. They are listed in sitemap.xml and
 * llms.txt. A new one (say /privacy, once the web app has it) is one more entry here.
 */
export const STATIC_PAGES: { path: string; title: string; description: string }[] = [
  { path: "/", title: "Buy me a beer: open source crypto tip jars", description: DEFAULT_DESCRIPTION },
  {
    path: "/new",
    title: "Make your own jar | Buy me a beer",
    description: "Make a tip jar for your project: a name, the wallets that receive beers and one free signature per wallet. No account and no fee.",
  },
  {
    path: "/privacy",
    title: "Privacy | Buy me a beer",
    description: "What Buy me a beer counts about visits, with and without your yes, how long it is kept, and how to change your choice.",
  },
];

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export interface Head {
  title: string;
  description: string;
  /** The canonical address: no query, the jar name in lowercase. */
  url: string;
  /** Only where it is not `url`: /share shows the jar's card but is its own page. */
  canonical?: string;
  image: string;
  imageAlt: string;
  /** "noindex,follow" for pages that stay out of search. */
  noindex?: boolean;
  jsonLd?: object;
}

/** Inside <script>, "<" must never appear: "</script>" in a jar name would end the block. */
export const jsonForScript = (value: object) =>
  JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

export function headTags(h: Head): string {
  const meta = (attr: "name" | "property", key: string, value: string) => `<meta ${attr}="${key}" content="${escapeHtml(value)}">`;
  return [
    `<title>${escapeHtml(h.title)}</title>`,
    meta("name", "description", h.description),
    ...(h.noindex ? [meta("name", "robots", "noindex,follow")] : []),
    `<link rel="canonical" href="${escapeHtml(h.canonical ?? h.url)}">`,
    meta("property", "og:type", "website"),
    meta("property", "og:site_name", SITE_NAME),
    meta("property", "og:title", h.title),
    meta("property", "og:description", h.description),
    meta("property", "og:url", h.url),
    meta("property", "og:image", h.image),
    meta("property", "og:image:width", "1200"),
    meta("property", "og:image:height", "630"),
    meta("property", "og:image:alt", h.imageAlt),
    meta("name", "twitter:card", "summary_large_image"),
    meta("name", "twitter:title", h.title),
    meta("name", "twitter:description", h.description),
    meta("name", "twitter:image", h.image),
    ...(h.jsonLd ? [`<script type="application/ld+json">${jsonForScript(h.jsonLd)}</script>`] : []),
  ].join("\n    ");
}

const orgId = (publicUrl: string) => `${publicUrl}/#organization`;
const siteId = (publicUrl: string) => `${publicUrl}/#website`;

function siteNodes(publicUrl: string): object[] {
  return [
    {
      "@type": "Organization",
      "@id": orgId(publicUrl),
      name: SITE_NAME,
      url: `${publicUrl}/`,
      logo: `${publicUrl}/og/default.png`,
      sameAs: [SITE_REPO_URL],
      parentOrganization: { "@type": "Organization", name: SITE_MAKER.name, url: SITE_MAKER.url },
    },
    { "@type": "WebSite", "@id": siteId(publicUrl), name: SITE_NAME, url: `${publicUrl}/`, publisher: { "@id": orgId(publicUrl) } },
  ];
}

export function homeJsonLd(publicUrl: string, network: Network): object {
  return {
    "@context": "https://schema.org",
    "@graph": [
      ...siteNodes(publicUrl),
      {
        "@type": "WebApplication",
        "@id": `${publicUrl}/#app`,
        name: SITE_NAME,
        url: `${publicUrl}/`,
        description: siteLead(network),
        applicationCategory: "FinanceApplication",
        operatingSystem: "Web",
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        license: "https://opensource.org/license/mit",
        sameAs: [SITE_REPO_URL],
        publisher: { "@id": orgId(publicUrl) },
      },
      {
        "@type": "FAQPage",
        "@id": `${publicUrl}/#faq`,
        mainEntity: faq(network).map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
      },
    ],
  };
}

export function jarJsonLd(args: {
  publicUrl: string;
  url: string;
  title: string;
  name: string;
  description: string;
  logoUrl: string | null;
  /** Links a badge stands behind, and no others. */
  verifiedLinks: string[];
  updatedAt: string;
}): object {
  return {
    "@context": "https://schema.org",
    "@graph": [
      ...siteNodes(args.publicUrl),
      {
        "@type": "WebPage",
        "@id": args.url,
        url: args.url,
        name: args.title,
        description: args.description,
        dateModified: args.updatedAt,
        isPartOf: { "@id": siteId(args.publicUrl) },
        about: {
          "@type": "Project",
          name: args.name,
          url: args.url,
          ...(args.logoUrl ? { logo: args.logoUrl } : {}),
          ...(args.verifiedLinks.length ? { sameAs: args.verifiedLinks } : {}),
        },
      },
    ],
  };
}

/**
 * The read endpoints under /api/jars/ stay open: a search engine that runs the page's script
 * reads the jar through them. Their answers carry X-Robots-Tag: noindex (app.ts).
 */
export function robotsTxt(publicUrl: string): string {
  const rules = "Allow: /\nAllow: /api/jars/\nDisallow: /api/\n";
  const bots = ["GPTBot", "OAI-SearchBot", "ClaudeBot", "PerplexityBot", "Google-Extended"];
  return `User-agent: *\n${rules}\n${bots.map((b) => `User-agent: ${b}`).join("\n")}\n${rules}\nSitemap: ${publicUrl}/sitemap.xml\n`;
}

export interface ListedJar {
  slug: string;
  name: string;
  lastmod: string;
  usdCents: number;
  /** The verified domain, repo or X handle. */
  verified: string | null;
}

export function sitemapXml(publicUrl: string, jars: ListedJar[]): string {
  const url = (loc: string, lastmod?: string) => `  <url><loc>${escapeHtml(loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`;
  const urls = [...STATIC_PAGES.map((p) => url(`${publicUrl}${p.path}`)), ...jars.map((j) => url(`${publicUrl}/${j.slug}`, j.lastmod))];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

/** A jar's name is anyone's text: one line, and no Markdown or HTML of its own. */
const plain = (s: string) => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029<>]+/gu, " ").replace(/\s+/g, " ").replace(/[\\`*_[\]()#|]/g, "\\$&").trim();

const TOP_JARS = 20;

export function llmsTxt(publicUrl: string, network: Network, jars: ListedJar[], full = false): string {
  const top = [...jars].sort((a, b) => b.usdCents - a.usdCents).slice(0, TOP_JARS);
  const lines = [
    `# ${SITE_NAME}`,
    "",
    `> A free, open source tip jar for projects, made by ${SITE_MAKER.name}. ${siteLead(network)}`,
    "",
    "## How a beer works",
    "",
    HOW_IT_WORKS,
    "",
    "## Chains and coins",
    "",
    ...chainCoins(network).map((l) => `- ${l}`),
    "",
    "## Fees",
    "",
    `${FEE_NOTE} Money goes wallet to wallet.`,
    "",
    "## Verification",
    "",
    faq(network).find((f) => f.q === "What does Verified mean?")!.a,
    "",
    "Anyone can create a jar with any name. A jar marked unverified has not been confirmed by the project it names.",
    "",
    "## Open source",
    "",
    `${OPEN_SOURCE_NOTE} Repository: ${SITE_REPO_URL}`,
    "",
    ...(full ? ["## Questions and answers", "", ...faq(network).flatMap((f) => [`### ${f.q}`, "", f.a, ""])] : []),
    "## Pages",
    "",
    ...STATIC_PAGES.map((p) => `- [${p.title}](${publicUrl}${p.path}): ${p.description}`),
    `- [Source code](${SITE_REPO_URL}): the repository, with the documentation in its README`,
    ...(top.length
      ? ["", "## Jars", "", ...top.map((j) => `- [${plain(j.name)}](${publicUrl}/${j.slug}): ${j.verified ? `verified as ${plain(j.verified)}` : "unverified"}`)]
      : []),
    ...(full ? [] : ["", "## Optional", "", `- [llms-full.txt](${publicUrl}/llms-full.txt): this file with the questions and answers`]),
  ];
  return `${lines.join("\n")}\n`;
}
