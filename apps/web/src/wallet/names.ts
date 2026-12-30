/**
 * Wallets people know as EVM wallets that also announce a built-in Solana account. Picked by
 * mistake for Solana, the beers go to an account its owner may never have looked at.
 */
const EVM_FIRST = new Set(["MetaMask", "Rabby Wallet", "Rainbow"]);

/** Solana wallets first, the built-in Solana accounts of EVM wallets last. */
export const solanaFirst = <T extends { name: string }>(wallets: T[]): T[] => [...wallets].sort((a, b) => Number(EVM_FIRST.has(a.name)) - Number(EVM_FIRST.has(b.name)));

export const solanaWalletLabel = (name: string) => (EVM_FIRST.has(name) ? `${name} (Solana account)` : name);

/** Solana wallets we link to when this browser does not have them. */
export const SOLANA_WALLETS = [
  { name: "Phantom", url: "https://phantom.com/download" },
  { name: "Solflare", url: "https://solflare.com/download" },
  { name: "Backpack", url: "https://backpack.app/download" },
];

export const missingSolanaWallets = (detected: string[]) => SOLANA_WALLETS.filter((w) => !detected.includes(w.name));
