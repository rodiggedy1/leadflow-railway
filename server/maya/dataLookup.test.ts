/**
 * look_up_data (owner, 2026-12-27: "Give the agents direct read access to LeadFlow's data"): reading is allowed, anything
 * that writes is refused, private columns are never read or shown, and big answers say how to get the rest.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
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

  afterEach(() => { vi.unstubAllEnvs(); });

  it("every board's teammates have it once its read-only user is set, and no one has it when the setting is missing", async () => {
    const { BOARD_TEAM_ROSTER } = await import("../../shared/boardTeams");
    const channels = ["command", ...Object.keys(BOARD_TEAM_ROSTER)];
    vi.stubEnv("LOOKUP_DATABASE_URL", "");
    for (const channel of channels) expect((await toolsFor(channel)).definitions.map((tool) => tool.name), channel).not.toContain("look_up_data");
    vi.stubEnv("LOOKUP_DATABASE_URL", "mysql://invented_lookup:invented@127.0.0.1:1/none");
    for (const channel of channels) expect((await toolsFor(channel)).definitions.map((tool) => tool.name), channel).toContain("look_up_data");
  });

  it("with the setting missing or unsafe, the lookup answers that it is off and runs nothing", async () => {
    const { createMayaTools } = await import("./tools");
    const teammate = { name: "Maya", channel: "command", place: "Command Chat" };
    for (const value of ["", "mysql://root:x@127.0.0.1:1/none", "mysql://abc123.root:x@127.0.0.1:1/none"]) {
      vi.stubEnv("LOOKUP_DATABASE_URL", value);
      const { run } = await createMayaTools(fakeDb() as any, message as any, { nowMs: () => NOW, teammate } as any);
      const output = (await run("look_up_data", { sql: "SELECT 1" })).output as { error: string };
      expect(output.error, value).toMatch(/isn't set up/);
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
    for (const file of walk("server/instinct").filter((file) => file.endsWith(".ts") && !file.includes(".test."))) expect(read(file), file).not.toMatch(/dataLookup|lookupDatabase|look_up_data/);
    // Never the app's connection: no getPool / getDb / ../db in the lookup's code, and the tool case uses lookupPool only.
    for (const file of ["server/maya/dataLookup.ts", "server/maya/lookupDatabase.ts"]) expect(read(file), file).not.toMatch(/getPool|getDb|from "\.\.\/db"|import\("\.\.\/db"\)/);
    const tools = read("server/maya/tools.ts");
    const lookupCase = tools.slice(tools.indexOf('case "look_up_data"'), tools.indexOf('case "show_todays_jobs"'));
    expect(lookupCase).toContain("lookupPool()");
    expect(lookupCase).not.toMatch(/getPool|getDb|DATABASE_URL/);
    expect(read("server/maya/lookupDatabase.ts")).not.toMatch(/console\.(log|warn|error)\([^)]*(uri|raw|env\[)/);
  });
});

describe("look_up_data's own read-only database user (owner-approved 2026-12-27)", () => {
  it("refuses a missing setting, a root user, or the app's own login, without ever repeating the value", async () => {
    const { lookupUrlProblem } = await import("./lookupDatabase");
    const main = "mysql://abc123.root:invented-main@db.invalid:4000/app";
    expect(lookupUrlProblem({})).toMatch(/isn't set/);
    expect(lookupUrlProblem({ LOOKUP_DATABASE_URL: "not a url" })).toMatch(/valid/);
    expect(lookupUrlProblem({ LOOKUP_DATABASE_URL: "postgres://u:p@h/db" })).toMatch(/mysql:\/\//);
    expect(lookupUrlProblem({ LOOKUP_DATABASE_URL: "mysql://root:p@h/db" })).toMatch(/root/);
    expect(lookupUrlProblem({ LOOKUP_DATABASE_URL: "mysql://abc123.ROOT:p@h/db" })).toMatch(/root/);
    expect(lookupUrlProblem({ LOOKUP_DATABASE_URL: main, DATABASE_URL: main })).toMatch(/root|same/);
    expect(lookupUrlProblem({ LOOKUP_DATABASE_URL: "mysql://appuser:other@db.invalid:4000/app", DATABASE_URL: "mysql://appuser:invented-main@db.invalid:4000/app" })).toMatch(/app's database user/);
    expect(lookupUrlProblem({ LOOKUP_DATABASE_URL: "mysql://abc123.leadflow_lookup:invented-pw@db.invalid:4000/app", DATABASE_URL: main })).toBeNull();
    for (const value of ["mysql://root:SECRETPW@h/db", "mysql://abc123.root:SECRETPW@h/db"]) expect(lookupUrlProblem({ LOOKUP_DATABASE_URL: value })).not.toContain("SECRETPW");
  });

  it("accepts only SELECT (and USAGE) grants on the app's tables; anything else turns the lookup off", async () => {
    const { grantsProblem } = await import("./lookupDatabase");
    const usage = "GRANT USAGE ON *.* TO 'abc123.leadflow_lookup'@'%'";
    expect(grantsProblem([usage, "GRANT SELECT ON `app`.`bookings` TO 'abc123.leadflow_lookup'@'%'", "GRANT SELECT ON app.* TO 'x'@'%'"])).toBeNull();
    for (const bad of [
      "GRANT ALL PRIVILEGES ON *.* TO 'root'@'%'", "GRANT SELECT,INSERT ON `app`.`bookings` TO 'x'@'%'", "GRANT INSERT ON `app`.* TO 'x'@'%'",
      "GRANT SELECT ON *.* TO 'x'@'%'", "GRANT SELECT ON `mysql`.`user` TO 'x'@'%'", "GRANT SELECT ON `app`.`bookings` TO 'x'@'%' WITH GRANT OPTION",
      "GRANT 'app_writer'@'%' TO 'x'@'%'", "GRANT UPDATE ON `app`.`bookings` TO 'x'@'%'", "GRANT CREATE USER ON *.* TO 'x'@'%'",
    ]) expect(grantsProblem([usage, bad]), bad).not.toBeNull();
    expect(grantsProblem([])).not.toBeNull();
    expect(grantsProblem([usage])).not.toBeNull();
  });

  it("uses its own pool of at most 3 connections from LOOKUP_DATABASE_URL only, checks the grants first, and closes it when they aren't read-only", async () => {
    const { lookupPool, closeLookupPool, LOOKUP_CONNECTIONS } = await import("./lookupDatabase");
    expect(LOOKUP_CONNECTIONS).toBe(3);
    const made: string[] = [];
    let grants = ["GRANT USAGE ON *.* TO 'u'@'%'", "GRANT SELECT ON `app`.`bookings` TO 'u'@'%'"];
    let ended = 0;
    const create = (uri: string) => { made.push(uri); return { query: async () => [grants.map((line) => ({ "Grants for u@%": line }))], end: async () => { ended++; } } as any; };
    const env = { LOOKUP_DATABASE_URL: "mysql://u:invented@127.0.0.1:1/app", DATABASE_URL: "mysql://abc.root:main@127.0.0.1:1/app" };
    expect("pool" in await lookupPool({ env, create, nowMs: 1 })).toBe(true);
    expect(made).toEqual([env.LOOKUP_DATABASE_URL]);
    await closeLookupPool();
    grants = ["GRANT ALL PRIVILEGES ON *.* TO 'u'@'%'"];
    expect(await lookupPool({ env, create, nowMs: 2 })).toMatchObject({ problem: expect.stringMatching(/other than reading|system tables/) });
    expect(ended).toBe(2);
    expect(await lookupPool({ env: { DATABASE_URL: env.DATABASE_URL }, create, nowMs: 3 })).toMatchObject({ problem: expect.stringMatching(/isn't set/) });
    expect(made).toHaveLength(2); // never a pool from DATABASE_URL
    const source = (await import("node:fs")).readFileSync("server/maya/lookupDatabase.ts", "utf8");
    expect(source).toMatch(/connectionLimit: LOOKUP_CONNECTIONS/);
    expect(source).toMatch(/multipleStatements: false/);
  });

  it("reads only inside the database's read-only snapshot with the 20-second limit; if the snapshot can't start, nothing runs (no other transaction)", async () => {
    const { runReadOnlyLookup, SNAPSHOT_START, LOOKUP_SECONDS } = await import("./dataLookup");
    expect(LOOKUP_SECONDS).toBe(20);
    const sent: string[] = [];
    let destroyed = 0;
    const connection = {
      query: async (sql: string) => { sent.push(sql); if (sql === SNAPSHOT_START) throw new Error("snapshot not available"); return [[{ ms: 0 }]]; },
      connection: { query: () => { throw new Error("the statement must not run"); } },
      destroy: () => { destroyed++; }, release: () => {},
    };
    const result = await runReadOnlyLookup({ getConnection: async () => connection } as any, "SELECT 1");
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/snapshot couldn't be started/) });
    expect(sent).toContain("SET SESSION max_execution_time = 20000");
    expect(sent.filter((sql) => /START TRANSACTION/i.test(sql))).toEqual([SNAPSHOT_START]);
    expect(destroyed).toBe(1);
    expect((await import("node:fs")).readFileSync("server/maya/dataLookup.ts", "utf8").match(/START TRANSACTION/g)).toHaveLength(1);
  });
});
