/**
 * The chains a jar can receive beers (tips) on.
 *
 * Every chain has a mainnet and a testnet entry. An instance runs on one network
 * (see `Network`); the same jar config works on both because wallets are addresses,
 * not chain-specific accounts.
 *
 * RPC URLs here are public defaults. They are rate limited and fine for a browser
 * sending one transaction; a hosted instance should override them (see `rpcUrl`).
 */

import type { PriceSymbol } from "./prices.js";

export type Network = "mainnet" | "testnet";
export type ChainKind = "evm" | "solana";
export type EvmChainKey = "ethereum" | "base" | "arbitrum" | "bnb" | "robinhood";
export type ChainKey = EvmChainKey | "solana";

export interface NetworkInfo {
  /** Display name, e.g. "Base Sepolia". */
  name: string;
  /** EVM chain id. Undefined for Solana. */
  chainId?: number;
  /** Solana cluster name. Undefined for EVM. */
  cluster?: "mainnet-beta" | "devnet";
  rpcUrl: string;
  explorer: string;
}

export interface ChainInfo {
  key: ChainKey;
  kind: ChainKind;
  /** Display name, e.g. "Base". */
  name: string;
  native: {
    symbol: string;
    decimals: number;
    /** Which USD price feed prices this coin (see prices.ts). */
    priceSymbol: PriceSymbol;
  };
  networks: Record<Network, NetworkInfo>;
}

export const CHAINS: Record<ChainKey, ChainInfo> = {
  solana: {
    key: "solana",
    kind: "solana",
    name: "Solana",
    native: { symbol: "SOL", decimals: 9, priceSymbol: "SOL" },
    networks: {
      mainnet: {
        name: "Solana",
        cluster: "mainnet-beta",
        rpcUrl: "https://api.mainnet-beta.solana.com",
        explorer: "https://solscan.io",
      },
      testnet: {
        name: "Solana Devnet",
        cluster: "devnet",
        rpcUrl: "https://api.devnet.solana.com",
        explorer: "https://solscan.io",
      },
    },
  },
  ethereum: {
    key: "ethereum",
    kind: "evm",
    name: "Ethereum",
    native: { symbol: "ETH", decimals: 18, priceSymbol: "ETH" },
    networks: {
      mainnet: {
        name: "Ethereum",
        chainId: 1,
        rpcUrl: "https://ethereum-rpc.publicnode.com",
        explorer: "https://etherscan.io",
      },
      testnet: {
        name: "Sepolia",
        chainId: 11155111,
        rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
        explorer: "https://sepolia.etherscan.io",
      },
    },
  },
  base: {
    key: "base",
    kind: "evm",
    name: "Base",
    native: { symbol: "ETH", decimals: 18, priceSymbol: "ETH" },
    networks: {
      mainnet: {
        name: "Base",
        chainId: 8453,
        rpcUrl: "https://mainnet.base.org",
        explorer: "https://basescan.org",
      },
      testnet: {
        name: "Base Sepolia",
        chainId: 84532,
        rpcUrl: "https://sepolia.base.org",
        explorer: "https://sepolia.basescan.org",
      },
    },
  },
  arbitrum: {
    key: "arbitrum",
    kind: "evm",
    name: "Arbitrum",
    native: { symbol: "ETH", decimals: 18, priceSymbol: "ETH" },
    networks: {
      mainnet: {
        name: "Arbitrum One",
        chainId: 42161,
        rpcUrl: "https://arb1.arbitrum.io/rpc",
        explorer: "https://arbiscan.io",
      },
      testnet: {
        name: "Arbitrum Sepolia",
        chainId: 421614,
        rpcUrl: "https://sepolia-rollup.arbitrum.io/rpc",
        explorer: "https://sepolia.arbiscan.io",
      },
    },
  },
  bnb: {
    key: "bnb",
    kind: "evm",
    name: "BNB Chain",
    native: { symbol: "BNB", decimals: 18, priceSymbol: "BNB" },
    networks: {
      mainnet: {
        name: "BNB Chain",
        chainId: 56,
        rpcUrl: "https://bsc-dataseed.bnbchain.org",
        explorer: "https://bscscan.com",
      },
      testnet: {
        name: "BNB Testnet",
        chainId: 97,
        rpcUrl: "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
        explorer: "https://testnet.bscscan.com",
      },
    },
  },
  robinhood: {
    key: "robinhood",
    kind: "evm",
    name: "Robinhood Chain",
    native: { symbol: "ETH", decimals: 18, priceSymbol: "ETH" },
    networks: {
      mainnet: {
        name: "Robinhood Chain",
        chainId: 4663,
        rpcUrl: "https://rpc.mainnet.chain.robinhood.com",
        explorer: "https://explorer.chain.robinhood.com",
      },
      testnet: {
        name: "Robinhood Testnet",
        chainId: 46630,
        rpcUrl: "https://rpc.testnet.chain.robinhood.com",
        explorer: "https://explorer.testnet.chain.robinhood.com",
      },
    },
  },
};

export const CHAIN_KEYS = Object.keys(CHAINS) as ChainKey[];
export const EVM_CHAIN_KEYS = CHAIN_KEYS.filter((k): k is EvmChainKey => CHAINS[k].kind === "evm");

export function isChainKey(value: unknown): value is ChainKey {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CHAINS, value);
}

export function networkInfo(chain: ChainKey, network: Network): NetworkInfo {
  return CHAINS[chain].networks[network];
}

/** RPC URL for a chain, with an optional override map (e.g. from the instance config). */
export function rpcUrl(
  chain: ChainKey,
  network: Network,
  overrides?: Partial<Record<ChainKey, string>>,
): string {
  return overrides?.[chain] || networkInfo(chain, network).rpcUrl;
}

/** Finds the chain key for an EVM chain id on a network. */
export function chainKeyForEvmChainId(chainId: number, network: Network): EvmChainKey | undefined {
  return EVM_CHAIN_KEYS.find((k) => networkInfo(k, network).chainId === chainId);
}

export function explorerTxUrl(chain: ChainKey, network: Network, txHash: string): string {
  const info = networkInfo(chain, network);
  const cluster = info.cluster === "devnet" ? "?cluster=devnet" : "";
  return `${info.explorer}/tx/${txHash}${cluster}`;
}

export function explorerAddressUrl(chain: ChainKey, network: Network, address: string): string {
  const info = networkInfo(chain, network);
  if (CHAINS[chain].kind === "solana") {
    const cluster = info.cluster === "devnet" ? "?cluster=devnet" : "";
    return `${info.explorer}/account/${address}${cluster}`;
  }
  return `${info.explorer}/address/${address}`;
}
