import { explorerAddressUrl, jarChains, networkInfo, type Jar } from "@tipjar/core";
import { useState } from "react";
import { BurnForm } from "../components/BurnForm";
import type { PublicVerification } from "../api";
import { NETWORK } from "../config";
import { TipFeed } from "../components/TipFeed";
import { TipForm } from "../components/TipForm";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

const DAY = 86_400_000;

export function JarPage({ jar, walletsChangedAt, verified, burnProven }: { jar: Jar; walletsChangedAt?: string | null; verified?: PublicVerification[]; burnProven?: boolean }) {
  // Founder 2026-12-29: two buttons, "Tip the team" and "Buy & burn"; a jar can switch plain tips off.
  const [mode, setMode] = useState<"tip" | "burn">(jar.burn?.tipsOff ? "burn" : "tip");
  const changedDaysAgo = walletsChangedAt ? Math.floor((Date.now() - new Date(walletsChangedAt).getTime()) / DAY) : null;
  const links = Object.entries(jar.links ?? {}).filter(([, v]) => v) as [string, string][];
  const chains = jarChains(jar);
  return (
    <>
      <div className="card jar-head">
        {jar.logoUrl ? <img className="logo" src={jar.logoUrl} alt="" /> : <div className="logo logo-fallback">{initials(jar.name)}</div>}
        <div>
          <h1>{jar.name}</h1>
          {jar.description && <p className="muted">{jar.description}</p>}
          {links.length > 0 && (
            <div className="links">
              {links.map(([k, v]) => (
                <a key={k} href={v} target="_blank" rel="noreferrer noopener">
                  {k === "x" ? "X" : k === "github" ? "GitHub" : "Website"}
                </a>
              ))}
            </div>
          )}
          {jar.slug === "preview" ? (
            <p className="warn">Preview jar built from a link. Not registered.</p>
          ) : (
            <div className="verified-row">
              {verified?.length ? (
                verified.map((v) => (
                  <a key={v.kind} className="pill pill-ok" href={v.url} target="_blank" rel="noreferrer noopener" title={`${v.label} lists this jar and its wallets in its tipjar.json file`}>
                    ✓ Verified {v.label}
                  </a>
                ))
              ) : (
                <span className="pill pill-plain" title="No website or GitHub repo has confirmed this jar yet">
                  Unverified
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      {changedDaysAgo !== null && changedDaysAgo < 7 && (
        <div className="card warn-card">
          The receiving wallets{jar.burn ? " or the Buy & burn token" : ""} of this jar changed{" "}
          {changedDaysAgo === 0 ? "today" : changedDaysAgo === 1 ? "yesterday" : `${changedDaysAgo} days ago`}. If you know the project, check the
          address below with them before you tip.
        </div>
      )}
      {jar.burn && !jar.burn.tipsOff && (
        <div className="mode-switch">
          <button className={`button ${mode === "tip" ? "primary" : "secondary"}`} onClick={() => setMode("tip")}>
            Tip the team
          </button>
          <button className={`button ${mode === "burn" ? "primary" : "secondary"}`} onClick={() => setMode("burn")}>
            Buy & burn
          </button>
        </div>
      )}
      {mode === "burn" && jar.burn ? (
        <BurnForm slug={jar.slug} burn={jar.burn} proven={!!burnProven} jarName={jar.name} />
      ) : (
        chains.length > 0 && <TipForm jar={jar} chains={chains} />
      )}
      {jar.slug !== "preview" && <TipFeed slug={jar.slug} />}
      <div className="card small muted">
        <div>Wallets of this jar:</div>
        {jar.slug !== "preview" && !verified?.length && (
          <div>This jar is not linked to a website or GitHub repo yet. If you know the project, check these addresses with them before you tip.</div>
        )}
        {jar.wallets.solana && (
          <div>
            Solana:{" "}
            <a href={explorerAddressUrl("solana", NETWORK, jar.wallets.solana.address)} target="_blank" rel="noreferrer" className="mono">
              {jar.wallets.solana.address}
            </a>
          </div>
        )}
        {jar.burn && (
          <div>
            Buy & burn token on {networkInfo(jar.burn.chain, NETWORK).name}:{" "}
            <a href={explorerAddressUrl(jar.burn.chain, NETWORK, jar.burn.token)} target="_blank" rel="noreferrer" className="mono">
              {jar.burn.token}
            </a>
          </div>
        )}
        {jar.wallets.evm && (
          <div>
            EVM:{" "}
            <a href={explorerAddressUrl(jar.wallets.evm.chains[0]!, NETWORK, jar.wallets.evm.address)} target="_blank" rel="noreferrer" className="mono">
              {jar.wallets.evm.address}
            </a>
          </div>
        )}
        {jar.slug !== "preview" && (
          <div className="edit-link">
            <a href={`/${jar.slug}/edit`}>Your jar? Change it</a>
          </div>
        )}
      </div>
    </>
  );
}
