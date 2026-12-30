/**
 * The jars a connected wallet receives beers on. Looking needs no signature: a jar's
 * wallets are public. Changing a jar still does.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { useAccount, useDisconnect } from "wagmi";
import { getWalletJars, type PublicJar } from "../api";
import { JarLogo } from "../components/JarLogo";
import { EvmWalletButtons, SolanaWalletButtons } from "../components/WalletButtons";

export function MyJars() {
  const evm = useAccount();
  const { disconnect: evmDisconnect } = useDisconnect();
  const sol = useWallet();
  const [error, setError] = useState<string | null>(null);
  const evmAddress = evm.isConnected ? evm.address : undefined;
  const solAddress = sol.connected ? sol.publicKey?.toBase58() : undefined;
  const addresses = [evmAddress, solAddress].filter((a): a is `0x${string}` | string => !!a);
  const lookups = useQueries({
    queries: addresses.map((address) => ({ queryKey: ["wallet-jars", address], queryFn: () => getWalletJars(address), retry: 1 })),
  });
  const loading = lookups.some((q) => q.isLoading);
  const failed = lookups.find((q) => q.error)?.error as Error | undefined;
  // A jar with both wallets comes back twice. Newest first.
  const bySlug = new Map<string, PublicJar>(lookups.flatMap((q) => q.data?.jars ?? []).map((j) => [j.slug, j]));
  const jars = [...bySlug.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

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
        {wallet("EVM wallet", evmAddress, () => evmDisconnect(), <EvmWalletButtons />)}
        {wallet("Solana wallet", solAddress, () => void sol.disconnect(), <SolanaWalletButtons onError={setError} />)}
        {error && <div className="hint error">{error}</div>}
      </div>

      {addresses.length > 0 && (
        <div className="card">
          <p className="muted small">Jars for {addresses.join(" and ")}</p>
          {loading && <p className="muted">Loading…</p>}
          {failed && <div className="hint error">{failed.message}</div>}
          {jars.length > 0 && (
            <ul className="jar-list">
              {jars.map((jar) => (
                <li key={jar.slug}>
                  <JarLogo jar={jar} />
                  <div className="jar-list-name">
                    <strong>{jar.name}</strong>
                    <a href={`/${jar.slug}`}>
                      {window.location.host}/{jar.slug}
                    </a>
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
              <p>No jars for this wallet yet</p>
              <a className="button amber" href="/new">
                Make your own jar
              </a>
            </>
          )}
          <p className="muted small">Changes still need a signature from one of the jar's wallets.</p>
        </div>
      )}
    </div>
  );
}
