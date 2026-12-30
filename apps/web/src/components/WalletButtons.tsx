/** One button per wallet found in this browser. Used by the jar editor and My jars. */
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useEffect, useState } from "react";
import { useConnect } from "wagmi";
import { friendlyError } from "../send/errors";

export function EvmWalletButtons() {
  const { connectors, connect, isPending } = useConnect();
  const announced = connectors.some((c) => c.type === "injected" && c.id !== "injected");
  const hasInjected = typeof window !== "undefined" && "ethereum" in window;
  const shown = connectors.filter((c) => !(c.id === "injected" && (announced || !hasInjected)));
  return (
    <div className="chips">
      {shown.map((c) => (
        <button key={c.uid} className="button secondary" disabled={isPending} onClick={() => connect({ connector: c })}>
          {c.icon && <img src={c.icon} alt="" className="wallet-icon" />}
          {c.id === "injected" ? "Browser wallet" : c.name}
        </button>
      ))}
      {shown.length === 0 && <span className="hint">No EVM wallet found in this browser.</span>}
    </div>
  );
}

export function SolanaWalletButtons({ onError }: { onError: (message: string) => void }) {
  const sol = useWallet();
  // Choosing a wallet only selects it; connect once the adapter has it.
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (wanted && sol.wallet && !sol.connected && !sol.connecting) {
      sol.connect().catch((e) => onError(friendlyError(e)));
      setWanted(false);
    }
  }, [wanted, sol, onError]);
  const found = sol.wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);
  return (
    <div className="chips">
      {found.map((w) => (
        <button key={w.adapter.name} className="button secondary" disabled={sol.connecting} onClick={() => { sol.select(w.adapter.name); setWanted(true); }}>
          {w.adapter.icon && <img src={w.adapter.icon} alt="" className="wallet-icon" />}
          {w.adapter.name}
        </button>
      ))}
      {found.length === 0 && <span className="hint">No Solana wallet found in this browser.</span>}
    </div>
  );
}
