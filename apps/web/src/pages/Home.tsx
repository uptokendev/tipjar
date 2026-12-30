import { networkInfo, type ChainKey } from "@tipjar/core";
import { useState } from "react";
import { Beer } from "../components/Beer";
import { useHostJar } from "../components/HostBeer";
import { NETWORK } from "../config";
import { PREVIEW_ENABLED } from "../jars";

const CHAIN_ORDER: ChainKey[] = ["solana", "bnb", "robinhood", "ethereum", "base", "arbitrum"];

export function Home() {
  const [evm, setEvm] = useState("");
  const [sol, setSol] = useState("");
  const [name, setName] = useState("");
  const host = useHostJar();

  const previewHref = () => {
    const p = new URLSearchParams();
    if (name.trim()) p.set("name", name.trim());
    if (evm.trim()) p.set("evm", evm.trim());
    if (sol.trim()) p.set("sol", sol.trim());
    return `/preview?${p.toString()}`;
  };

  return (
    <div className="home">
      <section className="hero">
        <div>
          <h1>Buy me a beer</h1>
          <p className="lead">
            Buy a project a beer from $1 on {CHAIN_ORDER.map((k) => networkInfo(k, NETWORK).name).join(", ")}. It goes straight to the project's wallet.
          </p>
          <a className="button primary big" href="/new">
            Make your own jar
          </a>
        </div>
        <div className="hero-mug">
          <Beer size={240} />
        </div>
      </section>

      <div className="home-cards">
        <div className="card">
          <h2>How it works</h2>
          <p>
            A beer is one transfer from your wallet to the project's wallet, in USDC, USDT or the chain's own coin. No sign-up, no fee, and this site
            never holds the money.
          </p>
        </div>
        <div className="card">
          <h2>Add your project</h2>
          <p>
            Pick a name, add the wallets that receive beers, and sign once with each wallet to prove it is yours. Signing is free. You get a link like{" "}
            <code>{window.location.host}/your-project</code>.
          </p>
        </div>
      </div>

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
          <a className={`button amber ${evm.trim() || sol.trim() ? "" : "disabled"}`} href={evm.trim() || sol.trim() ? previewHref() : undefined}>
            Open preview jar
          </a>
        </div>
      )}

      {host && (
        <p className="muted small center">
          Free and open source. A beer for <a href={`/${host.slug}`}>{host.name}</a> helps keep it running.
        </p>
      )}
    </div>
  );
}
