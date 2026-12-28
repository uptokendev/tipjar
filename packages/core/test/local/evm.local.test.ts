/**
 * Proves every EVM tip type on a local anvil chain: a standard ERC-20, a USDT-style
 * token whose transfer returns nothing, and the native coin. Transactions are built by
 * the core and sent raw, the way the jar page sends them.
 */
import solc from "solc";
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evmTransferTx, nativeAsset, type Asset } from "../../src/index.js";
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
  for (const name of ["StdToken", "NoReturnToken"]) {
    const hash = await wallet.deployContract({ account: TIPPER, chain: foundry, abi: [], bytecode: bytecode[name]! });
    const { contractAddress } = await pub.waitForTransactionReceipt({ hash });
    tokens[name] = { id: "usdc", kind: "erc20", symbol: name, decimals: 6, address: contractAddress!, usdPegged: true };
  }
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
