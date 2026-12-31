import { explorerAddressUrl, jarChains, jarCoin, networkInfo, takesBeersOn, type Jar } from "@tipjar/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Beer } from "../components/Beer";
import { BurnForm } from "../components/BurnForm";
import { getTokenInfo, type PublicVerification } from "../api";
import { NETWORK } from "../config";
import { compactUnits, dollars, TipFeed, useTips } from "../components/TipFeed";
import { TipForm } from "../components/TipForm";
import { JarLogo } from "../components/JarLogo";
import { XApprovedPill, XCheck, XLinkResultBanner, XResultBanner } from "../components/XCheck";
import { loadWallets } from "../wallet/store";

const DAY = 86_400_000;

/** What the jar has received so far, from the same list the feed shows. */
function Totals({ jar }: { jar: Jar }) {
  const q = useTips(jar.slug);
  const first = q.data?.pages[0];
  const burned = first?.burned;
  const hasBurns = !!burned && burned.count > 0;
  // The same token lookup the Buy & burn form uses.
  const token = useQuery({
    queryKey: ["token", jar.burn?.chain, jar.burn?.token],
    queryFn: () => getTokenInfo(jar.burn!.chain, jar.burn!.token),
    enabled: !!jar.burn && hasBurns,
    staleTime: 5 * 60_000,
  });
  if (!first) return null;
  const { total } = first;
  const burnMeta = q.data!.pages.flatMap((p) => p.tips).find((t) => t.burn)?.burn;
  return (
    <div className="totals">
      <Beer size={84} level={total.count > 0 || hasBurns ? 1 : 0.1} />
      <div>
        {total.count > 0 ? (
          <>
            <div>
              <span className="total-amount">{dollars(BigInt(total.usdCents))}</span> in beers
            </div>
            <div>
              from {total.count.toLocaleString("en-US")} {total.count === 1 ? "beer" : "beers"}
            </div>
          </>
        ) : (
          <div>No beers yet.</div>
        )}
        {hasBurns && (
          <div>
            {compactUnits(burned.amount, token.data?.decimals ?? burnMeta?.decimals ?? null)} {token.data?.symbol ?? burnMeta?.symbol ?? "tokens"} bought and burned
          </div>
        )}
      </div>
    </div>
  );
}

