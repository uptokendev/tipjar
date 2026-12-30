/**
 * Website and GitHub verification of jars (core jarfile.ts has the file rules).
 *
 * A check reads the file and stores the outcome per jar and kind. The badge shows only
 * while the stored check still fits the jar: same host or repo, same receiving wallets,
 * and the file matched within the last 3 days.
 *
 * - The file is gone or no longer matches: the badge goes at once.
 * - The site cannot be reached (timeout, 5xx, 401/403/408/429, which bot walls also
 *   send): the badge stays, and the check is retried hourly, for up to 3 days after the
 *   last match. A site that is down for an hour does not cost a project its badge.
 * - Every jar with a website or GitHub link is read again daily (verified or not, so a
 *   file put up later is found without a click), and right after any change to the jar.
 * - One read of a file serves every jar that points at it for 25 s, so many jars naming
 *   one site cannot make us hammer it. The Check button reads fresh (it has its own limits:
 *   once per 30 s per jar, 10 per 10 minutes per caller), so a file put up a moment ago counts.
 */

import { CHAINS, jarAddressKey, jarCoin, jarRecipient, matchJarFile, tokenKey, verifySources, type ChainKey, type Jar, type VerifyKind, type VerifySource } from "@tipjar/core";
import type { Db } from "./db.js";
import type { TipGate } from "./tips.js";
import { noOwnerRegistry, type OwnerAnswer, type OwnerRegistry } from "./owners.js";
import { FetchFailure, type FetchedFile } from "./safefetch.js";
import { getJarById, rowToJar, type JarRow } from "./store.js";

export const RECHECK_MS = 24 * 60 * 60_000;
export const RETRY_UNREACHABLE_MS = 60 * 60_000;
export const BADGE_GRACE_MS = 3 * 24 * 60 * 60_000;
export const FILE_CACHE_MS = 25_000;
const KINDS: VerifyKind[] = ["domain", "github"];

export interface VerificationRow {
  jar_id: string;
  kind: VerifyKind;
  target: string;
  addresses: string;
  jar_version: number;
  status: "verified" | "failed";
  reason: string | null;
  verified_at: Date | null;
  checked_at: Date;
  tokens: string[];
}

/** What the jar page shows. */
export interface PublicVerification {
  kind: VerifyKind;
  label: string;
  url: string;
  verifiedAt: string;
}

/** What the edit page shows, per place the jar can be verified. */
export interface VerificationStatus {
  kind: VerifyKind;
  label: string;
  fileUrl: string;
  viewUrl: string;
  verified: boolean;
  reason: string | null;
  checkedAt: string | null;
}

export type BurnProof = "file" | "registry" | "x";

/** How a coin jar's beers were opened: the owner registry names its wallet, or the coin's X approved it. */
export type OwnerProof = { proof: "registry" } | { proof: "x"; handle: string } | null;

/** The live X approval of a jar (xapprovals.ts), if any. */
export interface XApprovalLookup {
  live(row: JarRow): Promise<{ handle: string } | null>;
}

/** A jar's live X approval when the caller already looked it up (a list does that in one query); undefined: look it up. */
export type KnownXApproval = { handle: string } | null | undefined;

export type FileFetcher = (url: string) => Promise<FetchedFile>;

