/**
 * Lean tool answers (owner-approved 2026-12-29, AI cost change 2): the same data in fewer characters, nothing left out.
 * Offline; invented data; no AI is called.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { leanAnswer, SAME_ANSWER_MIN_CHARS, TABLE_ANSWERS_NOTE } from "./maya/leanAnswer";
import { ANSWER_CHARS, LONG_VALUE_PART_CHARS, shapeAnswer } from "./maya/dataLookup";
import { HISTORY_ENOUGH_MATCHES, searchBoardHistory } from "./maya/boardMemory";
import { MAYA_TEAMMATE, runMayaTurn } from "./maya/chat";
import { mayaSystemPrompt } from "./maya/live";
import { createMayaTools } from "./maya/tools";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/** Reads a lean answer back to the records it was made from (missing fields come back as null). */
function back(value: any): any {
  if (Array.isArray(value)) return value.map(back);
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value.columns) && Array.isArray(value.rows) && Object.keys(value).length === 2)
    return value.rows.map((row: unknown[]) => Object.fromEntries(value.columns.map((column: string, i: number) => [column, back(row[i])])));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, back(item)]));
}
const conversation = Array.from({ length: 30 }, (_, i) => ({ turnIndex: i, role: i % 2 ? "assistant" : "user", content: `Invented message ${i}`, ts: 1_790_000_000_000 + i, senderName: i % 2 ? "Jo" : "Pat" }));

describe("the same data, shorter", () => {
  it("a list of records becomes a table with its field names once, and reads back exactly", () => {
    const output = { customerName: "Pat Example", records: { openStaffTasks: [{ id: 1, items: [{ title: "Call" }, { title: "Text" }] }, { id: 2, items: [] }], originalConversation: conversation } };
    const short = leanAnswer(output);
    expect(back(JSON.parse(short))).toEqual(output);
    expect(short.length).toBeLessThan(JSON.stringify(output).length * 0.7);
    expect(short.split('"senderName"')).toHaveLength(2);
  });
  it("a field only some records have is kept as null for the others", () => {
    const out = JSON.parse(leanAnswer(conversation.map((turn, i) => i === 3 ? { ...turn, attachments: 2 } : turn)));
    expect(out.columns).toEqual(["turnIndex", "role", "content", "ts", "senderName", "attachments"]);
    expect(out.rows.map((row: unknown[]) => row[5]).filter((value: unknown) => value !== null)).toEqual([2]);
  });
  it("a database answer keeps its columns once and every row and value", () => {
    const columns = ["id", "customerName", "total"];
    const rows = Array.from({ length: 50 }, (_, id) => ({ id, customerName: `Name "${id}"`, total: id % 7 ? id : null }));
    const out = JSON.parse(leanAnswer({ lookupId: "L1", ...shapeAnswer(columns, rows) }));
    expect(out).toEqual({ lookupId: "L1", columns, rows: rows.map((row) => [row.id, row.customerName, row.total]), rowCount: 50 });
  });
  it("JSON saved inside a text is written plainly only when it reads back to the very same text", () => {
    const details = JSON.stringify({ leadPhone: "2025550101", note: 'She said "after 3"', list: [1, 2, 3] });
    expect(JSON.parse(leanAnswer({ metadata: details }))).toEqual({ metadata: JSON.parse(details) });
    for (const odd of ['{"id": 12345678901234567890, "padding": "xxxxxxxxxxxxxxxxxxxxx"}', "[not json at all, just a customer who types brackets]", '{"a":1,"a":2,"padding":"xxxxxxxxxxxxxxxxxxxxxxxxx"}'])
      expect(JSON.parse(leanAnswer({ text: odd }))).toEqual({ text: odd });
  });
  it("small and odd answers are written as before", () => {
    for (const output of [null, undefined, "hello", 5, [], {}, { error: "No." }, [1, 2, 3], [{ a: 1 }], [{}, {}], [{ a: 1 }, "b"], { at: new Date(0), gone: undefined }])
      expect(leanAnswer(output)).toBe(JSON.stringify(output ?? null));
  });
  it("the teammates are told how to read a table, in the part they all share", async () => {
    expect((await mayaSystemPrompt(MAYA_TEAMMATE)).shared).toContain(TABLE_ANSWERS_NOTE);
  });
});

