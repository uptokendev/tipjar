import { describe, expect, it } from "vitest";
import { lockDown, migrate } from "../../src/db.js";
import { openPglite } from "../../src/pglite.js";

describe("tables are closed to Supabase's Data API roles", () => {
  it("turns on row level security for every table and takes every grant from anon and authenticated", async () => {
    const db = openPglite();
    try {
      // As on Supabase: the API roles exist and get rights on new tables by default.
      await db.exec(`create role anon nologin; create role authenticated nologin;
        alter default privileges in schema public grant all on tables to anon, authenticated;
        alter default privileges in schema public grant all on sequences to anon, authenticated;`);
      await migrate(db);

      const open = await db.query<{ relname: string }>(
        "select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity",
      );
      expect(open.rows.map((r) => r.relname)).toEqual([]);
      const tables = await db.query<{ n: number }>("select count(*)::int as n from pg_tables where schemaname = 'public'");
      expect(tables.rows[0]!.n).toBeGreaterThan(10);

      const grants = await db.query<{ table_name: string; grantee: string }>(
        "select table_name, grantee from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated')",
      );
      expect(grants.rows).toEqual([]);

      // A table made after the lock-down (a later migration) is closed by the next start.
      await db.exec("create table later_table (id int primary key)");
      expect((await db.query("select 1 from information_schema.role_table_grants where table_name = 'later_table' and grantee = 'anon'")).rows).toEqual([]);
      await lockDown(db);
      const later = await db.query<{ relrowsecurity: boolean }>("select relrowsecurity from pg_class where relname = 'later_table'");
      expect(later.rows[0]!.relrowsecurity).toBe(true);

      // The server itself (the owner) still reads and writes.
      await db.query("insert into jars (slug, name, evm_address, evm_chains, created_at, updated_at) values ('acme', 'Acme', '0xabc', '{base}', now(), now())");
      expect((await db.query("select slug from jars")).rows).toEqual([{ slug: "acme" }]);

      // Another role sees nothing, even if someone grants it select by hand later.
      await db.exec("grant select on jars to anon; set role anon");
      expect((await db.query("select slug from jars")).rows).toEqual([]);
      await db.exec("reset role");
    } finally {
      await db.close();
    }
  });

  it("runs on a database without those roles, and twice", async () => {
    const db = openPglite();
    try {
      await migrate(db);
      await lockDown(db);
      const open = await db.query("select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity");
      expect(open.rows).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
