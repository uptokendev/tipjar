import {
  AmountError,
  assertTipCents,
  assetsFor,
  CHAINS,
  centsToUnits,
  cleanTipText,
  explorerAddressUrl,
  explorerTxUrl,
  formatCents,
  formatUnits,
  jarRecipient,
  networkInfo,
  parseUsdToCents,
  PRESET_TIPS_CENTS,
  TIP_MESSAGE_MAX,
  TIP_NAME_MAX,
  type AssetId,
  type ChainKey,
  type EvmChainKey,
  type Jar,
} from "@tipjar/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { track } from "../analytics";
import { claimTip, getTipStatus, type TipStatus } from "../api";
import { NETWORK } from "../config";
import { usePrices } from "../hooks/usePrices";
import { friendlyError } from "../send/errors";
import type { SendStatus } from "../send/evm";
import { intervalWhileVisible } from "../visible";
import { useWallets } from "../wallet/store";
import { Beer, PRESET_MUGS } from "./Beer";
import { beerPath } from "./BeerReceipt";
import { HostBeer } from "./HostBeer";
import { aDollars, dollars } from "./TipFeed";
import { EvmWalletButtons, SolanaWalletButtons } from "./WalletButtons";

/** Default chain: the cheapest network fee first. */
const CHEAP_ORDER: ChainKey[] = ["base", "arbitrum", "solana", "bnb", "robinhood", "ethereum"];

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

type Phase = { kind: "idle" } | { kind: "busy"; status: SendStatus } | { kind: "done"; tx: string; cents: bigint; symbol: string; chain: ChainKey } | { kind: "error"; message: string };

/** Where the tip stands on the jar's list of tips. */
type TipRecord = { status: TipStatus | "unknown"; reason?: string };

