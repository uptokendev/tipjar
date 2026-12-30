/**
 * Create or change a jar. Each receiving wallet is added from the connected wallet
 * (never typed), then proven with one free signature. Changing a jar also needs a
 * signature from a wallet that is on it now.
 */
import {
  CHAIN_KEYS,
  EVM_CHAIN_KEYS,
  isReservedSlug,
  jarCoin,
  networkInfo,
  parseJar,
  parseJarBurn,
  parseJarCoin,
  SLUG_RE,
  slugify,
  type ChainKey,
  type EvmChainKey,
  type Jar,
  type JarBurn,
  type JarCoin,
  type ProofKind,
  walletsIntent,
} from "@tipjar/core";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAccount, useConnect, useDisconnect, useSignMessage } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { checkSlug, createChallenge, createJar, getHealth, getTokenInfo, LOGO_MAX_BYTES, updateJar, uploadLogo, type Proof, type PublicJar } from "../api";
import { NETWORK } from "../config";
import { friendlyError } from "../send/errors";
import { Beer } from "./Beer";
import { ShareJar } from "./ShareJar";
import { TipMessages } from "./TipMessages";
import { VerifyJar } from "./VerifyJar";

type Props = { mode: "create" } | { mode: "edit"; jar: PublicJar };

interface SignedProof extends Proof {
  kind: ProofKind;
  address: string;
  /** The jar name and the exact receiving wallets the signature is bound to. */
  slug: string;
  intent: string;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const key = (kind: ProofKind, address: string) => `${kind}:${address}`;
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export function JarEditor(props: Props) {
  const initial = props.mode === "edit" ? props.jar : undefined;
  const [name, setName] = useState(initial?.name ?? "");
  const [slug, setSlug] = useState(initial?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(props.mode === "edit");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [logoUrl, setLogoUrl] = useState(initial?.logoUrl ?? "");
  const [uploading, setUploading] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const [website, setWebsite] = useState(initial?.links?.website ?? "");
  const [x, setX] = useState(initial?.links?.x ?? "");
  const [github, setGithub] = useState(initial?.links?.github ?? "");
  const [evmWallet, setEvmWallet] = useState<{ address: string; chains: EvmChainKey[] } | null>(initial?.wallets.evm ?? null);
  const [solWallet, setSolWallet] = useState<{ address: string } | null>(initial?.wallets.solana ?? null);
  // Buy & burn: off unless the project turns it on.
  const [burnOn, setBurnOn] = useState(!!initial?.burn);
  const [burnChain, setBurnChain] = useState<ChainKey>(initial?.burn?.chain ?? "solana");
  const [burnToken, setBurnToken] = useState(initial?.burn?.token ?? "");
  const [tipsOff, setTipsOff] = useState(!!initial?.burn?.tipsOff);
  // The coin the jar is for. With Buy & burn on, that token is the coin. A jar saved with only a
  // Buy & burn token (before `coin` existed) has that token as its coin too.
  const initialCoin = initial ? jarCoin(initial) : undefined;
  const [coinOn, setCoinOn] = useState(!!initialCoin);
  const [coinChain, setCoinChain] = useState<ChainKey>(initialCoin?.chain ?? "solana");
  const [coinToken, setCoinToken] = useState(initialCoin?.token ?? "");
  const [proofs, setProofs] = useState<SignedProof[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slugStatus, setSlugStatus] = useState<{ available: boolean; reason?: string } | null>(null);
  const [created, setCreated] = useState<PublicJar | null>(null);
  // Only mention X sign-in when this instance has it set up (the API's /api/health says so).
  const xSignIn = useQuery({ queryKey: ["health"], queryFn: getHealth, staleTime: 10 * 60_000, retry: 1 }).data?.xSignIn === true;

  // Suggest the slug from the name until the user edits it.
  useEffect(() => {
    if (!slugTouched) setSlug(slugify(name));
  }, [name, slugTouched]);

  // Is the name free? (create only)
  useEffect(() => {
    if (props.mode !== "create") return;
    setSlugStatus(null);
    if (!slug) return;
    if (!SLUG_RE.test(slug)) return setSlugStatus({ available: false, reason: "Use a-z, 0-9 and dashes, 3 to 40 characters" });
    if (isReservedSlug(slug)) return setSlugStatus({ available: false, reason: "That name is reserved" });
    const t = setTimeout(() => {
      checkSlug(slug).then(setSlugStatus).catch(() => setSlugStatus(null));
    }, 350);
    return () => clearTimeout(t);
  }, [slug, props.mode]);

  const evm = useAccount();
  const { connectors, connect, isPending: evmConnecting } = useConnect();
  const { disconnect: evmDisconnect } = useDisconnect();
  const { signMessageAsync } = useSignMessage();
  const sol = useWallet();
  const [solWanted, setSolWanted] = useState(false);
  useEffect(() => {
    if (solWanted && sol.wallet && !sol.connected && !sol.connecting) {
      sol.connect().catch((e) => setError(friendlyError(e)));
      setSolWanted(false);
    }
  }, [solWanted, sol]);

  const announced = connectors.some((c) => c.type === "injected" && c.id !== "injected");
  const hasInjected = typeof window !== "undefined" && "ethereum" in window;
  const evmConnectors = connectors.filter((c) => !(c.id === "injected" && (announced || !hasInjected)));
  const solWallets = sol.wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);

  const currentWallets = useMemo(() => {
    const out = new Set<string>();
    if (initial?.wallets.evm) out.add(key("evm", initial.wallets.evm.address));
    if (initial?.wallets.solana) out.add(key("solana", initial.wallets.solana.address));
    return out;
  }, [initial]);

  const newWallets: Jar["wallets"] = { ...(evmWallet ? { evm: evmWallet } : {}), ...(solWallet ? { solana: solWallet } : {}) };
  const hasWallet = !!(evmWallet || solWallet);
  let burn: JarBurn | undefined;
  let burnError: string | null = null;
  if (burnOn) {
    try {
      burn = parseJarBurn({ chain: burnChain, token: burnToken, tipsOff });
    } catch (e) {
      burnError = burnToken.trim() ? (e as Error).message : "Paste the token's address";
    }
  }
  // With Buy & burn on, its token is the jar's coin and is saved as such, so turning Buy & burn
  // off later keeps the coin (and beers stay closed until its owner is confirmed).
  const coinInput = burnOn ? { chain: burnChain, token: burnToken } : coinOn ? { chain: coinChain, token: coinToken } : undefined;
  let coin: JarCoin | undefined;
  let coinError: string | null = null;
  try {
    coin = parseJarCoin(coinInput);
  } catch (e) {
    coinError = coinInput?.token.trim() ? (e as Error).message : "Paste the coin's address";
  }
  const burnInfo = useQuery({
    queryKey: ["token", burn?.chain, burn?.token],
    queryFn: () => getTokenInfo(burn!.chain, burn!.token),
    enabled: !!burn,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const intentNow = walletsIntent(newWallets, burn, coin);
  // A signature names the wallets it was made for; after any wallet or network change it no longer counts.
  const valid = (p: SignedProof) => p.slug === slug && p.intent === intentNow;
  const proofFor = (kind: ProofKind, address: string) => proofs.find((p) => p.kind === kind && p.address === address && valid(p));

  async function chooseLogo(file: File | undefined) {
    if (!file) return;
    setLogoError(null);
    if (file.size > LOGO_MAX_BYTES) return setLogoError("That image is larger than 2 MB. Choose a smaller one.");
    setUploading(true);
    try {
      setLogoUrl((await uploadLogo(file)).url);
    } catch (e) {
      setLogoError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function sign(kind: ProofKind, address: string) {
    setError(null);
    setBusy(`sign-${kind}-${address}`);
    try {
      if (kind === "evm" && evm.address !== address) throw new Error(`Switch your wallet to ${short(address)} to sign`);
      if (kind === "solana" && sol.publicKey?.toBase58() !== address) throw new Error(`Switch your Solana wallet to ${short(address)} to sign`);
      if (!hasWallet) throw new Error("Add a receiving wallet first");
      if (burnOn && !burn) throw new Error(burnError ?? "Fix the Buy & burn token first");
      if (coinInput && !coin) throw new Error(coinError ?? "Fix the coin first");
      const ch = await createChallenge({ kind, address, action: props.mode, slug, wallets: newWallets, burn, coin, evmChainId: evm.chainId });
      let signature: string;
      if (kind === "evm") {
        signature = await signMessageAsync({ message: ch.message, account: address as `0x${string}` });
      } else {
        if (!sol.signMessage) throw new Error("This Solana wallet cannot sign messages. Try Phantom, Solflare or Backpack.");
        signature = toBase64(await sol.signMessage(new TextEncoder().encode(ch.message)));
      }
      setProofs((ps) => [...ps.filter((p) => !(p.kind === kind && p.address === address)), { kind, address, slug, intent: intentNow, nonce: ch.nonce, signature }]);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(null);
    }
  }

  function buildJar(): Jar {
    return parseJar({
      slug,
      name,
      description,
      logoUrl,
      links: { website, x, github },
      wallets: {
        ...(evmWallet ? { evm: evmWallet } : {}),
        ...(solWallet ? { solana: solWallet } : {}),
      },
      ...(burnOn ? { burn: { chain: burnChain, token: burnToken, tipsOff } } : {}),
      ...(coinInput ? { coin: coinInput } : {}),
    });
  }

  async function submit() {
    setError(null);
    let jar: Jar;
    try {
      jar = buildJar();
    } catch (e) {
      return setError((e as Error).message);
    }
    const wanted = new Set<string>([...(jar.wallets.evm ? [key("evm", jar.wallets.evm.address)] : []), ...(jar.wallets.solana ? [key("solana", jar.wallets.solana.address)] : [])]);
    // Send signatures for wallets on the new jar, plus (when editing) wallets on it now.
    const send = proofs.filter((p) => valid(p) && (wanted.has(key(p.kind, p.address)) || currentWallets.has(key(p.kind, p.address))));
    if (send.length === 0) return setError(props.mode === "create" ? "Sign with each wallet first" : "Sign with a wallet that is on this jar now");
    setBusy("submit");
    try {
      if (props.mode === "create") {
        setCreated(await createJar(jar, send));
      } else {
        await updateJar(slug, jar, send);
        window.location.href = `/${slug}`;
      }
    } catch (e) {
      setError(friendlyError(e));
      // A used or expired signature cannot be sent again.
      setProofs([]);
    } finally {
      setBusy(null);
    }
  }

  if (created) {
    return (
      <>
        <div className="card done narrow">
          <Beer size={96} />
          <h1>Your jar is live</h1>
          <p>
            Share the link, or put the badge in your README and the button on your site.{" "}
            {!jarCoin(created)
              ? `Anyone can buy ${created.name} a beer from $1.`
              : !created.burn
                ? created.tipsAllowed
                  ? `Anyone can buy ${created.name} a beer from $1.`
                  : "Beers open once the coin's owner is confirmed. The jar page shows how."
              : created.tipsAllowed
                ? `Anyone can buy ${created.name} a beer from $1, or buy your token and burn it.`
                : created.burn.tipsOff
                  ? "Anyone can buy your token and burn it."
                  : "Anyone can buy your token and burn it. Plain beers open once the coin's owner is confirmed. The jar page shows how."}
          </p>
          <a className="button primary" href={`/${created.slug}`}>
            Open the jar
          </a>
          <a href={`/${created.slug}/share`}>Open the share page later</a>
        </div>
        <ShareJar jar={created} />
        <div className="editor">
          <VerifyJar jar={created} />
        </div>
      </>
    );
  }

  const evmConnected = evm.isConnected && evm.address;
  const solConnected = sol.connected && sol.publicKey;
  const needOwnerSig = props.mode === "edit" && !proofs.some((p) => valid(p) && currentWallets.has(key(p.kind, p.address)));
  const staleSignature = proofs.length > 0 && proofs.some((p) => !valid(p));

  const walletStatus = (kind: ProofKind, address: string, forApproval = false) => {
    const proven = proofFor(kind, address);
    const isCurrent = currentWallets.has(key(kind, address));
    if (proven) return <span className="ok">Signed</span>;
    const connectedAs = kind === "evm" ? evm.address : sol.publicKey?.toBase58();
    // Wallets already on the jar sign in the "Approve the change" box, not here.
    if (props.mode === "edit" && isCurrent && !forApproval) return <span className="muted small">On the jar now</span>;
    if (!hasWallet) return <span className="muted small">Add a receiving wallet first</span>;
    if (connectedAs !== address) return <span className="muted small">Connect {short(address)} to sign</span>;
    return (
      <button className="button secondary" disabled={!!busy || (props.mode === "create" && !slugStatus?.available)} onClick={() => sign(kind, address)}>
        {busy === `sign-${kind}-${address}` ? "Check your wallet…" : "Sign to prove it is yours"}
      </button>
    );
  };

  return (
    <div className="editor">
      <div className="card shadow">
        <h1>{props.mode === "create" ? "Make your own jar" : `Change ${initial!.name}`}</h1>
        {props.mode === "edit" && (
          <p className="muted">
            Sign with a wallet that is on this jar now. A wallet you add must sign too. If you change a receiving wallet, the jar
            page shows a warning for 7 days.
          </p>
        )}
        <label className="field">
          <span>Project name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="My Project" />
        </label>
        {props.mode === "create" ? (
          <label className="field">
            <span>Link</span>
            <div className="copy-row">
              <span className="muted small">{window.location.host}/</span>
              <input
                value={slug}
                maxLength={40}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value.toLowerCase());
                }}
                placeholder="my-project"
                spellCheck={false}
              />
            </div>
            {slugStatus && (slugStatus.available ? <span className="ok">Free</span> : <span className="hint error">{slugStatus.reason}</span>)}
          </label>
        ) : (
          <p className="muted small">
            Link: {window.location.host}/{slug} (cannot change)
          </p>
        )}
        <label className="field">
          <span>Short description</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={280} rows={2} placeholder="What the project does, in one or two sentences." />
        </label>
        <div className="field">
          <span>Logo</span>
          <div className="logo-upload">
            {logoUrl && <img className="logo" src={logoUrl} alt="Logo preview" />}
            <button type="button" className="button secondary" disabled={uploading || !!busy} onClick={() => logoInput.current?.click()}>
              {uploading ? "Uploading…" : logoUrl ? "Replace" : "Choose an image"}
            </button>
            {logoUrl && (
              <button type="button" className="link" disabled={uploading || !!busy} onClick={() => { setLogoUrl(""); setLogoError(null); }}>
                Remove
              </button>
            )}
            <input
              ref={logoInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="Logo image"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // choosing the same file again must count
                void chooseLogo(file);
              }}
            />
          </div>
          <span className="muted small">PNG, JPEG or WebP, up to 2 MB. It is cut to a square.</span>
          {logoError && <span className="hint error">{logoError}</span>}
        </div>
        <label className="field">
          <span>Website</span>
          <input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" spellCheck={false} />
        </label>
        <label className="field">
          <span>X</span>
          <input value={x} onChange={(e) => setX(e.target.value)} placeholder="https://x.com/…" spellCheck={false} />
        </label>
        <label className="field">
          <span>GitHub</span>
          <input value={github} onChange={(e) => setGithub(e.target.value)} placeholder="https://github.com/…" spellCheck={false} />
        </label>
      </div>

      <div className="card">
        <h2>Wallets that receive beers</h2>
        <p className="muted small">Add at least one. Beers go straight to these wallets. Each wallet signs one free message to prove it is yours.</p>
        {props.mode === "edit" && props.jar.ownerProof === "x" && props.jar.ownerX && (
          <div className="hint">
            @{props.jar.ownerX} approved this jar on X. If you change its wallets or its coin, beers close until @{props.jar.ownerX} proves it again.
          </div>
        )}

        <div className="label">EVM wallet (Ethereum, Base, Arbitrum, BNB Chain, Robinhood Chain)</div>
        {evmWallet ? (
          <div className="wallet-box">
            <div className="row">
              <span className="mono">{evmWallet.address}</span>
              {walletStatus("evm", evmWallet.address)}
            </div>
            <div className="checks">
              {EVM_CHAIN_KEYS.map((c) => (
                <label key={c}>
                  <input
                    type="checkbox"
                    checked={evmWallet.chains.includes(c)}
                    onChange={(e) =>
                      setEvmWallet({ ...evmWallet, chains: e.target.checked ? EVM_CHAIN_KEYS.filter((k) => k === c || evmWallet.chains.includes(k)) : evmWallet.chains.filter((k) => k !== c) })
                    }
                  />
                  {networkInfo(c, NETWORK).name}
                </label>
              ))}
            </div>
            <button className="link" onClick={() => setEvmWallet(null)}>
              Remove this wallet
            </button>
          </div>
        ) : evmConnected ? (
          <div className="chips">
            <button className="button secondary" onClick={() => setEvmWallet({ address: evm.address!, chains: [...EVM_CHAIN_KEYS] })}>
              Use {short(evm.address!)}
            </button>
            <button className="link" onClick={() => evmDisconnect()}>
              Use another wallet
            </button>
          </div>
        ) : (
          <div className="chips">
            {evmConnectors.map((c) => (
              <button key={c.uid} className="button secondary" disabled={evmConnecting} onClick={() => connect({ connector: c })}>
                {c.icon && <img src={c.icon} alt="" className="wallet-icon" />}
                {c.id === "injected" ? "Browser wallet" : c.name}
              </button>
            ))}
            {evmConnectors.length === 0 && <span className="hint">No EVM wallet found in this browser.</span>}
          </div>
        )}
        {evmWallet && evmConnected && evm.address !== evmWallet.address && !proofFor("evm", evmWallet.address) && (
          <div className="hint">
            Connected: {short(evm.address!)}.{" "}
            <button className="link" onClick={() => evmDisconnect()}>
              Disconnect
            </button>
          </div>
        )}

        <div className="label">Solana wallet</div>
        {solWallet ? (
          <div className="wallet-box">
            <div className="row">
              <span className="mono">{solWallet.address}</span>
              {walletStatus("solana", solWallet.address)}
            </div>
            <button className="link" onClick={() => setSolWallet(null)}>
              Remove this wallet
            </button>
          </div>
        ) : solConnected ? (
          <div className="chips">
            <button className="button secondary" onClick={() => setSolWallet({ address: sol.publicKey!.toBase58() })}>
              Use {short(sol.publicKey!.toBase58())}
            </button>
            <button className="link" onClick={() => sol.disconnect()}>
              Use another wallet
            </button>
          </div>
        ) : (
          <div className="chips">
            {solWallets.map((w) => (
              <button key={w.adapter.name} className="button secondary" disabled={sol.connecting} onClick={() => { sol.select(w.adapter.name); setSolWanted(true); }}>
                {w.adapter.icon && <img src={w.adapter.icon} alt="" className="wallet-icon" />}
                {w.adapter.name}
              </button>
            ))}
            {solWallets.length === 0 && <span className="hint">No Solana wallet found in this browser.</span>}
          </div>
        )}

        {staleSignature && <div className="hint">You changed the wallets or the coin after signing. Sign again: the message names them.</div>}
      </div>

      {!burnOn && (
        <div className="card">
          <h2>Coin (optional)</h2>
          <p className="muted small">
            {xSignIn
              ? "If this jar is for a coin, name it here. Beers then open only once the coin's owner confirms this jar: the coin's X account signs in on the jar page, or the coin's launchpad confirms that a wallet on this jar owns it."
              : "If this jar is for a coin, name it here. Beers then open only once the coin's launchpad confirms that a wallet on this jar owns it."}
          </p>
          <label className="check-row">
            <input type="checkbox" checked={coinOn} onChange={(e) => setCoinOn(e.target.checked)} /> This jar is for a coin
          </label>
          {coinOn && (
            <>
              <div className="label">Network of the coin</div>
              <div className="chips">
                {CHAIN_KEYS.map((c) => (
                  <button key={c} className={`chip ${coinChain === c ? "on" : ""}`} aria-pressed={coinChain === c} onClick={() => setCoinChain(c)}>
                    {networkInfo(c, NETWORK).name}
                  </button>
                ))}
              </div>
              <label className="field">
                <span>Coin address</span>
                <input value={coinToken} onChange={(e) => setCoinToken(e.target.value)} placeholder={coinChain === "solana" ? "Mint address" : "0x…"} spellCheck={false} />
              </label>
              {coinError && coinToken.trim() && <div className="hint error">{coinError}</div>}
            </>
          )}
        </div>
      )}

      <div className="card">
        <h2>Buy & burn (optional)</h2>
        <p className="muted small">
          Let people buy your token and burn it in the same transaction, instead of (or next to) buying you a beer. It is a real
          buy, so it shows on the chart. Nobody receives the tokens and there is no fee.
        </p>
        <label className="check-row">
          <input type="checkbox" checked={burnOn} onChange={(e) => setBurnOn(e.target.checked)} /> Offer Buy & burn
        </label>
        {burnOn && (
          <>
            <div className="label">Network of the token</div>
            <div className="chips">
              {CHAIN_KEYS.map((c) => (
                <button key={c} className={`chip ${burnChain === c ? "on" : ""}`} aria-pressed={burnChain === c} onClick={() => setBurnChain(c)}>
                  {networkInfo(c, NETWORK).name}
                </button>
              ))}
            </div>
            <label className="field">
              <span>Token address</span>
              <input value={burnToken} onChange={(e) => setBurnToken(e.target.value)} placeholder={burnChain === "solana" ? "Mint address" : "0x…"} spellCheck={false} />
            </label>
            {burnError && burnToken.trim() && <div className="hint error">{burnError}</div>}
            {burn && burnInfo.data && (
              <div className={burnInfo.data.refused ? "hint error" : "hint"}>
                {burnInfo.data.refused ?? `${burnInfo.data.name ?? "Token"}${burnInfo.data.symbol ? ` (${burnInfo.data.symbol})` : ""} found.`}
              </div>
            )}
            <label className="check-row">
              <input type="checkbox" checked={tipsOff} onChange={(e) => setTipsOff(e.target.checked)} /> Only Buy & burn: switch plain beers off
            </label>
            <div className="hint">
              {xSignIn
                ? "Plain beers stay closed until the coin's owner confirms this jar: the coin's X account signs in on the jar page, or the coin's launchpad confirms that a wallet on this jar owns this token."
                : "Plain beers stay closed until the coin's launchpad confirms that a wallet on this jar owns this token."}{" "}
              Until then people can only buy and burn it. They see "This project has not proven it owns this token" unless{" "}
              {xSignIn ? "one of those confirms it" : "the launchpad confirms it"} or your tipjar.json lists it. The Verify card gives the
              file with the token in it.
            </div>
          </>
        )}
      </div>

      {props.mode === "edit" && (
        <div className="card">
          <h2>Approve the change</h2>
          <p className="muted small">
            Sign with one wallet that is on this jar now. The message lists the wallets the jar will have, so make your wallet
            changes above first.
          </p>
          {initial!.wallets.evm && (
            <div className="wallet-box">
              <div className="row">
                <span className="mono">{initial!.wallets.evm.address}</span>
                {walletStatus("evm", initial!.wallets.evm.address, true)}
              </div>
            </div>
          )}
          {initial!.wallets.solana && (
            <div className="wallet-box">
              <div className="row">
                <span className="mono">{initial!.wallets.solana.address}</span>
                {walletStatus("solana", initial!.wallets.solana.address, true)}
              </div>
            </div>
          )}
          {needOwnerSig && <div className="hint">Connect one of these wallets in your wallet app to sign.</div>}
        </div>
      )}

      <div className="card">
        <button className="button primary" disabled={!!busy || uploading || (props.mode === "create" && !slugStatus?.available)} onClick={submit}>
          {busy === "submit" ? "Saving…" : props.mode === "create" ? "Create the jar" : "Save changes"}
        </button>
        {error && <div className="hint error">{error}</div>}
      </div>

      {props.mode === "edit" && (
        <>
          <VerifyJar jar={props.jar} />
          <TipMessages jar={props.jar} />
          <h2 className="section-title">Share your jar</h2>
          <ShareJar jar={props.jar} />
        </>
      )}
    </div>
  );
}
