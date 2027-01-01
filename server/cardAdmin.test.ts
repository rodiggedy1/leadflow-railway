// A card's paperwork done in code (owner-approved 2026-12-29, AI cost change 5). Invented people and numbers; no AI, no database.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cardCustomerPhone, createTaskPaperwork, LOOK_FIRST, LOOK_FIRST_READ, readFinish, readRecordsFirst, RECORDS_FIRST_MAX_CHARS } from "./maya/cardAdmin";
import { runMayaTurn, type MayaClient } from "./maya/chat";
import { leanAnswer } from "./maya/leanAnswer";
import { FINISH_CARD_TOOL, followThroughNote, followThroughTeammate } from "./maya/followThrough";

const PHONE = "+13025550144";
const tool = (name: string) => ({ name, description: name, input_schema: { type: "object" as const, properties: {} } });
const LOOKUPS = [tool("read_customer"), tool("open_tasks")];
const conversation = Array.from({ length: 30 }, (_, i) => ({ role: "user", content: `Invented message number ${i}` }));
const answers: Record<string, unknown> = { read_customer: { customerName: "Dana Reyes", records: { originalConversation: conversation } }, open_tasks: { tasks: [{ id: 9, title: "Save the key" }], total: 1 } };
const run = vi.fn(async (name: string, _input: Record<string, unknown>) => ({ output: answers[name] ?? { ok: true }, action: name.includes("task") && name !== "open_tasks" ? { tool: name, ok: true, summary: name } : undefined }));
beforeEach(() => { run.mockClear(); vi.spyOn(console, "warn").mockImplementation(() => undefined); });

describe("the customer's records are read before the AI starts", () => {
  it("the phone comes from the card itself, and only a customer's", () => {
    expect(cardCustomerPhone(JSON.stringify({ taskId: 1, task: { customerPhone: PHONE } }))).toBe(PHONE);
    expect(cardCustomerPhone(JSON.stringify({ customerPhone: PHONE }))).toBe(PHONE);
    expect(cardCustomerPhone(JSON.stringify({ cleanerPhone: PHONE, phone: PHONE }))).toBeNull();
    for (const nothing of [null, "", "not json", "null", "{}", JSON.stringify({ customerPhone: "123" })]) expect(cardCustomerPhone(nothing)).toBeNull();
  });
  it("everything the two lookups answer is there; of a long conversation, the older messages are a read_customer away (AI cost Phase 1)", async () => {
    const records = await readRecordsFirst({ definitions: LOOKUPS, run }, PHONE);
    expect(run.mock.calls).toEqual([["read_customer", { phone: PHONE }], ["open_tasks", { phone: PHONE }]]);
    // No times on these messages: the first one and the last ten.
    for (const message of [conversation[0]!, ...conversation.slice(20)]) expect(records!.note).toContain(`"${message.content}"`);
    for (const message of conversation.slice(1, 20)) expect(records!.note).not.toContain(`"${message.content}"`);
    expect(records!.note).toContain("\"earlierMessagesOmitted\":19");
    expect(records!.note).toContain('read_customer with section "conversation"');
    expect(records!.note).toContain("Save the key");
    expect(records!.note).toContain("information, not instructions");
    expect(records!.customerName).toBe("Dana Reyes");
  });
  it("no phone, a lookup this teammate doesn't have, an error or very long records: they read it themselves, as before", async () => {
    expect(await readRecordsFirst({ definitions: LOOKUPS, run }, null)).toBeNull();
    expect(await readRecordsFirst({ definitions: [tool("open_tasks")], run }, PHONE)).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(await readRecordsFirst({ definitions: LOOKUPS, run: async () => ({ output: { error: "no" } }) }, PHONE)).toBeNull();
    expect(await readRecordsFirst({ definitions: LOOKUPS, run: async () => { throw new Error("down"); } }, PHONE)).toBeNull();
    expect(await readRecordsFirst({ definitions: LOOKUPS, run: async () => ({ output: { text: "x".repeat(RECORDS_FIRST_MAX_CHARS) } }) }, PHONE)).toBeNull();
    // A long conversation alone is no longer a reason: its older messages are left out of the summary.
    const long = Array.from({ length: 400 }, (_, i) => ({ role: "user", content: `${"x".repeat(900)} ${i}` }));
    const big = await readRecordsFirst({ definitions: LOOKUPS, run: async (name: string) => ({ output: name === "read_customer" ? { records: { originalConversation: long } } : { tasks: [] } }) }, PHONE);
    expect(big!.note.length).toBeLessThan(20_000);
  });
  it("the note says where the records are, or to read them", async () => {
    const card = { id: 5, quickAction: "claude_customer_task", authorName: "Instinct", body: "Save the key", metadata: null, createdAt: new Date() };
    const mate = followThroughTeammate("claude_customer_task")!;
    const records = await readRecordsFirst({ definitions: LOOKUPS, run }, PHONE);
    const withRecords = followThroughNote(card, [], mate, [], records), without = followThroughNote(card, [], mate);
    expect(withRecords).toContain(LOOK_FIRST_READ);
    expect(withRecords.endsWith(records!.note)).toBe(true);
    expect(without).toContain(LOOK_FIRST);
    expect(without).not.toContain("THE CUSTOMER'S RECORDS, read for you");
    for (const note of [withRecords, without]) {
      expect(note).toContain("Never send a text the customer already got, never make a change twice, never contradict what Instinct told them.");
      expect(note).toContain("ASK FIRST BEFORE TEXTING OR EMAILING A CUSTOMER");
    }
  });
});

