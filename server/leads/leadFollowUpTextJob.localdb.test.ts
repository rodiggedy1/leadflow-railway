// The automatic follow-up text job on a REAL local TiDB (invented people and 555 phone numbers; sendSms is a fake that
// records calls, so nothing can be sent). Runs only when LEAD_CALLS_TEST_DB points at a local throwaway database
// (mysql://root@127.0.0.1:<port>/<db>) that already has the base schema; the test creates tables 0086 and 0087.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { easternToMs } from "./leadFollowUpRules";
import { followUpTextBody } from "./leadFollowUpTexts";
import {
  listFollowUpTextsForPhones, listRecentFollowUpTexts, readFollowUpTextSettings, recordInboundOptOut, runLeadFollowUpTexts,
  saveFollowUpTextSettings, type SendDeps,
} from "./leadFollowUpTextJob";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute); // Tue Dec 8 2026 …
const SETTING_KEYS = "('leadFollowUpTextsMode', 'leadFollowUpTextsSince', 'leadFollowUpTextsTestPhones')";

const sent: Array<{ to: string; content: string }> = [];
const appended: Array<{ phone: string; message: string }> = [];
let sendResult: { success: boolean; messageId?: string; error?: string } = { success: true, messageId: "MSG-1" };
const deps: SendDeps = {
  sendSms: async input => { sent.push(input); return sendResult; },
  appendToConversation: async input => { appended.push({ phone: input.phone, message: input.message }); },
};
async function at(ms: number) { vi.setSystemTime(ms); return ms; }

async function lead(name: string, phone: string, createdAtMs: number, extra: Record<string, unknown> = {}): Promise<number> {
  const row = { leadName: name, leadPhone: phone, stage: "QUOTE_SENT", messageHistory: "[]", leadSource: "form", serviceType: "Deep Cleaning",
    createdAt: new Date(createdAtMs), updatedAt: new Date(createdAtMs), ...extra };
  const columns = Object.keys(row);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
  return Number(result.insertId);
}
async function missedCall(phoneKey: string, sessionId: number, startedAtMs: number) {
  await pool.query(`INSERT INTO lead_call_attempts (callKey, source, sessionId, leadPhone, direction, startedAtMs, outcome, createdAtMs, updatedAtMs)
    VALUES (?, 'quo', ?, ?, 'outgoing', ?, 'no_answer', ?, ?)`, [`quo:test-${phoneKey}-${startedAtMs}`, sessionId, phoneKey, startedAtMs, startedAtMs, startedAtMs]);
}
async function rows(phoneKey: string) {
  const [result] = await pool.query("SELECT step, status, reason, body, quoMessageId, error, sentAtMs FROM lead_followup_texts WHERE leadPhone = ? ORDER BY id", [phoneKey]) as any;
  return result as Array<{ step: string; status: string; reason: string | null; body: string | null; quoMessageId: string | null; error: string | null; sentAtMs: number | null }>;
}
async function cleanup() {
  await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1215555%' OR leadPhone LIKE 'bark-sms-%'");
  await pool.query("DELETE FROM sms_opt_outs WHERE phone LIKE '+1215555%'");
  await pool.query(`DELETE FROM app_settings WHERE \`key\` IN ${SETTING_KEYS}`);
}

