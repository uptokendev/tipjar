/**
 * The wallet libraries, loaded on demand (store.ts). They run in their own React root that
 * draws nothing: it only reports the wallet state to the page and takes its requests, so the
 * page is not rebuilt when this arrives.
 */
import "../polyfills";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { ConnectionProvider, useConnection, useWallet, WalletProvider } from "@solana/wallet-adapter-react";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useAccount, useConnectors, WagmiProvider } from "wagmi";
import { connect, disconnect, getAccount, reconnect, signMessage } from "wagmi/actions";
import { rpcFor } from "../config";
import { queryClient } from "../queryClient";
import * as burn from "../send/burn";
import { friendlyError } from "../send/errors";
import * as evmSend from "../send/evm";
import * as solanaSend from "../send/solana";
import { setWallets, type WalletApi } from "./store";
import { CONNECT_TIMEOUT_MS, ConnectTimeout, DISCONNECT_TIMEOUT_MS, noAnswerEvm, noAnswerSolana, QR_TIMEOUT_MS, SIGN_TIMEOUT_MS, signWithin, withTimeout } from "./timeout";
import { reconnectable, wagmiConfig } from "./wagmi";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

let evmPending = false;

async function connectEvm(uid: string) {
  const connector = wagmiConfig.connectors.find((c) => c.uid === uid);
  if (!connector || evmPending) return;
  evmPending = true;
  setWallets({ evm: { connecting: true, error: null } });
  const name = connector.id === "injected" ? undefined : connector.name;
  try {
    await withTimeout(connect(wagmiConfig, { connector }), connector.id === "walletConnect" ? QR_TIMEOUT_MS : CONNECT_TIMEOUT_MS);
  } catch (e) {
    // A refusal in the wallet needs no message. A request it is still holding does.
    const code = (e as { code?: number; cause?: { code?: number } }).code ?? (e as { cause?: { code?: number } }).cause?.code;
    if (e instanceof ConnectTimeout) setWallets({ evm: { error: noAnswerEvm(name) } });
    else if (code === -32002) setWallets({ evm: { error: "Your wallet already has a request open. Open the wallet, finish or close it, and try again." } });
  } finally {
    evmPending = false;
    setWallets({ evm: { connecting: false } });
  }
}

const CANNOT_SWITCH = "This wallet cannot switch accounts from here. Choose the account inside your wallet, or disconnect and connect it again.";

async function switchEvmAccount() {
  const { connector } = getAccount(wagmiConfig);
  if (!connector || evmPending) return;
  evmPending = true;
  setWallets({ evm: { connecting: true, error: null } });
  try {
    const provider = (await connector.getProvider()) as { request(args: { method: string; params?: unknown[] }): Promise<unknown> };
    // MetaMask and others answer this with their account picker.
    await withTimeout(provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] }), SIGN_TIMEOUT_MS);
    // Not every wallet announces the change by itself.
    const accounts = (await withTimeout(provider.request({ method: "eth_accounts" }), CONNECT_TIMEOUT_MS)) as string[];
    if (accounts.length) connector.onAccountsChanged(accounts);
  } catch (e) {
    const code = (e as { code?: number }).code;
    if (e instanceof ConnectTimeout) setWallets({ evm: { error: noAnswerEvm() } });
    else if (code === -32002) setWallets({ evm: { error: "Your wallet already has a request open. Open the wallet, finish or close it, and try again." } });
    else if (code !== 4001) setWallets({ evm: { error: CANNOT_SWITCH } });
  } finally {
    evmPending = false;
    setWallets({ evm: { connecting: false } });
  }
}

function EvmState() {
  const account = useAccount();
  const connectors = useConnectors();
  useEffect(() => {
    setWallets({
      evm: {
        address: account.address,
        addresses: account.addresses ?? [],
        isConnected: account.isConnected,
        chainId: account.chainId,
        name: account.connector && account.connector.id !== "injected" ? account.connector.name : undefined,
        connectors: connectors.map((c) => ({ uid: c.uid, id: c.id, name: c.name, type: c.type, icon: c.icon })),
        ...(account.isConnected ? { error: null } : {}),
      },
    });
  }, [account.address, account.addresses, account.isConnected, account.chainId, account.connector, connectors]);
  return null;
}

