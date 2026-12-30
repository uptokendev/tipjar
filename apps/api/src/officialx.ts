/**
 * A coin's official X account, from public data only. This decides who may open beers on a coin
 * jar (see xowner.ts), so every source is read strictly and anything unclear counts as "no
 * account" or "could not read", never as a guess.
 *
 * Where it comes from, in this order:
 * 1. Solana: the token's own metadata. The Token-2022 metadata extension of the mint, else the
 *    Metaplex metadata account; its `uri` JSON, fields `twitter`, `x`, `extensions.twitter`,
 *    `extensions.x`. pump.fun and most launchpads write the coin's X there at launch.
 * 2. Solana when the metadata names no profile, and every EVM chain: the DexScreener token
 *    profile (`info.socials`, type `twitter`) of the token's pairs on its chain.
 *
 * Only a profile link counts (xhandle.ts). Two different profiles in one source: no account.
 * The metadata wins when it names a profile; a metadata read that fails is a failure (the
 * DexScreener answer is not used then, it might differ from the metadata the coin really has).
 *
 * Fetches: https only, public addresses only (safefetch.ts), 5 s and 64 KB for a metadata file,
 * 5 s and 512 KB for DexScreener. ipfs:// and ar:// links go through public gateways; a metadata
 * file on IPFS that one gateway does not serve is tried on the next (IPFS_GATEWAYS, at most 3 reads
 * in 12 s). Answers are kept 5 minutes (a failure 30 s); `fresh` reads again, as an approval does.
 */

import { PublicKey } from "@solana/web3.js";
import { CHAINS, rpcUrl, type ChainKey, type Network } from "@tipjar/core";
import { FetchFailure, safeFetch, type FetchedFile, type SafeFetchOptions } from "./safefetch.js";
import { parseXLink, sameHandle } from "./xhandle.js";

export type OfficialXSource = "metadata" | "dexscreener";
/** Why a coin has no official X: no link at all, an X Community, a single post, another kind of link, or two accounts. */
export type NoXReason = "none" | "community" | "post" | "other" | "conflict";

export type OfficialX =
  | { status: "found"; handle: string; source: OfficialXSource }
  | { status: "none"; reason: NoXReason }
  | { status: "failed"; reason: string };

export const METADATA_MAX_BYTES = 64 * 1024;
export const DEXSCREENER_MAX_BYTES = 512 * 1024;
export const LOOKUP_TIMEOUT_MS = 5_000;
export const OFFICIAL_TTL_MS = 5 * 60_000;
export const OFFICIAL_FAILED_TTL_MS = 30_000;
const CACHE_MAX = 5_000;

/** DexScreener's chain ids (api.dexscreener.com/tokens/v1/<id>/<address>). */
export const DEXSCREENER_CHAIN: Record<ChainKey, string> = {
  solana: "solana",
  ethereum: "ethereum",
  base: "base",
  arbitrum: "arbitrum",
  bnb: "bsc",
  robinhood: "robinhood",
};

export const METAPLEX_PROGRAM = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PZnbjEcdtQSp7fW";
const TOKEN_METADATA_EXTENSION = 19;
const ARWEAVE_GATEWAY = "https://arweave.net/";

/**
 * Public IPFS gateways for a metadata file on IPFS, tried in this order after the link the token
 * names (or first, for an ipfs:// link). Each answered a real pump.fun metadata file on 2026-12-30;
 * ipfs.io (the gateway pump.fun links to) answered 429 then, so it comes last.
 */
export const IPFS_GATEWAYS = ["ipfs.filebase.io", "4everland.io", "gateway.pinata.cloud", "ipfs.io"] as const;
/** At most this many reads of one metadata file on IPFS, together within METADATA_BUDGET_MS. */
export const IPFS_MAX_ATTEMPTS = 3;
export const METADATA_BUDGET_MS = 12_000;
/** An attempt with less time left than this is not started. */
const MIN_ATTEMPT_MS = 1_000;

// CIDv0: base58btc sha2-256 multihash. CIDv1: lowercase base32 ("b"), whose first byte (version 1) reads "a".
const CID_V0 = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;
const CID_V1 = /^ba[a-z2-7]{56,110}$/;
const PATH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

