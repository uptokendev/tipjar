/**
 * The 1200x630 link preview card, as SVG drawn to PNG. Fonts come from assets/fonts only
 * (no system fonts), so every server draws the same picture. SVG has no line wrapping, so
 * text is measured from the same fonts and then wrapped or made smaller to fit.
 */

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderAsync } from "@resvg/resvg-js";
import { BEER_COLORS, beerLine, beerSvg } from "@tipjar/core";
import { fontWidths, type FontWidths } from "./fontwidth.js";

const WIDTH = 1200;
const HEIGHT = 630;
const LEFT = 64;
/** Width of the text column: the rest is the mug. */
const COLUMN = 692;

const AMBER = BEER_COLORS.beer;
const AMBER_BAND = "#E08F0A";
const CREAM = "#FFF8EC";
const FOAM = BEER_COLORS.foam;
const INK = BEER_COLORS.ink;
const CIRCLE = BEER_COLORS.shine;

const HEADING = "Bricolage Grotesque";
const BODY = "Inter";

const fontDir = fileURLToPath(new URL("../assets/fonts/", import.meta.url));
const font = {
  fontFiles: readdirSync(fontDir)
    .filter((f) => f.endsWith(".ttf"))
    .map((f) => `${fontDir}${f}`),
  loadSystemFonts: false,
  defaultFontFamily: BODY,
};

export interface CardJar {
  slug: string;
  name: string;
  usdCents: number;
  /** Number of tips, not of people. */
  count: number;
  /** The verified domain or GitHub place, if any. */
  verified: string | null;
  /** The logo as a data: URI; initials are drawn without it. */
  logo: string | null;
}

interface Style {
  family: string;
  weight: number;
  size: number;
  spacing?: number;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function text(s: string, x: number, y: number, st: Style, fill: string, extra = ""): string {
  const spacing = st.spacing ? ` letter-spacing="${(st.spacing * st.size).toFixed(2)}"` : "";
  return `<text x="${x}" y="${y}" font-family="${st.family}" font-weight="${st.weight}" font-size="${st.size}" fill="${fill}"${spacing}${extra}>${esc(s)}</text>`;
}

const widths = new Map<string, FontWidths>();
function widthsOf(file: string): FontWidths {
  let w = widths.get(file);
  if (!w) widths.set(file, (w = fontWidths(readFileSync(`${fontDir}${file}.ttf`))));
  return w;
}

function width(s: string, st: Style): number {
  const heading = st.family === HEADING;
  const main = widthsOf(heading ? `BricolageGrotesque-${st.weight >= 800 ? "ExtraBold" : "SemiBold"}` : `Inter-${st.weight >= 700 ? "Bold" : "SemiBold"}`);
  let total = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    // Greek and Cyrillic are not in the heading font: the renderer takes them from Inter.
    const font = main.has(c) ? main : widthsOf("Inter-Bold");
    total += (font.advance(c) + (st.spacing ?? 0)) * st.size;
  }
  return total;
}

/** The largest size from `st.size` down to `min` at which the text fits; past that it is cut with "…". */
function fitLine(s: string, st: Style, max: number, min: number): { s: string; st: Style; w: number } {
  for (let size = st.size; size >= min; size -= 2) {
    const sized = { ...st, size };
    const w = width(s, sized);
    if (w <= max) return { s, st: sized, w };
  }
  const sized = { ...st, size: min };
  const chars = Array.from(s);
  while (chars.length > 1 && width(`${chars.join("")}…`, sized) > max) chars.pop();
  const cut = `${chars.join("")}…`;
  return { s: cut, st: sized, w: width(cut, sized) };
}

/** Greedy word wrap. A word wider than the column is split between characters. */
function wrap(s: string, st: Style, max: number): { lines: string[]; split: boolean } {
  const lines: string[] = [];
  let line = "";
  let split = false;
  for (const word of s.split(" ").filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (width(joined, st) <= max) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    if (width(word, st) <= max) {
      line = word;
      continue;
    }
    split = true;
    for (const ch of word) {
      if (line && width(line + ch, st) > max) {
        lines.push(line);
        line = "";
      }
      line += ch;
    }
  }
  if (line) lines.push(line);
  return { lines, split };
}

/** Two lines as large as fits; long names go to three smaller lines. */
function fitHeading(s: string, max: number): { lines: string[]; st: Style } {
  const style = (size: number): Style => ({ family: HEADING, weight: 800, size, spacing: -0.04 });
  for (const [from, to, maxLines] of [
    [84, 60, 2],
    [68, 48, 3],
  ] as const) {
    for (let size = from; size >= to; size -= 4) {
      const { lines, split } = wrap(s, style(size), max);
      if (!split && lines.length <= maxLines) return { lines, st: style(size) };
    }
  }
  // One very long word: split it, at most three lines.
  const st = style(48);
  const lines = wrap(s, st, max).lines;
  if (lines.length > 3) lines.splice(2, lines.length - 2, fitLine(lines.slice(2).join(" "), st, max, st.size).s);
  return { lines, st };
}

