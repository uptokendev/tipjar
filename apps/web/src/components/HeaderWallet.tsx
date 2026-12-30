/** The header's wallet button: connect from any page, and see what is connected. */
import { useEffect, useRef, useState } from "react";
import { solanaWalletLabel } from "../wallet/names";
import { loadWallets, useWallets } from "../wallet/store";
import { EvmWalletButtons, SolanaWalletButtons } from "./WalletButtons";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function Connected({ label, address, disconnectLabel, onDisconnect }: { label: string; address: string; disconnectLabel: string; onDisconnect: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [address]);
  return (
    <div className="wallet-box">
      <div className="muted small">{label}</div>
      <div className="mono">{address}</div>
      <div className="chips">
        <button type="button" className="link" onClick={() => void navigator.clipboard?.writeText(address).then(() => setCopied(true), () => {})}>
          {copied ? "Copied" : "Copy address"}
        </button>
        <button type="button" className="link" onClick={onDisconnect}>
          {disconnectLabel}
        </button>
      </div>
    </div>
  );
}

export function HeaderWallet() {
  const { api, status, evm, solana } = useWallets();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const evmAddress = evm.isConnected ? evm.address : undefined;
  const solAddress = solana.address;
  const shown = [evmAddress, solAddress].filter(Boolean).map((a) => short(a!)).join(" · ");

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const escape = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div className="wallet-menu" ref={root}>
      <button
        type="button"
        className={`button wallet-button${shown ? " connected" : ""}`}
        aria-expanded={open}
        aria-label={shown ? `Wallet ${shown}` : "Connect wallet"}
        onClick={() => {
          loadWallets();
          setOpen((o) => !o);
        }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M19 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6" />
          <path d="M16 14h.01" />
        </svg>
        <span className="wallet-button-text">{shown || "Connect wallet"}</span>
      </button>
      {open && (
        <div className="wallet-panel card shadow" role="dialog" aria-label="Wallets">
          {!api ? (
            status === "failed" ? (
              <div className="hint error">Could not load the wallet code. Reload the page and try again.</div>
            ) : (
              <p className="muted">Loading wallets…</p>
            )
          ) : (
            <>
              <div className="label">EVM wallet</div>
              {evmAddress ? (
                <Connected label={evm.name ?? "Browser wallet"} address={evmAddress} disconnectLabel="Disconnect EVM" onDisconnect={() => api.disconnectEvm()} />
              ) : (
                <EvmWalletButtons />
              )}
              <div className="label">Solana wallet</div>
              {solAddress ? (
                <Connected label={solanaWalletLabel(solana.name ?? "Solana wallet")} address={solAddress} disconnectLabel="Disconnect Solana" onDisconnect={() => api.disconnectSolana()} />
              ) : (
                <SolanaWalletButtons />
              )}
            </>
          )}
          <a className="my-jars" href="/mine">
            My jars
          </a>
        </div>
      )}
    </div>
  );
}
