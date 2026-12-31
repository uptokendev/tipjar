/**
 * Runs the API on an in-process Postgres (PGlite), no database server needed.
 *   npm run dev:lite                      # in memory, gone on exit
 *   PGLITE_DIR=./.pglite npm run dev:lite # kept on disk
 * For local development only.
 */
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db.js";
import { openPglite } from "./pglite.js";
import { rpcEvmVerifier } from "./proofs.js";
import { chainlinkPrices, createTipService, rpcTipChecker } from "./tips.js";
import { readFileSync } from "node:fs";
import { safeFetch, type FetchedFile } from "./safefetch.js";
import { createVerificationService } from "./verifications.js";
import { createBurnValue, createTokenInfo } from "./tokens.js";
import { createShare } from "./share.js";
import { deleteUnusedLogos } from "./store.js";
import { serveWeb } from "./web.js";
import { createOwnerRegistry, dbOwnerStore } from "./owners.js";
import { createXCheck } from "./xowner.js";
import { createAnalytics } from "./analytics.js";

const config = loadConfig();
const db = openPglite(process.env.PGLITE_DIR || undefined);
await migrate(db);
const tokens = createTokenInfo({ network: config.network, overrides: config.rpcOverrides });
// DEV_JARFILES=./files.json ({ "<file url>": "<file text>" }) stands in for websites in local tests.
// Read on every check, so a test can put a file up after the jar exists.
const devFilesPath = process.env.DEV_JARFILES;
const fetchFile = devFilesPath
  ? async (url: string): Promise<FetchedFile> => {
      const files = JSON.parse(readFileSync(devFilesPath, "utf8")) as Record<string, string>;
      return url in files ? { status: 200, body: files[url]!, url } : { status: 404, body: "", url };
    }
  : (url: string) => safeFetch(url);
const ownerRegistry = config.ownerRegistryUrl ? createOwnerRegistry({ url: config.ownerRegistryUrl, store: dbOwnerStore(db) }) : undefined;
// "Prove with X": on when X_CLIENT_ID is set.
const xCheck = createXCheck({ db, config, now: () => new Date() });
const verifications = createVerificationService({ db, xApprovals: xCheck.approvals, fetchFile, now: () => new Date(), ownerRegistry });
const tips = createTipService({
  db,
  tipGate: (jarId) => verifications.tipGate(jarId),
  burnValue: createBurnValue({ network: config.network }),
  tokenMeta: async (chain, token) => {
    const t = await tokens.info(chain, token);
    return { decimals: t.decimals, symbol: t.symbol };
  },
  checker: rpcTipChecker(config.network, config.rpcOverrides),
  prices: chainlinkPrices(config.priceRpc),
  network: config.network,
  now: () => new Date(),
});
const share = createShare({ db, tips, verifications, publicUrl: config.publicUrl, network: config.network, webOrigins: config.webOrigins, xLinks: xCheck.links });
const analytics = createAnalytics({ db, now: () => new Date(), verifications, xLinks: xCheck.links });
const app = createApp({ analytics, db, config, evmVerifier: rpcEvmVerifier(config.network, config.rpcOverrides), tips, verifications, tokens, share, xOwner: xCheck.owner, xApprovals: xCheck.approvals, xLinks: xCheck.links });
// WEB_DIST: serve the built web app too, as the real server does.
if (process.env.WEB_DIST) await serveWeb(app, process.env.WEB_DIST, share);
// Claims whose tab was closed before the chain confirmed them.
let rechecking = false;
const recheck = setInterval(() => {
  if (rechecking) return;
  rechecking = true;
  tips
    .recheckPending()
    .catch((e) => console.error("tip recheck", e))
    .finally(() => (rechecking = false));
}, 5_000);
// Daily recheck of verified jars, and soon after a jar changes.
let verifying = false;
const reverify = setInterval(() => {
  if (verifying) return;
  verifying = true;
  verifications
    .recheckDue()
    .catch((e) => console.error("verification recheck", e))
    .finally(() => (verifying = false));
}, 60_000);
// X approvals: the coin's official handle read again once a day.
let xChecking = false;
const xRecheck = setInterval(() => {
  if (xChecking || !config.x) return;
  xChecking = true;
  Promise.all([xCheck.approvals.recheckDue(), xCheck.links.recheckDue()])
    .catch((e) => console.error("x approval recheck", e))
    .finally(() => (xChecking = false));
}, 60_000);
// Analytics: daily totals of ended days, then events older than 13 months and old salts go.
const analyticsCleanup = () => analytics.cleanup().catch((e) => console.error("analytics cleanup", e));
void analyticsCleanup();
const analyticsTimer = setInterval(analyticsCleanup, 60 * 60_000);
// Uploaded logos no jar uses, after a day.
const logoCleanup = setInterval(() => {
  deleteUnusedLogos(db, new Date()).catch((e) => console.error("logo cleanup", e));
}, 60 * 60_000);
serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`tipjar api (PGlite) on :${info.port} (${config.network}), web origins: ${config.webOrigins.join(", ")}`);
});
