import { readFileSync } from "node:fs";
// The new salesperson on real texts (owner-approved 2026-12-15), end to end through the REAL text entry point
// (dispatchClaudeCustomerSms: pause check, session read, claim, task store, staff pause during writing, send, and the real
// booking steps) on a real local throwaway TiDB (SALES_LIVE_TEST_DB on 127.0.0.1). Invented data only. Nothing leaves the
// machine: Claude is scripted, the send and the receiving-line lookup are test doubles, the existing AI's writer is a
// stand-in that records that it was asked. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import type Anthropic from "@anthropic-ai/sdk";
import type { CustomerSmsInput } from "../claudeCustomerSms";

const h = vi.hoisted(() => ({
  db: null as any,
  sent: [] as Array<{ to: string; content: string; fromNumberId: string }>,
  existing: [] as string[],
  answers: [] as Array<Anthropic.Message | ((params: unknown) => Promise<Anthropic.Message>)>,
  claudeCalls: 0,
  officeAlerts: [] as number[],
  onSend: null as null | ((input: { to: string; content: string }) => Promise<void>),
}));
vi.mock("../../db", async importOriginal => ({ ...(await importOriginal<typeof import("../../db")>()), getDb: async () => h.db }));
vi.mock("../../openphone", async importOriginal => ({ ...(await importOriginal<typeof import("../../openphone")>()),
  sendSms: async (input: { to: string; content: string; fromNumberId: string }) => { h.sent.push(input); await h.onSend?.(input); return { success: true, messageId: `AC-out-${h.sent.length}` }; } }));
vi.mock("../../_core/notification", () => ({ notifyOwner: async () => true }));
vi.mock("../claudeSmsAlternative", async importOriginal => ({ ...(await importOriginal<typeof import("../claudeSmsAlternative")>()),
  createReceivingLineReader: () => async () => "+12025550999" }));
// The existing AI's writer: records that it was asked and answers.
vi.mock("../smsBookingQuoteGeneration", async importOriginal => ({ ...(await importOriginal<typeof import("../smsBookingQuoteGeneration")>()),
  createSmsBookingQuoteReplyGenerator: () => async (input: { incomingMessage: string }) => { h.existing.push(input.incomingMessage); return { replyText: "Existing AI reply", task: null }; } }));
vi.mock("./agent", async importOriginal => ({ ...(await importOriginal<typeof import("./agent")>()),
  createSalesAgentClient: () => ({ create: async (params: unknown) => {
    h.claudeCalls++;
    const next = h.answers.shift();
    if (!next) throw new Error("no scripted answer");
    return typeof next === "function" ? next(params) : next;
  } }) }));
vi.mock("../../bookingCompletionNotifications", async importOriginal => ({ ...(await importOriginal<typeof import("../../bookingCompletionNotifications")>()),
  sendBookingCompletionNotifications: async (bookingId: number) => { h.officeAlerts.push(bookingId); } }));

const url = process.env.SALES_LIVE_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, seq = 0;
const LINE = "PN-sales-live";
const rows = (result: unknown): any[] => (result as any)[0];
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const nextPhone = () => `+1302559${String(++seq).padStart(4, "0")}`;

type Block = Anthropic.ContentBlock;
const message = (content: Block[], stop: Anthropic.StopReason): Anthropic.Message => ({ id: "msg_test", type: "message", role: "assistant", model: "test",
  content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as Anthropic.Usage } as Anthropic.Message);
const say = (text: string) => message([{ type: "text", text, citations: null } as Block], "end_turn");
const use = (name: string, input: unknown) => message([{ type: "tool_use", id: `tool_${++seq}`, name, input } as Block], "tool_use");

