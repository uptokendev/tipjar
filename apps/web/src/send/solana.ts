import {
  buildSolanaTipTransaction,
  checkSolanaRecipient,
  formatUnits,
  SOL_RENT_EXEMPT_MIN_LAMPORTS,
  solanaTokenAccounts,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  type Asset,
} from "@tipjar/core";
import type { WalletContextState } from "@solana/wallet-adapter-react";
import type { Connection } from "@solana/web3.js";
import { NETWORK } from "../config";
import { TipCheckError } from "./errors";
import { confirmSignature } from "./confirm";
import type { SendStatus } from "./evm";

/** Network fee headroom: 5,000 lamports per signature plus margin. */
const FEE_HEADROOM = 20_000n;

/**
 * Sends one Solana tip: check the recipient and balances, one legacy transaction,
 * wait for confirmation. Returns the signature.
 */
export async function sendSolanaTip(args: {
  connection: Connection;
  wallet: Pick<WalletContextState, "publicKey" | "sendTransaction">;
  asset: Asset;
  recipient: string;
  amount: bigint;
  onStatus: (s: SendStatus) => void;
  /** Called with the signature as soon as the wallet returns it, before it is confirmed. */
  onSent?: (signature: string) => void;
}): Promise<string> {
  const { connection, wallet, asset, recipient, amount, onStatus } = args;
  if (!wallet.publicKey) throw new TipCheckError("Connect a wallet first.");
  const from = wallet.publicKey.toBase58();
  onStatus("checking");

  const rec = await checkSolanaRecipient(connection, recipient);
  const sol = BigInt(await connection.getBalance(wallet.publicKey, "confirmed"));
  const show = (u: bigint) => formatUnits(u, 9);

  if (asset.kind === "native") {
    if (!rec.exists && amount < SOL_RENT_EXEMPT_MIN_LAMPORTS) {
      throw new TipCheckError(`This project wallet is new on Solana, so the first beer paid in SOL must be at least ${show(SOL_RENT_EXEMPT_MIN_LAMPORTS)} SOL. Pick a larger amount or pay with USDC.`);
    }
    if (sol < amount + FEE_HEADROOM) throw new TipCheckError(`This wallet has ${show(sol)} SOL. The beer needs ${show(amount)} SOL plus the network fee.`);
  } else if (asset.kind === "spl") {
    const accounts = solanaTokenAccounts(asset, from, recipient);
    const [fromBal, toAcc] = await Promise.all([
      connection.getTokenAccountBalance(accounts.from, "confirmed").then((r) => BigInt(r.value.amount)).catch(() => 0n),
      connection.getAccountInfo(accounts.to, "confirmed"),
    ]);
    if (fromBal < amount) {
      throw new TipCheckError(`This wallet has ${formatUnits(fromBal, asset.decimals)} ${asset.symbol}. The beer needs ${formatUnits(amount, asset.decimals)}.`);
    }
    const rent = toAcc ? 0n : TOKEN_ACCOUNT_RENT_LAMPORTS;
    if (sol < rent + FEE_HEADROOM) {
      throw new TipCheckError(
        rent
          ? `The project has no ${asset.symbol} account yet. Opening it costs ${show(rent)} SOL, paid once by the first tipper. This wallet has ${show(sol)} SOL.`
          : `This wallet needs a little SOL for the network fee. It has ${show(sol)} SOL.`,
      );
    }
  }

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const tx = buildSolanaTipTransaction({ network: NETWORK, asset, from, to: recipient, amount, recentBlockhash: blockhash, lastValidBlockHeight });

  onStatus("wallet");
  const signature = await wallet.sendTransaction(tx, connection, { preflightCommitment: "confirmed" });
  args.onSent?.(signature);
  onStatus("confirming");
  const res = await confirmSignature(connection, signature, lastValidBlockHeight);
  if (res.err) throw new TipCheckError("The transaction failed on chain. Nothing was sent.");
  return signature;
}

/** True when the project's token account does not exist yet (the tipper pays its rent). */
export async function needsTokenAccount(connection: Connection, asset: Asset, from: string, to: string): Promise<boolean> {
  if (asset.kind !== "spl") return false;
  return !(await connection.getAccountInfo(solanaTokenAccounts(asset, from, to).to, "confirmed"));
}
