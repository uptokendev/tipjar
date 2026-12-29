/**
 * README badge: a flat two-part SVG in the common shields style, e.g. [ (mug) beer | $1.2k from 312 ].
 * Text widths are estimated from Verdana 11px glyph widths, close enough for a badge.
 */

import { BEER_COLORS, beerSvg } from "@tipjar/core";

const WIDE = new Set("mwMW@%");
const NARROW = new Set("ijlrtfI.,:;!' |()[]");

function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += NARROW.has(ch) ? 3.8 : WIDE.has(ch) ? 10 : /[A-Z0-9$#]/.test(ch) ? 7.4 : 6.6;
  return Math.ceil(w);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** $87, $1.2k, $34k, $1.5M. */
export function compactUsd(cents: number): string {
  const usd = cents / 100;
  if (usd < 1000) return `$${Math.floor(usd)}`;
  const [div, unit] = usd < 1_000_000 ? [1000, "k"] : [1_000_000, "M"];
  const v = usd / div;
  const shown = v < 10 ? Math.floor(v * 10) / 10 : Math.floor(v);
  return `$${shown}${unit}`;
}

/** The mug at badge size. Its dark lines would vanish on the dark half, so they are drawn light. */
const ICON = beerSvg({ size: 13, attrs: 'x="6" y="2.5"' }).replaceAll(`stroke="${BEER_COLORS.ink}"`, 'stroke="#FFF8EC"');
const ICON_WIDTH = 13 + 5;

/** `value` is the total ("$1.2k from 312") or "buy one"; `found: false` draws the grey "not found". */
export function badgeSvg(value: string, { found = true } = {}): string {
  const pad = 7;
  const label = "beer";
  const tw = textWidth(label);
  const lw = tw + ICON_WIDTH + pad * 2 - 1;
  // Bold text on the value side is about a tenth wider.
  const vw = Math.ceil(textWidth(value) * (found ? 1.1 : 1)) + pad * 2;
  const w = lw + vw;
  const V = esc(value);
  const right = found ? BEER_COLORS.beer : "#9f9f9f";
  const rightText = found ? BEER_COLORS.ink : "#fff";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${label}: ${V}"><title>${label}: ${V}</title><clipPath id="r"><rect width="${w}" height="20" rx="5" fill="#fff"/></clipPath><g clip-path="url(#r)"><rect width="${lw}" height="20" fill="${BEER_COLORS.ink}"/><rect x="${lw}" width="${vw}" height="20" fill="${right}"/></g>${ICON}<g text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11"><text x="${6 + ICON_WIDTH + tw / 2}" y="14" fill="#FFF8EC">${label}</text><text x="${lw + vw / 2}" y="14" fill="${rightText}"${found ? ' font-weight="bold"' : ""}>${V}</text></g></svg>`;
}
