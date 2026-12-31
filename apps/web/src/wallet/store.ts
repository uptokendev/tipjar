/**
 * What the page knows about wallets. The wallet libraries (wagmi, WalletConnect, the Solana
 * adapter) are large, so they are not part of the first load: `loadWallets()` fetches them when
 * a visitor starts a beer, Buy & burn, the editor or My jars, or presses a connect button.
 * They then report here (stack.tsx).
 */
import type { Connection } from "@solana/web3.js";
import { useSyncExternalStore } from "react";
import type * as burn from "../send/burn";
import type * as evmSend from "../send/evm";
import type * as solanaSend from "../send/solana";
import type { WalletContextState } from "@solana/wallet-adapter-react";

export interface WalletApi {
  connectEvm(uid: string): void;
  disconnectEvm(): void;
  /** Asks the connected wallet to show its account picker. */
  switchEvmAccount(): void;
  signEvm(message: string, account: `0x${string}`): Promise<string>;
  connectSolana(name: string): void;
  disconnectSolana(): void;
  /** Disconnects and connects the same wallet again: it gives the account now selected in it. */
  reconnectSolana(): void;
  /** Signs with the connected Solana account, and refuses when it is no longer `expected`. */
  signSolana(message: Uint8Array, expected: string): Promise<Uint8Array>;
  /** The connected Solana wallet, as the send functions take it. */
  solanaWallet(): Pick<WalletContextState, "publicKey" | "sendTransaction">;
  connection: Connection;
  send: typeof evmSend & typeof solanaSend & typeof burn;
}

export interface WalletState {
  status: "idle" | "loading" | "ready" | "failed";
  api: WalletApi | null;
  evm: {
    address: `0x${string}` | undefined;
    /** Every account the wallet lets this page use. */
    addresses: readonly `0x${string}`[];
    isConnected: boolean;
    chainId: number | undefined;
    /** The connected wallet's own name. Unset for one that does not announce it. */
    name: string | undefined;
    connecting: boolean;
    /** The wallet used before is being restored: whether it is connected is not known yet. */
    restoring: boolean;
    connectors: { uid: string; id: string; name: string; type: string; icon?: string }[];
    error: string | null;
  };
  solana: {
    address: string | undefined;
    /** The connected wallet's name. */
    name: string | undefined;
    connected: boolean;
    connecting: boolean;
    wallets: { name: string; icon: string }[];
    error: string | null;
  };
}

let state: WalletState = {
  status: "idle",
  api: null,
  evm: { address: undefined, addresses: [], isConnected: false, chainId: undefined, name: undefined, connecting: false, restoring: false, connectors: [], error: null },
  solana: { address: undefined, name: undefined, connected: false, connecting: false, wallets: [], error: null },
};
const listeners = new Set<() => void>();

type Patch = { status?: WalletState["status"]; api?: WalletApi; evm?: Partial<WalletState["evm"]>; solana?: Partial<WalletState["solana"]> };

export function setWallets(patch: Patch) {
  state = {
    status: patch.status ?? state.status,
    api: patch.api ?? state.api,
    evm: { ...state.evm, ...patch.evm },
    solana: { ...state.solana, ...patch.solana },
  };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** For code outside React (analytics): called after every change. */
export const watchWallets = (fn: (wallets: WalletState) => void) => subscribe(() => fn(state));

export const useWallets = () => useSyncExternalStore(subscribe, () => state);

/** Fetches and starts the wallet code, once. */
export function loadWallets() {
  if (state.status === "loading" || state.status === "ready") return;
  setWallets({ status: "loading" });
  import("./stack")
    .then((m) => m.start())
    .catch((e) => {
      console.error("wallet code", e);
      setWallets({ status: "failed" });
    });
}
