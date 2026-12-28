import { describe, expect, it } from "vitest";
import { jarChains, jarRecipient, parseJar, JarError } from "../../src/index.js";

const good = {
  slug: "my-project",
  name: "My Project",
  links: { website: "https://example.org" },
  wallets: {
    evm: { address: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", chains: ["base", "ethereum"] },
    solana: { address: "So11111111111111111111111111111111111111112" },
  },
};

describe("parseJar", () => {
  it("cleans a good jar and checksums the EVM address", () => {
    const jar = parseJar(good);
    expect(jar.wallets.evm!.address).toBe("0xaf88d065e77c8cC2239327C5EDb3A432268e5831");
    expect(jarChains(jar)).toEqual(["solana", "ethereum", "base"]);
    expect(jarRecipient(jar, "base")).toBe(jar.wallets.evm!.address);
    expect(jarRecipient(jar, "bnb")).toBeUndefined();
  });

  it.each([
    [{ ...good, slug: "AB" }, /Slug/],
    [{ ...good, slug: "-bad" }, /Slug/],
    [{ ...good, name: " " }, /Name is required/],
    [{ ...good, logoUrl: "http://x.org/a.png" }, /https/],
    [{ ...good, logoUrl: "javascript:alert(1)" }, /https/],
    [{ ...good, wallets: {} }, /at least one wallet/],
    [{ ...good, wallets: { evm: { address: good.wallets.evm.address, chains: [] } } }, /at least one EVM chain/],
    [{ ...good, wallets: { evm: { address: good.wallets.evm.address, chains: ["solana"] } } }, /EVM chains/],
    [{ ...good, wallets: { evm: { address: "0x000000000000000000000000000000000000dEaD", chains: ["base"] } } }, /burns/],
    [{ ...good, wallets: { solana: { address: "nope" } } }, /Solana address/],
  ])("refuses bad input %#", (input, err) => {
    expect(() => parseJar(input)).toThrow(err);
  });

  it("refuses non-objects", () => expect(() => parseJar("x")).toThrow(JarError));
});
