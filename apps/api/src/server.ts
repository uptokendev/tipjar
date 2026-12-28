import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { migrate, pgDb } from "./db.js";
import { rpcEvmVerifier } from "./proofs.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const config = loadConfig();
const db = pgDb(databaseUrl);
const applied = await migrate(db);
if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);

const app = createApp({ db, config, evmVerifier: rpcEvmVerifier(config.network, config.rpcOverrides) });
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`tipjar api on :${info.port} (${config.network}), web origins: ${config.webOrigins.join(", ")}`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close();
    void db.close().finally(() => process.exit(0));
  });
}
