// Team-app texts to customers on a REAL local TiDB (owner-approved 2026-12-24, "Approve fix"). Runs only when
// AGENT_PLANS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>). Nothing is sent: the
// Quo send is a fake that returns a message ID. Invented people only. Checks the line chosen, that the text lands in the
// conversation the text drawer reads, and that Quo's later report of the same text finds it (so no second copy).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { appendCsOutboundMessage } from "./appendCsOutboundMessage";
import { sendCustomerTeamText, TEAM_TEXT_SENDER } from "./customerTeamText";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: any;
const CS = "PNcustomerSvc";
const SECOND = "PNsecondLine";
const DANA = "+13015550142";
const NEW_CUSTOMER = "+13015550199";
const LATE = "Hi Dana! Just a quick heads up - your team is running about 30 minutes late.";
let sent: any[] = [];
let nextId = 1;
const overrides = () => ({
  getDb: async () => db,
  send: async (input: any) => { sent.push(input); return { success: true, messageId: `AC_fake_${nextId++}` }; },
  append: appendCsOutboundMessage as any,
  csLine: () => CS,
});
const historyOf = async (phone: string) => {
  const [rows]: any = await pool.query("SELECT id, leadSource, messageHistory FROM conversation_sessions WHERE leadPhone = ? ORDER BY id", [phone]);
  return rows.map((r: any) => ({ id: r.id, source: r.leadSource, history: JSON.parse(r.messageHistory ?? "[]") }));
};
// Exactly the lookup Quo's outgoing-text report uses (server/webhooks.ts handleCsOutboundMessage).
const quoReportSession = async (phone: string) => {
  const [rows]: any = await pool.query(
    "SELECT id, messageHistory FROM conversation_sessions WHERE leadPhone = ? AND leadSource IN ('cs-inbound','cs-inbound-cleaner') ORDER BY updatedAt DESC LIMIT 1", [phone]);
  return rows[0] ? { id: rows[0].id, history: JSON.parse(rows[0].messageHistory ?? "[]") } : null;
};

run("team-app customer texts on a local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone IN (?, ?, ?)", [DANA, NEW_CUSTOMER, "3015550142"]);
    const customerText = [{ role: "user", content: "Hi, what time is the team coming today?", ts: Date.now() - 3_600_000, receivingPhoneNumberId: SECOND }];
    await pool.query(
      "INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, messageHistory, lastInboundPhoneNumberId, createdAt, updatedAt) VALUES (?, ?, 'cs-inbound', 'OPEN', ?, ?, NOW(), NOW())",
      [DANA, "Dana Reed", JSON.stringify(customerText), SECOND]);
  });
  afterAll(async () => {
    await pool?.query("DELETE FROM conversation_sessions WHERE leadPhone IN (?, ?, ?)", [DANA, NEW_CUSTOMER, "3015550142"]);
    await pool?.end();
  });

  it("goes out from the line the customer texted and shows in their conversation right away", async () => {
    sent = [];
    const result = await sendCustomerTeamText({ to: "(301) 555-0142", content: LATE, customerName: "Dana Reed" }, overrides());
    expect(result.success).toBe(true);
    expect(sent).toEqual([{ to: "(301) 555-0142", content: LATE, fromNumberId: SECOND }]);
    const sessions = await historyOf(DANA);
    expect(sessions).toHaveLength(1);
    const last = sessions[0].history.at(-1);
    expect(last).toMatchObject({ role: "assistant", content: LATE, senderName: TEAM_TEXT_SENDER, opMsgId: result.messageId });
    expect(sessions[0].history[0].content).toBe("Hi, what time is the team coming today?");
  });

  it("Quo's later report of the same text finds the saved copy, so it is not added twice", async () => {
    const [before] = await historyOf(DANA);
    const reportSession = await quoReportSession(DANA);
    expect(reportSession?.id).toBe(before.id);
    const savedId = before.history.at(-1).opMsgId;
    expect(reportSession!.history.some((m: any) => m.opMsgId === savedId)).toBe(true); // the webhook's skip condition
    // Saving the same message ID again (the shared saver's own check) adds nothing.
    await appendCsOutboundMessage({ db, recipientPhone: DANA, message: LATE, senderName: "OpenPhone", openPhoneMessageId: savedId, customerSessionOnly: true });
    const [after] = await historyOf(DANA);
    expect(after.history).toHaveLength(before.history.length);
  });

  it("a customer who never texted gets the customer-service line and a new conversation with the text", async () => {
    sent = [];
    const result = await sendCustomerTeamText({ to: "301-555-0199", content: "Hi Lee! Your team is on the way.", customerName: "Lee Hart" }, overrides());
    expect(sent[0].fromNumberId).toBe(CS);
    const sessions = await historyOf(NEW_CUSTOMER);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].source).toBe("cs-inbound");
    expect(sessions[0].history).toEqual([expect.objectContaining({ content: "Hi Lee! Your team is on the way.", opMsgId: result.messageId, senderName: TEAM_TEXT_SENDER })]);
    expect((await quoReportSession(NEW_CUSTOMER))?.id).toBe(sessions[0].id);
  });

  it("a failed send is never saved", async () => {
    const [before] = await historyOf(DANA);
    const failed = await sendCustomerTeamText({ to: DANA, content: "Should not be saved" }, { ...overrides(), send: async () => ({ success: false, error: "Quo said no" }) });
    expect(failed.success).toBe(false);
    const [after] = await historyOf(DANA);
    expect(after.history).toHaveLength(before.history.length);
  });

  it("finds the customer's line even when their phone is stored in another format", async () => {
    await pool.query(
      "INSERT INTO conversation_sessions (leadPhone, leadSource, stage, messageHistory, lastInboundPhoneNumberId, createdAt, updatedAt) VALUES ('3015550142', 'cs-inbound', 'OPEN', '[]', 'PNolderLine', DATE_SUB(NOW(), INTERVAL 1 DAY), DATE_SUB(NOW(), INTERVAL 1 DAY))");
    sent = [];
    await sendCustomerTeamText({ to: DANA, content: "Hi Dana! Your team is almost there." }, overrides());
    expect(sent[0].fromNumberId).toBe(SECOND); // the most recent conversation wins
  });
});
