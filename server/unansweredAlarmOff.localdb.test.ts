// Unanswered-text alarm turned off (owner, 2026-12-19); if it is ever turned back on, our own notice line is still ignored. End to end on a REAL local throwaway TiDB.
// Nothing is sent anywhere; invented data only. Runs only when ETA_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__alarmTestDb }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: () => {} }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
const NOW = Date.now();
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];

async function unansweredSession(phone: string, text: string, minutesAgo: number) {
  const ts = NOW - minutesAgo * 60_000;
  const [result] = await pool.query(`INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory, lastMessageRole, lastCustomerMessageTs, lastMessageText)
    VALUES (?, ?, '[]', 'user', ?, ?)`, [phone, "Invented Name", ts, text]) as any;
  return { id: Number(result.insertId), ts };
}
const alarmsFor = (sessionId: number) => rows("SELECT cardStatus FROM ops_chat_messages WHERE quickAction = 'unanswered_alarm' AND sessionId = ?", [sessionId]);

run("unanswered alarm turned off (real local TiDB)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    (globalThis as any).__alarmTestDb = drizzle(pool);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterAll(async () => { await pool?.end(); });

  it("the alarm is off: no new cards for anyone, and the alarms and waiting badges already showing are cleared", async () => {
    const { runUnansweredAlarmCron, UNANSWERED_ALARM_ON } = await import("./internalCron");
    expect(UNANSWERED_ALARM_ON).toBe(false);
    const notice = await unansweredSession("+17259009272", "New booking: Invented Person · Standard Cleaning · 2026-12-20 at 8:30 AM · $100.00 · MIB-TEST", 40);
    const customer = await unansweredSession("+12025550147", "Hi, can you come Tuesday?", 95);
    // Alarms already showing on the live site before this change: both are dismissed on the next run.
    for (const s of [notice, customer]) await pool.query(`INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, sessionId, cardStatus, activeDedupKey, lastActivityAt)
      VALUES ('command', 'System', 'system', 'old alarm', 'unanswered_alarm', ?, ?, 'active', ?, ?)`,
      [JSON.stringify({ sessionId: s.id }), s.id, `unanswered_alarm:${s.id}:${s.ts}`, NOW - 5 * 60_000]);
    // A Madison draft card that the alarm had marked as waiting: the waiting badge is removed, the card itself stays.
    await pool.query(`INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, sessionId, cardStatus, lastActivityAt)
      VALUES ('command', 'Madison', 'ai', 'draft', 'madison_sms_draft', ?, ?, 'active', ?)`,
      [JSON.stringify({ draftId: 1, unansweredSince: customer.ts, unansweredMinutes: 95, thresholdIndex: 3 }), customer.id, NOW - 60 * 60_000]);

    await runUnansweredAlarmCron();

    expect(await alarmsFor(notice.id)).toEqual([{ cardStatus: "dismissed" }]);
    expect(await alarmsFor(customer.id)).toEqual([{ cardStatus: "dismissed" }]);
    const [draft] = await rows("SELECT cardStatus, metadata, lastActivityAt FROM ops_chat_messages WHERE quickAction = 'madison_sms_draft' AND sessionId = ?", [customer.id]);
    expect(draft.cardStatus).toBe("active");
    expect(Number(draft.lastActivityAt)).toBe(NOW - 60 * 60_000);
    expect(typeof draft.metadata === "string" ? JSON.parse(draft.metadata) : draft.metadata).toEqual({ draftId: 1 });

    // A second run creates nothing new.
    await runUnansweredAlarmCron();
    expect(await rows("SELECT id FROM ops_chat_messages WHERE quickAction = 'unanswered_alarm' AND cardStatus = 'active' AND sessionId IN (?, ?)", [notice.id, customer.id])).toEqual([]);
  });

  it("a failed scheduled job is still recorded, but no 'Cron failed' card is posted (owner, 2026-12-19)", async () => {
    const { recordHeartbeat, CRON_ERROR_CARDS_ON } = await import("./internalCron");
    expect(CRON_ERROR_CARDS_ON).toBe(false);
    const before = (await rows("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE quickAction = 'cron_error'"))[0].n;
    await recordHeartbeat("field-mgmt-test", "error: Failed query: select `id` from `cleaner_jobs`", false);
    await recordHeartbeat("field-mgmt-test", "error: Failed query: select `id` from `cleaner_jobs`", false);
    expect((await rows("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE quickAction = 'cron_error'"))[0].n).toBe(before);
    expect(await rows("SELECT resultSummary FROM cron_heartbeats WHERE jobName = 'field-mgmt-test'")).toHaveLength(2);
  });

  it("the same line in any format is ignored; other numbers are not", async () => {
    const { alarmIgnoresPhone } = await import("./internalCron");
    for (const phone of ["+17259009272", "17259009272", "7259009272", "(725) 900-9272"]) expect(alarmIgnoresPhone(phone)).toBe(true);
    for (const phone of ["+12025550147", "+17259009273", "", null, undefined]) expect(alarmIgnoresPhone(phone)).toBe(false);
  });
});
