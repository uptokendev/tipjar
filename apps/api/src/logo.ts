/**
 * Jar logos: uploaded ones (made into a small PNG and kept in the database) and outside links.
 *
 * For the link preview card an outside link is user input, so it is only read
 * through safeFetch (public addresses only), and only a PNG, JPEG or WebP file of a sane
 * pixel size is decoded. It is then redrawn as a small PNG, which is all the card renderer
 * ever sees (it cannot read WebP). Anything else means: draw initials.
 */

import { createHash } from "node:crypto";
import sharp from "sharp";
import { safeFetch, type FetchedFile } from "./safefetch.js";

export const LOGO_MAX_BYTES = 1024 * 1024;
export const LOGO_TIMEOUT_MS = 3_000;
/** A small file can still unpack to a huge picture; this bounds the memory to decode it. */
export const LOGO_MAX_PIXELS = 4096 * 4096;
/** Twice the 88px it is drawn at. */
const DRAWN = 176;

const TYPES = ["image/png", "image/jpeg", "image/webp"];

/** An uploaded file, before anything is decoded. */
export const UPLOAD_MAX_BYTES = 2 * 1024 * 1024;
export const UPLOAD_MAX_PIXELS = 40_000_000;
/** Uploaded logos are stored at this size. */
export const LOGO_SIZE = 256;

export class LogoError extends Error {
  constructor(public status: 400 | 415, message: string) {
    super(message);
  }
}

// Decoding a large picture takes a lot of memory: two at a time, the rest wait.
let decoding = 0;
const waiting: (() => void)[] = [];

/** An uploaded PNG, JPEG or WebP as a 256x256 PNG without metadata, and its id (sha256 of the PNG). */
export async function makeLogo(bytes: Buffer): Promise<{ id: string; png: Buffer }> {
  if (!isRaster(bytes)) throw new LogoError(415, "Upload a PNG, JPEG or WebP image");
  if (decoding >= 2) await new Promise<void>((go) => waiting.push(go)); // the slot is handed over
  else decoding++;
  try {
    const options = { limitInputPixels: UPLOAD_MAX_PIXELS };
    const { width = 0, height = 0 } = await sharp(bytes, { limitInputPixels: false }).metadata(); // header only
    if (width * height > UPLOAD_MAX_PIXELS) throw new LogoError(400, "That image has too many pixels. Use one under 40 megapixels.");
    const png = await sharp(bytes, options).rotate().resize(LOGO_SIZE, LOGO_SIZE, { fit: "cover", position: "centre" }).png().toBuffer();
    return { id: createHash("sha256").update(png).digest("hex"), png };
  } catch (e) {
    if (e instanceof LogoError) throw e;
    throw new LogoError(400, "That image could not be read");
  } finally {
    const next = waiting.shift();
    if (next) next();
    else decoding--;
  }
}

/**
 * The logo id if this link is to a logo stored here: on one of the site's origins, under /logos/.
 * null: an outside link. "": under /logos/ here but not a logo's name.
 */
export function ownLogoId(url: string, origins: string[]): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!origins.includes(u.origin) || !u.pathname.startsWith("/logos/")) return null;
  const match = /^\/logos\/([0-9a-f]{64})\.png$/.exec(u.pathname);
  return match && !u.search && !u.hash ? match[1]! : "";
}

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
