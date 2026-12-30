/**
 * Sign in with X (OAuth 2.0 Authorization Code with PKCE, confidential client), used only to
 * learn which X account the person controls. Scopes `users.read tweet.read`, one call to
 * GET /2/users/me. The access token is used for that call, then revoked; it is never stored or
 * logged.
 *
 * The state and the PKCE verifier travel in one cookie: HttpOnly, Secure, SameSite=Lax, sent only
 * to the callback path, signed with a key derived from X_CLIENT_SECRET, valid 10 minutes, and
 * bound to one jar (id, name, version) and its coin. The callback compares the state in constant
 * time and records it as used, so a cookie works once.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { X_HANDLE_RE } from "./xhandle.js";

export const X_COOKIE = "__Secure-tipjar_x";
export const X_CALLBACK_PATH = "/api/x/callback";
export const X_STATE_TTL_MS = 10 * 60_000;
export const X_AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
export const X_TOKEN_URL = "https://api.x.com/2/oauth2/token";
export const X_REVOKE_URL = "https://api.x.com/2/oauth2/revoke";
export const X_ME_URL = "https://api.x.com/2/users/me";
export const X_SCOPES = "users.read tweet.read";
const X_TIMEOUT_MS = 10_000;
const X_MAX_BYTES = 64 * 1024;

export interface XAppConfig {
  clientId: string;
  clientSecret: string;
  /** PUBLIC_URL + /api/x/callback: registered with the X app. */
  redirectUri: string;
  /** The app's bearer token (X_BEARER_TOKEN), for the daily handle read of the X badge (xlink.ts). */
  bearerToken?: string;
}

/** What the sign-in cookie holds. */
export interface XSignIn {
  state: string;
  verifier: string;
  jarId: string;
  slug: string;
  version: number;
  chain: string;
  token: string;
  /** "link": the X badge of a jar without a coin (chain and token are empty). Else the coin check. */
  purpose?: "link";
  /** Milliseconds since the epoch. */
  expires: number;
}

const b64url = (b: Buffer) => b.toString("base64url");

/** The cookie key: derived from the client secret with a fixed label, so no extra setting is needed. */
export function cookieKey(clientSecret: string): Buffer {
  return createHmac("sha256", clientSecret).update("tipjar x sign-in cookie v1").digest();
}

/** A new state (it starts with the jar's name, so a lost cookie can still send the person back) and PKCE pair. */
export function newSignIn(args: Omit<XSignIn, "state" | "verifier" | "expires">, now: number): { signIn: XSignIn; challenge: string } {
  const verifier = b64url(randomBytes(32)); // 43 characters, as RFC 7636 asks
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { signIn: { ...args, state: `${args.slug}.${b64url(randomBytes(24))}`, verifier, expires: now + X_STATE_TTL_MS }, challenge };
}

export function sealSignIn(s: XSignIn, key: Buffer): string {
  const body = b64url(Buffer.from(JSON.stringify(s)));
  return `${body}.${b64url(createHmac("sha256", key).update(body).digest())}`;
}

export type OpenResult = { ok: true; signIn: XSignIn } | { ok: false; why: "invalid" | "expired" };

/** Checks the cookie's signature and age and its shape. */
export function openSignIn(value: string | undefined, key: Buffer, now: number): OpenResult {
  if (!value || value.length > 2048) return { ok: false, why: "invalid" };
  const dot = value.indexOf(".");
  if (dot < 0) return { ok: false, why: "invalid" };
  const body = value.slice(0, dot);
  const sig = Buffer.from(value.slice(dot + 1), "base64url");
  const want = createHmac("sha256", key).update(body).digest();
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return { ok: false, why: "invalid" };
  let s: XSignIn;
  try {
    s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as XSignIn;
  } catch {
    return { ok: false, why: "invalid" };
  }
  const str = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 200;
  if (!s || !str(s.state) || !str(s.verifier) || !str(s.jarId) || !str(s.slug) || (s.purpose !== "link" && (!str(s.chain) || !str(s.token))) || !Number.isInteger(s.version) || typeof s.expires !== "number") {
    return { ok: false, why: "invalid" };
  }
  if (s.expires <= now) return { ok: false, why: "expired" };
  return { ok: true, signIn: s };
}

/** Constant-time comparison of the state X sent back with the one in the cookie. */
export function sameState(a: string, b: string): boolean {
  // Hashed first so the lengths match and nothing about the stored state leaks through timing.
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

export const stateHash = (state: string) => createHash("sha256").update(state).digest("hex");

export function authorizeUrl(cfg: XAppConfig, state: string, challenge: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: X_SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${X_AUTHORIZE_URL}?${q}`;
}

export function signInCookie(value: string): string {
  return `${X_COOKIE}=${value}; Path=${X_CALLBACK_PATH}; Max-Age=${X_STATE_TTL_MS / 1000}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearSignInCookie = () => `${X_COOKIE}=; Path=${X_CALLBACK_PATH}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

export class XApiError extends Error {}
/** Thrown by a beforeMe hook: the paid call may not be made now. */
export class XBusyError extends Error {}

/** The X account behind a sign-in. */
export interface XUser {
  id: string;
  username: string;
}

export interface XClient {
  /**
   * Trades the code for a token, reads who signed in, then revokes the token. `beforeMe` runs
   * only once X gave a token, right before the paid users/me call; it may throw to skip that call
   * (the token is still revoked).
   */
  whoSignedIn(code: string, verifier: string, beforeMe?: () => void): Promise<XUser>;
}

async function readJson(res: Response): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > X_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new XApiError("X answered with too much");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new XApiError(`X answered ${res.status} without JSON`);
  }
}

export function createXClient(cfg: XAppConfig, f: typeof fetch = fetch): XClient {
  const basic = `Basic ${Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString("base64")}`;
  const post = (url: string, form: Record<string, string>) =>
    f(url, {
      method: "POST",
      headers: { authorization: basic, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(form).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(X_TIMEOUT_MS),
    });
  return {
    async whoSignedIn(code, verifier, beforeMe) {
      const tokenRes = await post(X_TOKEN_URL, { grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri, code_verifier: verifier, client_id: cfg.clientId });
      const tokenJson = (await readJson(tokenRes)) as { access_token?: unknown; token_type?: unknown } | null;
      if (!tokenRes.ok || typeof tokenJson?.access_token !== "string" || !tokenJson.access_token) throw new XApiError(`X did not give a token (${tokenRes.status})`);
      const token = tokenJson.access_token;
      try {
        beforeMe?.();
        const meRes = await f(X_ME_URL, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(X_TIMEOUT_MS) });
        const me = (await readJson(meRes)) as { data?: { id?: unknown; username?: unknown } } | null;
        const id = me?.data?.id;
        const username = me?.data?.username;
        if (!meRes.ok || typeof id !== "string" || !/^[0-9]{1,20}$/.test(id) || typeof username !== "string" || !X_HANDLE_RE.test(username)) {
          throw new XApiError(`X did not say who signed in (${meRes.status})`);
        }
        return { id, username };
      } finally {
        // Not needed after this: end it now. Best effort, the answer does not matter.
        post(X_REVOKE_URL, { token, token_type_hint: "access_token", client_id: cfg.clientId })
          .then((r) => r.body?.cancel())
          .catch(() => {});
      }
    },
  };
}
