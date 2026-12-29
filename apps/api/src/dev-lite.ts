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

const config = loadConfig();
const db = openPglite(process.env.PGLITE_DIR || undefined);
await migrate(db);
const tips = createTipService({
  db,
  checker: rpcTipChecker(config.network, config.rpcOverrides),
  prices: chainlinkPrices(config.priceRpc),
  network: config.network,
  now: () => new Date(),
});
const app = createApp({ db, config, evmVerifier: rpcEvmVerifier(config.network, config.rpcOverrides), tips });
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
serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`tipjar api (PGlite) on :${info.port} (${config.network}), web origins: ${config.webOrigins.join(", ")}`);
});
