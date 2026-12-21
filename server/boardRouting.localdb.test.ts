// Board routing on a REAL local TiDB (invented 555 phones and example.com emails only). Runs only when BOARD_ROUTING_TEST_DB
// points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) that already has the app's tables; the test
// creates conversation_boards from migration 0090 itself (twice, to prove the replay is harmless).
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { closeHandledFlag, escalateConversation, resetBoardRoutingForTests, resolveConversation, routeFeed } from "./boardRouting";
import { boardUnreadCounts } from "./boardRooms";

const url = process.env.BOARD_ROUTING_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const T = Date.parse("2026-12-18T15:00:00Z"); // 10 AM Eastern, 2026-12-18
const TODAY = "2026-12-18";

async function card(body: string, metadata: object | null, quickAction: string | null, atMs: number, authorName = "Ops Bot"): Promise<number> {
  const [res]: any = await pool.query(
    "INSERT INTO ops_chat_messages (authorName, authorRole, body, channel, quickAction, metadata, createdAt) VALUES (?, 'system', ?, 'command', ?, ?, ?)",
    [authorName, body, quickAction, metadata ? JSON.stringify(metadata) : null, new Date(atMs)]);
  return Number(res.insertId);
}
async function boardRow(key: string): Promise<any> {
  const [rows]: any = await pool.query("SELECT * FROM conversation_boards WHERE conversationKey = ?", [key]);
  return rows[0] ?? null;
}

