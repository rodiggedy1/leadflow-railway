// lead_call_attempts + the lead list queries on a REAL local TiDB (invented people and 555 phone numbers only).
// Runs only when LEAD_CALLS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) that already has
// the base schema (conversation_sessions, agents, twilio_lead_bridges); the test creates lead_call_attempts from migration 0086.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { findUnlistedLeads, listLeadCalls, readLeadSessions, recordQuoCallEvent, saveLeadCallResult } from "./leadCallStore";
import { leadBoardState } from "./leadFollowUpRules";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();
const MIN = 60_000, DAY = 86_400_000;
const ids: Record<string, number> = {};

async function session(name: string, phone: string, extra: Record<string, unknown> = {}): Promise<number> {
  const row = { leadName: name, leadPhone: phone, stage: "QUOTE_SENT", messageHistory: "[]", leadSource: "form", createdAt: new Date(NOW - 2 * 3_600_000), ...extra };
  const columns = Object.keys(row);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
  return Number(result.insertId);
}

run("lead calls on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    await pool.query("DROP TABLE IF EXISTS lead_call_attempts");
    const ddl = readFileSync("server/versioned-migrations/0086_create_lead_call_attempts.sql", "utf8");
    await pool.query(ddl);
    await pool.query(ddl); // replay is harmless (IF NOT EXISTS)
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1215555%'");
    await pool.query("DELETE FROM twilio_lead_bridges WHERE leadPhone LIKE '+1215555%'");
    await pool.query("DELETE FROM agents WHERE email LIKE '%@example.test'");
    await pool.query("INSERT INTO agents (name, email, passwordHash, openPhoneUserId) VALUES ('Maria Test', 'maria@example.test', 'x', 'US-maria')");
    ids.dana = await session("Dana Test", "+12155550101");
    ids.eli = await session("Eli Test", "+12155550102", { leadSource: "inbound-sms", lastMessageRole: "user", lastCustomerReplyAt: NOW - 20 * MIN });
    ids.returning = await session("Old Customer", "+12155550103", { leadSource: "ai_call" });
    await session("Old Customer", "+12155550103", { leadSource: "form", createdAt: new Date(NOW - 90 * DAY) });
    ids.staff = await session("Cleaner", "+12155550104", { leadSource: "cs-inbound-cleaner" });
  });
  afterAll(async () => {
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1215555%'");
    await pool.query("DELETE FROM twilio_lead_bridges WHERE leadPhone LIKE '+1215555%'");
    await pool.query("DELETE FROM agents WHERE email LIKE '%@example.test'");
    await pool.end();
  });

  it("records a Quo call once across ringing, answered and completed events; a late ringing never undoes the result", async () => {
    const base = { id: "AC-lead-1", direction: "outgoing", to: ["+12155550101"], createdAt: new Date(NOW - 30 * MIN).toISOString(), userId: "US-maria" };
    expect(await recordQuoCallEvent(db, base, "call.initiated", NOW)).toBe(true);
    expect(await recordQuoCallEvent(db, { ...base, status: "completed", answeredAt: new Date(NOW - 29 * MIN).toISOString(), duration: 180 }, "call.completed", NOW)).toBe(true);
    expect(await recordQuoCallEvent(db, { ...base, status: "ringing" }, "call.ringing", NOW)).toBe(true);
    const [rows] = await pool.query("SELECT callKey, sessionId, leadPhone, agentName, outcome, durationSec FROM lead_call_attempts WHERE callKey = 'quo:AC-lead-1'") as any;
    expect(rows).toEqual([{ callKey: "quo:AC-lead-1", sessionId: ids.dana, leadPhone: "2155550101", agentName: "Maria Test", outcome: "answered", durationSec: 180 }]);
  });

  it("ignores calls with numbers that are not in LeadFlow", async () => {
    expect(await recordQuoCallEvent(db, { id: "AC-unknown", direction: "incoming", from: "+12155559999" }, "call.ringing", NOW)).toBe(false);
  });

  it("lists Quo and office-bridge calls together; office-side misses do not count; a saved bridge result is shown", async () => {
    await pool.query(`INSERT INTO twilio_lead_bridges (bridgeId, idempotencyKey, sessionId, leadPhone, leadName, state, failureCode, customerCallStartedAt, completedAt, createdAt)
      VALUES ('br-office', 'k1', ?, '+12155550102', 'Eli Test', 'failed', 'office_no-answer', NULL, NULL, ?),
             ('br-customer', 'k2', ?, '+12155550102', 'Eli Test', 'failed', 'customer_no-answer', ?, NULL, ?)`,
      [ids.eli, new Date(NOW - 50 * MIN), ids.eli, new Date(NOW - 40 * MIN), new Date(NOW - 41 * MIN)]);
    await saveLeadCallResult(db, { phone: "+12155550102", sessionId: ids.eli, callKey: "bridge:br-customer", result: "voicemail", byName: "Maria Test", byAgentId: null }, NOW);
    const calls = await listLeadCalls(db, { phones: ["+12155550102"], sessionIds: [ids.eli], sinceMs: NOW - DAY }, NOW);
    expect(calls.map(c => [c.callKey, c.outcome, c.result])).toEqual([["bridge:br-office", "office_missed", null], ["bridge:br-customer", "no_answer", "voicemail"]]);
    const state = leadBoardState({ receivedAtMs: NOW - 2 * 3_600_000, isBooked: false, isLost: false, optedOut: false, customerSpokeLast: true, lastCustomerMessageAtMs: NOW - 20 * MIN, attempts: calls }, NOW);
    expect(state).toMatchObject({ callCount: 1, group: "act_now", actNowReason: "replied" });
  });

  it("saves results: on a Quo call, and as a new call when nothing was recorded; refuses another lead's call and past callbacks", async () => {
    await saveLeadCallResult(db, { phone: "+12155550101", sessionId: ids.dana, callKey: "quo:AC-lead-1", result: "callback", callbackAtMs: NOW + DAY, note: "Wants Friday", byName: "Maria Test", byAgentId: 1 }, NOW);
    await expect(saveLeadCallResult(db, { phone: "+12155550102", sessionId: ids.eli, callKey: "quo:AC-lead-1", result: "talked", byName: "X", byAgentId: null }, NOW)).rejects.toThrow(/not found/);
    await expect(saveLeadCallResult(db, { phone: "+12155550101", sessionId: ids.dana, callKey: null, result: "callback", callbackAtMs: NOW - DAY, byName: "X", byAgentId: null }, NOW)).rejects.toThrow(/future/);
    const manual = await saveLeadCallResult(db, { phone: "+12155550101", sessionId: ids.dana, callKey: null, result: "voicemail", byName: "Maria Test", byAgentId: null }, NOW + MIN);
    expect(manual.callKey).toMatch(/^manual:/);
    const calls = await listLeadCalls(db, { phones: ["+12155550101"], sessionIds: [ids.dana], sinceMs: NOW - DAY }, NOW + MIN);
    expect(calls.map(c => [c.source, c.result, c.resultNote])).toEqual([["quo", "callback", "Wants Friday"], ["manual", "voicemail", null]]);
    const state = leadBoardState({ receivedAtMs: NOW - 2 * 3_600_000, isBooked: false, isLost: false, optedOut: false, customerSpokeLast: false, lastCustomerMessageAtMs: null, attempts: calls }, NOW + MIN);
    expect(state).toMatchObject({ group: "follow_up", callbackAtMs: NOW + DAY });
  });

  it("reads conversations by id and by phone, and finds new leads that are not on the list (not returning customers or staff)", async () => {
    const sessions = await readLeadSessions(db, { sessionIds: [ids.dana], phones: ["(215) 555-0102"] });
    expect(sessions.byId.get(ids.dana)).toMatchObject({ leadName: "Dana Test", isBooked: false, customerSpokeLast: false });
    expect(sessions.byPhone.get("2155550102")).toMatchObject({ id: ids.eli, customerSpokeLast: true, lastCustomerMessageAtMs: NOW - 20 * MIN });
    const unlisted = await findUnlistedLeads(db, { sinceMs: NOW - 7 * DAY, excludeSessionIds: [ids.dana], excludePhones: [] });
    const names = unlisted.filter(u => u.leadPhone?.startsWith("+1215555")).map(u => u.leadName);
    expect(names).toEqual(["Eli Test"]); // Dana is listed already, the returning caller and the cleaner are left out
  });

  it("a found Thumbtack text lead carries its city from the lead note (no address needed)", async () => {
    const tt = await session("Tia Test", "+12155550105", { leadSource: "thumbtack-sms", barkQA: "City: Cherry Hill | Link: https://example.test/lead/1" });
    const unlisted = await findUnlistedLeads(db, { sinceMs: NOW - 7 * DAY, excludeSessionIds: [ids.dana], excludePhones: [] });
    expect(unlisted.find(u => u.id === tt)).toMatchObject({ leadName: "Tia Test", city: "Cherry Hill" });
    expect(unlisted.find(u => u.id === ids.eli)).toMatchObject({ city: null });
  });
});
