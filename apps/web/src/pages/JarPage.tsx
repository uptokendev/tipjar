import { explorerAddressUrl, jarChains, type Jar } from "@tipjar/core";
import { NETWORK } from "../config";
import { TipForm } from "../components/TipForm";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

export function JarPage({ jar }: { jar: Jar }) {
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
      <TipForm jar={jar} chains={chains} />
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
      </div>
    </>
  );
}
