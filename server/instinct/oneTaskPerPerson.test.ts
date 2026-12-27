// Owner, 2026-12-19: one task per person. Andrea (a cleaner) wrote about one problem and got three cards: Instinct's staff
// task, a "Team availability" card from the same text and an "Answered a cleaner's question" card from her "thanks".
// While a person's task is open, new work from their texts goes into that card. Invented data only; no network or database.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_CUSTOMER_TASK_ACTION as action, customerTaskSchema, latestTaskText, taskLaterMessages } from "../../shared/claudeCustomerTasks";
import { createEtaWaitTask, createInstinctTask, type EtaTaskSource } from "./etaRequest";
import { listTeamAvailabilityNotes, AVAILABILITY_ITEM_PREFIX, TEAM_AVAILABILITY_TASK_TITLE } from "./cleanerNotices";

vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("../db", () => ({ getDb: vi.fn(async () => null) }));

const source = (id: string, text: string, sessionId = 41): EtaTaskSource => ({ sessionId, customerName: "Andrea Test", customerPhone: "+12025550111",
  sourceMessageId: id, sourceText: text, receivedAt: 1_000, receivingPhoneNumberId: "PN-team", receivingPhoneNumber: "+12025550100" });

function fakeDb(options: { cleanerPhones?: string[] } = {}) {
  const state: { cards: any[]; next: number; order: string[] } = { cards: [], next: 500, order: [] };
  const db: any = {
    async transaction(fn: any) { const before = structuredClone(state.cards); try { return await fn(db); } catch (e) { state.cards = before; throw e; } },
    insert(table: any) { return { async values(values: any) {
      if (getTableName(table) !== "ops_chat_messages") throw new Error("unexpected insert");
      if (values.activeDedupKey && state.cards.some(row => row.activeDedupKey === values.activeDedupKey)) throw Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY" });
      const id = ++state.next; state.cards.push({ id, createdAt: new Date(id), ...structuredClone(values) }); return [{ insertId: id, affectedRows: 1 }];
    } }; },
    async execute(query: any) {
      const q = new MySqlDialect().sqlToQuery(query), s = q.sql.replace(/\s+/g, " "), p = q.params as any[];
      state.order.push(s.slice(0, 60));
      if (s.startsWith("SELECT id FROM conversation_sessions")) return [[{ id: p[0] }]];
      if (s.startsWith("SELECT leadPhone FROM conversation_sessions")) return [[{ leadPhone: p[0] === 77 ? "+17035550199" : "+12025550111" }]];
      if (s.includes("FROM cleaner_profiles")) return [(options.cleanerPhones ?? []).some(phone => phone.endsWith(String(p[0]))) ? [{ id: 9 }] : []];
      if (s.includes("FROM ops_chat_messages WHERE activeDedupKey = ?")) return [state.cards.filter(row => row.activeDedupKey === p[0])];
      if (s.includes("AND sessionId = ? AND metadata LIKE ?")) return [state.cards.filter(row => row.channel === "command" && row.quickAction === p[0]
        && row.sessionId === p[1] && String(row.metadata).includes(String(p[2]).replace(/^%|%$/g, ""))).map(row => ({ id: row.id }))];
      if (s.includes("FROM ops_chat_messages WHERE channel = 'command' AND quickAction = ? AND sessionId = ?")) return [state.cards
        .filter(row => row.channel === "command" && row.quickAction === p[0] && row.sessionId === p[1]).sort((a, b) => b.id - a.id)];
      if (s.includes("FROM madison_sms_drafts")) return [[]];
      if (s.includes("FROM ops_chat_messages WHERE id = ? AND quickAction = ?")) return [state.cards.filter(row => row.id === p[0] && row.quickAction === p[1])];
      if (s.startsWith("UPDATE ops_chat_messages SET createdAt")) {
        const row = state.cards.find(row => row.id === p[1] && row.quickAction === p[2]); if (row) row.createdAt = p[0]; return [{ affectedRows: row ? 1 : 0 }];
      }
      if (s.startsWith("UPDATE ops_chat_messages SET metadata")) {
        const row = state.cards.find(row => row.id === p[2] && row.quickAction === p[3]); if (row) { row.metadata = p[0]; row.lastActivityAt = p[1]; }
        return [{ affectedRows: row ? 1 : 0 }];
      }
      if (s.startsWith("SELECT id, metadata FROM ops_chat_messages WHERE quickAction")) return [state.cards
        .filter(row => row.quickAction === p[0] && (String(row.body).startsWith(String(p[1]).replace(/%$/, "")) || String(row.metadata).includes(String(p[2]).replace(/%/g, ""))))
        .sort((a, b) => b.id - a.id)];
      throw new Error(`Unmocked SQL: ${s}`);
    },
  };
  const task = (id: number) => JSON.parse(state.cards.find(row => row.id === id).metadata).task;
  return { db, state, task };
}
const merge = (itemPrefix: string) => ({ mergeIntoOpenTask: { itemPrefix } });

