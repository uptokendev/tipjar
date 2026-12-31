/**
 * Create or change a jar. Each receiving wallet is added from the connected wallet
 * (never typed), then proven with one free signature. Changing a jar also needs a
 * signature from a wallet that is on it now.
 */
import {
  ADD_PROJECT,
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
  PROOF_TTL_SECONDS,
  walletsIntent,
} from "@tipjar/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { missingSignatures, type WalletRef } from "../approval";
import { track } from "../analytics";
import { checkSlug, createChallenge, createJar, getTokenInfo, LOGO_MAX_BYTES, updateJar, uploadLogo, type Proof, type PublicJar } from "../api";
import { NETWORK } from "../config";
import { friendlyError } from "../send/errors";
import { solanaWalletLabel } from "../wallet/names";
import { loadWallets, useWallets } from "../wallet/store";
import { Beer } from "./Beer";
import { ShareJar } from "./ShareJar";
import { TipMessages } from "./TipMessages";
import { VerifyJar } from "./VerifyJar";
import { EvmWalletButtons, SolanaWalletButtons } from "./WalletButtons";
import { useXSignIn, XLinkCard } from "./XCheck";

type Props = { mode: "create" } | { mode: "edit"; jar: PublicJar };

interface SignedProof extends Proof {
  kind: ProofKind;
  address: string;
  /** The jar name and the exact receiving wallets the signature is bound to. */
  slug: string;
  intent: string;
  /** When the server stops taking it, by this computer's clock. */
  until: number;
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
  // Why signing with one wallet did not work, shown under that wallet's button.
  const [signErrors, setSignErrors] = useState<Record<string, string>>({});
  const [slugStatus, setSlugStatus] = useState<{ available: boolean; reason?: string } | null>(null);
  const [created, setCreated] = useState<PublicJar | null>(null);
  // Only mention X sign-in when this instance has it set up and it works from this page (/api/health).
  const { on: xSignIn, link: xBadge } = useXSignIn();

