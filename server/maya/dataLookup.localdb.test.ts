/**
 * look_up_data's read-only database user, on a real local TiDB (owner-approved 2026-12-27). Runs the exact commands in
 * docs/claude/lookup-user/ to create the user, then proves the database itself refuses every write, table change and
 * admin command from it, that tables holding secrets can't be read at all, and that the tool's pool refuses root or a
 * user that can do more than read. Runs only against a local database on 127.0.0.1 (BOOKING_ACTIONS_TEST_DB).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { readFileSync } from "node:fs";
import { closeLookupPool, grantsProblem, lookupPool } from "./lookupDatabase";
import { runReadOnlyLookup } from "./dataLookup";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && new URL(url).hostname === "127.0.0.1");
const run = local ? describe : describe.skip;
const PASSWORD = "InventedLocalOnly0123456789abcdef";
const doc = (name: string) => readFileSync(`docs/claude/lookup-user/${name}`, "utf8")
  .split("\n").filter((line) => !line.startsWith("--")).join("\n").trim().replace(/;$/, "")
  .replaceAll("<PREFIX>.", "").replaceAll("<NEW_PASSWORD>", PASSWORD);

run("look_up_data's read-only user on a real local database", () => {
  let root: mysql.Connection;
  let lookupUrl: string;
  let env: NodeJS.ProcessEnv;
  beforeAll(async () => {
    root = await mysql.createConnection(url!);
    await root.query("DROP USER IF EXISTS 'leadflow_lookup'@'%'");
    await root.query(doc("1-create-user.sql"));
    const [grants] = await root.query(doc("2-list-grants.sql")) as unknown as [Array<{ grant_statement: string }>];
    expect(grants.length).toBeGreaterThan(100);
    for (const row of grants) await root.query(row.grant_statement);
    await new Promise((resolve) => setTimeout(resolve, 1500)); // the read-only snapshot reads one second back
    const target = new URL(url!);
    target.username = "leadflow_lookup"; target.password = PASSWORD;
    lookupUrl = target.toString();
    env = { LOOKUP_DATABASE_URL: lookupUrl, DATABASE_URL: url };
  });
  afterAll(async () => {
    await closeLookupPool();
    await root?.query(doc("4-remove.sql")).catch(() => {});
    await root?.end();
  });

  it("the documented check shows SELECT-only grants, and no table that holds secrets is granted", async () => {
    const [rows] = await root.query(doc("3-check.sql")) as unknown as [Array<Record<string, string>>];
    const lines = rows.map((row) => Object.values(row)[0]);
    expect(grantsProblem(lines)).toBeNull();
    for (const table of ["agents", "cleaner_profiles", "cleaner_jobs", "candidates", "payable_invoices", "gmail_state", "push_subscriptions"]) {
      expect(lines.some((line) => line.includes(`\`${table}\``)), table).toBe(false);
    }
    expect(lines.some((line) => line.includes("`bookings`"))).toBe(true);
  });

  it("the database refuses every write, table change and admin command from the lookup user, even with no SQL check in front", async () => {
    const direct = await mysql.createConnection(lookupUrl);
    try {
      for (const sql of [
        "UPDATE bookings SET status = status WHERE id = -1", "DELETE FROM leadflow_jobs WHERE id = -1",
        "INSERT INTO app_settings (`key`, value) VALUES ('lookup-probe', 'x')", "CREATE TABLE lookup_probe (id INT)",
        "DROP TABLE bookings", "TRUNCATE TABLE bookings", "ALTER TABLE bookings ADD COLUMN lookup_probe INT",
        "CREATE USER lookup_probe_user", "GRANT SELECT ON *.* TO 'leadflow_lookup'@'%'", "SET GLOBAL max_connections = 1",
        "SELECT * FROM mysql.user", "SELECT * FROM agents", "SELECT passwordHash FROM cleaner_profiles", "SELECT * FROM gmail_state",
      ]) await expect(direct.query(sql), sql).rejects.toThrow(/denied|privilege|Access/i);
      const [[{ n }]] = await root.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_NAME = 'lookup_probe'") as any;
      expect(Number(n)).toBe(0);
    } finally { await direct.end(); }
  });

  it("the tool reads through its own pool in the read-only snapshot; tables with secrets come back as the database's refusal", async () => {
    const found = await lookupPool({ env });
    if (!("pool" in found)) throw new Error(found.problem);
    const count = await runReadOnlyLookup(found.pool, "SELECT COUNT(*) AS n FROM bookings");
    expect(count).toMatchObject({ ok: true, answer: { columns: ["n"], rowCount: 1 } });
    const tables = await runReadOnlyLookup(found.pool, "SHOW TABLES");
    expect(tables.ok && tables.answer.rowCount).toBeGreaterThan(100);
    const described = await runReadOnlyLookup(found.pool, "DESCRIBE bookings");
    expect(described.ok).toBe(true);
    const secret = await runReadOnlyLookup(found.pool, "SELECT * FROM agents");
    expect(secret).toMatchObject({ ok: false, error: expect.stringMatching(/denied/i) });
  });

  it("refuses root, the app's own login, and a lookup user that was given more than SELECT", async () => {
    await closeLookupPool();
    expect(await lookupPool({ env: { LOOKUP_DATABASE_URL: url, DATABASE_URL: url } })).toMatchObject({ problem: expect.stringMatching(/root|same/) });
    await root.query("GRANT INSERT ON `" + new URL(url!).pathname.slice(1) + "`.`app_settings` TO 'leadflow_lookup'@'%'");
    try {
      expect(await lookupPool({ env })).toMatchObject({ problem: expect.stringMatching(/other than reading/) });
    } finally {
      await root.query("REVOKE INSERT ON `" + new URL(url!).pathname.slice(1) + "`.`app_settings` FROM 'leadflow_lookup'@'%'");
    }
    expect("pool" in await lookupPool({ env })).toBe(true);
  });
});
