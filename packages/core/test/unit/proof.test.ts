import { parseSiweMessage, validateSiweMessage } from "viem/siwe";
import { describe, expect, it } from "vitest";
import { buildProofMessage, isReservedSlug, slugify, walletsIntent, type ProofChallenge } from "../../src/index.js";

const base: ProofChallenge = {
  kind: "evm",
  address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  action: "create",
  slug: "my-project",
  nonce: "a1b2c3d4e5f6a7b8",
  origin: "https://buymeabeer.xyz",
  evmChainId: 8453,
  network: "mainnet",
  wallets: { evm: { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", chains: ["ethereum", "base"] } },
  issuedAt: new Date("2026-12-28T15:00:00.000Z"),
  expiresAt: new Date("2026-12-28T15:10:00.000Z"),
};

describe("buildProofMessage", () => {
  it("EVM: a valid EIP-4361 message bound to our domain, the jar and the nonce", () => {
    const msg = buildProofMessage(base);
    const parsed = parseSiweMessage(msg);
    expect(parsed).toMatchObject({ domain: "buymeabeer.xyz", address: base.address, chainId: 8453, nonce: base.nonce, uri: "https://buymeabeer.xyz", version: "1" });
    expect(parsed.statement).toContain('create the tip jar "my-project"');
    expect(parsed.statement).toContain("Tips will go to: EVM 0xaf88d065e77c8cC2239327C5EDb3A432268e5831 on Ethereum, Base.");
    expect(validateSiweMessage({ message: parsed, domain: "buymeabeer.xyz", time: new Date("2026-12-28T15:05:00Z") })).toBe(true);
    expect(validateSiweMessage({ message: parsed, domain: "evil.example", time: new Date("2026-12-28T15:05:00Z") })).toBe(false);
    expect(validateSiweMessage({ message: parsed, domain: "buymeabeer.xyz", time: new Date("2026-12-28T15:11:00Z") })).toBe(false);
  });

  it("Solana: SIWS layout with domain, address, chain and times", () => {
    const msg = buildProofMessage({ ...base, kind: "solana", address: "So11111111111111111111111111111111111111112", action: "edit", network: "testnet", wallets: { solana: { address: "So11111111111111111111111111111111111111112" } } });
    expect(msg.split("\n")).toEqual([
      "buymeabeer.xyz wants you to sign in with your Solana account:",
      "So11111111111111111111111111111111111111112",
      "",
      'Prove you own this wallet to change the tip jar "my-project". Tips will go to: Solana So11111111111111111111111111111111111111112. This is free and sends no transaction.',
      "",
      "URI: https://buymeabeer.xyz",
      "Version: 1",
      "Chain ID: devnet",
      "Nonce: a1b2c3d4e5f6a7b8",
      "Issued At: 2026-12-28T15:00:00.000Z",
      "Expiration Time: 2026-12-28T15:10:00.000Z",
    ]);
  });

  it("EVM needs a chain id", () => {
    expect(() => buildProofMessage({ ...base, evmChainId: undefined })).toThrow(/evmChainId/);
  });
});

describe("walletsIntent", () => {
  it("is the same for the same wallets in any chain order, different otherwise", () => {
    const a = walletsIntent({ evm: { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", chains: ["base", "ethereum"] } });
    const b = walletsIntent({ evm: { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", chains: ["ethereum", "base"] } });
    const c = walletsIntent({ evm: { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", chains: ["ethereum"] } });
    const d = walletsIntent({ evm: { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", chains: ["ethereum", "base"] }, solana: { address: "So11111111111111111111111111111111111111112" } });
    expect(a).toBe(b);
    expect(new Set([a, c, d]).size).toBe(3);
  });
});

describe("slugs", () => {
  it.each([
    ["My Cool Project!", "my-cool-project"],
    ["  Café  Über ", "cafe-uber"],
    ["---", ""],
    ["a".repeat(50), "a".repeat(40)],
  ])("slugify(%j) = %j", (name, slug) => expect(slugify(name)).toBe(slug));

  it("reserves site paths", () => {
    expect(isReservedSlug("new")).toBe(true);
    expect(isReservedSlug("mine")).toBe(true);
    expect(isReservedSlug("API")).toBe(true);
    expect(isReservedSlug("my-project")).toBe(false);
  });
});
