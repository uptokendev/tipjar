import { describe, expect, it } from "vitest";
import { missingSolanaWallets, solanaFirst, solanaWalletLabel } from "../src/wallet/names";
import { missingSignatures, type WalletRef } from "../src/approval";

const oldEvm: WalletRef = { kind: "evm", address: "0x4203000000000000000000000000000000006022" };
const newEvm: WalletRef = { kind: "evm", address: "0x4CB68C7e131Ef7855b2ceEe1B99Cc163DFD47810" };
const oldSol: WalletRef = { kind: "solana", address: "4GVJ3kaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
const newSol: WalletRef = { kind: "solana", address: "2AMfzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzTrB" };
const signed = (...w: WalletRef[]) => (x: WalletRef) => w.includes(x);

describe("missingSignatures", () => {
  it("asks for one approval, not one from each current wallet", () => {
    expect(missingSignatures([oldEvm, oldSol], [oldEvm, oldSol], signed())).toEqual(["one wallet on the jar now approves"]);
    expect(missingSignatures([oldEvm, oldSol], [oldEvm, oldSol], signed(oldSol))).toEqual([]);
  });

  it("names each new wallet that has not signed", () => {
    expect(missingSignatures([oldEvm, oldSol], [newEvm, newSol], signed(newEvm, oldEvm))).toEqual(["2AMfzz…zTrB signs (new wallet)"]);
    expect(missingSignatures([oldEvm, oldSol], [newEvm, newSol], signed(newEvm, newSol))).toEqual(["one wallet on the jar now approves"]);
    expect(missingSignatures([oldEvm, oldSol], [newEvm, newSol], signed(newEvm, newSol, oldEvm))).toEqual([]);
  });

  it("allows one wallet to be changed at a time, approved by either current wallet", () => {
    expect(missingSignatures([oldEvm, oldSol], [newEvm, oldSol], signed(newEvm, oldEvm))).toEqual([]);
    expect(missingSignatures([oldEvm, oldSol], [oldEvm, newSol], signed(newSol, oldSol))).toEqual([]);
  });

  it("needs a receiving wallet", () => {
    expect(missingSignatures([oldEvm], [], signed(oldEvm))).toEqual(["a receiving wallet"]);
  });
});

describe("Solana wallet names", () => {
  it("says which account an EVM wallet would give", () => {
    expect(solanaWalletLabel("MetaMask")).toBe("MetaMask (Solana account)");
    expect(solanaWalletLabel("Solflare")).toBe("Solflare");
    expect(solanaWalletLabel("Phantom")).toBe("Phantom");
  });

  it("lists Solana wallets before the Solana accounts of EVM wallets", () => {
    expect(solanaFirst([{ name: "MetaMask" }, { name: "Solflare" }]).map((w) => w.name)).toEqual(["Solflare", "MetaMask"]);
  });

  it("links only the wallets this browser does not have", () => {
    expect(missingSolanaWallets(["MetaMask", "Solflare"]).map((w) => w.name)).toEqual(["Phantom", "Backpack"]);
  });
});
