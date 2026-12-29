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
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, SystemProgram } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkSolanaRecipient,
  checkSolanaTip,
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

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

describe("reading a Solana tip back from chain (what the API records)", () => {
  const accepted = () => [classic, t22, nativeAsset("solana")];
  const check = (signature: string, recipient: string, assets: Asset[] = accepted()) => checkSolanaTip({ connection: conn, signature, recipient, assets });

  it("SOL, SPL and Token-2022 tips are confirmed with the exact amount", async () => {
    const jar = Keypair.generate().publicKey.toBase58();
    const sol = await sendTip(nativeAsset("solana"), jar, 5_000_000n);
    expect(await check(sol.sig, jar)).toMatchObject({ status: "confirmed", amount: 5_000_000n, from: tipper.publicKey.toBase58(), to: jar });
    const spl = await sendTip(classic, jar, 1_500_000n);
    const r = await check(spl.sig, jar);
    expect(r).toMatchObject({ status: "confirmed", amount: 1_500_000n });
    if (r.status === "confirmed") expect(r.asset).toBe(classic);
    const t = await sendTip(t22, jar, 2_000_000n);
    const r22 = await check(t.sig, jar);
    expect(r22).toMatchObject({ status: "confirmed", amount: 2_000_000n });
    if (r22.status === "confirmed") {
      expect(r22.asset).toBe(t22);
      expect(r22.blockTime).toBeInstanceOf(Date);
    }
  });

  it("refuses a tip to another wallet and a mint the jar does not take", async () => {
    const jar = Keypair.generate().publicKey.toBase58();
    const other = Keypair.generate().publicKey.toBase58();
    const toOther = await sendTip(classic, other, 1_000_000n);
    expect(await check(toOther.sig, jar)).toMatchObject({ status: "rejected", reason: "This transaction is not a beer for this jar" });
    const spl = await sendTip(classic, jar, 1_000_000n);
    expect(await check(spl.sig, jar, [nativeAsset("solana"), t22])).toMatchObject({ status: "rejected" });
  });

  it("refuses a transaction paying in two coins, and the jar paying itself", async () => {
    const jar = Keypair.generate().publicKey.toBase58();
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const both = toLegacyTransaction({
      feePayer: tipper.publicKey.toBase58(),
      instructions: [
        ...solanaTransferInstructions({ asset: nativeAsset("solana"), from: tipper.publicKey.toBase58(), to: jar, amount: 1_000_000n }),
        ...solanaTransferInstructions({ asset: classic, from: tipper.publicKey.toBase58(), to: jar, amount: 1_000_000n }),
      ],
      recentBlockhash: blockhash,
      lastValidBlockHeight,
    });
    const sig = await sendAndConfirmTransaction(conn, both, [tipper], { commitment: "confirmed" });
    expect(await check(sig, jar)).toMatchObject({ status: "rejected", reason: "This transaction pays the jar in more than one coin" });

    const toSomeone = await sendTip(nativeAsset("solana"), jar, 1_000_000n);
    expect(await check(toSomeone.sig, tipper.publicKey.toBase58())).toMatchObject({ status: "rejected", reason: "A wallet cannot buy itself a beer" });
  });

  it("a transaction the jar wallet signed does not count (money in and straight out)", async () => {
    const jar = Keypair.generate();
    const sig0 = await conn.requestAirdrop(jar.publicKey, LAMPORTS_PER_SOL);
    await conn.confirmTransaction({ signature: sig0, ...(await conn.getLatestBlockhash()) }, "confirmed");
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const tx = toLegacyTransaction({
      feePayer: tipper.publicKey.toBase58(),
      instructions: [
        SystemProgram.transfer({ fromPubkey: tipper.publicKey, toPubkey: jar.publicKey, lamports: 500_000_000 }),
        SystemProgram.transfer({ fromPubkey: jar.publicKey, toPubkey: tipper.publicKey, lamports: 500_000_000 }),
      ],
      recentBlockhash: blockhash,
      lastValidBlockHeight,
    });
    const sig = await sendAndConfirmTransaction(conn, tx, [tipper, jar], { commitment: "confirmed" });
    expect(await check(sig, jar.publicKey.toBase58())).toMatchObject({ status: "rejected", reason: "The jar wallet signed this transaction" });
  });

  it("an unknown signature is still pending", async () => {
    const fake = base58(new Uint8Array(64).fill(7));
    expect(await check(fake, Keypair.generate().publicKey.toBase58())).toMatchObject({ status: "pending" });
  });

  it("two SOL transfers to the jar in one transaction are added up", async () => {
    const jar = Keypair.generate().publicKey;
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const tx = toLegacyTransaction({
      feePayer: tipper.publicKey.toBase58(),
      instructions: [
        SystemProgram.transfer({ fromPubkey: tipper.publicKey, toPubkey: jar, lamports: 1_000_000 }),
        SystemProgram.transfer({ fromPubkey: tipper.publicKey, toPubkey: jar, lamports: 2_000_000 }),
      ],
      recentBlockhash: blockhash,
      lastValidBlockHeight,
    });
    const sig = await sendAndConfirmTransaction(conn, tx, [tipper], { commitment: "confirmed" });
    expect(await check(sig, jar.toBase58())).toMatchObject({ status: "confirmed", amount: 3_000_000n });
  });
});
