/**
 * look_up_data (owner, 2026-12-27: "Give the agents direct read access to LeadFlow's data"): reading is allowed, anything
 * that writes is refused, private columns are never read or shown, and big answers say how to get the rest.
 */
import { describe, expect, it } from "vitest";
import { ANSWER_CHARS, checkReadOnlySql, plainValue, shapeAnswer } from "./dataLookup";

const ok = (sql: string) => checkReadOnlySql(sql).ok;

describe("look_up_data: what may run", () => {
  it("allows reading: SELECT, WITH, SHOW TABLES/COLUMNS, DESCRIBE, EXPLAIN", () => {
    for (const sql of [
      "SELECT * FROM bookings",
      "select customerName, COUNT(*) AS n FROM leadflow_jobs WHERE jobDate >= '2026-12-01' GROUP BY customerName ORDER BY n DESC",
      "WITH recent AS (SELECT * FROM team_quality_incidents WHERE reportedAtMs > 0) SELECT category, COUNT(*) FROM recent GROUP BY category",
      "SHOW TABLES", "SHOW FULL TABLES", "SHOW COLUMNS FROM bookings", "DESCRIBE leadflow_jobs", "DESC bookings",
      "EXPLAIN SELECT * FROM bookings", "SHOW CREATE TABLE bookings",
      "SELECT * FROM inbound_sms WHERE message LIKE '%update my card%' OR message LIKE '%delete%' OR message LIKE '%password%'",
      "SELECT REPLACE(customerPhone, '-', '') FROM bookings",
      "SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_NAME = 'bookings'",
      "SELECT * FROM bookings;",
      "SELECT updatedAt, createdAt FROM bookings -- newest first\nORDER BY updatedAt DESC",
    ]) expect(checkReadOnlySql(sql), sql).toMatchObject({ ok: true });
  });

  it("refuses anything that writes, locks, runs code or reaches files", () => {
    for (const sql of [
      "UPDATE bookings SET status = 'x'", "DELETE FROM bookings", "INSERT INTO bookings (id) VALUES (1)",
      "REPLACE INTO bookings (id) VALUES (1)", "DROP TABLE bookings", "ALTER TABLE bookings ADD x INT", "TRUNCATE bookings",
      "CREATE TABLE x (id INT)", "SET @a = 1", "CALL something()", "GRANT ALL ON *.* TO x",
      "WITH a AS (SELECT id FROM bookings) DELETE FROM bookings WHERE id IN (SELECT id FROM a)",
      "WITH a AS (SELECT 1) UPDATE bookings SET status = 'x'",
      "SELECT * FROM bookings FOR UPDATE", "SELECT * FROM bookings LOCK IN SHARE MODE", "SELECT * FROM bookings FOR SHARE",
      "SELECT * FROM bookings INTO OUTFILE '/tmp/x'", "SELECT id INTO @x FROM bookings",
      "SELECT 1; DELETE FROM bookings", "SELECT 1; SELECT 2",
      "SELECT SLEEP(100)", "SELECT BENCHMARK(1000000000, MD5('x'))", "SELECT LOAD_FILE('/etc/passwd')", "SELECT GET_LOCK('a', 10)",
      "SELECT 1 /*! ; DELETE FROM bookings */", "SELECT /*+ MAX_EXECUTION_TIME(1) */ 1",
      "EXPLAIN ANALYZE SELECT * FROM bookings", "SHOW PROCESSLIST", "SHOW GRANTS", "KILL 5", "FLUSH TABLES",
      "LOAD DATA INFILE 'x' INTO TABLE bookings", "BATCH ON id LIMIT 10 DELETE FROM bookings", "ADMIN SHOW DDL",
      "", "   ", "hello",
    ]) expect(checkReadOnlySql(sql), sql).toMatchObject({ ok: false });
  });

  it("refuses passwords, tokens, keys and the sign-in tables, however they're written", () => {
    for (const sql of [
      "SELECT passwordHash FROM users", "SELECT `passwordHash` AS x FROM users", "SELECT email FROM users WHERE passwordHash IS NOT NULL",
      "SELECT trackerToken FROM leadflow_jobs", "SELECT refreshToken FROM gmail_state", "SELECT * FROM gmail_state",
      "SELECT * FROM gbp_state", "SELECT * FROM card_auth_tokens", "SELECT * FROM customer_portal_login_codes",
      "SELECT * FROM cleaner_magic_link_tokens", "SELECT * FROM push_subscriptions", "SELECT tokenHash FROM customer_portal_handoff_tokens",
      "SELECT * FROM mysql.user", "SELECT * FROM performance_schema.events_statements_history",
      "SELECT * FROM information_schema.PROCESSLIST",
    ]) expect(checkReadOnlySql(sql), sql).toMatchObject({ ok: false });
  });

  it("a search word inside quotes never trips the checks", () => {
    expect(ok("SELECT * FROM inbound_sms WHERE message LIKE '%drop the key under the mat; update me%'")).toBe(true);
    expect(ok("SELECT * FROM inbound_sms WHERE message = 'it''s a token of thanks'")).toBe(true);
  });
});

