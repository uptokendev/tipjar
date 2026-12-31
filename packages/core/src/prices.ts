/**
 * Native coin prices from Chainlink price feeds on Ethereum mainnet, read over a
 * public RPC. No API key, works in a browser, and the same three feeds serve every
 * instance (testnet instances use mainnet prices; test coins have no price of their own).
 *
 * Why not Pyth Hermes: since 2026 its price endpoint answers 401 without an API key,
 * and a key cannot live in a public web page.
 *
 * A feed is refused when its last update is older than its heartbeat plus a margin,
 * so a tip is never sized from a stale number. Feeds also update on every 0.5% to 1%
 * move between heartbeats, so a fresh answer is within that band of the market.
 */

import { createPublicClient, http, parseAbi, type Address, type PublicClient } from "viem";
import type { UsdPrice } from "./amounts.js";

export type PriceSymbol = "ETH" | "BNB" | "SOL";

export interface ChainlinkFeed {
  address: Address;
  /** Seconds between forced updates, from Chainlink's feed page. */
  heartbeat: number;
  /** "ETH / USD" etc., checked by scripts/verify-assets.ts. */
  description: string;
}

/** USD feeds on Ethereum mainnet (8 decimals). Checked on chain by `scripts/verify-assets.ts`. */
export const CHAINLINK_FEEDS: Record<PriceSymbol, ChainlinkFeed> = {
  ETH: { address: "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419", heartbeat: 3_600, description: "ETH / USD" },
  BNB: { address: "0x14e613AC84a31f709eadbdF89C6CC390fDc9540A", heartbeat: 86_400, description: "BNB / USD" },
  SOL: { address: "0x4ffC43a60e009B551865A93d232E33Fce9f01507", heartbeat: 86_400, description: "SOL / USD" },
};

export const PRICE_FEED_DECIMALS = 8;
/** Extra time allowed past the heartbeat before a price counts as stale. */
export const STALE_MARGIN_SECONDS = 3_600;
/**
 * Public Ethereum mainnet RPCs that answer a browser (CORS) and read the price feeds, best first.
 * One alone is not enough: publicnode started answering browsers with a Cloudflare challenge.
 */
export const PUBLIC_PRICE_RPCS = [
  "https://eth.drpc.org",
  "https://cloudflare-eth.com",
  "https://mainnet.gateway.tenderly.co",
  "https://ethereum-rpc.publicnode.com",
] as const;
export const DEFAULT_PRICE_RPC: string = PUBLIC_PRICE_RPCS[0];

export const AGGREGATOR_ABI = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
]);

export class PriceError extends Error {}

/** Turns one latestRoundData answer into a price, or throws if it is unusable. */
export function priceFromRound(
  symbol: PriceSymbol,
  round: readonly [bigint, bigint, bigint, bigint, bigint],
  nowSeconds: number,
): UsdPrice {
  const [, answer, , updatedAt] = round;
  if (answer <= 0n) throw new PriceError(`The ${symbol} price feed returned no price`);
  const age = nowSeconds - Number(updatedAt);
  if (age > CHAINLINK_FEEDS[symbol].heartbeat + STALE_MARGIN_SECONDS) {
    throw new PriceError(`The ${symbol} price is out of date. Try again later, or pay with a stablecoin.`);
  }
  return { price: answer, expo: -PRICE_FEED_DECIMALS, publishTime: Number(updatedAt) };
}

/**
 * Reads the latest USD price for each symbol. Throws if any of them is missing or
 * stale; callers show stablecoins only in that case.
 */
export async function fetchPrices(
  symbols: readonly PriceSymbol[],
  opts: { rpcUrl?: string; client?: Pick<PublicClient, "readContract">; nowSeconds?: number } = {},
): Promise<Map<PriceSymbol, UsdPrice>> {
  const unique = [...new Set(symbols)];
  const client = opts.client ?? createPublicClient({ transport: http(opts.rpcUrl ?? DEFAULT_PRICE_RPC, { batch: true, timeout: 15_000 }) });
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  const rounds = await Promise.all(
    unique.map((s) =>
      client
        .readContract({ address: CHAINLINK_FEEDS[s].address, abi: AGGREGATOR_ABI, functionName: "latestRoundData" })
        .catch(() => {
          throw new PriceError("Prices are not available right now. Try again in a minute, or pay with a stablecoin.");
        }),
    ),
  );
  return new Map(unique.map((s, i) => [s, priceFromRound(s, rounds[i]!, now)]));
}
