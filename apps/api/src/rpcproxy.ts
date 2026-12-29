/**
 * RPC for the browser. The page reads balances, estimates gas, simulates and confirms
 * transactions; on mainnet those calls go through here to the instance's own RPC providers,
 * so their keys never ship in the web bundle. Only the read and send methods the page and the
 * wallets use are passed on, and each IP is rate limited (in app.ts).
 */

import { CHAINS, isChainKey, rpcUrl, type ChainKey, type Network } from "@tipjar/core";

const EVM_METHODS = new Set([
  "eth_chainId",
  "net_version",
  "eth_blockNumber",
  "eth_getBalance",
  "eth_call",
  "eth_estimateGas",
  "eth_getCode",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getTransactionCount",
  "eth_sendRawTransaction",
]);

const SOLANA_METHODS = new Set([
  "getAccountInfo",
  "getMultipleAccounts",
  "getBalance",
  "getTokenAccountBalance",
  "getLatestBlockhash",
  "isBlockhashValid",
  "getBlockHeight",
  "getSlot",
  "getEpochInfo",
  "getGenesisHash",
  "getMinimumBalanceForRentExemption",
  "getFeeForMessage",
  "getRecentPrioritizationFees",
  "simulateTransaction",
  "sendTransaction",
  "getSignatureStatuses",
  "getTransaction",
]);

/** Most calls in one JSON-RPC batch. */
export const MAX_BATCH = 10;

export class RpcProxyError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 502,
  ) {
    super(message);
  }
}

export interface RpcProxy {
  /** Passes one JSON-RPC request (or a small batch) on to the chain's RPC; returns its JSON answer. */
  forward(chain: string, body: unknown): Promise<unknown>;
}

export function createRpcProxy(deps: { network: Network; overrides: Partial<Record<ChainKey, string>>; fetch?: typeof fetch }): RpcProxy {
  const f = deps.fetch ?? fetch;
  return {
    async forward(chain, body) {
      if (!isChainKey(chain)) throw new RpcProxyError("Unknown network", 404);
      const allowed = CHAINS[chain].kind === "solana" ? SOLANA_METHODS : EVM_METHODS;
      const calls = Array.isArray(body) ? body : [body];
      if (calls.length === 0 || calls.length > MAX_BATCH) throw new RpcProxyError(`Send 1 to ${MAX_BATCH} calls`, 400);
      for (const call of calls) {
        const method = (call as { method?: unknown } | null)?.method;
        if ((call as { jsonrpc?: unknown } | null)?.jsonrpc !== "2.0" || typeof method !== "string") throw new RpcProxyError("Not a JSON-RPC 2.0 request", 400);
        if (!allowed.has(method)) throw new RpcProxyError(`Method ${method} is not available here`, 400);
      }
      let res: Response;
      try {
        res = await f(rpcUrl(chain, deps.network, deps.overrides), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new RpcProxyError("The network did not answer", 502);
      }
      const json = await res.json().catch(() => null);
      if (json === null) throw new RpcProxyError(`The network answered ${res.status}`, 502);
      return json;
    },
  };
}
