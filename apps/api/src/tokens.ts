/**
 * What we know about a Buy & burn token: its symbol and decimals (read from chain), and on
 * EVM a honeypot / tax check from GoPlus (free, no key). Cached for 30 minutes.
 *
 * GoPlus is advice from a third party: a honeypot or a token that cannot be bought is
 * refused; a high buy tax is shown. Robinhood Chain is not covered by GoPlus.
 */

import { CHAINS, JUPITER_API, KYBER_API, KYBER_NATIVE, networkInfo, rpcUrl, WSOL_MINT, type ChainKey, type EvmChainKey, type Network } from "@tipjar/core";

const KYBER_CHAIN_SLUG: Record<EvmChainKey, string> = { ethereum: "ethereum", bnb: "bsc", base: "base", arbitrum: "arbitrum", robinhood: "robinhood" };
import { Connection, PublicKey } from "@solana/web3.js";
import { createPublicClient, erc20Abi, http, type PublicClient } from "viem";

export interface TokenRisk {
  honeypot: boolean;
  cannotBuy: boolean;
  /** Percent, e.g. 5 for 5%. */
  buyTax: number | null;
  sellTax: number | null;
}

export interface TokenInfo {
  chain: ChainKey;
  token: string;
  exists: boolean;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  /** null: not checked (Solana, Robinhood, or GoPlus did not answer). */
  risk: TokenRisk | null;
  /** Why a Buy & burn of this token is refused, if it is. */
  refused: string | null;
}

const TTL_MS = 30 * 60_000;
const GOPLUS_CHAIN: Partial<Record<EvmChainKey, number>> = { ethereum: 1, bnb: 56, base: 8453, arbitrum: 42161 };

export function createTokenInfo(deps: { network: Network; overrides: Partial<Record<ChainKey, string>>; fetch?: typeof fetch; now?: () => number }) {
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; info: Promise<TokenInfo> }>();
  const evm = new Map<EvmChainKey, PublicClient>();
  let sol: Connection | undefined;

  const client = (chain: EvmChainKey) => {
    let c = evm.get(chain);
    if (!c) {
      c = createPublicClient({ transport: http(rpcUrl(chain, deps.network, deps.overrides), { timeout: 10_000 }) }) as PublicClient;
      evm.set(chain, c);
    }
    return c;
  };

  async function goplus(chain: EvmChainKey, token: string): Promise<TokenRisk | null> {
    const id = GOPLUS_CHAIN[chain];
    if (!id || deps.network !== "mainnet") return null;
    try {
      const res = await f(`https://api.gopluslabs.io/api/v1/token_security/${id}?contract_addresses=${token.toLowerCase()}`, { signal: AbortSignal.timeout(8_000) });
      const json = (await res.json()) as { result?: Record<string, Record<string, string>> };
      const r = json.result?.[token.toLowerCase()];
      if (!r) return null;
      const pct = (v: string | undefined) => (v === undefined || v === "" ? null : Math.round(Number(v) * 1000) / 10);
      return { honeypot: r.is_honeypot === "1", cannotBuy: r.cannot_buy === "1", buyTax: pct(r.buy_tax), sellTax: pct(r.sell_tax) };
    } catch {
      return null;
    }
  }

  async function load(chain: ChainKey, token: string): Promise<TokenInfo> {
    const base = { chain, token, symbol: null, name: null, decimals: null, risk: null, refused: null };
    if (CHAINS[chain].kind === "solana") {
      sol ??= new Connection(rpcUrl("solana", deps.network, deps.overrides), "confirmed");
      const acc = await sol.getAccountInfo(new PublicKey(token));
      const isMint = !!acc && acc.data.length >= 82 && (acc.owner.toBase58() === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" || acc.owner.toBase58() === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PZnbjEcdtQSp7fW");
      if (!isMint) return { ...base, exists: false, refused: "This address is not a token on Solana" };
      return { ...base, exists: true, decimals: acc!.data[44]! };
    }
    const c = client(chain as EvmChainKey);
    const address = token as `0x${string}`;
    const code = await c.getCode({ address });
    if (!code || code === "0x") return { ...base, exists: false, refused: `There is no token at this address on ${networkInfo(chain, deps.network).name}` };
    const [symbol, name, decimals] = await Promise.all([
      c.readContract({ address, abi: erc20Abi, functionName: "symbol" }).catch(() => null),
      c.readContract({ address, abi: erc20Abi, functionName: "name" }).catch(() => null),
      c.readContract({ address, abi: erc20Abi, functionName: "decimals" }).catch(() => null),
    ]);
    if (decimals === null) return { ...base, exists: false, refused: "This contract is not a token" };
    const risk = await goplus(chain as EvmChainKey, token);
    const refused = risk?.honeypot ? "This token is flagged as a honeypot" : risk?.cannotBuy ? "This token cannot be bought" : null;
    return { ...base, exists: true, symbol: symbol?.slice(0, 20) ?? null, name: name?.slice(0, 60) ?? null, decimals: Number(decimals), risk, refused };
  }

  return {
    info(chain: ChainKey, token: string): Promise<TokenInfo> {
      const key = `${chain}:${token}`;
      const t = now();
      const hit = cache.get(key);
      if (hit && t - hit.at < TTL_MS) return hit.info;
      if (cache.size > 5_000) cache.clear();
      const info = load(chain, token);
      cache.set(key, { at: t, info });
      info.catch(() => cache.delete(key)); // an RPC failure is not remembered
      return info;
    },
  };
}

