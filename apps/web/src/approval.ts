/**
 * What a jar change still needs, as the server checks it (PUT /api/jars/:slug): every wallet
 * that is new on the jar signs once, and one wallet that is on the jar now approves.
 */
export interface WalletRef {
  kind: "evm" | "solana";
  address: string;
}

export function missingSignatures(current: WalletRef[], next: WalletRef[], signed: (wallet: WalletRef) => boolean): string[] {
  const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  const isCurrent = (w: WalletRef) => current.some((c) => c.kind === w.kind && c.address === w.address);
  return [
    ...(next.length === 0 ? ["a receiving wallet"] : []),
    ...next.filter((w) => !isCurrent(w) && !signed(w)).map((w) => `${short(w.address)} signs (new wallet)`),
    ...(current.some(signed) ? [] : ["one wallet on the jar now approves"]),
  ];
}
