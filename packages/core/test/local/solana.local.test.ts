/**
 * Proves every Solana tip type on a local validator: real transactions built by the
 * core, signed by a throwaway key, balances checked on chain.
 */
import {
  createAccount,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkSolanaRecipient,
  nativeAsset,
  SOL_RENT_EXEMPT_MIN_LAMPORTS,
  solanaTransferInstructions,
  toLegacyTransaction,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  type Asset,
} from "../../src/index.js";
import { startSolanaValidator, type LocalChain } from "./procs.js";

let chain: LocalChain;
let conn: Connection;
const tipper = Keypair.generate();
let classic: Extract<Asset, { kind: "spl" }>;
let t22: Extract<Asset, { kind: "spl" }>;

async function sendTip(asset: Asset, to: string, amount: bigint) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = toLegacyTransaction({
    feePayer: tipper.publicKey.toBase58(),
    instructions: solanaTransferInstructions({ asset, from: tipper.publicKey.toBase58(), to, amount }),
    recentBlockhash: blockhash,
    lastValidBlockHeight,
  });
  const sig = await sendAndConfirmTransaction(conn, tx, [tipper], { commitment: "confirmed" });
  return { tx, sig };
}

const tokenBalance = async (owner: PublicKey, mint: PublicKey, programId: PublicKey, offCurve = false) =>
  (await getAccount(conn, getAssociatedTokenAddressSync(mint, owner, offCurve, programId), "confirmed", programId)).amount;

beforeAll(async () => {
  chain = await startSolanaValidator();
  conn = new Connection(chain.url, "confirmed");
  const sig = await conn.requestAirdrop(tipper.publicKey, 100 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");

  for (const [programId, kind] of [[TOKEN_PROGRAM_ID, "spl-token"], [TOKEN_2022_PROGRAM_ID, "token-2022"]] as const) {
    const mint = await createMint(conn, tipper, tipper.publicKey, null, 6, Keypair.generate(), { commitment: "confirmed" }, programId);
    const ata = await getOrCreateAssociatedTokenAccount(conn, tipper, mint, tipper.publicKey, false, "confirmed", { commitment: "confirmed" }, programId);
    await mintTo(conn, tipper, mint, ata.address, tipper, 1_000_000_000n, [], { commitment: "confirmed" }, programId);
    const asset = { id: "usdc", kind: "spl", symbol: "TUSD", decimals: 6, address: mint.toBase58(), tokenProgram: kind, usdPegged: true } as const;
    if (kind === "spl-token") classic = asset;
    else t22 = asset;
  }
}, 180_000);

afterAll(async () => {
  await chain?.stop();
});

describe("Solana tips on a local validator", () => {
  it("SOL to a brand-new wallet: recipient gets exactly the amount", async () => {
    const to = Keypair.generate().publicKey;
    expect((await checkSolanaRecipient(conn, to.toBase58())).exists).toBe(false);
    const amount = 6_666_667n; // $1 at $150
    const { tx } = await sendTip(nativeAsset("solana"), to.toBase58(), amount);
    expect(BigInt(await conn.getBalance(to, "confirmed"))).toBe(amount);
    expect(tx.instructions).toHaveLength(1);
  });

  it("SOL below the rent minimum to a brand-new wallet fails (why the page checks it)", async () => {
    const to = Keypair.generate().publicKey;
    await expect(sendTip(nativeAsset("solana"), to.toBase58(), SOL_RENT_EXEMPT_MIN_LAMPORTS - 1n)).rejects.toThrow();
  });

  it("SPL token to a wallet with no token account: account is created, tipper pays rent", async () => {
    const to = Keypair.generate().publicKey;
    const before = BigInt(await conn.getBalance(tipper.publicKey, "confirmed"));
    const { tx, sig } = await sendTip(classic, to.toBase58(), 1_000_000n);
    const after = BigInt(await conn.getBalance(tipper.publicKey, "confirmed"));
    const fee = BigInt((await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))!.meta!.fee);

    expect(await tokenBalance(to, new PublicKey(classic.address), TOKEN_PROGRAM_ID)).toBe(1_000_000n);
    expect(before - after).toBe(fee + TOKEN_ACCOUNT_RENT_LAMPORTS);
    // Shape: legacy, one signer (the tipper), two instructions, small.
    const msg = tx.compileMessage();
    expect(msg.header.numRequiredSignatures).toBe(1);
    expect(tx.instructions).toHaveLength(2);
    expect(tx.serialize().length).toBeLessThan(500);
  });

  it("SPL token again to the same wallet: idempotent create, no extra rent", async () => {
    const to = Keypair.generate().publicKey;
    await sendTip(classic, to.toBase58(), 1_000_000n);
    const before = BigInt(await conn.getBalance(tipper.publicKey, "confirmed"));
    const { sig } = await sendTip(classic, to.toBase58(), 2_500_000n);
    const after = BigInt(await conn.getBalance(tipper.publicKey, "confirmed"));
    const fee = BigInt((await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))!.meta!.fee);
    expect(before - after).toBe(fee);
    expect(await tokenBalance(to, new PublicKey(classic.address), TOKEN_PROGRAM_ID)).toBe(3_500_000n);
  });

  it("Token-2022 mint works the same way", async () => {
    const to = Keypair.generate().publicKey;
    await sendTip(t22, to.toBase58(), 1_000_000n);
    expect(await tokenBalance(to, new PublicKey(t22.address), TOKEN_2022_PROGRAM_ID)).toBe(1_000_000n);
  });

  it("a multisig vault (PDA, off curve) can receive SPL tips", async () => {
    const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), tipper.publicKey.toBuffer()], new PublicKey("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf"));
    expect(PublicKey.isOnCurve(vault.toBytes())).toBe(false);
    await sendTip(classic, vault.toBase58(), 1_000_000n);
    expect(await tokenBalance(vault, new PublicKey(classic.address), TOKEN_PROGRAM_ID, true)).toBe(1_000_000n);
  });

  it("checkSolanaRecipient refuses a token account and a program", async () => {
    const owner = Keypair.generate();
    const tokenAccount = await createAccount(conn, tipper, new PublicKey(classic.address), owner.publicKey, Keypair.generate(), { commitment: "confirmed" });
    await expect(checkSolanaRecipient(conn, tokenAccount.toBase58())).rejects.toThrow(/token account/);
    await expect(checkSolanaRecipient(conn, classic.address)).rejects.toThrow(/token account/); // a mint, also token-program owned
    await expect(checkSolanaRecipient(conn, TOKEN_PROGRAM_ID.toBase58())).rejects.toThrow(/program/);
    expect(await checkSolanaRecipient(conn, tipper.publicKey.toBase58())).toMatchObject({ exists: true });
  });
});
