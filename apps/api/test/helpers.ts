import { PGlite } from "@electric-sql/pglite";
import { pgliteDb } from "../src/pglite.js";
import { ed25519 } from "@noble/curves/ed25519";
import { Keypair } from "@solana/web3.js";
import type { EvmChainKey } from "@tipjar/core";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { migrate, pgDb, type Db } from "../src/db.js";
import type { EvmVerifier } from "../src/proofs.js";
import { RateLimiter } from "../src/ratelimit.js";

export const ORIGIN = "http://localhost:5173";

export type Signer =
  | { kind: "evm"; address: string; sign: (message: string) => Promise<string>; account: PrivateKeyAccount }
  | { kind: "solana"; address: string; sign: (message: string) => Promise<string> };

export function evmSigner(): Signer & { kind: "evm" } {
  const account = privateKeyToAccount(generatePrivateKey());
  return { kind: "evm", address: account.address, account, sign: (message) => account.signMessage({ message }) };
}

export function solanaSigner(): Signer {
  const kp = Keypair.generate();
  return {
    kind: "solana",
    address: kp.publicKey.toBase58(),
    sign: async (message) => Buffer.from(ed25519.sign(new TextEncoder().encode(message), kp.secretKey.slice(0, 32))).toString("base64"),
  };
}

export async function setup(opts: { onChain?: EvmVerifier["verifyOnChain"]; config?: Partial<Config> } = {}) {
  // TEST_DATABASE_URL runs the same tests on a real Postgres with the production driver.
  // The schema is wiped first, so point it only at a throwaway database.
  let db: Db;
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    db = pgDb(url);
    await db.exec("drop schema if exists public cascade; create schema public;");
  } else {
    db = pgliteDb(new PGlite());
  }
  await migrate(db);
  let t = new Date("2026-12-28T12:00:00.000Z");
  const clock = { now: () => t, advance: (ms: number) => (t = new Date(t.getTime() + ms)) };
  const onChainCalls: EvmChainKey[] = [];
  const config: Config = { network: "testnet", webOrigins: [ORIGIN], port: 0, trustProxy: false, rpcOverrides: {}, ...opts.config };
  const app = createApp({
    db,
    config,
    now: clock.now,
    limiter: new RateLimiter(() => t.getTime()),
    evmVerifier: {
      verifyOnChain: async (chain, address, message, signature) => {
        onChainCalls.push(chain);
        return opts.onChain ? opts.onChain(chain, address, message, signature) : false;
      },
    },
  });

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.request(path, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as any;
    return { status: res.status, body: json };
  }

  /** Gets a challenge for the signer, naming the jar's intended wallets, and signs it. */
  async function prove(signer: Signer, action: "create" | "edit", jar: { slug: string; wallets: unknown; [k: string]: unknown }) {
    const ch = await call("POST", "/api/challenges", { kind: signer.kind, address: signer.address, action, slug: jar.slug, wallets: jar.wallets });
    if (ch.status !== 200) throw new Error(`challenge failed: ${ch.status} ${JSON.stringify(ch.body)}`);
    return { nonce: ch.body.nonce as string, signature: await signer.sign(ch.body.message), message: ch.body.message as string };
  }

  return { db, app, call, prove, clock, onChainCalls, close: () => db.close() };
}

export function jarBody(slug: string, evm?: string, sol?: string, chains: EvmChainKey[] = ["base", "ethereum"]) {
  return {
    slug,
    name: "My Project",
    description: "Makes things.",
    links: { website: "https://example.org" },
    wallets: {
      ...(evm ? { evm: { address: evm, chains } } : {}),
      ...(sol ? { solana: { address: sol } } : {}),
    },
  };
}
