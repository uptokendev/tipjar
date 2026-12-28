/**
 * README badge: a flat two-part SVG in the common shields style, e.g. [ tip | $1.2k tipped ].
 * Text widths are estimated from Verdana 11px glyph widths, close enough for a badge.
 */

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

export function badgeSvg(label: string, value: string, color = "#6d28d9"): string {
  const pad = 6;
  const lw = textWidth(label) + pad * 2;
  const vw = textWidth(value) + pad * 2;
  const w = lw + vw;
  const L = esc(label);
  const V = esc(value);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${L}: ${V}"><title>${L}: ${V}</title><linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient><clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath><g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${vw}" height="20" fill="${color}"/><rect width="${w}" height="20" fill="url(#s)"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11"><text x="${lw / 2}" y="15" fill="#010101" fill-opacity=".3">${L}</text><text x="${lw / 2}" y="14">${L}</text><text x="${lw + vw / 2}" y="15" fill="#010101" fill-opacity=".3">${V}</text><text x="${lw + vw / 2}" y="14">${V}</text></g></svg>`;
}
