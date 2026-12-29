/**
 * Proves every EVM tip type on a local anvil chain: a standard ERC-20, a USDT-style
 * token whose transfer returns nothing, and the native coin. Transactions are built by
 * the core and sent raw, the way the jar page sends them.
 */
import solc from "solc";
import { createPublicClient, createWalletClient, encodeFunctionData, getAddress, http, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkEvmTip, evmTransferTx, nativeAsset, type Asset } from "../../src/index.js";
import { startAnvil, type LocalChain } from "./procs.js";

// Anvil's well-known first test account. Public, local only.
const TIPPER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const RECIPIENT = "0x1234567890123456789012345678901234567890" as Address;

const SOURCE = `
// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;
contract StdToken {
  mapping(address => uint256) public balanceOf;
  uint8 public decimals = 6;
  constructor() { balanceOf[msg.sender] = 1e15; }
  function transfer(address to, uint256 amount) external returns (bool) {
    require(balanceOf[msg.sender] >= amount, "balance");
    balanceOf[msg.sender] -= amount; balanceOf[to] += amount; return true;
  }
}
// A token with the standard Transfer event, plus helpers that act like a smart wallet or
// router (tokens arrive from a contract, not from tx.from) and like a flash loan (in and
// straight back out in one transaction).
contract EventToken {
  event Transfer(address indexed from, address indexed to, uint256 value);
  mapping(address => uint256) public balanceOf;
  uint8 public decimals = 6;
  constructor() { balanceOf[msg.sender] = 1e15; }
  function transfer(address to, uint256 amount) external returns (bool) {
    require(balanceOf[msg.sender] >= amount, "balance");
    balanceOf[msg.sender] -= amount; balanceOf[to] += amount; emit Transfer(msg.sender, to, amount); return true;
  }
  function roundTrip(address jar, uint256 amount) external {
    balanceOf[msg.sender] -= amount; balanceOf[jar] += amount; emit Transfer(msg.sender, jar, amount);
    balanceOf[jar] -= amount; balanceOf[msg.sender] += amount; emit Transfer(jar, msg.sender, amount);
  }
}
contract Forwarder {
  function tip(address token, address jar, uint256 amount) external {
    (bool ok, ) = token.call(abi.encodeWithSignature("transfer(address,uint256)", jar, amount));
    require(ok, "transfer");
  }
}
// Like USDT on Ethereum: transfer returns nothing.
contract NoReturnToken {
  mapping(address => uint256) public balanceOf;
  uint8 public decimals = 6;
  constructor() { balanceOf[msg.sender] = 1e15; }
  function transfer(address to, uint256 amount) external {
    require(balanceOf[msg.sender] >= amount, "balance");
    balanceOf[msg.sender] -= amount; balanceOf[to] += amount;
  }
}`;

const BALANCE_ABI = parseAbi(["function balanceOf(address) view returns (uint256)"]);

let chain: LocalChain;
let pub: ReturnType<typeof createPublicClient>;
let wallet: ReturnType<typeof createWalletClient>;
const tokens: Record<string, Extract<Asset, { kind: "erc20" }>> = {};
let forwarder: Address;

function compile(): Record<string, Hex> {
  const out = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources: { "T.sol": { content: SOURCE } },
        settings: { outputSelection: { "*": { "*": ["evm.bytecode.object"] } } },
      }),
    ),
  );
  const errors = (out.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e: { formattedMessage: string }) => e.formattedMessage).join("\n"));
  return Object.fromEntries(Object.entries(out.contracts["T.sol"]).map(([n, c]) => [n, `0x${(c as any).evm.bytecode.object}` as Hex]));
}

async function sendTip(asset: Asset, amount: bigint, recipient: string = RECIPIENT) {
  const tx = evmTransferTx({ chainId: 31337, asset, recipient, amount, from: TIPPER.address });
  const hash = await wallet.sendTransaction({ account: TIPPER, chain: foundry, to: tx.to, value: tx.value, data: tx.data });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  expect(receipt.status).toBe("success");
  return { tx, receipt };
}