export interface IpfsFile {
  cid: string;
  /** "" or "/a/b": plain segments only. */
  path: string;
}

const isCid = (s: string) => CID_V0.test(s) || CID_V1.test(s);

/** "/a/b" from segments after the CID, or null when one is not a plain name. A trailing slash is dropped. */
function ipfsSubPath(segments: string[]): string | null {
  if (segments.length && segments[segments.length - 1] === "") segments = segments.slice(0, -1);
  if (segments.length > 10 || !segments.every((seg) => PATH_SEGMENT.test(seg))) return null;
  return segments.map((seg) => `/${seg}`).join("");
}

/**
 * The IPFS file a metadata link points at: ipfs://<cid>[/path] (also ipfs://ipfs/<cid>),
 * https://<host>/ipfs/<cid>[/path], or https://<cidv1>.ipfs.<host>[/path]. Null for anything
 * else, or when the CID or a path segment is not strictly valid.
 */
export function ipfsFile(uri: string): IpfsFile | null {
  const value = uri.trim();
  if (value.length > 500) return null;
  if (value.startsWith("ipfs://")) {
    const parts = value.slice(7).replace(/^ipfs\//, "").split("/");
    const cid = parts[0]!;
    const path = ipfsSubPath(parts.slice(1));
    return isCid(cid) && path !== null ? { cid, path } : null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return null;
  const sub = /^(ba[a-z2-7]+)\.ipfs\.[a-z0-9.-]+$/.exec(url.hostname);
  const segments = url.pathname.split("/").slice(1);
  if (sub) {
    const path = ipfsSubPath(segments[0] === "" ? [] : segments);
    return CID_V1.test(sub[1]!) && path !== null ? { cid: sub[1]!, path } : null;
  }
  if (segments[0] !== "ipfs" || segments.length < 2) return null;
  const path = ipfsSubPath(segments.slice(2));
  return isCid(segments[1]!) && path !== null ? { cid: segments[1]!, path } : null;
}

const gatewayUrl = (gateway: string, f: IpfsFile) => `https://${gateway}/ipfs/${f.cid}${f.path}`;

/**
 * Where to read a metadata `uri` from, in order: the link itself (https; ipfs:// through the first
 * gateway; ar:// through arweave.net), then for a file on IPFS the same CID and path on the other
 * gateways, IPFS_MAX_ATTEMPTS in all. Empty when the link may not be read.
 */
export function metadataUrls(uri: string): string[] {
  const first = metadataUrl(uri);
  if (!first) return [];
  const f = ipfsFile(uri);
  if (!f) return [first];
  const host = new URL(first).hostname;
  const rest = IPFS_GATEWAYS.filter((g) => g !== host).map((g) => gatewayUrl(g, f));
  return [first, ...rest].slice(0, IPFS_MAX_ATTEMPTS);
}

/** A gateway may hand a CID on to its own <cid>.ipfs. subdomain (4everland.io, dweb.link do). */
export function gatewayRedirect(site: string, host: string): boolean {
  if (!(IPFS_GATEWAYS as readonly string[]).includes(site) || !host.endsWith(`.ipfs.${site}`)) return false;
  return CID_V1.test(host.slice(0, -`.ipfs.${site}`.length));
}

export interface SolanaAccount {
  owner: string;
  data: Buffer;
}

/** The accounts at these addresses (null where there is none). Throws when the RPC cannot be asked. */
export type SolanaAccountReader = (addresses: string[]) => Promise<(SolanaAccount | null)[]>;

export type JsonFetcher = (url: string, opts: { maxBytes: number; timeoutMs?: number }) => Promise<FetchedFile>;

export interface OfficialXService {
  lookup(chain: ChainKey, token: string, opts?: { fresh?: boolean }): Promise<OfficialX>;
}

/** Reads accounts over the instance's own Solana RPC (RPC_SOLANA), one call for all of them. */
export function rpcSolanaAccounts(network: Network, overrides: Partial<Record<ChainKey, string>>, f: typeof fetch = fetch): SolanaAccountReader {
  return async (addresses) => {
    const res = await f(rpcUrl("solana", network, overrides), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [addresses, { encoding: "base64", commitment: "confirmed" }] }),
      redirect: "error",
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Solana RPC answered ${res.status}`);
    const json = (await res.json()) as { result?: { value?: unknown } };
    const value = json?.result?.value;
    if (!Array.isArray(value) || value.length !== addresses.length) throw new Error("Solana RPC gave no account list");
    return value.map((a) => {
      if (a === null) return null;
      const acc = a as { owner?: unknown; data?: unknown };
      if (typeof acc.owner !== "string" || !Array.isArray(acc.data) || typeof acc.data[0] !== "string" || acc.data[1] !== "base64") {
        throw new Error("Solana RPC gave an account in an unknown shape");
      }
      return { owner: acc.owner, data: Buffer.from(acc.data[0], "base64") };
    });
  };
}

/**
 * The default fetcher: safefetch with its SSRF guards. Arweave may hand a file on to its own
 * subdomains, an IPFS gateway to the CID's subdomain on itself.
 */
export const safeJsonFetcher: JsonFetcher = (url, { maxBytes, timeoutMs }) => {
  const opts: SafeFetchOptions = {
    maxBytes,
    timeoutMs: timeoutMs ?? LOOKUP_TIMEOUT_MS,
    accept: "application/json",
    redirectAllowed: (site, host) => host.replace(/^www\./, "") === site || (site === "arweave.net" && host.endsWith(".arweave.net")) || gatewayRedirect(site, host),
  };
  return safeFetch(url, opts);
};

/** A Borsh string (u32 length, bytes) at `at`. Metaplex pads with zero bytes, which are dropped. */
function borshString(data: Buffer, at: number, max: number): { value: string; next: number } {
  if (at + 4 > data.length) throw new Error("metadata ends early");
  const len = data.readUInt32LE(at);
  if (len > max || at + 4 + len > data.length) throw new Error("metadata string too long");
  return { value: data.subarray(at + 4, at + 4 + len).toString("utf8").replace(/\0+$/g, "").trim(), next: at + 4 + len };
}

/** The `uri` of a Metaplex metadata account for `mint`, or null if the account is not one for it. */
export function metaplexUri(acc: SolanaAccount | null, mint: string): string | null {
  if (!acc || acc.owner !== METAPLEX_PROGRAM || acc.data.length < 65 || acc.data[0] !== 4) return null; // key 4: MetadataV1
  if (new PublicKey(acc.data.subarray(33, 65)).toBase58() !== mint) return null;
  const name = borshString(acc.data, 65, 200);
  const symbol = borshString(acc.data, name.next, 50);
  return borshString(acc.data, symbol.next, 2048).value || null;
}

/** The `uri` in a Token-2022 mint's own metadata extension, or null if it has none. */
export function token2022Uri(acc: SolanaAccount | null, mint: string): string | null {
  // Base mint (82 bytes) padded to 165, then the account type (1 = mint), then type-length-value entries.
  if (!acc || acc.owner !== TOKEN_2022_PROGRAM || acc.data.length <= 166 || acc.data[165] !== 1) return null;
  let at = 166;
  while (at + 4 <= acc.data.length) {
    const type = acc.data.readUInt16LE(at);
    const len = acc.data.readUInt16LE(at + 2);
    const start = at + 4;
    if (start + len > acc.data.length) throw new Error("mint extension runs past the account");
    if (type === TOKEN_METADATA_EXTENSION) {
      const value = acc.data.subarray(start, start + len);
      // update authority (32), mint (32), name, symbol, uri.
      if (value.length < 64 || new PublicKey(value.subarray(32, 64)).toBase58() !== mint) return null;
      const name = borshString(value, 64, 1024);
      const symbol = borshString(value, name.next, 1024);
      return borshString(value, symbol.next, 2048).value || null;
    }
    if (type === 0) break; // uninitialized: no more entries
    at = start + len;
  }
  return null;
}

/** Where to read a metadata `uri` from first: https as it is, ipfs:// and ar:// through a gateway. Else null. */
export function metadataUrl(uri: string): string | null {
  const value = uri.trim();
  if (value.startsWith("ipfs://")) {
    const f = ipfsFile(value);
    return f ? gatewayUrl(IPFS_GATEWAYS[0], f) : null;
  }
  if (value.startsWith("ar://")) {
    const id = value.slice(5);
    return /^[A-Za-z0-9_-]{43}$/.test(id) ? `${ARWEAVE_GATEWAY}${id}` : null;
  }
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** Not a lookup result: the source could not be read, so nothing may be decided from it. */
class LookupFailed extends Error {}

type SourceAnswer = { handle: string } | { handle: null; reason: NoXReason };

/** Profile handles and other X links found in one source. */
function judge(links: unknown[]): SourceAnswer {
  const handles: string[] = [];
  const kinds = new Set<NoXReason>();
  for (const raw of links) {
    const link = parseXLink(raw);
    if (!link) continue;
    if (link.ok) {
      if (!handles.some((h) => sameHandle(h, link.handle))) handles.push(link.handle);
    } else kinds.add(link.kind);
  }
  if (handles.length > 1) return { handle: null, reason: "conflict" };
  if (handles.length === 1) return { handle: handles[0]! };
  // The most telling reason first.
  for (const k of ["community", "post", "other"] as const) if (kinds.has(k)) return { handle: null, reason: k };
  return { handle: null, reason: "none" };
}

function parseJson(file: FetchedFile, what: string): unknown {
  if (file.status !== 200) throw new LookupFailed(`${what} answered ${file.status}`);
  try {
    return JSON.parse(file.body);
  } catch {
    throw new LookupFailed(`${what} is not JSON`);
  }
}

export function createOfficialX(deps: { network: Network; solanaAccounts: SolanaAccountReader; fetchJson?: JsonFetcher; now?: () => number }): OfficialXService {
  const fetchJson = deps.fetchJson ?? safeJsonFetcher;
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { until: number; answer: Promise<OfficialX> }>();

  const get = async (url: string, maxBytes: number, what: string, timeoutMs?: number): Promise<unknown> => {
    let file: FetchedFile;
    try {
      file = await fetchJson(url, timeoutMs === undefined ? { maxBytes } : { maxBytes, timeoutMs });
    } catch (e) {
      throw new LookupFailed(`${what}: ${e instanceof FetchFailure ? e.message : "could not be read"}`);
    }
    return parseJson(file, what);
  };

  /**
   * The token's metadata file. On IPFS a failed read (no answer, timeout, any status but 200, not
   * a JSON object) tries the same CID on the next gateway: the CID fixes the content, so one
   * gateway's failure says nothing about the file. Throws LookupFailed when no read worked.
   */
  async function readMetadataFile(uri: string): Promise<Record<string, unknown>> {
    const urls = metadataUrls(uri);
    if (!urls.length) throw new LookupFailed("the metadata link is not https"); // a file we may not read could name another X
    const deadline = now() + METADATA_BUDGET_MS;
    const failures: string[] = [];
    for (const [i, url] of urls.entries()) {
      const left = deadline - now();
      if (i > 0 && left < MIN_ATTEMPT_MS) break;
      try {
        const json = await get(url, METADATA_MAX_BYTES, `the metadata file (${new URL(url).hostname})`, Math.min(LOOKUP_TIMEOUT_MS, left));
        if (!json || typeof json !== "object" || Array.isArray(json)) throw new LookupFailed(`the metadata file (${new URL(url).hostname}) is not a JSON object`);
        return json as Record<string, unknown>;
      } catch (e) {
        if (!(e instanceof LookupFailed)) throw e;
        failures.push(e.message);
      }
    }
    throw new LookupFailed(failures.join("; "));
  }

  /** The X the token's own metadata names. Throws LookupFailed when it cannot be read. */
  async function fromMetadata(mint: string): Promise<SourceAnswer> {
    const metaplex = PublicKey.findProgramAddressSync(
      [Buffer.from("metadata"), new PublicKey(METAPLEX_PROGRAM).toBuffer(), new PublicKey(mint).toBuffer()],
      new PublicKey(METAPLEX_PROGRAM),
    )[0].toBase58();
    let accounts: (SolanaAccount | null)[];
    try {
      accounts = await deps.solanaAccounts([mint, metaplex]);
    } catch (e) {
      throw new LookupFailed(`Solana RPC: ${(e as Error).message}`);
    }
    let uri: string | null;
    try {
      uri = token2022Uri(accounts[0] ?? null, mint) ?? metaplexUri(accounts[1] ?? null, mint);
    } catch (e) {
      throw new LookupFailed(`token metadata: ${(e as Error).message}`);
    }
    if (!uri) return { handle: null, reason: "none" }; // the token has no metadata file
    const m = await readMetadataFile(uri);
    const ext = m.extensions && typeof m.extensions === "object" && !Array.isArray(m.extensions) ? (m.extensions as Record<string, unknown>) : {};
    return judge([m.twitter, m.x, ext.twitter, ext.x]);
  }

  /** The X on the token's DexScreener profile. Throws LookupFailed when it cannot be read. */
  async function fromDexScreener(chain: ChainKey, token: string): Promise<SourceAnswer> {
    // DexScreener lists mainnet pairs only; a testnet address could match another coin there.
    if (deps.network !== "mainnet") return { handle: null, reason: "none" };
    const dsChain = DEXSCREENER_CHAIN[chain];
    const json = await get(`https://api.dexscreener.com/tokens/v1/${dsChain}/${token}`, DEXSCREENER_MAX_BYTES, "DexScreener");
    if (!Array.isArray(json)) throw new LookupFailed("DexScreener gave no pair list");
    const evm = CHAINS[chain].kind === "evm";
    const same = (a: unknown) => typeof a === "string" && (evm ? a.toLowerCase() === token.toLowerCase() : a === token);
    const links: unknown[] = [];
    for (const pair of json) {
      const p = pair as { chainId?: unknown; baseToken?: { address?: unknown }; info?: { socials?: unknown } } | null;
      // Only pairs of this token on this chain: a pair's info is its base token's.
      if (!p || typeof p !== "object" || p.chainId !== dsChain || !same(p.baseToken?.address)) continue;
      const socials = p.info?.socials;
      if (!Array.isArray(socials)) continue;
      for (const s of socials) {
        const social = s as { type?: unknown; platform?: unknown; url?: unknown; handle?: unknown } | null;
        const type = typeof social?.type === "string" ? social.type : social?.platform;
        if (type !== "twitter") continue;
        links.push(social?.url ?? social?.handle);
      }
    }
    return judge(links);
  }

  async function load(chain: ChainKey, token: string): Promise<OfficialX> {
    try {
      let first: SourceAnswer | null = null;
      if (CHAINS[chain].kind === "solana") {
        first = await fromMetadata(token);
        if (first.handle !== null) return { status: "found", handle: first.handle, source: "metadata" };
        // Two accounts in the metadata: unclear, and the metadata comes first.
        if (first.reason === "conflict") return { status: "none", reason: "conflict" };
      }
      const dex = await fromDexScreener(chain, token);
      if (dex.handle !== null) return { status: "found", handle: dex.handle, source: "dexscreener" };
      const reasons = [first && first.handle === null ? first.reason : "none", dex.reason];
      for (const r of ["conflict", "community", "post", "other"] as const) if (reasons.includes(r)) return { status: "none", reason: r };
      return { status: "none", reason: "none" };
    } catch (e) {
      if (e instanceof LookupFailed) {
        console.warn("official X", `${chain}:${token}`, e.message);
        return { status: "failed", reason: e.message };
      }
      throw e;
    }
  }

  return {
    lookup(chain, token, opts) {
      const key = `${chain}:${token}`;
      const t = now();
      const hit = cache.get(key);
      if (hit && hit.until > t && !opts?.fresh) return hit.answer;
      cache.delete(key);
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      const entry = { until: Infinity, answer: load(chain, token) };
      cache.set(key, entry);
      entry.answer.then(
        (a) => (entry.until = now() + (a.status === "failed" ? OFFICIAL_FAILED_TTL_MS : OFFICIAL_TTL_MS)),
        () => cache.get(key) === entry && cache.delete(key),
      );
      return entry.answer;
    },
  };
}
