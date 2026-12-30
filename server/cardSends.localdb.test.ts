// Send it / Don't send on a card (owner, 2026-12-30) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a local
// throwaway database. The AI is scripted and sending is a test double: nothing leaves this machine. Invented data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async (): Promise<Record<string, unknown>> => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./webPush", () => ({ sendPushToAll: vi.fn(async () => undefined) }));

import { opsChatMessages } from "../drizzle/schema";
import { cardSendFrom, type CardSend } from "../shared/cardSends";
import { readBoardCardState } from "../shared/boardCardState";
import type { MayaClient, MayaToolResult, MayaToolRunner, MayaTools } from "./maya/chat";
import { answerCardSend, CardSendError, threadSends, waitingSends, withWaitForOk, type CardSendDeps } from "./maya/cardSends";
import { answerCardSendLive } from "./maya/cardSendsLive";
import { cardsToLookAt, forgetLooks } from "./maya/cardFollowUp";
import { cardsToFollowThrough, closeAfterApprovedText, followThroughCard, lookAgain, lookAtCard, readCardRow, reopenUnanswered, type FollowThroughDeps } from "./maya/followThrough";
import type { AgentTimer } from "./maya/timers";
import { createTools } from "./cardFollowUpTestTools";
import { addToOpenTask, createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";

const url = process.env.AGENT_PLANS_TEST_DB;
const run = url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url) ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const MIN = 60_000, PHONE = "+13025550231";
const toolUse = (name: string, input: Record<string, unknown> = {}) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const script: Record<string, unknown>[] = [];
const requests: any[] = [];
const client: MayaClient = { create: vi.fn(async (request: any) => {
  requests.push(request);
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const { definitions, runTool, timers, sent: aiSent } = createTools();
const all = [...definitions, ...["email_customer", "call_person"].map((name) => withWaitForOk({ name, description: name, input_schema: { type: "object" as const, properties: {} } }))];
const pdf = { url: "https://files.test/quote.pdf", name: "Quote.pdf" };
const deps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate: { name: string }) => `You are ${teammate.name}.`,
  tools: async (_message: any, teammate: any) => ({ definitions: all, run: runTool(db, teammate) as MayaToolRunner, timers: () => timers.splice(0), attached: () => [pdf] }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined), askPeople: async () => ["Jo Park"],
} as unknown as FollowThroughDeps;
/** The click's own sender: what went out, or why not. */
const out: Array<{ tool: string; input: Record<string, unknown>; files?: unknown }> = [];
let broken: string | null = null;
const click: CardSendDeps = { broadcast: vi.fn(), run: async ({ item }): Promise<MayaToolResult> => {
  await new Promise((resolve) => setTimeout(resolve, 30));
  if (broken) return { output: { error: broken }, action: { tool: item.tool, ok: false, summary: broken } };
  out.push({ tool: item.tool, input: item.input, ...(item.files ? { files: item.files } : {}) });
  return { output: { sent: true }, action: { tool: item.tool, ok: true, summary: "Sent" } };
} };

const store = () => createClaudeCustomerTasksStore(db as never);
const thread = async (cardId: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [cardId])) as any)[0] as any[];
const ago = (minutes: number) => new Date(Date.now() - minutes * MIN);
const text = (words: string, more: Record<string, unknown> = {}) => toolUse("text_customer", { phone: PHONE, customerName: "Dana Reyes", text: words, ...more });
const finish = (more: Record<string, unknown> = {}) => toolUse("finish_card", { outcome: "needs_you", summary: "Text Dana?", only_ok_left: true, message: "@Jo Park, Dana needs this answer.", ...more });

