/**
 * Buy & burn: the tip buys the jar's token and burns it, in one transaction the tipper
 * signs. EVM pays with the native coin; Solana with SOL, USDC or USDT.
 */
import {
  AmountError,
  assertTipCents,
  assetsFor,
  burnSupported,
  CHAINS,
  centsToUnits,
  cleanTipText,
  explorerTxUrl,
  formatCents,
  formatUnits,
  nativeAsset,
  networkInfo,
  parseUsdToCents,
  PRESET_TIPS_CENTS,
  TIP_MESSAGE_MAX,
  WSOL_MINT,
  type Asset,
  type EvmBurnQuote,
  type EvmChainKey,
  type JarBurn,
  type SolanaBurnQuote,
} from "@tipjar/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { track } from "../analytics";
import { claimTip, getTipStatus, getTokenInfo, type TipStatus } from "../api";
import { NETWORK } from "../config";
import { usePrices } from "../hooks/usePrices";
import { friendlyError } from "../send/errors";
import type { SendStatus } from "../send/evm";
import { intervalWhileVisible } from "../visible";
import { useWallets } from "../wallet/store";
import { Beer, PRESET_MUGS } from "./Beer";
import { beerPath } from "./BeerReceipt";
import { HostBeer } from "./HostBeer";
import { compactUnits, dollars } from "./TipFeed";
import { EvmWalletButtons, SolanaWalletButtons } from "./WalletButtons";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

type Phase = { kind: "idle" } | { kind: "busy"; status: SendStatus } | { kind: "done"; tx: string; cents: bigint; burned: bigint } | { kind: "error"; message: string };
type Quote = { at: number; evm?: EvmBurnQuote; sol?: SolanaBurnQuote };

/** Coins a Solana tipper can pay with, by the mint the swap takes. */
const inputMint = (a: Asset) => (a.kind === "spl" ? a.address : WSOL_MINT);

