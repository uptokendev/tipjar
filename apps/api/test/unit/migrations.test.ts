import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, MIGRATIONS_DIR } from "../../src/db.js";
import { openPglite } from "../../src/pglite.js";
import { jarsByWallet } from "../../src/store.js";

describe("migration 010 on a database with data", () => {
  it("adds the X tables and hides the text of tips removed before it", async () => {
    // 001-009 only, as a running site has them.
    const before = mkdtempSync(join(tmpdir(), "tipjar-mig-"));
    const db = openPglite();
    try {
      for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql") && f < "010")) copyFileSync(join(MIGRATIONS_DIR, f), join(before, f));
      expect(await migrate(db, before)).toHaveLength(9);
      await db.query("insert into jars (slug, name, evm_address, evm_chains, created_at, updated_at) values ('acme', 'Acme', '0xabc', '{base}', now(), now())");
      const tip = (tx: string, hidden: boolean, removed: boolean) =>
        db.query(
          `insert into tips (jar_id, chain, tx_hash, status, to_address, name, message, hidden, removed, pending_since, received_at)
           select id, 'base', $1, 'confirmed', '0xabc', 'Troll', 'abuse', $2, $3, now(), now() from jars`,
          [tx, hidden, removed],
        );
      await tip("0x1", false, true); // removed by the old code, which cleared hidden
      await tip("0x2", false, false);
      await tip("0x3", true, false);
      expect(await migrate(db)).toEqual(["010_x_owner.sql", "011_jar_wallets.sql", "012_x_link.sql", "013_analytics.sql"]);
      const { rows } = await db.query<{ tx_hash: string; hidden: boolean; removed: boolean }>("select tx_hash, hidden, removed from tips order by tx_hash");
      expect(rows).toEqual([
        { tx_hash: "0x1", hidden: true, removed: true },
        { tx_hash: "0x2", hidden: false, removed: false },
        { tx_hash: "0x3", hidden: true, removed: false },
      ]);
      expect((await db.query("select * from x_approvals")).rows).toEqual([]);
    } finally {
      await db.close();
      rmSync(before, { recursive: true, force: true });
    }
  });
});

describe("migration 011 on a database with data", () => {
  it("indexes the receiving wallets, and the wallet lookup uses the indexes", async () => {
    const before = mkdtempSync(join(tmpdir(), "tipjar-mig-"));
    const db = openPglite();
    try {
      for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql") && f < "011")) copyFileSync(join(MIGRATIONS_DIR, f), join(before, f));
      await migrate(db, before);
      await db.query(
        `insert into jars (slug, name, evm_address, evm_chains, solana_address, created_at, updated_at)
         select 'jar-' || i, 'Jar', '0xAbC' || i, '{base}', 'Sol' || i, now(), now() from generate_series(1, 500) i`,
      );
      expect(await migrate(db)).toEqual(["011_jar_wallets.sql", "012_x_link.sql", "013_analytics.sql"]);
      expect((await jarsByWallet(db, "evm", "0xabc7")).map((r) => r.slug)).toEqual(["jar-7"]);
      expect((await jarsByWallet(db, "solana", "Sol7")).map((r) => r.slug)).toEqual(["jar-7"]);

      // The plan of the query the store really runs.
      await db.exec("analyze jars; set enable_seqscan = off");
      const plan = async (kind: "evm" | "solana", address: string) => {
        let lines = "";
        await jarsByWallet(
          {
            exec: db.exec,
            query: async (sql, params) => {
              lines = (await db.query<{ "QUERY PLAN": string }>(`explain ${sql}`, params)).rows.map((r) => r["QUERY PLAN"]).join("\n");
              return { rows: [] };
            },
          },
          kind,
          address,
        );
        return lines;
      };
      expect(await plan("evm", "0xabc7")).toContain("jars_evm_wallet");
      expect(await plan("solana", "Sol7")).toContain("jars_solana_wallet");
    } finally {
      await db.close();
      rmSync(before, { recursive: true, force: true });
    }
  });
});
