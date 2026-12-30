/**
 * The jars a connected wallet receives beers on. Looking needs no signature: a jar's
 * wallets are public. Changing a jar still does.
 */
import { useQueries } from "@tanstack/react-query";
import { useEffect } from "react";
import { getWalletJars, type PublicJar } from "../api";
import { JarLogo } from "../components/JarLogo";
import { EvmWalletButtons, SolanaWalletButtons } from "../components/WalletButtons";
import { loadWallets, useWallets } from "../wallet/store";

/** One request each, so a wallet with many accounts stays inside the API's limit. */
const MAX_ADDRESSES = 10;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function MyJars() {
  const { api, evm, solana } = useWallets();
  useEffect(loadWallets, []);
  const evmAddress = evm.isConnected ? evm.address : undefined;
  const solAddress = solana.address;
  // Every account the EVM wallet shares with this site, the active one first: the jar is
  // often on another one than the account selected in the wallet.
  const evmAccounts = evmAddress ? [...new Set([evmAddress, ...evm.addresses])] : [];
  const addresses: string[] = [...evmAccounts, ...(solAddress ? [solAddress] : [])].slice(0, MAX_ADDRESSES);
  const lookups = useQueries({
    queries: addresses.map((address) => ({ queryKey: ["wallet-jars", address], queryFn: () => getWalletJars(address), retry: false, staleTime: 60_000 })),
  });
  const loading = lookups.some((q) => q.isLoading);
  const failed = lookups.find((q) => q.error)?.error as Error | undefined;
  // A jar found by two wallets is listed once, with both. Newest first.
  const bySlug = new Map<string, { jar: PublicJar; foundBy: string[] }>();
  lookups.forEach((q, i) => {
    for (const jar of q.data?.jars ?? []) {
      const found = bySlug.get(jar.slug) ?? { jar, foundBy: [] };
      found.foundBy.push(addresses[i]!);
      bySlug.set(jar.slug, found);
    }
  });
  const jars = [...bySlug.values()].sort((a, b) => b.jar.createdAt.localeCompare(a.jar.createdAt));

  const wallet = (label: string, address: string | undefined, disconnect: () => void, buttons: React.ReactNode) => (
    <>
      <div className="label">{label}</div>
      {address ? (
        <div className="wallet-box">
          <div className="row">
            <span className="mono">{address}</span>
            <button type="button" className="link" onClick={disconnect}>
              Disconnect
            </button>
          </div>
        </div>
      ) : (
        buttons
      )}
    </>
  );

  return (
    <div className="editor">
      <div className="card shadow">
        <h1>My jars</h1>
        <p className="muted">Connect a wallet to see the jars that pay it.</p>
        {wallet("EVM wallet", evmAddress, () => api?.disconnectEvm(), <EvmWalletButtons />)}
        {wallet("Solana wallet", solAddress, () => api?.disconnectSolana(), <SolanaWalletButtons />)}
      </div>

      {addresses.length > 0 && (
        <div className="card">
          <p className="muted small">Jars for {addresses.join(" and ")}</p>
          {loading && <p className="muted">Loading…</p>}
          {failed && <div className="hint error">{failed.message}</div>}
          {jars.length > 0 && (
            <ul className="jar-list">
              {jars.map(({ jar, foundBy }) => (
                <li key={jar.slug}>
                  <JarLogo jar={jar} />
                  <div className="jar-list-name">
                    <strong>{jar.name}</strong>
                    <a href={`/${jar.slug}`}>
                      {window.location.host}/{jar.slug}
                    </a>
                    <span className="muted small">Found by {foundBy.map(short).join(" and ")}</span>
                  </div>
                  <div className="chips">
                    <a className="button" href={`/${jar.slug}/edit`}>
                      Settings
                    </a>
                    <a className="button" href={`/${jar.slug}/share`}>
                      Share
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {!loading && !failed && jars.length === 0 && (
            <>
              <p>No jars for {addresses.map(short).join(" and ")}.</p>
              <div className="chips">
                {evmAddress && (
                  <button type="button" className="button secondary" disabled={evm.connecting} onClick={() => api?.switchEvmAccount()}>
                    {evm.connecting ? "Check your wallet…" : solAddress ? "Check another EVM account" : "Check another account"}
                  </button>
                )}
                {solAddress && (
                  <button type="button" className="button secondary" onClick={() => api?.reconnectSolana()}>
                    {evmAddress ? "Check another Solana account" : "Check another account"}
                  </button>
                )}
                <a className="button amber" href="/new">
                  Make your own jar
                </a>
              </div>
              {solAddress && <p className="muted small">{solana.name ?? "Your Solana wallet"} connects the account that is selected in it. Switch it there first, then check again.</p>}
              {evm.error && <div className="hint error">{evm.error}</div>}
              {solana.error && <div className="hint error">{solana.error}</div>}
            </>
          )}
          <p className="muted small">Changes still need a signature from one of the jar's wallets.</p>
        </div>
      )}
    </div>
  );
}