export interface VerificationService {
  /** Reads the files now and stores the outcome. `fresh`: skip the file cache (the Check button). */
  checkJar(row: JarRow, opts?: { fresh?: boolean }): Promise<VerificationStatus[]>;
  /** Starts checkJar without waiting (after a jar is created or changed). */
  checkLater(row: JarRow): void;
  /** Tests: waits for every checkLater. */
  settled(): Promise<void>;
  /** `rows`: the jar's verification rows, if the caller already loaded them (see rowsForJars). */
  publicFor(row: JarRow, rows?: VerificationRow[]): Promise<PublicVerification[]>;
  /** The verification rows of several jars in one query, by jar id. */
  rowsForJars(jarIds: string[]): Promise<Map<string, VerificationRow[]>>;
  /**
   * Why the jar's Buy & burn token counts as the jar's own: "registry" (the owner registry
   * names one of the jar's wallets as its owner), else "x" (the coin's official X account
   * approved this jar; these two open plain tips), else "file"
   * (listed in a tipjar.json that verifies the jar now), or null (not proven, or no token).
   * `answer`: the registry's answer for the jar's token, if the caller already has it.
   */
  burnProof(row: JarRow, answer?: OwnerAnswer, rows?: VerificationRow[], x?: KnownXApproval): Promise<BurnProof | null>;
  /** The registry's answer for one token. */
  owners(chain: ChainKey, token: string): Promise<OwnerAnswer>;
  /**
   * May this jar take a plain tip, as far as its coin goes? "yes": it names no coin, the registry
   * names its wallet as the owner, or the coin's official X approved it. "unknown": the registry
   * could not be asked, no recent answer names the jar's wallet, and there is no X approval.
   */
  ownership(row: JarRow, answer?: OwnerAnswer): Promise<TipGate>;
  /** Why a coin jar takes beers: registry first, then X. null: it does not (or names no coin). */
  ownerProof(row: JarRow, answer?: OwnerAnswer, x?: KnownXApproval): Promise<OwnerProof>;
  /** ownership() of the jar as it is now. */
  tipGate(jarId: string): Promise<TipGate>;
  statusFor(row: JarRow): Promise<VerificationStatus[]>;
  /** One pass of the background loop. Returns how many jars it checked. */
  recheckDue(limit?: number): Promise<number>;
}

