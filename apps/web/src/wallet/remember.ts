/**
 * Which wallets this browser had connected, so the next page can restore them. Small on purpose:
 * the first load reads it to decide whether to fetch the wallet code at all. A name only, never
 * an address. A Disconnect, or a restore that does not work, removes it.
 */
export type WalletKind = "evm" | "solana";

const key = (kind: WalletKind) => `tipjar.wallet.${kind}`;

/** Storage can be off (private mode, blocked cookies): then nothing is remembered. */
export function recall(kind: WalletKind): string | null {
  try {
    return window.localStorage.getItem(key(kind));
  } catch {
    return null;
  }
}

export function remember(kind: WalletKind, name: string) {
  try {
    window.localStorage.setItem(key(kind), name);
  } catch {
    /* not remembered */
  }
}

export function forget(kind: WalletKind) {
  try {
    window.localStorage.removeItem(key(kind));
  } catch {
    /* nothing was remembered */
  }
}

export const anyRemembered = () => !!(recall("evm") || recall("solana"));
