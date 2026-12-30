/**
 * Wallet ownership proofs: the text a project signs to prove a wallet is theirs.
 *
 * EVM uses Sign-In with Ethereum (EIP-4361) and Solana uses Sign-In with Solana, the
 * same layout. Wallets recognise these formats and check that the domain in the
 * message is the site asking, which stops a copycat site from collecting signatures
 * for ours.
 *
 * The server builds the message, stores it with a single-use nonce, and later verifies
 * the signature against exactly that stored text. Signing is free: no transaction.
 */

import { createSiweMessage } from "viem/siwe";
import { EVM_CHAIN_KEYS, networkInfo, type Network } from "./chains.js";
import type { Jar, JarBurn, JarCoin } from "./jar.js";

export type ProofKind = "evm" | "solana";
export type ProofAction = "create" | "edit" | "hide" | "show" | "remove";
export const PROOF_ACTIONS: readonly ProofAction[] = ["create", "edit", "hide", "show", "remove"];

/** How long a challenge can be signed and used. */
export const PROOF_TTL_SECONDS = 10 * 60;

export interface ProofChallenge {
  kind: ProofKind;
  /** Normalised address (EVM checksummed, Solana base58). */
  address: string;
  action: ProofAction;
  slug: string;
  nonce: string;
  /** Site origin, e.g. https://buymeabeer.xyz */
  origin: string;
  /** EVM chain id shown in the message (any of ours; signatures are checked per chain anyway). */
  evmChainId?: number;
  network: Network;
  /** create/edit: the receiving wallets the jar will have after this action. Named in the message. */
  wallets?: Jar["wallets"];
  /** create/edit: the Buy & burn token the jar will have after this action, if any. Named in the message. */
  burn?: JarBurn;
  /** create/edit: the coin the jar will be for after this action, if it names one. Named in the message. */
  coin?: JarCoin;
  /** hide/show/remove: the tip whose message is hidden, shown again, or that is taken off the jar. */
  tipId?: string;
  issuedAt: Date;
  expiresAt: Date;
}

/**
 * One canonical string for a set of receiving wallets. A signature only counts for a
 * jar whose wallets give exactly this string, so a signature cannot be reused to set
 * other wallets than the ones the signer saw.
 */
export function walletsIntent(wallets: Jar["wallets"], burn?: JarBurn, coin?: JarCoin): string {
  const evm = wallets.evm ? { address: wallets.evm.address, chains: EVM_CHAIN_KEYS.filter((k) => wallets.evm!.chains.includes(k)) } : null;
  // The Buy & burn token is signed like the wallets: tippers' money buys it.
  const b = burn ? { burn: { chain: burn.chain, token: burn.token, tipsOff: !!burn.tipsOff } } : {};
  // So is the coin: it decides whether the jar takes beers.
  const c = coin ? { coin: { chain: coin.chain, token: coin.token } } : {};
  return JSON.stringify({ evm, solana: wallets.solana?.address ?? null, ...b, ...c });
}

/** "Buy & burn: token 0x… on Base (plain tips off)" for the signed message. */
export function describeBurn(burn: JarBurn | undefined, network: Network): string {
  if (!burn) return "No Buy & burn.";
  return `Buy & burn: token ${burn.token} on ${networkInfo(burn.chain, network).name}${burn.tipsOff ? ", plain tips switched off" : ""}.`;
}

/** "EVM 0x... on Base, Ethereum; Solana 9x..." for the signed message. */
export function describeWallets(wallets: Jar["wallets"], network: Network): string {
  const parts: string[] = [];
  if (wallets.evm) {
    const names = EVM_CHAIN_KEYS.filter((k) => wallets.evm!.chains.includes(k)).map((k) => networkInfo(k, network).name);
    parts.push(`EVM ${wallets.evm.address} on ${names.join(", ")}`);
  }
  if (wallets.solana) parts.push(`Solana ${wallets.solana.address}`);
  return parts.join("; ");
}

/**
 * What a signature commits to besides the jar: the wallet set for create/edit, the tip
 * for hide/show. The server stores it with the challenge and refuses any mismatch.
 */
export function proofIntent(action: ProofAction, subject: { wallets?: Jar["wallets"]; burn?: JarBurn; coin?: JarCoin; tipId?: string }): string {
  if (action === "create" || action === "edit") {
    if (!subject.wallets) throw new Error("wallets are required to create or change a jar");
    return walletsIntent(subject.wallets, subject.burn, subject.coin);
  }
  if (!subject.tipId || !/^[0-9]{1,18}$/.test(subject.tipId)) throw new Error("tipId is required to hide, show or remove a tip");
  return `${action}:${subject.tipId}`;
}

export function proofStatement(action: ProofAction, slug: string, subject: { wallets?: Jar["wallets"]; burn?: JarBurn; coin?: JarCoin; tipId?: string }, network: Network): string {
  const free = "This is free and sends no transaction.";
  if (action === "hide" || action === "show" || action === "remove") {
    proofIntent(action, subject);
    const tip = `tip #${subject.tipId}`;
    const what = action === "hide" ? `hide the message of ${tip}` : action === "show" ? `show ${tip} in full again` : `remove ${tip} from the list and the total`;
    return `Prove you own this wallet to ${what} on the tip jar "${slug}". ${free}`;
  }
  const verb = action === "create" ? "create" : "change";
  if (!subject.wallets) throw new Error("wallets are required to create or change a jar");
  const burn = subject.burn ? ` ${describeBurn(subject.burn, network)}` : "";
  const coin = subject.coin ? ` This jar is for the coin: token ${subject.coin.token} on ${networkInfo(subject.coin.chain, network).name}.` : "";
  return `Prove you own this wallet to ${verb} the tip jar "${slug}". Tips will go to: ${describeWallets(subject.wallets, network)}.${burn}${coin} ${free}`;
}

export function buildProofMessage(c: ProofChallenge): string {
  const url = new URL(c.origin);
  const statement = proofStatement(c.action, c.slug, { wallets: c.wallets, burn: c.burn, coin: c.coin, tipId: c.tipId }, c.network);
  if (c.kind === "evm") {
    if (!c.evmChainId) throw new Error("evmChainId is required for an EVM proof");
    return createSiweMessage({
      domain: url.host,
      address: c.address as `0x${string}`,
      statement,
      uri: url.origin,
      version: "1",
      chainId: c.evmChainId,
      nonce: c.nonce,
      issuedAt: c.issuedAt,
      expirationTime: c.expiresAt,
    });
  }
  return [
    `${url.host} wants you to sign in with your Solana account:`,
    c.address,
    "",
    statement,
    "",
    `URI: ${url.origin}`,
    "Version: 1",
    `Chain ID: ${c.network === "mainnet" ? "mainnet" : "devnet"}`,
    `Nonce: ${c.nonce}`,
    `Issued At: ${c.issuedAt.toISOString()}`,
    `Expiration Time: ${c.expiresAt.toISOString()}`,
  ].join("\n");
}

/** Words a jar cannot be called, because the site uses them as paths. */
export const RESERVED_SLUGS = new Set([
  "about", "admin", "api", "app", "assets", "badge", "badges", "beer", "beers", "blog", "dashboard", "default", "docs", "edit",
  "embed", "faq", "help", "home", "jar", "jars", "login", "logos", "logout", "mine", "new", "og", "preview", "privacy",
  "settings", "share", "signin", "signup", "static", "status", "support", "terms", "tip", "tips", "www",
]);

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug.toLowerCase());
}

/** Suggests a slug from a project name: "My Cool Project!" -> "my-cool-project". */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}
