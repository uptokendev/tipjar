/**
 * The page's content as HTML, put inside #root so a reader without JavaScript (most AI
 * crawlers) sees it. React replaces it when it starts. It uses the app's class names and the
 * same words as the React components, so keep the two in step. Every value is escaped.
 */

import {
  ADD_PROJECT,
  beerSvg,
  chainCoins,
  compactUnits,
  dollars,
  explorerAddressUrl,
  faq,
  FEE_NOTE,
  FOOTER_NOTE,
  HOW_IT_WORKS,
  jarChains,
  jarCoin,
  networkInfo,
  OPEN_SOURCE_NOTE,
  SITE_MAKER,
  SITE_NAME,
  SITE_REPO_URL,
  siteLead,
  takesBeersOn,
  TESTNET_NOTE,
  type Jar,
  type Network,
} from "@tipjar/core";
import { escapeHtml as e } from "./seo.js";
import type { PublicTip } from "./tips.js";

const beer = (size: number, level = 1) => `<span class="beer" aria-hidden="true">${beerSvg({ size, level })}</span>`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const link = (href: string, text: string, attrs = "") => `<a href="${e(href)}"${attrs}>${e(text)}</a>`;
/** Links a jar's owner typed in: they pass no ranking. */
const OUTSIDE = ' target="_blank" rel="noreferrer noopener nofollow ugc"';

export function shell(main: string, network: Network): string {
  return (
    `<div class="shell">` +
    (network === "testnet" ? `<div class="testnet-bar">${e(TESTNET_NOTE)}</div>` : "") +
    `<header class="site-header"><a class="brand" href="/">${beer(32)}<span>${e(SITE_NAME)}</span></a>` +
    `<nav class="site-nav"><a class="my-jars" href="/mine">My jars</a><a class="button make-own" href="/new">Make your own jar</a></nav></header>` +
    `<main class="main">${main}</main>` +
    `<footer class="footer"><span>${e(FOOTER_NOTE)}</span><span>${link(SITE_REPO_URL, "Open source")} · by ${link(SITE_MAKER.url, SITE_MAKER.name)}</span></footer>` +
    `</div>`
  );
}

export function homeHtml(network: Network, host: string): string {
  return (
    `<div class="home"><section class="hero"><div><h1>${e(SITE_NAME)}</h1><p class="lead">${e(siteLead(network))}</p>` +
    `<a class="button primary big" href="/new">Make your own jar</a></div><div class="hero-mug">${beer(240)}</div></section>` +
    `<div class="home-cards">` +
    `<div class="card"><h2>How it works</h2><p>${e(HOW_IT_WORKS)}</p></div>` +
    `<div class="card"><h2>Add your project</h2><p>${e(ADD_PROJECT)} <code>${e(host)}/your-project</code>.</p></div>` +
    `<div class="card"><h2>Chains and coins</h2><ul>${chainCoins(network).map((l) => `<li>${e(l)}</li>`).join("")}</ul></div>` +
    `<div class="card"><h2>No fee, open source</h2><p>${e(FEE_NOTE)}</p><p>${e(OPEN_SOURCE_NOTE)} ${link(SITE_REPO_URL, "View the code")}</p></div>` +
    `</div>` +
    `<section class="card faq"><h2>Questions and answers</h2>${faq(network)
      .map((f) => `<h3>${e(f.q)}</h3><p>${e(f.a)}</p>`)
      .join("")}</section>` +
    `</div>`
  );
}

export function newJarHtml(host: string): string {
  return `<div class="editor"><div class="card shadow"><h1>Make your own jar</h1><p class="muted">${e(ADD_PROJECT)} <code>${e(host)}/your-project</code>.</p></div></div>`;
}

export interface JarView {
  jar: Jar;
  badges: { kind: "domain" | "github" | "x"; label: string; url: string }[];
  /** The X handle that approved a coin jar. */
  ownerX: string | null;
  beersOpen: boolean;
  walletsChangedAt: string | null;
  total: { usdCents: number; count: number };
  burned: { count: number; amount: string } | null;
  tips: PublicTip[];
}

