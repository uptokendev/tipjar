import { buildEvmTip, formatUnits, type Asset, type EvmChainKey } from "@tipjar/core";
import { erc20Abi, type Hex } from "viem";
import { getAccount, getPublicClient, sendTransaction, switchChain, waitForTransactionReceipt } from "wagmi/actions";
import { NETWORK } from "../config";
import { wagmiConfig } from "../wallet/wagmi";
import { TipCheckError } from "./errors";

export type SendStatus = "checking" | "wallet" | "confirming";

/**
 * Sends one EVM tip: switch network if needed, check balances, one plain transfer,
 * wait for the receipt. Returns the transaction hash.
 */
export async function sendEvmTip(args: {
  chain: EvmChainKey;
  asset: Asset;
  recipient: string;
  amount: bigint;
  onStatus: (s: SendStatus) => void;
  /** Called with the hash as soon as the wallet returns it, before it is mined. */
  onSent?: (hash: Hex) => void;
}): Promise<Hex> {
  const { chain, asset, recipient, amount, onStatus } = args;
  const account = getAccount(wagmiConfig);
  if (!account.address) throw new TipCheckError("Connect a wallet first.");
  onStatus("checking");

  const tx = buildEvmTip({ chain, network: NETWORK, asset, recipient, amount, from: account.address });
  if (account.chainId !== tx.chainId) await switchChain(wagmiConfig, { chainId: tx.chainId });

  const client = getPublicClient(wagmiConfig, { chainId: tx.chainId });
  if (!client) throw new TipCheckError("This network is not available right now.");
  const native = await client.getBalance({ address: account.address });

  if (asset.kind === "erc20") {
    const tokenBal = await client.readContract({ address: asset.address, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
    if (tokenBal < amount) {
      throw new TipCheckError(`This wallet has ${formatUnits(tokenBal, asset.decimals)} ${asset.symbol}. The beer needs ${formatUnits(amount, asset.decimals)}.`);
    }
  } else if (native < amount) {
    throw new TipCheckError(`This wallet has ${formatUnits(native, asset.decimals)} ${asset.symbol}. The beer needs ${formatUnits(amount, asset.decimals)} plus the network fee.`);
  }

  const data = tx.data === "0x" ? undefined : tx.data;
  const gas = await client.estimateGas({ account: account.address, to: tx.to, value: tx.value, data });
  const fees = await client.estimateFeesPerGas().catch(() => undefined);
  const perGas = fees?.maxFeePerGas ?? fees?.gasPrice ?? (await client.getGasPrice());
  const feeCost = gas * perGas;
  if (native < tx.value + feeCost) {
    throw new TipCheckError(`Not enough ${CHAIN_NATIVE(chain)} for the network fee (about ${formatUnits(feeCost, 18)}).`);
  }

  onStatus("wallet");
  const hash = await sendTransaction(wagmiConfig, { account: account.address, chainId: tx.chainId, to: tx.to, value: tx.value, data, gas: (gas * 12n) / 10n });
  args.onSent?.(hash);
  onStatus("confirming");
  const receipt = await waitForTransactionReceipt(wagmiConfig, {
    chainId: tx.chainId,
    hash,
    // The wallet sped it up or replaced it: the tip lands under the new hash.
    onReplaced: (r) => {
      if (r.reason !== "cancelled") args.onSent?.(r.transaction.hash);
    },
  });
  if (receipt.status !== "success") throw new TipCheckError("The transaction failed on chain. Nothing was sent.");
  return hash;
}

const CHAIN_NATIVE = (chain: EvmChainKey) => (chain === "bnb" ? "BNB" : "ETH");