export function createVerificationService(deps: { db: Db; fetchFile: FileFetcher; now: () => Date; ownerRegistry?: OwnerRegistry; xApprovals?: XApprovalLookup }): VerificationService {
  const { db, fetchFile, now } = deps;
  const ownerRegistry = deps.ownerRegistry ?? noOwnerRegistry;
  const inflight = new Set<Promise<unknown>>();
  const cache = new Map<string, { at: number; file: Promise<FetchedFile> }>();

  function fetchCached(url: string, fresh: boolean): Promise<FetchedFile> {
    const t = now().getTime();
    for (const [k, v] of cache) if (t - v.at >= FILE_CACHE_MS) cache.delete(k);
    const hit = cache.get(url);
    if (hit && !fresh) return hit.file;
    const file = fetchFile(url);
    file.catch(() => {}); // a failure is cached too; whoever awaits it handles it
    cache.set(url, { at: t, file });
    return file;
  }

  async function readFile(source: VerifySource, row: JarRow, fresh: boolean): Promise<{ ok: true; tokens: string[] } | { ok: false; reason: string; definite: boolean }> {
    try {
      const res = await fetchCached(source.fileUrl, fresh);
      if (res.status === 404 || res.status === 410) return { ok: false, reason: `No file at ${source.fileUrl}`, definite: true };
      if ([401, 403, 408, 425, 429].includes(res.status) || res.status >= 500) return { ok: false, reason: `The site answered ${res.status}`, definite: false };
      if (res.status < 200 || res.status >= 300) return { ok: false, reason: `The site answered ${res.status} for ${source.fileUrl}`, definite: true };
      const m = matchJarFile(res.body, rowToJar(row));
      return m.ok ? m : { ...m, definite: true };
    } catch (e) {
      if (e instanceof FetchFailure) return { ok: false, reason: e.message, definite: e.definite };
      return { ok: false, reason: "Could not read the file", definite: false };
    }
  }

  const shown = (v: VerificationRow, source: VerifySource | undefined, row: JarRow, t: Date) =>
    !!source &&
    v.status === "verified" &&
    v.target === source.label &&
    v.addresses === jarAddressKey(rowToJar(row)) &&
    !!v.verified_at &&
    t.getTime() - new Date(v.verified_at).getTime() <= BADGE_GRACE_MS;

  async function rowsFor(jarId: string): Promise<VerificationRow[]> {
    return (await db.query<VerificationRow>("select * from jar_verifications where jar_id = $1", [jarId])).rows;
  }

  function toStatus(source: VerifySource, v: VerificationRow | undefined, row: JarRow, t: Date): VerificationStatus {
    const fits = v && v.target === source.label;
    return {
      kind: source.kind,
      label: source.label,
      fileUrl: source.fileUrl,
      viewUrl: source.viewUrl,
      verified: !!v && shown(v, source, row, t),
      reason: fits ? v!.reason : null,
      checkedAt: fits ? new Date(v!.checked_at).toISOString() : null,
    };
  }

  async function statusFor(row: JarRow): Promise<VerificationStatus[]> {
    const rows = await rowsFor(row.id);
    const t = now();
    return verifySources(rowToJar(row)).map((s) => toStatus(s, rows.find((v) => v.kind === s.kind), row, t));
  }

  async function checkJar(given: JarRow, fresh = false): Promise<VerificationStatus[]> {
    // Always the jar as it is now: a queued check must not write back older wallets.
    const row = (await getJarById(db, given.id)) ?? given;
    const sources = verifySources(rowToJar(row));
    const addresses = jarAddressKey(rowToJar(row));
    await db.query("update jars set verify_checked_at = $2 where id = $1", [row.id, now()]);
    // A link that was removed (or no longer gives a source) takes its result with it.
    const gone = KINDS.filter((k) => !sources.some((s) => s.kind === k));
    if (gone.length) await db.query("delete from jar_verifications where jar_id = $1 and kind = any($2::text[])", [row.id, gone]);

    const before = await rowsFor(row.id);
    await Promise.all(
      sources.map(async (source) => {
          const result = await readFile(source, row, fresh);
          const t = now();
          const prev = before.find((v) => v.kind === source.kind);
          let status: VerificationRow["status"] = "failed";
          let reason: string | null = null;
          let verifiedAt: Date | null = null;
          let tokens: string[] = [];
          if (result.ok) {
            status = "verified";
            verifiedAt = t;
            tokens = result.tokens;
          } else if (!result.definite && prev && shown(prev, source, row, t)) {
            // Could not read it this time. Keep the badge until the grace period runs out.
            status = "verified";
            verifiedAt = prev.verified_at;
            tokens = prev.tokens;
            reason = `Last check could not read the file: ${result.reason}`;
          } else {
            reason = result.reason;
          }
          await db.query(
            `insert into jar_verifications (jar_id, kind, target, addresses, jar_version, status, reason, verified_at, checked_at, tokens)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[])
             on conflict (jar_id, kind) do update set target = $3, addresses = $4, jar_version = $5, status = $6, reason = $7,
               verified_at = $8, checked_at = $9, tokens = $10::text[]
             where jar_verifications.jar_version <= excluded.jar_version -- never over a check of a newer jar
            `,
            [row.id, source.kind, source.label, addresses, row.version, status, reason, verifiedAt, t, tokens],
          );
        }),
    );
    return statusFor(row);
  }

  /** Does the registry name the jar's wallet on the coin's chain as an owner of the jar's coin? */
  async function registryOwnership(jar: Jar, answer?: OwnerAnswer): Promise<TipGate> {
    const coin = jarCoin(jar);
    if (!coin) return "yes";
    const { chain, token } = coin;
    // Only a wallet the jar has on the token's own chain: an EVM address listed for Base says
    // nothing about the same address on a chain the jar does not list.
    const wallet = jarRecipient(jar, chain);
    if (!wallet) return "no";
    const same = (address: string) => (CHAINS[chain].kind === "evm" ? address.toLowerCase() === wallet.toLowerCase() : address === wallet);
    const { owners, failed } = answer ?? (await ownerRegistry.owners(chain, token));
    if (owners.some((o) => same(o.address))) return "yes";
    return failed ? "unknown" : "no";
  }

  /** The registry first; then a live X approval. Either one opens beers. */
  const liveX = async (row: JarRow, known: KnownXApproval) => (known !== undefined ? known : ((await deps.xApprovals?.live(row)) ?? null));

  async function owner(row: JarRow, answer?: OwnerAnswer, known?: KnownXApproval): Promise<{ gate: TipGate; proof: OwnerProof }> {
    const jar = rowToJar(row);
    if (!jarCoin(jar)) return { gate: "yes", proof: null };
    const registry = await registryOwnership(jar, answer);
    if (registry === "yes") return { gate: "yes", proof: { proof: "registry" } };
    const x = await liveX(row, known);
    if (x) return { gate: "yes", proof: { proof: "x", handle: x.handle } };
    return { gate: registry, proof: null };
  }

  return {
    checkJar: (row, opts) => checkJar(row, opts?.fresh ?? false),
    checkLater(row) {
      const p = checkJar(row)
        .catch((e) => console.error("verification", e))
        .finally(() => inflight.delete(p));
      inflight.add(p);
    },
    async settled() {
      while (inflight.size) await Promise.all([...inflight]);
    },
    async publicFor(row, given) {
      const rows = given ?? (await rowsFor(row.id));
      const t = now();
      const out: PublicVerification[] = [];
      for (const source of verifySources(rowToJar(row))) {
        const v = rows.find((r) => r.kind === source.kind);
        if (v && shown(v, source, row, t)) out.push({ kind: source.kind, label: source.label, url: source.kind === "domain" ? `https://${source.label}` : source.viewUrl, verifiedAt: new Date(v.verified_at!).toISOString() });
      }
      return out;
    },
    statusFor,
    owners: (chain, token) => ownerRegistry.owners(chain, token),
    ownership: async (row, answer) => (await owner(row, answer)).gate,
    ownerProof: async (row, answer, x) => (await owner(row, answer, x)).proof,
    async tipGate(jarId) {
      const row = await getJarById(db, jarId);
      return row ? (await owner(row)).gate : "unknown";
    },
    async rowsForJars(jarIds) {
      const out = new Map<string, VerificationRow[]>(jarIds.map((id) => [String(id), []]));
      if (!jarIds.length) return out;
      const { rows } = await db.query<VerificationRow>("select * from jar_verifications where jar_id = any($1::bigint[])", [jarIds]);
      for (const r of rows) out.get(String(r.jar_id))?.push(r);
      return out;
    },
    async burnProof(row, answer, given, x) {
      const jar = rowToJar(row);
      if (!jar.burn) return null;
      if ((await registryOwnership(jar, answer)) === "yes") return "registry";
      // The coin's official X approved this jar for it.
      if (await liveX(row, x)) return "x";
      const key = tokenKey(jar.burn.chain, jar.burn.token);
      const rows = given ?? (await rowsFor(row.id));
      const t = now();
      const inFile = verifySources(jar).some((source) => {
        const v = rows.find((r) => r.kind === source.kind);
        return !!v && shown(v, source, row, t) && v.tokens.includes(key);
      });
      return inFile ? "file" : null;
    },
    async recheckDue(limit = 20) {
      const t = now().getTime();
      const { rows } = await db.query<JarRow>(
        `select j.* from jars j
         where (
           ((j.links ->> 'website') is not null or (j.links ->> 'github') is not null)
             and (j.verify_checked_at is null or j.verify_checked_at < $1)
         ) or exists (
           select 1 from jar_verifications v where v.jar_id = j.id and (
             (v.status = 'verified' and v.reason is not null and v.checked_at < $2)
             or (v.jar_version <> j.version and v.checked_at < $3)
           )
         )
         order by j.verify_checked_at nulls first limit $4`,
        [new Date(t - RECHECK_MS), new Date(t - RETRY_UNREACHABLE_MS), new Date(t - 5_000), limit],
      );
      // Four jars at a time.
      for (let i = 0; i < rows.length; i += 4) {
        await Promise.all(rows.slice(i, i + 4).map((r) => checkJar(r).catch((e) => console.error("verification recheck", e))));
      }
      return rows.length;
    },
  };
}
