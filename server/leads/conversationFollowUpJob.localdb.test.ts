// Follow-ups in conversations, the job on a REAL local TiDB (invented people and 555 phone numbers). The AI and sendSms
// are fakes that record their calls, so nothing can be written by a real AI or sent. Runs only when LEAD_CALLS_TEST_DB
// points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) with the base schema; the test creates
// tables 0086 and 0087.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { easternToMs } from "./leadFollowUpRules";
import { listRecentFollowUpTexts } from "./leadFollowUpTextJob";
import { listRecentNudges, readNudgeSettings, runConversationFollowUps, saveNudgeSettings, type NudgeDeps } from "./conversationFollowUpJob";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute); // Mon Dec 14 2026 …
const SETTING_KEYS = "('conversationFollowUpsMode', 'conversationFollowUpsSince', 'conversationFollowUpsTestPhones', 'customerFollowUpsMode', 'customerFollowUpsSince')";
const LINK = "https://book.example.test/book/mib-lisa-7h7h7h7h";
const NOTICE = "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.";

const prompts: string[] = [];
const sent: Array<{ to: string; content: string }> = [];
const appended: Array<{ phone: string; message: string }> = [];
const pausedPhones = new Set<string>();
/** The fake AI answers from the conversation it is shown, like the real one would. */
const deps: NudgeDeps = {
  writer: async ({ userPrompt }) => {
    prompts.push(userPrompt);
    const say = (decision: string, text = "", reason = "test") => JSON.stringify({ decision, reason, priceChecks: [], text });
    if (userPrompt.includes("check with the office")) return say("staff", "", "We promised to check a price match with the office.");
    if (userPrompt.includes("light, friendly check-in")) return say("send", "Hi Gus, just checking in. Whenever you're ready, I'm happy to get your cleaning set up!", "check-in");
    if (userPrompt.includes("reach out when")) return say("leave_alone", "", "They said they'll reach out when ready.");
    if (userPrompt.includes("Lisa") || userPrompt.includes("Hal")) return say("send", `Hi! Here's your booking link again if Friday still works: ${LINK}`, "repeat the link");
    return say("send", "Hi Nicole! Standard is still $319 for your 3 bed. Want me to also check deep cleaning for you?", "answer her deep question");
  },
  sendSms: async input => { sent.push(input); return { success: true, messageId: `MSG-${sent.length}` }; },
  appendToConversation: async input => { appended.push({ phone: input.phone, message: input.message }); },
  isPaused: async phone => pausedPhones.has(phone),
};
async function at(ms: number) { vi.setSystemTime(ms); return ms; }
type Msg = { role: string; content: string; ts: number; opMsgId?: string };
const us = (ts: number, content: string, opMsgId?: string): Msg => ({ role: "assistant", content, ts, ...(opMsgId ? { opMsgId } : {}) });
const them = (ts: number, content: string): Msg => ({ role: "user", content, ts });

async function session(name: string, phone: string, createdAtMs: number, messages: Msg[], extra: Record<string, unknown> = {}): Promise<number> {
  const updated = Math.max(createdAtMs, ...messages.map(m => m.ts));
  const row = { leadName: name, leadPhone: phone, stage: "QUOTE_SENT", messageHistory: JSON.stringify(messages), leadSource: "thumbtack", serviceType: "Standard",
    createdAt: new Date(createdAtMs), updatedAt: new Date(updated), ...extra };
  const columns = Object.keys(row);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
  return Number(result.insertId);
}
async function setMessages(id: number, messages: Msg[]) {
  await pool.query("UPDATE conversation_sessions SET messageHistory = ?, updatedAt = ? WHERE id = ?", [JSON.stringify(messages), new Date(Math.max(...messages.map(m => m.ts))), id]);
}
async function rows(phoneKey: string) {
  const [result] = await pool.query("SELECT step, planStartMs, variant, status, reason, body, error, quoMessageId FROM lead_followup_texts WHERE leadPhone = ? ORDER BY id", [phoneKey]) as any;
  return (result as any[]).map(r => ({ ...r, planStartMs: Number(r.planStartMs) })) as Array<{ step: string; planStartMs: number; variant: string; status: string; reason: string | null; body: string | null; error: string | null; quoMessageId: string | null }>;
}
async function followUps(phoneKey: string) {
  const [result] = await pool.query("SELECT agentName, result, resultNote, callbackAtMs FROM lead_call_attempts WHERE source = 'followup' AND leadPhone = ?", [phoneKey]) as any;
  return result as Array<{ agentName: string; result: string; resultNote: string; callbackAtMs: number }>;
}
async function cleanup() {
  await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1215555%'");
  await pool.query("DELETE FROM sms_opt_outs WHERE phone LIKE '+1215555%'");
  await pool.query(`DELETE FROM app_settings WHERE \`key\` IN ${SETTING_KEYS}`);
}

