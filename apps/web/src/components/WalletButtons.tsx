/** One button per wallet found in this browser. Before the wallet code is loaded: one Connect button. */
import { missingSolanaWallets, solanaFirst, solanaWalletLabel } from "../wallet/names";
import { loadWallets, useWallets } from "../wallet/store";

/** Shown until the wallet code is here (it loads on demand, see wallet/store.ts). */
function LoadButton() {
  const { status } = useWallets();
  return (
    <>
      <div className="chips">
        <button type="button" className="button secondary" disabled={status === "loading"} onClick={loadWallets}>
          {status === "loading" ? "Loading wallets…" : "Connect wallet"}
        </button>
      </div>
      {status === "failed" && <div className="hint error">Could not load the wallet code. Reload the page and try again.</div>}
    </>
  );
}

export function EvmWalletButtons({ none = "No EVM wallet found in this browser." }: { none?: string }) {
  const { api, evm } = useWallets();
  if (!api) return <LoadButton />;
  // Wallets that announce themselves (EIP-6963) replace the generic "Injected" entry.
  const announced = evm.connectors.some((c) => c.type === "injected" && c.id !== "injected");
  const hasInjected = "ethereum" in window;
  const shown = evm.connectors.filter((c) => !(c.id === "injected" && (announced || !hasInjected)));
  return (
    <>
      <div className="chips">
        {shown.map((c) => (
          <button type="button" key={c.uid} className="button secondary" disabled={evm.connecting} onClick={() => api.connectEvm(c.uid)}>
            {c.icon && <img src={c.icon} alt="" className="wallet-icon" />}
            {c.id === "injected" ? "Browser wallet" : c.name}
          </button>
        ))}
      </div>
      {shown.length === 0 && <div className="hint">{none}</div>}
      {evm.error && <div className="hint error" role="alert">{evm.error}</div>}
    </>
  );
}

/** `help`: what to do when the wallet someone means is not listed (the jar editor). */
export function SolanaWalletButtons({ none = "No Solana wallet found in this browser.", help = false }: { none?: string; help?: boolean }) {
  const { api, solana } = useWallets();
  if (!api) return <LoadButton />;
  return (
    <>
      <div className="chips">
        {solanaFirst(solana.wallets).map((w) => (
          <button type="button" key={w.name} className="button secondary" disabled={solana.connecting} onClick={() => api.connectSolana(w.name)}>
            {w.icon && <img src={w.icon} alt="" className="wallet-icon" />}
            {solanaWalletLabel(w.name)}
          </button>
        ))}
      </div>
      {solana.wallets.length === 0 && <div className="hint">{none}</div>}
      {solana.wallets.some((w) => w.name === "Phantom") && (
        <div className="hint">Phantom connects the account that is selected in Phantom. Switch it there first to use another one.</div>
      )}
      {help && (
        <div className="hint">
          Don't see your wallet? Unlock it or install it, then reload this page.
          {missingSolanaWallets(solana.wallets.map((w) => w.name)).map((w) => (
            <span key={w.name}>
              {" "}
              <a href={w.url} target="_blank" rel="noreferrer">
                Install {w.name}
              </a>
            </span>
          ))}
        </div>
      )}
      {solana.error && <div className="hint error" role="alert">{solana.error}</div>}
    </>
  );
}
