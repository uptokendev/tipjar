import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { migrate, pgDb } from "./db.js";
import { rpcEvmVerifier } from "./proofs.js";
import { chainlinkPrices, createTipService, rpcTipChecker } from "./tips.js";
import { safeFetch } from "./safefetch.js";
import { createVerificationService } from "./verifications.js";
import { createBurnValue, createTokenInfo } from "./tokens.js";
import { serveWeb } from "./web.js";
import { createOwnerRegistry, dbOwnerStore } from "./owners.js";
import { createXCheck } from "./xowner.js";
import { createAnalytics } from "./analytics.js";
import { createShare } from "./share.js";
import { deleteUnusedLogos } from "./store.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const config = loadConfig();
if (config.network === "mainnet" && !config.trustProxy) {
  // Behind a proxy (Coolify, Traefik, nginx) every visitor then looks like the proxy: one shared limit.
  console.warn("TRUST_PROXY is not 1: rate limits see the proxy's address, not the visitor's. Set TRUST_PROXY=1 behind a reverse proxy.");
}
// Where we connect, never the password.
const dbTarget = (() => {
  try {
    const u = new URL(databaseUrl);
    return `${u.hostname}:${u.port || "5432"}${u.pathname}`;
  } catch {
    return "(DATABASE_URL is not a valid URL)";
  }
})();
console.log(`network ${config.network}, connecting to the database at ${dbTarget}`);
const db = pgDb(databaseUrl);
let applied: string[];
try {
  applied = await migrate(db);
} catch (e) {
  console.error(`Could not use the database at ${dbTarget}: ${(e as Error).message}. Check DATABASE_URL (use the database's internal URL) and that the database is running.`);
  process.exit(1);
}
console.log(applied.length ? `database ready, migrations applied: ${applied.join(", ")}` : "database ready");

const tokens = createTokenInfo({ network: config.network, overrides: config.rpcOverrides });
const ownerRegistry = config.ownerRegistryUrl ? createOwnerRegistry({ url: config.ownerRegistryUrl, store: dbOwnerStore(db) }) : undefined;
// "Prove with X": on when X_CLIENT_ID is set.
const xCheck = createXCheck({ db, config, now: () => new Date() });
const verifications = createVerificationService({ db, xApprovals: xCheck.approvals, fetchFile: (url) => safeFetch(url), now: () => new Date(), ownerRegistry });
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
// WEB_DIST: the built web app (apps/web/dist). Set, the API serves the whole site from one origin.
if (process.env.WEB_DIST) {
  await serveWeb(app, process.env.WEB_DIST, share);
  console.log(`serving the web app from ${process.env.WEB_DIST}`);
}
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`tipjar api on :${info.port} (${config.network}), web origins: ${config.webOrigins.join(", ")}`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    clearInterval(recheck);
    clearInterval(reverify);
    clearInterval(xRecheck);
    clearInterval(logoCleanup);
    clearInterval(analyticsTimer);
    server.close();
    void db.close().finally(() => process.exit(0));
  });
}
