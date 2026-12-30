/**
 * The project's tools for its tips (edit page): hide a message (the tip still counts),
 * remove a tip from the list and the total (for a transfer that was not a tip), or put
 * either back. Each change is one free signature from a wallet that is on the jar now.
 */
import type { PublicJar } from "../api";
import { useWallet } from "@solana/wallet-adapter-react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { createChallenge, getTips, setTipState, type TipState } from "../api";
import { friendlyError } from "../send/errors";
import { TipItem } from "./TipFeed";

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export function TipMessages({ jar }: { jar: PublicJar }) {
  const q = useInfiniteQuery({
    queryKey: ["tips", jar.slug, "manage"],
    queryFn: ({ pageParam }) => getTips(jar.slug, pageParam, true),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
  });
  const queryClient = useQueryClient();
  const evm = useAccount();
  const { signMessageAsync } = useSignMessage();
  const sol = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const evmSigner = jar.wallets.evm && evm.address === jar.wallets.evm.address ? evm.address : null;
  const solSigner = jar.wallets.solana && sol.publicKey?.toBase58() === jar.wallets.solana.address ? jar.wallets.solana.address : null;

  const tips = q.data?.pages.flatMap((p) => p.tips) ?? [];
  if (tips.length === 0) return null;

  async function change(tipId: string, state: TipState) {
    setError(null);
    setBusy(tipId);
    try {
      const kind = evmSigner ? "evm" : solSigner ? "solana" : null;
      if (!kind) throw new Error("Connect a wallet that is on this jar to change its beers");
      const address = (kind === "evm" ? evmSigner : solSigner)!;
      const action = state === "visible" ? "show" : state === "hidden" ? "hide" : "remove";
      const ch = await createChallenge({ kind, address, action, slug: jar.slug, tipId, evmChainId: evm.chainId });
      let signature: string;
      if (kind === "evm") signature = await signMessageAsync({ message: ch.message, account: address as `0x${string}` });
      else {
        if (!sol.signMessage) throw new Error("This Solana wallet cannot sign messages. Try Phantom, Solflare or Backpack.");
        signature = toBase64(await sol.signMessage(new TextEncoder().encode(ch.message)));
      }
      await setTipState(jar.slug, tipId, state, { nonce: ch.nonce, signature });
      await Promise.all([q.refetch(), queryClient.invalidateQueries({ queryKey: ["tips", jar.slug] })]);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(null);
    }
  }

  const busyText = "Sign in your wallet…";
  return (
    <div className="card">
      <h2>Beers on your jar</h2>
      <p className="muted small">
        Hide a message you do not want on your jar; the beer still counts. Remove a transfer that was not a beer; it leaves the
        list and the total. Each change is one free signature.
      </p>
      <ul className="tip-list">
        {tips.map((t) => (
          <TipItem key={t.id} tip={t}>
            <div className="tip-actions">
              {t.removed ? (
                <>
                  <span className="muted small">
                    Removed from the list and the total. Its name and message are not shown.
                    {t.hidden ? " Put back, its message stays hidden." : ""}
                  </span>
                  <button className="link" disabled={!!busy} onClick={() => change(t.id, t.hidden ? "hidden" : "visible")}>
                    {busy === t.id ? busyText : "Put it back"}
                  </button>
                </>
              ) : (
                <>
                  {(t.message || t.name || t.hidden) && (
                    <button className="link" disabled={!!busy} onClick={() => change(t.id, t.hidden ? "visible" : "hidden")}>
                      {busy === t.id ? busyText : t.hidden ? "Show the message again" : "Hide the message"}
                    </button>
                  )}
                  <button className="link" disabled={!!busy} onClick={() => change(t.id, "removed")}>
                    Remove this beer
                  </button>
                </>
              )}
            </div>
          </TipItem>
        ))}
      </ul>
      {q.hasNextPage && (
        <button className="button secondary" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
          {q.isFetchingNextPage ? "Loading…" : "Show more"}
        </button>
      )}
      {!evmSigner && !solSigner && <div className="hint">Connect a wallet that is on this jar to change its beers.</div>}
      {error && <div className="hint error">{error}</div>}
    </div>
  );
}
