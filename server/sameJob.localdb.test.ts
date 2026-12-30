// One job, one card, across texts, emails and calls (owner-approved 2026-12-30, fix 5) on a REAL local TiDB. Runs only when
// AGENT_PLANS_TEST_DB points at a local throwaway database. The AI is scripted; nothing is sent. Invented data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./openphone", () => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { bookings, cleanerProfiles } from "../drizzle/schema";
import type { MayaClient, MayaDeps } from "./maya/chat";
import { cardsToLookAt, forgetLooks } from "./maya/cardFollowUp";
import { cardsToFollowThrough, followThroughCard, type FollowThroughDeps } from "./maya/followThrough";
import { newTimer } from "./maya/timers";
import { joinSameJob, otherCardsNote, otherOpenCards } from "./instinct/sameJob";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";
import { createTools } from "./cardFollowUpTestTools";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
let tools = createTools(), seq = 0;

const toolUse = (name: string, input: Record<string, unknown> = {}) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Record<string, unknown>[] = [];
const asked: string[] = [];
const client: MayaClient = { create: vi.fn(async (request: any) => {
  asked.push(JSON.stringify(request.messages));
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const deps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate: { name: string }) => `You are ${teammate.name}.`,
  tools: async (_message: unknown, teammate: any) => ({ definitions: tools.definitions, run: tools.runTool(db, teammate) }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined), askPeople: async () => ["Jo Park"],
} as unknown as MayaDeps & FollowThroughDeps;
const MAYA = { name: "Maya", actor: { id: "maya-ai", name: "Maya" } };
const DAY = 86_400_000;
const click = (state: string, cardId: number) => ({ id: `s-${state}`, cardId, state, only: true, closes: true, at: Date.now(), items: [{ tool: "text_customer", input: {}, to: "Dana Reyes", text: "Your W-9 is on its way.", contact: null }] });

const thread = async (cardId: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [cardId])) as any)[0] as any[];
const card = async (id: number) => (await createClaudeCustomerTasksStore(db as never).get(id))!;
const create = (identity: Record<string, unknown>, titles: string[], quote: string) => db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx,
  { customerName: "Dana Reyes", sourceMessageId: `m-${++seq}`, sourceText: quote, receivedAt: Date.now() - 120_000, ...identity } as any,
  { replyText: "We'll take care of it.", task: { title: titles[0], items: titles.map((title) => ({ title, evidenceQuote: quote })) } } as any, `same:${Date.now()}:${seq}`))!);
const ready = async (id: number) => { await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(Date.now() - 120_000), id]); return id; };

