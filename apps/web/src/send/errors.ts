/** Turns wallet and RPC errors into one short sentence for the tipper. */
export function friendlyError(e: unknown): string {
  const err = e as { name?: string; code?: number; shortMessage?: string; message?: string; cause?: unknown };
  const text = `${err?.name ?? ""} ${err?.shortMessage ?? ""} ${err?.message ?? ""}`.toLowerCase();
  if (err?.code === 4001 || /user rejected|rejected the request|user denied|declined|cancel/.test(text)) {
    return "You cancelled in your wallet. Nothing was sent.";
  }
  if (/insufficient funds|insufficient lamports|exceeds balance/.test(text)) return "Not enough funds in this wallet for the beer and the network fee.";
  if (/blockhash not found|block height exceeded|expired/.test(text)) return "The transaction expired before it was signed. Please try again.";
  if (/chain.*not configured|unrecognized chain|wallet_addethereumchain/.test(text)) return "Your wallet could not switch to this network. Add it in your wallet and try again.";
  return err?.shortMessage || err?.message?.split("\n")[0] || "Something went wrong. Nothing was sent.";
}

export class TipCheckError extends Error {}
