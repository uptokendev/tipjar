import { JarError, parseJar, type Jar } from "@tipjar/core";
import { NETWORK } from "./config";

/** Preview links only work on testnet, so nobody can pass off a link-only jar as a real one. */
export const PREVIEW_ENABLED = NETWORK === "testnet";

/**
 * /preview?name=...&evm=0x...&chains=base,bnb&sol=...
 * Builds a throwaway jar from the URL for testing. Never stored.
 */
export function previewJar(params: URLSearchParams): Jar {
  if (!PREVIEW_ENABLED) throw new JarError("Preview links only work on testnet");
  const evm = params.get("evm");
  const sol = params.get("sol");
  return parseJar({
    slug: "preview",
    name: params.get("name") || "Preview jar",
    wallets: {
      ...(evm ? { evm: { address: evm, chains: (params.get("chains") || "ethereum,base,arbitrum,bnb,robinhood").split(",").filter(Boolean) } } : {}),
      ...(sol ? { solana: { address: sol } } : {}),
    },
  });
}
