import { describe, expect, it } from "vitest";
import { beerSvg } from "../../src/beer.js";

describe("beerSvg", () => {
  it("draws foam only on a mug more than 60% full", () => {
    expect(beerSvg({ level: 1 })).toContain("#FFFDF7");
    expect(beerSvg({ level: 0.5 })).not.toContain("#FFFDF7");
    expect(beerSvg({ level: 1, foam: false })).not.toContain("#FFFDF7");
  });
  it("keeps the 120:140 shape and clamps the level", () => {
    expect(beerSvg({ size: 60 })).toContain('width="60" height="70"');
    expect(beerSvg({ level: 7 })).toBe(beerSvg({ level: 1 }));
    expect(beerSvg({ level: -1 })).toBe(beerSvg({ level: 0 }));
  });
});