export function JarPage({
  jar,
  walletsChangedAt,
  verified,
  burnProven,
  tipsAllowed,
  ownerX,
}: {
  jar: Jar;
  walletsChangedAt?: string | null;
  verified?: PublicVerification[];
  burnProven?: boolean;
  tipsAllowed?: boolean;
  /** The coin's X handle that approved this jar (ownerProof "x"). */
  ownerX?: string | null;
}) {
  // Founder 2026-12-29: two buttons, "Buy a beer" and "Buy & burn"; a jar can switch plain tips off.
  // ?mode=burn (website buttons in burn mode) opens on the Buy & burn tab.
  const [mode, setMode] = useState<"tip" | "burn">(() =>
    jar.burn && (jar.burn.tipsOff || new URLSearchParams(window.location.search).get("mode") === "burn") ? "burn" : "tip",
  );
  const changedDaysAgo = walletsChangedAt ? Math.floor((Date.now() - new Date(walletsChangedAt).getTime()) / DAY) : null;
  const links = Object.entries(jar.links ?? {}).filter(([, v]) => v) as [string, string][];
  const chains = jarChains(jar);
  const coin = jarCoin(jar);
  // The jar offers beers, but its coin's owner is not confirmed (launchpad or X): no beers for now.
  const ownerPending = !!coin && !jar.burn?.tipsOff && tipsAllowed === false;
  const tabs = !!jar.burn && !jar.burn.tipsOff && !ownerPending;
  const shown = jar.burn && !tabs ? "burn" : mode;
  // The same token lookup the Buy & burn form uses.
  const token = useQuery({
    queryKey: ["token", coin?.chain, coin?.token],
    queryFn: () => getTokenInfo(coin!.chain, coin!.token),
    enabled: !!coin,
    staleTime: 5 * 60_000,
  });
  return (
    <div className="jar-page">
      <div className="card shadow jar-head">
        <div className="jar-title">
          <JarLogo jar={jar} />
          <div>
            <h1>Buy {jar.name} a beer</h1>
            {jar.slug === "preview" ? (
              <p className="warn">Preview jar built from a link. Not registered.</p>
            ) : (
              <div className="verified-row">
                {ownerX && <XApprovedPill handle={ownerX} />}
                {verified?.length ? (
                  verified.map((v) => (
                    <a key={v.kind} className="pill pill-ok" href={v.url} target="_blank" rel="noreferrer noopener" title={v.kind === "x" ? `The X account ${v.label} approved this jar and its wallets` : `${v.label} lists this jar and its wallets in its tipjar.json file`}>
                      {v.kind === "x" ? `✓ ${v.label} on X` : `✓ Verified ${v.label}`}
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
        {jar.description && <p className="description">{jar.description}</p>}
        {links.length > 0 && (
          <div className="links">
            {links.map(([k, v]) => (
              <a key={k} href={v} target="_blank" rel="noreferrer noopener">
                {k === "x" ? "X" : k === "github" ? "GitHub" : "Website"}
              </a>
            ))}
          </div>
        )}
        {jar.slug !== "preview" && <Totals jar={jar} />}
        {ownerPending && jar.slug !== "preview" && (
          <XCheck
            jar={jar}
            symbol={token.data?.symbol ?? null}
            fallback={
              <p className="muted small">
                Beers to this jar's wallet open once the coin's launchpad confirms the owner of {token.data?.symbol ?? "its coin"}.
                {jar.burn ? " Until then you can buy and burn it." : ""}
              </p>
            }
          />
        )}
      </div>
      <div className="jar-buy">
        {jar.slug !== "preview" && !coin && <XLinkResultBanner slug={jar.slug} />}
        {jar.slug !== "preview" && coin && <XResultBanner slug={jar.slug} open={!!tipsAllowed} approvedBy={ownerX ?? null} />}
        {changedDaysAgo !== null && changedDaysAgo < 7 && (
          <div className="card warn-card">
            The receiving wallets{coin ? " or the coin" : ""} of this jar changed{" "}
            {changedDaysAgo === 0 ? "today" : changedDaysAgo === 1 ? "yesterday" : `${changedDaysAgo} days ago`}. If you know the project, check the
            address below with them before you buy a beer.
          </div>
        )}
        {/* A coin jar without Buy & burn has nothing to sell until its owner is confirmed. */}
        {/* Picking an amount, a network or a tab is starting a beer: fetch the wallet code then. */}
        {(!ownerPending || jar.burn) && (
          <div className={`card buy-card${tabs ? " has-tabs" : ""}`} onClickCapture={loadWallets} onChangeCapture={loadWallets}>
            {tabs && (
              <div className="mode-switch">
                <button type="button" aria-pressed={mode === "tip"} onClick={() => setMode("tip")}>
                  Buy a beer
                </button>
                <button type="button" aria-pressed={mode === "burn"} onClick={() => setMode("burn")}>
                  Buy & burn
                </button>
              </div>
            )}
            {shown === "burn" && jar.burn ? (
              <BurnForm slug={jar.slug} burn={jar.burn} proven={!!burnProven} jarName={jar.name} />
            ) : (
              !ownerPending && chains.length > 0 && <TipForm jar={jar} chains={chains} />
            )}
          </div>
        )}
      </div>
      <div className="jar-rest">
        {jar.slug !== "preview" && <TipFeed slug={jar.slug} />}
        <div className="card small muted wallets">
          {((!ownerPending && chains.length > 0) || jar.burn) && (
            <div>
              {[!ownerPending && chains.length > 0 ? takesBeersOn(chains, NETWORK) : "", jar.burn ? `Buy & burn on ${networkInfo(jar.burn.chain, NETWORK).name}.` : ""].filter(Boolean).join(" ")}
            </div>
          )}
          <div>Wallets of this jar:</div>
          {jar.slug !== "preview" && !verified?.some((v) => v.kind !== "x") && (
            <div>This jar is not linked to a website or GitHub repo yet. If you know the project, check these addresses with them before you buy a beer.</div>
          )}
          {jar.wallets.solana && (
            <div>
              Solana:{" "}
              <a href={explorerAddressUrl("solana", NETWORK, jar.wallets.solana.address)} target="_blank" rel="noreferrer" className="mono">
                {jar.wallets.solana.address}
              </a>
            </div>
          )}
          {coin && (
            <div>
              {jar.burn ? "Buy & burn token" : "Coin of this jar"}
              {token.data?.symbol ? ` ${token.data.symbol}` : ""} on {networkInfo(coin.chain, NETWORK).name}:{" "}
              <a href={explorerAddressUrl(coin.chain, NETWORK, coin.token)} target="_blank" rel="noreferrer" className="mono">
                {coin.token}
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
              <a href={`/${jar.slug}/share`}>Share your jar</a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
