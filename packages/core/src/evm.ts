/**
 * EVM tip transactions: one plain transfer, nothing else.
 *
 *   native coin -> { to: recipient, value: amount, data: 0x }
 *   ERC-20      -> { to: token, value: 0, data: transfer(recipient, amount) }
 *
 * No approvals, no contracts of ours, no multicall. The wallet signs and sends it.
 *
 * Send the result with a raw `sendTransaction`, not a typed `writeContract`: USDT on
 * Ethereum returns no bool from `transfer`, and libraries that decode the return
 * value fail on it before the transaction is even sent.
 */

import { encodeFunctionData, getAddress, isAddress, type Address, type Hex } from "viem";
import { findAsset, type Asset } from "./assets.js";
import { CHAINS, networkInfo, type EvmChainKey, type Network } from "./chains.js";

export const ERC20_TRANSFER_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

/** Addresses a tip must never go to. */
const BLOCKED_RECIPIENTS = new Set(
  [
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dEaD",
  ].map((a) => a.toLowerCase()),
);

export class EvmTipError extends Error {}

export interface EvmTipTx {
  chainId: number;
  to: Address;
  value: bigint;
  data: Hex;
}

/** Checksums an address, or throws a readable error. */
export function normalizeEvmAddress(input: string): Address {
  const trimmed = input.trim();
  if (!isAddress(trimmed, { strict: false })) throw new EvmTipError("That is not a valid EVM address");
  // Mixed case means the address carries an EIP-55 checksum: it must match, or it was mistyped.
  const body = trimmed.slice(2);
  const mixedCase = body !== body.toLowerCase() && body !== body.toUpperCase();
  if (mixedCase && !isAddress(trimmed, { strict: true })) {
    throw new EvmTipError("That address has a typo (its checksum does not match)");
  }
  const address = getAddress(trimmed);
  if (BLOCKED_RECIPIENTS.has(address.toLowerCase())) throw new EvmTipError("That address burns whatever it receives");
  return address;
}

/**
 * Low-level: the transfer for an explicit asset and chain id, without the allowlist
 * check. The jar page uses `buildEvmTip`; tests use this with local tokens.
 */
export function evmTransferTx(args: {
  chainId: number;
  asset: Asset;
  recipient: string;
  amount: bigint;
  from?: string;
}): EvmTipTx {
  const { chainId, asset, amount } = args;
  if (amount <= 0n) throw new EvmTipError("Amount must be above zero");
  const recipient = normalizeEvmAddress(args.recipient);
  if (args.from && getAddress(args.from) === recipient) throw new EvmTipError("You cannot buy your own wallet a beer");

  if (asset.kind === "native") {
    return { chainId, to: recipient, value: amount, data: "0x" };
  }
  if (asset.kind !== "erc20") throw new EvmTipError(`${asset.symbol} is not an ERC-20 token`);
  const token = getAddress(asset.address);
  if (token === recipient) throw new EvmTipError("The recipient is the token contract itself");
  return {
    chainId,
    to: token,
    value: 0n,
    data: encodeFunctionData({ abi: ERC20_TRANSFER_ABI, functionName: "transfer", args: [recipient, amount] }),
  };
}

/** Tip transaction for an allowlisted asset on the given chain and network. */
export function buildEvmTip(args: {
  chain: EvmChainKey;
  network: Network;
  asset: Asset;
  recipient: string;
  amount: bigint;
  /** The tipper's address, only used to refuse tipping yourself. */
  from?: string;
}): EvmTipTx {
  const { chain, network, asset } = args;
  if (CHAINS[chain]?.kind !== "evm") throw new EvmTipError(`${chain} is not an EVM chain`);
  const chainId = networkInfo(chain, network).chainId;
  if (chainId === undefined) throw new EvmTipError(`No chain id for ${chain} ${network}`);

  // The asset must be the exact allowlisted one for this chain and network.
  const listed = findAsset(chain, network, asset.id);
  if (!listed || listed.kind !== asset.kind || ("address" in listed && "address" in asset && listed.address !== asset.address)) {
    throw new EvmTipError(`${asset.symbol} is not accepted on ${networkInfo(chain, network).name}`);
  }
  return evmTransferTx({ chainId, asset: listed, recipient: args.recipient, amount: args.amount, from: args.from });
}