describe("look_up_data: the answer", () => {
  it("hides private columns that come back from SELECT * (passwords, tokens)", () => {
    const answer = shapeAnswer(["id", "email", "passwordHash", "trackerToken"], [{ id: 1, email: "jo@example.com", passwordHash: "x", trackerToken: "y" }]);
    expect(answer.rows[0]).toEqual({ id: 1, email: "jo@example.com", passwordHash: "[private]", trackerToken: "[private]" });
    expect(answer.hiddenColumns).toEqual(["passwordHash", "trackerToken"]);
  });

  it("hides keys and tokens inside text and JSON values", () => {
    expect(plainValue("key sk_live_abcdefghijklmnop here")).toBe("key [private] here");
    expect(plainValue("Authorization: Bearer abcdefghijklmnopqrstuvwxyz")).toBe("Authorization: [private]");
    expect(plainValue({ refreshToken: "abc", name: "Jo" })).toEqual({ refreshToken: "[private]", name: "Jo" });
    expect(plainValue("{\"apiKey\":\"abc123\",\"x\":1}")).toBe("{\"apiKey\":\"[private]\",\"x\":1}");
  });

  it("turns database values into plain JSON", () => {
    expect(plainValue(BigInt(12))).toBe("12");
    expect(plainValue(new Date("2026-12-27T15:00:00Z"))).toBe("2026-12-27T15:00:00.000Z");
    expect(plainValue(Buffer.from([1]))).toBe(1);
    expect(plainValue(null)).toBeNull();
  });

  it("returns every row when they fit (no row cap)", () => {
    const rows = Array.from({ length: 2000 }, (_, id) => ({ id, name: `Person ${id}` }));
    const answer = shapeAnswer(["id", "name"], rows);
    expect(answer.rows).toHaveLength(2000);
    expect(answer.rowCount).toBe(2000);
    expect(answer.more).toBeUndefined();
  });

  it("an answer too big for one reply says so and how to get the rest", () => {
    const rows = Array.from({ length: 5000 }, (_, id) => ({ id, body: "x".repeat(100) }));
    const answer = shapeAnswer(["id", "body"], rows);
    expect(answer.rows.length).toBeLessThan(5000);
    expect(JSON.stringify(answer.rows).length).toBeLessThanOrEqual(ANSWER_CHARS + 2);
    expect(answer.rowCount).toBe(5000);
    expect(answer.more).toMatch(/out of 5000/);
    expect(answer.more).toMatch(/GROUP BY|OFFSET/);
  });
});

describe("look_up_data is on every board, read-only, and never given to the AI that texts customers", () => {
  const NOW = Date.parse("2026-12-27T17:00:00Z");
  const message = { id: 700, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "hi",
    quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
  const writes = () => { throw new Error("no writes"); };
  const fakeDb = () => ({ execute: async () => [[]], select: writes, insert: writes, update: writes, delete: writes, transaction: writes });
  const toolsFor = async (channel: string, lookup?: (sql: unknown) => Promise<any>) => {
    const { createMayaTools } = await import("./tools");
    const { BOARD_TEAM_ROSTER } = await import("../../shared/boardTeams");
    const teammate = channel === "command" ? { name: "Maya", channel, place: "Command Chat" } : { name: BOARD_TEAM_ROSTER[channel]!.team[0]!.name, channel, place: "a board" };
    return createMayaTools(fakeDb() as any, { ...message, channel } as any, { nowMs: () => NOW, teammate, lookup } as any);
  };

  it("every board's teammates have it", async () => {
    const { BOARD_TEAM_ROSTER } = await import("../../shared/boardTeams");
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) {
      expect((await toolsFor(channel)).definitions.map((tool) => tool.name), channel).toContain("look_up_data");
    }
  });

  it("runs the lookup, returns the rows, and records no action; a refused statement comes back as an error", async () => {
    const seen: unknown[] = [];
    const { run } = await toolsFor("money-desk", async (sql) => { seen.push(sql); return { ok: true, answer: { columns: ["n"], rows: [{ n: 41 }], rowCount: 1 } }; });
    const result = await run("look_up_data", { sql: "SELECT COUNT(*) AS n FROM team_quality_incidents" });
    expect(seen).toEqual(["SELECT COUNT(*) AS n FROM team_quality_incidents"]);
    expect(result.action).toBeUndefined();
    expect(result.output).toMatchObject({ rows: [{ n: 41 }], rowCount: 1 });
    const { run: real } = await toolsFor("command", async (sql) => (await import("./dataLookup")).checkReadOnlySql(sql).ok ? { ok: false, error: "unexpected" } : { ok: false, error: "refused" });
    expect((await real("look_up_data", { sql: "DELETE FROM bookings" })).output).toEqual({ error: "refused" });
  });

  it("is listed read-only, the module never writes, and Instinct (customer texts) never gets it", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const read = (file: string) => readFileSync(file, "utf8");
    expect(read("server/maya/tools.ts")).toMatch(/const READ_ONLY = \[[^\]]*"look_up_data"/);
    expect(read("server/maya/dataLookup.ts")).not.toMatch(/\.(insert|update|delete)\(|sendSms|stripe\./i);
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });
    for (const file of walk("server/instinct").filter((file) => file.endsWith(".ts") && !file.includes(".test."))) expect(read(file), file).not.toMatch(/dataLookup|look_up_data/);
  });
});
