// Follow-ups for existing customers who asked to book (owner-approved 2026-12-27), on a real LOCAL TiDB only.
// Invented people and numbers; the AI, the text sender and the pause check are fakes. Skipped without LEAD_CALLS_TEST_DB on 127.0.0.1.
// Run with TZ=UTC, like the server: the booked check (bookedSince.ts) reads the database's times as UTC.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { easternToMs } from "./leadFollowUpRules";
import { readNudgeSettings, runConversationFollowUps, saveNudgeSettings, type NudgeDeps } from "./conversationFollowUpJob";
import { postCustomerWaitingCard } from "./customerWaitingCard";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute); // Mon Dec 14 2026 …
const SETTING_KEYS = "('conversationFollowUpsMode', 'conversationFollowUpsSince', 'conversationFollowUpsTestPhones', 'customerFollowUpsMode', 'customerFollowUpsSince')";
const FOLLOW_UP = "Hi Rae, just let me know which day works and I'll get it set up for you.";

const prompts: string[] = [];
const sent: Array<{ to: string; content: string }> = [];
const broadcasts: string[] = [];
const deps: NudgeDeps = {
  writer: async ({ userPrompt }) => { prompts.push(userPrompt); return JSON.stringify({ decision: "send", reason: "ask which day", priceChecks: [], text: userPrompt.includes("Rae") ? FOLLOW_UP : "Hi Jamie, which day works for you?" }); },
  sendSms: async input => { sent.push(input); return { success: true, messageId: `MSG-${sent.length}` }; },
  // Like the real one: the follow-up is added to the customer's conversation.
  appendToConversation: async input => {
    const [found] = await pool.query("SELECT id, messageHistory FROM conversation_sessions WHERE leadPhone = ? ORDER BY id DESC LIMIT 1", [input.phone]) as any;
    const history = JSON.parse(found[0].messageHistory);
    history.push({ role: "assistant", content: input.message, ts: input.sentAtMs, senderName: "Follow-up" });
    await pool.query("UPDATE conversation_sessions SET messageHistory = ?, updatedAt = ? WHERE id = ?", [JSON.stringify(history), new Date(input.sentAtMs), found[0].id]);
  },
  isPaused: async () => false,
  postWaitingCard: input => postCustomerWaitingCard(db as any, input, event => { broadcasts.push(event); }),
};
async function at(ms: number) { vi.setSystemTime(ms); return ms; }
type Msg = { role: string; content: string; ts: number; senderName?: string };
const us = (ts: number, content: string, senderName = "Instinct"): Msg => ({ role: "assistant", content, ts, senderName });
const them = (ts: number, content: string): Msg => ({ role: "user", content, ts });

async function session(name: string, phone: string, messages: Msg[], extra: Record<string, unknown> = {}): Promise<number> {
  const updated = Math.max(...messages.map(m => m.ts));
  const row = { leadName: name, leadPhone: phone, stage: "QUOTE_SENT", messageHistory: JSON.stringify(messages), leadSource: "cs-inbound",
    createdAt: new Date(messages[0].ts), updatedAt: new Date(updated), ...extra };
  const columns = Object.keys(row);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
  return Number(result.insertId);
}
async function rows(phoneKey: string) {
  const [result] = await pool.query("SELECT step, planStartMs, variant, status, reason, body FROM lead_followup_texts WHERE leadPhone = ? ORDER BY id", [phoneKey]) as any;
  return (result as any[]).map(r => ({ ...r, planStartMs: Number(r.planStartMs) })) as Array<{ step: string; planStartMs: number; variant: string | null; status: string; reason: string | null; body: string | null }>;
}
async function cards() {
  const [result] = await pool.query("SELECT channel, authorName, authorRole, body, quickAction, metadata, sessionId FROM ops_chat_messages WHERE quickAction = 'customer_waiting' ORDER BY id") as any;
  return result as Array<{ channel: string; authorName: string; authorRole: string; body: string; quickAction: string; metadata: string; sessionId: number }>;
}
async function cleanup() {
  await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+121555504%'");
  await pool.query("DELETE FROM lead_followup_texts WHERE leadPhone LIKE '21555504%'");
  await pool.query("DELETE FROM ops_chat_messages WHERE quickAction = 'customer_waiting'");
  await pool.query(`DELETE FROM app_settings WHERE \`key\` IN ${SETTING_KEYS}`);
}

