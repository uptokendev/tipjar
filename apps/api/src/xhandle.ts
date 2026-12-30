/**
 * Reading an X (Twitter) link from a coin's public data. Only a link to a profile names the
 * coin's account: x.com/<handle> or twitter.com/<handle> (www. and mobile. too, http or https or
 * no scheme, any query string or #fragment ignored). Everything else names no account:
 *
 * - an X Community (x.com/i/communities/123): anyone can join one, it has no single owner;
 * - a single post (x.com/bob/status/123): it names who posted it, not the coin's account;
 * - intents, search, hashtags, a bare "@handle" or any other text or site.
 */

export type XLink = { ok: true; handle: string } | { ok: false; kind: "community" | "post" | "other" };

/** X usernames: 1 to 15 letters, digits and underscores. */
export const X_HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

/** First path parts on x.com that are pages, not accounts. */
const NOT_ACCOUNTS = new Set([
  "about",
  "account",
  "compose",
  "download",
  "explore",
  "hashtag",
  "home",
  "i",
  "intent",
  "jobs",
  "login",
  "logout",
  "messages",
  "notifications",
  "privacy",
  "search",
  "settings",
  "share",
  "signup",
  "tos",
]);

const X_HOSTS = new Set(["x.com", "twitter.com"]);

/** Reads one link. null: there is no link at all (not a string, or empty). */
export function parseXLink(raw: unknown): XLink | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  if (value.length > 300 || /\s/.test(value)) return { ok: false, kind: "other" };
  // "x.com/bob" without a scheme is still a link to the profile; "bob" or "@bob" is not a link.
  const withScheme = /^https?:\/\//i.test(value) ? value : /^(www\.|mobile\.)?(x|twitter)\.com\//i.test(value) ? `https://${value}` : null;
  if (!withScheme) return { ok: false, kind: "other" };
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, kind: "other" };
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.port) return { ok: false, kind: "other" };
  const host = url.hostname.toLowerCase().replace(/^(www|mobile)\./, "");
  if (!X_HOSTS.has(host)) return { ok: false, kind: "other" };
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0]?.toLowerCase() === "i" && parts[1]?.toLowerCase() === "communities") return { ok: false, kind: "community" };
  if (parts.length >= 3 && (parts[1]?.toLowerCase() === "status" || parts[1]?.toLowerCase() === "statuses")) return { ok: false, kind: "post" };
  if (parts.length !== 1) return { ok: false, kind: "other" };
  const handle = parts[0]!;
  if (!X_HANDLE_RE.test(handle) || NOT_ACCOUNTS.has(handle.toLowerCase())) return { ok: false, kind: "other" };
  return { ok: true, handle };
}

/** Two handles are the same account when they match ignoring case (X treats them so). */
export const sameHandle = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
