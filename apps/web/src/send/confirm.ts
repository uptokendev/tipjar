/**
 * Waits for a Solana transaction by asking for its status about once a second, until it is
 * confirmed, failed, or its blockhash expired. Plain HTTP calls only: no WebSocket, so it works
 * through the API's RPC proxy and through providers that do not offer subscriptions.
 */
import type { Connection } from "@solana/web3.js";
import { TipCheckError } from "./errors";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function confirmSignature(connection: Pick<Connection, "getSignatureStatuses" | "getBlockHeight">, signature: string, lastValidBlockHeight: number): Promise<{ err: unknown }> {
  for (let i = 0; ; i++) {
    const s = (await connection.getSignatureStatuses([signature])).value[0];
    if (s?.err) return { err: s.err };
    if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") return { err: null };
    // The block height only matters near the end: check it every few rounds.
    if (i % 4 === 3 && (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) {
      const last = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
      if (last?.err) return { err: last.err };
      if (last?.confirmationStatus === "confirmed" || last?.confirmationStatus === "finalized") return { err: null };
      throw new TipCheckError("The transaction expired before it was confirmed. Nothing was sent. Try again.");
    }
    await sleep(1_200);
  }
}
