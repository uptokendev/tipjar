/**
 * Checks wallet ownership signatures.
 *
 * EVM: a key signature (EOA) is checked offline and counts on every EVM chain, because
 * the same key controls the address everywhere. Anything else is treated as a
 * smart-contract wallet (e.g. a Safe) and checked with ERC-1271 on EACH chain the jar
 * lists: a contract wallet only exists where it was deployed, and the same address on
 * another chain may belong to someone else. One failing chain refuses the proof.
 *
 * Solana: ed25519 over the exact message bytes.
 */

import { ed25519 } from "@noble/curves/ed25519";
import { networkInfo, parseSolanaAddress, rpcUrl, type EvmChainKey, type Network } from "@tipjar/core";
import { createPublicClient, getAddress, http, isHex, recoverMessageAddress, type Hex, type PublicClient } from "viem";

export class ProofError extends Error {}

export interface EvmVerifier {
  /** True if `address` accepts `signature` for `message` on `chain` (ERC-1271 / ERC-6492). */
  verifyOnChain(chain: EvmChainKey, address: `0x${string}`, message: string, signature: Hex): Promise<boolean>;
}

export function rpcEvmVerifier(network: Network, overrides: Partial<Record<EvmChainKey, string>> = {}): EvmVerifier {
  const clients = new Map<EvmChainKey, PublicClient>();
  const clientFor = (chain: EvmChainKey) => {
    let c = clients.get(chain);
    if (!c) {
      c = createPublicClient({ transport: http(rpcUrl(chain, network, overrides), { timeout: 15_000 }) });
      clients.set(chain, c);
    }
    return c;
  };
  return {
    async verifyOnChain(chain, address, message, signature) {
      try {
        return await clientFor(chain).verifyMessage({ address, message, signature });
      } catch {
        return false;
      }
    },
  };
}

export interface EvmProofResult {
  method: "eoa" | "erc1271";
  /** Chains where an ERC-1271 check passed. Empty for eoa (valid everywhere). */
  verifiedChains: EvmChainKey[];
}

export async function verifyEvmProof(args: {
  address: string;
  message: string;
  signature: string;
  chains: EvmChainKey[];
  network: Network;
  verifier: EvmVerifier;
}): Promise<EvmProofResult> {
  const { message, chains, verifier, network } = args;
  if (!isHex(args.signature) || args.signature.length < 4) throw new ProofError("The EVM signature is not valid hex");
  const signature = args.signature as Hex;
  const address = getAddress(args.address);

  try {
    const signer = await recoverMessageAddress({ message, signature });
    if (signer === address) return { method: "eoa", verifiedChains: [] };
  } catch {
    // Not a plain 65-byte key signature: may still be a contract wallet signature.
  }

  if (chains.length === 0) throw new ProofError("The signature does not match this wallet");
  const results = await Promise.all(chains.map((c) => verifier.verifyOnChain(c, address, message, signature)));
  const passed = chains.filter((_, i) => results[i]);
  if (passed.length === chains.length) return { method: "erc1271", verifiedChains: passed };
  if (passed.length === 0) throw new ProofError("The signature does not match this wallet");
  const failed = chains.filter((_, i) => !results[i]).map((c) => networkInfo(c, network).name);
  throw new ProofError(
    `This is a smart-contract wallet and it could not prove ownership on ${failed.join(", ")}. ` +
      "Remove those networks, or deploy the wallet there first. Tips sent there could be lost.",
  );
}

export function verifySolanaProof(args: { address: string; message: string; signature: string }): void {
  const key = parseSolanaAddress(args.address);
  let sig: Uint8Array;
  try {
    sig = Uint8Array.from(Buffer.from(args.signature, "base64"));
  } catch {
    throw new ProofError("The Solana signature is not valid base64");
  }
  if (sig.length !== 64) throw new ProofError("The Solana signature has the wrong length");
  // Small-order public keys verify against any message under lenient (ZIP-215) rules,
  // and nobody can spend from them. Refuse them, and verify with strict RFC 8032 rules.
  let ok = false;
  try {
    if (ed25519.ExtendedPoint.fromHex(key.toBytes()).isSmallOrder()) throw new ProofError("That Solana address cannot receive beers");
    ok = ed25519.verify(sig, new TextEncoder().encode(args.message), key.toBytes(), { zip215: false });
  } catch (e) {
    if (e instanceof ProofError) throw e;
    ok = false;
  }
  if (!ok) throw new ProofError("The signature does not match this wallet");
}