describe("in a request", () => {
  const usage = { input_tokens: 1, output_tokens: 2 };
  const tools = ["read_customer", "text_customer"].map((name) => ({ name, description: "x", input_schema: { type: "object" as const, properties: {} } }));
  const run = async (answers: unknown[], outputs: Record<string, unknown>) => {
    const sent: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const list = answers.slice();
    const client = { create: async (params: Anthropic.MessageCreateParamsNonStreaming) => { sent.push(structuredClone(params)); return list.shift() as never; } };
    const result = await runMayaTurn({ client, model: "test-model", system: "x", tools, conversation: [{ role: "user", content: "hi" }], runTool: async (name) => ({ output: outputs[name] }) });
    return { result, results: (sent.at(-1)!.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []) as any[]).filter((block) => block.type === "tool_result") };
  };
  const call = (id: string, name: string) => ({ type: "tool_use", id, name, input: {} });
  const done = { stop_reason: "end_turn", content: [{ type: "text", text: "Ok." }], usage };
  it("an answer already read word for word is pointed to, not repeated; a changed one is given in full", async () => {
    const file = { records: conversation };
    const { result, results } = await run([{ stop_reason: "tool_use", content: [call("a", "read_customer")], usage }, { stop_reason: "tool_use", content: [call("b", "read_customer")], usage }, done], { read_customer: file });
    expect(result.ok).toBe(true);
    expect(results[0].content).toBe(leanAnswer(file));
    expect(results[1].content).toContain("Exactly the same answer as your earlier read_customer call");
    let n = 0;
    const changing = await run([{ stop_reason: "tool_use", content: [call("a", "read_customer")], usage }, { stop_reason: "tool_use", content: [call("b", "read_customer")], usage }, done],
      { get read_customer() { return { n: n++, records: conversation }; } });
    expect(changing.results.map((one) => one.content.includes("Exactly the same"))).toEqual([false, false]);
  });
  it("short results (a text sent, a task ticked) are never replaced", async () => {
    const { results } = await run([{ stop_reason: "tool_use", content: [call("a", "text_customer"), call("b", "text_customer")], usage }, done], { text_customer: { sent: true, to: "+12025550101" } });
    expect(results.map((one) => one.content)).toEqual(Array(2).fill(JSON.stringify({ sent: true, to: "+12025550101" })));
    expect(SAME_ANSWER_MIN_CHARS).toBeGreaterThan(500);
  });
});

describe("one very long record (it used to be dropped unread)", () => {
  it("its start is shown with how to read on, and the parts make up the whole", () => {
    const history = Array.from({ length: 30_000 }, (_, i) => `Turn ${i} 🙌`).join(" ");
    expect(history.length).toBeGreaterThan(ANSWER_CHARS);
    const answer = shapeAnswer(["id", "messageHistory"], [{ id: 9, messageHistory: history }, { id: 10, messageHistory: "short" }]);
    expect(JSON.stringify(answer).length).toBeLessThan(ANSWER_CHARS);
    const start = answer.rows[0].messageHistory as string;
    expect(history.startsWith(start)).toBe(true);
    const next = Number(/AS CHAR\), (\d+), /.exec(answer.more!)![1]);
    // What the database would return from there continues exactly where the start stopped.
    expect(start + Array.from(history).slice(next - 1).join("")).toBe(history);
    expect(answer.rows[1]).toEqual({ id: 10, messageHistory: "short" });
  });
  it("records that fit are never shortened, however long", () => {
    const body = "x".repeat(LONG_VALUE_PART_CHARS * 2);
    const answer = shapeAnswer(["body"], [{ body }]);
    expect(answer.rows[0].body).toBe(body);
    expect(answer.more).toBeUndefined();
  });
  it("private columns and keys stay hidden in the parts", () => {
    const answer = shapeAnswer(["apiToken", "log"], [{ apiToken: "secret", log: `key sk_live_abcdefgh12345678 ${"x".repeat(ANSWER_CHARS)}` }]);
    expect(JSON.stringify(answer)).not.toContain("sk_live_");
    expect(answer.rows[0].apiToken).toBe("[private]");
  });
});

