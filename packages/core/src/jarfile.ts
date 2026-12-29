/**
 * Proving a jar belongs to a website or a GitHub repo.
 *
 * The project puts a small JSON file where only it can write:
 *   https://<their site>/.well-known/tipjar.json
 *   tipjar.json in the root of their GitHub repo (for a user or org link: the <owner>/.github repo)
 *
 *   { "jars": [ { "slug": "my-project", "evm": "0x…", "solana": "…",
 *                 "tokens": [ { "chain": "base", "address": "0x…" } ] } ] }
 *
 * `tokens` is optional: the project's own tokens. A Buy & burn token listed there is shown
 * as the project's; any other gets a warning on the jar page.
 * The jar is verified for that site or repo when the file lists its slug and every
 * receiving wallet the jar has. The badge names the exact host or repo, so it proves a
 * link to that one and nothing more.
 */

import { isAddress } from "viem";
import { CHAINS, isChainKey } from "./chains.js";
import type { Jar } from "./jar.js";

export const WELL_KNOWN_PATH = "/.well-known/tipjar.json";
export const GITHUB_FILE = "tipjar.json";
/** Bigger files are refused unread. A file for a few jars is well under 1 KB. */
export const JARFILE_MAX_BYTES = 16 * 1024;
const MAX_ENTRIES = 100;

export type VerifyKind = "domain" | "github";

export interface VerifySource {
  kind: VerifyKind;
  /** What the badge shows and what a result is stored under: `example.org`, `github.com/acme/tool`. */
  label: string;
  /** Where the file is read from. */
  fileUrl: string;
  /** Where a person can see it (the repo page, or the file on the site). */
  viewUrl: string;
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The site a jar can be verified for: the host of its website link. The URL parser turns
 * look-alike letters into punycode (`xn--…`), so the badge cannot be faked with them.
 */
export function domainSource(website: string | undefined): VerifySource | null {
  if (!website) return null;
  let url: URL;
  try {
    url = new URL(website);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // A bare IP or a name without a dot is nobody's public website.
  if (IPV4_RE.test(host) || host.startsWith("[") || !HOST_RE.test(host)) return null;
  return { kind: "domain", label: host, fileUrl: `https://${host}${WELL_KNOWN_PATH}`, viewUrl: `https://${host}${WELL_KNOWN_PATH}` };
}

const OWNER_RE = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;
const REPO_RE = /^[a-z0-9._-]{1,100}$/;

/** The repo a jar can be verified for, from its GitHub link: github.com/<owner>[/<repo>]. */
export function githubSource(github: string | undefined): VerifySource | null {
  if (!github) return null;
  let url: URL;
  try {
    url = new URL(github);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || (url.hostname !== "github.com" && url.hostname !== "www.github.com")) return null;
  const parts = url.pathname.split("/").filter(Boolean).map((p) => p.toLowerCase());
  if (parts[0] === "orgs") parts.shift();
  const owner = parts[0];
  if (!owner || !OWNER_RE.test(owner)) return null;
  const repo = (parts[1] ?? ".github").replace(/\.git$/, "");
  if (!REPO_RE.test(repo) || repo === "." || repo === "..") return null;
  const label = repo === ".github" && !parts[1] ? `github.com/${owner}` : `github.com/${owner}/${repo}`;
  return {
    kind: "github",
    label,
    fileUrl: `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/${GITHUB_FILE}`,
    viewUrl: `https://github.com/${owner}/${repo}`,
  };
}

/** Where this jar could be verified, website first. */
export function verifySources(jar: Pick<Jar, "links">): VerifySource[] {
  return [domainSource(jar.links?.website), githubSource(jar.links?.github)].filter((s): s is VerifySource => s !== null);
}

/** The receiving wallets a result was checked against. A different set needs a new check. */
export function jarAddressKey(jar: Pick<Jar, "wallets">): string {
  return [jar.wallets.evm ? `evm:${jar.wallets.evm.address.toLowerCase()}` : "", jar.wallets.solana ? `solana:${jar.wallets.solana.address}` : ""]
    .filter(Boolean)
    .join("|");
}

/** "base:0xabc…" (EVM lowercase) or "solana:<mint>": how a token is compared and stored. */
export function tokenKey(chain: string, address: string): string {
  return isChainKey(chain) && CHAINS[chain].kind === "evm" ? `${chain}:${address.toLowerCase()}` : `${chain}:${address}`;
}

/** The file to publish for one jar, as the edit page shows it. */
export function jarFileFor(jar: Pick<Jar, "slug" | "wallets" | "burn">): string {
  const entry: Record<string, unknown> = { slug: jar.slug };
  if (jar.wallets.evm) entry.evm = jar.wallets.evm.address;
  if (jar.wallets.solana) entry.solana = jar.wallets.solana.address;
  if (jar.burn) entry.tokens = [{ chain: jar.burn.chain, address: jar.burn.token }];
  return `${JSON.stringify({ jars: [entry] }, null, 2)}\n`;
}

/** `tokens`: the project's tokens the entry lists (tokenKey form), for Buy & burn. */
export type JarFileMatch = { ok: true; tokens: string[] } | { ok: false; reason: string };

/** Does this file vouch for the jar: its slug, with every receiving wallet it has? */
export function matchJarFile(text: string, jar: Pick<Jar, "slug" | "wallets">): JarFileMatch {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { ok: false, reason: "The file is not valid JSON" };
  }
  const list = (data as { jars?: unknown } | null)?.jars;
  if (!Array.isArray(list)) return { ok: false, reason: 'The file has no "jars" list' };
  if (list.length > MAX_ENTRIES) return { ok: false, reason: `The file lists more than ${MAX_ENTRIES} jars` };
  const entry = list.find((e) => typeof e === "object" && e !== null && typeof (e as { slug?: unknown }).slug === "string" && (e as { slug: string }).slug.trim().toLowerCase() === jar.slug) as
    | Record<string, unknown>
    | undefined;
  if (!entry) return { ok: false, reason: `The file does not list the jar "${jar.slug}"` };

  if (jar.wallets.evm) {
    const listed = typeof entry.evm === "string" ? entry.evm.trim() : "";
    if (!listed) return { ok: false, reason: "The file does not list the jar's EVM wallet" };
    if (!isAddress(listed, { strict: false }) || listed.toLowerCase() !== jar.wallets.evm.address.toLowerCase()) {
      return { ok: false, reason: "The file lists another EVM wallet than the jar has" };
    }
  }
  if (jar.wallets.solana) {
    const listed = typeof entry.solana === "string" ? entry.solana.trim() : "";
    if (!listed) return { ok: false, reason: "The file does not list the jar's Solana wallet" };
    if (listed !== jar.wallets.solana.address) return { ok: false, reason: "The file lists another Solana wallet than the jar has" };
  }
  const tokens = (Array.isArray(entry.tokens) ? entry.tokens : [])
    .slice(0, 20)
    .filter((t): t is { chain: string; address: string } => typeof t?.chain === "string" && typeof t?.address === "string" && isChainKey(t.chain))
    .map((t) => tokenKey(t.chain, t.address.trim()));
  return { ok: true, tokens };
}