describe("Instinct's other cards join the person's open task", () => {
  // Cards are stamped with the clock; these tests use small made-up times, so the clock sits on the same (Eastern) day.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(1_000); });
  afterEach(() => { vi.useRealTimers(); });
  it("Andrea's case: the handled card and the availability card from the same texts go into her one open task", async () => {
    const h = fakeDb();
    const first = await createInstinctTask(h.db, source("in-1", "I can't do 2pm today, my car broke down"),
      { title: "Find cover for Andrea's 2pm", items: [{ title: "Find cover for the 2pm cleaning" }] }, "instinct-staff:in-1", () => 2_000);
    const availability = await createInstinctTask(h.db, source("in-1", "I can't do 2pm today, my car broke down"),
      { title: TEAM_AVAILABILITY_TASK_TITLE, items: [{ title: "Andrea is off this afternoon", done: true }] },
      "instinct-availability:v1:msg:in-1", () => 3_000, { closeWhenAllDone: true, ...merge(AVAILABILITY_ITEM_PREFIX) });
    const handled = await createInstinctTask(h.db, source("in-2", "Thanks!"),
      { title: "Answered a cleaner's question", items: [{ title: "Answered Andrea", done: true }] }, "instinct-handled:v1:msg:in-2", () => 4_000, merge("handled"));
    expect([availability, handled]).toEqual([first, first]);
    expect(h.state.cards).toHaveLength(1);
    const task = h.task(first!);
    expect(task.status).toBe("unclaimed");
    expect(task.items.map((item: any) => [item.title, Boolean(item.completedBy)])).toEqual([
      ["Find cover for the 2pm cleaning", false], ["Andrea is off this afternoon", true], ["Answered Andrea", true]]);
    expect(task.items[1].id.startsWith(`${AVAILABILITY_ITEM_PREFIX}-`)).toBe(true);
    expect(task.items[2].id.startsWith("handled-")).toBe(true);
    expect(task.items[2].completedBy).toEqual({ id: "leadflow-ai", name: "LeadFlow AI" });
    // The first text is already the card's own message; only the later "Thanks!" is added as a later message.
    expect(taskLaterMessages(task)).toEqual([{ text: "Thanks!", at: 4_000 }]);
    expect(task.items[2].id).toMatch(/^handled-[0-9a-f]{10}-4000-1$/);
    // Same stored shape as before this change (older code reads it): no new fields anywhere.
    expect(Object.keys(task)).not.toContain("followUps");
    for (const item of task.items) expect(Object.keys(item).sort()).toEqual(["completedAt", "completedBy", "evidenceQuote", "id", "title"]);
    expect(latestTaskText(task)).toBe("Thanks!");
    expect(h.state.cards[0].createdAt).toEqual(new Date(4_000));
    expect(() => customerTaskSchema.parse(task)).not.toThrow();
  });
  it("the same work twice is added once", async () => {
    const h = fakeDb();
    const id = await createInstinctTask(h.db, source("in-1", "Running late"), { title: "Tell the customer", items: [{ title: "Tell the customer" }] }, "k-1");
    for (let n = 0; n < 2; n++) await createInstinctTask(h.db, source("in-2", "Ok thanks"), { title: "Answered", items: [{ title: "Answered", done: true }] }, "k-2", Date.now, merge("handled"));
    expect(h.task(id!).items).toHaveLength(2); expect(taskLaterMessages(h.task(id!))).toHaveLength(1);
  });
  it("a done task, a different person, or no open task: a new card as before", async () => {
    const h = fakeDb();
    const id = await createInstinctTask(h.db, source("in-1", "Hi"), { title: "Everything done", items: [{ title: "Done", done: true }] }, "k-1",
      Date.now, { closeWhenAllDone: true });
    expect(h.task(id!).status).toBe("done");
    const next = await createInstinctTask(h.db, source("in-2", "Hi again"), { title: "Answered", items: [{ title: "Answered", done: true }] }, "k-2", Date.now, merge("handled"));
    const other = await createInstinctTask(h.db, source("in-3", "Hello", 42), { title: "Answered", items: [{ title: "Answered" }] }, "k-3", Date.now, merge("handled"));
    expect(new Set([id, next, other]).size).toBe(3); expect(h.state.cards).toHaveLength(3);
  });
  it("callers that don't ask to merge (ETA, Maya, staff-created tasks) still get their own card", async () => {
    const h = fakeDb();
    await createInstinctTask(h.db, source("in-1", "Hi"), { title: "Open", items: [{ title: "Open" }] }, "k-1");
    await createInstinctTask(h.db, source("in-2", "Where is my cleaner?"), { title: "Get ETA", items: [{ title: "Get ETA" }] }, "k-2");
    expect(h.state.cards).toHaveLength(2);
  });
  it("locks the conversation before the cards, the same order as Instinct's reply", async () => {
    const h = fakeDb();
    await createInstinctTask(h.db, source("in-1", "Hi"), { title: "Open", items: [{ title: "Open" }] }, "k-1", Date.now, merge("handled"));
    expect(h.state.order[0]).toMatch(/^SELECT id FROM conversation_sessions WHERE id = \? FOR UPDATE/);
  });
  it("the team availability list still shows availability that was added to an open task, one note per text", async () => {
    const h = fakeDb();
    const id = await createInstinctTask(h.db, source("in-1", "Something else"), { title: "Fix the key", items: [{ title: "Fix the key" }] }, "k-1");
    await createInstinctTask(h.db, source("in-2", "I'm off Friday"), { title: TEAM_AVAILABILITY_TASK_TITLE, items: [{ title: "Off Friday", done: true }] },
      "a-2", () => 5_000, { closeWhenAllDone: true, ...merge(AVAILABILITY_ITEM_PREFIX) });
    await createInstinctTask(h.db, source("in-3", "And Monday I start late"), { title: TEAM_AVAILABILITY_TASK_TITLE,
      items: [{ title: "Starts late Monday", done: true }, { title: "Move Monday's 9am", done: false }] }, "a-3", () => 6_000, { closeWhenAllDone: true, ...merge(AVAILABILITY_ITEM_PREFIX) });
    const notes = await listTeamAvailabilityNotes(h.db, 7_000);
    expect(notes).toEqual([
      { taskId: id, at: 6_000, from: "Andrea Test", said: "And Monday I start late", items: [{ title: "Starts late Monday", done: true }, { title: "Move Monday's 9am", done: false }], needsStaff: true },
      { taskId: id, at: 5_000, from: "Andrea Test", said: "I'm off Friday", items: [{ title: "Off Friday", done: true }], needsStaff: false },
    ]);
  });
  it("an availability card that other work joined still lists only its own availability", async () => {
    const h = fakeDb();
    const id = await createInstinctTask(h.db, source("in-1", "Can't come Tuesday"), { title: TEAM_AVAILABILITY_TASK_TITLE,
      items: [{ title: "Off Tuesday", done: true }, { title: "Move Tuesday's cleaning" }] }, "a-1", () => 5_000, { closeWhenAllDone: true });
    await createInstinctTask(h.db, source("in-2", "Thanks"), { title: "Answered", items: [{ title: "Answered", done: true }] }, "h-2", () => 6_000, merge("handled"));
    const notes = await listTeamAvailabilityNotes(h.db, 7_000);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ taskId: id, said: "Can't come Tuesday", items: [{ title: "Off Tuesday", done: true }, { title: "Move Tuesday's cleaning", done: false }], needsStaff: true });
  });
});

