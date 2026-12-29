import { describe, expect, it } from "vitest";
import { jarChains, jarCoin, jarRecipient, parseJar, JarError } from "../../src/index.js";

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

describe("the coin of a jar", () => {
  const base = { slug: "acme", name: "Acme", wallets: { evm: { address: "0x2222222222222222222222222222222222222222", chains: ["base"] } } };
  const token = "0x532f27101965dd16442E59d40670FaF5eBB142E4";

  it("is checked like a Buy & burn token and must be that token when both are set", () => {
    expect(parseJar({ ...base, coin: { chain: "base", token: token.toLowerCase(), tipsOff: true } }).coin).toEqual({ chain: "base", token });
    expect(() => parseJar({ ...base, coin: { chain: "base", token: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" } })).toThrow(/stablecoin/);
    expect(() => parseJar({ ...base, coin: { chain: "moon", token } })).toThrow(/network/);
    expect(() => parseJar({ ...base, coin: { chain: "bnb", token }, burn: { chain: "base", token } })).toThrow(/must be the same/);
  });

  it("is the burn token when the jar names no coin", () => {
    expect(jarCoin(parseJar({ ...base, burn: { chain: "base", token, tipsOff: true } }))).toEqual({ chain: "base", token });
    expect(jarCoin(parseJar(base))).toBeUndefined();
  });
});
