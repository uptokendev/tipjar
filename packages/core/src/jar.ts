/**
 * A jar: who the project is and where tips go.
 *
 * In this first version jars are static JSON files. The hosted create flow (with a
 * signature per wallet) comes next and stores the same shape.
 */

import { CHAINS, EVM_CHAIN_KEYS, isChainKey, type ChainKey, type EvmChainKey } from "./chains.js";
import { normalizeEvmAddress } from "./evm.js";
import { parseSolanaAddress } from "./solana.js";

export interface Jar {
  /** URL name: lowercase letters, digits and dashes, 3 to 40 characters. */
  slug: string;
  name: string;
  description?: string;
  logoUrl?: string;
  links?: { website?: string; x?: string; github?: string };
  wallets: {
    /** One EVM address, and the EVM chains it accepts tips on. */
    evm?: { address: string; chains: EvmChainKey[] };
    solana?: { address: string };
  };
}

export class JarError extends Error {}

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;

function cleanText(value: unknown, field: string, max: number, required = false): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw new JarError(`${field} is required`);
    return undefined;
  }
  if (typeof value !== "string") throw new JarError(`${field} must be text`);
  const v = value.trim();
  if (required && !v) throw new JarError(`${field} is required`);
  if (v.length > max) throw new JarError(`${field} is longer than ${max} characters`);
  return v || undefined;
}

function cleanUrl(value: unknown, field: string): string | undefined {
  const v = cleanText(value, field, 300);
  if (!v) return undefined;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new JarError(`${field} is not a valid link`);
  }
  if (url.protocol !== "https:") throw new JarError(`${field} must start with https://`);
  return url.toString();
}

/** Validates untrusted jar JSON and returns a clean copy with checksummed addresses. */
export function parseJar(input: unknown): Jar {
  if (!input || typeof input !== "object") throw new JarError("Jar must be an object");
  const raw = input as Record<string, unknown>;

  const slug = cleanText(raw.slug, "Slug", 40, true)!;
  if (!SLUG_RE.test(slug)) throw new JarError("Slug may only use a-z, 0-9 and dashes, 3 to 40 characters");

  const links = (raw.links ?? {}) as Record<string, unknown>;
  const walletsRaw = (raw.wallets ?? {}) as Record<string, unknown>;
  const wallets: Jar["wallets"] = {};

  if (walletsRaw.evm) {
    const evm = walletsRaw.evm as Record<string, unknown>;
    const chains = Array.isArray(evm.chains) ? evm.chains : [];
    const clean = [...new Set(chains)].filter((c): c is EvmChainKey => isChainKey(c) && CHAINS[c as ChainKey].kind === "evm");
    if (clean.length !== chains.length) throw new JarError(`EVM chains must be some of: ${EVM_CHAIN_KEYS.join(", ")}`);
    if (clean.length === 0) throw new JarError("Pick at least one EVM chain");
    wallets.evm = { address: normalizeEvmAddress(String(evm.address ?? "")), chains: clean };
  }
  if (walletsRaw.solana) {
    const sol = walletsRaw.solana as Record<string, unknown>;
    wallets.solana = { address: parseSolanaAddress(String(sol.address ?? "")).toBase58() };
  }
  if (!wallets.evm && !wallets.solana) throw new JarError("Add at least one wallet");

  return {
    slug,
    name: cleanText(raw.name, "Name", 60, true)!,
    description: cleanText(raw.description, "Description", 280),
    logoUrl: cleanUrl(raw.logoUrl, "Logo"),
    links: {
      website: cleanUrl(links.website, "Website"),
      x: cleanUrl(links.x, "X link"),
      github: cleanUrl(links.github, "GitHub link"),
    },
    wallets,
  };
}

/** The chains this jar accepts tips on, Solana first. */
export function jarChains(jar: Jar): ChainKey[] {
  const out: ChainKey[] = [];
  if (jar.wallets.solana) out.push("solana");
  if (jar.wallets.evm) out.push(...EVM_CHAIN_KEYS.filter((k) => jar.wallets.evm!.chains.includes(k)));
  return out;
}

/** The receiving address for a chain, or undefined if the jar does not accept it. */
export function jarRecipient(jar: Jar, chain: ChainKey): string | undefined {
  if (chain === "solana") return jar.wallets.solana?.address;
  return jar.wallets.evm?.chains.includes(chain) ? jar.wallets.evm.address : undefined;
}