/**
 * Text the card's fonts can draw. Emoji and invisible characters are dropped; a name in a
 * script the fonts do not have (it would show as empty boxes) is replaced by `fallback`.
 */
export function drawable(s: string, fallback: string): string {
  const clean = s
    .replace(/(?![©®™])\p{Extended_Pictographic}|[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\u{FE00}-\u{FE0F}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean && /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]+$/u.test(clean) ? clean : fallback;
}

function initials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters = words.length > 1 ? [words[0]!, words[1]!].map((w) => Array.from(w)[0]) : Array.from(words[0] ?? "?").slice(0, 2);
  return letters.join("").toUpperCase();
}

/** 1284 -> "$1,284". */
const wholeUsd = (cents: number) => `$${Math.floor(cents / 100).toLocaleString("en-US")}`;

export function totalsLine(usdCents: number, count: number): string {
  if (count <= 0) return "Be the first to buy one";
  return `${wholeUsd(usdCents)} from ${count.toLocaleString("en-US")} ${count === 1 ? "beer" : "beers"}`;
}

function frame(body: string): string {
  const mugWidth = 280;
  const mugHeight = Math.round((mugWidth * 140) / 120);
  const cx = WIDTH - LEFT - 170;
  const cy = HEIGHT / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">` +
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="${AMBER}"/>` +
    `<rect y="${HEIGHT - 120}" width="${WIDTH}" height="120" fill="${AMBER_BAND}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="165" fill="${CIRCLE}"/>` +
    beerSvg({ size: mugWidth, attrs: `x="${cx - mugWidth / 2}" y="${cy - mugHeight / 2}"` }) +
    body +
    `</svg>`
  );
}

/**
 * The dark address pill with "by MemeWarzone" after it, 52px high from `y`. An address too
 * long to share the line gets all of it, and "by MemeWarzone" goes underneath.
 */
function addressRow(address: string, y: number): string {
  const by: Style = { family: BODY, weight: 600, size: 22 };
  const byText = "by MemeWarzone";
  const style: Style = { family: BODY, weight: 700, size: 26 };
  const beside = COLUMN - width(byText, by) - 14 - 40;
  const below = width(address, { ...style, size: 18 }) > beside;
  const pill = fitLine(address, style, below ? COLUMN - 40 : beside, 14);
  const w = Math.ceil(pill.w) + 40;
  return (
    `<rect x="${LEFT}" y="${y}" width="${w}" height="52" rx="26" fill="${INK}"/>` +
    text(pill.s, LEFT + 20, y + 26 + pill.st.size * 0.36, pill.st, CREAM) +
    (below ? text(byText, LEFT + 20, y + 52 + 30, by, INK) : text(byText, LEFT + w + 14, y + 26 + by.size * 0.36, by, INK))
  );
}

function headingBlock(h: { lines: string[]; st: Style }, y: number): { svg: string; height: number } {
  const lineHeight = h.st.size * 0.98;
  const svg = h.lines.map((l, i) => text(l, LEFT, y + i * lineHeight + lineHeight / 2 + h.st.size * 0.34, h.st, INK)).join("");
  return { svg, height: h.lines.length * lineHeight };
}

/** The jar's logo, or its initials on ink: 88px from `y`. */
function logoBox(logo: string | null, name: string, y: number): string {
  if (logo) {
    return (
      `<clipPath id="logo"><rect x="${LEFT}" y="${y}" width="88" height="88" rx="24"/></clipPath>` +
      `<rect x="${LEFT}" y="${y}" width="88" height="88" rx="24" fill="${FOAM}"/>` +
      `<image x="${LEFT}" y="${y}" width="88" height="88" preserveAspectRatio="xMidYMid slice" clip-path="url(#logo)" href="${logo}"/>`
    );
  }
  const st: Style = { family: HEADING, weight: 800, size: 36 };
  return (
    `<rect x="${LEFT}" y="${y}" width="88" height="88" rx="24" fill="${INK}"/>` +
    text(initials(name), LEFT + 44, y + 44 + st.size * 0.35, st, AMBER, ' text-anchor="middle"')
  );
}

export function jarCardSvg(jar: CardJar, host: string): string {
  const name = drawable(jar.name, jar.slug);
  // "a beer" stays on one line.
  const heading = fitHeading(`Buy ${name} a\u00a0beer`, COLUMN);
  const totals = fitLine(totalsLine(jar.usdCents, jar.count), { family: HEADING, weight: 600, size: 36 }, COLUMN, 24);
  const gap = 24;
  const total = 88 + gap + heading.lines.length * heading.st.size * 0.98 + gap + 44 + gap + 52;
  let y = Math.round((HEIGHT - total) / 2);

  let body = logoBox(jar.logo, name, y);
  if (jar.verified) {
    const px = LEFT + 88 + 18;
    const label = fitLine(jar.verified, { family: BODY, weight: 700, size: 22 }, COLUMN - 88 - 18 - 60, 16);
    const w = Math.ceil(label.w) + 60;
    const py = y + 22;
    body +=
      `<rect x="${px + 1.5}" y="${py + 1.5}" width="${w - 3}" height="41" rx="20.5" fill="${FOAM}" stroke="${INK}" stroke-width="3"/>` +
      `<path transform="translate(${px + 16} ${py + 12}) scale(0.8333)" d="M5 12l5 5L20 7" fill="none" stroke="#14532D" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>` +
      text(label.s, px + 44, py + 22 + label.st.size * 0.36, label.st, INK);
  }
  y += 88 + gap;
  const h = headingBlock(heading, y);
  body += h.svg;
  y += h.height + gap;
  body += text(totals.s, LEFT, y + 22 + totals.st.size * 0.35, totals.st, INK);
  y += 44 + gap;
  body += addressRow(`${host}/${jar.slug}`, y);
  return frame(body);
}

