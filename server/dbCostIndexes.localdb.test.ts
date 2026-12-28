// Database cost indexes (owner-approved 2026-12-28) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a
// local throwaway database (mysql://root@127.0.0.1:<port>/<db>); it works in its own scratch database next to it.
// Proves, with the exact migration files and the real migration runner:
//  - migrations 0103-0111 apply once, then skip on the next deploy, and recover if a deploy stopped half way;
//  - the runner refuses an index of the same name with other columns (no silent drift);
//  - the phone column gives exactly what the old phone expression gives, for every phone format;
//  - the UNCHANGED query texts in the app pick up the new indexes (phone search, lead list, board cards, minute checks).
// Invented 555 numbers only.
import { createHash } from "crypto";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
import type { MigrationDb } from "./migrations/contracts";
import { ManagedMigrationError, runManagedMigrations } from "./migrations/managedRunner";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
const SCRATCH = "dbcost_index_check";
const IDS = [
  "0103_add_webhook_events_source_type_index",
  "0104_add_ops_chat_messages_lookup_indexes",
  "0105_add_conversation_sessions_phone10",
  "0106_add_conversation_sessions_phone10_index",
  // Thread speed (owner-approved 2026-12-28, "Staging and index"): a thread's replies by parent.
  "0107_add_ops_chat_messages_thread_parent_index",
  // Scheduled-job status check (owner-approved 2026-12-28, separate release): a job's newest log row by name and time.
  "0108_add_cron_heartbeats_job_ran_index",
  // Database cost round 2 (owner-approved 2026-12-28, Release B): dashboard dates, unanswered texts, the 2-minute sent-text
  // check, voice calls by conversation / date / caller, and a conversation's task cards.
  "0109_add_conversation_sessions_cost_indexes",
  "0110_add_voice_calls_lookup_indexes",
  "0111_add_ops_chat_messages_session_action_index",
];
const migrations = path.resolve(process.cwd(), "server", "versioned-migrations");
const quiet = { info: () => undefined, error: () => undefined };
let admin: mysql.Connection;
let pool: mysql.Pool;
let directory: string;
const db: MigrationDb = { query: (sql, params) => pool.query(sql, params as any[]) };
const migrate = () => runManagedMigrations({ db, migrationsDirectory: directory, logger: quiet });