run("automatic follow-up texts on a real local TiDB", () => {
  const ids: Record<string, number> = {};
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await at(et(8, 9));
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    for (const [table, file] of [["lead_call_attempts", "0086_create_lead_call_attempts"], ["lead_followup_texts", "0087_create_lead_followup_texts"]]) {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      const ddl = readFileSync(`server/versioned-migrations/${file}.sql`, "utf8");
      await pool.query(ddl);
      await pool.query(ddl); // replay is harmless (IF NOT EXISTS)
    }
    await cleanup();
  });
  afterAll(async () => {
    await cleanup();
    await pool.end();
    vi.useRealTimers();
  });

  it("is off by default and then does nothing at all", async () => {
    expect(await readFollowUpTextSettings(db)).toEqual({ mode: "off", sinceMs: null, testPhones: [] });
    ids.early = await lead("Early Test", "+12155550200", et(8, 8));
    const summary = await runLeadFollowUpTexts(db, deps, await at(et(8, 9, 30)));
    expect(summary).toMatchObject({ mode: "off", leads: 0 });
  });

  it("Preview logs the text it would send (exact wording) and sends nothing; older leads are never included", async () => {
    await saveFollowUpTextSettings(db, { mode: "preview", testPhones: "" }, await at(et(8, 9, 45)));
    expect(await readFollowUpTextSettings(db)).toMatchObject({ mode: "preview", sinceMs: et(8, 9, 45) });
    ids.dana = await lead("dana test", "+12155550202", et(8, 10));
    ids.optout = await lead("Olive Test", "+12155550208", et(8, 10));
    await pool.query("INSERT INTO sms_opt_outs (phone) VALUES ('+12155550208')");
    await missedCall("2155550202", ids.dana, et(8, 10, 20));
    await missedCall("2155550208", ids.optout, et(8, 10, 20));
    await missedCall("2155550200", ids.early, et(8, 10, 20));
    // A Bark lead whose "phone" is a Bark ID, not a number: it must never be texted (owner-approved 2026-12-13).
    ids.bark = await lead("Bark Lead", "bark-sms-1796648284946", et(8, 10), { leadSource: "bark-sms" });
    await missedCall("6648284946", ids.bark, et(8, 10, 20));

    const summary = await runLeadFollowUpTexts(db, deps, await at(et(8, 10, 30)));
    expect(summary).toMatchObject({ mode: "preview", leads: 2, previewed: 1, skipped: 1, sent: 0 });
    expect(sent).toEqual([]);
    expect(await rows("2155550202")).toEqual([expect.objectContaining({ step: "t1", status: "preview", reason: "preview_mode", body: followUpTextBody("t1", { firstName: "Dana", service: "deep cleaning" }) })]);
    expect(await rows("2155550208")).toEqual([expect.objectContaining({ step: "t1", status: "skipped", reason: "opted_out", body: null })]);
    expect(await rows("2155550200")).toEqual([]); // arrived before the switch
    expect(await rows("6648284946")).toEqual([]); // Bark ID, not a phone number: never part of the plan

    const again = await runLeadFollowUpTexts(db, deps, await at(et(8, 10, 35)));
    expect(again).toMatchObject({ previewed: 0, skipped: 0, lostClaims: 0 });
    expect((await rows("2155550202")).length).toBe(1);
  });

  it("On with test numbers: only the test number gets a real text, once; the rest are held", async () => {
    await saveFollowUpTextSettings(db, { mode: "on", testPhones: "(215) 555-0204" }, await at(et(8, 10, 40)));
    expect(await readFollowUpTextSettings(db)).toEqual({ mode: "on", sinceMs: et(8, 10, 40), testPhones: ["2155550204"] });
    ids.tess = await lead("Tess Test", "+12155550204", et(8, 10, 45));
    ids.hal = await lead("Hal Test", "+12155550206", et(8, 10, 45));
    await missedCall("2155550204", ids.tess, et(8, 10, 50));
    await missedCall("2155550206", ids.hal, et(8, 10, 50));

    const [first, second] = await Promise.all([runLeadFollowUpTexts(db, deps, await at(et(8, 11))), runLeadFollowUpTexts(db, deps, et(8, 11))]);
    expect(first.sent + second.sent).toBe(1);
    expect(sent).toEqual([{ to: "+12155550204", content: followUpTextBody("t1", { firstName: "Tess", service: "deep cleaning" }) }]);
    expect(appended).toEqual([{ phone: "+12155550204", message: sent[0].content }]);
    expect(await rows("2155550204")).toEqual([expect.objectContaining({ step: "t1", status: "sent", quoMessageId: "MSG-1", reason: null })]);
    expect(await rows("2155550206")).toEqual([expect.objectContaining({ step: "t1", status: "held", reason: "not_a_test_number" })]);
    expect(await rows("2155550202")).toHaveLength(1); // Dana arrived before On was chosen: not texted

    await runLeadFollowUpTexts(db, deps, await at(et(8, 11, 5)));
    expect(sent).toHaveLength(1); // never twice
  });

  it("a failed send is recorded and never retried", async () => {
    ids.fay = await lead("Fay Test", "+12155550210", et(8, 11, 10));
    await saveFollowUpTextSettings(db, { mode: "on", testPhones: "2155550204, 2155550210" }, await at(et(8, 11, 12)));
    await missedCall("2155550210", ids.fay, et(8, 11, 15));
    sendResult = { success: false, error: "Quo said no" };
    const summary = await runLeadFollowUpTexts(db, deps, await at(et(8, 11, 25)));
    expect(summary).toMatchObject({ failed: 1, sent: 0 });
    expect(await rows("2155550210")).toEqual([expect.objectContaining({ step: "t1", status: "failed", error: "Quo said no", sentAtMs: null })]);
    sendResult = { success: true, messageId: "MSG-2" };
    await runLeadFollowUpTexts(db, deps, await at(et(8, 11, 35)));
    expect(sent.filter(s => s.to === "+12155550210")).toHaveLength(1);
    expect(await rows("2155550210")).toHaveLength(1);
  });

  it("a STOP texted to a main line is recorded and ends the plan; ordinary messages are not", async () => {
    expect(await recordInboundOptOut(db, "+12155550204", "please stop by at 3")).toBe(false);
    expect(await recordInboundOptOut(db, "+12155550204", "STOP")).toBe(true);
    expect(await recordInboundOptOut(db, "(215) 555-0204", "stop")).toBe(true); // repeat is harmless
    const [optOuts] = await pool.query("SELECT phone FROM sms_opt_outs WHERE phone = '+12155550204'") as any;
    expect(optOuts).toHaveLength(1);
    const [flags] = await pool.query("SELECT smsOptOut FROM conversation_sessions WHERE id = ?", [ids.tess]) as any;
    expect(flags[0].smsOptOut).toBe(1);

    // Fay (a test number) replied to us on Tuesday after her missed call.
    await pool.query("UPDATE conversation_sessions SET messageHistory = ?, updatedAt = ? WHERE id = ?",
      [JSON.stringify([{ role: "user", content: "Can you do Friday?", ts: et(8, 12) }]), new Date(et(8, 12)), ids.fay]);
    const summary = await runLeadFollowUpTexts(db, deps, await at(et(9, 10, 35))); // text 2 time (Wed 10:30)
    expect(sent.filter(s => s.to === "+12155550204")).toHaveLength(1); // still only text 1
    expect(await rows("2155550204")).toEqual([
      expect.objectContaining({ step: "t1", status: "sent" }),
      expect.objectContaining({ step: "t2", status: "skipped", reason: "opted_out" }),
    ]);
    expect(summary).toMatchObject({ sent: 0, failed: 0 });
    expect(summary.skipped).toBeGreaterThanOrEqual(2);
  });

  it("a reply after our first call ends the plan; the log and lead lists read the rows", async () => {
    expect((await rows("2155550210")).map(r => [r.step, r.status, r.reason])).toEqual([["t1", "failed", "send_failed"], ["t2", "skipped", "replied"]]);
    expect(sent.filter(s => s.to === "+12155550210")).toHaveLength(1);

    const recent = await listRecentFollowUpTexts(db, 50);
    expect(recent.find(r => r.leadPhone === "2155550204" && r.step === "t1")).toMatchObject({ status: "sent", leadName: "Tess Test" });
    const forPhones = await listFollowUpTextsForPhones(db, ["+12155550206"], et(8, 0));
    expect(forPhones.map(r => [r.step, r.status])).toEqual([["t1", "held"], ["t2", "held"]]);
  });

  it("switching Off stops everything immediately", async () => {
    await saveFollowUpTextSettings(db, { mode: "off", testPhones: "" }, await at(et(10, 11)));
    const before = sent.length;
    expect(await runLeadFollowUpTexts(db, deps, await at(et(10, 11, 5)))).toMatchObject({ mode: "off", leads: 0 });
    expect(sent.length).toBe(before);
  });
});