async function conversation(phone: string, opening: string) {
  const [result] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, lastInboundPhoneNumberId, messageHistory, smsOptOut, createdAt, updatedAt) VALUES (?, ?, 'website', 'OPEN', ?, ?, 0, NOW(), NOW())",
    [phone, "Rosa Prueba", LINE, JSON.stringify([{ role: "assistant", content: opening, ts: Date.now() - 60_000, opMsgId: `AC-open-${++seq}` }])]) as any;
  return Number(result.insertId);
}
async function append(sessionId: number, turn: Record<string, unknown>) {
  await pool.query("UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(? AS JSON)) WHERE id = ?", [JSON.stringify(turn), sessionId]);
}
/** The customer texts; the real entry point handles it (it saves what it sent into the conversation itself). */
async function text(sessionId: number, phone: string, content: string) {
  const id = `AC-in-${++seq}`, at = Date.now();
  await append(sessionId, { role: "user", content, ts: at, opMsgId: id });
  const before = h.sent.length;
  const { dispatchClaudeCustomerSms } = await import("../claudeCustomerSmsApplication");
  const input: CustomerSmsInput = { sessionId, providerMessageId: id, fromPhone: phone, receivingPhoneNumberId: LINE, inboundText: content,
    createdAt: new Date(at).toISOString(), receivedAt: at, isCleaner: false, direction: "incoming" };
  const result = await dispatchClaudeCustomerSms(input);
  // Its 2nd and 3rd texts go out in the background while the conversation is held: wait until it is free.
  const { acquireSalesAgentLock, salesAgentMemoryKey } = await import("./live");
  (await acquireSalesAgentLock(salesAgentMemoryKey({ sessionId, customerPhone: phone, receivingPhoneNumberId: LINE })))();
  const sent = h.sent.slice(before);
  return { outcome: result.outcome, sent: sent.map(s => s.content) };
}
const switchOn = () => pool.query("INSERT INTO app_settings (`key`, `value`, label) VALUES ('instinctSalesAgentNewCustomers', 'true', 'test') ON DUPLICATE KEY UPDATE `value` = 'true'");
const memoryRow = async (sessionId: number) => rows(await pool.query("SELECT channel, quickAction, cardStatus, metadata FROM ops_chat_messages WHERE quickAction = 'sales_agent_memory' AND sessionId = ?", [sessionId]));
const memoryOf = async (sessionId: number) => { const [row] = await memoryRow(sessionId); return row ? JSON.parse(row.metadata).memory : null; };
const bookingsOf = async (phone: string) => rows(await pool.query("SELECT id, status, publicBookingNumber, bookedByAgentName FROM bookings WHERE customerPhone = ?", [phone]));
const tasksOf = async (sessionId: number) => rows(await pool.query("SELECT metadata FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ?", [sessionId]))
  .map(row => JSON.parse(row.metadata).task);
const bookRequest = () => ({ service: "standard", bedrooms: 2, bathrooms: 1, frequency: "one-time", date: day(10), time: "10:30",
  address: "45 Invented Lane, Testville, DE 19901", name: "Rosa Prueba", customer_agreement: "Yes please book it" });

