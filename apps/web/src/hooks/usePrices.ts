import { CHAINS, DEFAULT_PRICE_RPC, fetchPrices, type ChainKey, type PriceSymbol, type UsdPrice } from "@tipjar/core";
import { useQuery } from "@tanstack/react-query";
import { createPublicClient, http } from "viem";

const PRICE_RPC = (import.meta.env.VITE_PRICE_RPC as string | undefined) || DEFAULT_PRICE_RPC;

/** One client for the life of the page, not a new one every minute. */
const priceClient = createPublicClient({ transport: http(PRICE_RPC, { batch: true, timeout: 15_000 }) });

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