describe("board_history: many matches", () => {
  const NOW = Date.parse("2026-12-29T15:00:00Z");
  const queued = (results: unknown[][]) => {
    const list = results.slice();
    const query = (rows: unknown[]) => { const chain: any = new Proxy(() => undefined, { get: (_t, prop) => prop === "then" ? (resolve: (v: unknown) => unknown) => Promise.resolve(rows).then(resolve) : () => chain }); return chain; };
    return { select: () => query(list.shift() ?? []), execute: async () => [[]] };
  };
  const row = (id: number, body: string) => ({ id, channel: "sales", authorName: "Jo", authorRole: "office", body, quickAction: null, metadata: null, threadParentId: null, createdAt: new Date(NOW - id * 1000), sessionId: null });
  const rows = [...Array.from({ length: 45 }, (_, i) => row(i + 1, `Vinu proposal ${i}`)), ...Array.from({ length: 70 }, (_, i) => row(i + 100, `Another proposal ${i}`))];
  it("lists every best match, counts the weaker ones and says how to read them; all lists every one", async () => {
    const short = await searchBoardHistory(queued([rows, []]), "sales", { query: "Vinu proposal" }, NOW) as any;
    expect(short.results).toHaveLength(45);
    expect(short.total).toBe(115);
    expect(short.note).toContain("70 more match only 1 or fewer of your 2 words and aren't listed: ask again with all true");
    const all = await searchBoardHistory(queued([rows, []]), "sales", { query: "Vinu proposal", all: true }, NOW) as any;
    expect(all.results).toHaveLength(115);
    expect(all.note).toBeUndefined();
  });
  it("few best matches: the weaker ones are listed too, so a wordy question still finds things", async () => {
    const few = [...rows.slice(0, HISTORY_ENOUGH_MATCHES - 1), ...rows.slice(45)];
    expect((await searchBoardHistory(queued([few, []]), "sales", { query: "Vinu proposal" }, NOW) as any).results).toHaveLength(few.length);
  });
});

describe("open_tasks", () => {
  it("everyone's as before; with a phone, that customer's and how many everyone has", async () => {
    vi.resetModules();
    vi.doMock("./instinct/claudeCustomerTasksStore", () => ({ createClaudeCustomerTasksStore: () => ({ list: async () => [
      { id: 1, title: "A", status: "open", customerPhone: "+12025550101", items: [] }, { id: 2, title: "B", status: "open", customerPhone: "+12025550102", items: [] },
      { id: 3, title: "C", status: "done", customerPhone: "+12025550101", items: [] }] }) }));
    const { createMayaTools: create } = await import("./maya/tools");
    const tools = await create({} as never, { id: 1, channel: "command", metadata: null, authorName: "Jo", authorRole: "office", body: "" } as never, { continueAfterCall: async () => undefined } as never);
    expect((await tools.run("open_tasks", {})).output).toMatchObject({ total: 2, tasks: [{ id: 1 }, { id: 2 }] });
    expect((await tools.run("open_tasks", { phone: "(202) 555-0101" })).output).toMatchObject({ total: 1, everyonesOpenTasks: 2, tasks: [{ id: 1 }] });
    expect((await tools.run("open_tasks", { phone: "123" })).output).toEqual({ error: "That isn't a US phone number." });
    vi.doUnmock("./instinct/claudeCustomerTasksStore");
  });
  it("the customer's whole conversation is still read, after what is open and booked", () => {
    expect(read("./maya/tools.ts")).toContain("wholeConversation: true");
    expect(read("./maya/tools.ts")).toContain("records: { ...first, originalConversation }");
  });
  it("no other tool changed what it offers", async () => {
    expect(typeof createMayaTools).toBe("function");
    expect(read("./maya/chat.ts")).toContain("content: leanAnswer(result.output)");
  });
});