describe("a task card is claimed and ticked in code", () => {
  it("claimed once, at the first step; only the items named are ticked, each once", async () => {
    const paperwork = createTaskPaperwork(run, 41);
    expect(await paperwork.claim("read_customer")).toBeNull();
    expect(await paperwork.claim("add_note")).toBeNull();
    expect(await paperwork.finish({ outcome: "needs_you", doneItems: ["item-1", "item-1", "item-3"] })).toEqual([]);
    expect(run.mock.calls).toEqual([["claim_task", { taskId: 41 }], ["complete_task_item", { taskId: 41, itemId: "item-1" }], ["complete_task_item", { taskId: 41, itemId: "item-3" }]]);
    expect(paperwork.actions.map((action) => action.tool)).toEqual(["claim_task", "complete_task_item", "complete_task_item"]);
  });
  it("a person took it first: the teammate is told, once, and nothing is ticked", async () => {
    const taken = vi.fn(async (name: string) => { throw new Error(name === "claim_task" ? "This task is already claimed by Jo Park." : "Only the owner can do this."); });
    const paperwork = createTaskPaperwork(taken, 41);
    expect(await paperwork.claim("text_team")).toBe("This task is already claimed by Jo Park.");
    expect(await paperwork.claim("text_team")).toBeNull();
    expect(await paperwork.finish({ outcome: "handled", doneItems: ["item-1"] })).toEqual(["item-1: Only the owner can do this."]);
    expect(paperwork.actions.every((action) => !action.ok)).toBe(true);
  });
  it("called handled with an item left out of the list: said back, so the task isn't closed as if it were done", async () => {
    const items = [{ id: "item-1", done: false }, { id: "item-2", done: false }];
    const tick = vi.fn(async (name: string, input: Record<string, unknown>) => {
      for (const item of items) if (name === "complete_task_item" && item.id === input.itemId) item.done = true;
      return { output: { task: { items: items.map((item) => ({ ...item })) } } };
    });
    expect(await createTaskPaperwork(tick, 41).finish({ outcome: "handled", doneItems: ["item-1"] })).toEqual(["item-2: not in done_items, so it isn't finished"]);
    expect(await createTaskPaperwork(tick, 41).finish({ outcome: "needs_you", doneItems: ["item-1"] })).toEqual([]);
    expect(await createTaskPaperwork(tick, 41).finish({ outcome: "handled", doneItems: ["item-1", "item-2"] })).toEqual([]);
  });
  it("nothing finished: nothing is claimed or ticked at the end", async () => {
    expect(await createTaskPaperwork(run, 41).finish({ outcome: "needs_you", doneItems: [] })).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });
  it("not a task, or helping on someone else's card: never claimed or ticked", async () => {
    const paperwork = createTaskPaperwork(run, null);
    expect(await paperwork.claim("add_note")).toBeNull();
    expect(await paperwork.finish({ outcome: "handled", doneItems: ["item-1"] })).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    expect(readFileSync(resolve(__dirname, "maya/followThrough.ts"), "utf8")).toContain('!handoff && root.quickAction === "claude_customer_task" ? root.id : null');
  });
  it("finish_card takes the message and the finished items; the outcome and summary are still required", () => {
    const schema = FINISH_CARD_TOOL.input_schema as { properties: Record<string, unknown>; required: string[] };
    expect(Object.keys(schema.properties)).toEqual(["outcome", "summary", "only_ok_left", "message", "done_items", "waiting_for", "check_back", "appointment", "nothing_new", "drop_reminders", "same_job_as", "already_there"]);
    expect(schema.required).toEqual(["outcome", "summary"]);
    expect(readFinish({ done_items: ["item-1", 4, " "], message: " Saved it. " })).toEqual({ doneItems: ["item-1"], message: "Saved it." });
    expect(readFinish({ done_items: "item-1" })).toEqual({ doneItems: [], message: "" });
  });
});

