import { ADD_PROJECT, chainCoins, faq, FEE_NOTE, HOW_IT_WORKS, OPEN_SOURCE_NOTE, SITE_NAME, SITE_REPO_URL, siteLead } from "@tipjar/core";
import { Fragment, useState } from "react";
import { Beer } from "../components/Beer";
import { useHostJar } from "../components/HostBeer";
import { NETWORK } from "../config";
import { PREVIEW_ENABLED } from "../jars";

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
          <h1>{SITE_NAME}</h1>
          <p className="lead">{siteLead(NETWORK)}</p>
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
          <p>{HOW_IT_WORKS}</p>
        </div>
        <div className="card">
          <h2>Add your project</h2>
          <p>
            {ADD_PROJECT} <code>{window.location.host}/your-project</code>.
          </p>
        </div>
        <div className="card">
          <h2>Chains and coins</h2>
          <ul>
            {chainCoins(NETWORK).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <div className="card">
          <h2>No fee, open source</h2>
          <p>{FEE_NOTE}</p>
          <p>
            {OPEN_SOURCE_NOTE}{" "}
            <a href={SITE_REPO_URL} target="_blank" rel="noreferrer">
              View the code
            </a>
          </p>
        </div>
      </div>

      <section className="card faq">
        <h2>Questions and answers</h2>
        {faq(NETWORK).map((f) => (
          <Fragment key={f.q}>
            <h3>{f.q}</h3>
            <p>{f.a}</p>
          </Fragment>
        ))}
      </section>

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
