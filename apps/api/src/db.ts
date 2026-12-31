import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Runs SQL that may hold several statements and takes no parameters. */
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  /** Runs fn in one transaction: commit on return, roll back on throw. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function pgDb(connectionString: string): Db {
  // Fail fast when the database cannot be reached, instead of waiting forever at start.
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 10_000 });
  const wrap = (c: pg.Pool | pg.PoolClient): Queryable => ({
    query: async (sql, params) => ({ rows: (await c.query(sql, params as unknown[])).rows }),
    exec: async (sql) => {
      await c.query(sql);
    },
  });
  return {
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const out = await fn(wrap(client));
        await client.query("commit");
        return out;
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

/** Applies every migrations/*.sql file not applied yet, in name order, each in its own transaction. */
export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await db.exec("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await db.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name));
  const applied: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    const sql = readFileSync(join(dir, name), "utf8");
    await db.tx(async (q) => {
      await q.exec(sql);
      await q.query("insert into schema_migrations (name) values ($1)", [name]);
    });
    applied.push(name);
  }
  await lockDown(db);
  return applied;
}

/**
 * Only this server reads and writes its tables. On Supabase the same database is also served
 * through its Data API to the roles `anon` and `authenticated`, and a table without row level
 * security is open to anyone holding the project's anon key. Run after every migrate, so a table
 * added later is covered too:
 * - row level security on for every table this role owns, with no policies: other roles see no
 *   rows. The owner (this server) is not bound by it, as long as it is not forced.
 * - every grant to `anon` and `authenticated` on this schema's tables, sequences and functions
 *   taken away, now and for objects this role creates later.
 * On a plain Postgres without those roles only the first part runs.
 */
export const LOCK_DOWN_SQL = `
do $lock$
declare
  t record;
  r text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = current_schema() and c.relkind in ('r', 'p') and pg_get_userbyid(c.relowner) = current_user
             and not c.relrowsecurity loop
    execute format('alter table %I.%I enable row level security', current_schema(), t.relname);
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema %I from %I', current_schema(), r);
      execute format('revoke all on all sequences in schema %I from %I', current_schema(), r);
      execute format('revoke all on all functions in schema %I from %I', current_schema(), r);
      execute format('alter default privileges in schema %I revoke all on tables from %I', current_schema(), r);
      execute format('alter default privileges in schema %I revoke all on sequences from %I', current_schema(), r);
      execute format('alter default privileges in schema %I revoke all on functions from %I', current_schema(), r);
    end if;
  end loop;
end
$lock$;`;

export async function lockDown(db: Db): Promise<void> {
  await db.exec(LOCK_DOWN_SQL);
}