run("follow-ups in conversations on a real local TiDB", () => {
  const ids: Record<string, number> = {};
  // Nicole: intro, Thumbtack's notice, her question, our price (also saved in the inbox copy with the same Quo ID).
  const nicole = [us(et(14, 9, 31), "Hi Nicole! Madison here 👋", "OP-1"), them(et(14, 9, 32), NOTICE), them(et(14, 9, 40), "3 bed 2 bath standard, also what would deep cost?"), us(et(14, 9, 45), "Standard is $319 for your home.", "OP-2")];

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await at(et(14, 8));
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    for (const [table, file] of [["lead_call_attempts", "0086_create_lead_call_attempts"], ["lead_followup_texts", "0087_create_lead_followup_texts"]]) {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.query(readFileSync(`server/versioned-migrations/${file}.sql`, "utf8"));
    }
    await cleanup();
  });
  afterAll(async () => {
    await cleanup();
    await pool.end();
    vi.useRealTimers();
  });

  it("is off by default and then does nothing at all (the AI is never asked)", async () => {
    expect(await readNudgeSettings(db)).toEqual({ mode: "off", sinceMs: null, testPhones: [], customerMode: "off", customerSinceMs: null });
    ids.old = await session("Olga Test", "+12155550304", et(13, 9), [us(et(13, 9, 1), "Hi Olga!"), them(et(13, 9, 5), "how much for 2 bed?"), us(et(13, 9, 10), "It's $180.")]);
    expect(await runConversationFollowUps(db, deps, await at(et(14, 8, 30)))).toMatchObject({ mode: "off", leads: 0 });
    expect(prompts).toEqual([]);
  });

  it("Preview: the AI writes, nothing is sent and no task is created; old silences, never-replied leads and duplicates are left out", async () => {
    await saveNudgeSettings(db, { mode: "preview", testPhones: "" }, await at(et(14, 9)));
    ids.nicole = await session("Nicole Test", "+12155550302", et(14, 9, 30), nicole);
    await session("Nicole Test", "+12155550302", et(14, 9, 33), [us(et(14, 9, 31), "Hi Nicole! Madison here 👋", "OP-1"), us(et(14, 9, 45), "Standard is $319 for your home.", "OP-2")], { leadSource: "cs-inbound" });
    ids.byron = await session("Byron Test", "+12155550306", et(14, 9, 30), [us(et(14, 9, 31), "Hi Byron!"), them(et(14, 9, 35), "Another company quoted $150, can you match?"),
      us(et(14, 9, 40), "Thanks for letting us know! Let me check with the office about matching their quote and I'll get back to you.")]);
    ids.toni = await session("Toni Test", "+12155550308", et(14, 9, 30), [us(et(14, 9, 31), "Hi Toni! It's $169."), them(et(14, 9, 35), "I'm having surgery, I'll reach out when I'm ready"), us(et(14, 9, 40), "Of course, feel better soon!")]);
    ids.never = await session("Nev Test", "+12155550316", et(14, 9, 30), [us(et(14, 9, 31), "Hi Nev!"), them(et(14, 9, 32), NOTICE)]);
    await setMessages(ids.old, [us(et(13, 9, 1), "Hi Olga!"), them(et(13, 9, 5), "how much for 2 bed?"), us(et(13, 9, 10), "It's $180."), us(et(14, 9, 5), "It's $180.")]); // touched after the switch, silence from before

    const summary = await runConversationFollowUps(db, deps, await at(et(14, 11, 50)));
    expect(summary).toMatchObject({ mode: "preview", written: 3, previewed: 1, toStaff: 1, waiting: 1, sent: 0 });
    expect(sent).toEqual([]);
    expect(prompts).toHaveLength(3);
    const nicolePrompt = prompts.find(p => p.includes("Nicole"))!;
    expect(nicolePrompt).not.toContain("accept the lead on Thumbtack");
    expect(nicolePrompt.match(/Standard is \$319 for your home\./g)).toHaveLength(1); // the inbox copy is the same text
    expect(await rows("2155550302")).toEqual([expect.objectContaining({ step: "c1", planStartMs: et(14, 9, 45), variant: "price", status: "preview", reason: "preview_mode",
      body: "Hi Nicole! Standard is still $319 for your 3 bed. Want me to also check deep cleaning for you?", error: "answer her deep question" })]);
    expect(await rows("2155550306")).toEqual([expect.objectContaining({ step: "c1", status: "preview_staff", reason: "needs_staff", body: null })]);
    expect(await followUps("2155550306")).toEqual([]); // preview never creates a task
    expect(await rows("2155550308")).toEqual([expect.objectContaining({ step: "c1", status: "preview_wait", reason: "customer_will_reach_out" })]);
    expect(await rows("2155550304")).toEqual([]); // silence started before the switch
    expect(await rows("2155550316")).toEqual([]); // never replied: the B1 texts' job

    const again = await runConversationFollowUps(db, deps, await at(et(14, 11, 55)));
    expect(again).toMatchObject({ written: 0, lostClaims: 0 });
    expect(prompts).toHaveLength(3);
  });

  it("next morning: follow-up 2 for Nicole sees the previewed follow-up 1; Byron gets nothing more, Toni waits (no follow-up the next morning)", async () => {
    await runConversationFollowUps(db, deps, await at(et(15, 10, 5)));
    expect(prompts).toHaveLength(4);
    expect(prompts[3]).toContain("follow-up 2 of at most 3");
    expect(prompts[3]).toContain("Earlier follow-ups in this silence (not sent, preview only):\n- Hi Nicole! Standard is still $319");
    expect((await rows("2155550302")).map(r => [r.step, r.status])).toEqual([["c1", "preview"], ["c2", "preview"]]);
    expect(await rows("2155550306")).toHaveLength(1);
    expect(await rows("2155550308")).toHaveLength(1);
  });

  it("the B1 Settings outbox lists only its own texts", async () => {
    expect((await listRecentFollowUpTexts(db, 50)).filter(r => r.leadPhone.startsWith("215555"))).toEqual([]);
    expect((await listRecentNudges(db, 50)).filter(r => r.leadPhone === "2155550302").map(r => r.step)).toEqual(["c2", "c1"]);
  });

  it("On with test numbers: switching restarts the clock (no blast); the test number gets one real text even with two runs at once", async () => {
    await saveNudgeSettings(db, { mode: "on", testPhones: "(215) 555-0310, 2155550314, 2155550318" }, await at(et(15, 10, 10)));
    const link = (name: string) => [us(et(15, 10, 16), `Hi ${name}!`), them(et(15, 10, 20), "yes book me for Friday"), us(et(15, 10, 22), `Great! Book here: ${LINK}`, `OP-${name}`)];
    ids.lisa = await session("Lisa Test", "+12155550310", et(15, 10, 15), link("Lisa"));
    ids.hal = await session("Hal Test", "+12155550312", et(15, 10, 15), link("Hal"));
    const before = prompts.length;
    const [a, b] = await Promise.all([runConversationFollowUps(db, deps, await at(et(15, 11, 25))), runConversationFollowUps(db, deps, et(15, 11, 25))]);
    expect(a.sent + b.sent).toBe(1);
    expect(prompts.length - before).toBe(2); // Lisa and Hal once each; Nicole's silence started before On
    expect(sent).toEqual([{ to: "+12155550310", content: `Hi! Here's your booking link again if Friday still works: ${LINK}` }]);
    expect(appended).toEqual([{ phone: "+12155550310", message: sent[0].content }]);
    expect(await rows("2155550310")).toEqual([expect.objectContaining({ step: "c1", variant: "link", status: "sent", quoMessageId: "MSG-1" })]);
    expect(await rows("2155550312")).toEqual([expect.objectContaining({ step: "c1", status: "held", reason: "not_a_test_number" })]);
    expect((await rows("2155550302")).length).toBe(2);
  });

  it("a simple 'ok thanks 👍' does not start the follow-ups over: the next one continues the same silence", async () => {
    await setMessages(ids.lisa, [us(et(15, 10, 16), "Hi Lisa!"), them(et(15, 10, 20), "yes book me for Friday"), us(et(15, 10, 22), `Great! Book here: ${LINK}`, "OP-Lisa"),
      us(et(15, 11, 25), sent[0].content, "MSG-1"), them(et(15, 11, 40), "ok thanks 👍"), us(et(15, 11, 41), "You're welcome!")]);
    await runConversationFollowUps(db, deps, await at(et(16, 10, 5)));
    expect((await rows("2155550310")).map(r => [r.step, r.planStartMs, r.status])).toEqual([["c1", et(15, 10, 22), "sent"], ["c2", et(15, 10, 22), "sent"]]);
    expect(sent.filter(s => s.to === "+12155550310")).toHaveLength(2);
  });

  it("On: a promise to check with the office creates the staff follow-up now; no text, nothing more after", async () => {
    ids.bea = await session("Bea Test", "+12155550314", et(16, 9), [us(et(16, 9, 1), "Hi Bea! It's $200."), them(et(16, 9, 5), "Too high, others charge $150"),
      us(et(16, 9, 10), "I understand! Let me check with the office about matching that and get back to you.")]);
    const summary = await runConversationFollowUps(db, deps, await at(et(16, 11, 15)));
    expect(summary).toMatchObject({ toStaff: 1, sent: 0 });
    expect(await rows("2155550314")).toEqual([expect.objectContaining({ step: "c1", status: "staff", reason: "needs_staff" })]);
    expect(await followUps("2155550314")).toEqual([expect.objectContaining({ agentName: "Instinct", result: "followup", callbackAtMs: et(16, 11, 15) })]);
    expect((await followUps("2155550314"))[0].resultNote).toMatch(/^Follow up by hand: We promised to check a price match/);
    await runConversationFollowUps(db, deps, await at(et(17, 10, 5)));
    expect(await rows("2155550314")).toHaveLength(1);
    expect(sent.filter(s => s.to === "+12155550314")).toEqual([]);
  });

  it("On: 'I'll reach out when ready' waits 5 days, then one check-in goes out; a pause still waits; STOP ends everything", async () => {
    ids.gus = await session("Gus Test", "+12155550318", et(16, 9), [us(et(16, 9, 1), "Hi Gus! How many bedrooms?"), them(et(16, 9, 5), "1 bed. I'll reach out when I'm ready to book"), us(et(16, 9, 10), "Sounds good!")]);
    await runConversationFollowUps(db, deps, await at(et(16, 10, 15)));
    expect(await rows("2155550318")).toEqual([expect.objectContaining({ step: "c1", status: "waiting", reason: "customer_will_reach_out", body: null })]);
    expect(sent.filter(s => s.to === "+12155550318")).toEqual([]);
    await runConversationFollowUps(db, deps, await at(et(17, 10, 5)));
    await runConversationFollowUps(db, deps, await at(et(18, 11, 5)));
    expect(await rows("2155550318")).toHaveLength(1); // nothing the next morning or on day 3

    pausedPhones.add("+12155550318");
    await runConversationFollowUps(db, deps, await at(et(21, 10, 20)));
    expect(await rows("2155550318")).toHaveLength(1); // paused: waits, no row
    pausedPhones.delete("+12155550318");
    await runConversationFollowUps(db, deps, await at(et(21, 10, 25)));
    expect(prompts[prompts.length - 1]).toContain("said they would reach out when ready and we haven't heard from them since");
    expect((await rows("2155550318")).map(r => [r.step, r.status])).toEqual([["c1", "waiting"], ["c3", "sent"]]);
    expect(sent.filter(s => s.to === "+12155550318")).toEqual([{ to: "+12155550318", content: "Hi Gus, just checking in. Whenever you're ready, I'm happy to get your cleaning set up!" }]);

    await pool.query("INSERT INTO sms_opt_outs (phone) VALUES ('+12155550318')");
    await runConversationFollowUps(db, deps, await at(et(22, 12, 0)));
    expect(await rows("2155550318")).toHaveLength(2);
    expect(sent.filter(s => s.to === "+12155550318")).toHaveLength(1);
  });

  it("switching Off stops everything immediately", async () => {
    await saveNudgeSettings(db, { mode: "off", testPhones: "" }, await at(et(23, 11)));
    const before = { sent: sent.length, prompts: prompts.length };
    expect(await runConversationFollowUps(db, deps, await at(et(23, 11, 5)))).toMatchObject({ mode: "off", leads: 0 });
    expect({ sent: sent.length, prompts: prompts.length }).toEqual(before);
  });
});
