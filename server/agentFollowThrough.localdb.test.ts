// After the card (owner-approved 2026-12-22) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a local
// throwaway database (mysql://root@127.0.0.1:<port>/<db>) with the LeadFlow tables. The AI is scripted; texts and emails
// are test doubles: nothing leaves this machine. Invented people and numbers.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })), append: vi.fn(async () => undefined) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { bookings, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { type MayaClient } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { cardsToFollowThrough, followThroughCard, followThroughNewCards, type FollowThroughDeps } from "./maya/followThrough";
import { createCardTools } from "./maya/followThroughTools";
import { fireDueTimers } from "./maya/timers";
import { postPortalMessageCard } from "./customerPortalCard";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();

const toolUse = (name: string, input: Record<string, unknown>) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Record<string, unknown>[] = [];
const aiCalls: any[] = [];
let failAi = false;
const client: MayaClient = { create: vi.fn(async (params: any) => {
  aiCalls.push(JSON.parse(JSON.stringify(params)));
  if (failAi) throw new Error("AI is down (test)");
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const emails: any[] = [];
const refreshed: number[] = [];
let switchOn = true;
const deps: FollowThroughDeps = {
  // Felix on his own (owner, 2026-12-30): on here; off is tested in felixPause.localdb.test.ts.
  switchOn: async () => switchOn, felix: async () => ({ on: true, since: null }), client: () => client, model: "test-model", system: async (teammate) => `You are ${teammate.name}.`,
  tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push }, continueAfterCall: async () => undefined }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined),
  cardTools: (card, teammate) => createCardTools(db, card, teammate, {
    sendSms: fakes.sendSms, sendEmail: async (email) => { emails.push(email); return { messageId: "EMAIL_INVENTED" }; },
    refreshBooking: (id) => { refreshed.push(id); }, today: () => "2026-12-22",
  }),
};

async function card(quickAction: string, ageMs: number, extra: Record<string, unknown> = {}): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: "System", authorRole: "system", body: `Card ${quickAction}`,
    quickAction, createdAt: new Date(NOW - ageMs), ...extra } as any);
  return Number(result.insertId);
}
async function row(id: number): Promise<any> {
  const [rows]: any = await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id]);
  return rows[0];
}
async function thread(id: number): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [id]);
  return rows;
}
async function cardRow(id: number): Promise<any> {
  return (await cardsToFollowThrough(db, NOW)).find((c) => c.id === id) ?? null;
}

