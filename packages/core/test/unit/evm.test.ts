import { decodeFunctionData } from "viem";
import { describe, expect, it } from "vitest";
import { buildEvmTip, ERC20_TRANSFER_ABI, EvmTipError, findAsset, nativeAsset, normalizeEvmAddress } from "../../src/index.js";

const RECIPIENT = "0x1111111111111111111111111111111111111111";
const TIPPER = "0x2222222222222222222222222222222222222222";

describe("buildEvmTip", () => {
  it("native: plain value transfer to the recipient, no data", () => {
    const tx = buildEvmTip({ chain: "base", network: "testnet", asset: nativeAsset("base"), recipient: RECIPIENT, amount: 123n });
    expect(tx).toEqual({ chainId: 84532, to: RECIPIENT, value: 123n, data: "0x" });
  });

  it("ERC-20: call to the token, transfer(recipient, amount), no value", () => {
    const usdc = findAsset("arbitrum", "mainnet", "usdc")!;
    const tx = buildEvmTip({ chain: "arbitrum", network: "mainnet", asset: usdc, recipient: RECIPIENT.toUpperCase().replace("0X", "0x"), amount: 1_000_000n });
    expect(tx.chainId).toBe(42161);
    expect(tx.to).toBe("0xaf88d065e77c8cC2239327C5EDb3A432268e5831");
    expect(tx.value).toBe(0n);
    expect(tx.data.slice(0, 10)).toBe("0xa9059cbb");
    const decoded = decodeFunctionData({ abi: ERC20_TRANSFER_ABI, data: tx.data });
    expect(decoded.args).toEqual([RECIPIENT, 1_000_000n]);
  });

  it("uses the right chain id per network", () => {
    const ids = (["ethereum", "base", "arbitrum", "bnb", "robinhood"] as const).map((chain) => [
      buildEvmTip({ chain, network: "mainnet", asset: nativeAsset(chain), recipient: RECIPIENT, amount: 1n }).chainId,
      buildEvmTip({ chain, network: "testnet", asset: nativeAsset(chain), recipient: RECIPIENT, amount: 1n }).chainId,
    ]);
    expect(ids).toEqual([[1, 11155111], [8453, 84532], [42161, 421614], [56, 97], [4663, 46630]]);
  });

  it("refuses a token that is not on the allowlist for that chain", () => {
    const baseUsdc = findAsset("base", "mainnet", "usdc")!;
    expect(() => buildEvmTip({ chain: "arbitrum", network: "mainnet", asset: baseUsdc, recipient: RECIPIENT, amount: 1n })).toThrow(EvmTipError);
    const fake = { ...baseUsdc, address: "0x3333333333333333333333333333333333333333" as const };
    expect(() => buildEvmTip({ chain: "base", network: "mainnet", asset: fake, recipient: RECIPIENT, amount: 1n })).toThrow(/not accepted/);
  });

  it("refuses USDC on Robinhood mainnet until it is checked", () => {
    const rhUsdc = findAsset("robinhood", "testnet", "usdc")!;
    expect(findAsset("robinhood", "mainnet", "usdc")).toBeUndefined();
    expect(() => buildEvmTip({ chain: "robinhood", network: "mainnet", asset: rhUsdc, recipient: RECIPIENT, amount: 1n })).toThrow(/not accepted/);
  });

  it("refuses solana, zero amounts, bad, burn and self addresses, and the token itself", () => {
    const usdc = findAsset("base", "mainnet", "usdc")!;
    const base = { chain: "base" as const, network: "mainnet" as const, asset: usdc, recipient: RECIPIENT, amount: 1n };
    expect(() => buildEvmTip({ ...base, chain: "solana" as never })).toThrow(/not an EVM chain/);
    expect(() => buildEvmTip({ ...base, amount: 0n })).toThrow(/above zero/);
    expect(() => buildEvmTip({ ...base, recipient: "0x123" })).toThrow(/not a valid EVM address/);
    expect(() => buildEvmTip({ ...base, recipient: "0x0000000000000000000000000000000000000000" })).toThrow(/burns/);
    expect(() => buildEvmTip({ ...base, recipient: "0x000000000000000000000000000000000000dead" })).toThrow(/burns/);
    expect(() => buildEvmTip({ ...base, recipient: TIPPER, from: TIPPER })).toThrow(/own wallet/);
    expect(() => buildEvmTip({ ...base, recipient: usdc.kind === "erc20" ? usdc.address : "" })).toThrow(/token contract itself/);
  });
});

describe("normalizeEvmAddress", () => {
  it("checksums lowercase input", () => {
    expect(normalizeEvmAddress(" 0xaf88d065e77c8cc2239327c5edb3a432268e5831 ")).toBe("0xaf88d065e77c8cC2239327C5EDb3A432268e5831");
  });
  it("refuses a wrong checksum", () => {
    expect(() => normalizeEvmAddress("0xAF88d065e77c8cC2239327C5EDb3A432268e5831")).toThrow(/typo/);
  });
  it("accepts all-lowercase and all-uppercase (no checksum given)", () => {
    expect(normalizeEvmAddress("0xAF88D065E77C8CC2239327C5EDB3A432268E5831")).toBe("0xaf88d065e77c8cC2239327C5EDb3A432268e5831");
  });
  it("refuses junk", () => expect(() => normalizeEvmAddress("hello")).toThrow(EvmTipError));
});