export function BurnForm({ slug, burn, proven, jarName }: { slug: string; burn: JarBurn; proven: boolean; jarName: string }) {
  const chain = burn.chain;
  const kind = CHAINS[chain].kind;
  const supported = burnSupported(chain, NETWORK);
  const [presetCents, setPresetCents] = useState<bigint | null>(500n);
  const [custom, setCustom] = useState("");
  const assets = useMemo(() => (kind === "evm" ? [nativeAsset(chain)] : assetsFor(chain, NETWORK)), [chain, kind]);
  const [assetId, setAssetId] = useState(assets[0]!.id);
  const asset = assets.find((a) => a.id === assetId) ?? assets[0]!;
  const [tipName, setTipName] = useState("");
  const [tipMessage, setTipMessage] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [record, setRecord] = useState<{ status: TipStatus | "unknown"; reason?: string } | null>(null);
  const claimed = useRef<{ tx: string; name?: string; message?: string } | null>(null);
  const queryClient = useQueryClient();

  const token = useQuery({ queryKey: ["token", chain, burn.token], queryFn: () => getTokenInfo(chain, burn.token), staleTime: 5 * 60_000 });
  const symbol = token.data?.symbol ?? "tokens";
  const { priceOf } = usePrices([chain]);

  // Amount in dollars, then in the coin paid.
  let cents: bigint | null = null;
  let amountError: string | null = null;
  try {
    cents = presetCents ?? (custom.trim() ? parseUsdToCents(custom) : null);
    if (cents === null) amountError = "Enter an amount";
    else assertTipCents(cents);
  } catch (e) {
    amountError = e instanceof AmountError || e instanceof Error ? e.message : "Enter an amount";
  }
  let units: bigint | null = null;
  if (cents !== null && !amountError) {
    try {
      units = centsToUnits(cents, asset, asset.usdPegged ? undefined : priceOf(chain));
    } catch {
      units = null;
    }
  }
  const text = (() => {
    try {
      return { name: cleanTipText(tipName, "name"), message: cleanTipText(tipMessage, "message") };
    } catch (e) {
      return { error: (e as Error).message };
    }
  })();

  // Wallets.
  const { api, evm, solana } = useWallets();
  const connected = kind === "evm" ? evm.isConnected : solana.connected;
  const from = kind === "evm" ? evm.address : solana.address;
  const busy = phase.kind === "busy";

  // The price: built (and checked) once the wallet is connected, a moment after the amount settles.
  const [debounced, setDebounced] = useState<bigint | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(units), 600);
    return () => clearTimeout(t);
  }, [units]);
  const refused = token.data?.refused ?? null;
  // Nothing is bought until the token was checked (exists, not a honeypot).
  const tokenReady = token.isSuccess;
  const quote = useQuery({
    queryKey: ["burn-quote", chain, burn.token, asset.id, String(debounced), from],
    enabled: !!api && supported && connected && !!from && debounced !== null && debounced === units && tokenReady && !refused && !busy,
    staleTime: 15_000,
    retry: false,
    queryFn: async (): Promise<Quote> =>
      kind === "evm"
        ? { at: Date.now(), evm: await api!.send.quoteEvmBurn(chain as EvmChainKey, burn.token, debounced!, slug) }
        : { at: Date.now(), sol: await api!.send.quoteSolanaBurn(api!.connection, from!, burn.token, inputMint(asset), debounced!, slug) },
  });

  // After sending: follow the record until the chain decides.
  const recordStatus = record?.status;
  useEffect(() => {
    if (phase.kind !== "done" || !claimed.current) return;
    if (recordStatus && recordStatus !== "pending" && recordStatus !== "unknown") return;
    let tries = 0;
    const stop = intervalWhileVisible(() => {
      const cur = claimed.current;
      if (++tries > 30 || !cur) return stop();
      getTipStatus(slug, chain, cur.tx)
        .then((r) => {
          setRecord({ status: r.status, reason: r.reason });
          if (r.status === "confirmed") void queryClient.invalidateQueries({ queryKey: ["tips", slug] });
        })
        .catch((e: { status?: number }) => {
          if (e?.status === 404) claimTip({ slug, chain, tx: cur.tx, kind: "burn", name: cur.name, message: cur.message }).catch(() => {});
        });
    }, 4000);
    return stop;
  }, [phase.kind, recordStatus, slug, chain, queryClient]);

  async function send() {
    if (!api || !units || cents === null || "error" in text) return;
    setPhase({ kind: "busy", status: "checking" });
    setRecord(null);
    claimed.current = null;
    track("beer_started", { chain, asset: asset.symbol });
    try {
      const onStatus = (status: SendStatus) => setPhase({ kind: "busy", status });
      const onSent = (tx: string) => {
        track("beer_sent", { chain, asset: asset.symbol, usdCents: Number(cents), slug });
        claimed.current = { tx, name: text.name, message: text.message };
        setRecord({ status: "unknown" });
        claimTip({ slug, chain, tx, kind: "burn", name: text.name, message: text.message })
          .then((r) => {
            setRecord({ status: r.status, reason: r.reason });
            // Confirmed at once: the follow-up polling never runs, so refresh the totals and list here.
            if (r.status === "confirmed") void queryClient.invalidateQueries({ queryKey: ["tips", slug] });
          })
          .catch(() => {});
      };
      // Use the shown price if it is fresh and for this amount; else build it again.
      const q = quote.data && api.send.isFresh(quote.data.at) && debounced === units ? quote.data : null;
      if (kind === "evm") {
        const built = q?.evm ?? (await api.send.quoteEvmBurn(chain as EvmChainKey, burn.token, units, slug));
        const tx = await api.send.sendEvmBurn({ quote: built, onStatus, onSent });
        setPhase({ kind: "done", tx, cents, burned: built.minOut });
      } else {
        const built = q?.sol ?? (await api.send.quoteSolanaBurn(api.connection, from!, burn.token, inputMint(asset), units, slug));
        const tx = await api.send.sendSolanaBurn({ connection: api.connection, wallet: api.solanaWallet(), quote: built, onStatus, onSent });
        setPhase({ kind: "done", tx, cents, burned: built.burnAmount });
      }
    } catch (e) {
      setPhase({ kind: "error", message: friendlyError(e) });
    }
  }

  const decimals = quote.data?.sol?.decimals ?? token.data?.decimals ?? null;

  if (phase.kind === "done") {
    return (
      <div className="done">
        <Beer size={96} />
        <h2>Burned</h2>
        <p>
          You bought {symbol} for {formatCents(phase.cents)} and burned at least {compactUnits(phase.burned, decimals)} of it for {jarName}.
        </p>
        {record && (
          <p className="muted small">
            {record.status === "confirmed"
              ? "Your burn is on the jar's list."
              : record.status === "rejected"
                ? `Not added to the jar's list: ${record.reason ?? "the check failed"}. The burn itself went through.`
                : "Adding it to the jar's list…"}
          </p>
        )}
        <a href={explorerTxUrl(chain, NETWORK, phase.tx)} target="_blank" rel="noreferrer">
          View the transaction
        </a>
        {record?.status === "confirmed" && (
          <a className="button secondary" href={beerPath(slug, chain, claimed.current?.tx ?? phase.tx)} onClick={() => track("share_click", { what: "beer" })}>
            Share your burn
          </a>
        )}
        <button className="button secondary" onClick={() => setPhase({ kind: "idle" })}>
          Burn more
        </button>
        <HostBeer current={slug} />
      </div>
    );
  }

  const q = quote.data?.evm ?? quote.data?.sol;
  const burnAt = quote.data?.evm?.minOut ?? quote.data?.sol?.burnAmount;

  return (
    <div className="buy-form">
      <h2 className="form-title">Buy & burn</h2>
      <p className="intro">
        Your beer money buys {symbol} on {networkInfo(chain, NETWORK).name} and burns it in the same transaction. Nobody receives the tokens.
      </p>
      {!proven && <div className="warn">This project has not proven it owns this token.</div>}
      {!supported && <div className="hint">Buy & burn runs on mainnet only. This is the testnet site.</div>}
      {refused && <div className="hint error">{refused}. Buy & burn is off for this token.</div>}
      {token.isError && <div className="hint error">Could not check this token right now. Try again in a moment.</div>}
      {token.data?.risk && token.data.risk.buyTax !== null && token.data.risk.buyTax > 0 && (
        <div className="hint">This token takes a {token.data.risk.buyTax}% tax on every buy.</div>
      )}

      <div className="label">Amount</div>
      <div className="amounts">
        {PRESET_TIPS_CENTS.map((c, i) => (
          <button type="button" key={String(c)} className={`amount ${presetCents === c ? "on" : ""}`} aria-pressed={presetCents === c} onClick={() => { setPresetCents(c); setCustom(""); }} disabled={busy}>
            <Beer {...PRESET_MUGS[i]} />
            <span>{dollars(c)}</span>
          </button>
        ))}
        <label className={`amount other ${presetCents === null ? "on" : ""}`}>
          <Beer size={38} level={0.5} />
          <input
            inputMode="decimal"
            placeholder="Other"
            aria-label="Other amount in dollars"
            value={custom}
            disabled={busy}
            onFocus={() => setPresetCents(null)}
            onChange={(e) => { setPresetCents(null); setCustom(e.target.value); }}
          />
        </label>
      </div>
      <div className="label">Pay with</div>
      <div className="chips">
        {assets.map((a) => (
          <button key={a.id} className={`chip ${asset.id === a.id ? "on" : ""}`} aria-pressed={asset.id === a.id} disabled={busy || (!a.usdPegged && !priceOf(chain))} onClick={() => setAssetId(a.id)}>
            {a.symbol}
          </button>
        ))}
      </div>

      <label className="field">
        <span className="label">Your name (optional)</span>
        <input value={tipName} disabled={busy} placeholder="Shown with your burn" onChange={(e) => setTipName(e.target.value)} />
      </label>
      <label className="field">
        <span className="label">
          Message (optional) <span className="muted small">{[...tipMessage].length}/{TIP_MESSAGE_MAX}</span>
        </span>
        <textarea rows={2} value={tipMessage} disabled={busy} placeholder="No links." onChange={(e) => setTipMessage(e.target.value)} />
      </label>
      {"error" in text && <div className="hint error">{text.error}</div>}

      <div className="summary">
        {units !== null && cents !== null ? (
          <>
            <strong>
              {formatUnits(units, asset.decimals)} {asset.symbol}
            </strong>
            {!asset.usdPegged && <span className="muted"> ≈ {formatCents(cents)}</span>}
            <div className="muted small">
              {!connected
                ? "Connect a wallet to see how much you buy."
                : quote.isFetching
                  ? "Finding the best price…"
                  : quote.error
                    ? friendlyError(quote.error)
                    : q && burnAt !== undefined
                      ? `Buys about ${compactUnits(q.amountOut, decimals)} ${symbol} and burns at least ${compactUnits(burnAt, decimals)}. Price impact ${(q.priceImpactBps / 100).toFixed(2)}%.${kind === "solana" ? ` A better fill leaves the small extra in your wallet. If you have no ${symbol} account yet, your wallet also pays about 0.002 SOL to open one.` : ""}`
                      : ""}
            </div>
          </>
        ) : (
          <span className="muted">{amountError ?? "Waiting for a price"}</span>
        )}
      </div>

      {!connected ? (
        <div className="connect">
          <div className="connect-title">Connect a {kind === "evm" ? "wallet" : "Solana wallet"} to buy and burn</div>
          {kind === "evm" ? <EvmWalletButtons /> : <SolanaWalletButtons />}
        </div>
      ) : (
        <>
          <button className="button primary" disabled={busy || !supported || !tokenReady || !!refused || !units || !!amountError || "error" in text} onClick={send}>
            {busy
              ? phase.status === "checking"
                ? "Checking…"
                : phase.status === "wallet"
                  ? "Approve in your wallet…"
                  : "Confirming…"
              : `Buy & burn ${cents !== null && !amountError ? dollars(cents) : ""} of ${symbol}`}
          </button>
          <div className="hint">
            From <span className="mono">{from ? short(from) : ""}</span>{" "}
            <button className="link" disabled={busy} onClick={() => (kind === "evm" ? api?.disconnectEvm() : api?.disconnectSolana())}>
              Disconnect
            </button>
          </div>
        </>
      )}
      {phase.kind === "error" && <div className="hint error" role="alert">{phase.message}</div>}
    </div>
  );
}
