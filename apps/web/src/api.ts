import type { ChainKey, Jar, ProofAction, ProofKind } from "@tipjar/core";

/**
 * The API. Unset in a production build: the API serves this site, so it is this origin.
 * In development the API runs on its own port.
 */
export const API_URL = (
  (import.meta.env.VITE_API_URL as string | undefined) || (import.meta.env.DEV ? "http://localhost:8787" : window.location.origin)
).replace(/\/+$/, "");

/** A website or GitHub repo that has proven, with a file, that this jar is theirs. */
export interface PublicVerification {
  /** "x": the X account in the jar's X link approved it (jars without a coin); label "@handle". */
  kind: "domain" | "github" | "x";
  label: string;
  url: string;
  verifiedAt: string;
}

export interface PublicJar extends Jar {
  createdAt: string;
  updatedAt: string;
  walletsChangedAt: string | null;
  verified: PublicVerification[];
  /** The Buy & burn token is proven to be this jar's: see burnProof. */
  burnProven: boolean;
  /**
   * "registry": the coin's launchpad confirms the owner. "x": the coin's X account approved this jar.
   * "file": only listed in a verifying tipjar.json.
   */
  burnProof: "file" | "registry" | "x" | null;
  /** Plain beers to the jar's wallets. False: switched off, or the coin's owner has not been confirmed. */
  tipsAllowed: boolean;
  /** How a coin jar's beers were opened: its launchpad ("registry") or the coin's X account ("x"). */
  ownerProof?: "registry" | "x" | null;
  /** With ownerProof "x": the coin's X handle that approved the jar. */
  ownerX?: string | null;
}

/** Why a coin has no official X account we can use. */
export type NoXReason = "none" | "community" | "post" | "other" | "conflict";
export type XLapseReason = "wallets_changed" | "coin_changed" | "handle_changed" | "no_official_x" | "moved" | "unreadable";

/** The X check of a coin jar: the coin's official X account and this jar's approval. */
export interface XStatus {
  coin: { chain: ChainKey; token: string };
  version: number;
  /** The jar's wallets at `version`: the confirm screen shows only these. */
  wallets: { solana: { address: string } | null; evm: { address: string; chains: ChainKey[] } | null };
  official: { status: "found"; handle: string; source: "metadata" | "dexscreener" } | { status: "none"; reason: NoXReason } | { status: "failed" };
  approval: { handle: string; approvedAt: string; live: boolean; lapseReason: XLapseReason | null } | null;
}

/** null: this site has no X sign-in set up (or the jar names no coin). */
export async function getXStatus(slug: string): Promise<XStatus | null> {
  try {
    return await request<XStatus>("GET", `/api/jars/${encodeURIComponent(slug)}/x`);
  } catch (e) {
    if (e instanceof ApiCallError && e.status === 404) return null;
    throw e;
  }
}

export type XLinkLapseReason = "wallets_changed" | "link_changed" | "coin_added" | "handle_changed" | "unreadable";

/** The X badge of a jar without a coin: the handle in its X link and this jar's approval. */
export interface XLinkStatus {
  handle: string | null;
  version: number;
  wallets: XStatus["wallets"];
  approval: { handle: string; approvedAt: string; live: boolean; lapseReason: XLinkLapseReason | null } | null;
}

/** null: the badge is off on this site, or the jar names a coin. */
export async function getXLinkStatus(slug: string): Promise<XLinkStatus | null> {
  try {
    return await request<XLinkStatus>("GET", `/api/jars/${encodeURIComponent(slug)}/x-link`);
  } catch (e) {
    if (e instanceof ApiCallError && e.status === 404) return null;
    throw e;
  }
}

/** What this instance has switched on. */
export interface Health {
  ok: boolean;
  network: string;
  /** "Prove with X" is set up (X_CLIENT_ID on the API). */
  xSignIn?: boolean;
  /** Where X sends the browser back after sign-in (PUBLIC_URL/api/x/callback). */
  xCallback?: string | null;
  /** The X badge for jars without a coin is on (X_BEARER_TOKEN on the API). */
  xLink?: boolean;
}

/**
 * Can X sign-in finish from this page? The API sets its sign-in cookie on its own host, and X
 * returns to xCallback: they must be the same host, and the page must be on PUBLIC_URL (the API
 * accepts the start form from there only). A web build on another host than its API (VITE_API_URL
 * on another domain) does not offer X sign-in.
 */
export function xSignInWorks(h: Health | undefined, pageHref = window.location.href): boolean {
  if (!h?.xSignIn || !h.xCallback) return false;
  try {
    const callback = new URL(h.xCallback);
    return new URL(pageHref).origin === callback.origin && new URL(API_URL, pageHref).hostname === callback.hostname;
  } catch {
    return false;
  }
}

export const getHealth = () => request<Health>("GET", "/api/health");

/** The confirm screen posts a form here (a real page load, so the browser follows on to X). */
export const xStartUrl = () => `${API_URL}/api/x/start`;

export interface Proof {
  nonce: string;
  signature: string;
}

export class ApiCallError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  // A file is sent as it is, everything else as JSON.
  const file = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": file ? body.type || "application/octet-stream" : "application/json" },
      body: body === undefined ? undefined : file ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiCallError("Could not reach the server. Check your connection and try again.", 0);
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiCallError(json.error ?? `Request failed (${res.status})`, res.status);
  return json as T;
}

