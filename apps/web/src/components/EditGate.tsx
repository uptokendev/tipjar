/**
 * The edit page opens only for a connected wallet that is on the jar. This keeps the settings
 * form away from passers-by; what protects the jar is still the server, which takes a change
 * only with a signature from one of its wallets.
 */
import { useEffect, useState } from "react";
import { walletOnJar } from "../approval";
import type { PublicJar } from "../api";
import { loadWallets, useWallets } from "../wallet/store";
import { JarEditor } from "./JarEditor";
import { EvmWalletButtons, SolanaWalletButtons } from "./WalletButtons";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function EditGate({ jar }: { jar: PublicJar }) {
  const { api, evm, solana } = useWallets();
  useEffect(loadWallets, []);
  const evmAccounts = evm.isConnected && evm.address ? [evm.address, ...evm.addresses] : [];
  const allowed = walletOnJar(jar.wallets, evmAccounts, solana.address);
  // Once open it stays open for this page load: switching accounts to sign must not drop the form.
  const [opened, setOpened] = useState(false);
  if (allowed && !opened) setOpened(true);
  if (opened || allowed) return <JarEditor mode="edit" jar={jar} />;

  const { evm: jarEvm, solana: jarSol } = jar.wallets;
  const evmAddress = evmAccounts[0];
  const solAddress = solana.address;
  return (
    <div className="editor">
      <div className="card shadow">
        <h1>Change {jar.name}</h1>
        <p>Connect a wallet that is on this jar to edit it.</p>

        {(jarEvm || evmAddress) && (
          <>
            <div className="label">EVM wallet</div>
            {jarEvm && (
              <p className="muted small">
                On this jar: <span className="mono">{short(jarEvm.address)}</span>
              </p>
            )}
            {evmAddress ? (
              <>
                <p>{short(evmAddress)} is not on this jar.</p>
                <div className="chips">
                  {jarEvm && (
                    <button type="button" className="button secondary" disabled={evm.connecting} onClick={() => api?.switchEvmAccount()}>
                      {evm.connecting ? "Check your wallet…" : "Check another account"}
                    </button>
                  )}
                  <button type="button" className="link" onClick={() => api?.disconnectEvm()}>
                    Disconnect
                  </button>
                </div>
                {evm.error && <div className="hint error" role="alert">{evm.error}</div>}
              </>
            ) : (
              <EvmWalletButtons />
            )}
          </>
        )}

        {(jarSol || solAddress) && (
          <>
            <div className="label">Solana wallet</div>
            {jarSol && (
              <p className="muted small">
                On this jar: <span className="mono">{short(jarSol.address)}</span>
              </p>
            )}
            {solAddress ? (
              <>
                <p>{short(solAddress)} is not on this jar.</p>
                <div className="chips">
                  {jarSol && (
                    <button type="button" className="button secondary" disabled={solana.connecting} onClick={() => api?.reconnectSolana()}>
                      Check another account
                    </button>
                  )}
                  <button type="button" className="link" onClick={() => api?.disconnectSolana()}>
                    Disconnect
                  </button>
                </div>
                {jarSol && <div className="hint">Switch to {short(jarSol.address)} inside your wallet first, then press the button.</div>}
                {solana.error && <div className="hint error" role="alert">{solana.error}</div>}
              </>
            ) : (
              <SolanaWalletButtons />
            )}
          </>
        )}

        <p className="small">
          <a href={`/${jar.slug}`}>Back to {jar.name}</a>
        </p>
      </div>
    </div>
  );
}