beforeAll(async () => {
  chain = await startAnvil();
  pub = createPublicClient({ chain: foundry, transport: http(chain.url) });
  wallet = createWalletClient({ chain: foundry, transport: http(chain.url) });
  const bytecode = compile();
  for (const name of ["StdToken", "NoReturnToken", "EventToken"]) {
    const hash = await wallet.deployContract({ account: TIPPER, chain: foundry, abi: [], bytecode: bytecode[name]! });
    const { contractAddress } = await pub.waitForTransactionReceipt({ hash });
    tokens[name] = { id: "usdc", kind: "erc20", symbol: name, decimals: 6, address: contractAddress!, usdPegged: true };
  }
  const fwdHash = await wallet.deployContract({ account: TIPPER, chain: foundry, abi: [], bytecode: bytecode.Forwarder! });
  forwarder = (await pub.waitForTransactionReceipt({ hash: fwdHash })).contractAddress!;
}, 120_000);

afterAll(async () => {
  await chain?.stop();
});

describe("EVM tips on a local anvil chain", () => {
  it("native coin: recipient gets exactly the amount, one plain transfer", async () => {
    const before = await pub.getBalance({ address: RECIPIENT });
    const { tx, receipt } = await sendTip(nativeAsset("ethereum"), 123_456_789n);
    expect((await pub.getBalance({ address: RECIPIENT })) - before).toBe(123_456_789n);
    expect(tx.data).toBe("0x");
    expect(receipt.gasUsed).toBe(21_000n);
  });

  it("standard ERC-20: recipient balance goes up by the amount", async () => {
    const t = tokens.StdToken!;
    await sendTip(t, 1_000_000n);
    expect(await pub.readContract({ address: t.address, abi: BALANCE_ABI, functionName: "balanceOf", args: [RECIPIENT] })).toBe(1_000_000n);
  });

  it("USDT-style token without a return value works when sent raw", async () => {
    const t = tokens.NoReturnToken!;
    const { receipt } = await sendTip(t, 5_000_000n);
    expect(receipt.logs).toHaveLength(0); // proves it really is the no-return, no-event token
    expect(await pub.readContract({ address: t.address, abi: BALANCE_ABI, functionName: "balanceOf", args: [RECIPIENT] })).toBe(5_000_000n);
  });

  it("a tip larger than the balance reverts on chain, nothing moves", async () => {
    const t = tokens.StdToken!;
    const tx = evmTransferTx({ chainId: 31337, asset: t, recipient: RECIPIENT, amount: 10n ** 30n });
    await expect(wallet.sendTransaction({ account: TIPPER, chain: foundry, to: tx.to, value: tx.value, data: tx.data })).rejects.toThrow();
  });
});