async function work(id: number, steps: Record<string, unknown>[]) {
  if (!steps.length) return;
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [ago(2), id]);
  script.push(...steps);
  await followThroughCard(db, (await cardsToFollowThrough(db, Date.now())).find((card) => card.id === id)!, deps);
  expect(script).toHaveLength(0);
}
async function task(steps: Record<string, unknown>[], items = [{ title: "Answer Dana about Friday", evidenceQuote: "Can we move Friday?" }]): Promise<number> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [PHONE, "Dana Reyes", "[]"]);
  const stamp = Date.now() - 62 * MIN;
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: PHONE,
    sourceMessageId: `SB-${Math.random()}`, sourceText: "Can we move Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Move Friday", items } } as any, `sends:${stamp}:${Math.random()}`))!);
  await work(id, steps);
  return id;
}
async function board(quickAction: string, steps: Record<string, unknown>[]): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: "System", authorRole: "system", body: `Card ${quickAction}`, quickAction, metadata: JSON.stringify({ customerPhone: PHONE }), createdAt: ago(2) } as any);
  await work(Number(result.insertId), steps);
  return Number(result.insertId);
}
const waiting = async (cardId: number) => (await waitingSends(db, cardId))[0]!;
const last = async (cardId: number) => { const rows = await thread(cardId), meta = JSON.parse(rows.at(-1).metadata); return { id: rows.at(-1).id as number, meta, send: cardSendFrom(meta) as CardSend }; };
const answer = (messageId: number, send = true, by = "Jo Park") => answerCardSend(db, { messageId, send, by }, click);

