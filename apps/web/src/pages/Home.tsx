import { CHAIN_KEYS, networkInfo } from "@tipjar/core";
import { useState } from "react";
import { NETWORK } from "../config";
import { JARS, PREVIEW_ENABLED } from "../jars";

export function Home() {
  const [evm, setEvm] = useState("");
  const [sol, setSol] = useState("");
  const [name, setName] = useState("");

  const previewHref = () => {
    const p = new URLSearchParams();
    if (name.trim()) p.set("name", name.trim());
    if (evm.trim()) p.set("evm", evm.trim());
    if (sol.trim()) p.set("sol", sol.trim());
    return `/preview?${p.toString()}`;
  };

  return (
    <>
      <div className="card">
        <h1>Tip Jar</h1>
        <p>
          Tip a project from $1. Pay with USDC, USDT or the chain's own coin on{" "}
          {CHAIN_KEYS.map((k) => networkInfo(k, NETWORK).name).join(", ")}.
        </p>
        <p className="muted">
          A tip is one transfer from your wallet to the project's wallet. No sign-up, no fee, and this site never holds the money.
        </p>
      </div>

      {JARS.size > 0 && (
        <div className="card">
          <h2>Jars</h2>
          <ul className="jar-list">
            {[...JARS.values()].map((j) => (
              <li key={j.slug}>
                <a href={`/${j.slug}`}>{j.name}</a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {PREVIEW_ENABLED && (
        <div className="card">
          <h2>Try it on testnet</h2>
          <p className="muted">Paste your own test wallets to open a preview jar. Nothing is saved.</p>
          <label className="field">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="My project" maxLength={60} />
          </label>
          <label className="field">
            <span>EVM address (Sepolia, Base Sepolia, Arbitrum Sepolia, BNB Testnet, Robinhood Testnet)</span>
            <input value={evm} onChange={(e) => setEvm(e.target.value)} placeholder="0x..." spellCheck={false} />
          </label>
          <label className="field">
            <span>Solana address (Devnet)</span>
            <input value={sol} onChange={(e) => setSol(e.target.value)} placeholder="Solana address" spellCheck={false} />
          </label>
          <a className={`button ${evm.trim() || sol.trim() ? "" : "disabled"}`} href={evm.trim() || sol.trim() ? previewHref() : undefined}>
            Open preview jar
          </a>
        </div>
      )}

      <div className="card">
        <h2>Add your project</h2>
        <p className="muted">
          Creating a jar from this page, with a wallet signature to prove the wallet is yours, comes next. For now jars are files in the repo's{" "}
          <code>apps/web/jars</code> folder.
        </p>
      </div>
    </>
  );
}