export interface CardBeer {
  slug: string;
  jarName: string;
  logo: string | null;
  who: string | null;
  usdCents: number;
  /** A Buy & burn: the token's symbol, null if unknown. Undefined: a plain beer. */
  burnSymbol?: string | null;
  message: string | null;
  /** The network it was paid on, as displayed. */
  chainName: string;
  symbol: string | null;
}

/** Up to `max` lines; what does not fit ends with "…". */
function clamp(s: string, st: Style, column: number, max: number): string[] {
  const { lines } = wrap(s, st, column);
  if (lines.length <= max) return lines;
  let last = lines[max - 1]!;
  while (last && width(`${last}…`, st) > column) last = Array.from(last).slice(0, -1).join("");
  return [...lines.slice(0, max - 1), `${last}…`];
}

/** The card of one beer: who bought it, how much, their message, on which network. */
export function beerCardSvg(beer: CardBeer, host: string): string {
  const jarName = drawable(beer.jarName, beer.slug);
  const who = beer.who ? drawable(beer.who, "Someone") : null;
  const symbol = beer.burnSymbol && drawable(beer.burnSymbol, "tokens");
  const headingFor = (name: string) => {
    const line = beerLine({ who, jarName: name, usdCents: beer.usdCents, ...(beer.burnSymbol !== undefined ? { burnSymbol: symbol } : {}) });
    // "a $5 beer" stays on one line.
    return fitHeading(line.replace(/ (an?) (\$\S+) beer$/, "\u00a0$1\u00a0$2\u00a0beer"), COLUMN);
  };
  // Too long for three lines: the jar's name gives way, so the amount is always on the card.
  let heading = headingFor(jarName);
  for (const letters = Array.from(jarName); heading.lines.at(-1)!.endsWith("…") && letters.length > 8; ) {
    letters.pop();
    heading = headingFor(`${letters.join("").trimEnd()}…`);
  }
  const quoted = beer.message ? drawable(beer.message, "") : "";
  const messageStyle: Style = { family: BODY, weight: 600, size: 30 };
  const message = quoted ? clamp(`“${quoted}”`, messageStyle, COLUMN, 3) : [];
  const gap = 24;
  const headingHeight = heading.lines.length * heading.st.size * 0.98;
  const total = 88 + gap + headingHeight + (message.length ? gap + message.length * 40 : 0) + gap + 52;
  let y = Math.max(16, Math.round((HEIGHT - total) / 2));

  let body = logoBox(beer.logo, jarName, y);
  // The network and coin, where the jar card has its badge.
  const paid = fitLine(beer.symbol ? `${beer.symbol} on ${beer.chainName}` : beer.chainName, { family: BODY, weight: 700, size: 22 }, COLUMN - 88 - 18 - 36, 16);
  const w = Math.ceil(paid.w) + 36;
  const px = LEFT + 88 + 18;
  body +=
    `<rect x="${px + 1.5}" y="${y + 23.5}" width="${w - 3}" height="41" rx="20.5" fill="${FOAM}" stroke="${INK}" stroke-width="3"/>` +
    text(paid.s, px + 18, y + 44 + paid.st.size * 0.36, paid.st, INK);
  y += 88 + gap;
  const h = headingBlock(heading, y);
  body += h.svg;
  y += h.height + gap;
  if (message.length) {
    body += message.map((l, i) => text(l, LEFT, y + i * 40 + 31, messageStyle, INK)).join("");
    y += message.length * 40 + gap;
  }
  body += addressRow(`${host}/${beer.slug}`, y);
  return frame(body);
}

/** The card for pages that are not one jar. */
export function defaultCardSvg(host: string): string {
  const heading = fitHeading("Buy me a beer", COLUMN);
  const sub = fitLine("Tips from $1, straight to the project's wallet", { family: HEADING, weight: 600, size: 36 }, COLUMN, 24);
  const gap = 28;
  const total = heading.lines.length * heading.st.size * 0.98 + gap + 44 + gap + 52;
  let y = Math.round((HEIGHT - total) / 2);
  const h = headingBlock(heading, y);
  y += h.height + gap;
  let body = h.svg + text(sub.s, LEFT, y + 22 + sub.st.size * 0.35, sub.st, INK);
  y += 44 + gap;
  body += addressRow(host, y);
  return frame(body);
}

/** Drawn off the main thread: loading the fonts and painting takes a while. */
export async function renderPng(svg: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array((await renderAsync(svg, { font })).asPng());
}
