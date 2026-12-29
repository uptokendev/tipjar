import { describe, expect, it } from "vitest";
import {
  AmountError,
  assertTipCents,
  centsToUnits,
  formatCents,
  formatUnits,
  nativeAsset,
  parseUsdToCents,
  TOKENS,
  unitsToCents,
  type UsdPrice,
} from "../../src/index.js";

const usdc6 = TOKENS.base.mainnet.find((t) => t.id === "usdc")!;
const usdt18 = TOKENS.bnb.mainnet.find((t) => t.id === "usdt")!;
const sol = nativeAsset("solana");
const eth = nativeAsset("ethereum");

describe("parseUsdToCents", () => {
  it.each([
    ["1", 100n],
    ["1.5", 150n],
    ["1.05", 105n],
    ["$20", 2000n],
    [" 1,000.00 ", 100000n],
    ["0.99", 99n],
  ])("%s -> %s cents", (input, cents) => expect(parseUsdToCents(input)).toBe(cents));

  it.each(["", "abc", "-1", "1.001", "1e3", "1.2.3", "$"])("rejects %j", (input) => {
    expect(() => parseUsdToCents(input)).toThrow(AmountError);
  });
});

describe("assertTipCents", () => {
  it("allows exactly $1 and refuses $0.99", () => {
    expect(() => assertTipCents(100n)).not.toThrow();
    expect(() => assertTipCents(99n)).toThrow(/smallest beer is \$1\.00/);
  });
  it("refuses above $10,000", () => {
    expect(() => assertTipCents(1_000_001n)).toThrow(/largest beer/);
  });
});

describe("centsToUnits for stablecoins", () => {
  it("$1 USDC (6 decimals) is 1_000_000", () => expect(centsToUnits(100n, usdc6)).toBe(1_000_000n));
  it("$5.25 USDT on BNB (18 decimals)", () => expect(centsToUnits(525n, usdt18)).toBe(5_250_000_000_000_000_000n));
  it("round-trips", () => expect(unitsToCents(centsToUnits(1234n, usdc6), usdc6)).toBe(1234n));
});

describe("centsToUnits for native coins", () => {
  // SOL at $150.00000000 (15000000000 * 10^-8, as a Chainlink USD feed reports it)
  const solPrice: UsdPrice = { price: 15_000_000_000n, expo: -8, publishTime: 0 };
  // ETH at $3,333.33 (does not divide evenly)
  const ethPrice: UsdPrice = { price: 333_333_000_000n, expo: -8, publishTime: 0 };

  it("$1 of SOL at $150 = 6_666_667 lamports (rounded up)", () => {
    expect(centsToUnits(100n, sol, solPrice)).toBe(6_666_667n);
  });

  it("never sends less than the dollar amount (round up)", () => {
    for (const cents of [100n, 101n, 333n, 999n, 2000n, 123_456n]) {
      const wei = centsToUnits(cents, eth, ethPrice);
      expect(unitsToCents(wei, eth, ethPrice)).toBeGreaterThanOrEqual(cents);
      // and at most one base unit more than needed
      expect(unitsToCents(wei - 1n, eth, ethPrice)).toBeLessThan(cents);
    }
  });

  it("handles a positive exponent", () => {
    expect(centsToUnits(100n, eth, { price: 2n, expo: 3, publishTime: 0 })).toBe(500_000_000_000_000n);
  });

  it("needs a price", () => expect(() => centsToUnits(100n, sol)).toThrow(/No SOL price/));
  it("refuses a zero or negative price", () => {
    expect(() => centsToUnits(100n, sol, { price: 0n, expo: -8, publishTime: 0 })).toThrow(/Bad SOL price/);
  });
});

describe("formatting", () => {
  it("formatCents", () => {
    expect(formatCents(100n)).toBe("$1.00");
    expect(formatCents(123456n)).toBe("$1,234.56");
  });
  it("formatUnits", () => {
    expect(formatUnits(6_666_667n, 9)).toBe("0.006666");
    expect(formatUnits(1_000_000n, 6)).toBe("1");
    expect(formatUnits(1n, 18)).toBe("<0.000001");
    expect(formatUnits(0n, 18)).toBe("0");
  });
});
