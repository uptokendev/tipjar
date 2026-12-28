import { explorerAddressUrl, jarChains, type Jar } from "@tipjar/core";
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

export function JarPage({ jar, walletsChangedAt }: { jar: Jar; walletsChangedAt?: string | null }) {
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
          {jar.slug === "preview" && <p className="warn">Preview jar built from a link. Not registered.</p>}
        </div>
      </div>
      {changedDaysAgo !== null && changedDaysAgo < 7 && (
        <div className="card warn-card">
          The receiving wallets of this jar changed {changedDaysAgo === 0 ? "today" : changedDaysAgo === 1 ? "yesterday" : `${changedDaysAgo} days ago`}.
          If you know the project, check the address below with them before you tip.
        </div>
      )}
      <TipForm jar={jar} chains={chains} />
      {jar.slug !== "preview" && <TipFeed slug={jar.slug} />}
      <div className="card small muted">
        <div>Wallets of this jar:</div>
        {jar.wallets.solana && (
          <div>
            Solana:{" "}
            <a href={explorerAddressUrl("solana", NETWORK, jar.wallets.solana.address)} target="_blank" rel="noreferrer" className="mono">
              {jar.wallets.solana.address}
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