run("one click on a card, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["gmail_thread_meta", "gmail_sent_log", "bookings", "ops_chat_messages", "conversation_sessions", "instinct_conversation_pauses", "lead_call_attempts"]) await pool.query(`DELETE FROM ${table}`);
    script.length = 0; requests.length = 0; timers.length = 0; out.length = 0; aiSent.length = 0; broken = null; forgetLooks(); fakes.sendSms.mockClear();
  });

  it("the AI's text goes on the card word for word and nothing is sent; Send it sends exactly that, once, and closes the card without AI", async () => {
    const id = await task([text("Friday at 10 works. See you then!"), finish()]);
    expect(aiSent).toEqual([]);
    const row = await waiting(id);
    expect(row.send).toMatchObject({ cardId: id, state: "waiting", only: true, closes: true, items: [{ tool: "text_customer", to: `Dana Reyes, ${PHONE}`, text: "Friday at 10 works. See you then!" }] });
    const before = requests.length;
    const both = await Promise.allSettled([answer(row.id), answer(row.id, true, "Sam Lee"), answer(row.id, false, "Kim Doe")]);
    expect(both.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
    const winner = (await last(id)).send;
    expect(out).toHaveLength(winner.state === "sent" ? 1 : 0);
    if (winner.state === "sent") expect(out[0]!.input).toEqual({ phone: PHONE, customerName: "Dana Reyes", text: "Friday at 10 works. See you then!" });
    expect(requests).toHaveLength(before);
    const done = (await store().get(id))!;
    expect(done).toMatchObject({ status: "done", completionNote: expect.stringMatching(/ sent it\.$| chose not to send it\.$/) });
    expect(done.items.every((item) => item.completedBy)).toBe(true);
    expect((await last(id)).meta.agentFollowThrough.state).toBe("handled");
    await expect(answer(row.id)).rejects.toThrow(/already answered/);
    expect(out.length).toBeLessThanOrEqual(1);
  });

  it("Don't send: nothing goes out, the card closes and says who chose that", async () => {
    const id = await task([text("Friday at 10 works."), finish()]);
    expect(await answer((await waiting(id)).id, false)).toEqual({ state: "not_sent", closed: true });
    expect(out).toEqual([]);
    expect(await store().get(id)).toMatchObject({ status: "done", completionNote: "Jo Park chose not to send it." });
  });

  it("a text and an email with its PDF: both shown, one click sends both", async () => {
    await pool.query("INSERT INTO gmail_thread_meta (threadId, senderEmail, subject, lastMessageAt) VALUES ('T-1', 'dana@example.test', 'Your quote', ?)", [Date.now()]);
    const id = await task([toolUse("email_customer", { email: "Dana@example.test", subject: "New", text: "Your quote is attached.", attachPdfs: true }), text("I emailed your quote."), text("I just emailed your quote."), finish()]);
    const row = await waiting(id);
    expect(row.send.items).toMatchObject([{ tool: "email_customer", to: "dana@example.test", subject: "Your quote", files: [pdf] }, { tool: "text_customer", text: "I just emailed your quote." }]);
    expect(await answer(row.id)).toEqual({ state: "sent", closed: true });
    expect(out).toMatchObject([{ tool: "email_customer", files: [pdf] }, { tool: "text_customer" }]);
  });

  it("it couldn't be sent: the card stays open and says so, and a second try never repeats what already went out", async () => {
    const id = await task([toolUse("email_customer", { email: "dana@example.test", subject: "Friday", text: "See you Friday." }), text("See you Friday."), finish()]);
    const row = await waiting(id);
    const flaky: CardSendDeps = { ...click, run: async (input) => { if (input.item.tool === "text_customer") broken = "The text was not sent (invented)."; const result = await click.run(input); broken = null; return result; } };
    expect(await answerCardSend(db, { messageId: row.id, send: true, by: "Jo Park" }, flaky)).toEqual({ state: "failed", closed: false, error: "The text was not sent (invented)." });
    expect((await store().get(id))!.status).not.toBe("done");
    expect((await last(id)).send).toMatchObject({ state: "waiting", error: "The text was not sent (invented)." });
    expect(await answer(row.id)).toEqual({ state: "sent", closed: true });
    expect(out.map((entry) => entry.tool)).toEqual(["email_customer", "text_customer"]);
  });

  it("an undecided refund can't be buried by the click; once a person ticks it, the click closes the card", async () => {
    const id = await task([text("We're looking into it."), finish()], [{ title: "Decide the refund for Friday", evidenceQuote: "refund" }, { title: "Answer Dana", evidenceQuote: "Can we move Friday?" }]);
    const row = await waiting(id);
    await expect(answer(row.id)).rejects.toThrow(/First decide: Decide the refund/);
    expect(out).toEqual([]);
    const jo = { id: "7", name: "Jo Park" }, card = (await store().get(id))!;
    if (!card.owner) await store().claimTask(id, jo);
    await store().tickItem(id, card.items[0]!.id, jo);
    expect(await answer(row.id)).toEqual({ state: "sent", closed: true });
  });

  it("another step left open: the click still sends, and the card stays open", async () => {
    const id = await task([text("All set."), finish({ only_ok_left: false, waiting_for: "staff" })]);
    expect(await answer((await waiting(id)).id)).toEqual({ state: "sent", closed: false });
    expect(out.map((entry) => entry.tool)).toEqual(["text_customer"]);
    expect((await store().get(id))!.status).not.toBe("done");
  });

  it("something the customer asks for after the buttons appeared is never closed by the click", async () => {
    const id = await task([text("Friday at 10 works."), finish()]), row = await waiting(id), persistence = createClaudeCustomerTaskPersistence();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db.transaction(async (tx) => addToOpenTask(tx as never, persistence.parseTask(await persistence.taskRow(tx as never, id)), { key: "later", sourceMessageId: "L-1", text: "And please send a receipt", items: [{ title: "Send the receipt" }] }));
    await expect(answer(row.id)).rejects.toThrow("Something new came in: Send the receipt");
    expect(out).toEqual([]);
    expect((await store().get(id))!.status).not.toBe("done");
  });

  it("\"customer not told\" is what the click settles, either way: the card shows the buttons and one click closes it", async () => {
    for (const send of [true, false]) {
      const id = await task([]), [row]: any = (await pool.query("SELECT metadata FROM ops_chat_messages WHERE id = ?", [id])), meta = JSON.parse(row[0].metadata);
      meta.task.items = [{ id: `flag-untold-${id}`, title: "Tell the customer about this change", evidenceQuote: "Can we move Friday?", completedBy: null, completedAt: null }];
      await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(meta), id]);
      await work(id, [text("Your cleaning is moved to Friday."), finish()]);
      const waits = await waiting(id);
      expect(waits.send).toMatchObject({ state: "waiting", only: true });
      expect(await answer(waits.id, send)).toMatchObject({ closed: true });
      const done = (await store().get(id))!;
      expect(done).toMatchObject({ status: "done" });
      expect(done.items[0]).toMatchObject({ title: send ? "The customer knows about this change" : "The customer wasn't told: no need", completedBy: { name: "Jo Park" } });
      expect(out).toHaveLength(1);
      await pool.query("DELETE FROM conversation_sessions");
    }
  });

  it("\"handled\" with a message still to click, or no finish_card at all, waits for the click", async () => {
    const id = await task([text("All set."), finish({ outcome: "handled", only_ok_left: undefined })]);
    expect((await store().get(id))!.status).not.toBe("done");
    expect((await waiting(id)).send).toMatchObject({ only: true });
    const other = await board("low_rating", [text("Sorry about that."), { stop_reason: "end_turn", content: [{ type: "text", text: "Ready to go." }] }]);
    expect((await last(other)).meta.agentFollowThrough).toMatchObject({ state: "needs_you", onlyOkLeft: true });
    expect(await answer((await waiting(other)).id)).toEqual({ state: "sent", closed: true });
    expect(readBoardCardState((await readCardRow(db, other))!.metadata)).toMatchObject({ doneBy: expect.any(String), note: "Jo Park sent it." });
  });

  it("a card someone else has is finished by the click too; a no-show card sends but closes by its own proof", async () => {
    const id = await task([text("All set."), finish()]);
    const card = (await store().get(id))!, sam = { id: "9", name: "Sam Lee" };
    await store().claimTask(id, sam, card.owner?.id);
    expect(await answer((await waiting(id)).id)).toEqual({ state: "sent", closed: true });
    const late = await board("possible_noshow", [text("Your team is on the way."), finish()]);
    expect(await answer((await waiting(late)).id)).toEqual({ state: "sent", closed: false });
    expect(readBoardCardState((await readCardRow(db, late))!.metadata).doneBy).toBeNull();
  });

  it("a call is never placed by the AI: Call places it and the card stays until the call is over; Don't call closes it", async () => {
    const call = toolUse("call_person", { phone: PHONE, personName: "Dana Reyes", about: "Friday's cleaning", instructions: "Ask whether Thursday works instead." });
    const id = await task([call, finish()]);
    const row = await waiting(id);
    expect(row.send.items).toMatchObject([{ tool: "call_person", to: `Dana Reyes, ${PHONE}`, subject: "Friday's cleaning", text: "Ask whether Thursday works instead." }]);
    expect(out).toEqual([]);
    expect(await answer(row.id)).toEqual({ state: "sent", closed: false });
    expect(out).toMatchObject([{ tool: "call_person" }]);
    const after = await last(id);
    expect(after.meta.agentTimers).toMatchObject([{ waitFor: "call", status: "waiting" }]);
    expect(after.meta.agentFollowThrough).toMatchObject({ state: "needs_you", summary: "Jo Park said yes: calling Dana Reyes.", waitingFor: { for: "date" } });
    // The call's result wakes the teammate, who finishes the card.
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ? OR threadParentId = ?", [ago(30), id, id]);
    await db.insert(opsChatMessages).values({ channel: "command", authorName: row.authorName, authorRole: "agent", body: "Dana said Thursday works.", threadParentId: id, metadata: JSON.stringify({ agentCall: { status: "completed", personName: "Dana Reyes", phone: PHONE } }), createdAt: ago(10) } as any);
    forgetLooks();
    const due = (await cardsToLookAt(db, Date.now())).find((entry) => entry.card.id === id)!;
    script.push(finish({ outcome: "handled", summary: "Dana said yes on the phone", only_ok_left: undefined }));
    expect(await lookAgain(db, deps, due)).toBe("handled");
    expect((await store().get(id))!.status).toBe("done");
    const no = await task([call, finish()]);
    expect(await answer((await waiting(no)).id, false)).toEqual({ state: "not_sent", closed: true });
    expect((await store().get(no))!.completionNote).toBe("Jo Park chose not to call.");
  });

  it("a text that asks something closes the card, and it opens again only when nobody answered", async () => {
    const asks = [text("Does Thursday at 10 work instead?"), finish()];
    const id = await task(asks);
    const row = await waiting(id);
    expect(await answer(row.id)).toEqual({ state: "sent", closed: true });
    const timer = (await last(id)).meta.agentTimers[0] as AgentTimer;
    expect(timer).toMatchObject({ waitFor: "customer", status: "waiting", closedAt: (await store().get(id))!.completedAt });
    expect(timer.dueAt).toBeGreaterThan(Date.now());
    expect(await reopenUnanswered(db, id, timer)).toBe(true);
    const again = (await store().get(id))!;
    expect(again).toMatchObject({ status: "claimed", completedAt: null, completionNote: null });
    expect(again.items.some((item) => !item.completedBy)).toBe(true);
    expect(await reopenUnanswered(db, id, timer)).toBe(false);
    // They answered: it stays closed.
    const other = await task(asks);
    await answer((await waiting(other)).id);
    const check = (await last(other)).meta.agentTimers[0] as AgentTimer;
    await pool.query("UPDATE conversation_sessions SET messageHistory = ?, updatedAt = NOW() WHERE leadPhone = ?", [JSON.stringify([{ role: "user", content: "Yes, Thursday works", ts: Date.now() + 1000 }]), PHONE]);
    forgetLooks();
    expect(await reopenUnanswered(db, other, check)).toBe(false);
    // A board card the same way; no question, no check.
    const card = await board("low_rating", asks);
    await answer((await waiting(card)).id);
    await pool.query("UPDATE conversation_sessions SET messageHistory = '[]', updatedAt = NOW()"); forgetLooks();
    expect(await reopenUnanswered(db, card, (await last(card)).meta.agentTimers[0])).toBe(true);
    expect(readBoardCardState((await readCardRow(db, card))!.metadata).doneBy).toBeNull();
    const plain = await task([text("See you Friday. Any questions?"), finish()]);
    await answer((await waiting(plain)).id);
    expect((await last(plain)).meta.agentTimers ?? []).toEqual([]);
  });

  it("the teammate looks again: new words replace the old ones, and with nothing new to say the old one stays to click", async () => {
    const id = await task([text("Thursday works."), finish()]);
    const first = await waiting(id);
    const mate = { name: first.authorName, channel: "command", place: "Command Chat", role: "" };
    const look = (words: string) => lookAtCard(db, deps, { cardId: id, teammate: mate, anchorId: first.id, seen: Date.now() - MIN, events: [{ at: Date.now(), from: "person", text: `Jo Park wrote in the card's thread: "${words}"` }] });
    script.push(text("Thursday at 2 works."), finish());
    await look("She wants the afternoon");
    expect(JSON.stringify(requests.at(-2).messages)).toContain("Thursday works.");
    expect((await waitingSends(db, id)).map((row) => row.send.items[0]!.text)).toEqual(["Thursday at 2 works."]);
    await expect(answer(first.id)).rejects.toThrow(/newer message/);
    script.push(finish({ message: "@Jo Park, it's ready on the card." }));
    await look("ok who sends it");
    const kept = await waitingSends(db, id);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.id).not.toBe(first.id);
    expect(await answer(kept[0]!.id)).toEqual({ state: "sent", closed: true });
    expect(out).toMatchObject([{ input: { text: "Thursday at 2 works." } }]);
  });

  it("a yes in the thread and a click never send it twice; other words asked for in the thread go on the card", async () => {
    const id = await task([text("Friday at 10 works."), finish()]);
    const row = await waiting(id), card = (await readCardRow(db, id))! as any, maya = { name: row.authorName, channel: "command", place: "Command Chat", role: "" };
    const message = { ...card, id: 999_001, threadParentId: id, authorName: "Jo Park", authorRole: "office", body: "yes", quickAction: null, metadata: null };
    const base = { definitions: all, run: runTool(db, maya) as MayaToolRunner } as MayaTools;
    const yes = () => threadSends(db, message, card, base).run("text_customer", { phone: PHONE, text: "Friday at 10 works." });
    // New words, shown first.
    const reworded = threadSends(db, message, card, base);
    expect((await reworded.run("text_customer", { phone: PHONE, text: "Friday at 10 is great.", wait_for_ok: true })).output).toMatchObject({ sent: false });
    const placed = (await reworded.place(row.authorName))!;
    expect(placed).toMatchObject({ only: true, closes: true, items: [{ text: "Friday at 10 is great.", input: { phone: PHONE, text: "Friday at 10 is great." } }] });
    expect(aiSent).toEqual([]);
    const [saved]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: row.authorName, authorRole: "agent", body: "Here it is.", threadParentId: id, metadata: JSON.stringify({ cardSend: placed }) } as any);
    expect((await waitingSends(db, id)).map((entry) => entry.id)).toEqual([Number(saved.insertId)]);
    // The yes and the click at the same moment.
    const [said, clicked] = await Promise.allSettled([yes(), answer(Number(saved.insertId))]);
    expect(aiSent.length + out.length).toBe(1);
    if (aiSent.length) {
      expect(clicked.status).toBe("rejected");
      expect(await closeAfterApprovedText(db, message, maya, [(said as PromiseFulfilledResult<MayaToolResult>).value.action], deps)).toBe("closed");
    }
    expect((await store().get(id))!.status).toBe("done");
    expect((await yes()).output).toMatchObject({ error: expect.stringContaining("Not sent again") });
    expect(aiSent.length + out.length).toBe(1);
  });

  it("a yes that couldn't be sent gives the button back", async () => {
    const id = await task([text("Friday at 10 works."), finish()]);
    const card = (await readCardRow(db, id))! as any, message = { ...card, id: 999_002, threadParentId: id, authorName: "Jo Park", authorRole: "office", body: "yes", quickAction: null, metadata: null };
    const base = { definitions: all, run: async () => ({ output: { error: "No." }, action: { tool: "text_customer", ok: false, summary: "No." } }) } as unknown as MayaTools;
    await threadSends(db, message, card, base).run("text_customer", { phone: PHONE, text: "Friday at 10 works." });
    const row = await waiting(id);
    expect(row.send.items[0]!.sentAt).toBeUndefined();
    expect(await answer(row.id)).toEqual({ state: "sent", closed: true });
  });

  it("with the app's real sender: the exact text goes to the customer from the teammate and is in their conversation", async () => {
    const id = await task([text("Friday at 10 works. See you then!"), finish()]);
    expect(await answerCardSendLive(db, { messageId: (await waiting(id)).id, send: true, by: "Jo Park" })).toEqual({ state: "sent", closed: true });
    expect(fakes.sendSms.mock.calls).toEqual([[{ to: PHONE, content: "Friday at 10 works. See you then!", fromNumberId: "PN_CS_INVENTED" }]]);
    const [sessions]: any = await pool.query("SELECT messageHistory FROM conversation_sessions WHERE leadPhone = ?", [PHONE]);
    expect(JSON.stringify(sessions)).toContain("Friday at 10 works. See you then!");
    fakes.sendSms.mockResolvedValueOnce({ success: false, error: "invalid number" });
    const other = await task([text("Hello Dana."), finish()]);
    expect(await answerCardSendLive(db, { messageId: (await waiting(other)).id, send: true, by: "Jo Park" })).toMatchObject({ state: "failed", error: expect.stringContaining("invalid number") });
    expect((await store().get(other))!.status).not.toBe("done");
  });

  it("a card that was closed meanwhile sends nothing", async () => {
    const id = await task([text("Friday at 10 works."), finish()]);
    const row = await waiting(id), card = (await store().get(id))!, jo = { id: "7", name: "Jo Park" };
    await store().claimTask(id, jo, card.owner?.id);
    await store().completeTask(id, "Called her", jo);
    await expect(answer(row.id)).rejects.toThrow(CardSendError);
    expect(out).toEqual([]);
  });
});
