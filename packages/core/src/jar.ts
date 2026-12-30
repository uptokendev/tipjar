/**
 * A jar: who the project is and where tips go.
 *
 * In this first version jars are static JSON files. The hosted create flow (with a
 * signature per wallet) comes next and stores the same shape.
 */

import { getAddress, isAddress } from "viem";
import { TOKENS } from "./assets.js";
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
  /**
   * Buy & burn: a tip can buy this token on its chain and burn it. `tipsOff`: the jar
   * offers only Buy & burn, no plain tips to its wallets.
   */
  burn?: JarBurn;
  /** The coin this jar is for. With Buy & burn it can only be that token (see jarCoin). */
  coin?: JarCoin;
}

export interface JarCoin {
  chain: ChainKey;
  /** EVM: checksummed contract address. Solana: the mint, base58. */
  token: string;
}

export interface JarBurn extends JarCoin {
  tipsOff?: boolean;
}

/** The coin a jar names: `coin`, else its Buy & burn token. */
export function jarCoin(jar: Pick<Jar, "coin" | "burn">): JarCoin | undefined {
  const named = jar.coin ?? jar.burn;
  return named && { chain: named.chain, token: named.token };
}

/** Native coins and their wrapped forms, which there is no sense in burning. */
const NOT_BURNABLE = new Set(
  [
    "So11111111111111111111111111111111111111112", // wrapped SOL
    "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", // WETH (Ethereum)
    "0x4200000000000000000000000000000000000006", // WETH (Base)
    "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", // WETH (Arbitrum)
    "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", // WBNB
    "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE", // the aggregators' "native coin" marker
  ].map((a) => a.toLowerCase()),
);

/** Validates a Buy & burn setting. The token must not be a coin tips are paid in. */
export function parseJarBurn(input: unknown): JarBurn | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object") throw new JarError("Buy & burn must be an object");
  const raw = input as Record<string, unknown>;
  const { chain, token } = parseToken(raw, "Pick the network of the token to burn");
  if (raw.tipsOff !== undefined && typeof raw.tipsOff !== "boolean") throw new JarError("tipsOff must be true or false");
  return { chain, token, ...(raw.tipsOff ? { tipsOff: true } : {}) };
}

/** Validates the coin a jar is for, by the same rules as a Buy & burn token. */
export function parseJarCoin(input: unknown): JarCoin | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object") throw new JarError("The coin must be an object");
  return parseToken(input as Record<string, unknown>, "Pick the network of the coin");
}

/** A project token on one of our chains, with the address in its usual form. */
function parseToken(raw: Record<string, unknown>, noChain: string): JarCoin {
  const chain = raw.chain;
  if (!isChainKey(chain)) throw new JarError(noChain);
  const given = typeof raw.token === "string" ? raw.token.trim() : "";
  let token: string;
  if (CHAINS[chain].kind === "evm") {
    if (!isAddress(given, { strict: false })) throw new JarError("That is not a token contract address");
    const body = given.slice(2);
    if (body !== body.toLowerCase() && body !== body.toUpperCase() && !isAddress(given, { strict: true })) {
      throw new JarError("That token address has a typo (its checksum does not match)");
    }
    token = getAddress(given);
  } else {
    token = parseSolanaAddress(given).toBase58();
  }
  const stable = [...TOKENS[chain].mainnet, ...TOKENS[chain].testnet].some((t) => t.address.toLowerCase() === token.toLowerCase());
  if (stable || NOT_BURNABLE.has(token.toLowerCase())) throw new JarError("Pick the project's own token, not a stablecoin or the network's coin");
  return { chain, token };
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

/** A logo uploaded to a copy of the site run on this machine (http://localhost/logos/...). */
const isLocalLogo = (url: URL) =>
  url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1") && /^\/logos\/[0-9a-f]{64}\.png$/.test(url.pathname);

function cleanUrl(value: unknown, field: string, alsoAllow?: (url: URL) => boolean): string | undefined {
  const v = cleanText(value, field, 300);
  if (!v) return undefined;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new JarError(`${field} is not a valid link`);
  }
  if (url.protocol !== "https:" && !alsoAllow?.(url)) throw new JarError(`${field} must start with https://`);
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
  const burn = parseJarBurn(raw.burn);
  const coin = parseJarCoin(raw.coin);
  if (burn && coin && (burn.chain !== coin.chain || burn.token !== coin.token)) {
    throw new JarError("The coin of this jar and its Buy & burn token must be the same");
  }

  return {
    slug,
    name: cleanText(raw.name, "Name", 60, true)!,
    description: cleanText(raw.description, "Description", 280),
    logoUrl: cleanUrl(raw.logoUrl, "Logo", isLocalLogo),
    links: {
      website: cleanUrl(links.website, "Website"),
      x: cleanUrl(links.x, "X link"),
      github: cleanUrl(links.github, "GitHub link"),
    },
    wallets,
    ...(burn ? { burn } : {}),
    ...(coin ? { coin } : {}),
  };
}

/** The chains this jar accepts plain tips on, Solana first (none when tips are switched off). */
export function jarChains(jar: Jar): ChainKey[] {
  if (jar.burn?.tipsOff) return [];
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
