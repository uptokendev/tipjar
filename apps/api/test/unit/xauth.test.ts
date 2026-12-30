import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import {
  authorizeUrl,
  cookieKey,
  createXClient,
  newSignIn,
  openSignIn,
  readCookie,
  sameState,
  sealSignIn,
  signInCookie,
  XBusyError,
  X_ME_URL,
  X_REVOKE_URL,
  X_STATE_TTL_MS,
  X_TOKEN_URL,
} from "../../src/xauth.js";

const APP = { clientId: "client-id", clientSecret: "client-secret", redirectUri: "https://buymeabeer.xyz/api/x/callback" };
const KEY = cookieKey(APP.clientSecret);
const T = 1_800_000_000_000;
const jar = { jarId: "7", slug: "acme", version: 3, chain: "solana", token: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" };

describe("the sign-in cookie", () => {
  it("opens what was sealed, bound to the jar and coin", () => {
    const { signIn } = newSignIn(jar, T);
    expect(signIn).toMatchObject({ ...jar, expires: T + X_STATE_TTL_MS });
    expect(signIn.state).toMatch(/^acme\.[A-Za-z0-9_-]{32}$/);
    expect(signIn.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(openSignIn(sealSignIn(signIn, KEY), KEY, T)).toEqual({ ok: true, signIn });
  });

  it("every sign-in gets its own state and verifier, and the challenge is S256 of the verifier", () => {
    const a = newSignIn(jar, T);
    const b = newSignIn(jar, T);
    expect(a.signIn.state).not.toBe(b.signIn.state);
    expect(a.signIn.verifier).not.toBe(b.signIn.verifier);
    expect(a.challenge).toBe(createHash("sha256").update(a.signIn.verifier).digest("base64url"));
  });

  it("refuses a changed cookie: another jar, another coin, a later expiry, a bad signature", () => {
    const { signIn } = newSignIn(jar, T);
    const sealed = sealSignIn(signIn, KEY);
    const [body, sig] = sealed.split(".");
    const forged = (change: object) => {
      const b = Buffer.from(JSON.stringify({ ...signIn, ...change })).toString("base64url");
      return `${b}.${sig}`;
    };
    expect(openSignIn(forged({ jarId: "8" }), KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn(forged({ slug: "other" }), KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn(forged({ token: "So11111111111111111111111111111111111111112" }), KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn(forged({ expires: T + 10 * X_STATE_TTL_MS }), KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn(`${body}.${sig!.slice(0, -2)}AA`, KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn(`${body}.`, KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn(body, KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn("", KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn(undefined, KEY, T)).toEqual({ ok: false, why: "invalid" });
    expect(openSignIn("x".repeat(5000), KEY, T)).toEqual({ ok: false, why: "invalid" });
    // Signed with another instance's secret.
    expect(openSignIn(sealSignIn(signIn, cookieKey("other-secret")), KEY, T)).toEqual({ ok: false, why: "invalid" });
  });

  it("refuses a well-signed cookie of the wrong shape", () => {
    const body = Buffer.from(JSON.stringify({ state: "a.b", verifier: "v" })).toString("base64url");
    const sig = createHmac("sha256", KEY).update(body).digest("base64url");
    expect(openSignIn(`${body}.${sig}`, KEY, T)).toEqual({ ok: false, why: "invalid" });
  });

  it("expires after 10 minutes", () => {
    const { signIn } = newSignIn(jar, T);
    const sealed = sealSignIn(signIn, KEY);
    expect(openSignIn(sealed, KEY, T + X_STATE_TTL_MS - 1).ok).toBe(true);
    expect(openSignIn(sealed, KEY, T + X_STATE_TTL_MS)).toEqual({ ok: false, why: "expired" });
  });

  it("the key is derived from the client secret, not the secret itself", () => {
    expect(KEY.equals(Buffer.from(APP.clientSecret))).toBe(false);
    expect(KEY).toEqual(createHmac("sha256", APP.clientSecret).update("tipjar x sign-in cookie v1").digest());
  });

  it("is HttpOnly, Secure, SameSite=Lax, for the callback path only, for 10 minutes", () => {
    expect(signInCookie("v")).toBe("__Secure-tipjar_x=v; Path=/api/x/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax");
    expect(readCookie("a=1; __Secure-tipjar_x=abc.def; b=2", "__Secure-tipjar_x")).toBe("abc.def");
    expect(readCookie("a=1", "__Secure-tipjar_x")).toBeUndefined();
    expect(readCookie(undefined, "__Secure-tipjar_x")).toBeUndefined();
  });

  it("compares states exactly", () => {
    expect(sameState("acme.abc", "acme.abc")).toBe(true);
    expect(sameState("acme.abc", "acme.abd")).toBe(false);
    expect(sameState("acme.abc", "acme.ab")).toBe(false);
  });
});

describe("the X authorize link", () => {
  it("asks for users.read and tweet.read with PKCE S256 and our callback", () => {
    const url = new URL(authorizeUrl(APP, "acme.state", "challenge"));
    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "client-id",
      redirect_uri: "https://buymeabeer.xyz/api/x/callback",
      scope: "users.read tweet.read",
      state: "acme.state",
      code_challenge: "challenge",
      code_challenge_method: "S256",
    });
  });
});

describe("asking X who signed in", () => {
  afterEach(() => vi.restoreAllMocks());

  function fakeX(answers: { token?: Response; me?: Response }) {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url === X_TOKEN_URL) return answers.token ?? Response.json({ token_type: "bearer", access_token: "SECRET-ACCESS-TOKEN", scope: "users.read tweet.read" });
      if (url === X_ME_URL) return answers.me ?? Response.json({ data: { id: "1234567890", name: "Coin", username: "CoinOfficial" } });
      if (url === X_REVOKE_URL) return Response.json({ revoked: true });
      throw new Error(`unexpected ${url}`);
    }) as unknown as typeof fetch;
    return { client: createXClient(APP, f), calls };
  }

  it("trades the code with the verifier (confidential client), reads users/me, then revokes the token", async () => {
    const logs: unknown[] = [];
    for (const m of ["log", "warn", "error", "info", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a));
    const { client, calls } = fakeX({});
    expect(await client.whoSignedIn("the-code", "the-verifier")).toEqual({ id: "1234567890", username: "CoinOfficial" });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.map((c) => c.url)).toEqual([X_TOKEN_URL, X_ME_URL, X_REVOKE_URL]);
    const token = calls[0]!;
    expect(token.init.method).toBe("POST");
    expect((token.init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("client-id:client-secret").toString("base64")}`);
    expect(Object.fromEntries(new URLSearchParams(String(token.init.body)))).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: APP.redirectUri,
      code_verifier: "the-verifier",
      client_id: "client-id",
    });
    expect(token.init.redirect).toBe("error");
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe("Bearer SECRET-ACCESS-TOKEN");
    expect(new URLSearchParams(String(calls[2]!.init.body)).get("token")).toBe("SECRET-ACCESS-TOKEN");
    expect(JSON.stringify(logs)).not.toContain("SECRET-ACCESS-TOKEN");
  });

  it("fails on a refused code, a missing token, or an answer without a valid user", async () => {
    const cases = [
      { token: Response.json({ error: "invalid_request" }, { status: 400 }) },
      { token: Response.json({ token_type: "bearer" }) },
      { token: new Response("<html>", { status: 502 }) },
      { me: Response.json({ errors: [{}] }, { status: 401 }) },
      { me: Response.json({ data: { id: "123", username: "bad name" } }) },
      { me: Response.json({ data: { id: "abc", username: "Coin" } }) },
      { me: Response.json({ data: { id: 123, username: "Coin" } }) },
      { me: new Response("x".repeat(70_000)) },
    ];
    for (const answers of cases) {
      const { client } = fakeX(answers);
      await expect(client.whoSignedIn("c", "v")).rejects.toThrow();
    }
  });

  it("asks beforeMe only once X gave a token; a busy answer skips users/me and still revokes", async () => {
    let asked = 0;
    const refused = fakeX({ token: Response.json({ error: "invalid_request" }, { status: 400 }) });
    await expect(refused.client.whoSignedIn("c", "v", () => void asked++)).rejects.toThrow();
    expect(asked).toBe(0);
    const busy = fakeX({});
    await expect(
      busy.client.whoSignedIn("c", "v", () => {
        asked++;
        throw new XBusyError("cap");
      }),
    ).rejects.toBeInstanceOf(XBusyError);
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toBe(1);
    expect(busy.calls.map((c) => c.url)).toEqual([X_TOKEN_URL, X_REVOKE_URL]);
  });

  it("still revokes the token when users/me fails", async () => {
    const { client, calls } = fakeX({ me: Response.json({}, { status: 500 }) });
    await expect(client.whoSignedIn("c", "v")).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.map((c) => c.url)).toContain(X_REVOKE_URL);
  });
});

describe("X settings", () => {
  const base = { NETWORK: "testnet", WEB_ORIGINS: "https://buymeabeer.xyz" };
  it("off without X_CLIENT_ID", () => {
    expect(loadConfig(base).x).toBeUndefined();
  });
  it("needs the secret too, and takes the callback from PUBLIC_URL", () => {
    expect(() => loadConfig({ ...base, X_CLIENT_ID: "id" })).toThrow(/X_CLIENT_SECRET/);
    expect(loadConfig({ ...base, X_CLIENT_ID: "id", X_CLIENT_SECRET: "s", PUBLIC_URL: "https://beer.example/some/path" }).x).toEqual({
      clientId: "id",
      clientSecret: "s",
      redirectUri: "https://beer.example/api/x/callback",
    });
  });
  it("needs https, except on this computer", () => {
    expect(() => loadConfig({ ...base, X_CLIENT_ID: "id", X_CLIENT_SECRET: "s", PUBLIC_URL: "http://beer.example" })).toThrow(/https/);
    expect(loadConfig({ ...base, X_CLIENT_ID: "id", X_CLIENT_SECRET: "s", PUBLIC_URL: "http://localhost:8787" }).x?.redirectUri).toBe("http://localhost:8787/api/x/callback");
  });
});
