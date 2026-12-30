import { explorerAddressUrl, networkInfo, type Jar } from "@tipjar/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getHealth, getJar, getXLinkStatus, getXStatus, xSignInWorks, xStartUrl, type NoXReason, type XLapseReason, type XLinkLapseReason, type XLinkStatus, type XStatus } from "../api";
import { NETWORK } from "../config";

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

const NO_X: Record<NoXReason, string> = {
  none: "This coin lists no X account in its token data or on DexScreener, so beers stay closed.",
  community: "This coin's X link goes to an X Community, not an account. A community has no single owner, so beers stay closed until the coin lists its X account.",
  post: "This coin's X link goes to a single post, not an account, so beers stay closed until the coin lists its X account.",
  other: "This coin's X link does not go to an X account, so beers stay closed.",
  conflict: "This coin lists more than one X account, so it is not clear which one is the coin's. Beers stay closed.",
};

const LAPSED: Record<XLapseReason, (h: string) => string> = {
  wallets_changed: (h) => `@${h} approved this jar, but its wallets changed after that.`,
  coin_changed: (h) => `@${h} approved this jar, but its coin changed after that.`,
  handle_changed: (h) => `@${h} approved this jar, but the coin's X account changed after that.`,
  no_official_x: (h) => `@${h} approved this jar, but the coin no longer lists an X account.`,
  moved: (h) => `@${h} approved another jar for this coin after this one.`,
  unreadable: (h) => `@${h} approved this jar, but the coin's X account could not be read for 3 days.`,
};