async function byText(phone: string, titles: string[], quote: string, daysAgo = 0) {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
  return ready(await create({ sessionId: Number(session.insertId), customerPhone: phone, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100", receivedAt: Date.now() - 120_000 - daysAgo * DAY }, titles, quote));
}
const byEmail = async (from: string, titles: string[], quote: string) => ready(await create({ sessionId: null, customerPhone: null, receivingPhoneNumberId: null, receivingPhoneNumber: null,
  email: { mailboxEmail: "office@example.invalid", threadId: `th-${seq}`, fromEmail: from, replyToEmail: null, recipientEmail: "office@example.invalid", subject: "Paperwork", rfcMessageId: `<${seq}@example.invalid>` } }, titles, quote));
const booking = async (phone: string, email: string) => { const now = new Date(), n = ++seq; await db.insert(bookings).values({ publicBookingNumber: `B-SJ${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
  commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started", customerName: "Dana Reyes", customerPhone: phone, customerEmail: email,
  serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "9 Test St", requestedLocalDate: "2027-01-08", requestedLocalTime: "10:00", requestedTimeZone: "America/New_York",
  requestedStartAt: Date.now(), recurrence: "one-time", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: null, priceSnapshot: {}, createdAt: now, updatedAt: now } as any); };
const work = async (id: number) => followThroughCard(db, (await cardsToFollowThrough(db, Date.now())).find((entry) => entry.id === id)!, deps);

run("one job on one card, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["ops_chat_messages", "conversation_sessions", "cleaner_profiles", "bookings"]) await pool.query(`DELETE FROM ${table}`);
    script.length = 0; asked.length = 0; tools = createTools(); forgetLooks();
  });

  it("asked by text on Monday and by email today: the new card closes into the first, with the email and its new step on it", async () => {
    await booking("+13025550501", "Dana@Example.invalid");
    const first = await byText("+13025550501", ["Send the W-9"], "Can you send me your W-9?", 3);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Someone has to send the W-9.", message: "Jo Park, can you send Dana the W-9?" }));
    await work(first);
    const second = await byEmail("dana@example.invalid", ["Send the W-9", "Send the insurance certificate"], "Still need your W-9, and the insurance certificate too.");
    asked.length = 0;
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Same job as the first card.", same_job_as: first, already_there: ["item-1"], message: "Dana already asked for this on Monday, so it all goes on in that card." }));
    expect(await work(second)).toBe("handled");
    expect(asked[0]).toContain("THIS CUSTOMER'S OTHER OPEN CARDS"); expect(asked[0]).toContain(`Card ${first} (text`); expect(asked[0]).toContain("can you send Dana the W-9?");
    const [kept, closed] = [await card(first), await card(second)];
    expect(closed).toMatchObject({ status: "done", completedBy: { id: "maya-ai" }, completionNote: `Same job as card #${first}, which stays open until it's done.` });
    expect(kept.status).toBe("unclaimed");
    expect(kept.items.map((item) => [item.title, Boolean(item.completedBy)])).toEqual([["Send the W-9", false], ["Send the insurance certificate", false]]);
    const note = (await thread(first)).at(-1);
    expect(note.body).toContain('The same request came in again by email (dana@example.invalid, "Paperwork")');
    expect(note.body).toContain("Still need your W-9, and the insurance certificate too.");
    expect(note.body).toContain("New here: Send the insurance certificate.");
    expect((await thread(second))[0].body).toContain("already asked for this on Monday");
    // That message brings the first card's teammate back to it.
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(Date.now() + 5000), note.id]);
    forgetLooks();
    expect((await cardsToLookAt(db, Date.now() + 10 * 60_000)).map((due) => due.card.id)).toEqual([first]);
  });

  it("a different request from the same customer keeps its own card", async () => {
    const first = await byText("+13025550502", ["Send the W-9"], "Can you send me your W-9?", 1), second = await byText("+13025550502", ["Refund the extra"], "You charged me for the fridge, please refund it.");
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "A refund is a person's decision.", message: "Jo Park, Dana wants the fridge refunded." }));
    expect(await work(second)).toBe("needs_you");
    expect(asked[0]).toContain("The same customer is not the same job, and neither is the same appointment");
    expect((await card(first)).status).toBe("unclaimed"); expect((await card(second)).status).toBe("unclaimed");
  });

  it("nothing is offered for another customer, a cleaner's phone, or cards with a rule of their own", async () => {
    await byText("+13025550503", ["Send the W-9"], "W-9 please", 1);
    const other = await byText("+13025550504", ["Send the W-9"], "W-9 please");
    expect(await otherOpenCards(db, other)).toEqual([]); expect(otherCardsNote([])).toBeNull();
    expect(await joinSameJob(db, { cardId: other, otherId: other - 1, alreadyThere: [], teammate: MAYA })).toContain("is not another open card of this customer");
    await db.insert(cleanerProfiles).values({ name: "Team One", phone: "+13025550505", language: "en", isActive: 1 } as any);
    await byText("+13025550505", ["Call the customer"], "Customer isn't home", 1);
    expect(await otherOpenCards(db, await byText("+13025550505", ["Call the customer"], "Customer isn't home"))).toEqual([]);
    const plain = await byText("+13025550506", ["Send the W-9"], "W-9 please", 1);
    const declined = await ready(await create({ sessionId: null, customerPhone: "+13025550506", receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100", sourceMessageId: "payment-recovery:7" }, ["Payment declined"], "Card declined"));
    expect(await otherOpenCards(db, plain)).toEqual([]); expect(await otherOpenCards(db, declined)).toEqual([]);
  });

  it("the newer card stays when a person has it, it has a reminder waiting, or a booking change; the teammate then finishes it as usual", async () => {
    const first = await byText("+13025550507", ["Send the W-9"], "W-9 please", 1), second = await byText("+13025550507", ["Send the W-9"], "W-9??");
    const store = createClaudeCustomerTasksStore(db as never), join = () => joinSameJob(db, { cardId: first, otherId: second, alreadyThere: [], teammate: MAYA });
    const timer = newTimer({ dueAt: Date.now() + DAY, check: "Did Jo send it?", requester: "System", requestId: second, setAt: Date.now(), sequence: 1 });
    const [reminder]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, metadata) VALUES ('command', 'Maya', 'agent', 'Set', ?, ?)", [second, JSON.stringify({ agentTimers: [timer] })]);
    expect(await join()).toContain("A reminder is still waiting");
    await pool.query("DELETE FROM ops_chat_messages WHERE id = ?", [reminder.insertId]);
    const [change]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, activeDedupKey, metadata) VALUES ('claude_booking_action', 'Instinct', 'system', 'x', ?, '{}')", [`claude-booking-action:v1:${second}`]);
    expect(await join()).toContain("has a booking change");
    await pool.query("DELETE FROM ops_chat_messages WHERE id = ?", [change.insertId]);
    await store.claimTask(second, { id: "staff-7", name: "Jo Park" });
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Same", same_job_as: second }), toolUse("finish_card", { outcome: "needs_you", summary: "Jo has the other card.", message: "Jo Park has the newer card about this." }), said("x"));
    expect(await work(first)).toBe("needs_you");
    expect(asked[1]).toContain("Jo Park has the newer card");
    expect((await card(second)).status).toBe("claimed"); expect((await card(first)).status).toBe("unclaimed");
  });

  it("found from the older card: the newer one closes into it and the work goes on; a person who has the older card is tagged", async () => {
    const first = await byText("+13025550508", ["Send the W-9"], "W-9 please", 2), second = await byText("+13025550508", ["Send the W-9"], "W-9??");
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "The W-9 still has to go out.", same_job_as: second, message: "Jo Park, can you send Dana the W-9?" }));
    expect(await work(first)).toBe("needs_you");
    expect((await card(second)).status).toBe("done"); expect((await card(first)).status).toBe("unclaimed");
    const third = await byText("+13025550508", ["Send the W-9"], "Hello? W-9");
    await createClaudeCustomerTasksStore(db as never).claimTask(first, { id: "staff-7", name: "Jo Park" });
    expect(await joinSameJob(db, { cardId: third, otherId: first, alreadyThere: [], teammate: MAYA })).toEqual({ kept: first, closed: third });
    expect((await thread(first)).at(-1).body).toMatch(/^@Jo Park The same request came in again by text/);
    expect(await card(first)).toMatchObject({ status: "claimed", owner: { id: "staff-7" } });
  });

  it("everything said, done and asked on the newer card moves over: the whole message, its thread, a file, and steps the teammate forgot; a money step always", async () => {
    const long = `Please send the W-9. ${"Every word of this counts. ".repeat(400)}THE END`;
    const first = await byText("+13025550510", ["Send the W-9", "Refund the fridge"], "W-9 please", 2), second = await byText("+13025550510", ["Send the W-9", "Refund the oven", "Call about the key", "Check the gate code"], long);
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, mediaUrl) VALUES ('command', 'Jo Park', 'office', 'She also wants it by Friday', ?, 'https://files.example.invalid/w9.pdf')", [second]);
    const store = createClaudeCustomerTasksStore(db as never);
    await store.claimTask(second, MAYA.actor); await store.completeItem(second, "item-4", MAYA.actor);
    const joined = await joinSameJob(db, { cardId: second, otherId: first, alreadyThere: ["item-1", "item-2"], lastWords: "I still need the amount.", teammate: MAYA });
    expect(joined).toEqual({ kept: first, closed: second });
    const rows = await thread(first), all = rows.map((row) => row.body).join(" ");
    expect(rows.every((row) => row.body.length <= 8000)).toBe(true);
    for (const kept of ["THE END", "She also wants it by Friday", "I still need the amount.", "Already done there: Check the gate code (Maya)."]) expect(all).toContain(kept);
    expect(rows.some((row) => row.mediaUrl === "https://files.example.invalid/w9.pdf")).toBe(true);
    expect((await card(first)).items.filter((item) => !item.completedBy).map((item) => item.title)).toEqual(["Send the W-9", "Refund the fridge", "Refund the oven", "Call about the key"]);
  });

  it("a newer card where something still waits for a person is never closed into another", async () => {
    const first = await byText("+13025550511", ["Send the W-9"], "W-9 please", 1), second = await byText("+13025550511", ["Send the W-9"], "W-9??");
    const join = () => joinSameJob(db, { cardId: first, otherId: second, alreadyThere: ["item-1"], teammate: MAYA });
    const say = async (metadata: unknown) => Number(((await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, metadata) VALUES ('command', 'Maya', 'agent', 'Here is the text for your OK', ?, ?)", [second, JSON.stringify(metadata)])) as any)[0].insertId);
    for (const metadata of [
      { agentFollowThrough: { cardId: second, triggerId: second, state: "needs_you", onlyOkLeft: true, at: Date.now() } },
      { agentFollowThrough: { cardId: second, triggerId: second, state: "handled", at: Date.now() }, mayaActions: [{ tool: "text_customer", ok: false, summary: "Text not sent" }] },
      { agentPlan: { intro: "", steps: [], state: "awaiting_ok", requester: "Jo Park" } }, { groupText: { id: 4 } }, { invoiceSetup: { id: 4 } },
      { cardSend: click("waiting", second) }, { cardSend: click("sending", second) },
    ]) {
      const id = await say(metadata);
      expect(await join(), JSON.stringify(metadata)).toContain("still waits for a person");
      await pool.query("DELETE FROM ops_chat_messages WHERE id = ?", [id]);
    }
    expect((await card(second)).status).toBe("unclaimed");
    await say({ cardSend: { ...click("sent", second), by: "Jo Park", items: [{ ...click("sent", second).items[0], sentAt: Date.now() }] } });
    await say({ cardSend: { ...click("not_sent", second), by: "Sam Lee" } });
    expect(await join()).toEqual({ kept: first, closed: second });
    const moved = (await thread(first)).map((row) => row.body).join("\n");
    expect(moved).toContain('Jo Park sent (Dana Reyes): "Your W-9 is on its way."'); expect(moved).toContain('Sam Lee chose not to send (Dana Reyes): "Your W-9 is on its way."');
    // Joined by the older card's own teammate: that is no news to them.
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(Date.now() - 3_600_000), first]);
    expect((await thread(first)).map((row) => JSON.parse(row.metadata).sameJob.news)).toEqual([undefined]);
  });

  it("a message the teammate just put on the card for a click keeps that card open", async () => {
    const first = await byText("+13025550513", ["Send the W-9"], "W-9 please", 1), second = await byText("+13025550513", ["Send the W-9"], "W-9??");
    script.push(toolUse("text_customer", { phone: "+13025550513", text: "Your W-9 is on its way." }), toolUse("finish_card", { outcome: "handled", summary: "Same", same_job_as: first }), toolUse("finish_card", { outcome: "needs_you", summary: "Send it?", only_ok_left: true, message: "Jo Park, OK to send?" }));
    expect(await work(second)).toBe("needs_you");
    expect(asked[2]).toContain("for a person's click, so it stays its own card");
    expect((await card(second)).status).not.toBe("done"); expect((await card(first)).status).toBe("unclaimed");
  });

  it("two issues about one appointment: the teammate is told they are two cards", () => {
    expect(otherCardsNote([{ task: { id: 7, items: [], title: "Move Friday", sourceText: "Move Friday", receivedAt: Date.now(), sourceMessageId: "m", owner: null } as never, lastSaid: null }])).toContain("two issues about one cleaning (a move and a refund, a damage claim and a late fee) are two cards");
  });

  it("two teammates at the same moment: joined once", async () => {
    const first = await byText("+13025550509", ["Send the W-9"], "W-9 please", 1), second = await byText("+13025550509", ["Send the W-9"], "W-9??");
    const results = await Promise.all([joinSameJob(db, { cardId: first, otherId: second, alreadyThere: [], teammate: MAYA }), joinSameJob(db, { cardId: second, otherId: first, alreadyThere: [], teammate: MAYA })]);
    expect(results.filter((result) => typeof result === "object")).toEqual([{ kept: first, closed: second }]);
    expect((await thread(first))).toHaveLength(1);
  });
});
