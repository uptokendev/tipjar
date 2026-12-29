/**
 * How wide a line of text will be, read from a TrueType font's own tables (cmap and hmtx).
 * The card renderer can only measure by loading every font again, which is far too slow for
 * fitting text. Kerning is not counted; it mostly pulls letters closer, so lines come out a
 * little narrower than measured, never wider in a way that matters.
 */

export interface FontWidths {
  has(codepoint: number): boolean;
  /** Advance of one character, as a part of the font size. */
  advance(codepoint: number): number;
}

export function fontWidths(font: Buffer): FontWidths {
  const tables = new Map<string, number>();
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    tables.set(font.toString("latin1", at, at + 4), font.readUInt32BE(at + 8));
  }
  const unitsPerEm = font.readUInt16BE(tables.get("head")! + 18);
  const metrics = font.readUInt16BE(tables.get("hhea")! + 34);
  const hmtx = tables.get("hmtx")!;
  const glyphs = new Map<number, number>();

  const cmap = tables.get("cmap")!;
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const sub = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4);
    const format = font.readUInt16BE(sub);
    if (format === 12) {
      for (let g = 0; g < font.readUInt32BE(sub + 12); g++) {
        const at = sub + 16 + g * 12;
        const start = font.readUInt32BE(at);
        const end = font.readUInt32BE(at + 4);
        const glyph = font.readUInt32BE(at + 8);
        for (let c = start; c <= end; c++) glyphs.set(c, glyph + c - start);
      }
    } else if (format === 4) {
      const segments = font.readUInt16BE(sub + 6) / 2;
      const ends = sub + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const offsets = deltas + segments * 2;
      for (let s = 0; s < segments; s++) {
        const start = font.readUInt16BE(starts + s * 2);
        const end = font.readUInt16BE(ends + s * 2);
        const delta = font.readInt16BE(deltas + s * 2);
        const offset = font.readUInt16BE(offsets + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let glyph = offset ? font.readUInt16BE(offsets + s * 2 + offset + (c - start) * 2) : c;
          if (!offset || glyph) glyph = (glyph + delta) & 0xffff;
          if (glyph && !glyphs.has(c)) glyphs.set(c, glyph);
        }
      }
    }
  }

  return {
    has: (c) => glyphs.has(c),
    advance: (c) => font.readUInt16BE(hmtx + Math.min(glyphs.get(c) ?? 0, metrics - 1) * 4) / unitsPerEm,
  };
}
