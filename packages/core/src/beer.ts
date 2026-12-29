/**
 * The beer mug: our own drawing, shared by the site, the link preview card, the website
 * button and the badge so every mug looks the same. Plain SVG markup, no dependencies.
 */

export const BEER_COLORS = {
  ink: "#2A1B0D",
  beer: "#F4A51C",
  glass: "#FFF3D6",
  shine: "#FFD56E",
  foam: "#FFFDF7",
  foamShade: "#F3E6C4",
} as const;

export type BeerOptions = {
  /** Width in px; height follows the 120:140 shape. */
  size?: number;
  /** How full the mug is, 0 to 1. */
  level?: number;
  /** Foam on top. Only drawn when the mug is more than 60% full. */
  foam?: boolean;
  /** Extra attributes for the <svg> tag, e.g. 'class="beer"'. Must be trusted markup. */
  attrs?: string;
};

/** The mug as an SVG string. */
export function beerSvg({ size = 120, level = 1, foam = true, attrs = "" }: BeerOptions = {}): string {
  const c = BEER_COLORS;
  const l = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 1));
  const full = 86;
  const beerH = Math.max(4, Math.round(full * l));
  const beerTop = 42 + (full - beerH);
  const shineH = Math.max(0, beerH - 22);
  const w = Math.round(size);
  const h = Math.round((size * 140) / 120);
  const top =
    foam && l > 0.6
      ? `<path d="M14 50 C10 36 22 26 34 30 C38 16 58 14 64 24 C72 14 92 18 92 32 C104 32 108 46 98 52 C98 60 98 66 92 66 C86 66 86 60 86 56 L74 56 C74 62 70 66 66 64 C62 62 62 58 62 56 L14 56 Z" fill="${c.foam}" stroke="${c.ink}" stroke-width="5" stroke-linejoin="round"/>` +
        `<circle cx="40" cy="42" r="3" fill="${c.foamShade}"/><circle cx="70" cy="38" r="2.5" fill="${c.foamShade}"/>`
      : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 140" width="${w}" height="${h}" aria-hidden="true"${attrs ? " " + attrs : ""}>` +
    `<path d="M90 54 h12 a14 14 0 0 1 14 14 v24 a14 14 0 0 1 -14 14 h-12" fill="none" stroke="${c.ink}" stroke-width="6" stroke-linecap="round"/>` +
    `<rect x="20" y="38" width="72" height="94" rx="10" fill="${c.glass}"/>` +
    `<rect x="25" y="${beerTop}" width="62" height="${beerH}" rx="6" fill="${c.beer}"/>` +
    (shineH > 0 ? `<rect x="33" y="${beerTop + 8}" width="7" height="${shineH}" rx="3.5" fill="${c.shine}"/>` : "") +
    `<circle cx="66" cy="108" r="3" fill="${c.shine}"/><circle cx="74" cy="94" r="2.2" fill="${c.shine}"/><circle cx="61" cy="84" r="2" fill="${c.shine}"/>` +
    `<rect x="20" y="38" width="72" height="94" rx="10" fill="none" stroke="${c.ink}" stroke-width="6"/>` +
    top +
    `</svg>`
  );
}
