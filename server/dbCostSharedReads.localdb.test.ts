// Database cost Release A (owner-approved 2026-12-28) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a
// local throwaway database (mysql://root@127.0.0.1:<port>/<db>); it works in its own scratch database next to it.
// Proves, with invented 555 numbers only:
//  - normalized phone matching (leadPhone10) returns exactly the same conversations as the plain phone lookups did, for
//    every lookup shape changed in this release and every phone format;
//  - the phone-index hint returns the same rows and makes TiDB use the index even with statistics made before the index
//    existed (the Step 0 situation);
//  - the unanswered-texts read returns the same rows and value types as the earlier query, through its index once
//    migration 0109 exists, and still works (a warning only) before it does;
//  - the thread list returns the same replies in the same order through the thread index.
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { and, asc, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { conversationSessions, opsChatMessages } from "../drizzle/schema";
import { PHONE10_INDEX_HINT, phone10Of, samePhone10 } from "./leads/phone10";
import { readOpenCsSessions } from "./leads/openCsSessions";
import { normalizePhoneLegacy } from "./utils/phone";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
const SCRATCH = "dbcost_reads_check";
let admin: mysql.Connection;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;

// Every stored phone shape seen in conversations, for three people plus odd values.
const STORED = [
  "+15550100001", "5550100001", "15550100001", "(555) 010-0001", "555-010-0001", "+1 555 010 0001",
  "+15550100002", "5550100002", "555.010.0002",
  "+15550100003",
  "5550100", "0100", "", "+447700900123", "447700900123", "+15550100001 ext 9",
];
// Every phone shape the app looks up with.
const ASKED = [...STORED, "+15550100009", "5550100009", "15550100002", "+1 (555) 010-0003", "555 010 0003"];
const SOURCES = ["cs-inbound", "cs-inbound-cleaner", "cs_initiated", "thumbtack", "website", "hiring", "hiring_interview"];
const STAGES = ["QUOTE_SENT", "BOOKED", "RESOLVED"];

const ids = (rows: Array<{ id: number }>) => rows.map(row => Number(row.id)).sort((a, b) => a - b);
async function plan(query: string): Promise<string> {
  const [rows]: any = await pool.query(`EXPLAIN ${query}`);
  return rows.map((row: any) => `${row.id} ${row["access object"] ?? ""}`).join(" | ");
}
async function warnings(query: string): Promise<string[]> {
  const conn = await pool.getConnection();
  try {
    await conn.query(query);
    const [rows]: any = await conn.query("SHOW WARNINGS");
    return rows.map((row: any) => String(row.Message));
  } finally {
    conn.release();
  }
}

run("Release A on a real local TiDB: same conversations, through the indexes", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    const source = parsed.pathname.slice(1);
    admin = await mysql.createConnection({ host: parsed.hostname, port: Number(parsed.port), user: decodeURIComponent(parsed.username), multipleStatements: false });
    await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH}\``);
    await admin.query(`CREATE DATABASE \`${SCRATCH}\``);
    // Same table definitions as the app's own database (all migrations up to 0108), without its rows.
    await admin.query(`CREATE TABLE \`${SCRATCH}\`.conversation_sessions LIKE \`${source}\`.conversation_sessions`);
    await admin.query(`CREATE TABLE \`${SCRATCH}\`.ops_chat_messages LIKE \`${source}\`.ops_chat_messages`);
    pool = mysql.createPool({ host: parsed.hostname, port: Number(parsed.port), user: decodeURIComponent(parsed.username), database: SCRATCH, connectionLimit: 4 });
    db = drizzle(pool);
    // The production situation before Step 0: the phone index is added after the table's statistics were made.
    await pool.query("DROP INDEX ix_conversation_sessions_phone10 ON conversation_sessions");
    const sessions: any[] = [];
    let n = 0;
    for (let copy = 0; copy < 140; copy++) {
      for (const phone of STORED) {
        n++;
        const filler = copy > 2;
        sessions.push([
          filler ? `+1555${String(2000000 + n).padStart(7, "0")}` : phone,
          n % 5 === 0 ? null : `Invented ${n}`,
          SOURCES[n % SOURCES.length],
          STAGES[n % STAGES.length],
          n % 4 === 0 ? null : 1_790_000_000_000 + n,
          JSON.stringify([{ role: "user", content: `invented text ${n}`, ts: 1_790_000_000_000 + n }]),
          1_790_000_000_000 + n,
          new Date(Date.UTC(2026, 10, 1) + n * 60_000),
        ]);
      }
    }
    for (let i = 0; i < sessions.length; i += 500) {
      await pool.query(
        `INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, csResolvedAt, messageHistory, lastCustomerReplyAt, createdAt) VALUES ?`,
        [sessions.slice(i, i + 500)],
      );
    }
    const messages: any[] = [];
    for (let m = 1; m <= 6000; m++) {
      messages.push([m % 3 === 0 ? "dispatch" : "command", `Invented ${m % 7}`, `invented message ${m}`, m > 300 && m % 7 === 0 ? (m % 300) + 1 : null, new Date(Date.UTC(2026, 10, 1) + m * 1000)]);
    }
    for (let i = 0; i < messages.length; i += 1000) {
      await pool.query(`INSERT INTO ops_chat_messages (channel, authorName, body, threadParentId, createdAt) VALUES ?`, [messages.slice(i, i + 1000)]);
    }
    await pool.query("ANALYZE TABLE conversation_sessions");
    await pool.query("ANALYZE TABLE ops_chat_messages");
    await pool.query("CREATE INDEX ix_conversation_sessions_phone10 ON conversation_sessions (leadPhone10)");
  });

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH}\``);
      await admin.end();
    }
  });

  it("plain equality lookups (texts, calls, staff replies, names, reconciliation): adding the phone column never changes the conversations", async () => {
    let compared = 0;
    for (const phone of ASKED) {
      const before = await db.select({ id: conversationSessions.id }).from(conversationSessions).where(eq(conversationSessions.leadPhone, phone));
      const after = await db.select({ id: conversationSessions.id }).from(conversationSessions).where(and(eq(conversationSessions.leadPhone, phone), samePhone10([phone])));
      expect(ids(after), phone).toEqual(ids(before));
      // With other conditions beside it, as in the inbound-text and call lookups.
      for (const source of SOURCES) {
        const b2 = await db.select({ id: conversationSessions.id }).from(conversationSessions).where(and(eq(conversationSessions.leadPhone, phone), eq(conversationSessions.leadSource, source)));
        const a2 = await db.select({ id: conversationSessions.id }).from(conversationSessions).where(and(eq(conversationSessions.leadPhone, phone), samePhone10([phone]), eq(conversationSessions.leadSource, source)));
        expect(ids(a2), `${phone} ${source}`).toEqual(ids(b2));
      }
      const b3 = await db.select({ id: conversationSessions.id }).from(conversationSessions).where(and(eq(conversationSessions.leadPhone, phone), ne(conversationSessions.stage, "RESOLVED" as any)));
      const a3 = await db.select({ id: conversationSessions.id }).from(conversationSessions).where(and(eq(conversationSessions.leadPhone, phone), samePhone10([phone]), ne(conversationSessions.stage, "RESOLVED" as any)));
      expect(ids(a3), phone).toEqual(ids(b3));
      // Raw form (staff no-reply check, call parity), newest first with a limit: same rows in the same order.
      const [rb]: any = await pool.query("SELECT id FROM conversation_sessions WHERE leadPhone = ? ORDER BY updatedAt DESC, id DESC LIMIT 5", [phone]);
      const [ra]: any = await pool.query("SELECT id FROM conversation_sessions WHERE leadPhone = ? AND leadPhone10 IN (?) ORDER BY updatedAt DESC, id DESC LIMIT 5", [phone, phone10Of(phone)]);
      expect(ra.map((r: any) => r.id), phone).toEqual(rb.map((r: any) => r.id));
      compared += before.length;
    }
    expect(compared).toBeGreaterThan(30);
  });

  it("timeline and inbound-text lookups (exact, normalized or same last digits): adding the phone column never changes the conversations", async () => {
    let matched = 0;
    for (const phone of ASKED) {
      // getTimeline / sendMessage shape.
      const norm = normalizePhoneLegacy(phone);
      const digits = phone.replace(/[^\d]/g, "").slice(-10);
      if (phone.replace(/\D/g, "").length < 7) continue; // the procedure refuses shorter input
      const either = or(
        eq(conversationSessions.leadPhone, phone),
        norm ? eq(conversationSessions.leadPhone, norm) : sql`0`,
        sql`REGEXP_REPLACE(${conversationSessions.leadPhone}, '[^0-9]', '') LIKE ${`%${digits}`}`,
      );
      const before = await db.select({ id: conversationSessions.id }).from(conversationSessions).where(either);
      const after = await db.select({ id: conversationSessions.id }).from(conversationSessions)
        .where(and(either, digits.length === 10 ? samePhone10([phone, norm ?? phone, digits]) : undefined));
      expect(ids(after), phone).toEqual(ids(before));
      // Inbound text shape (webhook).
      const fromDigits = phone.replace(/[^\d]/g, "").slice(-10);
      const inbound = or(
        eq(conversationSessions.leadPhone, phone),
        sql`REGEXP_REPLACE(${conversationSessions.leadPhone}, '[^0-9]', '') LIKE ${`%${fromDigits}`}`,
      );
      const b2 = await db.select({ id: conversationSessions.id }).from(conversationSessions).where(inbound).orderBy(asc(conversationSessions.createdAt)).limit(50);
      const a2 = await db.select({ id: conversationSessions.id }).from(conversationSessions)
        .where(and(inbound, fromDigits.length === 10 ? samePhone10([phone, fromDigits]) : undefined)).orderBy(asc(conversationSessions.createdAt)).limit(50);
      expect(a2.map(r => r.id), phone).toEqual(b2.map(r => r.id));
      matched += before.length;
    }
    expect(matched).toBeGreaterThan(30);
  });

  it("the phone-index hint returns the same rows and uses the index even with statistics made before the index existed", async () => {
    const list = ["+15550100001", "5550100001", "15550100001", "+15550100002", "5550100002"];
    const where = `leadPhone IN (${list.map(p => `'${p}'`).join(", ")}) AND leadPhone10 IN (${Array.from(new Set(list.map(phone10Of))).map(p => `'${p}'`).join(", ")})`;
    const plainSql = `SELECT id FROM conversation_sessions WHERE ${where} ORDER BY updatedAt DESC LIMIT 3000`;
    const hint = new MySqlDialect().sqlToQuery(sql`${PHONE10_INDEX_HINT}`).sql;
    const hintedSql = `SELECT ${hint} id FROM conversation_sessions WHERE ${where} ORDER BY updatedAt DESC LIMIT 3000`;
    expect(hintedSql).toContain("/*+ USE_INDEX(conversation_sessions, ix_conversation_sessions_phone10) */");
    const [plainRows]: any = await pool.query(plainSql);
    const [hintedRows]: any = await pool.query(hintedSql);
    expect(ids(hintedRows)).toEqual(ids(plainRows));
    expect(plainRows.length).toBeGreaterThan(5);
    expect(await plan(hintedSql)).toContain("ix_conversation_sessions_phone10");
    // The batched lead-list form (the Thumbtack list).
    const batched = `SELECT ${"/*+ USE_INDEX(conversation_sessions, ix_conversation_sessions_phone10) */"} id, isBooked, bookedByAgentName, leadPhone10 AS phone10 FROM conversation_sessions WHERE leadPhone10 IN ('5550100001', '5550100003')`;
    expect(await plan(batched)).toContain("ix_conversation_sessions_phone10");
    const [b1]: any = await pool.query(batched);
    const [b2]: any = await pool.query("SELECT id FROM conversation_sessions WHERE leadPhone10 IN ('5550100001', '5550100003')");
    expect(ids(b1)).toEqual(ids(b2));
  });

  it("the unanswered-texts read returns the same rows and value types as before, and works before and after migration 0109", async () => {
    const before = await db
      .select({
        id: conversationSessions.id,
        leadName: conversationSessions.leadName,
        leadPhone: conversationSessions.leadPhone,
        messageHistory: conversationSessions.messageHistory,
        lastCustomerReplyAt: conversationSessions.lastCustomerReplyAt,
      })
      .from(conversationSessions)
      .where(and(or(
        eq(conversationSessions.leadSource, "cs-inbound"),
        eq(conversationSessions.leadSource, "cs-inbound-cleaner"),
        eq(conversationSessions.leadSource, "cs_initiated"),
      ), isNull(conversationSessions.csResolvedAt)));
    const sort = (rows: any[]) => [...rows].sort((a, b) => a.id - b.id);
    const withoutIndex = await readOpenCsSessions(db as any);
    expect(before.length).toBeGreaterThan(50);
    expect(sort(withoutIndex)).toEqual(sort(before));
    for (const row of withoutIndex) {
      expect(typeof row.id).toBe("number");
      expect(row.lastCustomerReplyAt === null || typeof row.lastCustomerReplyAt === "number").toBe(true);
      expect(typeof row.messageHistory).toBe("string");
    }
    // Before Release B: the hint names an index that is not there yet; TiDB only warns.
    // (Release B is now in the migrations, so the copied table has the index: take it away for this check.)
    await pool.query("DROP INDEX IF EXISTS ix_conversation_sessions_source_resolved ON conversation_sessions");
    expect(sort(await readOpenCsSessions(db as any))).toEqual(sort(before));
    const query = "SELECT /*+ USE_INDEX(conversation_sessions, ix_conversation_sessions_source_resolved) */ id FROM conversation_sessions WHERE (leadSource = 'cs-inbound' OR leadSource = 'cs-inbound-cleaner' OR leadSource = 'cs_initiated') AND csResolvedAt IS NULL";
    expect((await warnings(query)).join(" ")).toMatch(/ix_conversation_sessions_source_resolved/);
    // After Release B's index: same rows, read through it.
    await pool.query("CREATE INDEX ix_conversation_sessions_source_resolved ON conversation_sessions (leadSource, csResolvedAt)");
    try {
      expect(sort(await readOpenCsSessions(db as any))).toEqual(sort(before));
      expect(await plan(query)).toContain("ix_conversation_sessions_source_resolved");
    } finally {
      await pool.query("DROP INDEX ix_conversation_sessions_source_resolved ON conversation_sessions");
    }
  });

  it("the thread list returns the same replies in the same order through the thread index", async () => {
    const select = {
      threadParentId: opsChatMessages.threadParentId,
      id: opsChatMessages.id,
      body: opsChatMessages.body,
      authorName: opsChatMessages.authorName,
      createdAt: opsChatMessages.createdAt,
    };
    const where = and(eq(opsChatMessages.channel, "command"), isNotNull(opsChatMessages.threadParentId));
    const before = await db.select(select).from(opsChatMessages).where(where).orderBy(opsChatMessages.createdAt, desc(opsChatMessages.id));
    const after = await db.select(select).from(opsChatMessages, { useIndex: ["ix_ocm_thread_parent_created"] }).where(where).orderBy(opsChatMessages.createdAt, desc(opsChatMessages.id));
    expect(before.length).toBeGreaterThan(100);
    expect(after).toEqual(before);
    const built = db.select(select).from(opsChatMessages, { useIndex: ["ix_ocm_thread_parent_created"] }).where(where).orderBy(opsChatMessages.createdAt).toSQL();
    expect(built.sql).toContain("USE INDEX (ix_ocm_thread_parent_created)");
    const [explained]: any = await pool.query(`EXPLAIN ${built.sql}`, built.params);
    expect(explained.map((row: any) => String(row["access object"] ?? "")).join(" ")).toContain("ix_ocm_thread_parent_created");
  });
});