run("conversation_boards on a real local TiDB", () => {
  beforeAll(async () => {
    delete process.env.ANTHROPIC_API_KEY; // the AI sort never runs here
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DROP TABLE IF EXISTS conversation_boards");
    const ddl = readFileSync("server/versioned-migrations/0090_create_conversation_boards.sql", "utf8");
    await pool.query(ddl);
    await pool.query(ddl);
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM leadflow_jobs");
    await pool.query("DELETE FROM cleaner_profiles");
    await pool.query("DELETE FROM scheduling_teams");
    await pool.query("DELETE FROM conversation_sessions");
    await pool.query("DELETE FROM voice_calls");
    await pool.query("DELETE FROM gmail_thread_meta");
    // Today: a Launch27 visit (team 77 = Launch27 team) and a LeadFlow visit with no team (Unassigned).
    await pool.query(`INSERT INTO leadflow_jobs (origin, jobDate, customerName, bookingStatus, customerPhone, customerEmail, bookingId, teamId) VALUES
      ('launch27', ?, 'Ada Test', 'confirmed', '(302) 555-0111', NULL, NULL, 77),
      ('native', ?, 'Bea Test', 'confirmed', '302-555-0112', 'bea@example.com', 9001, NULL),
      ('native', '2026-12-20', 'Cal Test', 'confirmed', '3025550113', NULL, 9002, 5),
      ('launch27', ?, 'Dee Test', 'cancelled', '3025550114', NULL, NULL, 78)`, [TODAY, TODAY, TODAY]);
    await pool.query(`INSERT INTO scheduling_teams (id, name, launch27TeamId, isActive) VALUES (5, 'Team Five', 55, 1)`);
    await pool.query(`INSERT INTO cleaner_profiles (name, phone, launch27TeamId, isActive) VALUES
      ('Cleaner On Today', '+13025550177', 77, 1), ('Cleaner Saturday', '+13025550155', 55, 1)`);
    await pool.query(`INSERT INTO conversation_sessions (id, leadPhone, messageHistory) VALUES (4401, '+13025550155', '[]')`);
    await pool.query(`INSERT INTO voice_calls (vapiCallId, callerPhone) VALUES ('call-test-1', '+13025550120')`);
    await pool.query(`INSERT INTO gmail_thread_meta (threadId, senderEmail) VALUES ('thread-test-1', 'Writer@Example.com')`);
  });
  beforeEach(() => resetBoardRoutingForTests());
  afterAll(async () => { await pool?.end(); });

  it("the migration created every column and index", async () => {
    const [cols]: any = await pool.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'conversation_boards'");
    expect(cols.map((c: any) => c.COLUMN_NAME).sort()).toEqual(["board", "conversationKey", "createdAtMs", "decidedBy", "escalatedAtMs", "escalatedBy",
      "escalationReason", "id", "lastItemAtMs", "reason", "resolvedAtMs", "resolvedBy", "updatedAtMs"].sort());
    const [idx]: any = await pool.query("SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'conversation_boards'");
    expect(idx.map((i: any) => i.INDEX_NAME).sort()).toEqual(["PRIMARY", "idx_cb_board", "idx_cb_escalated", "uq_cb_conversation"]);
  });

  it("routes cards on real tables: first boards, Same Day from today's actual visits and teams, lookups by call/email/session", async () => {
    const ada = await card("Ada asked about her cleaning", { phone: "+13025550111" }, "general", T - 60_000);
    const bea = await card("Email from Bea", { email: "bea@example.com" }, null, T - 50_000);
    const cal = await card("Cal texted", { customerPhone: "3025550113" }, null, T - 40_000);
    const newLead = await card("New lead texted", { phone: "+13025550130" }, null, T - 30_000);
    const caller = await card("AI call summary", { vapiCallId: "call-test-1" }, null, T - 20_000);
    const writer = await card("New email", { threadId: "thread-test-1" }, null, T - 10_000);
    const staff = await card("Team, remember the meeting", null, null, T - 5_000, "Rohan");
    const { refs } = await routeFeed(db, { messageIds: [ada, bea, cal, newLead, caller, writer, staff], teamSessionIds: [4401] }, T);

    expect(refs[`m:${ada}`]).toMatchObject({ board: "same-day-operations", key: "phone:+13025550111" }); // Launch27 visit today
    expect(refs[`m:${bea}`]).toMatchObject({ board: "same-day-operations", key: "email:bea@example.com" }); // LeadFlow visit today (Unassigned)
    expect(refs[`m:${cal}`]).toMatchObject({ board: "schedule", key: "phone:+13025550113" }); // existing customer, visit is Sunday
    expect(refs[`m:${newLead}`]).toMatchObject({ board: "sales", key: "phone:+13025550130" }); // never booked
    expect(refs[`m:${caller}`]).toMatchObject({ board: "sales", key: "phone:+13025550120" });
    expect(refs[`m:${writer}`]).toMatchObject({ board: "sales", key: "email:writer@example.com" });
    expect(refs[`m:${staff}`]).toMatchObject({ board: "command", key: null });
    // The Saturday cleaner's team (5) has no visit today; the Unassigned visit belongs to nobody.
    expect(refs["s:4401"]).toMatchObject({ board: "schedule", key: "phone:+13025550155" });

    expect(await boardRow("phone:+13025550130")).toMatchObject({ board: "sales", decidedBy: "rules", reason: "New contact" });
    // Same Day is shown from today's visits; the saved departmental board is untouched.
    expect((await boardRow("phone:+13025550111")).board).toBe("schedule");
    const [count]: any = await pool.query("SELECT COUNT(*) AS n FROM conversation_boards");
    expect(Number(count[0].n)).toBe(7);

    // Same Day is re-checked with no new message: give Cal's visit to today and the Saturday team.
    await pool.query("UPDATE leadflow_jobs SET jobDate = ? WHERE customerName = 'Cal Test'", [TODAY]);
    resetBoardRoutingForTests();
    const again = await routeFeed(db, { messageIds: [cal], teamSessionIds: [4401] }, T + 120_000);
    expect(again.refs[`m:${cal}`].board).toBe("same-day-operations");
    expect(again.refs["s:4401"].board).toBe("same-day-operations");
    const [after]: any = await pool.query("SELECT COUNT(*) AS n FROM conversation_boards");
    expect(Number(after[0].n)).toBe(7); // routing again adds nothing
  });

  it("an escalation keeps the departmental board, shows in Command Chat, and returns the conversation when resolved", async () => {
    const key = "phone:+13025550140";
    const first = await card("Pay question", { phone: "+13025550140" }, null, T);
    expect((await routeFeed(db, { messageIds: [first], teamSessionIds: [] }, T)).refs[`m:${first}`].board).toBe("sales");
    await pool.query("UPDATE conversation_boards SET board = 'payments', decidedBy = 'ai' WHERE conversationKey = ?", [key]);

    await escalateConversation(db, key, "Maria", "Customer wants a refund over policy", T + 1000);
    let entry = (await routeFeed(db, { messageIds: [first], teamSessionIds: [] }, T + 2000)).refs[`m:${first}`];
    expect(entry).toMatchObject({ board: "command", escalation: { by: "Maria", reason: "Customer wants a refund over policy" } });
    expect((await boardRow(key)).board).toBe("payments");

    await resolveConversation(db, key, "Rohan", null, T + 3000);
    entry = (await routeFeed(db, { messageIds: [first], teamSessionIds: [] }, T + 4000)).refs[`m:${first}`];
    expect(entry).toMatchObject({ board: "payments", escalation: null });
    expect(await boardRow(key)).toMatchObject({ board: "payments", resolvedBy: "Rohan", escalatedBy: "Maria" }); // history kept
  });

  it("an escalation card opens one escalation; after it is resolved the same card does not reopen it", async () => {
    const key = "phone:+13025550150";
    const alarm = await card("No one has answered this customer", { phone: "+13025550150" }, "unanswered_alarm", T);
    let entry = (await routeFeed(db, { messageIds: [alarm], teamSessionIds: [] }, T + 1000)).refs[`m:${alarm}`];
    expect(entry.board).toBe("command");
    expect(entry.escalation?.reason).toBe("No one has answered this customer");
    await resolveConversation(db, key, "Rohan", "renewals", T + 2000);
    entry = (await routeFeed(db, { messageIds: [alarm], teamSessionIds: [] }, T + 3000)).refs[`m:${alarm}`];
    expect(entry).toMatchObject({ board: "renewals", escalation: null });
    expect(await boardRow(key)).toMatchObject({ board: "renewals", decidedBy: "staff" });
    // A new alarm later opens a new escalation.
    const later = await card("Still no answer", { phone: "+13025550150" }, "unanswered_alarm", T + 10_000);
    entry = (await routeFeed(db, { messageIds: [alarm, later], teamSessionIds: [] }, T + 11_000)).refs[`m:${later}`];
    expect(entry).toMatchObject({ board: "command", escalation: { reason: "Still no answer" } });
  });

  it("two servers saving the same new conversation at once keep one row", async () => {
    const one = await card("Hello", { phone: "+13025550160" }, null, T);
    await Promise.all([routeFeed(db, { messageIds: [one], teamSessionIds: [] }, T), routeFeed(db, { messageIds: [one], teamSessionIds: [] }, T)]);
    const [rows]: any = await pool.query("SELECT COUNT(*) AS n FROM conversation_boards WHERE conversationKey = 'phone:+13025550160'");
    expect(Number(rows[0].n)).toBe(1);
  });
  // Owner, 2026-12-20: a declined payment for a customer with a cleaning today was only on Same day operations.
  it("declined payments and their tasks also show on Payments (the Retry card also on Command Chat), and count there", async () => {
    // An earlier test moved Cal's visit to today; put it back on Sunday (not today).
    await pool.query("UPDATE leadflow_jobs SET jobDate = '2026-12-20' WHERE customerName = 'Cal Test'");
    resetBoardRoutingForTests();
    const identity = { key: "owner@example.com", legacyKey: "owner", agentId: 1, name: "Test Owner", names: ["Test Owner"], canModerate: true } as any;
    const before = await boardUnreadCounts(db as any, identity, T + 5_000);
    const today = await card("Ada's pre-authorization was declined", { customerPhone: "+13025550111" }, "payment_recovery", T + 1_000, "LeadFlow");
    const later = await card("Cal's pre-authorization was declined", { customerPhone: "+13025550113" }, "payment_recovery", T + 2_000, "LeadFlow");
    const task = await card("Payment declined: Cal Test", { taskId: 1, task: { sourceMessageId: "payment-recovery:1", customerPhone: "+13025550113" } }, "claude_customer_task", T + 3_000, "Instinct");
    const other = await card("Cal asked about extras", { taskId: 2, task: { sourceMessageId: "sms-1", customerPhone: "+13025550113" } }, "claude_customer_task", T + 4_000, "Instinct");
    const { refs } = await routeFeed(db, { messageIds: [today, later, task, other], teamSessionIds: [] }, T + 5_000);
    expect(refs[`m:${today}`]).toMatchObject({ board: "same-day-operations", alsoOn: ["payments", "command"] }); // cleaning today
    expect(refs[`m:${later}`]).toMatchObject({ board: "payments", alsoOn: ["command"] }); // cleaning on Sunday; the Retry card is also on Command Chat
    expect(refs[`m:${task}`]).toMatchObject({ board: "payments" });
    expect(refs[`m:${task}`].alsoOn).toBeUndefined(); // the task is not on Command Chat
    expect(refs[`m:${other}`]).toMatchObject({ board: "schedule" }); // other tasks unchanged
    expect(refs[`m:${other}`].alsoOn).toBeUndefined();
    expect((await boardRow("phone:+13025550113")).board).toBe("schedule"); // the conversation's own board is untouched
    const after = await boardUnreadCounts(db as any, identity, T + 5_000);
    expect(after.payments - before.payments).toBe(3);
    expect(after["same-day-operations"] - before["same-day-operations"]).toBe(1);
    expect(after.schedule - before.schedule).toBe(1);
    expect(after.command - before.command).toBe(2); // both Retry cards
  });

  // Owner-approved 2026-12-21: Maya closes a manager flag the AI found handled, like Resolve, and says so in Command Chat.
  it("Maya closes a handled flag once, only that flag, and posts her note in Command Chat", async () => {
    const key = "phone:+13025550170";
    const first = await card("Onilda texted", { phone: "+13025550170" }, null, T);
    await routeFeed(db, { messageIds: [first], teamSessionIds: [] }, T);
    await pool.query("UPDATE conversation_boards SET board = 'schedule', decidedBy = 'ai' WHERE conversationKey = ?", [key]);
    await escalateConversation(db, key, "AI", "Onilda had an accident on the way to a job", T + 1000);
    // A stale check (the flag was raised again since) changes nothing.
    expect(await closeHandledFlag(db, key, T + 999, "Old note", T + 5000)).toBe(false);
    expect(await closeHandledFlag(db, key, T + 1000, "Closing Onilda's flag: she's OK and her 2 PM is covered.", T + 6000)).toBe(true);
    expect(await boardRow(key)).toMatchObject({ board: "schedule", resolvedBy: "Maya", escalatedBy: "AI" });
    expect(Number((await boardRow(key)).resolvedAtMs)).toBe(T + 6000);
    const entry = (await routeFeed(db, { messageIds: [first], teamSessionIds: [] }, T + 7000)).refs[`m:${first}`];
    expect(entry).toMatchObject({ board: "schedule", escalation: null });
    // Already closed: a second check does nothing and posts nothing.
    expect(await closeHandledFlag(db, key, T + 1000, "Again", T + 8000)).toBe(false);
    const [notes]: any = await pool.query("SELECT channel, authorName, authorRole, body, metadata FROM ops_chat_messages WHERE authorName = 'Maya' AND authorRole = 'agent'");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ channel: "command", body: "Closing Onilda's flag: she's OK and her 2 PM is covered." });
    expect(JSON.parse(typeof notes[0].metadata === "string" ? notes[0].metadata : JSON.stringify(notes[0].metadata))).toEqual({ closedManagerFlag: { conversation: key, raisedAtMs: T + 1000 } });
    // The note itself is Command Chat's own message (no customer on it), so it stays there.
    const [[note]]: any = await pool.query("SELECT id FROM ops_chat_messages WHERE authorName = 'Maya' AND authorRole = 'agent'");
    expect((await routeFeed(db, { messageIds: [Number(note.id)], teamSessionIds: [] }, T + 9000)).refs[`m:${note.id}`]).toEqual({ board: "command", key: null, escalation: null, unsorted: false });
  });
});
