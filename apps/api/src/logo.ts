/**
 * A jar's logo for the link preview card. The link is user input, so it is only read
 * through safeFetch (public addresses only), and only a PNG, JPEG or WebP file of a sane
 * pixel size is decoded. It is then redrawn as a small PNG, which is all the card renderer
 * ever sees (it cannot read WebP). Anything else means: draw initials.
 */

import sharp from "sharp";
import { safeFetch, type FetchedFile } from "./safefetch.js";

export const LOGO_MAX_BYTES = 1024 * 1024;
export const LOGO_TIMEOUT_MS = 3_000;
/** A small file can still unpack to a huge picture; this bounds the memory to decode it. */
export const LOGO_MAX_PIXELS = 4096 * 4096;
/** Twice the 88px it is drawn at. */
const DRAWN = 176;

const TYPES = ["image/png", "image/jpeg", "image/webp"];

export type LogoFetcher = (url: string) => Promise<FetchedFile>;

export const fetchLogoFile: LogoFetcher = (url) =>
  safeFetch(url, { maxBytes: LOGO_MAX_BYTES, timeoutMs: LOGO_TIMEOUT_MS, accept: TYPES.join(", "), binary: true });

/** By the first bytes, so the decoder is never handed SVG or another format. */
function isRaster(b: Buffer): boolean {
  if (b.length < 12) return false;
  if (b.readUInt32BE(0) === 0x89504e47) return true; // PNG
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true; // JPEG
  return b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";
}

/** The logo as a data: URI, or null if it cannot be used for any reason. */
export async function logoDataUri(url: string, fetchLogo: LogoFetcher): Promise<string | null> {
  try {
    const res = await fetchLogo(url);
    const bytes = res.bytes;
    if (res.status !== 200 || !bytes || bytes.length > LOGO_MAX_BYTES) return null;
    if (!TYPES.includes((res.contentType ?? "").split(";")[0]!.trim().toLowerCase())) return null;
    if (!isRaster(bytes)) return null;
    const png = await sharp(bytes, { limitInputPixels: LOGO_MAX_PIXELS }).rotate().resize(DRAWN, DRAWN, { fit: "cover" }).png().toBuffer();
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return null;
  }
}
