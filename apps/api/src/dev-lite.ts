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

const config = loadConfig();
const db = openPglite(process.env.PGLITE_DIR || undefined);
await migrate(db);
const app = createApp({ db, config, evmVerifier: rpcEvmVerifier(config.network, config.rpcOverrides) });
serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`tipjar api (PGlite) on :${info.port} (${config.network}), web origins: ${config.webOrigins.join(", ")}`);
});
