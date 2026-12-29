import { CHAINS, EVM_CHAIN_KEYS, networkInfo, rpcUrl, type ChainKey, type Network } from "@tipjar/core";
import { defineChain, type Chain } from "viem";
import { createConfig, http, type Config } from "wagmi";
import { API_URL } from "./api";
import { injected, walletConnect } from "wagmi/connectors";

export const NETWORK: Network = import.meta.env.VITE_NETWORK === "mainnet" ? "mainnet" : "testnet";

const RPC_OVERRIDES: Partial<Record<ChainKey, string>> = {
  solana: import.meta.env.VITE_RPC_SOLANA,
  ethereum: import.meta.env.VITE_RPC_ETHEREUM,
  base: import.meta.env.VITE_RPC_BASE,
  arbitrum: import.meta.env.VITE_RPC_ARBITRUM,
  bnb: import.meta.env.VITE_RPC_BNB,
  robinhood: import.meta.env.VITE_RPC_ROBINHOOD,
};

/**
 * VITE_RPC_PROXY=1: chain reads go through this instance's API (`/api/rpc/<chain>`), which uses
 * the server's own RPC providers, so no provider key ships in the page. A VITE_RPC_<CHAIN>
 * still wins for that chain. Without either, the chain's public RPC is used.
 */
const RPC_PROXY = import.meta.env.VITE_RPC_PROXY === "1";

export const rpcFor = (chain: ChainKey) =>
  RPC_OVERRIDES[chain] || (RPC_PROXY ? `${API_URL}/api/rpc/${chain}` : rpcUrl(chain, NETWORK, RPC_OVERRIDES));

/** viem chain definitions built from the core chain list, so there is one source of truth. */
export const VIEM_CHAINS = Object.fromEntries(
  EVM_CHAIN_KEYS.map((key) => {
    const info = networkInfo(key, NETWORK);
    const chain = defineChain({
      id: info.chainId!,
      name: info.name,
      nativeCurrency: { name: CHAINS[key].native.symbol, symbol: CHAINS[key].native.symbol, decimals: CHAINS[key].native.decimals },
      rpcUrls: { default: { http: [rpcFor(key)] } },
      blockExplorers: { default: { name: "Explorer", url: info.explorer } },
      testnet: NETWORK === "testnet",
    });
    return [key, chain];
  }),
) as unknown as Record<(typeof EVM_CHAIN_KEYS)[number], Chain>;

const wcProjectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string | undefined;
const chainList = EVM_CHAIN_KEYS.map((k) => VIEM_CHAINS[k]) as [Chain, ...Chain[]];

export const wagmiConfig: Config = createConfig({
  chains: chainList,
  connectors: [
    injected(),
    ...(wcProjectId ? [walletConnect({ projectId: wcProjectId, showQrModal: true })] : []),
  ],
  transports: Object.fromEntries(chainList.map((c) => [c.id, http(c.rpcUrls.default.http[0])])),
});

export const REPO_URL = "https://github.com/uptokendev/tipjar";