describe("shared task shape", () => {
  it("later texts come from the added steps: one per text, oldest first, never the text that started the task", () => {
    const step = (id: string, quote: string) => ({ id, evidenceQuote: quote });
    const task = { sourceText: "First", items: [step("item-1", "First"), step("availability-0123456789-5000-1", "First"),
      step("handled-abcdefabcd-9000-1", "Third"), step("added-1111111111-7000-1", "Second"), step("added-1111111111-7000-2", "Second")] };
    expect(taskLaterMessages(task)).toEqual([{ text: "Second", at: 7000 }, { text: "Third", at: 9000 }]);
    expect(latestTaskText(task)).toBe("Third");
    expect(latestTaskText({ sourceText: "First", items: [step("item-1", "First"), step("item-2", "Other words")] })).toBe("First");
  });
});

describe("new day, new card; a cleaner's different texts get their own cards (owner, 2026-12-27)", () => {
  // Eastern time: Dec 26 3 PM and Dec 27 7:23 AM.
  const DEC26 = Date.parse("2026-12-26T20:00:00Z"), DEC27 = Date.parse("2026-12-27T12:23:00Z");
  const team = (id: string, text: string): EtaTaskSource => ({ ...source(id, text, 77), customerName: "Team Example", customerPhone: "+17035550199" });
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });
  /** The clock at that moment, for both the card's stamp and the merge check (as in the app). */
  const at = (t: number) => { vi.setSystemTime(t); return () => t; };

  it("today's case: yesterday's open card about one customer never takes the team's text about another customer today", async () => {
    const h = fakeDb({ cleanerPhones: ["+17035550199"] });
    const nick = await createInstinctTask(h.db, team("in-dec26", "We're at Nick's"), { title: "Call Nick Example: the team has arrived",
      items: [{ title: "Call Nick Example" }] }, "k-dec26", at(DEC26));
    const daria = await createInstinctTask(h.db, team("in-dec27", "Daria Example call I be there 11:30"), { title: "Daria Example: team arriving 11:30",
      items: [{ title: "Call Daria Example" }] }, "k-dec27", at(DEC27), merge("added"));
    expect(daria).not.toBe(nick);
    expect(h.state.cards).toHaveLength(2);
    expect(h.task(nick!).items.map((item: any) => item.title)).toEqual(["Call Nick Example"]);
    expect(latestTaskText(h.task(nick!))).toBe("We're at Nick's");
  });
  it("a customer's text on a new day gets a new card; on the same day it still joins their open card", async () => {
    const h = fakeDb();
    const first = await createInstinctTask(h.db, source("in-1", "Can you bring a ladder?"), { title: "Ladder", items: [{ title: "Bring a ladder" }] }, "k-1", at(DEC26));
    const sameDay = await createInstinctTask(h.db, source("in-2", "Also the oven"), { title: "Oven", items: [{ title: "Clean the oven" }] }, "k-2", at(DEC26 + 3_600_000), merge("added"));
    expect(sameDay).toBe(first);
    const nextDay = await createInstinctTask(h.db, source("in-3", "Running late?"), { title: "Late", items: [{ title: "Check timing" }] }, "k-3", at(DEC27), merge("added"));
    expect(nextDay).not.toBe(first);
    expect(h.state.cards).toHaveLength(2);
  });
  it("a cleaner: work from the same text still joins that text's card (Andrea's case); a different text the same day gets its own", async () => {
    const h = fakeDb({ cleanerPhones: ["+17035550199"] });
    const first = await createInstinctTask(h.db, team("in-1", "I can't do 2pm today"), { title: "Find cover", items: [{ title: "Find cover for the 2pm" }] }, "k-1", at(DEC27));
    const availability = await createInstinctTask(h.db, team("in-1", "I can't do 2pm today"), { title: TEAM_AVAILABILITY_TASK_TITLE,
      items: [{ title: "Off this afternoon", done: true }] }, "a-1", at(DEC27 + 1_000), { closeWhenAllDone: true, ...merge(AVAILABILITY_ITEM_PREFIX) });
    expect(availability).toBe(first);
    const other = await createInstinctTask(h.db, team("in-2", "Gate code at the 4pm?"), { title: "Gate code", items: [{ title: "Find the gate code" }] }, "k-2", at(DEC27 + 2_000), merge("added"));
    expect(other).not.toBe(first);
    expect(h.state.cards).toHaveLength(2);
  });
});