export type TokenInfoService = ReturnType<typeof createTokenInfo>;

/**
 * What a number of burned tokens would sell for now, in the chain's native coin: KyberSwap on
 * EVM, Jupiter on Solana, the same public APIs the page buys through. 0 when there is no route
 * (nobody can sell it); throws when the service cannot be asked, so the claim is tried again.
 */
export function createBurnValue(deps: { network: Network; fetch?: typeof fetch; jupiterApi?: string }) {
  const f = deps.fetch ?? fetch;
  const jupiter = deps.jupiterApi ?? JUPITER_API;
  return async (chain: ChainKey, token: string, amount: bigint): Promise<bigint> => {
    if (deps.network !== "mainnet") throw new Error("Buy & burn runs on mainnet only");
    if (amount <= 0n) return 0n;
    const timeout = AbortSignal.timeout(10_000);
    if (CHAINS[chain].kind === "solana") {
      const q = new URLSearchParams({ inputMint: token, outputMint: WSOL_MINT, amount: amount.toString(), slippageBps: "100", swapMode: "ExactIn" });
      const res = await f(`${jupiter}/quote?${q}`, { signal: timeout });
      const json = (await res.json().catch(() => null)) as { outAmount?: string; errorCode?: string } | null;
      if (res.ok && json?.outAmount) return BigInt(json.outAmount);
      if (json?.errorCode === "COULD_NOT_FIND_ANY_ROUTE" || json?.errorCode === "TOKEN_NOT_TRADABLE") return 0n;
      throw new Error(`Jupiter quote failed (${res.status})`);
    }
    const q = new URLSearchParams({ tokenIn: token, tokenOut: KYBER_NATIVE, amountIn: amount.toString() });
    const res = await f(`${KYBER_API}/${KYBER_CHAIN_SLUG[chain as EvmChainKey]}/api/v1/routes?${q}`, { headers: { "x-client-id": "tipjar" }, signal: timeout });
    const json = (await res.json().catch(() => null)) as { code?: number; data?: { routeSummary?: { amountOut?: string } } } | null;
    if (res.ok && json?.data?.routeSummary?.amountOut) return BigInt(json.data.routeSummary.amountOut);
    if (json?.code === 4008 || json?.code === 4011) return 0n; // route not found / token not found
    throw new Error(`KyberSwap quote failed (${res.status})`);
  };
}
