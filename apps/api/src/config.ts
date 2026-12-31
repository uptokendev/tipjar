import { DEFAULT_PRICE_RPC, type ChainKey, type Network } from "@tipjar/core";
import { X_CALLBACK_PATH, type XAppConfig } from "./xauth.js";

export interface Config {
  network: Network;
  /** Allowed web origins. Proof messages are bound to the requesting one. */
  webOrigins: string[];
  /** Origin of the public site, for links in previews and on the preview picture. */
  publicUrl: string;
  /** Most RPC calls a minute the browser proxy passes on, all visitors together. */
  rpcProxyPerMinute: number;
  port: number;
  trustProxy: boolean;
  rpcOverrides: Partial<Record<ChainKey, string>>;
  /** Ethereum mainnet RPC used to read the Chainlink USD prices (also on testnet). */
  priceRpc: string;
  /** Asked who owns a Buy & burn token (see owners.ts). Unset: only tipjar.json proves a token. */
  ownerRegistryUrl?: string;
  /** Sign in with X, for the coin owner check (xowner.ts). Unset (no X_CLIENT_ID): the X check is off. */
  x?: XAppConfig;
  /** Opens GET /api/admin/stats. Unset (no ADMIN_STATS_TOKEN): the route answers 404. */
  adminStatsToken?: string;
}

function xApp(env: NodeJS.ProcessEnv, publicUrl: string): XAppConfig | undefined {
  const clientId = env.X_CLIENT_ID?.trim();
  if (!clientId) return undefined;
  const clientSecret = env.X_CLIENT_SECRET?.trim();
  if (!clientSecret) throw new Error("X_CLIENT_ID is set but X_CLIENT_SECRET is not. Both come from the X app's OAuth 2.0 keys.");
  const url = new URL(publicUrl);
  // The sign-in cookie is Secure: browsers keep it only over https (or on this computer).
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Sign in with X needs PUBLIC_URL on https://");
  }
  const bearerToken = env.X_BEARER_TOKEN?.trim();
  return { clientId, clientSecret, redirectUri: `${url.origin}${X_CALLBACK_PATH}`, ...(bearerToken ? { bearerToken } : {}) };
}

function adminToken(value: string | undefined): string | undefined {
  const token = value?.trim();
  if (!token) return undefined;
  if (token.length < 32) throw new Error("ADMIN_STATS_TOKEN must be at least 32 random characters");
  return token;
}

function ownerRegistryUrl(value: string | undefined, network: Network): string | undefined {
  if (!value) return undefined;
  const url = new URL(value);
  // Its answer decides whether a jar takes beers: on mainnet it must not be changeable in transit.
  if (url.protocol !== "https:" && !(network === "testnet" && url.protocol === "http:")) {
    throw new Error("OWNER_REGISTRY_URL must start with https:// (http:// is allowed on testnet only)");
  }
  if (url.username || url.password) throw new Error("OWNER_REGISTRY_URL must not contain a login");
  return url.toString();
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
    solana: env.RPC_SOLANA || undefined,
  };
  // Smart-contract wallet proofs and tip checks are only as honest as the RPC that answers them.
  if (network === "mainnet") {
    const missing = Object.entries(rpcOverrides).filter(([, v]) => !v).map(([k]) => `RPC_${k.toUpperCase()}`);
    if (missing.length) throw new Error(`On mainnet set RPC providers you trust: ${missing.join(", ")}`);
  }
  const registry = ownerRegistryUrl(env.OWNER_REGISTRY_URL, network);
  const publicUrl = env.PUBLIC_URL ? new URL(env.PUBLIC_URL).origin : webOrigins[0]!;
  const x = xApp(env, publicUrl);
  const adminStatsToken = adminToken(env.ADMIN_STATS_TOKEN);
  return {
    network,
    ...(adminStatsToken ? { adminStatsToken } : {}),
    ...(registry ? { ownerRegistryUrl: registry } : {}),
    ...(x ? { x } : {}),
    webOrigins,
    publicUrl,
    rpcProxyPerMinute: Math.max(60, Number(env.RPC_PROXY_PER_MINUTE) || 3000),
    port: Number(env.PORT ?? 8787),
    trustProxy: env.TRUST_PROXY === "1",
    rpcOverrides,
    // Native tips are priced with this. On mainnet it must be trusted too: PRICE_RPC, else
    // the (required) Ethereum RPC. On testnet RPC_ETHEREUM is Sepolia, so the public default.
    priceRpc: env.PRICE_RPC || (network === "mainnet" ? rpcOverrides.ethereum! : DEFAULT_PRICE_RPC),
  };
}