function tipHtml(tip: PublicTip, network: Network): string {
  const who = tip.name ?? (tip.from ? short(tip.from) : "Someone");
  const burn = tip.kind === "burn" && tip.burn ? tip.burn : null;
  const did = burn
    ? `burned ${compactUnits(burn.amount, burn.decimals)} ${burn.symbol ?? "tokens"}`
    : tip.usdCents !== null && tip.usdCents >= 2000
      ? "bought a round"
      : "bought a beer";
  const amount = tip.usdCents !== null ? dollars(BigInt(tip.usdCents)) : "";
  return (
    `<li class="tip"><span class="tip-icon${burn ? " burn" : ""}" aria-hidden="true">${beer(24)}</span><div class="tip-body">` +
    `<div><strong>${e(who)}</strong> ${e(did)} <span class="muted">· ${e(`${amount} in ${tip.symbol} on ${networkInfo(tip.chain, network).name}`)}</span></div>` +
    (tip.message ? `<div class="tip-message">${e(tip.message)}</div>` : "") +
    (tip.hidden ? `<div class="muted small">Message hidden by the project</div>` : "") +
    `</div><a class="tip-time" href="${e(tip.txUrl)}" target="_blank" rel="noreferrer">${e(tip.time.slice(0, 10))}</a></li>`
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

export function jarHtml(v: JarView, network: Network, now: number): string {
  const { jar, badges, ownerX, total, burned } = v;
  const chains = jarChains(jar);
  const coin = jarCoin(jar);
  const pills = [
    ...(ownerX ? [link(`https://x.com/${ownerX}`, `✓ Approved by @${ownerX} on X`, ` class="pill pill-ok"${OUTSIDE}`)] : []),
    ...(badges.length
      ? badges.map((b) => link(b.url, b.kind === "x" ? `✓ ${b.label} on X` : `✓ Verified ${b.label}`, ` class="pill pill-ok"${OUTSIDE}`))
      : ['<span class="pill pill-plain">Unverified</span>']),
  ].join("");
  const links = (Object.entries(jar.links ?? {}).filter(([, url]) => url) as [string, string][])
    .map(([k, url]) => link(url, k === "x" ? "X" : k === "github" ? "GitHub" : "Website", OUTSIDE))
    .join("");
  const logo = jar.logoUrl ? `<img class="logo" src="${e(jar.logoUrl)}" alt="">` : `<div class="logo logo-fallback" aria-hidden="true">${e(initials(jar.name))}</div>`;
  const hasBurns = !!burned && burned.count > 0;
  const burnMeta = v.tips.find((t) => t.burn)?.burn;
  const totals =
    `<div class="totals">${beer(84, total.count > 0 || hasBurns ? 1 : 0.1)}<div>` +
    (total.count > 0
      ? `<div><span class="total-amount">${e(dollars(BigInt(total.usdCents)))}</span> in beers</div><div>from ${total.count.toLocaleString("en-US")} ${total.count === 1 ? "beer" : "beers"}</div>`
      : "<div>No beers yet.</div>") +
    (hasBurns ? `<div>${e(`${compactUnits(burned.amount, burnMeta?.decimals ?? null)} ${burnMeta?.symbol ?? "tokens"} bought and burned`)}</div>` : "") +
    `</div></div>`;

  const changed = v.walletsChangedAt ? Math.floor((now - new Date(v.walletsChangedAt).getTime()) / 86_400_000) : null;
  const warning =
    changed !== null && changed < 7
      ? `<div class="card warn-card">The receiving wallets${coin ? " or the coin" : ""} of this jar changed ${changed === 0 ? "today" : changed === 1 ? "yesterday" : `${changed} days ago`}. If you know the project, check the address below with them before you buy a beer.</div>`
      : "";
  const buy =
    v.beersOpen && chains.length
      ? `<div class="card buy-card"><h2 class="form-title">Buy a beer</h2><p class="intro">Pick a beer. It goes to the ${e(jar.name)} wallet in one transaction.</p></div>`
      : jar.burn
        ? `<div class="card buy-card"><h2 class="form-title">Buy &amp; burn</h2></div>`
        : "";

  const address = (label: string, chain: Parameters<typeof explorerAddressUrl>[0], value: string) =>
    `<div>${e(label)}: ${link(explorerAddressUrl(chain, network, value), value, ' target="_blank" rel="noreferrer nofollow" class="mono"')}</div>`;
  const accepts = [
    v.beersOpen && chains.length ? takesBeersOn(chains, network) : "",
    jar.burn ? `Buy & burn on ${networkInfo(jar.burn.chain, network).name}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const wallets =
    `<div class="card small muted wallets">` +
    (accepts ? `<div>${e(accepts)}</div>` : "") +
    `<div>Wallets of this jar:</div>` +
    (badges.some((b) => b.kind !== "x") ? "" : "<div>This jar is not linked to a website or GitHub repo yet. If you know the project, check these addresses with them before you buy a beer.</div>") +
    (jar.wallets.solana ? address("Solana", "solana", jar.wallets.solana.address) : "") +
    (coin ? address(`${jar.burn ? "Buy & burn token" : "Coin of this jar"} on ${networkInfo(coin.chain, network).name}`, coin.chain, coin.token) : "") +
    (jar.wallets.evm ? address("EVM", jar.wallets.evm.chains[0]!, jar.wallets.evm.address) : "") +
    `</div>`;

  return (
    `<div class="jar-page"><div class="card shadow jar-head"><div class="jar-title">${logo}<div><h1>Buy ${e(jar.name)} a beer</h1><div class="verified-row">${pills}</div></div></div>` +
    (jar.description ? `<p class="description">${e(jar.description)}</p>` : "") +
    (links ? `<div class="links">${links}</div>` : "") +
    totals +
    `</div><div class="jar-buy">${warning}${buy}</div>` +
    `<div class="jar-rest"><div class="card"><h2>Recent beers</h2>` +
    (v.tips.length ? `<ul class="tip-list">${v.tips.map((t) => tipHtml(t, network)).join("")}</ul>` : '<p class="muted">No beers yet.</p>') +
    `</div>${wallets}</div></div>`
  );
}

/** The receipt of one beer, above its jar (BeerReceipt.tsx). `headline`: core beerLine. */
export function beerHtml(tip: PublicTip, headline: string, network: Network): string {
  return (
    `<div class="card shadow beer-receipt"><h2>${e(headline)}</h2>` +
    (tip.message ? `<p class="tip-message">${e(tip.message)}</p>` : "") +
    `<p class="muted">${e(`Paid in ${tip.symbol} on ${networkInfo(tip.chain, network).name}, ${tip.time.slice(0, 10)}.`)} ` +
    `<a href="${e(tip.txUrl)}" target="_blank" rel="noreferrer">View the transaction</a></p></div>`
  );
}
