import { CHAINS, EVM_CHAIN_KEYS, SLUG_RE, networkInfo, rpcUrl, type ChainKey, type Network } from "@tipjar/core";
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

/**
 * The jar of whoever runs this site (ours: VITE_HOST_JAR=memewarzone, VITE_HOST_NAME=MemeWarzone,
 * VITE_HOST_VERIFIED=memewar.zone). The thank-you screen and the footer offer a beer for the site
 * too, but only while that jar is verified by that website or GitHub repo: a stranger who took the
 * name first gets no link. Any of the three unset: nothing shows.
 */
const hostSlug = ((import.meta.env.VITE_HOST_JAR as string | undefined) ?? "").trim().toLowerCase();
const hostVerified = ((import.meta.env.VITE_HOST_VERIFIED as string | undefined) ?? "").trim().toLowerCase();
const hostName = ((import.meta.env.VITE_HOST_NAME as string | undefined) ?? "").trim().slice(0, 40);
export const HOST_JAR: { slug: string; name: string; verified: string } | null =
  SLUG_RE.test(hostSlug) && hostVerified && hostName ? { slug: hostSlug, name: hostName, verified: hostVerified } : null;
