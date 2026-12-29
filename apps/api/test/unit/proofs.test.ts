import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { loadConfig } from "../../src/config.js";
import { verifySolanaProof } from "../../src/proofs.js";

describe("Solana proofs", () => {
  it("refuses a small-order public key, whose 'signature' would verify for any message", () => {
    // The identity point (y = 1) as a public key; R = identity, S = 0 passes lenient ed25519 checks.
    const identity = new Uint8Array(32);
    identity[0] = 1;
    const address = new PublicKey(identity).toBase58();
    const sig = Buffer.concat([Buffer.from(identity), Buffer.alloc(32)]).toString("base64");
    expect(() => verifySolanaProof({ address, message: "anything at all", signature: sig })).toThrow(/cannot receive beers/);
  });

  it("refuses a wrong-length signature", () => {
    expect(() => verifySolanaProof({ address: "So11111111111111111111111111111111111111112", message: "x", signature: Buffer.alloc(10).toString("base64") })).toThrow(/wrong length/);
  });
});

describe("config", () => {
  it("on mainnet, refuses to start without our own RPCs for contract-wallet and tip checks", () => {
    const base = { NETWORK: "mainnet", WEB_ORIGINS: "https://beer.memewar.zone" };
    const evm = { RPC_ETHEREUM: "https://a", RPC_BASE: "https://b", RPC_ARBITRUM: "https://c", RPC_BNB: "https://d", RPC_ROBINHOOD: "https://e" };
    expect(() => loadConfig(base)).toThrow(/RPC_ETHEREUM, RPC_BASE, RPC_ARBITRUM, RPC_BNB, RPC_ROBINHOOD, RPC_SOLANA/);
    expect(() => loadConfig({ ...base, ...evm })).toThrow(/: RPC_SOLANA$/);
    const ok = loadConfig({ ...base, ...evm, RPC_SOLANA: "https://f" });
    expect(ok.network).toBe("mainnet");
    expect(ok.priceRpc).toBe("https://a"); // prices come from our own Ethereum RPC, not a public one
    expect(loadConfig({ ...base, ...evm, RPC_SOLANA: "https://f", PRICE_RPC: "https://p" }).priceRpc).toBe("https://p");
  });

  it("testnet may use the public RPCs", () => {
    expect(loadConfig({ NETWORK: "testnet" }).network).toBe("testnet");
  });
});

describe("rate limit keys", () => {
  it("one key per IPv4 address and per IPv6 /64", async () => {
    const { limitKey } = await import("../../src/app.js");
    expect(limitKey("203.0.113.7")).toBe("203.0.113.7");
    expect(limitKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(limitKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(limitKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(limitKey("2001:0db8:0001:0002:ffff::9")).toBe("2001:db8:1:2::/64");
    expect(limitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(limitKey("::1")).toBe("0:0:0:0::/64");
  });
});
