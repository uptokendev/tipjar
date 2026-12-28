import { describe, expect, it } from "vitest";
import { CHAINLINK_FEEDS, CHAINS, CHAIN_KEYS, fetchPrices, priceFromRound, PriceError, STALE_MARGIN_SECONDS } from "../../src/index.js";

const NOW = 1_800_000_000;
const round = (answer: bigint, updatedAt: number) => [1n, answer, 0n, BigInt(updatedAt), 1n] as const;

describe("priceFromRound", () => {
  it("turns an 8-decimal answer into a price", () => {
    expect(priceFromRound("ETH", round(154_131_470_592n, NOW - 600), NOW)).toEqual({ price: 154_131_470_592n, expo: -8, publishTime: NOW - 600 });
  });
  it("accepts a 24h feed up to heartbeat + margin, refuses one second later", () => {
    const limit = CHAINLINK_FEEDS.SOL.heartbeat + STALE_MARGIN_SECONDS;
    expect(() => priceFromRound("SOL", round(5_859_597_500n, NOW - limit), NOW)).not.toThrow();
    expect(() => priceFromRound("SOL", round(5_859_597_500n, NOW - limit - 1), NOW)).toThrow(/out of date/);
  });
  it("uses the 1h heartbeat for ETH", () => {
    expect(() => priceFromRound("ETH", round(1n, NOW - 3_600 - STALE_MARGIN_SECONDS - 1), NOW)).toThrow(PriceError);
  });
  it("refuses zero and negative answers", () => {
    expect(() => priceFromRound("BNB", round(0n, NOW), NOW)).toThrow(/no price/);
    expect(() => priceFromRound("BNB", round(-5n, NOW), NOW)).toThrow(/no price/);
  });
});

describe("fetchPrices", () => {
  it("reads each symbol once from its feed", async () => {
    const calls: string[] = [];
    const client = {
      readContract: async ({ address }: { address: string }) => {
        calls.push(address);
        return round(100_00000000n, NOW);
      },
    };
    const prices = await fetchPrices(["ETH", "SOL", "ETH"], { client: client as never, nowSeconds: NOW });
    expect([...prices.keys()]).toEqual(["ETH", "SOL"]);
    expect(calls).toEqual([CHAINLINK_FEEDS.ETH.address, CHAINLINK_FEEDS.SOL.address]);
  });
  it("throws a readable error when the RPC fails", async () => {
    const client = { readContract: async () => { throw new Error("socket hang up"); } };
    await expect(fetchPrices(["BNB"], { client: client as never, nowSeconds: NOW })).rejects.toThrow(/not available right now/);
  });
});

it("every chain's native coin has a feed", () => {
  for (const c of CHAIN_KEYS) expect(CHAINLINK_FEEDS[CHAINS[c].native.priceSymbol]).toBeDefined();
});
