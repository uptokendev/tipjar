import { CHAINS, type ChainKey, type EvmChainKey, type Jar, type ProofAction, type ProofKind } from "@tipjar/core";
import type { Queryable } from "./db.js";

export interface JarRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  logo_url: string | null;
  links: Jar["links"] | null;
  evm_address: string | null;
  evm_chains: EvmChainKey[];
  solana_address: string | null;
  created_at: Date;
  updated_at: Date;
  wallets_changed_at: Date | null;
  version: number;
  verify_checked_at?: Date | null;
  burn: Jar["burn"] | null;
  coin: Jar["coin"] | null;
}

export interface ChallengeRow {
  nonce: string;
  kind: ProofKind;
  address: string;
  action: ProofAction;
  slug: string;
  message: string;
  intent: string;
  expires_at: Date;
  used_at: Date | null;
}

export interface PublicJar extends Jar {
  createdAt: string;
  updatedAt: string;
  walletsChangedAt: string | null;
}

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

export function rowToJar(r: JarRow): Jar {
  const links = Object.fromEntries(Object.entries(r.links ?? {}).filter(([, v]) => v));
  return {
    slug: r.slug,
    name: r.name,
    ...(r.description ? { description: r.description } : {}),
    ...(r.logo_url ? { logoUrl: r.logo_url } : {}),
    links,
    wallets: {
      ...(r.evm_address ? { evm: { address: r.evm_address, chains: r.evm_chains } } : {}),
      ...(r.solana_address ? { solana: { address: r.solana_address } } : {}),
    },
    ...(r.burn ? { burn: r.burn } : {}),
    ...(r.coin ? { coin: r.coin } : {}),
  };
}

export function rowToPublicJar(r: JarRow): PublicJar {
  return { ...rowToJar(r), createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!, walletsChangedAt: iso(r.wallets_changed_at) };
}

export async function getJar(q: Queryable, slug: string, forUpdate = false): Promise<JarRow | null> {
  const { rows } = await q.query<JarRow>(`select * from jars where slug = $1${forUpdate ? " for update" : ""}`, [slug]);
  return rows[0] ?? null;
}

export async function getJarById(q: Queryable, id: string): Promise<JarRow | null> {
  const { rows } = await q.query<JarRow>("select * from jars where id = $1", [id]);
  return rows[0] ?? null;
}

/**
 * Jars whose coin (`coin`, else the Buy & burn token) is this one: first those holding one of
 * `owners` as their wallet on the coin's chain, then the jar `xJarId` (approved by the coin's X
 * account), then the rest, each newest first. `token` as parseJarCoin returns it. So newer jars
 * naming the coin cannot push its owner's jar off the list.
 */
export async function jarsByCoin(q: Queryable, chain: ChainKey, token: string, owners: string[] = [], limit = 20, xJarId: string | null = null): Promise<JarRow[]> {
  const evm = CHAINS[chain].kind === "evm";
  const owned = evm
    ? "(evm_address is not null and $1 = any(evm_chains) and lower(evm_address) = any($3::text[]))"
    : "(solana_address is not null and solana_address = any($3::text[]))";
  const { rows } = await q.query<JarRow>(
    `select * from jars where coalesce(coin, burn) ->> 'chain' = $1 and coalesce(coin, burn) ->> 'token' = $2
     order by ${owned} desc, (id = $5::bigint) is true desc, created_at desc, id desc limit $4`,
    [chain, token, evm ? owners.map((a) => a.toLowerCase()) : owners, limit, xJarId],
  );
  return rows;
}

/**
 * Jars with this receiving wallet, newest first. EVM addresses are matched without case,
 * Solana addresses exactly.
 */
export async function jarsByWallet(q: Queryable, kind: ProofKind, address: string, limit = 50): Promise<JarRow[]> {
  // The conditions match the indexes in 011_jar_wallets.sql.
  const where = kind === "evm" ? "evm_address is not null and lower(evm_address) = lower($1)" : "solana_address = $1";
  const { rows } = await q.query<JarRow>(`select * from jars where ${where} order by created_at desc, id desc limit $2`, [address, limit]);
  return rows;
}

const jarColumns = (jar: Jar) => [
  jar.name,
  jar.description ?? null,
  jar.logoUrl ?? null,
  JSON.stringify(jar.links ?? {}),
  jar.wallets.evm?.address ?? null,
  jar.wallets.evm?.chains ?? [],
  jar.wallets.solana?.address ?? null,
  jar.burn ? JSON.stringify(jar.burn) : null,
  jar.coin ? JSON.stringify(jar.coin) : null,
];