describe("which cards stay separate, and where the code is wired", () => {
  const read = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8");
  it("calls, emails, Launch27 changes, payment declined and booking-change cards never receive merged work", () => {
    const store = read("server/instinct/claudeCustomerTasksStore.ts");
    expect(store).toContain(`if (task.status === "done" || "email" in task || "call" in task || isLaunch27ChangeTask(task) || isPaymentRecoveryTask(task)) continue;`);
    expect(store).toContain("WHERE activeDedupKey = ${bookingActionKey(task.id)} LIMIT 1");
    expect(store).toContain("const open = plan.task && plan.task.bookingAction == null ? await openTaskForConversation(tx, identity.sessionId, Date.now(), identity.sourceMessageId) : null;");
  });
  it("handled work, team availability, ETA waits, the no-card check and Maya's tasks ask to merge (owner, 2026-12-27)", () => {
    const handled = read("server/instinct/instinctHandledWork.ts");
    expect(handled).toContain(`{ closeWhenAllDone: true, mergeIntoOpenTask: { itemPrefix: "handled" } }`);
    expect(handled).toContain("{ closeWhenAllDone: true, mergeIntoOpenTask: { itemPrefix: AVAILABILITY_ITEM_PREFIX } }");
    expect(read("server/instinct/etaRequest.ts")).toContain(`dedupKey, Date.now, { mergeIntoOpenTask: { itemPrefix: "eta" } });`);
    expect(read("server/instinct/textBookingCardCheck.ts")).toContain(`dedupKey, () => nowMs, { mergeIntoOpenTask: { itemPrefix: "nocard" } });`);
    expect(read("server/maya/tools.ts")).toContain(`{ mergeIntoOpenTask: { itemPrefix: "maya", onMerged: (taskId) => { addedTo = taskId; } } }`);
    expect(read("server/lockoutCase.ts")).not.toContain("mergeIntoOpenTask");
  });
  it("the board, Tasks page and task popup show the newest text; the popup lists every later text", () => {
    for (const file of ["client/src/components/ClaudeCustomerTasks.tsx", "client/src/baseboard/BoardTasksPanel.tsx", "client/src/pages/BaseboardTasks.tsx"]) {
      expect(read(file)).toContain("latestTaskText(task)");
    }
    expect(read("client/src/components/ClaudeCustomerTasks.tsx")).toContain("Later message · ");
  });
});

