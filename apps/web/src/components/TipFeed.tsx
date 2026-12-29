/** The jar's recorded tips: total, then newest first. */
import { formatCents, networkInfo } from "@tipjar/core";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { getTips, type PublicTip } from "../api";
import { NETWORK } from "../config";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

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
  return (
    <li className="tip">
      <div className="row">
        <span>
          <strong>{who}</strong> tipped {tip.usdCents !== null ? formatCents(BigInt(tip.usdCents)) : ""}
          <span className="muted small">
            {" "}
            in {tip.symbol} on {networkInfo(tip.chain, NETWORK).name}
          </span>
        </span>
        <a className="muted small" href={tip.txUrl} target="_blank" rel="noreferrer">
          {timeAgo(tip.time)}
        </a>
      </div>
      {tip.message && <div className="tip-message">{tip.message}</div>}
      {tip.hidden && <div className="muted small">Message hidden by the project</div>}
      {children}
    </li>
  );
}

export function TipFeed({ slug }: { slug: string }) {
  const q = useInfiniteQuery({
    queryKey: ["tips", slug],
    queryFn: ({ pageParam }) => getTips(slug, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    refetchInterval: 30_000,
  });
  if (q.isLoading || q.error || !q.data) return null;
  const total = q.data.pages[0]!.total;
  const tips = q.data.pages.flatMap((p) => p.tips);
  return (
    <div className="card">
      <h2>Tips</h2>
      {total.count === 0 ? (
        <p className="muted">No tips yet.</p>
      ) : (
        <p>
          <strong>{formatCents(BigInt(total.usdCents))}</strong> from {total.count} {total.count === 1 ? "tip" : "tips"}
        </p>
      )}
      {tips.length > 0 && (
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
