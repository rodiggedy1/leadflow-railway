// AI cost Phase 2 (owner-approved 2026-12-31): combined tools and deterministic execution. Offline, invented data only.
//  - Lookups the AI asks for in one step run at the same time, answers in the order asked; anything else runs in order.
//  - A tool that does several things reports each action, as if each tool was called.
//  - resolve_card: runs the steps through the card's own runner, stops at the first that fails, finishes only when all worked.
//  - investigate_customer: the board's own lookups, by topic, in one call.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runMayaTurn, type MayaClient, type MayaToolResult } from "./maya/chat";
import { RUN_TOGETHER, READ_ONLY } from "./maya/tools";
import { RESOLVE_CARD, resolveCard, resolveCardTool, stepProblem } from "./maya/resolveCard";
import { DEFAULT_TOPICS, INVESTIGATE_CUSTOMER_TOOL, investigateCustomer } from "./maya/investigateCustomer";
import { FINISH_CARD_TOOL, RESOLVE_CARD_TOOL } from "./maya/followThrough";

const usage = { input_tokens: 1, output_tokens: 1 };
const calls = (...names: string[]) => ({ stop_reason: "tool_use", usage, content: names.map((name, index) => ({ type: "tool_use", id: `t${index}-${name}`, name, input: { n: index } })) });
const said = (text: string) => ({ stop_reason: "end_turn", usage, content: [{ type: "text", text }] });
function scripted(script: unknown[], sent: any[] = []): MayaClient {
  return { create: async (params: any) => { sent.push(JSON.parse(JSON.stringify(params))); const next = script.shift(); if (!next) throw new Error("no answer scripted"); return next as never; } };
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("lookups asked for together run together", () => {
  it("two lookups in one step both start before either finishes; the answers come back in the order asked", async () => {
    const log: string[] = [];
    const sent: any[] = [];
    const runTool = async (name: string): Promise<MayaToolResult> => {
      log.push(`start ${name}`);
      await wait(name === "read_customer" ? 30 : 5);
      log.push(`end ${name}`);
      return { output: { from: name } };
    };
    const result = await runMayaTurn({ client: scripted([calls("read_customer", "open_tasks"), said("Done.")], sent), model: "m", system: "S", tools: [],
      conversation: [{ role: "user", content: "Card" }], runTool, together: (name) => RUN_TOGETHER.has(name) });
    expect(result.ok).toBe(true);
    expect(log.slice(0, 2)).toEqual(["start read_customer", "start open_tasks"]);
    const answers = sent[1].messages.at(-1).content;
    expect(answers.map((block: any) => block.tool_use_id)).toEqual(["t0-read_customer", "t1-open_tasks"]);
    expect(answers[0].content).toContain("read_customer");
    expect(answers[1].content).toContain("open_tasks");
  });

  it("a step with anything that acts runs one after another, as before; so does every step without the setting", async () => {
    for (const [names, together] of [[["read_customer", "text_customer"], true], [["read_customer", "open_tasks"], false]] as const) {
      const log: string[] = [];
      const runTool = async (name: string): Promise<MayaToolResult> => { log.push(`start ${name}`); await wait(5); log.push(`end ${name}`); return { output: {} }; };
      await runMayaTurn({ client: scripted([calls(...names), said("Done.")]), model: "m", system: "S", tools: [], conversation: [{ role: "user", content: "Card" }], runTool,
        ...(together ? { together: (name: string) => RUN_TOGETHER.has(name) } : {}) });
      expect(log).toEqual([`start ${names[0]}`, `end ${names[0]}`, `start ${names[1]}`, `end ${names[1]}`]);
    }
  });

  it("only lookups run together, and not the ones that put something on the reply (a document, photos, a card, a report)", () => {
    for (const name of RUN_TOGETHER) expect(READ_ONLY).toContain(name);
    for (const name of ["attach_document", "attach_photos", "show_records", "show_report", "show_todays_jobs", "show_lead_pipeline", "show_follow_ups", "show_money_desk", "invoice_pdf"]) expect(RUN_TOGETHER.has(name), name).toBe(false);
    for (const name of ["text_customer", "change_booking", "call_person", "send_payment_link", "complete_task", "finish_card", RESOLVE_CARD]) expect(RUN_TOGETHER.has(name), name).toBe(false);
    for (const name of ["read_customer", "investigate_customer", "open_tasks", "booking_notes", "calls_list", "board_history"]) expect(RUN_TOGETHER.has(name), name).toBe(true);
  });

  it("a tool that did several things: every action is recorded, in order, as if each tool was called", async () => {
    const runTool = async (): Promise<MayaToolResult> => ({ output: { done: true }, actions: [{ tool: "change_booking", ok: true, summary: "Moved it" }, { tool: "finish_card", ok: true, summary: "Handled: moved it" }] });
    const result = await runMayaTurn({ client: scripted([calls(RESOLVE_CARD), said("Done.")]), model: "m", system: "S", tools: [], conversation: [{ role: "user", content: "Card" }], runTool });
    expect(result.actions.map((action) => [action.tool, action.ok, typeof action.at])).toEqual([["change_booking", true, "number"], ["finish_card", true, "number"]]);
  });
});

describe("resolve_card: the AI decides, code does the work", () => {
  const finish = { outcome: "handled", summary: "Moved it to Friday.", message: "Moved Dana Reyes to Friday." };
  const card = (answers: Record<string, MayaToolResult>, ran: string[] = []) => ({
    ran,
    run: async (name: string, input: Record<string, unknown>): Promise<MayaToolResult> => { ran.push(`${name}:${JSON.stringify(input)}`); return answers[name] ?? { output: { ok: true } }; },
    tools: new Set(["read_customer", "change_booking", "text_customer", "add_note"]),
  });

  it("every step worked: each runs in order with its own input, then the card is finished with the same fields", async () => {
    const shown: string[] = [];
    const c = card({ change_booking: { output: { outcome: "resolved" }, action: { tool: "change_booking", ok: true, summary: "Moved Dana Reyes to Friday" } },
      finish_card: { output: { saved: true }, action: { tool: "finish_card", ok: true, summary: "Handled: Moved it to Friday." } } });
    const result = await resolveCard({ steps: [{ tool: "change_booking", input: { phone: "+13025550101", date: "2027-01-08" } }, { tool: "add_note", input: { text: "Prefers mornings" } }], finish },
      { run: c.run, tools: c.tools, onStep: (name) => shown.push(name) });
    expect(c.ran).toEqual(['change_booking:{"phone":"+13025550101","date":"2027-01-08"}', 'add_note:{"text":"Prefers mornings"}', `finish_card:${JSON.stringify(finish)}`]);
    expect(shown).toEqual(["change_booking", "add_note"]);
    expect(result.actions?.map((action) => action.tool)).toEqual(["change_booking", "finish_card"]);
    expect(result.output).toMatchObject({ finished: { saved: true } });
    expect(result.output).not.toHaveProperty("error");
  });

  it("a step fails: nothing after it runs, the card is not finished, and the AI gets done / failed / not run to decide", async () => {
    const c = card({ change_booking: { output: { outcome: "needs_staff", remaining: ["The team is off that day"] }, action: { tool: "change_booking", ok: false, summary: "Not changed: the team is off that day" } } });
    const result = await resolveCard({ steps: [{ tool: "read_customer", input: { phone: "+13025550101" } }, { tool: "change_booking", input: {} }, { tool: "text_customer", input: { text: "Moved!" } }], finish },
      { run: c.run, tools: c.tools });
    expect(c.ran.map((entry) => entry.split(":")[0])).toEqual(["read_customer", "change_booking"]);
    expect(result.output).toMatchObject({ error: expect.stringContaining("Step 2 (change_booking) didn't work: Not changed: the team is off that day"),
      done: [{ step: 1, tool: "read_customer" }], failed: { step: 2, tool: "change_booking" }, notRun: [{ step: 3, tool: "text_customer" }] });
    expect(result.actions).toEqual([expect.objectContaining({ tool: "change_booking", ok: false })]);
  });

  it("a refusal from the card's own checks counts as a failed step (an error answer)", async () => {
    const c = card({ text_customer: { output: { error: "Not sent again: someone just sent this from the card's button." } } });
    const result = await resolveCard({ steps: [{ tool: "text_customer", input: { text: "Hi" } }], finish }, { run: c.run, tools: c.tools });
    expect(result.output).toMatchObject({ error: expect.stringContaining("Not sent again") });
    expect(c.ran.some((entry) => entry.startsWith("finish_card"))).toBe(false);
  });

  it("only this card's tools: finish_card, resolve_card itself or another tool's name is refused, and runs nothing", async () => {
    for (const tool of ["finish_card", RESOLVE_CARD, "charge_card", ""]) {
      const c = card({});
      const result = await resolveCard({ steps: [{ tool, input: {} }], finish }, { run: c.run, tools: c.tools });
      expect(result.output, tool).toHaveProperty("error");
      expect(c.ran, tool).toEqual([]);
    }
  });

  it("without how the card ends, nothing is done", async () => {
    const c = card({});
    expect((await resolveCard({ steps: [{ tool: "add_note", input: {} }] }, { run: c.run, tools: c.tools })).output).toMatchObject({ error: expect.stringContaining("finish is needed") });
    expect(c.ran).toEqual([]);
  });

  it("no steps: the same as finish_card", async () => {
    const c = card({ finish_card: { output: { saved: true }, action: { tool: "finish_card", ok: true, summary: "Handled: nothing to do" } } });
    await resolveCard({ steps: [], finish }, { run: c.run, tools: c.tools });
    expect(c.ran).toEqual([`finish_card:${JSON.stringify(finish)}`]);
  });

  it("a step that failed is one with an error or an action that says it failed; left for staff (ok) is not a failure", () => {
    expect(stepProblem({ output: { error: "x" } })).toBe("x");
    expect(stepProblem({ output: {}, action: { tool: "change_booking", ok: false, summary: "Not changed" } })).toBe("Not changed");
    expect(stepProblem({ output: { outcome: "off" }, action: { tool: "change_booking", ok: true, summary: "Left for staff to confirm" } })).toBeNull();
  });

  it("the tool takes finish_card's own fields for how the card ends, and the card's notes offer it next to finish_card", () => {
    const schema = RESOLVE_CARD_TOOL.input_schema as any;
    expect(RESOLVE_CARD_TOOL.name).toBe(RESOLVE_CARD);
    expect(schema.required).toEqual(["steps", "finish"]);
    expect(schema.properties.finish.properties).toEqual((FINISH_CARD_TOOL.input_schema as any).properties);
    expect(schema.properties.finish.required).toEqual(["outcome", "summary"]);
    expect(resolveCardTool(FINISH_CARD_TOOL).description).toContain("exactly as if you called that tool");
    const source = readFileSync("server/maya/followThrough.ts", "utf8");
    // Owner-approved 2027-01-01 ("Make resolve_card the preferred execution path"): both card notes lead with it.
    expect(source).toContain("resolve_card is the way to do it");
    expect(source.match(/WHEN YOU'RE DONE: \$\{FINISH_HOW\}/g)?.length).toBe(2);
  });
});

describe("investigate_customer: one lookup, every topic", () => {
  const phone = "+13025550101";
  const fake = () => {
    const asked: Array<[string, Record<string, unknown>]> = [];
    const run = async (name: string, input: Record<string, unknown>): Promise<MayaToolResult> => {
      asked.push([name, input]);
      if (name === "read_customer") return { output: { customerName: "Dana Reyes", records: { bookings: ["Invented booking"] } } };
      if (name === "calls_list") return { output: { error: "The call list is down (invented)." } };
      return { output: { from: name } };
    };
    return { asked, run };
  };

  it("left out: records, tasks, notes, calls and board history, each by the board's own lookup; board history searches by name", async () => {
    const { asked, run } = fake();
    const result = await investigateCustomer({ phone, since: "2026-12-01" }, run);
    expect(asked).toEqual(expect.arrayContaining([
      ["read_customer", { phone, since: "2026-12-01" }], ["open_tasks", { phone }], ["booking_notes", { phone }], ["calls_list", { phone, from: "2026-12-01" }],
      ["board_history", { query: `Dana Reyes ${phone}`, from: "2026-12-01" }]]));
    expect(asked).toHaveLength(DEFAULT_TOPICS.length);
    expect(Object.keys(result.output as object)).toEqual(["phone", "customerName", "since", ...DEFAULT_TOPICS]);
    // One lookup that failed stays in its own topic; the rest still come back, and the whole answer isn't an error.
    expect(result.output).toMatchObject({ calls: { error: "The call list is down (invented)." }, notes: { from: "booking_notes" } });
    expect(result.output).not.toHaveProperty("error");
  });

  it("topics asked for: only those (records too when one searches by name)", async () => {
    const { asked, run } = fake();
    const result = await investigateCustomer({ phone, topics: ["emails", "invoices"] }, run);
    expect(asked.map(([name]) => name).sort()).toEqual(["emails_list", "invoices_list", "read_customer"]);
    expect(asked).toEqual(expect.arrayContaining([["emails_list", { search: "Dana Reyes" }], ["invoices_list", { search: phone }]]));
    expect(Object.keys(result.output as object)).toEqual(["phone", "customerName", "records", "invoices", "emails"]);
  });

  it("a bad phone, date or topic: said plainly, nothing is looked up", async () => {
    for (const input of [{}, { phone, since: "Dec 1" }, { phone, topics: ["gossip"] }]) {
      const { asked, run } = fake();
      expect((await investigateCustomer(input, run)).output).toHaveProperty("error");
      expect(asked).toEqual([]);
    }
  });

  it("is a lookup everywhere: read-only, run together with other lookups, and on every board's tool list", () => {
    expect(READ_ONLY).toContain("investigate_customer");
    expect(INVESTIGATE_CUSTOMER_TOOL.input_schema).toMatchObject({ required: ["phone"] });
    const tools = readFileSync("server/maya/tools.ts", "utf8");
    expect(tools).toContain("...PAGE_READER_TOOLS, INVESTIGATE_CUSTOMER_TOOL,");
    expect(tools).toContain('case "investigate_customer": return investigateCustomer(input, wrapped);');
  });
});

describe("nothing else in the tool loop changed", () => {
  it("each action is still stamped with its time; the size limit and the step limit are unchanged", () => {
    const chat = readFileSync("server/maya/chat.ts", "utf8");
    expect(chat).toContain("if (result.action) actions.push({ ...result.action, at: Date.now() });");
    expect(chat).toContain("Step limit reached (${maxSteps} steps for one request). Tell the team what you did and what is still left.");
  });
});