/** The jar page's ?x= result after a sign-in, read once and then taken out of the address. */
function useXResult(): { params: URLSearchParams | null; dismiss: () => void } {
  const [params, setParams] = useState<URLSearchParams | null>(() => {
    const q = new URLSearchParams(window.location.search);
    return q.has("x") ? q : null;
  });
  // Out of the address before the page is painted (the X username in "as" too), so it is not shared or kept in history.
  useLayoutEffect(() => {
    if (!params) return;
    const url = new URL(window.location.href);
    for (const k of ["x", "as", "why"]) url.searchParams.delete(k);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [params]);
  return { params, dismiss: () => setParams(null) };
}

/** What to say about a sign-in result. Handles come from the API; only "as" (who signed in) comes from the link. */
function resultText(q: URLSearchParams, official: string | null, approvedBy: string | null, open: boolean): { ok: boolean; text: string } | null {
  const as = q.get("as");
  switch (q.get("x")) {
    case "approved":
      return approvedBy && open ? { ok: true, text: `Done. @${approvedBy} approved this jar, and beers are open.` } : { ok: false, text: "The approval did not go through. Try again." };
    case "taken":
      return { ok: false, text: "This coin's jar was already proven by another X account. If that is wrong, the earlier account can approve this jar instead." };
    case "wrong":
      return {
        ok: false,
        text: `You signed in as ${as && HANDLE.test(as) ? `@${as}` : "another account"}${official ? `, but this coin's X account is @${official}. Sign in with @${official} to prove this jar.` : ", which is not this coin's X account."}`,
      };
    case "none": {
      const why = q.get("why") as NoXReason | null;
      return { ok: false, text: why && why in NO_X ? NO_X[why] : NO_X.none };
    }
    case "failed":
      return { ok: false, text: "Could not read this coin's X account just now, so nothing changed. Try again in a minute." };
    case "cancelled":
      return { ok: false, text: "You cancelled the sign-in on X. Nothing changed." };
    case "no_cookie":
      return { ok: false, text: "Open this in the same browser where you started. The sign-in could not be matched to this browser, so nothing changed." };
    case "expired":
      return { ok: false, text: "The sign-in took longer than 10 minutes. Start again." };
    case "used":
      return { ok: false, text: "This sign-in was already used. Start again from this page." };
    case "changed":
      return { ok: false, text: "This jar changed after you started. Check its wallets below and start again." };
    case "x_error":
      return { ok: false, text: "X did not answer. Nothing changed. Try again in a minute." };
    case "busy":
      return { ok: false, text: "Too many sign-ins right now. Try again in a few minutes." };
    case "invalid":
      return { ok: false, text: "The sign-in could not be checked. Start again from this page." };
    default:
      return null;
  }
}

/** The result of a sign-in, at the top of the buy column. */
export function XResultBanner({ slug, open, approvedBy }: { slug: string; open: boolean; approvedBy: string | null }) {
  const { params, dismiss } = useXResult();
  const status = useQuery({ queryKey: ["x", slug], queryFn: () => getXStatus(slug), enabled: !!params, staleTime: 60_000, retry: 1 });
  if (!params || status.isLoading) return null;
  const official = status.data?.official.status === "found" ? status.data.official.handle : null;
  const shown = resultText(params, official, approvedBy, open);
  if (!shown) return null;
  return (
    <div className={`card x-result ${shown.ok ? "x-result-ok" : "warn-card"}`} role="status">
      <span>{shown.text}</span>
      <button type="button" className="link" onClick={dismiss}>
        Close
      </button>
    </div>
  );
}

/** Where the coin's X account comes from, in words. */
const sourceText = (s: "metadata" | "dexscreener") => (s === "metadata" ? "the coin's own token data" : "the coin's DexScreener profile");

/** Is X sign-in on, and can it finish from this page (xSignInWorks)? */
export function useXSignIn(): { loading: boolean; on: boolean; link: boolean } {
  const q = useQuery({ queryKey: ["health"], queryFn: getHealth, staleTime: 10 * 60_000, retry: 1 });
  const on = xSignInWorks(q.data);
  return { loading: q.isLoading, on, link: on && !!q.data?.xLink };
}

/** A coin jar whose beers are closed: who can open them with X, and the button to do it. */
export function XCheck({ jar, symbol, fallback }: { jar: Jar; symbol: string | null; fallback: ReactNode }) {
  const burnNote = jar.burn ? <p className="muted small">Until then you can buy and burn it.</p> : null;
  const x = useXSignIn();
  const q = useQuery({ queryKey: ["x", jar.slug], queryFn: () => getXStatus(jar.slug), staleTime: 60_000, retry: 1, enabled: x.on });
  const [confirming, setConfirming] = useState(false);
  if (x.loading) return <p className="muted small">Looking up this coin's X account…</p>;
  if (!x.on) return <>{fallback}</>; // no X sign-in on this site, or not from this page's address
  if (q.isLoading) return <p className="muted small">Looking up this coin's X account…</p>;
  if (q.error) return <p className="muted small">Could not look up this coin's X account. Reload the page to try again.</p>;
  const status = q.data;
  if (!status) return <>{fallback}</>; // no X sign-in on this site
  const lapsed = status.approval && !status.approval.live && status.approval.lapseReason ? LAPSED[status.approval.lapseReason](status.approval.handle) : null;
  const o = status.official;
  return (
    <div className="x-check">
      {lapsed && <p className="small">{lapsed}</p>}
      {o.status === "found" ? (
        <>
          <p className="x-check-lead">
            Beers open once <strong>@{o.handle}</strong> proves this jar with X.
          </p>
          <p className="muted small">
            @{o.handle} is the X account in {sourceText(o.source)}. Anyone can start, only @{o.handle} can finish.
          </p>
          <button
            type="button"
            className="button dark"
            disabled={q.isFetching}
            onClick={async () => {
              // Read the jar again first: the screen shows the wallets as they are now.
              const fresh = await q.refetch();
              if (fresh.isSuccess && fresh.data?.official.status === "found") setConfirming(true);
            }}
          >
            <XLogo /> Prove with X
          </button>
          {confirming && <XConfirm jar={jar} status={status} handle={o.handle} symbol={symbol} onClose={() => setConfirming(false)} />}
        </>
      ) : o.status === "none" ? (
        <p className="small">{NO_X[o.reason] ?? NO_X.none}</p>
      ) : (
        <p className="small">Could not read this coin's X account just now. Beers stay closed. Reload the page to try again.</p>
      )}
      {burnNote}
    </div>
  );
}

const LINK_LAPSED: Record<XLinkLapseReason, (h: string) => string> = {
  wallets_changed: (h) => `@${h} approved this jar, but its wallets changed after that.`,
  link_changed: (h) => `@${h} approved this jar, but its X link changed after that.`,
  coin_added: (h) => `@${h} approved this jar, but it names a coin now.`,
  handle_changed: (h) => `@${h} approved this jar, but that X account changed its name after that.`,
  unreadable: (h) => `@${h} approved this jar, but that X account could not be read for 3 days.`,
};

/**
 * The X badge of a jar without a coin, for its owner (edit page and after create).
 * `link`: what the form's X field holds now; the badge goes by the saved one.
 */
export function XLinkCard({ slug, name, savedLink, link = savedLink }: { slug: string; name: string; savedLink: string; link?: string }) {
  const x = useXSignIn();
  const q = useQuery({ queryKey: ["x-link", slug], queryFn: () => getXLinkStatus(slug), staleTime: 60_000, retry: 1, enabled: x.link });
  const [confirming, setConfirming] = useState(false);
  if (!x.link || !q.data) return null;
  const { handle, approval } = q.data;
  return (
    <div className="card x-link-card">
      <h2>X badge</h2>
      {approval?.live ? (
        <p>This jar shows ✓ @{approval.handle} on X.</p>
      ) : (
        approval?.lapseReason && <p className="small">{LINK_LAPSED[approval.lapseReason](approval.handle)}</p>
      )}
      {link.trim() !== savedLink.trim() ? (
        <p className="small">Save your changes first. The badge goes by the X link saved on the jar.</p>
      ) : !handle ? (
        <p className="small">Add your X profile link (x.com/yourname) to get the X badge.</p>
      ) : (
        !approval?.live && (
          <>
            <p className="muted small">
              Sign in with @{handle} and this jar shows ✓ @{handle} on X. Anyone can start, only @{handle} can finish.
            </p>
            <button
              type="button"
              className="button dark"
              disabled={q.isFetching}
              onClick={async () => {
                // Read the jar again first: the screen shows the wallets as they are now.
                const fresh = await q.refetch();
                if (fresh.isSuccess && fresh.data?.handle) setConfirming(true);
              }}
            >
              <XLogo /> Prove with X
            </button>
            {confirming && <XLinkConfirm slug={slug} name={name} status={q.data} handle={handle} onClose={() => setConfirming(false)} />}
          </>
        )
      )}
    </div>
  );
}

function XLinkConfirm({ slug, name, status, handle, onClose }: { slug: string; name: string; status: XLinkStatus; handle: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  const { solana, evm } = status.wallets;
  return (
    <dialog ref={ref} className="x-confirm" aria-labelledby="x-link-title" onClose={onClose} onCancel={onClose}>
      <div className="x-confirm-body">
        <h2 id="x-link-title">Prove this jar with X</h2>
        <dl className="x-facts">
          <dt>Jar</dt>
          <dd>{name}</dd>
          <dt>X account</dt>
          <dd>
            <a href={`https://x.com/${handle}`} target="_blank" rel="noreferrer noopener">
              @{handle}
            </a>
          </dd>
          <dt>Wallets that receive beers</dt>
          <dd>
            {solana && (
              <div>
                Solana: <span className="mono">{solana.address}</span>
              </div>
            )}
            {evm && (
              <div>
                {evm.chains.map((c) => networkInfo(c, NETWORK).name).join(", ")}: <span className="mono">{evm.address}</span>
              </div>
            )}
          </dd>
        </dl>
        <p className="x-confirm-warn">If you are @{handle}, this jar will show ✓ @{handle} on X.</p>
        <p className="muted small">
          X asks you to sign in and lets this site read your account. We keep your X account number and username for this badge. Nothing is posted. Finish in this browser. Changing this jar's
          wallets or X link later removes the badge.
        </p>
        <form method="post" action={xStartUrl()} className="x-confirm-actions">
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="version" value={status.version} />
          <input type="hidden" name="purpose" value="link" />
          <button type="submit" className="button primary">
            Sign in with X as @{handle}
          </button>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
        </form>
      </div>
    </dialog>
  );
}

/** The result of an X badge sign-in, on the jar page of a jar without a coin. */
export function XLinkResultBanner({ slug }: { slug: string }) {
  const { params, dismiss } = useXResult();
  const jar = useQuery({ queryKey: ["jar", slug], queryFn: () => getJar(slug), enabled: !!params });
  const status = useQuery({ queryKey: ["x-link", slug], queryFn: () => getXLinkStatus(slug), enabled: !!params, staleTime: 60_000, retry: 1 });
  if (!params || status.isLoading || jar.isLoading) return null;
  const badge = jar.data?.verified.find((v) => v.kind === "x")?.label;
  const handle = status.data?.handle;
  const as = params.get("as");
  // The texts that do not speak of a coin are the coin check's own.
  const shown =
    params.get("x") === "approved"
      ? badge
        ? { ok: true, text: `Done. This jar shows ✓ ${badge} on X.` }
        : { ok: false, text: "The approval did not go through. Try again." }
      : params.get("x") === "wrong"
        ? { ok: false, text: `You signed in as ${as && HANDLE.test(as) ? `@${as}` : "another account"}${handle ? `, but this jar's X link is @${handle}. Sign in with @${handle} to get the badge.` : ", which is not the account in this jar's X link."}` }
        : params.get("x") === "failed"
          ? { ok: false, text: "Something went wrong, so nothing changed. Try again in a minute." }
          : resultText(params, null, null, false);
  if (!shown) return null;
  return (
    <div className={`card x-result ${shown.ok ? "x-result-ok" : "warn-card"}`} role="status">
      <span>{shown.text}</span>
      <button type="button" className="link" onClick={dismiss}>
        Close
      </button>
    </div>
  );
}

function XConfirm({ jar, status, handle, symbol, onClose }: { jar: Jar; status: XStatus; handle: string; symbol: string | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  const coinNet = networkInfo(status.coin.chain, NETWORK).name;
  // From the same answer as the version below: the sign-in covers exactly the wallets shown here.
  const evm = status.wallets.evm;
  return (
    <dialog ref={ref} className="x-confirm" aria-labelledby="x-confirm-title" onClose={onClose} onCancel={onClose}>
      <div className="x-confirm-body">
        <h2 id="x-confirm-title">Prove this jar with X</h2>
        <dl className="x-facts">
          <dt>Coin</dt>
          <dd>
            {symbol ? `${symbol} on ${coinNet}` : coinNet}
            <br />
            <a className="mono" href={explorerAddressUrl(status.coin.chain, NETWORK, status.coin.token)} target="_blank" rel="noreferrer">
              {status.coin.token}
            </a>
          </dd>
          <dt>The coin's X account</dt>
          <dd>
            <a href={`https://x.com/${handle}`} target="_blank" rel="noreferrer noopener">
              @{handle}
            </a>
            <span className="muted small"> from {sourceText(status.official.status === "found" ? status.official.source : "metadata")}</span>
          </dd>
          <dt>Wallets that receive beers</dt>
          <dd>
            {status.wallets.solana && (
              <div>
                Solana: <span className="mono">{status.wallets.solana.address}</span>
              </div>
            )}
            {evm && (
              <div>
                {evm.chains.map((c) => networkInfo(c, NETWORK).name).join(", ")}: <span className="mono">{evm.address}</span>
              </div>
            )}
          </dd>
        </dl>
        <p className="x-confirm-warn">
          If you are @{handle}, these wallets will receive beers for this coin. Sign in only if they are yours or your project's.
        </p>
        <p className="muted small">
          X asks you to sign in and lets this site read your account. We keep your X username and X account number for this approval. Nothing is posted. Finish in this browser. If @{handle} approved
          another jar for this coin before, that jar stops taking beers. Changing this jar's wallets or coin later ends the approval.
        </p>
        <form method="post" action={xStartUrl()} className="x-confirm-actions">
          <input type="hidden" name="slug" value={jar.slug} />
          <input type="hidden" name="version" value={status.version} />
          <button type="submit" className="button primary">
            Sign in with X as @{handle}
          </button>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
        </form>
      </div>
    </dialog>
  );
}

function XLogo() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

/** A pill for a jar whose beers the coin's X account opened. */
export function XApprovedPill({ handle }: { handle: string }) {
  return (
    <a className="pill pill-ok" href={`https://x.com/${handle}`} target="_blank" rel="noreferrer noopener" title={`The coin's X account @${handle} approved this jar`}>
      ✓ Approved by @{handle} on X
    </a>
  );
}
