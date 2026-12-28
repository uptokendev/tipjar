import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  buildSolanaTipInstructions,
  buildSolanaTipTransaction,
  findAsset,
  nativeAsset,
  SolanaTipError,
  solanaTransferInstructions,
} from "../../src/index.js";

const from = Keypair.generate().publicKey.toBase58();
const to = Keypair.generate().publicKey.toBase58();
const usdc = findAsset("solana", "mainnet", "usdc")!;

describe("Solana tip instructions", () => {
  it("SOL: one system transfer", () => {
    const ix = buildSolanaTipInstructions({ network: "mainnet", asset: nativeAsset("solana"), from, to, amount: 5_000n });
    expect(ix).toHaveLength(1);
    expect(ix[0]!.programId.equals(SystemProgram.programId)).toBe(true);
  });

  it("USDC: idempotent ATA create + transferChecked into the recipient's ATA", () => {
    const ix = buildSolanaTipInstructions({ network: "mainnet", asset: usdc, from, to, amount: 1_000_000n });
    expect(ix).toHaveLength(2);
    const [create, transfer] = ix as [typeof ix[0], typeof ix[0]];
    expect(create.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect([...create.data]).toEqual([1]); // 1 = CreateIdempotent
    expect(transfer.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(transfer.data[0]).toBe(12); // 12 = TransferChecked

    const mint = new PublicKey(usdc.kind === "spl" ? usdc.address : "");
    const toAta = getAssociatedTokenAddressSync(mint, new PublicKey(to), true);
    const fromAta = getAssociatedTokenAddressSync(mint, new PublicKey(from));
    expect(transfer.keys.map((k) => k.pubkey.toBase58())).toEqual([fromAta.toBase58(), mint.toBase58(), toAta.toBase58(), from]);
    expect(transfer.keys[3]!.isSigner).toBe(true);
    // amount (u64 LE) then decimals
    expect(transfer.data.readBigUInt64LE(1)).toBe(1_000_000n);
    expect(transfer.data[9]).toBe(6);
  });

  it("allows a multisig vault (off-curve) as recipient", () => {
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("vault")], SystemProgram.programId);
    expect(() => buildSolanaTipInstructions({ network: "mainnet", asset: usdc, from, to: pda.toBase58(), amount: 1n })).not.toThrow();
  });

  it("refuses unlisted mints, self tips, zero, and junk addresses", () => {
    const fake = { ...usdc, address: Keypair.generate().publicKey.toBase58() } as typeof usdc;
    expect(() => buildSolanaTipInstructions({ network: "mainnet", asset: fake, from, to, amount: 1n })).toThrow(/not accepted/);
    expect(() => buildSolanaTipInstructions({ network: "testnet", asset: usdc, from, to, amount: 1n })).toThrow(/not accepted/);
    expect(() => buildSolanaTipInstructions({ network: "mainnet", asset: usdc, from, to: from, amount: 1n })).toThrow(/own wallet/);
    expect(() => buildSolanaTipInstructions({ network: "mainnet", asset: usdc, from, to, amount: 0n })).toThrow(/above zero/);
    expect(() => solanaTransferInstructions({ asset: usdc, from, to: "not-an-address", amount: 1n })).toThrow(SolanaTipError);
    expect(() => solanaTransferInstructions({ asset: usdc, from, to: SystemProgram.programId.toBase58(), amount: 1n })).toThrow(/cannot receive/);
  });

  it("builds a legacy transaction with the tipper as the only signer", () => {
    const tx = buildSolanaTipTransaction({
      network: "mainnet",
      asset: usdc,
      from,
      to,
      amount: 1n,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 1,
    });
    const msg = tx.compileMessage();
    expect(msg.header.numRequiredSignatures).toBe(1);
    expect(msg.accountKeys[0]!.toBase58()).toBe(from);
    expect(msg.version ?? "legacy").toBe("legacy");
  });
});
