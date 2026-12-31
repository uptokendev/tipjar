/**
 * One listed beer, above its jar: the page at /<slug>/beer/<chain>/<tx>, and the link a
 * supporter shares. The server writes the same receipt into the page (pagehtml.ts).
 */
import { beerLine, networkInfo, type ChainKey, type Jar } from "@tipjar/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { getTipStatus } from "../api";
import { track } from "../analytics";
import { NETWORK } from "../config";

export const beerPath = (slug: string, chain: ChainKey, tx: string) => `/${slug}/beer/${chain}/${encodeURIComponent(tx)}`;

export const beerQuery = (slug: string, chain: ChainKey, tx: string) => ({ queryKey: ["beer", slug, chain, tx], queryFn: () => getTipStatus(slug, chain, tx), retry: false });

export function BeerReceipt({ jar, chain, tx }: { jar: Jar; chain: ChainKey; tx: string }) {
  const q = useQuery(beerQuery(jar.slug, chain, tx));
  const [copied, setCopied] = useState(false);
  const tip = q.data?.tip;
  // Only a listed beer: not one still being checked, refused or removed by the project.
  if (q.data?.status !== "confirmed" || !tip || tip.removed) return null;
  const line = beerLine({ who: tip.name, jarName: jar.name, usdCents: tip.usdCents ?? 0, ...(tip.kind === "burn" ? { burnSymbol: tip.burn?.symbol ?? null } : {}) });
  const url = `${window.location.origin}${beerPath(jar.slug, tip.chain, tip.tx)}`;
  const post = `https://x.com/intent/post?text=${encodeURIComponent(line)}&url=${encodeURIComponent(url)}`;
  return (
    <div className="card shadow beer-receipt">
      <h2>{line}</h2>
      {tip.message && <p className="tip-message">{tip.message}</p>}
      <p className="muted">
        {`Paid in ${tip.symbol} on ${networkInfo(tip.chain, NETWORK).name}, ${tip.time.slice(0, 10)}.`}{" "}
        <a href={tip.txUrl} target="_blank" rel="noreferrer">
          View the transaction
        </a>
      </p>
      <div className="chips">
        <a className="button dark" href={post} target="_blank" rel="noreferrer" onClick={() => track("share_click", { what: "beer" })}>
          Share on X
        </a>
        <button
          type="button"
          className="button"
          onClick={() => {
            track("share_click", { what: "beer" });
            void navigator.clipboard?.writeText(url).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>
    </div>
  );
}
