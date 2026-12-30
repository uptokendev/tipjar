/** The EVM wallet setup. Part of the lazily loaded wallet code. */
import { OptionsController } from "@reown/appkit-controllers";
import type { Chain } from "viem";
import { EVM_CHAIN_KEYS } from "@tipjar/core";
import { createConfig, createConnector, http, type Config } from "wagmi";
import { injected, walletConnect } from "wagmi/connectors";
import { VIEM_CHAINS } from "../config";

const wcProjectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string | undefined;
const chainList = EVM_CHAIN_KEYS.map((k) => VIEM_CHAINS[k]) as [Chain, ...Chain[]];

const usedWalletConnectLast = () => {
  try {
    return window.localStorage.getItem("wagmi.recentConnectorId") === '"walletConnect"';
  } catch {
    return false;
  }
};

/**
 * WalletConnect without its analytics, and started only when it is used: wagmi would otherwise
 * initialise it (another large download and requests to WalletConnect's servers) for every
 * visitor who connects any wallet.
 */
function quietWalletConnect(projectId: string) {
  // AppKit keeps features set before it starts; its analytics are on unless switched off here.
  OptionsController.setFeatures({ analytics: false });
  const make = walletConnect({ projectId, showQrModal: true, telemetryEnabled: false });
  return createConnector((config) => {
    const connector = make(config);
    const setup = connector.setup;
    return Object.assign(connector, {
      async setup() {
        if (usedWalletConnectLast()) await setup?.call(connector);
      },
    });
  });
}

export const wagmiConfig: Config = createConfig({
  chains: chainList,
  connectors: [injected(), ...(wcProjectId ? [quietWalletConnect(wcProjectId)] : [])],
  transports: Object.fromEntries(chainList.map((c) => [c.id, http(c.rpcUrls.default.http[0])])),
});

/** The connectors to restore a session from. WalletConnect only when it was the last one used. */
export const reconnectable = () => wagmiConfig.connectors.filter((c) => c.id !== "walletConnect" || usedWalletConnectLast());
