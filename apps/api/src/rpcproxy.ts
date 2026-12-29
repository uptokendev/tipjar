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
/** Most accounts in one getMultipleAccounts call: the page asks for a handful. */
export const MAX_ACCOUNTS = 20;
/** Biggest answer passed back. A crafted batch must not make the server buffer megabytes. */
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/** How many calls a request holds, for rate limiting before anything is sent. */
export function rpcCallCount(body: unknown): number {
  return Array.isArray(body) ? Math.max(1, Math.min(body.length, MAX_BATCH + 1)) : 1;
}

async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new RpcProxyError("The answer is too large", 502);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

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
        if (method === "getMultipleAccounts") {
          const keys = (call as { params?: unknown[] }).params?.[0];
          if (!Array.isArray(keys) || keys.length > MAX_ACCOUNTS) throw new RpcProxyError(`Ask for at most ${MAX_ACCOUNTS} accounts`, 400);
        }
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
      // A provider error (429, 5xx) stays an error, so the page's RPC client retries as it should.
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new RpcProxyError(`The network answered ${res.status}`, 502);
      }
      let json: unknown = null;
      try {
        json = JSON.parse(await readCapped(res, MAX_ANSWER_BYTES));
      } catch (e) {
        if (e instanceof RpcProxyError) throw e;
      }
      if (json === null || typeof json !== "object") throw new RpcProxyError(`The network answered ${res.status}`, 502);
      return json;
    },
  };
}
