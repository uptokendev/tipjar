/**
 * The whole tip path on a real chain: the API's RPC tip checker against an anvil chain
 * that runs as Base Sepolia (chain id 84532). A tip to the jar is claimed while it is
 * still unmined, then confirmed once the block is in. The allowlisted Base Sepolia USDC
 * address gets a stand-in token contract, so the real allowlist is what gets checked.
 */
import { assetsFor, nativeAsset, centsToUnits, evmTransferTx, findAsset } from "@tipjar/core";
import solc from "solc";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rpcTipChecker } from "../../src/tips.js";
import { evmSigner, jarBody, setup } from "../helpers.js";
import { startAnvil } from "./anvil.js";

// Anvil's second test account (public, local only).
const TIPPER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const usdc = findAsset("base", "testnet", "usdc")!;
const baseSepolia = defineChain({ id: 84532, name: "Base Sepolia (local)", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [] } } });

let chain: Awaited<ReturnType<typeof startAnvil>>;
let s: Awaited<ReturnType<typeof setup>>;
let pub: ReturnType<typeof createPublicClient>;
let wallet: ReturnType<typeof createWalletClient>;
const owner = evmSigner();
const rpc = (method: string, params: unknown[] = []) =>
  fetch(chain.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());

beforeAll(async () => {
  chain = await startAnvil(18745, 84532);
  pub = createPublicClient({ chain: baseSepolia, transport: http(chain.url) });
  wallet = createWalletClient({ chain: baseSepolia, transport: http(chain.url) });
  // Stand-in for USDC at its real Base Sepolia address: transfer() succeeds and emits nothing.
  const out = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources: { "T.sol": { content: "// SPDX-License-Identifier: MIT\npragma solidity 0.8.28;\ncontract T { function transfer(address, uint256) external pure returns (bool) { return true; } }" } },
        settings: { outputSelection: { "*": { "*": ["evm.deployedBytecode.object"] } } },
      }),
    ),
  );
  await rpc("anvil_setCode", [usdc.kind === "erc20" ? usdc.address : "", `0x${out.contracts["T.sol"].T.evm.deployedBytecode.object}`]);

  s = await setup({ checker: rpcTipChecker("testnet", { base: chain.url }), start: new Date() });
  const jar = jarBody("local-jar", owner.address, undefined, ["base"]);
  const res = await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(owner, "create", jar)] });
  expect(res.status).toBe(201);
}, 240_000);

afterAll(async () => {
  await s?.close();
  await chain?.stop();
});

async function send(asset: Parameters<typeof evmTransferTx>[0]["asset"], amount: bigint): Promise<Hex> {
  const tx = evmTransferTx({ chainId: 84532, asset, recipient: owner.address, amount, from: TIPPER.address });
  return wallet.sendTransaction({ account: TIPPER, chain: baseSepolia, to: tx.to, value: tx.value, data: tx.data === "0x" ? undefined : tx.data, gas: 100_000n });
}

describe("tips on a local Base Sepolia", () => {
  it("a USDC tip claimed before it is mined is confirmed after, with its message", async () => {
    await rpc("evm_setAutomine", [false]);
    const hash = await send(usdc, 5_000_000n);
    const first = await s.call("POST", "/api/tips", { slug: "local-jar", chain: "base", tx: hash, name: "Ana", message: "Thanks" });
    expect(first.body.status).toBe("pending");
    await rpc("evm_mine");
    await rpc("evm_setAutomine", [true]);
    s.clock.advance(5_000);
    const again = await s.call("POST", "/api/tips", { slug: "local-jar", chain: "base", tx: hash });
    expect(again.body).toMatchObject({ status: "confirmed", tip: { usdCents: 500, symbol: "USDC", name: "Ana", message: "Thanks", from: TIPPER.address } });
  });

  it("an ETH tip is priced, a tip to someone else is refused", async () => {
    const eth = nativeAsset("base");
    const amount = centsToUnits(300n, eth, { price: s.price.ETH!, expo: -8, publishTime: 0 });
    const hash = await send(eth, amount);
    await pub.waitForTransactionReceipt({ hash, pollingInterval: 200 });
    expect((await s.call("POST", "/api/tips", { slug: "local-jar", chain: "base", tx: hash })).body).toMatchObject({ status: "confirmed", tip: { usdCents: 300 } });

    const other = evmTransferTx({ chainId: 84532, asset: usdc, recipient: "0x3333333333333333333333333333333333333333", amount: 5_000_000n });
    const h2 = await wallet.sendTransaction({ account: TIPPER, chain: baseSepolia, to: other.to, data: other.data, gas: 100_000n });
    await pub.waitForTransactionReceipt({ hash: h2, pollingInterval: 200 });
    expect((await s.call("POST", "/api/tips", { slug: "local-jar", chain: "base", tx: h2 })).body).toMatchObject({ status: "rejected", reason: "This transaction is not a beer for this jar" });

    const feed = (await s.call("GET", "/api/jars/local-jar/tips")).body;
    expect(feed.total).toEqual({ usdCents: 800, count: 2 });
    expect(assetsFor("base", "testnet").map((a) => a.id)).toEqual(["usdc", "native"]);
  });
});