export async function getJar(slug: string): Promise<PublicJar | null> {
  try {
    return await request<PublicJar>("GET", `/api/jars/${encodeURIComponent(slug)}`);
  } catch (e) {
    if (e instanceof ApiCallError && e.status === 404) return null;
    throw e;
  }
}

/** Jars with this receiving wallet, newest first (at most 50). */
export const getWalletJars = (address: string) => request<{ jars: PublicJar[] }>("GET", `/api/jars?wallet=${encodeURIComponent(address)}`);

export const checkSlug = (slug: string) =>
  request<{ available: boolean; reason?: string }>("GET", `/api/slugs/${encodeURIComponent(slug)}`);

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;

/** Stores a jar logo; the answer is the link to put on the jar. */
export const uploadLogo = (file: File) => request<{ id: string; url: string }>("POST", "/api/logos", file);

export const createChallenge = (args: { kind: ProofKind; address: string; action: ProofAction; slug: string; wallets?: Jar["wallets"]; burn?: Jar["burn"]; coin?: Jar["coin"]; tipId?: string; evmChainId?: number }) =>
  request<{ nonce: string; message: string; expiresAt: string }>("POST", "/api/challenges", args);

export const createJar = (jar: Jar, proofs: Proof[]) => request<PublicJar>("POST", "/api/jars", { jar, proofs });

export const updateJar = (slug: string, jar: Jar, proofs: Proof[]) =>
  request<PublicJar>("PUT", `/api/jars/${encodeURIComponent(slug)}`, { jar, proofs });

export interface PublicTip {
  id: string;
  chain: ChainKey;
  tx: string;
  txUrl: string;
  from: string | null;
  symbol: string | null;
  decimals: number | null;
  amount: string | null;
  usdCents: number | null;
  name: string | null;
  message: string | null;
  hidden: boolean;
  removed: boolean;
  time: string;
  kind: "tip" | "burn";
  burn: { token: string; amount: string; decimals: number | null; symbol: string | null } | null;
}

export type TipStatus = "pending" | "confirmed" | "rejected";

/** Records a tip: posted right after the wallet returns the transaction id, then again to follow it. */
export const claimTip = (args: { slug: string; chain: ChainKey; tx: string; kind?: "tip" | "burn"; name?: string; message?: string }) =>
  // No `tip` when a coin jar refused the claim without storing it.
  request<{ status: TipStatus; reason?: string; tip?: PublicTip }>("POST", "/api/tips", args);

export interface TipPage {
  total: { usdCents: number; count: number };
  /** Buy & burns of the jar's token: dollars, how many, and token units burned. */
  burned: { usdCents: number; count: number; amount: string } | null;
  tips: PublicTip[];
  next: string | null;
}

/** Where one claimed tip stands (the page follows its own claim with this). */
export const getTipStatus = (slug: string, chain: ChainKey, tx: string) =>
  request<{ status: TipStatus; reason?: string; tip: PublicTip }>("GET", `/api/jars/${encodeURIComponent(slug)}/tips/${chain}/${encodeURIComponent(tx)}`);

export const getTips = (slug: string, before?: string | null, includeRemoved = false) => {
  const q = new URLSearchParams();
  if (before) q.set("before", before);
  if (includeRemoved) q.set("include", "removed");
  const qs = q.toString();
  return request<TipPage>("GET", `/api/jars/${encodeURIComponent(slug)}/tips${qs ? `?${qs}` : ""}`);
};

export type TipState = "visible" | "hidden" | "removed";

export const setTipState = (slug: string, tipId: string, state: TipState, proof: Proof) =>
  request<{ tip: PublicTip }>("POST", `/api/jars/${encodeURIComponent(slug)}/tips/${encodeURIComponent(tipId)}/visibility`, { state, proof });

export const badgeUrl = (slug: string) => `${API_URL}/badge/${slug}.svg`;

/** One place the jar can be verified (its website, its GitHub repo) and the last check. */
export interface VerificationPlace {
  kind: "domain" | "github";
  label: string;
  fileUrl: string;
  viewUrl: string;
  verified: boolean;
  reason: string | null;
  checkedAt: string | null;
}

/** A Buy & burn token: symbol, decimals, and the honeypot check where there is one. */
export interface TokenInfo {
  chain: ChainKey;
  token: string;
  exists: boolean;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  risk: { honeypot: boolean; cannotBuy: boolean; buyTax: number | null; sellTax: number | null } | null;
  refused: string | null;
}

export const getTokenInfo = (chain: ChainKey, token: string) => request<TokenInfo>("GET", `/api/tokens/${chain}/${encodeURIComponent(token)}`);

export const getVerification = (slug: string) =>
  request<{ places: VerificationPlace[] }>("GET", `/api/jars/${encodeURIComponent(slug)}/verification`);

/** Reads the files again now. `recent`: it was read under 30 s ago, this is that result. */
export const checkVerification = (slug: string) =>
  request<{ places: VerificationPlace[]; recent?: boolean }>("POST", `/api/jars/${encodeURIComponent(slug)}/verification`);
