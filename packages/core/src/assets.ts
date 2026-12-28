/**
 * What a tipper can pay with, per chain and network.
 *
 * This is an allowlist on purpose: a jar never accepts an arbitrary token, so nobody
 * can make a jar that "receives" a fake USDC. Every address below is checked on chain
 * (decimals, symbol, owner program) by `scripts/verify-assets.ts`. Run it after any
 * change to this file.
 *
 * Stablecoins are counted as exactly $1. Native coins are priced through Chainlink (prices.ts).
 */

import { CHAINS, type ChainKey, type Network } from "./chains.js";

export type AssetId = "native" | "usdc" | "usdt";

export type Asset =
  | {
      id: "native";
      kind: "native";
      symbol: string;
      decimals: number;
      usdPegged: false;
    }
  | {
      id: Exclude<AssetId, "native">;
      kind: "erc20";
      symbol: string;
      decimals: number;
      address: `0x${string}`;
      /** Exact on-chain symbol when it differs from `symbol` (checked by verify-assets). */
      onchainSymbol?: string;
      usdPegged: true;
    }
  | {
      id: Exclude<AssetId, "native">;
      kind: "spl";
      symbol: string;
      decimals: number;
      /** Mint address. */
      address: string;
      /** Which token program owns the mint. */
      tokenProgram: "spl-token" | "token-2022";
      usdPegged: true;
    };

type TokenEntry = Exclude<Asset, { kind: "native" }>;

const erc20 = (
  id: "usdc" | "usdt",
  symbol: string,
  address: `0x${string}`,
  decimals: number,
  onchainSymbol?: string,
): TokenEntry => ({
  id,
  kind: "erc20",
  symbol,
  address,
  decimals,
  ...(onchainSymbol ? { onchainSymbol } : {}),
  usdPegged: true,
});

const spl = (id: "usdc" | "usdt", symbol: string, address: string, decimals: number): TokenEntry => ({
  id,
  kind: "spl",
  symbol,
  address,
  decimals,
  tokenProgram: "spl-token",
  usdPegged: true,
});

/**
 * Token allowlist. Note the decimals: BNB Chain stablecoins and the Robinhood testnet
 * USDC use 18 decimals, not 6.
 */
export const TOKENS: Record<ChainKey, Record<Network, TokenEntry[]>> = {
  solana: {
    mainnet: [
      spl("usdc", "USDC", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 6),
      spl("usdt", "USDT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", 6),
    ],
    testnet: [spl("usdc", "USDC", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", 6)],
  },
  ethereum: {
    mainnet: [
      erc20("usdc", "USDC", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6),
      erc20("usdt", "USDT", "0xdAC17F958D2ee523a2206206994597C13D831ec7", 6),
    ],
    testnet: [erc20("usdc", "USDC", "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", 6)],
  },
  base: {
    mainnet: [
      erc20("usdc", "USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6),
      erc20("usdt", "USDT", "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", 6),
    ],
    testnet: [erc20("usdc", "USDC", "0x036CbD53842c5426634e7929541eC2318f3dCF7e", 6)],
  },
  arbitrum: {
    mainnet: [
      erc20("usdc", "USDC", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", 6),
      // Tether upgraded this contract in place to USDT0; on chain it reports "USD₮0".
      erc20("usdt", "USDT", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", 6, "USD₮0"),
    ],
    testnet: [erc20("usdc", "USDC", "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", 6)],
  },
  bnb: {
    mainnet: [
      erc20("usdt", "USDT", "0x55d398326f99059fF775485246999027B3197955", 18),
      erc20("usdc", "USDC", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18),
    ],
    testnet: [
      erc20("usdt", "USDT", "0x337610d27c682E347C9cD60BD4b3b107C9d34dDd", 18),
      erc20("usdc", "USDC", "0x64544969ed7EBf5f083679233325356EbE738930", 18),
    ],
  },
  robinhood: {
    // Mainnet stablecoins are not listed until their addresses are checked on chain.
    mainnet: [],
    testnet: [erc20("usdc", "USDC", "0xbf4479C07Dc6fdc6dAa764A0ccA06969e894275F", 18)],
  },
};

export function nativeAsset(chain: ChainKey): Asset {
  const { symbol, decimals } = CHAINS[chain].native;
  return { id: "native", kind: "native", symbol, decimals, usdPegged: false };
}

/** Everything a tipper can pay with on a chain: stablecoins first, then the native coin. */
export function assetsFor(chain: ChainKey, network: Network): Asset[] {
  return [...TOKENS[chain][network], nativeAsset(chain)];
}

export function findAsset(chain: ChainKey, network: Network, id: AssetId): Asset | undefined {
  return assetsFor(chain, network).find((a) => a.id === id);
}