  // A signature lasts 10 minutes: draw the page again when the next one runs out.
  const [, setExpired] = useState(0);
  useEffect(() => {
    const next = Math.min(...proofs.map((p) => p.until).filter((t) => t > Date.now()));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setExpired((n) => n + 1), next - Date.now() + 50);
    return () => clearTimeout(timer);
  });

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

  const { api, evm, solana } = useWallets();
  useEffect(loadWallets, []);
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
  const valid = (p: SignedProof) => p.slug === slug && p.intent === intentNow && Date.now() < p.until;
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
    setSignErrors((errors) => ({ ...errors, [key(kind, address)]: "" }));
    setBusy(`sign-${kind}-${address}`);
    try {
      if (kind === "evm" && !evm.addresses.includes(address as `0x${string}`)) throw new Error(`Switch your wallet to ${short(address)} to sign`);
      if (kind === "solana" && solana.address !== address) throw new Error(`Switch your Solana wallet to ${short(address)} to sign`);
      if (!hasWallet) throw new Error("Add a receiving wallet first");
      if (!api) throw new Error("Connect a wallet first");
      if (burnOn && !burn) throw new Error(burnError ?? "Fix the Buy & burn token first");
      if (coinInput && !coin) throw new Error(coinError ?? "Fix the coin first");
      const until = Date.now() + PROOF_TTL_SECONDS * 1000;
      const ch = await createChallenge({ kind, address, action: props.mode, slug, wallets: newWallets, burn, coin, evmChainId: evm.chainId });
      let signature: string;
      if (kind === "evm") {
        signature = await api.signEvm(ch.message, address as `0x${string}`);
      } else {
        signature = toBase64(await api.signSolana(new TextEncoder().encode(ch.message), address));
      }
      setProofs((ps) => [...ps.filter((p) => !(p.kind === kind && p.address === address)), { kind, address, slug, intent: intentNow, nonce: ch.nonce, signature, until }]);
    } catch (e) {
      setSignErrors((errors) => ({ ...errors, [key(kind, address)]: friendlyError(e) }));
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
    if (props.mode === "edit" && !send.some((p) => currentWallets.has(key(p.kind, p.address)))) return setError("Approve with one of the wallets that are on the jar now");
    if (send.length === 0) return setError("Sign with each wallet first");
    setBusy("submit");
    try {
      if (props.mode === "create") {
        const made = await createJar(jar, send);
        track("jar_created");
        // The page stays as it is; a reload now opens the jar's settings, not an empty form.
        window.history.replaceState(null, "", `/${made.slug}/edit${window.location.search}`);
        setCreated(made);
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
          {!jarCoin(created) && <XLinkCard slug={created.slug} name={created.name} savedLink={created.links?.x ?? ""} />}
          <VerifyJar jar={created} />
        </div>
      </>
    );
  }

  const evmConnected = evm.isConnected && evm.address;
  const solConnected = solana.connected && solana.address;
  const staleSignature = proofs.length > 0 && proofs.some((p) => !valid(p));

  const isConnected = (kind: ProofKind, address: string) => (kind === "evm" ? evm.addresses.includes(address as `0x${string}`) : solana.address === address);
  const approved = [...currentWallets].some((k) => proofs.some((p) => valid(p) && key(p.kind, p.address) === k));
  const signButton = (kind: ProofKind, address: string, label: string) => (
    <button type="button" className="button secondary" disabled={!!busy || (props.mode === "create" && !slugStatus?.available)} onClick={() => sign(kind, address)}>
      {busy === `sign-${kind}-${address}` ? "Check your wallet…" : label}
    </button>
  );

  /** A wallet in the "receive beers" section: what it needs next. */
  const walletStatus = (kind: ProofKind, address: string) => {
    if (proofFor(kind, address)) return <span className="ok">Signed</span>;
    // Wallets already on the jar sign in the "Approve the change" box, not here.
    if (props.mode === "edit" && currentWallets.has(key(kind, address))) return <span className="muted small">On the jar now</span>;
    if (!hasWallet) return <span className="muted small">Add a receiving wallet first</span>;
    if (isConnected(kind, address)) return signButton(kind, address, "Sign to prove it is yours");
    // The edit page shows how to get to this wallet under the line.
    return props.mode === "edit" ? null : <span className="muted small">Connect {short(address)} to sign</span>;
  };

  /** Under a wallet's line: why its signature no longer counts, or why signing did not work. */
  const signNote = (kind: ProofKind, address: string, inApproveBox = false) => {
    if (props.mode === "edit" && !inApproveBox && currentWallets.has(key(kind, address))) return null;
    const message = signErrors[key(kind, address)];
    if (message) return <div className="hint error" role="alert">{message}</div>;
    const old = proofs.find((p) => p.kind === kind && p.address === address);
    if (!old || proofFor(kind, address)) return null;
    return <div className="hint error">{Date.now() < old.until ? "Changed after you signed. Sign again." : "This signature is older than 10 minutes. Sign again."}</div>;
  };

  /** Which account is about to sign, and in which wallet, so it is seen before it receives beers. */
  const connectedAs = (kind: ProofKind, address: string) => {
    const name = kind === "evm" ? (evm.name ?? "your browser wallet") : solanaWalletLabel(solana.name ?? "your wallet");
    return (
      <div className="hint">
        Connected: <span className="mono">{short(address)}</span> in {name}
      </div>
    );
  };
  const connectedNew = (kind: ProofKind, address: string) =>
    !currentWallets.has(key(kind, address)) && !proofFor(kind, address) && isConnected(kind, address) && connectedAs(kind, address);

  /** How to get from what is connected to the wallet that has to sign. */
  const reach = (kind: ProofKind, address: string, withDisconnect = true) => {
    const buttons = kind === "evm" ? <EvmWalletButtons /> : <SolanaWalletButtons help />;
    const other = kind === "evm" ? evm.address : solana.address;
    if (!api || !other) return buttons;
    return (
      <>
        <div className="chips">
          <button
            type="button"
            className="button secondary"
            disabled={kind === "evm" ? evm.connecting : solana.connecting}
            onClick={() => (kind === "evm" ? api.switchEvmAccount() : api.reconnectSolana())}
          >
            Switch to {short(address)}
          </button>
          {withDisconnect && (
            <button type="button" className="link" onClick={() => (kind === "evm" ? api.disconnectEvm() : api.disconnectSolana())}>
              Disconnect {short(other)}
            </button>
          )}
        </div>
        <div className="hint">
          {kind === "evm"
            ? `In the wallet's window, choose ${short(address)}.`
            : `Switch to ${short(address)} inside your wallet first, then press the button.`}
        </div>
        {kind === "evm" && evm.error && <div className="hint error" role="alert">{evm.error}</div>}
        {kind === "solana" && solana.error && <div className="hint error" role="alert">{solana.error}</div>}
      </>
    );
  };

  /** A wallet in the "Approve the change" box. */
  const approveLine = ({ kind, address }: WalletRef) => {
    const signed = !!proofFor(kind, address);
    const connected = isConnected(kind, address);
    return (
      <div className="wallet-box" key={key(kind, address)}>
        <div className="row">
          <span className="mono">{address}</span>
          {signed ? (
            <span className="ok">Signed</span>
          ) : approved ? (
            <span className="muted small">Not needed</span>
          ) : !hasWallet ? (
            <span className="muted small">Add a receiving wallet first</span>
          ) : connected ? (
            signButton(kind, address, "Sign to approve")
          ) : null}
        </div>
        {signNote(kind, address, true)}
        {!signed && !approved && hasWallet && !connected && reach(kind, address)}
      </div>
    );
  };

  const walletRefs = (wallets: Jar["wallets"]): WalletRef[] => [
    ...(wallets.evm ? [{ kind: "evm" as const, address: wallets.evm.address }] : []),
    ...(wallets.solana ? [{ kind: "solana" as const, address: wallets.solana.address }] : []),
  ];
  const currentRefs = walletRefs(initial?.wallets ?? {});
  const missing = props.mode === "edit" ? missingSignatures(currentRefs, walletRefs(newWallets), (w) => !!proofFor(w.kind, w.address)) : [];
  const bothChange = props.mode === "edit" && !!initial?.wallets.evm && !!initial.wallets.solana && !!evmWallet && !!solWallet && evmWallet.address !== initial.wallets.evm.address && solWallet.address !== initial.wallets.solana.address;
  /** Under a new wallet on the edit page: the way to it, when another account is connected. */
  const reachNew = (kind: ProofKind, address: string) =>
    props.mode === "edit" && hasWallet && !currentWallets.has(key(kind, address)) && !proofFor(kind, address) && !isConnected(kind, address) && reach(kind, address, false);

  /** Edit page: another account than the card's is connected. Offer to put it on the card. */
  const useInstead = (kind: ProofKind, card: string, replace: (address: string) => void) => {
    const other = kind === "evm" ? evm.address : solana.address;
    // A card that has signed stays: the other account is then connected to approve the change.
    if (props.mode !== "edit" || !other || other === card || proofFor(kind, card)) return null;
    return (
      <>
        {connectedAs(kind, other)}
        <div className="chips">
          <button type="button" className="button secondary" onClick={() => replace(other)}>
            Use {short(other)} here instead
          </button>
        </div>
      </>
    );
  };

  return (
    <div className="editor">
      <div className="card shadow">
        <h1>{props.mode === "create" ? "Make your own jar" : `Change ${initial!.name}`}</h1>
        {props.mode === "create" && (
          <p className="muted">
            {ADD_PROJECT} <code>{window.location.host}/your-project</code>.
          </p>
        )}
        {props.mode === "edit" && (
          <p className="muted">
            One wallet that is on this jar now approves the change. A wallet you add signs once too. If you change a receiving wallet,
            the jar page shows a warning for 7 days.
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
        {props.mode === "create" && xBadge && !coinOn && !burnOn && <p className="muted small">After creating, sign in with this X account to get the ✓ X badge.</p>}
        <label className="field">
          <span>GitHub</span>
          <input value={github} onChange={(e) => setGithub(e.target.value)} placeholder="https://github.com/…" spellCheck={false} />
        </label>
      </div>

      <div className="card">
        <h2>Wallets that receive beers</h2>
        <p className="muted small">
          Add at least one. Beers go straight to these wallets.{" "}
          {props.mode === "create" ? "Each wallet signs one free message to prove it is yours." : "New wallets: each signs once to prove it is yours. Signing is free."}
        </p>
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
            {signNote("evm", evmWallet.address)}
            {connectedNew("evm", evmWallet.address)}
            {useInstead("evm", evmWallet.address, (address) => setEvmWallet({ ...evmWallet, address }))}
            {reachNew("evm", evmWallet.address)}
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
          <>
            {connectedAs("evm", evm.address!)}
            <div className="chips">
              <button className="button secondary" onClick={() => setEvmWallet({ address: evm.address!, chains: [...EVM_CHAIN_KEYS] })}>
                Use {short(evm.address!)}
              </button>
              <button className="link" onClick={() => api?.disconnectEvm()}>
                Use another wallet
              </button>
            </div>
          </>
        ) : (
          <EvmWalletButtons />
        )}
        {evmWallet && evmConnected && evm.address !== evmWallet.address && (props.mode === "edit" || !proofFor("evm", evmWallet.address)) && (
          <div className="hint">
            Your wallet connection: {short(evm.address!)} (
            <button type="button" className="link" onClick={() => api?.disconnectEvm()}>
              Disconnect
            </button>
            )
          </div>
        )}

        <div className="label">Solana wallet</div>
        {solWallet ? (
          <div className="wallet-box">
            <div className="row">
              <span className="mono">{solWallet.address}</span>
              {walletStatus("solana", solWallet.address)}
            </div>
            {signNote("solana", solWallet.address)}
            {connectedNew("solana", solWallet.address)}
            {useInstead("solana", solWallet.address, (address) => setSolWallet({ address }))}
            {reachNew("solana", solWallet.address)}
            <button className="link" onClick={() => setSolWallet(null)}>
              Remove this wallet
            </button>
          </div>
        ) : solConnected ? (
          <>
            {connectedAs("solana", solana.address!)}
            <div className="chips">
              <button className="button secondary" onClick={() => setSolWallet({ address: solana.address! })}>
                Use {short(solana.address!)}
              </button>
              <button className="link" onClick={() => api?.disconnectSolana()}>
                Use another wallet
              </button>
            </div>
          </>
        ) : (
          <SolanaWalletButtons help />
        )}
        {props.mode === "edit" && solWallet && solConnected && solana.address !== solWallet.address && (
          <div className="hint">
            Your wallet connection: {short(solana.address!)} (
            <button type="button" className="link" onClick={() => api?.disconnectSolana()}>
              Disconnect
            </button>
            )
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
          <div className="label">Wallets on the jar now: one of them approves</div>
          <p className="muted small">
            These are the wallets on the jar now. Your new wallets prove themselves above. One of these wallets must approve. You only
            need one. The message lists the wallets the jar will have, so make your
            wallet changes above first.
          </p>
          {currentRefs.map(approveLine)}
          <p className="muted small">Your other signatures stay as long as you do not reload this page. A signature lasts 10 minutes.</p>
        </div>
      )}

      <div className="card">
        {missing.length > 0 && (
          <ul className="still-needed" aria-live="polite">
            {missing.map((m) => (
              <li key={m}>Still needed: {m}</li>
            ))}
          </ul>
        )}
        {bothChange && missing.length > 0 && <div className="hint">Your wallets are in different browsers? Change one wallet, save, then change the other.</div>}
        <button className="button primary" disabled={!!busy || uploading || missing.length > 0 || (props.mode === "create" && !slugStatus?.available)} onClick={submit}>
          {busy === "submit" ? "Saving…" : props.mode === "create" ? "Create the jar" : "Save changes"}
        </button>
        {error && <div className="hint error">{error}</div>}
      </div>

      {props.mode === "edit" && (
        <>
          {!jarCoin(props.jar) && <XLinkCard slug={props.jar.slug} name={props.jar.name} savedLink={props.jar.links?.x ?? ""} link={x} />}
          <VerifyJar jar={props.jar} />
          <TipMessages jar={props.jar} />
          <h2 className="section-title">Share your jar</h2>
          <ShareJar jar={props.jar} />
        </>
      )}
    </div>
  );
}