/** `reset` rebuilds the Solana provider: the only way to drop a connect that never settles. */
function SolanaState({ reset }: { reset: () => void }) {
  const sol = useWallet();
  const { connection } = useConnection();
  const latest = useRef(sol);
  latest.current = sol;
  // Choosing a wallet only selects it; connect once the adapter has it.
  const [wanted, setWanted] = useState<{ name: string } | null>(null);
  const [attempting, setAttempting] = useState(false);

  useEffect(() => {
    if (!wanted || sol.wallet?.adapter.name !== wanted.name || sol.connected || sol.connecting) return;
    const name = wanted.name;
    setWanted(null);
    setAttempting(true);
    withTimeout(sol.connect(), CONNECT_TIMEOUT_MS)
      .catch((e) => {
        if (!(e instanceof ConnectTimeout)) return setWallets({ solana: { error: friendlyError(e) } });
        setWallets({ solana: { error: noAnswerSolana(name) } });
        // Not awaited: a wallet that does not answer a connect may not answer this either.
        latest.current.disconnect().catch(() => {});
        latest.current.select(null);
        // Solflare's adapter lays its window over the page: a connect given up on takes it away.
        document.querySelectorAll(".solflare-wallet-adapter-iframe").forEach((el) => el.remove());
        reset();
      })
      .finally(() => setAttempting(false));
  }, [wanted, sol, reset]);

  const address = sol.connected ? sol.publicKey?.toBase58() : undefined;
  const connecting = attempting || sol.connecting;
  const name = sol.connected ? sol.wallet?.adapter.name : undefined;
  useEffect(() => {
    setWallets({
      solana: {
        address,
        name,
        connected: sol.connected,
        connecting,
        wallets: sol.wallets
          // The Solflare adapter also offers its web wallet when the extension is absent: not listed.
          .filter((w) => w.readyState === WalletReadyState.Installed || (w.readyState === WalletReadyState.Loadable && w.adapter.name !== "Solflare"))
          .map((w) => ({ name: w.adapter.name, icon: w.adapter.icon })),
        ...(sol.connected ? { error: null } : {}),
      },
    });
  }, [address, name, sol.connected, connecting, sol.wallets]);

  useEffect(() => {
    /** False when the wallet did not answer and the provider was rebuilt instead. */
    const dropSolana = () =>
      withTimeout(latest.current.disconnect(), DISCONNECT_TIMEOUT_MS).then(
        () => true,
        () => {
          latest.current.select(null);
          reset();
          return false;
        },
      );
    const api: WalletApi = {
      connectEvm: (uid) => void connectEvm(uid),
      disconnectEvm: () => void disconnect(wagmiConfig).catch(() => {}),
      signEvm: (message, account) => signWithin(signMessage(wagmiConfig, { message, account })),
      connectSolana: (name) => {
        setWallets({ solana: { error: null } });
        latest.current.select(name as Parameters<typeof sol.select>[0]);
        setWanted({ name });
      },
      switchEvmAccount: () => void switchEvmAccount(),
      disconnectSolana: () => void dropSolana(),
      reconnectSolana: () => {
        const name = latest.current.wallet?.adapter.name;
        if (!name) return;
        setWallets({ solana: { error: null } });
        void dropSolana().then((dropped) => {
          // The provider was rebuilt: the connect buttons are back, nothing left to do here.
          if (!dropped) return;
          setTimeout(() => {
            latest.current.select(name);
            setWanted({ name });
          });
        });
      },
      signSolana: async (message, expected) => {
        // The account may have changed in the wallet while the message was being fetched.
        const now = latest.current.publicKey?.toBase58();
        if (now !== expected) throw new Error(`Your Solana wallet is now on ${now ? short(now) : "no account"}. Switch it back to ${short(expected)} and sign again.`);
        const sign = latest.current.signMessage;
        if (!sign) throw new Error("This Solana wallet cannot sign messages. Try Phantom, Solflare or Backpack.");
        return signWithin(sign(message));
      },
      solanaWallet: () => latest.current,
      connection,
      send: { ...evmSend, ...solanaSend, ...burn },
    };
    setWallets({ api, status: "ready" });
  }, [connection, reset]);
  return null;
}

function Stack() {
  const [generation, setGeneration] = useState(0);
  const reset = useRef(() => setGeneration((g) => g + 1)).current;
  // Solflare's extension does not always announce itself through the Wallet Standard. Where it
  // does, the announced wallet replaces this one. A new one per generation: a stuck connect goes.
  const wallets = useMemo(() => [new SolflareWalletAdapter()], [generation]);
  useEffect(() => {
    void reconnect(wagmiConfig, { connectors: reconnectable() });
  }, []);
  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>
        <EvmState />
        <ConnectionProvider endpoint={rpcFor("solana")}>
          {/* Phantom, Backpack and others register themselves (Wallet Standard). */}
          <WalletProvider key={generation} wallets={wallets} autoConnect={false}>
            <SolanaState reset={reset} />
          </WalletProvider>
        </ConnectionProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

export function start() {
  // A crash inside the wallet code must not leave the buttons on "Loading wallets…" for good.
  createRoot(document.createElement("div"), {
    onUncaughtError: (error) => {
      console.error("wallet code", error);
      setWallets({ status: "failed" });
    },
  }).render(<Stack />);
}
