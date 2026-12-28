import {
  AmountError,
  assertTipCents,
  assetsFor,
  CHAINS,
  centsToUnits,
  explorerAddressUrl,
  explorerTxUrl,
  formatCents,
  formatUnits,
  jarRecipient,
  networkInfo,
  parseUsdToCents,
  PRESET_TIPS_CENTS,
  type AssetId,
  type ChainKey,
  type EvmChainKey,
  type Jar,
} from "@tipjar/core";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useEffect, useMemo, useState } from "react";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { NETWORK } from "../config";
import { usePrices } from "../hooks/usePrices";
import { friendlyError } from "../send/errors";
import { sendEvmTip, type SendStatus } from "../send/evm";
import { sendSolanaTip } from "../send/solana";

/** Default chain: the cheapest network fee first. */
const CHEAP_ORDER: ChainKey[] = ["base", "arbitrum", "solana", "bnb", "robinhood", "ethereum"];

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

type Phase = { kind: "idle" } | { kind: "busy"; status: SendStatus } | { kind: "done"; tx: string; cents: bigint; symbol: string; chain: ChainKey } | { kind: "error"; message: string };

export function TipForm({ jar, chains }: { jar: Jar; chains: ChainKey[] }) {
  const [presetCents, setPresetCents] = useState<bigint | null>(500n);
  const [custom, setCustom] = useState("");
  const [chain, setChain] = useState<ChainKey>(() => CHEAP_ORDER.find((c) => chains.includes(c)) ?? chains[0]!);
  const [assetId, setAssetId] = useState<AssetId>("usdc");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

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
  const evm = useAccount();
  const { connectors, connect, isPending: evmConnecting } = useConnect();
  const { disconnect: evmDisconnect } = useDisconnect();
  const sol = useWallet();
  const { connection } = useConnection();
  const [solWanted, setSolWanted] = useState(false);
  useEffect(() => {
    if (solWanted && sol.wallet && !sol.connected && !sol.connecting) {
      sol.connect().catch((e) => setPhase({ kind: "error", message: friendlyError(e) }));
      setSolWanted(false);
    }
  }, [solWanted, sol]);

  const connected = kind === "evm" ? evm.isConnected : sol.connected;
  const fromAddress = kind === "evm" ? evm.address : sol.publicKey?.toBase58();
  const busy = phase.kind === "busy";

  async function send() {
    if (!units || cents === null) return;
    setPhase({ kind: "busy", status: "checking" });
    try {
      const onStatus = (status: SendStatus) => setPhase({ kind: "busy", status });
      const tx =
        kind === "evm"
          ? await sendEvmTip({ chain: chain as EvmChainKey, asset, recipient, amount: units, onStatus })
          : await sendSolanaTip({ connection, wallet: sol, asset, recipient, amount: units, onStatus });
      setPhase({ kind: "done", tx, cents, symbol: asset.symbol, chain });
    } catch (e) {
      setPhase({ kind: "error", message: friendlyError(e) });
    }
  }

  if (phase.kind === "done") {
    return (
      <div className="card done">
        <h2>Thank you</h2>
        <p>
          {formatCents(phase.cents)} in {phase.symbol} reached {jar.name} on {networkInfo(phase.chain, NETWORK).name}.
        </p>
        <a href={explorerTxUrl(phase.chain, NETWORK, phase.tx)} target="_blank" rel="noreferrer">
          View the transaction
        </a>
        <button className="button secondary" onClick={() => setPhase({ kind: "idle" })}>
          Send another tip
        </button>
      </div>
    );
  }

  // Wallets that announce themselves (EIP-6963) replace the generic "Injected" entry.
  const announced = connectors.some((c) => c.type === "injected" && c.id !== "injected");
  const hasInjected = typeof window !== "undefined" && "ethereum" in window;
  const evmConnectors = connectors.filter((c) => !(c.id === "injected" && (announced || !hasInjected)));
  const solWallets = sol.wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);

  return (
    <div className="card">
      <h2>Send a tip</h2>

      <div className="label">Amount</div>
      <div className="chips">
        {PRESET_TIPS_CENTS.map((c) => (
          <button key={String(c)} className={`chip ${presetCents === c ? "on" : ""}`} onClick={() => { setPresetCents(c); setCustom(""); }} disabled={busy}>
            {formatCents(c).replace(".00", "")}
          </button>
        ))}
        <input
          className={`chip-input ${presetCents === null ? "on" : ""}`}
          inputMode="decimal"
          placeholder="Other $"
          value={custom}
          disabled={busy}
          onFocus={() => setPresetCents(null)}
          onChange={(e) => { setPresetCents(null); setCustom(e.target.value); }}
        />
      </div>
      {amountError && presetCents === null && custom && <div className="hint error">{amountError}</div>}

      <div className="label">Network</div>
      <div className="chips">
        {chains.map((c) => (
          <button key={c} className={`chip ${chain === c ? "on" : ""}`} onClick={() => setChain(c)} disabled={busy}>
            {networkInfo(c, NETWORK).name}
          </button>
        ))}
      </div>

      <div className="label">Pay with</div>
      <div className="chips">
        {assets.map((a) => {
          const noPrice = !a.usdPegged && !priceOf(chain);
          return (
            <button key={a.id} className={`chip ${asset.id === a.id ? "on" : ""}`} onClick={() => setAssetId(a.id)} disabled={busy || noPrice} title={noPrice ? "No price right now" : undefined}>
              {a.symbol}
            </button>
          );
        })}
      </div>
      {!asset.usdPegged && priceError && <div className="hint error">{priceError.message}</div>}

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
          <div className="label">Connect a {kind === "evm" ? "wallet" : "Solana wallet"}</div>
          <div className="chips">
            {kind === "evm"
              ? evmConnectors.map((c) => (
                  <button key={c.uid} className="button secondary" disabled={evmConnecting} onClick={() => connect({ connector: c })}>
                    {c.icon && <img src={c.icon} alt="" className="wallet-icon" />}
                    {c.id === "injected" ? "Browser wallet" : c.name}
                  </button>
                ))
              : solWallets.map((w) => (
                  <button key={w.adapter.name} className="button secondary" disabled={sol.connecting} onClick={() => { sol.select(w.adapter.name); setSolWanted(true); }}>
                    {w.adapter.icon && <img src={w.adapter.icon} alt="" className="wallet-icon" />}
                    {w.adapter.name}
                  </button>
                ))}
          </div>
          {kind === "solana" && solWallets.length === 0 && <div className="hint">No Solana wallet found in this browser. Install Phantom, Solflare or Backpack.</div>}
          {kind === "evm" && evmConnectors.length === 0 && <div className="hint">No wallet found in this browser. Install MetaMask, Rabby or another EVM wallet.</div>}
        </div>
      ) : (
        <>
          <button className="button primary" disabled={busy || !units || !!amountError} onClick={send}>
            {busy
              ? phase.status === "checking"
                ? "Checking…"
                : phase.status === "wallet"
                  ? "Approve in your wallet…"
                  : "Confirming…"
              : `Send ${cents !== null && !amountError ? formatCents(cents) : ""} in ${asset.symbol}`}
          </button>
          <div className="hint">
            From <span className="mono">{fromAddress ? short(fromAddress) : ""}</span>{" "}
            <button className="link" disabled={busy} onClick={() => (kind === "evm" ? evmDisconnect() : sol.disconnect())}>
              Disconnect
            </button>
          </div>
        </>
      )}

      {phase.kind === "error" && <div className="hint error">{phase.message}</div>}
    </div>
  );
}
