/** The shared beer mug (packages/core/src/beer.ts), so every mug looks the same. */
import { beerSvg } from "@tipjar/core";

export function Beer({ size = 40, level = 1, foam = true }: { size?: number; level?: number; foam?: boolean }) {
  // Our own string, no user input.
  return <span className="beer" aria-hidden="true" dangerouslySetInnerHTML={{ __html: beerSvg({ size, level, foam }) }} />;
}

/** The amount tiles: a mug per preset ($1 low, $5 half, $20 full), in PRESET_TIPS_CENTS order. */
export const PRESET_MUGS = [
  { level: 0.35, size: 34 },
  { level: 0.7, size: 40 },
  { level: 1, size: 46 },
];
