/**
 * The owner registry (OWNER_REGISTRY_URL): an outside service, such as a launchpad, that
 * knows who owns a token.
 *
 *   GET <url>?chain=<chainKey>&token=<address>
 *   200 {"owners":[{"address":"...","source":"launch"|"claim"}]}
 *
 * The answer only ever opens plain tips for a jar that already holds one of those wallets
 * (which signed for the jar). Anything else than a well-formed answer counts as "no owner":
 * a lookup never fails a page load.
 */

import { CHAINS, type ChainKey } from "@tipjar/core";

export interface TokenOwner {
  address: string;
  source: "launch" | "claim";
}

export interface OwnerRegistry {
  /** The wallets that own this token; empty when none are known or the registry cannot be asked. */
  owners(chain: ChainKey, token: string): Promise<TokenOwner[]>;
}

export const OWNER_TIMEOUT_MS = 5_000;
export const OWNER_MAX_BYTES = 64 * 1024;
export const OWNER_TTL_MS = 5 * 60_000;
export const OWNER_FAILED_TTL_MS = 30_000;
export const OWNER_CACHE_MAX = 5_000;

/** For an instance with no registry: only the tipjar.json file proves a token. */
export const noOwnerRegistry: OwnerRegistry = { owners: async () => [] };

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The owners in a registry answer. Throws unless every part of it has the expected shape. */
function parseOwners(chain: ChainKey, json: unknown): TokenOwner[] {
  const list = (json as { owners?: unknown } | null)?.owners;
  if (!Array.isArray(list)) throw new Error("no owners list");
  const address = CHAINS[chain].kind === "evm" ? EVM_ADDRESS : SOLANA_ADDRESS;
  return list.map((o) => {
    const owner = o as Partial<TokenOwner> | null;
    if (typeof owner?.address !== "string" || !address.test(owner.address)) throw new Error("bad owner address");
    if (owner.source !== "launch" && owner.source !== "claim") throw new Error("bad owner source");
    return { address: owner.address, source: owner.source };
  });
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > OWNER_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error("answer too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createOwnerRegistry(deps: { url: string; fetch?: typeof fetch; now?: () => number; timeoutMs?: number }): OwnerRegistry {
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { until: number; owners: Promise<TokenOwner[]> }>();

  async function load(chain: ChainKey, token: string): Promise<TokenOwner[]> {
    const url = new URL(deps.url);
    url.searchParams.set("chain", chain);
    url.searchParams.set("token", token);
    // No redirects: the configured address (https on mainnet) is the one that answers.
    const res = await f(url.toString(), {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(deps.timeoutMs ?? OWNER_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`answered ${res.status}`);
    }
    return parseOwners(chain, JSON.parse(await readCapped(res)));
  }

  return {
    owners(chain, token) {
      const key = `${chain}:${token}`;
      const hit = cache.get(key);
      if (hit && hit.until > now()) return hit.owners;
      cache.delete(key);
      if (cache.size >= OWNER_CACHE_MAX) cache.delete(cache.keys().next().value!);
      // While it loads, everyone waits for the same request.
      const entry = { until: Infinity, owners: Promise.resolve<TokenOwner[]>([]) };
      entry.owners = load(chain, token).then(
        (owners) => {
          entry.until = now() + OWNER_TTL_MS;
          return owners;
        },
        (e) => {
          entry.until = now() + OWNER_FAILED_TTL_MS;
          console.warn("owner registry", key, (e as Error).message);
          return [];
        },
      );
      cache.set(key, entry);
      return entry.owners;
    },
  };
}