run("follow-ups for existing customers who asked to book, on a real local TiDB", () => {
  const ids: Record<string, number> = {};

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

  it("is Off by default, separately from leads", async () => {
    expect(await readNudgeSettings(db)).toMatchObject({ mode: "off", customerMode: "off", customerSinceMs: null });
    expect(await runConversationFollowUps(db, deps, await at(et(14, 8, 5)))).toMatchObject({ customers: 0, written: 0 });
  });

  it("Preview: only the customer who asked to book and got our question; not a closing line, not a cleaner, not one who booked after asking", async () => {
    await saveNudgeSettings(db, { mode: "off", testPhones: "", customerMode: "preview" }, await at(et(14, 8, 30)));
    expect(await readNudgeSettings(db)).toMatchObject({ mode: "off", sinceMs: null, customerMode: "preview", customerSinceMs: et(14, 8, 30) });
    ids.jamie = await session("Jamie Test", "+12155550402", [us(et(13, 15), "We can do the new place monthly for $200", "Office Staff"), them(et(13, 15, 5), "ok"),
      them(et(14, 9), "Can I schedule a cleaning?"), us(et(14, 9, 1), "Is this for 12 Oak St? And what day works for you?")]);
    await session("Pat Test", "+12155550404", [them(et(14, 9), "Can I book Tuesday at 9?"), us(et(14, 9, 1), "You're all set for Tuesday at 9. Have a nice day!")]);
    await session("Cleaner Test", "+12155550406", [them(et(14, 9), "Can I reschedule my shift?"), us(et(14, 9, 1), "Which day?")], { csQueue: "Teams" });
    await session("Quinn Test", "+12155550408", [them(et(14, 9), "I'd like to book again"), us(et(14, 9, 1), "Great! Which day works?")], { isBooked: 1, bookedAt: new Date(et(14, 9, 30)) });

    const summary = await runConversationFollowUps(db, deps, await at(et(14, 10, 5)));
    expect(summary).toMatchObject({ customerMode: "preview", customers: 3, written: 1, previewed: 1, sent: 0 });
    expect(sent).toEqual([]);
    expect(await rows("2155550402")).toEqual([expect.objectContaining({ step: "c1", planStartMs: et(14, 9, 1), variant: "cbefore", status: "preview", body: "Hi Jamie, which day works for you?" })]);
    expect(prompts[0]).toContain("Can I schedule a cleaning?");
    for (const phone of ["2155550404", "2155550406", "2155550408"]) expect(await rows(phone)).toEqual([]);
  });

  it("On: switching restarts the clock (no texts for earlier silences); a new request gets 3 follow-ups, then one Waiting on customer card", async () => {
    await saveNudgeSettings(db, { mode: "off", testPhones: "", customerMode: "on" }, await at(et(15, 8)));
    ids.rae = await session("Rae Test", "+12155550410", [them(et(15, 9), "Do you have availability next week?"), us(et(15, 9, 2), "Yes! What day works best for you?")]);
    await runConversationFollowUps(db, deps, await at(et(15, 10, 5)));
    expect(sent).toEqual([{ to: "+12155550410", content: FOLLOW_UP }]);
    expect((await rows("2155550402")).length).toBe(1); // Jamie's silence started before On

    await runConversationFollowUps(db, deps, await at(et(15, 16)));
    expect(sent).toHaveLength(1); // one a day
    await runConversationFollowUps(db, deps, await at(et(16, 10, 5)));
    await runConversationFollowUps(db, deps, await at(et(17, 11, 5)));
    expect((await rows("2155550410")).map(r => [r.step, r.status, r.planStartMs])).toEqual([["c1", "sent", et(15, 9, 2)], ["c2", "sent", et(15, 9, 2)], ["c3", "sent", et(15, 9, 2)]]);
    expect(sent).toHaveLength(3);
    expect(await cards()).toEqual([]);

    await runConversationFollowUps(db, deps, await at(et(18, 11, 4)));
    expect(await cards()).toEqual([]); // not a full day yet
    const summary = await runConversationFollowUps(db, deps, await at(et(18, 11, 10)));
    expect(summary).toMatchObject({ cards: 1, sent: 0 });
    const [card] = await cards();
    expect(card).toMatchObject({ channel: "command", authorName: "LeadFlow", authorRole: "system", sessionId: ids.rae });
    expect(card.body).toBe(`⏳ Waiting on customer — Rae Test\nAsked to book on Tue 12/15.\nNo reply to 3 follow-ups. Please call or text them, or mark this done.\n"${FOLLOW_UP}"`);
    expect(JSON.parse(card.metadata)).toEqual({ customerPhone: "+12155550410", customerName: "Rae Test", askedAtMs: et(15, 9), silenceAtMs: et(15, 9, 2), staffReason: null });
    expect(broadcasts).toEqual(["new_message"]);
    expect((await rows("2155550410")).at(-1)).toMatchObject({ step: "cw", status: "card", reason: "no_reply" });

    await runConversationFollowUps(db, deps, await at(et(19, 11, 10)));
    await runConversationFollowUps(db, deps, await at(et(20, 11, 10)));
    expect(await cards()).toHaveLength(1); // once per silence
    expect(sent).toHaveLength(3);
  });
});