run("after the card, on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    await pool.query("DELETE FROM ops_chat_messages");
    script.length = 0; aiCalls.length = 0; emails.length = 0; refreshed.length = 0; failAi = false; switchOn = true;
    fakes.sendSms.mockClear();
  });

  it("picks up only new cards (45 seconds to 30 minutes old) that nobody has, of a kind on the list", async () => {
    const fresh = await card("possible_noshow", 2 * 60_000);
    await card("possible_noshow", 10_000); // too new: Instinct's own changes finish first
    await card("possible_noshow", 2 * 60 * 60_000); // old backlog: never
    await card("madison_sms_draft", 2 * 60_000); // not on the list
    await card("possible_noshow", 2 * 60_000, { metadata: JSON.stringify({ boardCard: { claimedBy: "Jo Park", claimedAt: NOW, v: 1 } }) });
    await card("possible_noshow", 2 * 60_000, { cardStatus: "dismissed" });
    await card("possible_noshow", 2 * 60_000, { threadParentId: fresh });
    expect((await cardsToFollowThrough(db, NOW)).map((c) => c.id)).toEqual([fresh]);
  });

  it("Felix picks up a possible no-show: works it, says Handled, and the card shows it; never picked up again", async () => {
    const id = await card("possible_noshow", 2 * 60_000, { body: "Possible no-show: Dana Reyes, 9:00 AM, Team Krystle hasn't checked in" });
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Krystle is 5 minutes out; told Dana." }), said("Texted Krystle, she's 5 minutes out, and let Dana know."));
    expect(await followThroughCard(db, await cardRow(id), deps)).toBe("handled");
    const [reply] = await thread(id);
    expect(reply).toMatchObject({ authorName: "Felix", authorRole: "agent", channel: "command", body: "Texted Krystle, she's 5 minutes out, and let Dana know.", activeDedupKey: `follow:${id}` });
    expect(JSON.parse(reply.metadata).agentFollowThrough).toMatchObject({ cardId: id, triggerId: id, state: "handled", summary: "Krystle is 5 minutes out; told Dana." });
    // What the AI got: the card, the owner's list, permission for this card, and the tools (finish_card; acting tools say the card is the request).
    const first = aiCalls[0];
    expect(JSON.stringify(first.system)).toContain("You are Felix.");
    const asked = JSON.stringify(first.messages[0].content);
    expect(asked).toContain("Team Krystle hasn't checked in");
    expect(asked).toContain("PERMISSION FOR THIS CARD");
    expect(asked).toContain("key under the mat");
    const names = first.tools.map((tool: any) => tool.name);
    expect(names).toContain("finish_card");
    expect(names).toContain("update_customer_details");
    expect(names).not.toContain("reply_in_portal");
    expect(first.tools.find((tool: any) => tool.name === "text_team").description).toContain("the card is the request");
    expect(await cardRow(id)).toBeNull();
    // The card itself is unchanged.
    expect(await row(id)).toMatchObject({ body: "Possible no-show: Dana Reyes, 9:00 AM, Team Krystle hasn't checked in", metadata: null });
  });

  it("never twice: two servers picking up the same card at once, one works it, the other finds it taken", async () => {
    const id = await card("stale_eta", 2 * 60_000);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "No answer from the team yet." }), said("Texted the team, no answer yet."));
    const picked = await cardRow(id);
    const results = await Promise.all([followThroughCard(db, picked, deps), followThroughCard(db, picked, deps)]);
    expect(results.sort()).toEqual(["needs_you", "taken"]);
    expect(await thread(id)).toHaveLength(1);
    expect(aiCalls).toHaveLength(2);
    // A third server that read the card before it was finished still can't take it afterwards.
    expect(await followThroughCard(db, picked, deps)).toBe("taken");
    expect(await thread(id)).toHaveLength(1);
  });

  it("the AI teammates' switch off: nothing is picked up", async () => {
    await card("possible_noshow", 2 * 60_000);
    switchOn = false;
    expect(await followThroughNewCards(db, deps, NOW)).toBe(0);
    const [rows]: any = await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE threadParentId IS NOT NULL");
    expect(Number(rows[0].n)).toBe(0);
    expect(aiCalls).toHaveLength(0);
  });

  it("the every-minute check starts the work in the background and returns how many it started", async () => {
    const id = await card("lockout_case", 2 * 60_000);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Saved the lockbox code." }), said("Saved the lockbox code on the cleaning."));
    expect(await followThroughNewCards(db, deps, NOW)).toBe(1);
    await vi.waitFor(async () => { expect(JSON.parse((await thread(id))[0]?.metadata ?? "{}").agentFollowThrough?.state).toBe("handled"); }, { timeout: 5000 });
    expect(await followThroughNewCards(db, deps, NOW)).toBe(0);
  });

  it("when the AI fails, the card says so; not picked up as new again (its one more try: resumeWork.localdb.test.ts)", async () => {
    const id = await card("low_rating", 2 * 60_000);
    failAi = true;
    expect(await followThroughCard(db, await cardRow(id), deps)).toBe("failed");
    expect((await thread(id))[0]).toMatchObject({ authorName: "Marcus", body: "I got cut off partway, so I'm trying this one once more in a couple of minutes.", activeDedupKey: `follow:${id}` });
    expect(await cardRow(id)).toBeNull();
  });

  // Owner, 2026-12-29: "Restore Elena's check".
  it("a declined payment: Elena picks it up once, sends nothing on her own, and her check comes back the next day, once", async () => {
    const DAY = 24 * 60 * 60_000;
    const metadata = JSON.stringify({ version: 1, target: { kind: "visit", bookingId: 31, jobId: 77 }, customerName: "Dana Example", customerPhone: "+12025550148", newCard: null });
    const id = await card("payment_recovery", 2 * 60_000, { cardStatus: "active", metadata });
    script.push(toolUse("send_payment_link", { bookingId: 31 }));
    script.push(toolUse("set_timer", { check: "See whether Dana Example (+12025550148) added a new card; if not, write one reminder.", inMinutes: 24 * 60 }));
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Waiting for a new card", message: "I'll check tomorrow whether Dana added a new card." }));
    expect(await followThroughCard(db, await cardRow(id), deps)).toBe("needs_you");
    expect(fakes.sendSms).not.toHaveBeenCalled(); // the link needs a person's OK
    const [reply, ...none] = await thread(id);
    expect(none).toEqual([]);
    expect(reply).toMatchObject({ authorName: "Elena", body: "I'll check tomorrow whether Dana added a new card.", activeDedupKey: `follow:${id}` });
    expect(await cardRow(id)).toBeNull(); // never picked up twice
    expect(await row(id)).toMatchObject({ cardStatus: "active", metadata }); // the card stays open with its buttons
    expect(JSON.stringify(aiCalls[0].messages)).toContain("THE FIRST LINK TEXT IS ALREADY ASKED");
    const woken: Array<{ who: string; check: string }> = [];
    const wake = async (message: any, timer: any) => { woken.push({ who: message.authorName, check: timer.check }); return "answered" as const; };
    await fireDueTimers(db, NOW + DAY - 60 * 60_000, wake);
    expect(woken).toEqual([]);
    await fireDueTimers(db, NOW + DAY + 60_000, wake);
    await fireDueTimers(db, NOW + DAY + 120_000, wake);
    expect(woken).toEqual([{ who: "Elena", check: expect.stringContaining("added a new card") }]);
  });

  it("no finish_card: the message is kept and the card shows Checked", async () => {
    const id = await card("launch27_change", 2 * 60_000);
    script.push(said("LeadFlow already matches Launch27 for this change."));
    expect(await followThroughCard(db, await cardRow(id), deps)).toBe("checked");
    expect((await thread(id))[0]).toMatchObject({ authorName: "Grant", activeDedupKey: `follow:${id}` });
  });

  it("a customer task: Maya ticks its item; the task stays readable; a finished task is not picked up", async () => {
    const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", ["+13025550144", "Dana Reyes", "[]"]);
    const stamp = Date.now();
    const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes",
      customerPhone: "+13025550144", sourceMessageId: `FT-${stamp}-${Math.random()}`, sourceText: "The key is under the mat", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2",
      receivingPhoneNumber: "+13025550100" }, { replyText: "Got it, thanks!", task: { title: "Save the key location", items: [{ title: "Add the key note", evidenceQuote: "The key is under the mat" }, { title: "Tell the team", evidenceQuote: "The key is under the mat" }] } }, `ft-task:${stamp}`))!);
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 2 * 60_000), id]);
    script.push(toolUse("claim_task", { taskId: id }), toolUse("complete_task_item", { taskId: id, itemId: "item-1" }), toolUse("finish_card", { outcome: "needs_you", summary: "Saved the note; the team isn't on it yet." }), said("Saved the key note. Telling the team needs a person."));
    expect(await followThroughCard(db, await cardRow(id), deps)).toBe("needs_you");
    const task = await createClaudeCustomerTasksStore(db).get(id);
    expect(task?.items[0]?.completedBy).toBeTruthy();
    expect(task?.items[1]?.completedBy).toBeNull();
    expect(task?.status).toBe("claimed");
    expect(await cardRow(id)).toBeNull();
    expect((await thread(id))[0]).toMatchObject({ authorName: "Maya", activeDedupKey: `follow:${id}` });
  });

  describe("finished tasks close (owner, 2026-12-26: \"the things the agent does they just close them\")", () => {
    const task = async (phone: string) => {
      const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
      const stamp = Date.now();
      const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes",
        customerPhone: phone, sourceMessageId: `FT-${stamp}-${Math.random()}`, sourceText: "The key is under the mat", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2",
        receivingPhoneNumber: "+13025550100" }, { replyText: "Got it, thanks!", task: { title: "Save the key location", items: [{ title: "Add the key note", evidenceQuote: "The key is under the mat" }] } }, `ft-close:${stamp}:${Math.random()}`))!) as number;
      await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 2 * 60_000), id]);
      return id;
    };

    it("handled with nothing left for a person: closed in the teammate's name, items ticked, and the card still there to open", async () => {
      const id = await task("+13025550171");
      script.push(toolUse("finish_card", { outcome: "handled", summary: "Saved the key note." }), said("Saved the key note on Dana's cleaning."));
      expect(await followThroughCard(db, await cardRow(id), deps)).toBe("handled");
      const done = await createClaudeCustomerTasksStore(db).get(id);
      expect(done).toMatchObject({ status: "done", owner: { id: "maya-ai", name: "Maya" }, completedBy: { id: "maya-ai", name: "Maya" } });
      expect(done?.items.every((item) => item.completedBy?.id === "maya-ai")).toBe(true);
      expect(await row(id)).toBeTruthy();
      expect((await thread(id))[0]).toMatchObject({ authorName: "Maya", body: "Saved the key note on Dana's cleaning." });
    });

    it("the paperwork in code (owner-approved 2026-12-29): records read first, claimed at the first step, ticked and closed with one AI step at the end", async () => {
      const id = await task("+13025550181");
      script.push(toolUse("open_tasks", { phone: "+13025550181" }), toolUse("finish_card", { outcome: "handled", summary: "Saved the key note.", done_items: ["item-1"], message: "Saved the key note on Dana's cleaning." }));
      expect(await followThroughCard(db, await cardRow(id), deps)).toBe("handled");
      expect(aiCalls).toHaveLength(2);
      expect(JSON.stringify(aiCalls[0].messages[0].content)).toContain("THE CUSTOMER'S RECORDS, read for you just now");
      const done = await createClaudeCustomerTasksStore(db).get(id);
      expect(done).toMatchObject({ status: "done", completedBy: { id: "maya-ai", name: "Maya" } });
      expect(done?.activity.map((entry) => entry.action)).toEqual(expect.arrayContaining(["claimed", "item_completed", "completed"]));
      const [reply] = await thread(id);
      expect(reply.body).toBe("Saved the key note on Dana's cleaning.");
      expect(JSON.parse(reply.metadata).mayaActions.map((action: any) => action.tool)).toEqual(["claim_task", "complete_task_item", "finish_card"]);
    });

    it("part done: exactly the named items are ticked and the task stays open for a person", async () => {
      const id = await task("+13025550182");
      script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Which door?", message: "Which door is the key at?" }));
      expect(await followThroughCard(db, await cardRow(id), deps)).toBe("needs_you");
      expect(await createClaudeCustomerTasksStore(db).get(id)).toMatchObject({ status: "unclaimed", items: [{ completedBy: null }] });
      const wrong = await task("+13025550183");
      script.push(toolUse("finish_card", { outcome: "needs_you", summary: "x", done_items: ["item-9"], message: "Ticked it." }), said("The item I named doesn't exist."));
      expect(await followThroughCard(db, await cardRow(wrong), deps)).toBe("needs_you");
      expect((await thread(wrong))[0].body).toBe("The item I named doesn't exist.");
      expect((await createClaudeCustomerTasksStore(db).get(wrong))?.items[0]?.completedBy).toBeNull();
    });

    it("\"handled\" with a list that doesn't add up: the task stays open until it is corrected", async () => {
      const open = await task("+13025550185");
      script.push(toolUse("finish_card", { outcome: "handled", summary: "Done.", done_items: ["item-9"], message: "All done." }), said("The key note is still to do."));
      expect(await followThroughCard(db, await cardRow(open), deps)).toBe("needs_you");
      expect((await createClaudeCustomerTasksStore(db).get(open))?.status).toBe("claimed");
      const fixed = await task("+13025550186");
      script.push(toolUse("finish_card", { outcome: "handled", summary: "Done.", done_items: ["item-9"], message: "All done." }),
        toolUse("finish_card", { outcome: "handled", summary: "Saved it.", done_items: ["item-1"], message: "Saved the key note." }));
      expect(await followThroughCard(db, await cardRow(fixed), deps)).toBe("handled");
      expect((await createClaudeCustomerTasksStore(db).get(fixed))?.status).toBe("done");
      expect((await thread(fixed))[0].body).toBe("Saved the key note.");
    });

    it("a person claims it while the teammate starts: the first step does not run, and the task stays theirs", async () => {
      const id = await task("+13025550184");
      const picked = await cardRow(id);
      await createClaudeCustomerTasksStore(db).claimTask(id, { id: "agent:7", name: "Jo Park" });
      script.push(toolUse("text_team", { text: "hi" }), toolUse("finish_card", { outcome: "needs_you", summary: "Jo has it.", message: "Jo has this one." }));
      expect(await followThroughCard(db, picked, deps)).toBe("needs_you");
      expect(JSON.stringify(aiCalls[1].messages.at(-1))).toContain("already claimed by Jo Park");
      expect(fakes.sendSms).not.toHaveBeenCalled();
      expect(await createClaudeCustomerTasksStore(db).get(id)).toMatchObject({ status: "claimed", owner: { name: "Jo Park" } });
    });

    it("handled, but something didn't work (an orange line on the card): left open", async () => {
      const id = await task("+13025550172");
      script.push(toolUse("add_note", {}), toolUse("finish_card", { outcome: "handled", summary: "Done." }), said("Done."));
      expect(await followThroughCard(db, await cardRow(id), deps)).toBe("handled");
      expect((await createClaudeCustomerTasksStore(db).get(id))?.status).toBe("claimed");
    });

    it("needs a person, or no finish_card: left open", async () => {
      const needs = await task("+13025550173");
      script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Call Dana back." }), said("Dana wants a call back."));
      expect(await followThroughCard(db, await cardRow(needs), deps)).toBe("needs_you");
      expect((await createClaudeCustomerTasksStore(db).get(needs))?.status).toBe("unclaimed");
      const checked = await task("+13025550174");
      script.push(said("Looked at it."));
      expect(await followThroughCard(db, await cardRow(checked), deps)).toBe("checked");
      expect((await createClaudeCustomerTasksStore(db).get(checked))?.status).toBe("unclaimed");
    });

    it("closing never takes a task from a person, and a closed task stays as it is", async () => {
      const { closeHandledTask } = await import("./maya/handoffs");
      const store = createClaudeCustomerTasksStore(db);
      const person = await task("+13025550175");
      await store.claimTask(person, { id: "staff-7", name: "Jo Park" });
      expect(await closeHandledTask(db, { id: person, quickAction: "claude_customer_task" }, ["Grant"])).toBe("left");
      expect(await store.get(person)).toMatchObject({ status: "claimed", owner: { id: "staff-7" } });
      const free = await task("+13025550176");
      expect(await closeHandledTask(db, { id: free, quickAction: "claude_customer_task" }, ["Grant", "Elena"])).toBe("closed");
      expect(await store.get(free)).toMatchObject({ status: "done", completedBy: { id: "grant-ai", name: "Grant" }, completionNote: "Closed after Elena finished their part." });
      expect(await closeHandledTask(db, { id: free, quickAction: "claude_customer_task" }, ["Maya"])).toBe("left");
      expect((await store.get(free))?.completedBy).toMatchObject({ id: "grant-ai" });
    });
  });

  it("task cards in their real format: claimed, finished, handled by Instinct, or with a booking change are left alone", async () => {
    const make = async (phone: string) => {
      const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Ebony Bard", "[]"]);
      const stamp = Date.now();
      const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Ebony Bard",
        customerPhone: phone, sourceMessageId: `FT-${stamp}-${Math.random()}`, sourceText: "Yes, flexible", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2",
        receivingPhoneNumber: "+13025550100" }, { replyText: "Thanks, you're confirmed!", task: { title: "Appointment confirmed by text", items: [{ title: "Record the confirmation", evidenceQuote: "Yes, flexible" }] } }, `ft-real:${stamp}:${Math.random()}`))!) as number;
      await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 2 * 60_000), id]);
      return id;
    };
    const open = await make("+13025550161");
    expect(await cardRow(open)).not.toBeNull();

    // Instinct already did it: every item ticked by LeadFlow AI (the green "Handled" card).
    const handled = await make("+13025550162");
    const [[stored]]: any = await pool.query("SELECT metadata FROM ops_chat_messages WHERE id = ?", [handled]);
    const value = JSON.parse(stored.metadata);
    value.task.items = value.task.items.map((item: any) => ({ ...item, completedBy: { id: "leadflow-ai", name: "LeadFlow AI" }, completedAt: NOW - 60_000 }));
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(value), handled]);
    expect(await cardRow(handled)).toBeNull();

    // A person claimed it.
    const claimed = await make("+13025550163");
    await createClaudeCustomerTasksStore(db).claimTask(claimed, { id: "staff-7", name: "Jo Park" });
    expect(await cardRow(claimed)).toBeNull();

    // A booking change waits for Approve (or autopilot made it): that flow owns the card.
    const withChange = await make("+13025550164");
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, activeDedupKey) VALUES ('command', 'LeadFlow AI', 'system', 'Booking change', ?)",
      [`claude-booking-action:v1:${withChange}`]);
    expect(await cardRow(withChange)).toBeNull();

    // Only the open one is worked; one card at a time.
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Checked." }), said("Checked it."));
    expect(await followThroughNewCards(db, deps, NOW)).toBe(1);
    await vi.waitFor(async () => expect((await thread(open))[0]?.body).toBe("Checked it."));
    for (const id of [handled, claimed, withChange]) expect(await thread(id)).toHaveLength(0);
  });

  it("a card link already texted today (from anyone) is found, so an agent doesn't send another (owner, 2026-12-23)", async () => {
    const { recentCardLinkText } = await import("./maya/paymentLinkRepeat");
    const link = "Add a card here: https://example.invalid/add-payment/bp1_invented";
    const history = [{ role: "assistant", content: "Hi!", ts: NOW - 30 * 60_000, senderName: "Instinct" },
      { role: "assistant", content: link, ts: NOW - 10 * 60_000, senderName: "Jo Staff" }];
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, messageHistory, updatedAt) VALUES (?, ?, 'cs-inbound', ?, ?)",
      ["+13025550188", "Syd Invented", JSON.stringify(history), new Date(NOW - 5 * 60_000)]);
    expect(await recentCardLinkText(db, "(302) 555-0188", NOW)).toEqual({ at: NOW - 10 * 60_000, by: "Jo Staff" });
    expect(await recentCardLinkText(db, "(302) 555-0188", NOW + 25 * 60 * 60_000)).toBeNull(); // a day later
    expect(await recentCardLinkText(db, "(302) 555-0189", NOW)).toBeNull(); // another customer
  });

  it("the task copy of a Changed in Launch27 card is not picked up; the card is (owner, 2026-12-22)", async () => {
    const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", ["+13025550171", "Lea Orr", "[]"]);
    const watchCard = await card("launch27_change", 2 * 60_000);
    const stamp = Date.now();
    const taskId = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Lea Orr",
      customerPhone: "+13025550171", sourceMessageId: `launch27-change:${watchCard}`, sourceText: "Lea Orr moved a cleaning in Launch27.", receivedAt: stamp,
      receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" }, { replyText: "-", task: { title: "Changed in Launch27: Lea Orr",
      items: [{ title: "Lea Orr moved a cleaning in Launch27.", evidenceQuote: "Lea Orr moved a cleaning in Launch27." }] } }, `l27chg-task:test:${stamp}`))!) as number;
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 2 * 60_000), taskId]);
    expect(await cardRow(taskId)).toBeNull();
    expect(await cardRow(watchCard)).not.toBeNull();
  });

  it("portal: one card per booking, repeats add nothing, a later message under it is picked up and shows on the card", async () => {
    const base = { customerName: "Dana Reyes", customerPhone: "+13025550144", jobDate: "2026-12-23", officeMessage: "Customer portal message\nDana Reyes\nMessage: The key is under the mat" };
    const first = await postPortalMessageCard(db, { ...base, leadflowJobId: 41, body: "The key is under the mat" }, NOW);
    expect(first.kind).toBe("card");
    const again = await postPortalMessageCard(db, { ...base, leadflowJobId: 41, body: "The key is under the mat" }, NOW);
    expect(again).toMatchObject({ kind: "repeat", cardId: first.id });
    const second = await postPortalMessageCard(db, { ...base, leadflowJobId: 41, body: "Also the dog is home" }, NOW);
    expect(second).toMatchObject({ kind: "reply", cardId: first.id });
    expect((await postPortalMessageCard(db, { ...base, leadflowJobId: 41, body: " Also the dog  is home " }, NOW)).kind).toBe("repeat");
    expect((await postPortalMessageCard(db, { ...base, leadflowJobId: 410, body: "Hi" }, NOW)).kind).toBe("card");
    expect(await row(second.id)).toMatchObject({ threadParentId: first.id, quickAction: "customer_portal_message", body: "Dana wrote again: Also the dog is home" });
    expect(Number((await row(first.id)).lastActivityAt)).toBe(NOW);
    // Marked done by a person: the next message makes a new card.
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify({ leadflowJobId: 41, boardCard: { doneBy: "Jo Park", doneAt: NOW, v: 2 } }), first.id]);
    expect((await postPortalMessageCard(db, { ...base, leadflowJobId: 41, body: "One more thing" }, NOW)).kind).toBe("card");
    // Older than 24 hours: a new card.
    await pool.query("DELETE FROM ops_chat_messages");
    const old = await card("customer_portal_message", 25 * 60 * 60_000, { metadata: JSON.stringify({ leadflowJobId: 42, customerName: "Dana Reyes" }) });
    expect((await postPortalMessageCard(db, { ...base, leadflowJobId: 42, body: "Hello" }, NOW)).cardId).not.toBe(old);
    // A later message under the card is picked up, and the card's line shows it (cardId = the card).
    await pool.query("DELETE FROM ops_chat_messages");
    const root = await card("customer_portal_message", 20 * 60_000, { metadata: JSON.stringify({ leadflowJobId: 43, customerName: "Dana Reyes" }) });
    const later = await card("customer_portal_message", 2 * 60_000, { threadParentId: root, body: "Dana wrote again: gate code is 4411", metadata: JSON.stringify({ leadflowJobId: 43 }) });
    const picked = (await cardsToFollowThrough(db, NOW)).map((c) => c.id);
    expect(picked).toEqual([root, later]);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Saved the gate code." }), said("Saved gate code 4411 on Dana's cleaning."));
    expect(await followThroughCard(db, await cardRow(later), deps)).toBe("handled");
    const mine = (await thread(root)).find((r) => r.authorName === "Maya");
    expect(JSON.parse(mine.metadata).agentFollowThrough).toMatchObject({ cardId: root, triggerId: later, state: "handled" });
    expect(mine.activeDedupKey).toBe(`follow:${later}`);
    expect(aiCalls[0].tools.map((tool: any) => tool.name)).toContain("reply_in_portal");
  });

  describe("the new card tools", () => {
    let jobId = 0, cancelledJob = 0, bookingId = 0;
    beforeAll(async () => {
      const [b]: any = await db.insert(bookings).values({ publicBookingNumber: `MIB-FT${Date.now() % 100000}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-12)}`,
        commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
        customerName: "Dana Reyes", customerPhone: "+13025550144", customerEmail: "dana.old@example.invalid", serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1,
        extras: [], specialRequestNotes: [], address: "1 Elm St", requestedLocalDate: "2026-12-30", requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: 0,
        recurrence: "biweekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 11500, futureVisitTotalCents: 11500, priceSnapshot: {}, createdAt: new Date(), updatedAt: new Date() } as any);
      bookingId = Number(b.insertId);
      const visit = async (status: string) => Number(((await db.insert(leadflowJobs).values({ origin: "native_booking", bookingId, jobDate: "2026-12-30", serviceDateTime: "2026-12-30T15:00:00.000Z",
        customerName: "Dana Reyes", customerPhone: "+13025550144", customerEmail: "dana.old@example.invalid", jobAddress: "1 Elm St", serviceName: "Standard cleaning", frequency: "Every 2 Weeks",
        bookingStatus: status, jobTotalCents: 11500, hasStripeCard: 0 } as any)) as any)[0].insertId);
      jobId = await visit("assigned");
      cancelledJob = await visit("cancelled");
    });
    const portalCard = (job: number) => ({ id: 1, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Customer Portal", authorRole: "system", body: "Customer portal message",
      quickAction: "customer_portal_message", replyToId: null, threadParentId: null, createdAt: new Date(NOW), metadata: JSON.stringify({ leadflowJobId: job }) }) as any;
    const maya = { name: "Maya", role: "Customer care", channel: "command", place: "Command Chat" };

    it("reply_in_portal: saved as the office's portal reply and texted to the booking's customer only", async () => {
      const tools = await createCardTools(db, portalCard(jobId), maya, { sendSms: fakes.sendSms });
      const result = await tools.run("reply_in_portal", { text: "Got it, we'll use the key under the mat 🙌" });
      expect(result.action).toMatchObject({ ok: true });
      expect(fakes.sendSms).toHaveBeenCalledWith({ to: "+13025550144", content: "Got it, we'll use the key under the mat 🙌" });
      const [rows]: any = await pool.query("SELECT senderRole, body, notificationStatus FROM leadflow_booking_messages WHERE leadflowJobId = ? ORDER BY id DESC LIMIT 1", [jobId]);
      expect(rows[0]).toEqual({ senderRole: "office", body: "Got it, we'll use the key under the mat 🙌", notificationStatus: "sent" });
      const refused = await (await createCardTools(db, portalCard(cancelledJob), maya, { sendSms: fakes.sendSms })).run("reply_in_portal", { text: "Hi" });
      expect(refused.action).toMatchObject({ ok: false });
      expect(fakes.sendSms).toHaveBeenCalledTimes(1);
      const none = await createCardTools(db, { ...portalCard(jobId), metadata: "{}" }, maya, { sendSms: fakes.sendSms });
      expect(none.definitions.map((tool) => tool.name)).not.toContain("reply_in_portal");
    });

    it("reply_by_email: in the email card's own thread, to its address; not offered on other cards", async () => {
      const emailCard = { ...portalCard(jobId), quickAction: "claude_customer_task", metadata: JSON.stringify({ email: { threadId: "THREAD-1", recipientEmail: "dana@example.invalid", subject: "Receipt please", rfcMessageId: "<m1@example.invalid>" } }) };
      const tools = await createCardTools(db, emailCard, maya, { sendEmail: async (email) => { emails.push(email); return { messageId: "E1" }; } });
      expect((await tools.run("reply_by_email", { text: "Here's your receipt: Dec 9, Standard cleaning, $115." })).action).toMatchObject({ ok: true });
      expect(emails).toEqual([{ threadId: "THREAD-1", to: "dana@example.invalid", subject: "Receipt please", text: "Here's your receipt: Dec 9, Standard cleaning, $115.", inReplyToMessageId: "<m1@example.invalid>" }]);
      expect((await createCardTools(db, portalCard(jobId), maya)).definitions.map((tool) => tool.name)).not.toContain("reply_by_email");
    });

    it("update_customer_details: changes only what's given, on the booking and its upcoming visit, as the teammate", async () => {
      const tools = await createCardTools(db, portalCard(jobId), maya, { refreshBooking: (id) => { refreshed.push(id); }, today: () => "2026-12-22" });
      const result = await tools.run("update_customer_details", { bookingId, customerEmail: "dana.new@example.invalid" });
      expect(result.action).toMatchObject({ ok: true });
      const [b]: any = await pool.query("SELECT customerName, customerEmail, address FROM bookings WHERE id = ?", [bookingId]);
      expect(b[0]).toEqual({ customerName: "Dana Reyes", customerEmail: "dana.new@example.invalid", address: "1 Elm St" });
      const [v]: any = await pool.query("SELECT customerEmail FROM leadflow_jobs WHERE id = ?", [jobId]);
      expect(v[0].customerEmail).toBe("dana.new@example.invalid");
      expect(refreshed).toEqual([bookingId]);
      expect((await tools.run("update_customer_details", { bookingId, customerEmail: "not an email" })).action).toMatchObject({ ok: false });
      expect((await tools.run("update_customer_details", { bookingId: 99999999 })).action).toMatchObject({ ok: false });
    });
  });
});
