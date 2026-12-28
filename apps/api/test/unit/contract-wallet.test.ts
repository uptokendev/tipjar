/**
 * Smart-contract wallets (e.g. a Safe): proven per chain. The on-chain check is faked
 * here; test/local proves the real ERC-1271 call on two local chains.
 */
import type { EvmChainKey } from "@tipjar/core";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { evmSigner, jarBody, setup, solanaSigner } from "../helpers.js";

let s: Awaited<ReturnType<typeof setup>>;
afterEach(async () => {
  await s?.close();
});

// Signatures from these keys never recover to the wallet address, so the API must take
// the contract-wallet (ERC-1271) path. Which chains "accept" them is set per test.
const owner = privateKeyToAccount(generatePrivateKey());
const attacker = privateKeyToAccount(generatePrivateKey());
const ownerSig = async (message: string) => (await owner.signMessage({ message })) as Hex;
const attackerSig = async (message: string) => (await attacker.signMessage({ message })) as Hex;

/** Fake chain: the owner's signatures pass on `ownerChains`, the attacker's on `attackerChains`. */
function chainsAccept(ownerChains: EvmChainKey[], attackerChains: EvmChainKey[] = []) {
  return async (chain: EvmChainKey, _address: string, message: string, signature: Hex) =>
    (signature === (await ownerSig(message)) && ownerChains.includes(chain)) || (signature === (await attackerSig(message)) && attackerChains.includes(chain));
}

describe("smart-contract wallet proofs", () => {
  it("passes on every listed chain, or the jar is refused with the failing chains named", async () => {
    s = await setup({ onChain: chainsAccept(["base"]) });
    const wallet = evmSigner();
    const both = jarBody("safe-jar", wallet.address, undefined, ["base", "ethereum"]);
    const p = await s.prove(wallet, "create", both);
    const res = await s.call("POST", "/api/jars", { jar: both, proofs: [{ nonce: p.nonce, signature: await ownerSig(p.message) }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/could not prove ownership on Sepolia/);

    const baseOnly = jarBody("safe-jar", wallet.address, undefined, ["base"]);
    const p2 = await s.prove(wallet, "create", baseOnly);
    const ok = await s.call("POST", "/api/jars", { jar: baseOnly, proofs: [{ nonce: p2.nonce, signature: await ownerSig(p2.message) }] });
    expect(ok.status).toBe(201);
    const row = (await s.db.query<{ method: string; verified_chains: string[] }>("select method, verified_chains from wallet_proofs")).rows[0]!;
    expect(row).toEqual({ method: "erc1271", verified_chains: ["base"] });
  });

  it("adding a chain to a kept contract wallet needs a new proof from it", async () => {
    s = await setup({ onChain: chainsAccept(["base"]) });
    const wallet = evmSigner();
    const sol = solanaSigner();
    const jar = jarBody("safe-jar", wallet.address, sol.address, ["base"]);
    const p1 = await s.prove(wallet, "create", jar);
    expect((await s.call("POST", "/api/jars", { jar, proofs: [{ nonce: p1.nonce, signature: await ownerSig(p1.message) }, await s.prove(sol, "create", jar)] })).status).toBe(201);

    const more = jarBody("safe-jar", wallet.address, sol.address, ["base", "arbitrum"]);
    const res = await s.call("PUT", "/api/jars/safe-jar", { jar: more, proofs: [await s.prove(sol, "edit", more)] });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/not proven on Arbitrum/);
  });

  it("an attacker who controls the same address on ANOTHER chain cannot take over the jar", async () => {
    // The real owner's wallet lives on Base + Ethereum. The attacker can pass ERC-1271 for
    // that address on Robinhood only (e.g. squatted it there).
    s = await setup({ onChain: chainsAccept(["base", "ethereum"], ["robinhood"]) });
    const wallet = evmSigner();
    const sol = solanaSigner();
    const jar = jarBody("acme", wallet.address, sol.address, ["base", "ethereum"]);
    const p1 = await s.prove(wallet, "create", jar);
    expect((await s.call("POST", "/api/jars", { jar, proofs: [{ nonce: p1.nonce, signature: await ownerSig(p1.message) }, await s.prove(sol, "create", jar)] })).status).toBe(201);

    // Attacker: keep the address, list only Robinhood, swap in their own Solana wallet.
    const thiefSol = solanaSigner();
    const evil = jarBody("acme", wallet.address, thiefSol.address, ["robinhood"]);
    const pa = await s.prove(wallet, "edit", evil);
    const res = await s.call("PUT", "/api/jars/acme", { jar: evil, proofs: [{ nonce: pa.nonce, signature: await attackerSig(pa.message) }, await s.prove(thiefSol, "edit", evil)] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/could not prove ownership on (Sepolia|Base Sepolia)/);
    const after = (await s.call("GET", "/api/jars/acme")).body;
    expect(after.wallets).toEqual(jar.wallets);
  });

  it("changing a contract wallet's chains is flagged on the jar like a new wallet", async () => {
    s = await setup({ onChain: chainsAccept(["base", "arbitrum"]) });
    const wallet = evmSigner();
    const jar = jarBody("safe-jar", wallet.address, undefined, ["base"]);
    const p1 = await s.prove(wallet, "create", jar);
    await s.call("POST", "/api/jars", { jar, proofs: [{ nonce: p1.nonce, signature: await ownerSig(p1.message) }] });

    const more = jarBody("safe-jar", wallet.address, undefined, ["base", "arbitrum"]);
    const p2 = await s.prove(wallet, "edit", more);
    const res = await s.call("PUT", "/api/jars/safe-jar", { jar: more, proofs: [{ nonce: p2.nonce, signature: await ownerSig(p2.message) }] });
    expect(res.status).toBe(200);
    expect(res.body.walletsChangedAt).not.toBeNull();
  });

  it("a plain key wallet can add chains freely (same key on every chain), no warning", async () => {
    s = await setup();
    const wallet = evmSigner();
    const sol = solanaSigner();
    const jar = jarBody("key-jar", wallet.address, sol.address, ["base"]);
    await s.call("POST", "/api/jars", { jar, proofs: [await s.prove(wallet, "create", jar), await s.prove(sol, "create", jar)] });
    const more = jarBody("key-jar", wallet.address, sol.address, ["base", "bnb", "robinhood"]);
    const res = await s.call("PUT", "/api/jars/key-jar", { jar: more, proofs: [await s.prove(sol, "edit", more)] });
    expect(res.status).toBe(200);
    expect(res.body.wallets.evm.chains).toEqual(["base", "bnb", "robinhood"]);
    expect(res.body.walletsChangedAt).toBeNull();
  });
});
