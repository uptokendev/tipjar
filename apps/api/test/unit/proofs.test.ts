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
    expect(() => verifySolanaProof({ address, message: "anything at all", signature: sig })).toThrow(/cannot receive tips/);
  });

  it("refuses a wrong-length signature", () => {
    expect(() => verifySolanaProof({ address: "So11111111111111111111111111111111111111112", message: "x", signature: Buffer.alloc(10).toString("base64") })).toThrow(/wrong length/);
  });
});

describe("config", () => {
  it("on mainnet, refuses to start without our own RPCs for contract-wallet checks", () => {
    expect(() => loadConfig({ NETWORK: "mainnet", WEB_ORIGINS: "https://tip.memewar.zone" })).toThrow(/RPC_ETHEREUM, RPC_BASE, RPC_ARBITRUM, RPC_BNB, RPC_ROBINHOOD/);
    const ok = loadConfig({
      NETWORK: "mainnet",
      WEB_ORIGINS: "https://tip.memewar.zone",
      RPC_ETHEREUM: "https://a", RPC_BASE: "https://b", RPC_ARBITRUM: "https://c", RPC_BNB: "https://d", RPC_ROBINHOOD: "https://e",
    });
    expect(ok.network).toBe("mainnet");
  });

  it("testnet may use the public RPCs", () => {
    expect(loadConfig({ NETWORK: "testnet" }).network).toBe("testnet");
  });
});
