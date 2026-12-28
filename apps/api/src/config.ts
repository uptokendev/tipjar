import type { EvmChainKey, Network } from "@tipjar/core";

export interface Config {
  network: Network;
  /** Allowed web origins. Proof messages are bound to the requesting one. */
  webOrigins: string[];
  port: number;
  trustProxy: boolean;
  rpcOverrides: Partial<Record<EvmChainKey, string>>;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const network = env.NETWORK === "mainnet" ? "mainnet" : env.NETWORK === "testnet" || !env.NETWORK ? "testnet" : null;
  if (!network) throw new Error(`NETWORK must be testnet or mainnet, got ${env.NETWORK}`);
  const webOrigins = (env.WEB_ORIGINS ?? "http://localhost:5173")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean)
    .map((o) => new URL(o).origin);
  if (webOrigins.length === 0) throw new Error("WEB_ORIGINS is empty");
  const rpcOverrides = {
    ethereum: env.RPC_ETHEREUM || undefined,
    base: env.RPC_BASE || undefined,
    arbitrum: env.RPC_ARBITRUM || undefined,
    bnb: env.RPC_BNB || undefined,
    robinhood: env.RPC_ROBINHOOD || undefined,
  };
  // Smart-contract wallet proofs are only as honest as the RPC that answers them.
  if (network === "mainnet") {
    const missing = Object.entries(rpcOverrides).filter(([, v]) => !v).map(([k]) => `RPC_${k.toUpperCase()}`);
    if (missing.length) throw new Error(`On mainnet set RPC providers you trust: ${missing.join(", ")}`);
  }
  return {
    network,
    webOrigins,
    port: Number(env.PORT ?? 8787),
    trustProxy: env.TRUST_PROXY === "1",
    rpcOverrides,
  };
}
