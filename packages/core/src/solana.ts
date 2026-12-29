/**
 * Solana tip transactions: one legacy transaction, no lookup table.
 *
 *   SOL        -> SystemProgram.transfer
 *   SPL token  -> create the recipient's token account if missing (idempotent, tipper pays rent)
 *                 + transferChecked
 *
 * Legacy (not v0) on purpose: no address lookup table, the smallest and most
 * readable shape a wallet can show. Phantom on devnet fails on every v0 transaction
 * that uses a lookup table.
 */

import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { findAsset, type Asset } from "./assets.js";
import type { Network } from "./chains.js";

export class SolanaTipError extends Error {}

/**
 * Lamports an empty system account needs to exist (0 bytes of data). A SOL tip to a
 * wallet that does not exist yet must be at least this much, or the transfer fails.
 */
export const SOL_RENT_EXEMPT_MIN_LAMPORTS = 890_880n;

/** Rent for a token account (165 bytes), paid by the tipper when the project has none yet. */
export const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;

export function parseSolanaAddress(input: string): PublicKey {
  let key: PublicKey;
  try {
    key = new PublicKey(input.trim());
  } catch {
    throw new SolanaTipError("That is not a valid Solana address");
  }
  if (key.equals(PublicKey.default) || key.equals(SystemProgram.programId)) {
    throw new SolanaTipError("That address cannot receive beers");
  }
  return key;
}

function programIdFor(asset: Extract<Asset, { kind: "spl" }>): PublicKey {
  return asset.tokenProgram === "token-2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

/** Returns the allowlisted asset for this network, or throws. */
function listedAsset(network: Network, asset: Asset): Asset {
  const listed = findAsset("solana", network, asset.id);
  if (!listed || listed.kind !== asset.kind || ("address" in listed && "address" in asset && listed.address !== asset.address)) {
    throw new SolanaTipError(`${asset.symbol} is not accepted on Solana ${network}`);
  }
  return listed;
}

/**
 * Low-level: transfer instructions for an explicit asset, without the allowlist check.
 * The jar page uses `buildSolanaTipInstructions`; tests use this with local mints.
 */
export function solanaTransferInstructions(args: {
  asset: Asset;
  from: string;
  to: string;
  amount: bigint;
}): TransactionInstruction[] {
  const { asset, amount } = args;
  if (amount <= 0n) throw new SolanaTipError("Amount must be above zero");
  const from = parseSolanaAddress(args.from);
  const to = parseSolanaAddress(args.to);
  if (from.equals(to)) throw new SolanaTipError("You cannot buy your own wallet a beer");

  if (asset.kind === "native") {
    return [SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: amount })];
  }
  if (asset.kind !== "spl") throw new SolanaTipError(`${asset.symbol} is not an SPL token`);

  const mint = new PublicKey(asset.address);
  const programId = programIdFor(asset);
  const fromAta = getAssociatedTokenAddressSync(mint, from, false, programId);
  // Off-curve owners are allowed: a project's wallet may be a multisig vault (a PDA).
  const toAta = getAssociatedTokenAddressSync(mint, to, true, programId);

  return [
    createAssociatedTokenAccountIdempotentInstruction(from, toAta, to, mint, programId),
    createTransferCheckedInstruction(fromAta, mint, toAta, from, amount, asset.decimals, [], programId),
  ];
}

/** The tipper's and the recipient's token accounts for an SPL asset. */
export function solanaTokenAccounts(asset: Extract<Asset, { kind: "spl" }>, from: string, to: string) {
  const mint = new PublicKey(asset.address);
  const programId = programIdFor(asset);
  return {
    from: getAssociatedTokenAddressSync(mint, parseSolanaAddress(from), false, programId),
    to: getAssociatedTokenAddressSync(mint, parseSolanaAddress(to), true, programId),
  };
}

/** Tip instructions for an allowlisted asset on the given network. */
export function buildSolanaTipInstructions(args: {
  network: Network;
  asset: Asset;
  from: string;
  to: string;
  amount: bigint;
}): TransactionInstruction[] {
  return solanaTransferInstructions({ ...args, asset: listedAsset(args.network, args.asset) });
}

/** Wraps instructions in a legacy transaction paid by the tipper. */
export function toLegacyTransaction(args: {
  feePayer: string;
  instructions: TransactionInstruction[];
  recentBlockhash: string;
  lastValidBlockHeight: number;
}): Transaction {
  const tx = new Transaction({
    feePayer: parseSolanaAddress(args.feePayer),
    blockhash: args.recentBlockhash,
    lastValidBlockHeight: args.lastValidBlockHeight,
  });
  tx.add(...args.instructions);
  return tx;
}

/** The full tip transaction for an allowlisted asset, ready for the wallet to sign. */
export function buildSolanaTipTransaction(args: {
  network: Network;
  asset: Asset;
  from: string;
  to: string;
  amount: bigint;
  recentBlockhash: string;
  lastValidBlockHeight: number;
}): Transaction {
  return toLegacyTransaction({
    feePayer: args.from,
    instructions: buildSolanaTipInstructions(args),
    recentBlockhash: args.recentBlockhash,
    lastValidBlockHeight: args.lastValidBlockHeight,
  });
}

/**
 * Reads the recipient from chain and refuses addresses that would lose the tip:
 * a token account or mint (owned by a token program) or a program.
 * Returns whether the account exists, which matters for the SOL rent minimum.
 */
export async function checkSolanaRecipient(
  connection: Connection,
  to: string,
): Promise<{ exists: boolean; lamports: bigint }> {
  const key = parseSolanaAddress(to);
  const info = await connection.getAccountInfo(key, "confirmed");
  if (!info) return { exists: false, lamports: 0n };
  if (info.executable) throw new SolanaTipError("The recipient is a program, not a wallet");
  if (info.owner.equals(TOKEN_PROGRAM_ID) || info.owner.equals(TOKEN_2022_PROGRAM_ID)) {
    throw new SolanaTipError("The recipient is a token account, not a wallet");
  }
  return { exists: true, lamports: BigInt(info.lamports) };
}
