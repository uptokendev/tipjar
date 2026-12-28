import type { Jar, ProofAction, ProofKind } from "@tipjar/core";

export const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) || "http://localhost:8787").replace(/\/+$/, "");

export interface PublicJar extends Jar {
  createdAt: string;
  updatedAt: string;
  walletsChangedAt: string | null;
}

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
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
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

export const checkSlug = (slug: string) =>
  request<{ available: boolean; reason?: string }>("GET", `/api/slugs/${encodeURIComponent(slug)}`);

export const createChallenge = (args: { kind: ProofKind; address: string; action: ProofAction; slug: string; wallets: Jar["wallets"]; evmChainId?: number }) =>
  request<{ nonce: string; message: string; expiresAt: string }>("POST", "/api/challenges", args);

export const createJar = (jar: Jar, proofs: Proof[]) => request<PublicJar>("POST", "/api/jars", { jar, proofs });

export const updateJar = (slug: string, jar: Jar, proofs: Proof[]) =>
  request<PublicJar>("PUT", `/api/jars/${encodeURIComponent(slug)}`, { jar, proofs });