run("the new salesperson through the real text entry point (local TiDB)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); h.db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query(readFileSync("server/versioned-migrations/0085_create_instinct_conversation_pauses.sql", "utf8"));
    for (const table of ["conversation_sessions", "madison_sms_drafts", "ops_chat_messages", "sms_opt_outs", "app_settings", "bookings", "leadflow_jobs", "booking_series",
      "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "customer_portal_accounts", "cleaner_profiles", "instinct_conversation_pauses"])
      await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); await pool?.end(); });
  beforeEach(async () => {
    vi.stubEnv("CLAUDE_CUSTOMER_SMS_ENABLED", "true"); vi.stubEnv("CLAUDE_CUSTOMER_SMS_START_AT", "2026-01-01T00:00:00Z");
    vi.stubEnv("CLAUDE_CUSTOMER_SMS_SCOPE", "all_customers"); vi.stubEnv("ANTHROPIC_API_KEY", "test-not-a-real-key");
    h.sent.length = 0; h.existing.length = 0; h.answers.length = 0; h.claudeCalls = 0; h.officeAlerts.length = 0; h.onSend = null;
    await pool.query("DELETE FROM app_settings");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("switch OFF (the default): the existing AI answers a new customer; the salesperson is never asked", async () => {
    const phone = nextPhone(), sid = await conversation(phone, "Hi Rosa, thanks for reaching out!");
    expect(await text(sid, phone, "How much is a cleaning?")).toEqual({ outcome: "accepted", sent: ["Existing AI reply"] });
    expect(h.existing).toEqual(["How much is a cleaning?"]);
    expect(h.claudeCalls).toBe(0);
    expect(await memoryRow(sid)).toEqual([]);
  });

  it("switch ON, new customer: only the salesperson answers; one text sent; its memory is a hidden row", async () => {
    await switchOn();
    const phone = nextPhone(), sid = await conversation(phone, "Hi Rosa, thanks for reaching out!");
    h.answers.push(say("Happy to help! How many bedrooms and bathrooms is your home?"));
    expect(await text(sid, phone, "How much is a cleaning?")).toEqual({ outcome: "accepted", sent: ["Happy to help! How many bedrooms and bathrooms is your home?"] });
    expect(h.existing).toEqual([]);
    expect(h.claudeCalls).toBe(1);
    const [row] = await memoryRow(sid);
    expect(row).toMatchObject({ channel: "instinct_sms", quickAction: "sales_agent_memory", cardStatus: "active" });
    expect(JSON.parse(row.metadata)).toMatchObject({ kind: "sales-agent-memory", version: 1, revision: 1,
      memory: { turns: [{ text: 1, customer: "How much is a cleaning?", reply: "Happy to help! How many bedrooms and bathrooms is your home?" }] } });
  });

  it("books once with the payment link; stays with the salesperson while no card is saved; the existing AI after the card", async () => {
    await switchOn();
    const phone = nextPhone(), sid = await conversation(phone, "Hi Rosa, thanks for reaching out!");
    h.answers.push(say("A Standard cleaning for a 2 bed 1 bath home. Want me to book it?"));
    await text(sid, phone, "How much for a 2 bed 1 bath standard cleaning?");
    const request = bookRequest();
    h.answers.push(use("prepare_booking", request), say("Done, you're all set!"));
    const booked = await text(sid, phone, `Yes please book it for ${request.date} at 10:30, 45 Invented Lane, Testville, DE 19901, Rosa Prueba`);
    expect(booked.outcome).toBe("accepted");
    expect(booked.sent).toHaveLength(1);
    expect(booked.sent[0]).toMatch(/\/add-payment\/bp1_[A-Za-z0-9_-]{44}/);
    const made = await bookingsOf(phone);
    expect(made).toEqual([expect.objectContaining({ status: "needs_attention", bookedByAgentName: "Instinct · AI SMS" })]);
    expect(h.existing).toEqual([]);
    expect((await memoryOf(sid)).actions).toEqual([expect.objectContaining({ status: "recorded", booking: expect.objectContaining({ bookingId: made[0].id }) })]);
    // Still new (its own booking, no card): the salesperson answers; nothing is booked again.
    h.answers.push(say("You're welcome, Rosa! See you then."));
    expect(await text(sid, phone, "Thank you!")).toEqual({ outcome: "accepted", sent: ["You're welcome, Rosa! See you then."] });
    expect(await bookingsOf(phone)).toHaveLength(1);
    // The customer saved a card: now an existing customer, so the existing AI answers.
    await pool.query("UPDATE booking_payment_profiles SET stripePaymentMethodId = 'pm_test_invented' WHERE bookingId = ?", [made[0].id]);
    const calls = h.claudeCalls;
    expect(await text(sid, phone, "Can I add the fridge?")).toEqual({ outcome: "accepted", sent: ["Existing AI reply"] });
    expect(h.claudeCalls).toBe(calls);
    expect(h.existing).toEqual(["Can I add the fridge?"]);
  });

  it("existing customers, team members and portal accounts stay with the existing AI", async () => {
    await switchOn();
    const job = nextPhone(), team = nextPhone(), account = nextPhone();
    await pool.query("INSERT INTO leadflow_jobs (origin, jobDate, customerName, customerPhone, bookingStatus) VALUES ('launch27', ?, 'Imported Customer', ?, 'completed')", [day(-30), job.slice(2)]);
    await pool.query("INSERT INTO cleaner_profiles (name, phone) VALUES ('Team Member', ?)", [`(${team.slice(2, 5)}) ${team.slice(5, 8)}-${team.slice(8)}`]);
    await pool.query("INSERT INTO customer_portal_accounts (customerName, customerPhone, createdAt, updatedAt) VALUES ('Portal Customer', ?, NOW(), NOW())", [account]);
    for (const phone of [job, team, account]) {
      const sid = await conversation(phone, "Hi!");
      expect(await text(sid, phone, "Hello, question about my cleaning")).toEqual({ outcome: "accepted", sent: ["Existing AI reply"] });
      expect(await memoryRow(sid)).toEqual([]);
    }
    expect(h.claudeCalls).toBe(0);
    expect(h.existing).toHaveLength(3);
  });

  it("AI paused for the customer: neither AI answers and nothing is sent (existing pause check)", async () => {
    await switchOn();
    const phone = nextPhone(), sid = await conversation(phone, "Hi!");
    const { pauseInstinct } = await import("../conversationPause");
    await pauseInstinct(h.db, { phone, source: "leadflow", byName: "Maria" });
    expect(await text(sid, phone, "How much is a cleaning?")).toEqual({ outcome: "paused", sent: [] });
    expect(h.claudeCalls).toBe(0); expect(h.existing).toEqual([]);
  });

  it("staff take over while the salesperson is writing: nothing is booked or sent; its memory says no reply went out", async () => {
    await switchOn();
    const phone = nextPhone(), sid = await conversation(phone, "Hi!");
    const request = bookRequest();
    const { pauseInstinct } = await import("../conversationPause");
    h.answers.push(async () => { await pauseInstinct(h.db, { phone, source: "leadflow", byName: "Maria" }); return use("prepare_booking", request); },
      say("Your booking request is in!"));
    const result = await text(sid, phone, `Yes please book it for ${request.date} at 10:30, 45 Invented Lane, Testville, DE 19901, Rosa Prueba`);
    expect(result).toEqual({ outcome: "paused", sent: [] });
    expect(await bookingsOf(phone)).toEqual([]);
    const memory = await memoryOf(sid);
    expect(memory.turns.at(-1).reply).toBeNull();
    expect(memory.actions.every((action: any) => !action.booking)).toBe(true);
  });

  it("a held reply: the existing holding text goes out and staff get the task", async () => {
    await switchOn();
    const phone = nextPhone(), sid = await conversation(phone, "Hi!");
    h.answers.push(say("It's only $1 today!"), say("It's only $1 today!"));
    const { HOLDING_REPLY_TEXT } = await import("../lenientReply");
    expect(await text(sid, phone, "How much is a cleaning?")).toEqual({ outcome: "accepted", sent: [HOLDING_REPLY_TEXT] });
    const [task] = await tasksOf(sid);
    expect(task.items[0].title).toContain("SALES_AGENT_HELD");
    expect((await memoryOf(sid)).turns[0].reply).toBeNull();
    // The next text: the salesperson knows the holding text went out (from us), not as its own words.
    h.answers.push(say("Sorry for the wait! How many bedrooms and bathrooms?"));
    await text(sid, phone, "Hello?");
    expect((await memoryOf(sid)).turns[0].reply).toBe(`[LeadFlow note: our team texted the customer:] ${HOLDING_REPLY_TEXT}`);
  });

  // ── Natural texting (owner-approved 2026-12-15) ─────────────────────────────────────────────────────────────────────
  const historyOf = async (sessionId: number) => JSON.parse(rows(await pool.query("SELECT messageHistory FROM conversation_sessions WHERE id = ?", [sessionId]))[0].messageHistory);

  it("several texts: the first through the text service, the next about 2 s later; both saved as Instinct's texts with Quo's IDs", async () => {
    await switchOn();
    const lines: string[] = [];
    vi.mocked(console.log).mockImplementation((line: unknown) => { lines.push(String(line)); });
    const phone = nextPhone(), sid = await conversation(phone, "Hi Rosa, thanks for reaching out!");
    h.answers.push(say("Intent: question\nHi Rosa! Yes, we clean in Testville.\n---\nWhat kind of cleaning were you thinking?"));
    const started = Date.now();
    expect(await text(sid, phone, "Do you clean in Testville?")).toEqual({ outcome: "accepted",
      sent: ["Hi Rosa! Yes, we clean in Testville.", "What kind of cleaning were you thinking?"] });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
    const ours = (await historyOf(sid)).filter((turn: any) => turn.senderName === "Instinct");
    expect(ours).toEqual([
      expect.objectContaining({ role: "assistant", content: "Hi Rosa! Yes, we clean in Testville.", opMsgId: "AC-out-1", to: [phone] }),
      expect.objectContaining({ role: "assistant", content: "What kind of cleaning were you thinking?", opMsgId: "AC-out-2", to: [phone],
        fromNumberId: LINE, receivingPhoneNumberId: LINE, from: "+12025550999" }),
    ]);
    const [session] = rows(await pool.query("SELECT lastMessageText, lastMessageRole FROM conversation_sessions WHERE id = ?", [sid]));
    expect(session).toEqual({ lastMessageText: "What kind of cleaning were you thinking?", lastMessageRole: "assistant" });
    const timing = JSON.parse(lines.find(line => line.startsWith("[SalesAgent][Timing] "))!.slice(21));
    expect(timing).toMatchObject({ session: sid, outcome: "accepted", texts: 2, written: 2, firstTextId: "AC-out-1", moreTexts: [{ messageId: "AC-out-2" }], stopped: null });
    // The next text: both earlier texts are recognised as its own (no "our team texted" note).
    h.answers.push(say("Great choice. A deep cleaning for a 2 bed 1 bath is our most thorough option."));
    await text(sid, phone, "Deep cleaning, 2 bed 1 bath");
    const memory = await memoryOf(sid);
    expect(memory.turns.map((turn: any) => turn.reply)).toEqual(["Hi Rosa! Yes, we clean in Testville.\n---\nWhat kind of cleaning were you thinking?",
      "Great choice. A deep cleaning for a 2 bed 1 bath is our most thorough option."]);
  });

  it("the customer texts again before the next text: it is not sent, and that text is answered seeing what was sent", async () => {
    await switchOn();
    const phone = nextPhone(), sid = await conversation(phone, "Hi!");
    h.answers.push(say("Hi! Happy to help.\n---\nHow many bedrooms and bathrooms?"));
    h.onSend = async () => { h.onSend = null; await append(sid, { role: "user", content: "it's 2 bed 1 bath", ts: Date.now() + 5, opMsgId: `AC-in-late-${++seq}` }); };
    expect(await text(sid, phone, "Hi, how much is a cleaning?")).toEqual({ outcome: "accepted", sent: ["Hi! Happy to help."] });
    expect((await historyOf(sid)).filter((turn: any) => turn.senderName === "Instinct").map((turn: any) => turn.content)).toEqual(["Hi! Happy to help."]);
    expect((await memoryOf(sid)).turns[0].reply).toBe("Hi! Happy to help.");
  });

  it("AI paused right after the first text: the next text is not sent", async () => {
    await switchOn();
    const phone = nextPhone(), sid = await conversation(phone, "Hi!");
    h.answers.push(say("Hi! Happy to help.\n---\nHow many bedrooms and bathrooms?"));
    const { pauseInstinct } = await import("../conversationPause");
    h.onSend = async () => { h.onSend = null; await pauseInstinct(h.db, { phone, source: "leadflow", byName: "Maria" }); };
    expect(await text(sid, phone, "How much is a cleaning?")).toEqual({ outcome: "accepted", sent: ["Hi! Happy to help."] });
  });

  it("test numbers: only a listed number gets the salesperson; other new customers stay with the existing AI", async () => {
    await switchOn();
    const listed = nextPhone(), other = nextPhone();
    await pool.query("INSERT INTO app_settings (`key`, `value`, label) VALUES ('instinctSalesAgentTestPhones', ?, 'test')", [`(${listed.slice(2, 5)}) ${listed.slice(5, 8)}-${listed.slice(8)}`]);
    const otherSid = await conversation(other, "Hi!");
    expect(await text(otherSid, other, "How much is a cleaning?")).toEqual({ outcome: "accepted", sent: ["Existing AI reply"] });
    expect(h.claudeCalls).toBe(0);
    const listedSid = await conversation(listed, "Hi!");
    h.answers.push(say("Happy to help! How many bedrooms and bathrooms?"));
    expect(await text(listedSid, listed, "How much is a cleaning?")).toEqual({ outcome: "accepted", sent: ["Happy to help! How many bedrooms and bathrooms?"] });
    expect(h.claudeCalls).toBe(1);
  });
});
