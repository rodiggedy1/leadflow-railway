// AI Handling Audit (owner-approved 2026-12-05) on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1),
// invented data: the real query, the date range (Eastern), the complaint labels, and that nothing in the database changes.
// Skipped otherwise.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { buildAuditReport, NO_ACTION_REASON } from "./aiHandlingAudit";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const BASE = 9_100_000;

const task = (id: number, receivedAt: number, extra: Record<string, unknown> = {}) => JSON.stringify({ taskId: id, task: {
  id, version: 1, kind: "claude_customer_task", sessionId: 5, customerName: "Invented Person", customerPhone: "+12025550100",
  sourceMessageId: `audit-msg-${id}`, sourceText: `Request ${id}`, receivedAt, title: `Task ${id}`,
  items: [{ id: "i1", title: `Item ${id}`, evidenceQuote: "x", completedBy: null, completedAt: null }], status: "unclaimed", owner: null,
  claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: `Reply ${id}`, status: "sent", providerMessageId: null }, activity: [], ...extra } });
const action = (id: number, type: string, outcome: string, remaining: string[] = []) => JSON.stringify({ version: 1, taskId: id, source: "claude",
  itemId: null, revision: 1, status: outcome === "resolved" ? "verified" : "proposed",
  request: { type, visitDate: "2026-12-03", jobId: null, newDate: null, newTime: null, evidenceQuote: null },
  execution: null, verification: null, confirmation: null, autopilot: { outcome, at: 1, done: [], remaining, completedAt: null }, history: [] });

async function snapshot() {
  const [messages] = await pool.query("SELECT id, channel, quickAction, activeDedupKey, metadata, cardStatus FROM ops_chat_messages ORDER BY id");
  const [labels] = await pool.query("SELECT id, sourceKey, status, updatedAtMs FROM team_quality_incidents ORDER BY id");
  return JSON.stringify([messages, labels]);
}

run("AI Handling Audit on a real local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, multipleStatements: true });
    db = drizzle(pool);
    await pool.query(readFileSync(new URL("./versioned-migrations/0083_create_team_quality_incidents.sql", import.meta.url), "utf8"));
    await pool.query("DELETE FROM ops_chat_messages WHERE id >= ? AND id < ?", [BASE, BASE + 100]);
    await pool.query("DELETE FROM team_quality_incidents WHERE sourceKey LIKE 'sms:audit-msg-%'");
    const insideEt = Date.parse("2026-12-03T15:00:00Z");     // Dec 3, 10 AM Eastern
    const lateEt = Date.parse("2026-12-06T03:30:00Z");       // Dec 5, 10:30 PM Eastern (Dec 6 in UTC): inside
    const beforeRange = Date.parse("2026-12-01T03:00:00Z");  // Nov 30, 10 PM Eastern: outside
    const rows: Array<[number, string, string | null, string, string | null, number]> = [
      [BASE + 1, "command", "claude_customer_task", task(BASE + 1, insideEt), null, insideEt],
      [BASE + 2, "command", "claude_customer_task", task(BASE + 2, insideEt), null, insideEt],
      [BASE + 3, "command", "claude_customer_task", task(BASE + 3, lateEt), null, lateEt],
      [BASE + 4, "command", "claude_customer_task", task(BASE + 4, insideEt, { sourceText: "Please refund the deposit" }), null, insideEt],
      [BASE + 5, "command", "claude_customer_task", task(BASE + 5, insideEt), null, insideEt],
      [BASE + 6, "command", "claude_customer_task", task(BASE + 6, beforeRange), null, beforeRange],
      [BASE + 11, "instinct_booking_action", "claude_booking_action", action(BASE + 1, "update_instructions", "resolved"), `claude-booking-action:v1:${BASE + 1}`, insideEt],
      [BASE + 12, "instinct_booking_action", "claude_booking_action", action(BASE + 2, "reschedule_visit", "not_run", ["LeadFlow couldn't match exactly one appointment."]), `claude-booking-action:v1:${BASE + 2}`, insideEt],
      // A dismissed record from another task must not be matched to task 3.
      [BASE + 13, "instinct_booking_action", "claude_booking_action", action(BASE + 3, "cancel_visit", "resolved"), `claude-booking-action:v1:${BASE + 3}:dismissed:1`, insideEt],
    ];
    for (const [id, channel, quickAction, metadata, key, at] of rows) {
      await pool.query("INSERT INTO ops_chat_messages (id, channel, authorName, authorRole, body, quickAction, metadata, activeDedupKey, createdAt) VALUES (?, ?, 'Invented', 'system', 'x', ?, ?, ?, ?)",
        [id, channel, quickAction, metadata, key, new Date(at)]);
    }
    await pool.query(`INSERT INTO team_quality_incidents (sourceKey, channel, detector, reportedAtMs, weekStart, category, severity, attribution, status,
      recleanStatus, refundStatus, processingStatus, processingAttempts, createdAtMs, updatedAtMs)
      VALUES ('sms:audit-msg-${BASE + 5}', 'sms', 'claude_sms', 1, '2026-11-30', 'cleaning_quality', 'medium', 'unassigned', 'open', 'none', 'none', 'done', 0, 1, 1)`);
  });
  afterAll(async () => {
    await pool?.query("DELETE FROM ops_chat_messages WHERE id >= ? AND id < ?", [BASE, BASE + 100]);
    await pool?.query("DELETE FROM team_quality_incidents WHERE sourceKey LIKE 'sms:audit-msg-%'");
    await pool?.end();
  });

  it("reads the tasks for the Eastern dates, with their AI outcomes and complaint labels; changes nothing", async () => {
    const before = await snapshot();
    const all = await buildAuditReport(db, "2026-12-01", "2026-12-05", { excludeComplaints: false, excludePayment: false });
    const ours = all.rows.filter(row => row.taskId >= BASE && row.taskId < BASE + 100);
    expect(ours.map(row => row.taskId)).toEqual([BASE + 5, BASE + 4, BASE + 3, BASE + 2, BASE + 1]);
    const by = (id: number) => ours.find(row => row.taskId === id)!;
    expect(by(BASE + 1)).toMatchObject({ handledByAi: true, actionAttempted: "Add instructions or notes", customerRequest: `Request ${BASE + 1}`, aiResponse: `Reply ${BASE + 1}` });
    expect(by(BASE + 2)).toMatchObject({ handledByAi: false, actionAttempted: "Reschedule", reasons: ["LeadFlow couldn't match exactly one appointment."] });
    expect(by(BASE + 3)).toMatchObject({ handledByAi: false, actionAttempted: null, reasons: [NO_ACTION_REASON], date: "2026-12-05" });
    expect(by(BASE + 4)).toMatchObject({ payment: true, complaint: false });
    expect(by(BASE + 5)).toMatchObject({ complaint: true, payment: false });
    expect(all.complaintLabelsRead).toBe(true);

    const filtered = await buildAuditReport(db, "2026-12-01", "2026-12-05", { excludeComplaints: true, excludePayment: true });
    const kept = filtered.rows.filter(row => row.taskId >= BASE && row.taskId < BASE + 100).map(row => row.taskId);
    expect(kept).toEqual([BASE + 3, BASE + 2, BASE + 1]);
    expect(await snapshot()).toBe(before);
  });

  it("a one-day range keeps only that Eastern day", async () => {
    const day = await buildAuditReport(db, "2026-12-05", "2026-12-05", { excludeComplaints: false, excludePayment: false });
    expect(day.rows.filter(row => row.taskId >= BASE && row.taskId < BASE + 100).map(row => row.taskId)).toEqual([BASE + 3]);
  });
});