function textCheck(value: string, field: "name" | "message"): { text?: string; error?: string } {
  try {
    return { text: cleanTipText(value, field) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export function TipForm({ jar, chains }: { jar: Jar; chains: ChainKey[] }) {
  const [presetCents, setPresetCents] = useState<bigint | null>(500n);
  const [custom, setCustom] = useState("");
  const [chain, setChain] = useState<ChainKey>(() => CHEAP_ORDER.find((c) => chains.includes(c)) ?? chains[0]!);
  const [assetId, setAssetId] = useState<AssetId>("usdc");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [tipName, setTipName] = useState("");
  const [tipMessage, setTipMessage] = useState("");
  const [record, setRecord] = useState<TipRecord | null>(null);
  const claimed = useRef<{ chain: ChainKey; tx: string; name?: string; message?: string } | null>(null);
  const queryClient = useQueryClient();
  // A preview jar (built from a link) is not registered, so its tips are not listed.
  const recordable = jar.slug !== "preview";
  const nameCheck = textCheck(tipName, "name");
  const messageCheck = textCheck(tipMessage, "message");
  const textError = nameCheck.error ?? messageCheck.error;
  const recordStatus = record?.status;

  // After sending: follow the claim until the chain decides (about 2 minutes here; the
  // server keeps checking for an hour if this tab closes). Reads `claimed` on every tick,
  // so a sped-up or replaced transaction is followed under its new hash.
  useEffect(() => {
    if (phase.kind !== "done" || !recordable || !claimed.current) return;
    if (recordStatus && recordStatus !== "pending" && recordStatus !== "unknown") return;
    let tries = 0;
    const stop = intervalWhileVisible(() => {
      const cur = claimed.current;
      if (++tries > 30 || !cur) return stop();
      getTipStatus(jar.slug, cur.chain, cur.tx)
        .then((r) => {
          setRecord({ status: r.status, reason: r.reason });
          if (r.status === "confirmed") void queryClient.invalidateQueries({ queryKey: ["tips", jar.slug] });
        })
        .catch((e: { status?: number }) => {
          // The first claim never arrived (network, busy server): send it again.
          if (e?.status === 404) claimTip({ slug: jar.slug, chain: cur.chain, tx: cur.tx, name: cur.name, message: cur.message }).catch(() => {});
        });
    }, 4000);
    return stop;
  }, [phase.kind, recordStatus, recordable, jar.slug, queryClient]);

  const { priceOf, error: priceError } = usePrices(chains);
  const assets = useMemo(() => assetsFor(chain, NETWORK), [chain]);
  const asset = assets.find((a) => a.id === assetId) ?? assets[0]!;
  useEffect(() => {
    if (!assets.some((a) => a.id === assetId)) setAssetId(assets[0]!.id);
  }, [assets, assetId]);

  const recipient = jarRecipient(jar, chain)!;
  const kind = CHAINS[chain].kind;

  // Amount: preset or typed.
  let cents: bigint | null = null;
  let amountError: string | null = null;
  if (presetCents !== null) cents = presetCents;
  else if (!custom.trim()) amountError = "Enter an amount";
  else {
    try {
      cents = parseUsdToCents(custom);
    } catch (e) {
      amountError = e instanceof AmountError ? e.message : "Enter an amount";
    }
  }
  if (cents !== null && !amountError) {
    try {
      assertTipCents(cents);
    } catch (e) {
      amountError = (e as Error).message;
    }
  }
  const price = asset.usdPegged ? undefined : priceOf(chain);
  let units: bigint | null = null;
  if (cents !== null && !amountError) {
    try {
      units = centsToUnits(cents, asset, price);
    } catch {
      units = null;
    }
  }

  // Wallets.
  const { api, evm, solana } = useWallets();
  const connected = kind === "evm" ? evm.isConnected : solana.connected;
  const fromAddress = kind === "evm" ? evm.address : solana.address;
  const busy = phase.kind === "busy";

  // A Solana wallet and no EVM one: start on Solana. Only when it connects, and never over a
  // network the visitor picked. EVM covers several chains, so there is nothing to pick for it.
  const pickedChain = useRef(false);
  const solanaWasConnected = useRef(false);
  useEffect(() => {
    // An EVM wallet may still be on its way back from the last page.
    if (evm.restoring) return;
    const justConnected = solana.connected && !solanaWasConnected.current;
    solanaWasConnected.current = solana.connected;
    if (justConnected && !evm.isConnected && !pickedChain.current && chains.includes("solana")) setChain("solana");
  }, [solana.connected, evm.isConnected, evm.restoring, chains]);

  async function send() {
    if (!api || !units || cents === null || textError) return;
    setPhase({ kind: "busy", status: "checking" });
    setRecord(null);
    claimed.current = null;
    track("beer_started", { chain, asset: asset.symbol });
    try {
      const onStatus = (status: SendStatus) => setPhase({ kind: "busy", status });
      // Record the tip the moment the wallet hands back its id: a claim made before the
      // transaction is mined is the one that keeps the name and message.
      const onSent = (tx: string) => {
        track("beer_sent", { chain, asset: asset.symbol, usdCents: Number(cents), slug: jar.slug });
        if (!recordable) return;
        claimed.current = { chain, tx, name: nameCheck.text, message: messageCheck.text };
        setRecord({ status: "unknown" });
        claimTip({ slug: jar.slug, chain, tx, name: nameCheck.text, message: messageCheck.text })
          .then((r) => {
            setRecord({ status: r.status, reason: r.reason });
            // Confirmed at once: the follow-up polling never runs, so refresh the totals and list here.
            if (r.status === "confirmed") void queryClient.invalidateQueries({ queryKey: ["tips", jar.slug] });
          })
          .catch(() => {});
      };
      const tx =
        kind === "evm"
          ? await api.send.sendEvmTip({ chain: chain as EvmChainKey, asset, recipient, amount: units, onStatus, onSent })
          : await api.send.sendSolanaTip({ connection: api.connection, wallet: api.solanaWallet(), asset, recipient, amount: units, onStatus, onSent });
      setPhase({ kind: "done", tx, cents, symbol: asset.symbol, chain });
    } catch (e) {
      setPhase({ kind: "error", message: friendlyError(e) });
    }
  }

  if (phase.kind === "done") {
    const jarUrl = `${window.location.origin}/${jar.slug}`;
    const share = `https://x.com/intent/post?text=${encodeURIComponent(`I just bought ${jar.name} a beer.`)}&url=${encodeURIComponent(jarUrl)}`;
    return (
      <div className="done">
        <Beer size={96} />
        <h2>Thank you</h2>
        <p>
          {formatCents(phase.cents)} in {phase.symbol} reached {jar.name} on {networkInfo(phase.chain, NETWORK).name}.
        </p>
        {recordable && record && (
          <p className="muted small">
            {record.status === "confirmed"
              ? "Your beer is listed on the jar."
              : record.status === "rejected"
                ? `Not added to the jar's list: ${record.reason ?? "the check failed"}. The payment itself went through.`
                : "Adding it to the jar's list…"}
          </p>
        )}
        <a href={explorerTxUrl(phase.chain, NETWORK, phase.tx)} target="_blank" rel="noreferrer">
          View the transaction
        </a>
        {/* Its own page and card exist once the beer is listed. Until then, share the jar. */}
        {recordable &&
          (record?.status === "confirmed" ? (
            <a className="button secondary" href={beerPath(jar.slug, phase.chain, claimed.current?.tx ?? phase.tx)} onClick={() => track("share_click", { what: "beer" })}>
              Share your beer
            </a>
          ) : (
            <a className="button secondary" href={share} target="_blank" rel="noreferrer" onClick={() => track("share_click", { what: "beer" })}>
              Share on X
            </a>
          ))}
        <button className="button secondary" onClick={() => setPhase({ kind: "idle" })}>
          Buy another beer
        </button>
        <HostBeer current={jar.slug} />
      </div>
    );
  }

  return (
    <div className="buy-form">
      <h2 className="form-title">Buy a beer</h2>
      <p className="intro">Pick a beer. It goes to the {jar.name} wallet in one transaction.</p>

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
      {amountError && presetCents === null && custom && <div className="hint error">{amountError}</div>}

      <div className="label">Network</div>
      <div className="chips">
        {chains.map((c) => (
          <button key={c} className={`chip ${chain === c ? "on" : ""}`} aria-pressed={chain === c} onClick={() => { pickedChain.current = true; setChain(c); }} disabled={busy}>
            {networkInfo(c, NETWORK).name}
          </button>
        ))}
      </div>

      <div className="label">Pay with</div>
      <div className="chips">
        {assets.map((a) => {
          const noPrice = !a.usdPegged && !priceOf(chain);
          return (
            <button key={a.id} className={`chip ${asset.id === a.id ? "on" : ""}`} aria-pressed={asset.id === a.id} onClick={() => setAssetId(a.id)} disabled={busy || noPrice} title={noPrice ? "No price right now" : undefined}>
              {a.symbol}
            </button>
          );
        })}
      </div>
      {!asset.usdPegged && priceError && <div className="hint error">{priceError.message}</div>}

      {recordable && (
        <>
          <label className="field">
            <span className="label">Your name (optional)</span>
            <input value={tipName} maxLength={TIP_NAME_MAX * 2} disabled={busy} placeholder="Shown with your beer" onChange={(e) => setTipName(e.target.value)} />
          </label>
          <label className="field">
            <span className="label">
              Message (optional) <span className="muted small">{[...tipMessage].length}/{TIP_MESSAGE_MAX}</span>
            </span>
            <textarea rows={2} value={tipMessage} disabled={busy} placeholder="Say thanks. No links." onChange={(e) => setTipMessage(e.target.value)} />
          </label>
          {textError && <div className="hint error">{textError}</div>}
        </>
      )}

      <div className="summary">
        {units !== null && cents !== null ? (
          <>
            <strong>
              {formatUnits(units, asset.decimals)} {asset.symbol}
            </strong>
            {!asset.usdPegged && <span className="muted"> ≈ {formatCents(cents)}</span>}
            <div className="muted small">
              Goes to{" "}
              <a href={explorerAddressUrl(chain, NETWORK, recipient)} target="_blank" rel="noreferrer" className="mono">
                {short(recipient)}
              </a>{" "}
              on {networkInfo(chain, NETWORK).name}. Plus the network fee.
            </div>
          </>
        ) : (
          <span className="muted">{amountError ?? "Waiting for a price"}</span>
        )}
      </div>

      {!connected ? (
        <div className="connect">
          <div className="connect-title">
            Connect a {kind === "evm" ? "wallet" : "Solana wallet"} to buy {jar.name} {cents !== null && !amountError ? aDollars(cents) : "a"} beer
          </div>
          {kind === "evm" ? (
            <EvmWalletButtons none="No wallet found in this browser. Install MetaMask, Rabby or another EVM wallet." />
          ) : (
            <SolanaWalletButtons none="No Solana wallet found in this browser. Install Phantom, Solflare or Backpack." />
          )}
        </div>
      ) : (
        <>
          <button className="button primary" disabled={busy || !units || !!amountError || !!textError} onClick={send}>
            {busy
              ? phase.status === "checking"
                ? "Checking…"
                : phase.status === "wallet"
                  ? "Approve in your wallet…"
                  : "Confirming…"
              : `Buy ${jar.name} ${cents !== null && !amountError ? aDollars(cents) : "a"} beer`}
          </button>
          <div className="hint">
            From <span className="mono">{fromAddress ? short(fromAddress) : ""}</span>{" "}
            <button className="link" disabled={busy} onClick={() => (kind === "evm" ? api?.disconnectEvm() : api?.disconnectSolana())}>
              Disconnect
            </button>
          </div>
        </>
      )}

      {connected ? null : <div className="hint center">It goes straight from your wallet to theirs.</div>}
      {phase.kind === "error" && <div className="hint error" role="alert">{phase.message}</div>}
    </div>
  );
}
