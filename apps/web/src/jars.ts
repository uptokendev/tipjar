import { JarError, parseJar, type Jar } from "@tipjar/core";
import { NETWORK } from "./config";

const files = import.meta.glob("../jars/*.json", { eager: true, import: "default" }) as Record<string, unknown>;

/** Jars from the jars/ folder. A bad file is logged and skipped, never shown half-valid. */
export const JARS: Map<string, Jar> = new Map();
for (const [path, raw] of Object.entries(files)) {
  if (path.split("/").pop()!.startsWith("_")) continue;
  try {
    const jar = parseJar(raw);
    if (JARS.has(jar.slug)) throw new JarError(`duplicate slug ${jar.slug}`);
    JARS.set(jar.slug, jar);
  } catch (e) {
    console.error(`Skipping ${path}: ${(e as Error).message}`);
  }
}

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
