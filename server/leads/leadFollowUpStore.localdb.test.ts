// Lead follow-ups on a REAL local TiDB (invented people and 555 phone numbers only; nothing is sent).
// Runs only when LEAD_CALLS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) that already has
// the base schema (conversation_sessions); the test creates lead_call_attempts from migration 0086 (no new table or column).
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { listLeadCalls, saveLeadCallResult } from "./leadCallStore";
import { finishLeadFollowUp, followUpFor, listAllOpenLeadFollowUps, listOpenLeadFollowUps, saveInstinctLeadFollowUp, setLeadFollowUp } from "./leadFollowUpStore";
import { boardEntry, followUpOnlyLeads } from "../leadBoardRouter";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const ids: Record<string, number> = {};

async function session(name: string, phone: string, extra: Record<string, unknown> = {}): Promise<number> {
  const row = { leadName: name, leadPhone: phone, stage: "QUOTE_SENT", messageHistory: "[]", leadSource: "form", createdAt: new Date(NOW - 2 * HOUR), ...extra };
  const columns = Object.keys(row);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
  return Number(result.insertId);
}

run("lead follow-ups on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    await pool.query("DROP TABLE IF EXISTS lead_call_attempts");
    await pool.query(readFileSync("server/versioned-migrations/0086_create_lead_call_attempts.sql", "utf8"));
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1610555%'");
    ids.ana = await session("Ana Test", "+16105550101", { lastMessageRole: "user", lastCustomerReplyAt: NOW - 10 * MIN });
    ids.ben = await session("Ben Test", "+16105550102", { createdAt: new Date(NOW - 20 * DAY) });
  });
  afterAll(async () => {
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1610555%'");
    await pool.query("DROP TABLE IF EXISTS lead_call_attempts");
    await pool.end();
  });

  it("Instinct's note is saved as the lead's follow-up, set at the customer's text; a newer one replaces it; Done closes it", async () => {
    const saved = await saveInstinctLeadFollowUp(db, { phone: "+1 (610) 555-0101", sessionId: ids.ana, receivedAtMs: NOW - 10 * MIN,
      note: { date: null, time: null, reason: "checking with husband", evidenceQuote: "check with my husband" } }, NOW);
    expect(saved).toMatchObject({ sessionId: ids.ana, leadPhone: "6105550101", setAtMs: NOW - 10 * MIN, reason: "checking with husband", byName: "Instinct" });
    expect(saved.dueAtMs).toBeGreaterThan(NOW);
    const [rows] = await pool.query("SELECT source, direction, outcome, result, durationSec FROM lead_call_attempts WHERE callKey = ?", [saved.key]) as any;
    expect(rows).toEqual([{ source: "followup", direction: "outgoing", outcome: "office_missed", result: "followup", durationSec: null }]);

    const staff = await setLeadFollowUp(db, { phone: "+16105550101", sessionId: ids.ana, dueAtMs: NOW + 2 * DAY, reason: "Wants to compare quotes", byName: "Maria Test", byAgentId: 3 }, NOW + MIN);
    const open = await listOpenLeadFollowUps(db, { phones: ["6105550101"], sessionIds: [] }, NOW + MIN);
    expect(open.map(f => [f.key, f.reason, f.byName])).toEqual([[staff.key, "Wants to compare quotes", "Maria Test"]]);
    const [old] = await pool.query("SELECT result FROM lead_call_attempts WHERE callKey = ?", [saved.key]) as any;
    expect(old).toEqual([{ result: "followup_replaced" }]);

    expect(await finishLeadFollowUp(db, { phone: "6105550101", byName: "Maria Test" }, NOW + 2 * MIN)).toBe(true);
    expect(await finishLeadFollowUp(db, { phone: "6105550101", byName: "Maria Test" }, NOW + 3 * MIN)).toBe(false);
    expect(await listOpenLeadFollowUps(db, { phones: ["6105550101"], sessionIds: [ids.ana] }, NOW + 3 * MIN)).toEqual([]);
  });

  it("refuses a time in the past, beyond 6 months, or a lead without a phone", async () => {
    await expect(setLeadFollowUp(db, { phone: "+16105550101", sessionId: ids.ana, dueAtMs: NOW - HOUR, byName: "X", byAgentId: null }, NOW)).rejects.toThrow(/future/);
    await expect(setLeadFollowUp(db, { phone: "+16105550101", sessionId: ids.ana, dueAtMs: NOW + 200 * DAY, byName: "X", byAgentId: null }, NOW)).rejects.toThrow(/6 months/);
    await expect(setLeadFollowUp(db, { phone: "", sessionId: ids.ana, dueAtMs: NOW + DAY, byName: "X", byAgentId: null }, NOW)).rejects.toThrow(/phone/);
  });

  it("follow-ups are never read as calls, and saving a call result can't change one", async () => {
    const f = await setLeadFollowUp(db, { phone: "+16105550101", sessionId: ids.ana, dueAtMs: NOW + DAY, reason: "Friday", byName: "Maria Test", byAgentId: null }, NOW);
    await saveLeadCallResult(db, { phone: "+16105550101", sessionId: ids.ana, callKey: null, result: "voicemail", byName: "Maria Test", byAgentId: null }, NOW + MIN);
    const calls = await listLeadCalls(db, { phones: ["+16105550101"], sessionIds: [ids.ana], sinceMs: NOW - DAY }, NOW + MIN);
    expect(calls.map(c => [c.source, c.result])).toEqual([["manual", "voicemail"]]);
    await expect(saveLeadCallResult(db, { phone: "+16105550101", sessionId: ids.ana, callKey: f.key, result: "talked", byName: "X", byAgentId: null }, NOW + MIN)).rejects.toThrow(/not found/);
    const [row] = await pool.query("SELECT result FROM lead_call_attempts WHERE callKey = ?", [f.key]) as any;
    expect(row).toEqual([{ result: "followup" }]);
  });

  it("the board: a lead with a follow-up shows Coming up, then Follow-up due at the time", async () => {
    const followUps = await listOpenLeadFollowUps(db, { phones: ["+16105550101"], sessionIds: [ids.ana] }, NOW + MIN);
    const followUp = followUpFor(followUps, ids.ana, "6105550101");
    expect(followUp?.reason).toBe("Friday");
    const facts = { receivedAtMs: NOW - 2 * HOUR, isBooked: false, session: null, calls: [], followUp };
    expect(boardEntry(facts, NOW + 2 * MIN)).toMatchObject({ group: "follow_up", actNowReason: null });
    expect(boardEntry(facts, followUp!.dueAtMs + MIN)).toMatchObject({ group: "act_now", actNowReason: "follow_up_due", label: "Follow-up due · Friday" });
  });

  it("a lead that dropped off the Command chat list comes back on the board through its follow-up", async () => {
    await setLeadFollowUp(db, { phone: "+16105550102", sessionId: ids.ben, dueAtMs: NOW + HOUR, reason: "After vacation", byName: "Maria Test", byAgentId: null }, NOW);
    expect((await listAllOpenLeadFollowUps(db, 200, NOW)).some(f => f.sessionId === ids.ben)).toBe(true);
    const extra = await followUpOnlyLeads(db, { knownSessionIds: [ids.ana], knownPhones: [] }, NOW);
    expect(extra.sessions.map(s => [s.id, s.leadName])).toEqual([[ids.ben, "Ben Test"]]);
    expect(extra.followUps.map(f => f.reason)).toEqual(["After vacation"]);
    const none = await followUpOnlyLeads(db, { knownSessionIds: [ids.ana], knownPhones: ["(610) 555-0102"] }, NOW);
    expect(none.sessions).toEqual([]);
  });
});