export async function insertJar(q: Queryable, jar: Jar, now: Date): Promise<JarRow> {
  const { rows } = await q.query<JarRow>(
    `insert into jars (slug, name, description, logo_url, links, evm_address, evm_chains, solana_address, burn, coin, created_at, updated_at)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7::text[], $8, $9::jsonb, $10::jsonb, $11, $11) returning *`,
    [jar.slug, ...jarColumns(jar), now],
  );
  return rows[0]!;
}

/** Updates the jar if it is still at `version`; returns null if someone changed it meanwhile. */
export async function updateJar(q: Queryable, id: string, version: number, jar: Jar, now: Date, walletsChanged: boolean): Promise<JarRow | null> {
  const { rows } = await q.query<JarRow>(
    `update jars set name = $3, description = $4, logo_url = $5, links = $6::jsonb, evm_address = $7,
       evm_chains = $8::text[], solana_address = $9, burn = $10::jsonb, coin = $11::jsonb, updated_at = $12,
       wallets_changed_at = case when $13 then $12 else wallets_changed_at end,
       version = version + 1
     where id = $1 and version = $2 returning *`,
    [id, version, ...jarColumns(jar), now, walletsChanged],
  );
  return rows[0] ?? null;
}

export async function insertChallenge(q: Queryable, c: Omit<ChallengeRow, "used_at">, now: Date): Promise<void> {
  // Housekeeping: drop unused challenges that expired more than a day ago.
  await q.query("delete from challenges where used_at is null and expires_at < $1", [new Date(now.getTime() - 86_400_000)]);
  await q.query(
    "insert into challenges (nonce, kind, address, action, slug, message, intent, created_at, expires_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    [c.nonce, c.kind, c.address, c.action, c.slug, c.message, c.intent, now, c.expires_at],
  );
}

export async function getChallenges(q: Queryable, nonces: string[], forUpdate = false): Promise<ChallengeRow[]> {
  const { rows } = await q.query<ChallengeRow>(
    `select nonce, kind, address, action, slug, message, intent, expires_at, used_at from challenges where nonce = any($1::text[])${forUpdate ? " for update" : ""}`,
    [nonces],
  );
  return rows;
}

export async function markChallengesUsed(q: Queryable, nonces: string[], now: Date): Promise<void> {
  await q.query("update challenges set used_at = $2 where nonce = any($1::text[])", [nonces, now]);
}

export async function insertProof(
  q: Queryable,
  p: { jarId: string; kind: ProofKind; address: string; action: ProofAction; nonce: string; message: string; signature: string; method: string; verifiedChains: string[] },
  now: Date,
): Promise<void> {
  await q.query(
    `insert into wallet_proofs (jar_id, kind, address, action, nonce, message, signature, method, verified_chains, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10)`,
    [p.jarId, p.kind, p.address, p.action, p.nonce, p.message, p.signature, p.method, p.verifiedChains, now],
  );
}

/** The most recent accepted proof for a wallet of a jar. */
export async function latestProof(q: Queryable, jarId: string, kind: ProofKind, address: string) {
  const { rows } = await q.query<{ method: string; verified_chains: string[] }>(
    "select method, verified_chains from wallet_proofs where jar_id = $1 and kind = $2 and address = $3 order by created_at desc, id desc limit 1",
    [jarId, kind, address],
  );
  return rows[0] ?? null;
}

/** The same picture again is the same row; its day of grace starts over. */
export async function saveLogo(q: Queryable, id: string, png: Buffer, now: Date): Promise<void> {
  await q.query("insert into logos (id, png, created_at) values ($1, $2, $3) on conflict (id) do update set created_at = excluded.created_at", [id, png, now]);
}

export async function getLogo(q: Queryable, id: string): Promise<Buffer | null> {
  const { rows } = await q.query<{ png: Uint8Array }>("select png from logos where id = $1", [id]);
  return rows[0] ? Buffer.from(rows[0].png) : null;
}

/** A jar is being saved with this logo. False: there is no such logo. */
export async function useLogo(q: Queryable, id: string): Promise<boolean> {
  const { rows } = await q.query("update logos set used = true where id = $1 returning id", [id]);
  return rows.length > 0;
}

const UNREFERENCED = "not exists (select 1 from jars where jars.logo_url like '%/logos/' || logos.id || '.png')";

/** A jar stopped using this logo: if no other jar points at it, it may be deleted. */
export async function releaseLogo(q: Queryable, id: string): Promise<void> {
  await q.query(`update logos set used = false where id = $1 and ${UNREFERENCED}`, [id]);
}

/** Deletes logos uploaded over a day ago that no jar uses. */
export async function deleteUnusedLogos(q: Queryable, now: Date): Promise<number> {
  const { rows } = await q.query(`delete from logos where not used and created_at < $1 and ${UNREFERENCED} returning id`, [new Date(now.getTime() - 86_400_000)]);
  return rows.length;
}