describe("one card per person per day: ETA waits, the no-card check and Maya's tasks join it (owner, 2026-12-27)", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(1_000); });
  afterEach(() => { vi.useRealTimers(); });
  const close = (h: ReturnType<typeof fakeDb>, id: number) => {
    const row = h.state.cards.find(card => card.id === id);
    const meta = JSON.parse(row.metadata);
    const actor = { id: "staff-1", name: "Staff Example" };
    meta.task = { ...meta.task, status: "done", owner: actor, claimedAt: 1_500, completedAt: 1_500, completedBy: actor, completionNote: null,
      items: meta.task.items.map((item: any) => ({ ...item, completedBy: item.completedBy ?? actor, completedAt: item.completedAt ?? 1_500 })) };
    row.metadata = JSON.stringify(meta);
  };

  it("a Get ETA wait joins the person's open card instead of a new card", async () => {
    const h = fakeDb();
    const open = await createInstinctTask(h.db, source("in-1", "Can you bring a ladder?"), { title: "Ladder", items: [{ title: "Bring a ladder" }] }, "k-1");
    const eta = await createEtaWaitTask(h.db, source("in-2", "Where are the cleaners?"), "The cleaner hasn't answered after 15 minutes.", "cs-eta-wait:v1:9");
    expect(eta).toBe(open);
    expect(h.state.cards).toHaveLength(1);
    expect(h.task(open!).items.map((item: any) => item.title)).toEqual(["Bring a ladder", "The cleaner hasn't answered after 15 minutes."]);
    expect(latestTaskText(h.task(open!))).toBe("Where are the cleaners?");
  });
  it("the same ETA wait is added once, and never comes back as a new card after that card is closed", async () => {
    const h = fakeDb();
    const open = await createInstinctTask(h.db, source("in-1", "Hi"), { title: "Open", items: [{ title: "Open" }] }, "k-1");
    expect(await createEtaWaitTask(h.db, source("in-2", "Where are they?"), "No answer yet.", "cs-eta-wait:v1:9")).toBe(open);
    expect(await createEtaWaitTask(h.db, source("in-2", "Where are they?"), "No answer yet.", "cs-eta-wait:v1:9")).toBeNull();
    close(h, open!);
    expect(await createEtaWaitTask(h.db, source("in-2", "Where are they?"), "No answer yet.", "cs-eta-wait:v1:9")).toBeNull();
    expect(h.state.cards).toHaveLength(1);
    // A different wait with no open card: its own card, as before.
    const next = await createEtaWaitTask(h.db, source("in-3", "Still waiting"), "Asked again.", "cs-eta-wait:v1:10");
    expect(next).not.toBe(open);
    expect(h.state.cards).toHaveLength(2);
  });
  it("with no open card, an ETA wait is its own card as before", async () => {
    const h = fakeDb();
    const id = await createEtaWaitTask(h.db, source("in-1", "Where are they?"), "No answer yet.", "cs-eta-wait:v1:9");
    expect(h.task(id!).title).toBe("Customer is waiting for an ETA");
    expect(h.state.cards).toHaveLength(1);
  });
  it("Maya's task and the no-card check join too; Maya is told it was added to the open card", async () => {
    const h = fakeDb();
    const open = await createInstinctTask(h.db, source("in-1", "Hi"), { title: "Open", items: [{ title: "Open" }] }, "k-1");
    let addedTo: number | null = null;
    const maya = await createInstinctTask(h.db, source("maya-task-1", "Maya: follow up on the invoice"), { title: "Invoice", items: [{ title: "Send the invoice" }] },
      "maya-task-1", Date.now, { mergeIntoOpenTask: { itemPrefix: "maya", onMerged: (id) => { addedTo = id; } } });
    const noCard = await createInstinctTask(h.db, source("in-1", "Hi"), { title: "Text booking: no card yet", items: [{ title: "No card 3 hours later" }] },
      "text-booking-card:v1:booking:5", Date.now, merge("nocard"));
    expect([maya, noCard, addedTo]).toEqual([open, open, open]);
    expect(h.state.cards).toHaveLength(1);
    let notCalled = true;
    close(h, open!);
    await createInstinctTask(h.db, source("maya-task-2", "Maya: call back"), { title: "Call back", items: [{ title: "Call back" }] },
      "maya-task-2", Date.now, { mergeIntoOpenTask: { itemPrefix: "maya", onMerged: () => { notCalled = false; } } });
    expect(notCalled).toBe(true);
    expect(h.state.cards).toHaveLength(2);
  });
});

describe("twin cards stop: the heads-up card is the only card (owner, 2026-12-27)", () => {
  const read = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8");
  it("a new or changed booking card and a payment-declined card no longer make a task card of their own", () => {
    const watch = read("server/la" + "unch27ChangeWatch.ts"), recovery = read("server/paymentRecovery.ts");
    expect(watch).not.toContain("await createChangeTask(");
    expect(recovery).not.toContain("await createRecoveryTask(");
    // Cards made before keep their task, and the card's buttons still close it.
    expect(watch).toContain("if (meta.taskId && actor?.id && actor.name) {");
    expect(recovery).toContain("async function completeRecoveryTask(");
  });
});
