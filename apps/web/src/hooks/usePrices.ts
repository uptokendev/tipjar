import { CHAINS, fetchPrices, type ChainKey, type PriceSymbol, type UsdPrice } from "@tipjar/core";
import { useQuery } from "@tanstack/react-query";
import { createPublicClient, fallback, http } from "viem";
import { PRICE_RPCS } from "../config";

/** One client for the life of the page, not a new one every minute. An RPC that fails hands over to the next. */
const priceClient = createPublicClient({
  transport: fallback(PRICE_RPCS.map((url) => http(url, { batch: true, timeout: 8_000, retryCount: 0 })), { retryCount: 0 }),
});

/** Native coin prices for the given chains (Chainlink on Ethereum), refreshed every 60 seconds. */
export function usePrices(chains: ChainKey[]) {
  const symbols = [...new Set(chains.map((c) => CHAINS[c].native.priceSymbol))].sort() as PriceSymbol[];
  const q = useQuery({
    queryKey: ["prices", symbols],
    queryFn: () => fetchPrices(symbols, { client: priceClient }),
    refetchInterval: 60_000,
    staleTime: 55_000,
    retry: 2,
    enabled: symbols.length > 0,
  });
  const priceOf = (chain: ChainKey): UsdPrice | undefined => q.data?.get(CHAINS[chain].native.priceSymbol);
  return { priceOf, error: q.error as Error | null, loading: q.isLoading };
}
