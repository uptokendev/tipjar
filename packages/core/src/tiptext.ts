/**
 * The optional name and message a tipper adds. Checked the same way on the page
 * (before sending) and on the server (before storing).
 *
 * Rules: plain text, no links, no invisible or direction-changing characters, spaces
 * collapsed. Links are refused because a tip feed is an easy place to post scam links.
 */

export const TIP_NAME_MAX = 32;
export const TIP_MESSAGE_MAX = 140;

export class TipTextError extends Error {}

// Control characters, format characters (zero-width, bidi overrides) and the private use
// area. The zero-width joiner stays: emoji like the family or rainbow flag are built with it.
const HIDDEN_RE = /[\p{Cc}\p{Co}\u2028\u2029]|(?!\u200d)\p{Cf}/gu;
// http://, www., or anything shaped like a domain (word.tld), including t.me and x.com, also
// with a space before the dot, a full-width dot, or "(dot)". Checked on the NFKC form, so
// look-alike letters and full-width characters do not get past it.
// "Thanks. Great work" is fine: a dot followed by a space is a sentence, not a domain.
const LINK_RE = /(https?:|www\.|[\p{L}\p{N}-]+(?:\s*[.\u3002\uff0e\uff61]|\s*\(dot\)\s*|\s*\[dot\]\s*)[a-z]{2,}(?![\p{L}]))/iu;

/** Returns the cleaned text, or undefined when empty. Throws TipTextError when not allowed. */
export function cleanTipText(input: unknown, field: "name" | "message"): string | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "string") throw new TipTextError(`The ${field} must be text`);
  const text = input.normalize("NFC").replace(HIDDEN_RE, " ").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const max = field === "name" ? TIP_NAME_MAX : TIP_MESSAGE_MAX;
  if ([...text].length > max) throw new TipTextError(`The ${field} can be at most ${max} characters`);
  if (LINK_RE.test(text.normalize("NFKC"))) throw new TipTextError(`Links are not allowed in the ${field}`);
  return text;
}
