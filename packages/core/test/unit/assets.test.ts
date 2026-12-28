import { describe, expect, it } from "vitest";
import { CHAIN_KEYS, TOKENS, assetsFor } from "../../src/index.js";

describe("token allowlist", () => {
  it("has no duplicate asset ids or addresses per chain and network", () => {
    for (const chain of CHAIN_KEYS) {
      for (const network of ["mainnet", "testnet"] as const) {
        const list = assetsFor(chain, network);
        expect(new Set(list.map((a) => a.id)).size).toBe(list.length);
        const addrs = TOKENS[chain][network].map((t) => t.address.toLowerCase());
        expect(new Set(addrs).size).toBe(addrs.length);
      }
    }
  });

  it("uses the right token kind per chain", () => {
    for (const chain of CHAIN_KEYS) {
      for (const t of [...TOKENS[chain].mainnet, ...TOKENS[chain].testnet]) {
        expect(t.kind).toBe(chain === "solana" ? "spl" : "erc20");
      }
    }
  });

  it("puts the native coin last", () => {
    for (const chain of CHAIN_KEYS) expect(assetsFor(chain, "mainnet").at(-1)!.id).toBe("native");
  });
});
