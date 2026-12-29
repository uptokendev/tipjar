/** The jar's recorded tips: total, then newest first. */
import { formatCents, formatUnits, networkInfo } from "@tipjar/core";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Beer } from "./Beer";
import { getTips, type PublicTip } from "../api";
import { NETWORK } from "../config";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Token units as a short number: 31.4k, 2.1M, 12.5B. */
export function compactUnits(units: string | bigint, decimals: number | null): string {
  const whole = Number(formatUnits(BigInt(units), decimals ?? 0, 2).replace(/,/g, ""));
  if (!Number.isFinite(whole)) return String(units);
  for (const [v, s] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "k"]] as const) {
    if (whole >= v) return `${(whole / v).toFixed(whole / v >= 100 ? 0 : 1).replace(/\.0$/, "")}${s}`;
  }
  return whole.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** "$5" for whole amounts, "$5.50" otherwise. */
export const dollars = (cents: bigint) => formatCents(cents).replace(/\.00$/, "");

/** "a $5 beer", "an $8 beer". */
export function aDollars(cents: bigint) {
  const d = dollars(cents);
  return `${/^\$(8|(11|18)(?=$|\.|,\d{3}))/.test(d) ? "an" : "a"} ${d}`;
}

/** The jar's recorded beers, shared by the totals and the feed (one query). */
export function useTips(slug: string) {
  return useInfiniteQuery({
    queryKey: ["tips", slug],
    queryFn: ({ pageParam }) => getTips(slug, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    refetchInterval: 30_000,
    enabled: slug !== "preview",
  });
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return d === 1 ? "yesterday" : `${d} days ago`;
  return new Date(iso).toLocaleDateString();
}

export function TipItem({ tip, children }: { tip: PublicTip; children?: ReactNode }) {
  const who = tip.name ?? (tip.from ? short(tip.from) : "Someone");
  const burn = tip.kind === "burn" && tip.burn ? tip.burn : null;
  const amount = tip.usdCents !== null ? dollars(BigInt(tip.usdCents)) : "";
  return (
    <li className="tip">
      <span className={`tip-icon${burn ? " burn" : ""}`} aria-hidden="true">
        {burn ? (
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#8A2A00" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-3.5 2-5 1 1.5 2 2 3 1.5C11.5 7 12 5 12 3z" />
          </svg>
        ) : (
          <Beer size={24} />
        )}
      </span>
      <div className="tip-body">
        <div>
          <strong>{who}</strong>{" "}
          {burn
            ? `burned ${compactUnits(burn.amount, burn.decimals)} ${burn.symbol ?? "tokens"}`
            : tip.usdCents !== null && tip.usdCents >= 2000
              ? "bought a round"
              : "bought a beer"}{" "}
          <span className="muted">
            · {amount} in {tip.symbol} on {networkInfo(tip.chain, NETWORK).name}
          </span>
        </div>
        {tip.message && <div className="tip-message">{tip.message}</div>}
        {tip.hidden && <div className="muted small">Message hidden by the project</div>}
        {children}
      </div>
      <a className="tip-time" href={tip.txUrl} target="_blank" rel="noreferrer">
        {timeAgo(tip.time)}
      </a>
    </li>
  );
}

export function TipFeed({ slug }: { slug: string }) {
  const q = useTips(slug);
  if (q.isLoading || q.error || !q.data) return null;
  const tips = q.data.pages.flatMap((p) => p.tips);
  return (
    <div className="card">
      <h2>Recent beers</h2>
      {tips.length === 0 ? (
        <p className="muted">No beers yet.</p>
      ) : (
        <ul className="tip-list">
          {tips.map((t) => (
            <TipItem key={t.id} tip={t} />
          ))}
        </ul>
      )}
      {q.hasNextPage && (
        <button className="button secondary" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
          {q.isFetchingNextPage ? "Loading…" : "Show more"}
        </button>
      )}
    </div>
  );
}
