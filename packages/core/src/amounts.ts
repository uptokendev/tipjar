/**
 * Dollar amounts and token amounts.
 *
 * All math is in bigint. Dollars are held as whole cents. A tip is never below
 * MIN_TIP_CENTS, and converting dollars to a native coin always rounds the token
 * amount UP, so the tipper never sends less than the dollar amount they picked.
 */

import type { Asset } from "./assets.js";

export const MIN_TIP_CENTS = 100n; // $1.00
/** Upper bound per tip. Guards against a typo like 50000 instead of 50.00. */
export const MAX_TIP_CENTS = 1_000_000n; // $10,000.00

export const PRESET_TIPS_CENTS = [100n, 500n, 2000n] as const;

export class AmountError extends Error {}

/**
 * Parses a dollar amount typed by a person ("5", "5.5", "5.50", "$1,000") into cents.
 * Rejects more than 2 decimals, negatives and anything that is not a number.
 */
export function parseUsdToCents(input: string): bigint {
  const cleaned = input.trim().replace(/^\$/, "").replace(/,/g, "");
  const m = /^(\d{1,9})(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!m) throw new AmountError("Enter an amount in dollars, like 5 or 5.50");
  const whole = BigInt(m[1]!);
  const frac = BigInt((m[2] ?? "").padEnd(2, "0") || "0");
  return whole * 100n + frac;
}

export function formatCents(cents: bigint): string {
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, "0");
  return `$${whole.toLocaleString("en-US")}.${frac}`;
}

export function assertTipCents(cents: bigint): void {
  if (cents < MIN_TIP_CENTS) throw new AmountError(`The smallest beer is ${formatCents(MIN_TIP_CENTS)}`);
  if (cents > MAX_TIP_CENTS) throw new AmountError(`The largest beer is ${formatCents(MAX_TIP_CENTS)}`);
}

/** A USD price: value = price * 10^expo (Chainlink USD feeds: expo = -8). */
export interface UsdPrice {
  price: bigint;
  expo: number;
  /** Unix seconds. */
  publishTime: number;
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

/**
 * Token base units for a dollar amount.
 *
 * Stablecoins: cents * 10^decimals / 100 (exact for decimals >= 2).
 * Native coins: cents * 10^decimals / (100 * price * 10^expo), rounded up.
 */
export function centsToUnits(cents: bigint, asset: Asset, price?: UsdPrice): bigint {
  if (cents <= 0n) throw new AmountError("Amount must be above zero");
  if (asset.usdPegged) {
    if (asset.decimals < 2) throw new AmountError(`${asset.symbol} has too few decimals`);
    return (cents * pow10(asset.decimals)) / 100n;
  }
  if (!price) throw new AmountError(`No ${asset.symbol} price available`);
  if (price.price <= 0n) throw new AmountError(`Bad ${asset.symbol} price`);
  // units = cents * 10^dec / (100 * p * 10^expo)
  let num = cents * pow10(asset.decimals);
  let den = 100n * price.price;
  if (price.expo < 0) num *= pow10(-price.expo);
  else den *= pow10(price.expo);
  return (num + den - 1n) / den; // ceil
}

/** Dollar value (in cents, rounded down) of a token amount. */
export function unitsToCents(units: bigint, asset: Asset, price?: UsdPrice): bigint {
  if (asset.usdPegged) return (units * 100n) / pow10(asset.decimals);
  if (!price) throw new AmountError(`No ${asset.symbol} price available`);
  // cents = units * 100 * p * 10^expo / 10^dec
  let num = units * 100n * price.price;
  let den = pow10(asset.decimals);
  if (price.expo < 0) den *= pow10(-price.expo);
  else num *= pow10(price.expo);
  return num / den;
}

/** Human-readable token amount with at most `maxDecimals` decimals, trailing zeros removed. */
export function formatUnits(units: bigint, decimals: number, maxDecimals = 6): string {
  const whole = units / pow10(decimals);
  let frac = (units % pow10(decimals)).toString().padStart(decimals, "0").slice(0, maxDecimals);
  frac = frac.replace(/0+$/, "");
  // Never show a non-zero amount as 0.
  if (whole === 0n && frac === "" && units > 0n) return `<0.${"0".repeat(Math.max(0, maxDecimals - 1))}1`;
  return frac ? `${whole}.${frac}` : whole.toString();
}