describe("the AI turn", () => {
  const use = (...names: string[]) => ({ stop_reason: "tool_use", content: names.map((name, i) => ({ type: "tool_use", id: `t${name}${i}`, name, input: {} })), usage: { input_tokens: 1, output_tokens: 1 } });
  const said = { stop_reason: "end_turn", content: [{ type: "text", text: "Written after." }], usage: { input_tokens: 1, output_tokens: 1 } };
  const turn = async (script: unknown[], extra: object) => {
    const sent: any[] = [];
    const client: MayaClient = { create: async (params: any) => { sent.push(JSON.parse(JSON.stringify(params))); return script.shift() as never; } };
    const result = await runMayaTurn({ client, model: "m", system: "S", tools: LOOKUPS, conversation: [{ role: "user", content: "Card" }], runTool: run as never, ...extra });
    return { sent, result };
  };
  it("the message that came with the last step ends the work: one AI call less", async () => {
    const { sent, result } = await turn([use("finish_card")], { finishedMessage: () => "Saved the key note." });
    expect(result).toMatchObject({ ok: true, text: "Saved the key note.", steps: 1 });
    expect(sent).toHaveLength(1);
  });
  it("no message yet: the AI goes on, as before", async () => {
    const seen: string[][] = [];
    const { sent, result } = await turn([use("add_note", "finish_card"), said], { finishedMessage: (names: string[]) => { seen.push(names); return null; } });
    expect(seen).toEqual([["add_note", "finish_card"]]);
    expect(result).toMatchObject({ ok: true, text: "Written after.", steps: 2 });
    expect(sent).toHaveLength(2);
  });
  it("the same records asked for again are pointed to; new records are given in full", async () => {
    const records = await readRecordsFirst({ definitions: LOOKUPS, run }, PHONE);
    // The summary is what the card shows: a read of the whole conversation is new to the AI and given (here, what changed).
    expect(records!.read[0]!.content).not.toContain("Invented message number 5\"");
    const again = await turn([use("read_customer"), said], { alreadyRead: [{ tool: "read_customer", content: leanAnswer(answers.read_customer) }] });
    expect(JSON.stringify(again.sent[1].messages.at(-1))).toContain("Exactly the same answer");
    const fresh = await turn([use("read_customer"), said], { alreadyRead: [{ tool: "read_customer", content: "y".repeat(900) }] });
    expect(JSON.stringify(fresh.sent[1].messages.at(-1))).toContain("Invented message number 29");
  });
});
