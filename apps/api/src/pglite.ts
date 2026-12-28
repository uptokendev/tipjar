/** Postgres in-process (PGlite), for local development and tests. Production uses pgDb. */
import { PGlite } from "@electric-sql/pglite";
import type { Db, Queryable } from "./db.js";

export function pgliteDb(pg: PGlite): Db {
  const wrap = (c: Pick<PGlite, "query" | "exec">): Queryable => ({
    query: async (sql, params) => ({ rows: (await c.query(sql, params as unknown[])).rows as never[] }),
    exec: async (sql) => {
      await c.exec(sql);
    },
  });
  return {
    ...wrap(pg),
    tx: (fn) => pg.transaction((tx) => fn(wrap(tx as unknown as PGlite))),
    close: () => pg.close(),
  };
}

export const openPglite = (dataDir?: string) => pgliteDb(new PGlite(dataDir));