async function tableFromBaseSchema(table: string): Promise<string> {
  const schema = await readFile(path.resolve(process.cwd(), "docs", "claude", "staging", "staging-base-schema.sql"), "utf8");
  const start = schema.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\` (`);
  if (start < 0) throw new Error(`no ${table} in base schema`);
  return schema.slice(start, schema.indexOf("\n);", start) + 3);
}
async function plan(sql: string, params: unknown[] = []): Promise<string> {
  const [rows]: any = await pool.query(`EXPLAIN ${sql}`, params);
  return rows.map((row: any) => `${row.id} ${row["access object"] ?? ""}`).join(" | ");
}
async function indexNames(table: string): Promise<string[]> {
  const [rows]: any = await pool.query(`SHOW INDEX FROM \`${table}\``);
  return Array.from(new Set(rows.map((row: any) => String(row.Key_name)))).sort() as string[];
}
async function freshTables() {
  for (const table of ["webhook_events", "ops_chat_messages", "conversation_sessions", "cron_heartbeats", "voice_calls", "app_versioned_migration_ledger"]) await pool.query(`DROP TABLE IF EXISTS \`${table}\``);
  // webhook_events is not in the base schema (production made it by hand): the indexes the owner listed from production.
  await pool.query(`CREATE TABLE webhook_events (id BIGINT AUTO_INCREMENT PRIMARY KEY, source VARCHAR(32), event_type VARCHAR(64),
    event_id VARCHAR(255), from_phone VARCHAR(32), to_phone VARCHAR(32), raw_payload LONGTEXT, processed TINYINT DEFAULT 0,
    processed_at DATETIME NULL, created_at DATETIME, KEY idx_from_phone (from_phone), KEY idx_processed (processed),
    KEY idx_event_id (event_id), KEY idx_created_at (created_at))`);
  await pool.query(await tableFromBaseSchema("ops_chat_messages"));
  for (const [name, columns] of [["idx_ocm_job", "cleanerJobId"], ["idx_ocm_channel", "channel"], ["idx_ocm_created_at", "createdAt"], ["idx_ocm_channel_created_at", "channel`,`createdAt"]]) {
    await pool.query(`CREATE INDEX \`${name}\` ON \`ops_chat_messages\` (\`${columns}\`)`);
  }
  await pool.query(await tableFromBaseSchema("conversation_sessions"));
  await pool.query(await tableFromBaseSchema("cron_heartbeats"));
  await pool.query(await tableFromBaseSchema("voice_calls"));
}
/** Same rows with the new index as with a whole-table read (rows sorted, so only membership and values count). */
async function sameRowsAs(sql: string, params: unknown[], table: string, index: string): Promise<number> {
  const sorted = (rows: any[]) => rows.map(row => JSON.stringify(row)).sort();
  const [withIndex]: any = await pool.query(sql, params);
  const [whole]: any = await pool.query(sql.replace(/\/\*\+[^*]*\*\/ /, "").replace(`FROM ${table}`, `FROM ${table} IGNORE INDEX (${index})`), params);
  expect(sorted(withIndex)).toEqual(sorted(whole));
  return withIndex.length;
}
run("database cost indexes on a real local TiDB", () => {
  beforeAll(async () => {
    admin = await mysql.createConnection({ uri: url! });
    await admin.query(`CREATE DATABASE IF NOT EXISTS \`${SCRATCH}\``);
    pool = mysql.createPool({ uri: url!.replace(/\/[^/?]+(\?|$)/, `/${SCRATCH}$1`), connectionLimit: 1 }); // one connection: the migration lock belongs to the connection that took it
    // Only the four new migrations, copied byte for byte with the real manifest entries.
    directory = await mkdtemp(path.join(os.tmpdir(), "dbcost-indexes-"));
    const manifest = JSON.parse(await readFile(path.join(migrations, "manifest.json"), "utf8"));
    manifest.migrations = manifest.migrations.filter((entry: { id: string }) => IDS.includes(entry.id));
    expect(manifest.migrations.map((entry: { id: string }) => entry.id)).toEqual(IDS);
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
    for (const entry of manifest.migrations) {
      for (const file of [entry.sqlFile, entry.postconditionsFile]) await writeFile(path.join(directory, file), await readFile(path.join(migrations, file)));
      const sql = await readFile(path.join(migrations, entry.sqlFile));
      expect(createHash("sha256").update(sql).digest("hex")).toBe(entry.sha256);
    }
  });
  afterAll(async () => {
    await pool?.end();
    if (admin) { await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH}\``); await admin.end(); }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("applies once, then skips on every later deploy, and leaves existing indexes alone", async () => {
    await freshTables();
    expect(await migrate()).toEqual(IDS.map(id => ({ id, outcome: "applied" })));
    expect(await migrate()).toEqual(IDS.map(id => ({ id, outcome: "skipped" })));
    expect(await indexNames("webhook_events")).toEqual(["PRIMARY", "idx_created_at", "idx_event_id", "idx_from_phone", "idx_processed", "ix_webhook_events_source_type"]);
    expect(await indexNames("ops_chat_messages")).toEqual(expect.arrayContaining([
      "idx_ocm_channel", "idx_ocm_channel_created_at", "idx_ocm_created_at", "idx_ocm_job",
      "ix_ocm_author_role_created", "ix_ocm_card_status", "ix_ocm_channel_quick_action", "ix_ocm_thread_parent_created"]));
    expect(await indexNames("conversation_sessions")).toContain("ix_conversation_sessions_phone10");
    expect(await indexNames("cron_heartbeats")).toEqual(["PRIMARY", "ix_cron_heartbeats_job_ran"]);
    expect(await indexNames("conversation_sessions")).toEqual(expect.arrayContaining([
      "ix_conversation_sessions_created_source", "ix_conversation_sessions_source_resolved", "ix_conversation_sessions_role_resolved_ts"]));
    expect(await indexNames("voice_calls")).toEqual(expect.arrayContaining([
      "PRIMARY", "ix_voice_calls_caller_phone", "ix_voice_calls_created", "ix_voice_calls_session_created"]));
    expect(await indexNames("ops_chat_messages")).toContain("ix_ocm_session_quick_action");
  });

  it("recovers without re-running SQL when a deploy stopped after the indexes were made", async () => {
    await freshTables();
    for (const entry of IDS) {
      const sql = await readFile(path.join(migrations, `${entry}.sql`), "utf8");
      for (const statement of sql.split("--> statement-breakpoint")) if (statement.trim()) await pool.query(statement);
    }
    expect(await migrate()).toEqual(IDS.map(id => ({ id, outcome: "recovered" })));
  });

  it("refuses an index with the same name but other columns (no silent drift)", async () => {
    await freshTables();
    await pool.query("CREATE INDEX `ix_webhook_events_source_type` ON `webhook_events` (`source`)");
    await expect(migrate()).rejects.toBeInstanceOf(ManagedMigrationError);
  });

  it("refuses when the table is missing (staging without webhook_events stops the deploy instead of guessing)", async () => {
    await freshTables();
    await pool.query("DROP TABLE webhook_events");
    await expect(migrate()).rejects.toBeInstanceOf(ManagedMigrationError);
  });

  it("phone column equals the old phone expression for every format, and the unchanged queries use the indexes", async () => {
    await freshTables();
    expect((await migrate()).map(result => result.outcome)).toEqual(IDS.map(() => "applied"));
    const phones = ["+15555550101", "(555) 555-0102", "555.555.0103", "15555550104", "5550105", "", "thumbtack-sms-1766590000",
      "+1 555 555 0106 ext 9", "+447700900123", "555-555-0107 "];
    const many = Array.from({ length: 3000 }, (_, n) => `+1555${String(1000000 + n).slice(-7)}`);
    await pool.query("INSERT INTO conversation_sessions (leadPhone, messageHistory) VALUES ?", [[...phones, ...many].map(phone => [phone, "[]"])]);
    const [mismatch]: any = await pool.query(
      "SELECT COUNT(*) AS n FROM conversation_sessions WHERE NOT (leadPhone10 <=> RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10))");
    expect(Number(mismatch[0].n)).toBe(0);
    await pool.query("ANALYZE TABLE conversation_sessions");
    // The exact text the app sends today (thumbtackLeadRouter, webhooks, routers, ...). No code change needed for these.
    const phoneSql = "SELECT id, isBooked, bookedByAgentName FROM conversation_sessions WHERE RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) = ? ORDER BY id DESC LIMIT 1";
    expect(await plan(phoneSql, ["5555550102"])).toContain("ix_conversation_sessions_phone10");
    const [found]: any = await pool.query(phoneSql, ["5555550102"]);
    expect(found).toHaveLength(1);
    expect(await plan("SELECT id FROM conversation_sessions WHERE RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) IN (?, ?)", ["5555550101", "5555550103"]))
      .toContain("ix_conversation_sessions_phone10");

    await pool.query("INSERT INTO webhook_events (source, event_type, raw_payload) VALUES ?",
      [Array.from({ length: 5000 }, (_, n) => n % 50 ? ["openphone", "message.received", "{}"] : ["thumbtack", "NegotiationCreatedV4", "{}"])]);
    await pool.query("INSERT INTO ops_chat_messages (channel, authorRole, authorName, body, quickAction, cardStatus) VALUES ?",
      [Array.from({ length: 20000 }, (_, n) => [n % 3 ? "command" : "sales", n % 2 ? "agent" : "staff", "Test", "x",
        n % 50 === 0 ? "new_lead" : n % 50 === 1 ? "lockout_card" : n % 10 === 2 ? "madison_sms_draft" : null, n % 40 ? "dismissed" : "active"])]);
    await pool.query("ANALYZE TABLE webhook_events");
    // One reply in ten is in a thread (200 threads), like the board.
    await pool.query("UPDATE ops_chat_messages SET threadParentId = id % 200 + 1 WHERE id % 10 = 3");
    await pool.query("ANALYZE TABLE ops_chat_messages");
    expect(await plan("SELECT id FROM webhook_events WHERE source = 'thumbtack' AND event_type = 'NegotiationCreatedV4' ORDER BY id DESC LIMIT 100"))
      .toContain("ix_webhook_events_source_type");
    expect(await plan("SELECT id, metadata, sessionId FROM ops_chat_messages WHERE channel = 'command' AND quickAction = 'new_lead' ORDER BY id DESC LIMIT 500"))
      .toContain("ix_ocm_channel_quick_action");
    expect(await plan("SELECT * FROM ops_chat_messages WHERE channel = 'command' AND quickAction = 'madison_sms_draft' AND cardStatus = 'active'"))
      .toContain("ix_ocm_card_status");
    expect(await plan("SELECT id FROM ops_chat_messages WHERE quickAction IN ('lockout_card', 'emergency_card') AND cardStatus = 'active' ORDER BY id LIMIT 50"))
      .toContain("ix_ocm_card_status");
    expect(await plan("SELECT id FROM ops_chat_messages WHERE authorRole = 'agent' AND metadata LIKE '%\"agentFollowThrough\"%' AND createdAt >= NOW() - INTERVAL 7 DAY AND createdAt <= NOW() - INTERVAL 15 MINUTE ORDER BY id ASC LIMIT 20"))
      .toContain("ix_ocm_author_role_created");
    // Opening a thread (getThreadReplies) reads its replies by parent, oldest first: now through the new index.
    expect(await plan("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY createdAt", [17]))
      .toContain("ix_ocm_thread_parent_created");

    // Scheduled-job status: the watchdog, the health check, Sync Health and the field-jobs badge all read a job's newest
    // log row (unchanged query). Five jobs, 30,000 rows kept (nothing deleted): it now reads one index entry, not the table.
    const names = ["field-mgmt", "eta-call-trigger", "native-field-jobs", "nightly-sync", "silence-followup"];
    await pool.query("INSERT INTO cron_heartbeats (jobName, resultSummary, didWork, ranAt) VALUES ?",
      [Array.from({ length: 30000 }, (_, n) => [names[n % 5], `tick ${n}`, n % 2, new Date(Date.UTC(2026, 11, 1) + n * 60_000)])]);
    await pool.query("ANALYZE TABLE cron_heartbeats");
    const newestSql = "SELECT ranAt, resultSummary FROM cron_heartbeats WHERE jobName = ? ORDER BY ranAt DESC LIMIT 1";
    expect(await plan(newestSql, ["eta-call-trigger"])).toContain("ix_cron_heartbeats_job_ran");
    const [newest]: any = await pool.query(newestSql, ["eta-call-trigger"]);
    const [byScan]: any = await pool.query("SELECT ranAt, resultSummary FROM cron_heartbeats IGNORE INDEX (ix_cron_heartbeats_job_ran) WHERE jobName = ? ORDER BY ranAt DESC LIMIT 1", ["eta-call-trigger"]);
    expect(newest).toEqual(byScan);
    expect(newest[0].resultSummary).toBe("tick 29996");
    const [count]: any = await pool.query("SELECT COUNT(*) AS n FROM cron_heartbeats");
    expect(Number(count[0].n)).toBe(30000);
  });

  it("round 2 indexes: the unchanged app queries use them and return exactly the same rows (nothing deleted)", async () => {
    await freshTables();
    expect((await migrate()).map(result => result.outcome)).toEqual(IDS.map(() => "applied"));
    const DAY = 86_400_000, now = Date.UTC(2026, 11, 28, 12), sources = ["thumbtack", "form", "cs-inbound", "widget", "cs-inbound-cleaner", "cs_initiated", "bark", "inbound-sms"];
    // 17,000 invented conversations over 700 days (like production): every 8th unresolved, the newest few still waiting on a reply.
    // Each with a ~1.5 KB text history, about the production average (a whole-table read there costs ~420 RU).
    const history = JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "Invented message text. ".repeat(6), ts: i })));
    const rows = Array.from({ length: 17000 }, (_, n) => {
      const created = new Date(now - (17000 - n) * (700 * DAY / 17000));
      const source = sources[n % sources.length];
      return [`+1555${String(1000000 + n).slice(-7)}`, source, n % 7 ? null : "google", n % 11 ? null : `g${n}`, n % 13 === 0 ? 1 : 0, history,
        created, n % 8 === 0 || n % 48 === 2 || n % 48 === 13 ? null : created.getTime(), n % 3 ? "assistant" : "user", created.getTime(), n % 5 ? "QUOTE_SENT" : "BOOKED"];
    });
    for (let i = 0; i < rows.length; i += 2000) {
      await pool.query(`INSERT INTO conversation_sessions (leadPhone, leadSource, utmSource, gclid, isBooked, messageHistory, createdAt, csResolvedAt,
        lastMessageRole, lastCustomerMessageTs, stage) VALUES ?`, [rows.slice(i, i + 2000)]);
    }
    await pool.query("ANALYZE TABLE conversation_sessions");
    const notLead = "(leadSource IS NULL OR leadSource NOT IN ('cs-inbound', 'cs-inbound-cleaner', 'cs_initiated', 'hiring_interview', 'review_request'))";
    const from = new Date(now - 30 * DAY), to = new Date(now);
    const checks: Array<[string, unknown[], string]> = [
      // Dashboard numbers (dashboardOverview): sources and count for the last 30 days.
      [`SELECT leadSource, utmSource, gclid, COUNT(*) AS n FROM conversation_sessions WHERE createdAt >= ? AND createdAt <= ? AND ${notLead} GROUP BY leadSource, utmSource, gclid`, [from, to], "ix_conversation_sessions_created_source"],
      [`SELECT COUNT(*) AS n FROM conversation_sessions WHERE createdAt >= ? AND createdAt <= ? AND ${notLead}`, [from, to], "ix_conversation_sessions_created_source"],
      // Lead board: leads from the last 7 days not yet on the list (findUnlistedLeads).
      [`SELECT id, leadPhone, leadSource, createdAt FROM conversation_sessions WHERE createdAt >= ? AND isBooked = 0 AND leadSource IN ('form', 'widget', 'thumbtack', 'bark', 'inbound-sms') ORDER BY createdAt DESC LIMIT 400`, [new Date(now - 7 * DAY)], "ix_conversation_sessions_created_source"],
      // Nurture enrollment (every 5 minutes): newest leads after the go-live cutoff.
      [`SELECT id, leadPhone, createdAt, stage FROM conversation_sessions WHERE ${notLead} AND createdAt > '2026-05-03 13:17:00' ORDER BY createdAt DESC LIMIT 100`, [], "ix_conversation_sessions_created_source"],
      // Unanswered-texts badge (getUnansweredCsCount): open customer-service conversations. TiDB's planner keeps a whole-table
      // read here on its own, so the code names the index with a comment hint (a hint for a missing index is only a warning).
      ["SELECT /*+ USE_INDEX(conversation_sessions, ix_conversation_sessions_source_resolved) */ id, leadPhone, messageHistory FROM conversation_sessions WHERE (leadSource = 'cs-inbound' OR leadSource = 'cs-inbound-cleaner' OR leadSource = 'cs_initiated') AND csResolvedAt IS NULL", [], "ix_conversation_sessions_source_resolved"],
      // The 2-minute sent-text check: conversations still waiting on a reply in the last 30 days.
      ["SELECT id, leadPhone FROM conversation_sessions WHERE lastMessageRole = 'user' AND csResolvedAt IS NULL AND lastCustomerMessageTs >= ? LIMIT 50", [now - 30 * DAY], "ix_conversation_sessions_role_resolved_ts"],
    ];
    for (const [sql, params, index] of checks) {
      expect(await plan(sql, params), sql).toContain(index);
      expect(await sameRowsAs(sql, params, "conversation_sessions", index), sql).toBeGreaterThan(0);
    }

    // 5,600 invented voice calls, most linked to a conversation.
    await pool.query("INSERT INTO voice_calls (vapiCallId, sessionId, callerPhone, outcome, createdAt) VALUES ?",
      [Array.from({ length: 5600 }, (_, n) => [`call-${n}`, n % 4 ? (n * 3) % 17000 + 1 : null, `+1555${String(2000000 + (n % 3000)).slice(-7)}`,
        n % 9 ? "no_action" : "booked", new Date(now - (5600 - n) * (500 * DAY / 5600))])]);
    await pool.query("ANALYZE TABLE voice_calls");
    const sessionIds = [4, 7, 10, 301, 3001, 9001, 16999];
    const callChecks: Array<[string, unknown[], string]> = [
      // Calls page and Command Chat call list (voice.listCalls): newest 50, with the caller's name.
      ["SELECT voice_calls.id, voice_calls.vapiCallId, voice_calls.sessionId, voice_calls.callerPhone, voice_calls.createdAt, conversation_sessions.leadName FROM voice_calls LEFT JOIN conversation_sessions ON voice_calls.sessionId = conversation_sessions.id ORDER BY voice_calls.createdAt DESC LIMIT 50 OFFSET 0", [], "ix_voice_calls_created"],
      // Text list and CS inbox: each conversation's latest call.
      [`SELECT sessionId, MAX(UNIX_TIMESTAMP(createdAt) * 1000) AS latestCallTs FROM voice_calls WHERE sessionId IN (${sessionIds.join(", ")}) GROUP BY sessionId`, [], "ix_voice_calls_session_created"],
      // Missed calls and call notes: calls from one caller.
      ["SELECT id, vapiCallId, createdAt FROM voice_calls WHERE callerPhone IN (?, ?)", ["+15552000017", "+15552000300"], "ix_voice_calls_caller_phone"],
    ];
    for (const [sql, params, index] of callChecks) {
      expect(await plan(sql, params), sql).toContain(index);
      expect(await sameRowsAs(sql, params, "voice_calls", index), sql).toBeGreaterThan(0);
    }
    // The text list's "has this conversation had a call" test (EXISTS) now looks each conversation up by sessionId.
    expect(await plan("SELECT id FROM conversation_sessions cs WHERE cs.id IN (4, 7, 10) AND EXISTS (SELECT 1 FROM voice_calls vc WHERE vc.sessionId = cs.id)"))
      .toContain("ix_voice_calls_session_created");

    // A conversation's task cards after Instinct replies (booking autopilot): no channel condition, by conversation.
    await pool.query("INSERT INTO ops_chat_messages (channel, authorRole, authorName, body, quickAction, sessionId, metadata) VALUES ?",
      [Array.from({ length: 20000 }, (_, n) => [n % 3 ? "command" : "sales", "agent", "Test", "x", n % 5 ? "new_lead" : "claude_customer_task", n % 2000 + 1, `{"n":${n}}`])]);
    await pool.query("ANALYZE TABLE ops_chat_messages");
    const taskSql = "SELECT id, metadata FROM ops_chat_messages WHERE sessionId = ? AND quickAction = 'claude_customer_task' ORDER BY id DESC LIMIT 20";
    expect(await plan(taskSql, [1001])).toContain("ix_ocm_session_quick_action");
    const [tasks]: any = await pool.query(taskSql, [1001]);
    const [tasksWhole]: any = await pool.query(taskSql.replace("FROM ops_chat_messages", "FROM ops_chat_messages IGNORE INDEX (ix_ocm_session_quick_action)"), [1001]);
    expect(tasks).toEqual(tasksWhole);
    expect(tasks.length).toBeGreaterThan(0);

    // Release order does not matter: a comment hint naming an index that is not there yet runs normally (warning only).
    const [hinted]: any = await pool.query("SELECT /*+ USE_INDEX(conversation_sessions, ix_not_made_yet) */ COUNT(*) AS n FROM conversation_sessions");
    expect(Number(hinted[0].n)).toBe(17000);

    // Nothing deleted: every invented row is still there.
    for (const [table, n] of [["conversation_sessions", 17000], ["voice_calls", 5600], ["ops_chat_messages", 20000]] as const) {
      const [count]: any = await pool.query(`SELECT COUNT(*) AS n FROM ${table}`);
      expect(Number(count[0].n)).toBe(n);
    }
  });
});
