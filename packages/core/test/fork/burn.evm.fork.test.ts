/**
 * Buy & burn on EVM against REAL KyberSwap routes, executed on local anvil forks of Base
 * and BNB Chain mainnet. Nothing is sent to a real network: mainnet is only read by anvil.
 *
 *   npm run test:fork -w @tipjar/core
 *
 * RPCs can be swapped with BASE_FORK_RPC / BNB_FORK_RPC (public endpoints, no keys).
 */
import { createPublicClient, createWalletClient, decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, http, type Hex, type PublicClient } from "viem";
import { afterAll, describe, expect, it } from "vitest";
import { buildEvmBurn, checkEvmBurn, checkKyberBurnCall, DEAD_ADDRESS, evmBurnSuffix, KYBER_ABI, nativeAsset, type EvmBurnQuote, type EvmChainKey } from "../../src/index.js";
import { startAnvilFork, type LocalChain } from "./forkProcs.js";

/** anvil dev account 0 (unlocked on every anvil, signs via eth_sendTransaction). */
const SLUG = "fork-test";
const SENDER = getAddress("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");

interface Case {
  name: string;
  chain: EvmChainKey;
  chainId: number;
  rpc: string;
  port: number;
  token: `0x${string}`;
  amountIn: bigint;
}

const CASES: Case[] = [
  {
    name: "Base (DEGEN)",
    chain: "base",
    chainId: 8453,
    rpc: process.env.BASE_FORK_RPC || "https://base-rpc.publicnode.com",
    port: 18951,
    token: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed",
    amountIn: 1_000_000_000_000_000n, // 0.001 ETH
  },
  {
    name: "BNB Chain (CAKE)",
    chain: "bnb",
    chainId: 56,
    rpc: process.env.BNB_FORK_RPC || "https://bsc-rpc.publicnode.com",
    port: 18952,
    token: "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82",
    amountIn: 3_000_000_000_000_000n, // 0.003 BNB
  },
];

const running: LocalChain[] = [];
afterAll(async () => {
  for (const c of running.splice(0)) await c.stop();
});

const balanceOf = (client: PublicClient, token: `0x${string}`, who: `0x${string}`) =>
  client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });

interface Attempt {
  fork: LocalChain;
  client: PublicClient;
  forkBlock: bigint;
  quote: EvmBurnQuote;
  hash: Hex;
  status: "success" | "reverted";
  deadBefore: bigint;
  deadAfter: bigint;
  senderBefore: bigint;
  senderAfter: bigint;
  gasUsed: bigint;
}

async function attempt(c: Case): Promise<Attempt> {
  const fork = await startAnvilFork({ forkUrl: c.rpc, port: c.port, chainId: c.chainId });
  running.push(fork);
  const client = createPublicClient({ transport: http(fork.url, { timeout: 120_000 }) }) as PublicClient;
  const wallet = createWalletClient({ account: SENDER, transport: http(fork.url, { timeout: 120_000 }) });
  const forkBlock = await client.getBlockNumber();
  // The real KyberSwap API, built against live mainnet state; the fork is at the latest block.
  const quote = await buildEvmBurn({ chain: c.chain, token: c.token, amountIn: c.amountIn, sender: SENDER, slug: SLUG });
  const [deadBefore, senderBefore] = await Promise.all([balanceOf(client, c.token, DEAD_ADDRESS), balanceOf(client, c.token, SENDER)]);
  const hash = await wallet.sendTransaction({ chain: null, to: quote.tx.to, data: quote.tx.data, value: quote.tx.value, gas: 3_000_000n });
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
  const [deadAfter, senderAfter] = await Promise.all([balanceOf(client, c.token, DEAD_ADDRESS), balanceOf(client, c.token, SENDER)]);
  return { fork, client, forkBlock, quote, hash, status: receipt.status, deadBefore, deadAfter, senderBefore, senderAfter, gasUsed: receipt.gasUsed };
}

for (const c of CASES) {
  describe(`Buy & burn on a ${c.name} fork`, () => {
    it("KyberSwap's real route pays the token to 0x…dEaD and checkEvmBurn reads it back", async () => {
      let a = await attempt(c);
      if (a.status !== "success") {
        console.log(`[${c.name}] attempt 1 reverted at fork block ${a.forkBlock} (tx ${a.hash}); re-forking once`);
        await a.fork.stop();
        a = await attempt(c);
      }
      const received = a.deadAfter - a.deadBefore;
      console.log(
        `[${c.name}] fork block ${a.forkBlock}, amountIn ${c.amountIn}, quoted ${a.quote.amountOut}, minOut ${a.quote.minOut}, ` +
          `received at dEaD ${received} (+${(Number(((received - a.quote.minOut) * 1_000_000n) / a.quote.minOut) / 10_000).toFixed(4)}% over min), ` +
          `price impact ${a.quote.priceImpactBps} bps, gas ${a.gasUsed}, tx ${a.hash}`,
      );
      expect(a.status).toBe("success");
      expect(a.quote.tx.value).toBe(c.amountIn);
      expect(received).toBeGreaterThanOrEqual(a.quote.minOut);
      expect(a.senderAfter).toBe(a.senderBefore);

      const check = await checkEvmBurn({ client: a.client, chain: c.chain, chainId: c.chainId, hash: a.hash, token: c.token, slug: SLUG, native: nativeAsset(c.chain), confirmations: 1n });
      expect(check.status).toBe("confirmed");
      if (check.status !== "confirmed") return;
      expect(check.amount).toBe(c.amountIn);
      expect(check.burned).toBeGreaterThanOrEqual(a.quote.minOut);
      expect(check.burned).toBe(received);
      expect(check.from).toBe(SENDER);
      expect(check.asset).toEqual(nativeAsset(c.chain));

      // The router ran with the jar's tag after its call; another jar cannot record it.
      expect(a.quote.tx.data.endsWith(evmBurnSuffix(SLUG).slice(2))).toBe(true);
      const other = await checkEvmBurn({ client: a.client, chain: c.chain, chainId: c.chainId, hash: a.hash, token: c.token, slug: "someone-else", native: nativeAsset(c.chain), confirmations: 1n });
      expect(other).toMatchObject({ status: "rejected", reason: "This Buy & burn was made for another jar" });

      // The same real calldata with the receiver swapped must be refused.
      const call = a.quote.tx.data.slice(0, a.quote.tx.data.length - (evmBurnSuffix(SLUG).length - 2)) as Hex;
      const decoded = decodeFunctionData({ abi: KYBER_ABI, data: call });
      const exec = decoded.args[0] as { desc: Record<string, unknown> } & Record<string, unknown>;
      const tampered = encodeFunctionData({ abi: KYBER_ABI, functionName: "swap", args: [{ ...exec, desc: { ...exec.desc, dstReceiver: SENDER } }] as never });
      expect(checkKyberBurnCall({ ...a.quote.tx, data: call, token: c.token, amountIn: c.amountIn })).toBe(a.quote.minOut);
      expect(() => checkKyberBurnCall({ ...a.quote.tx, data: tampered, token: c.token, amountIn: c.amountIn })).toThrow(/receiver/);
      // ...and the original calldata against another token, or with another value.
      expect(() => checkKyberBurnCall({ ...a.quote.tx, data: call, token: DEAD_ADDRESS, amountIn: c.amountIn })).toThrow(/tokens/);
      expect(() => checkKyberBurnCall({ ...a.quote.tx, data: call, value: c.amountIn + 1n, token: c.token, amountIn: c.amountIn })).toThrow(/value/);
    });
  });
}
