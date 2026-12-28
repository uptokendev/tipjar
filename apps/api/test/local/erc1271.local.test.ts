/**
 * Real ERC-1271 checks on two local chains (Base Sepolia and Sepolia chain ids).
 *
 * A contract wallet only exists where it was deployed. The same address on another
 * chain can hold someone else's contract, so a proof must pass on every chain a jar
 * lists. This deploys an owner wallet on chain A, and on chain B puts an attacker's
 * wallet at the very same address, then checks what the API's verifier accepts.
 */
import solc from "solc";
import { createPublicClient, createWalletClient, defineChain, hashMessage, http, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rpcEvmVerifier, verifyEvmProof } from "../../src/proofs.js";
import { startAnvil } from "./anvil.js";

const SOURCE = `
// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;
contract OwnerWallet {
  address public owner;
  constructor(address o) { owner = o; }
  function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
    if (sig.length != 65) return 0xffffffff;
    bytes32 r; bytes32 s; uint8 v;
    assembly { r := calldataload(sig.offset) s := calldataload(add(sig.offset, 32)) v := byte(0, calldataload(add(sig.offset, 64))) }
    return ecrecover(hash, v, r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
  }
}`;
const ABI = [{ type: "constructor", inputs: [{ name: "o", type: "address" }], stateMutability: "nonpayable" }] as const;

// Anvil's first test account (public, local only) deploys on both chains with nonce 0,
// so the wallet gets the same address on both.
const DEPLOYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const owner = privateKeyToAccount(generatePrivateKey());
const attacker = privateKeyToAccount(generatePrivateKey());
const MESSAGE = "localhost:5173 wants you to sign in with your Ethereum account:\n(test message)";

let chainA: Awaited<ReturnType<typeof startAnvil>>;
let chainB: Awaited<ReturnType<typeof startAnvil>>;
let walletAddress: Address;
let ownerSig: Hex;

function bytecode(): Hex {
  const out = JSON.parse(solc.compile(JSON.stringify({ language: "Solidity", sources: { "W.sol": { content: SOURCE } }, settings: { outputSelection: { "*": { "*": ["evm.bytecode.object"] } } } })));
  return `0x${out.contracts["W.sol"].OwnerWallet.evm.bytecode.object}`;
}

async function deploy(url: string, chainId: number, walletOwner: Address): Promise<Address> {
  const chain = defineChain({ id: chainId, name: `local-${chainId}`, nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [url] } } });
  const wallet = createWalletClient({ chain, transport: http(url) });
  const pub = createPublicClient({ chain, transport: http(url) });
  const hash = await wallet.deployContract({ account: DEPLOYER, abi: ABI, bytecode: bytecode(), args: [walletOwner] });
  return (await pub.waitForTransactionReceipt({ hash })).contractAddress!;
}

beforeAll(async () => {
  chainA = await startAnvil(18645, 84532); // Base Sepolia id
  chainB = await startAnvil(18646, 11155111); // Sepolia id
  walletAddress = await deploy(chainA.url, 84532, owner.address);
  ownerSig = await owner.sign({ hash: hashMessage(MESSAGE) });
}, 120_000);

afterAll(async () => {
  await Promise.all([chainA?.stop(), chainB?.stop()]);
});

const verifier = () => rpcEvmVerifier("testnet", { base: chainA.url, ethereum: chainB.url });

describe("ERC-1271 proofs on real local chains", () => {
  it("passes on the chain where the owner's wallet is deployed", async () => {
    const r = await verifyEvmProof({ address: walletAddress, message: MESSAGE, signature: ownerSig, chains: ["base"], network: "testnet", verifier: verifier() });
    expect(r).toEqual({ method: "erc1271", verifiedChains: ["base"] });
  });

  it("refuses a chain where nothing is deployed at that address", async () => {
    await expect(
      verifyEvmProof({ address: walletAddress, message: MESSAGE, signature: ownerSig, chains: ["base", "ethereum"], network: "testnet", verifier: verifier() }),
    ).rejects.toThrow(/could not prove ownership on Sepolia/);
  });

  it("refuses a chain where an attacker's wallet sits at the same address", async () => {
    const same = await deploy(chainB.url, 11155111, attacker.address);
    expect(same).toBe(walletAddress);
    await expect(
      verifyEvmProof({ address: walletAddress, message: MESSAGE, signature: ownerSig, chains: ["base", "ethereum"], network: "testnet", verifier: verifier() }),
    ).rejects.toThrow(/Sepolia/);
    // ...and the attacker's signature does not pass on chain A either.
    const attackerSig = await attacker.sign({ hash: hashMessage(MESSAGE) });
    await expect(
      verifyEvmProof({ address: walletAddress, message: MESSAGE, signature: attackerSig, chains: ["base", "ethereum"], network: "testnet", verifier: verifier() }),
    ).rejects.toThrow(/Base Sepolia/);
  });

  it("a plain key signature never needs the chain", async () => {
    const sig = await owner.signMessage({ message: MESSAGE });
    const r = await verifyEvmProof({ address: owner.address, message: MESSAGE, signature: sig, chains: ["base", "ethereum"], network: "testnet", verifier: { verifyOnChain: async () => { throw new Error("should not be called"); } } });
    expect(r.method).toBe("eoa");
  });
});