describe("reading a tip back from chain (what the API records)", () => {
  const OTHER = "0x2222222222222222222222222222222222222222" as Address;
  const accepted = () => [tokens.StdToken!, tokens.NoReturnToken!, tokens.EventToken!, nativeAsset("base")];
  const check = (hash: string, opts: { recipient?: string; assets?: Asset[]; confirmations?: bigint } = {}) =>
    checkEvmTip({ client: pub as never, chain: "base", chainId: 31337, hash, recipient: opts.recipient ?? RECIPIENT, assets: opts.assets ?? accepted(), confirmations: opts.confirmations ?? 1n });
  const mine = (blocks: number) =>
    fetch(chain.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_mine", params: [`0x${blocks.toString(16)}`] }) });

  it("a native tip: confirmed with amount, sender and block time", async () => {
    const { receipt } = await sendTip(nativeAsset("ethereum"), 7_000_000n);
    const r = await check(receipt.transactionHash);
    expect(r).toMatchObject({ status: "confirmed", amount: 7_000_000n, from: TIPPER.address, to: RECIPIENT });
    if (r.status === "confirmed") {
      expect(r.asset.kind).toBe("native");
      expect(r.blockTime!.getTime()).toBeGreaterThan(Date.now() - 600_000);
    }
  });

  it("an ERC-20 tip, and a USDT-style token that emits no event", async () => {
    for (const name of ["StdToken", "NoReturnToken", "EventToken"]) {
      const { receipt } = await sendTip(tokens[name]!, 2_500_000n);
      const r = await check(receipt.transactionHash);
      expect(r, name).toMatchObject({ status: "confirmed", amount: 2_500_000n });
      if (r.status === "confirmed") expect(r.asset.symbol).toBe(name);
    }
  });

  it("refuses a tip to another wallet, an unlisted token, and the jar tipping itself", async () => {
    const toOther = await sendTip(tokens.StdToken!, 1_000_000n, OTHER);
    expect(await check(toOther.receipt.transactionHash)).toMatchObject({ status: "rejected", reason: "This transaction is not a beer for this jar" });
    const unlisted = await sendTip(tokens.StdToken!, 1_000_000n);
    expect(await check(unlisted.receipt.transactionHash, { assets: [nativeAsset("base")] })).toMatchObject({ status: "rejected" });
    const self = await sendTip(nativeAsset("ethereum"), 1_000n, OTHER);
    expect(await check(self.receipt.transactionHash, { recipient: TIPPER.address })).toMatchObject({ status: "rejected", reason: "A wallet cannot buy itself a beer" });
  });

  it("a token with Transfer events, also when it comes through a contract (smart wallet, router)", async () => {
    const t = tokens.EventToken!;
    const direct = await sendTip(t, 3_000_000n);
    expect(await check(direct.receipt.transactionHash)).toMatchObject({ status: "confirmed", amount: 3_000_000n, from: TIPPER.address });
    // Fund the forwarder, then it sends to the jar: tx.to is the forwarder, the sender is the contract.
    await sendTip(t, 5_000_000n, forwarder);
    const data = encodeFunctionData({ abi: parseAbi(["function tip(address,address,uint256)"]), functionName: "tip", args: [t.address, RECIPIENT, 4_000_000n] });
    const hash = await wallet.sendTransaction({ account: TIPPER, chain: foundry, to: forwarder, data });
    await pub.waitForTransactionReceipt({ hash });
    expect(await check(hash)).toMatchObject({ status: "confirmed", amount: 4_000_000n, from: getAddress(forwarder) });
  });

  it("tokens that go in and straight back out in one transaction count for nothing", async () => {
    const t = tokens.EventToken!;
    const data = encodeFunctionData({ abi: parseAbi(["function roundTrip(address,uint256)"]), functionName: "roundTrip", args: [RECIPIENT, 1_000_000_000n] });
    const hash = await wallet.sendTransaction({ account: TIPPER, chain: foundry, to: t.address, data });
    await pub.waitForTransactionReceipt({ hash });
    expect(await check(hash)).toMatchObject({ status: "rejected", reason: "This transaction is not a beer for this jar" });
  });

  it("a reverted transfer is refused", async () => {
    const t = tokens.StdToken!;
    const tx = evmTransferTx({ chainId: 31337, asset: t, recipient: RECIPIENT, amount: 10n ** 30n });
    const hash = await wallet.sendTransaction({ account: TIPPER, chain: foundry, to: tx.to, data: tx.data, gas: 100_000n });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe("reverted");
    expect(await check(hash)).toMatchObject({ status: "rejected", reason: "The transaction failed on chain" });
  });

  it("waits for confirmations, and for unknown hashes", async () => {
    const { receipt } = await sendTip(tokens.StdToken!, 1_000_000n);
    expect(await check(receipt.transactionHash, { confirmations: 3n })).toMatchObject({ status: "pending", reason: "Waiting for confirmations" });
    await mine(2);
    expect(await check(receipt.transactionHash, { confirmations: 3n })).toMatchObject({ status: "confirmed" });
    expect(await check(`0x${"ab".repeat(32)}`)).toMatchObject({ status: "pending", reason: "Not on chain yet" });
  });

  it("a tip on another chain id is refused", async () => {
    const { receipt } = await sendTip(nativeAsset("ethereum"), 1_000n);
    const r = await checkEvmTip({ client: pub as never, chain: "base", chainId: 8453, hash: receipt.transactionHash, recipient: RECIPIENT, assets: accepted(), confirmations: 1n });
    expect(r).toMatchObject({ status: "rejected", reason: "This transaction is on another network" });
  });
});
