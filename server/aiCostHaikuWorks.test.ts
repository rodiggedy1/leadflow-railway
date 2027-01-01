// "Haiku works, Sonnet handles complexity" (owner-approved 2027-01-01) for new cards, card reassessments and board answers.
// Offline: the AI is a scripted fake client; no key, model call, SMS or database. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { AI_FUNCTIONS, AI_MODEL_CHOICE_LABELS, defaultAiModelChoices, modelIdOf, readAiModelChoices } from "../shared/aiModels";
import { aiUsageStepValues, setAiUsageWriterForTests, type AiUsageStep } from "./aiUsage";
import {
  ALREADY_DONE, HAND_OVER_TOOL, HAND_OVER_TOOL_NAME, callKey, chosenModel, continuedConversation, handedOverNote, pickRouting, runMayaTurn, type MayaClient,
} from "./maya/chat";
import { sonnetFirst } from "./maya/followThrough";
import { SAME_CHECK_MS, sameCheckJustDone } from "./maya/cardDuty";
import { LOOK_FIRST_READ } from "./maya/cardAdmin";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const HAIKU = "claude-haiku-5-5", SONNET = "claude-sonnet-5-6";

const toolUse = (...calls: Array<[string, Record<string, unknown>?]>) => ({ stop_reason: "tool_use",
  content: calls.map(([name, input], i) => ({ type: "tool_use", id: `t-${name}-${i}-${Math.random()}`, name, input: input ?? {} })) });
const said = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
function scripted(answers: Array<Record<string, unknown> | Error>) {
  const requests: any[] = [];
  const client: MayaClient = { create: vi.fn(async (params: any) => {
    requests.push(JSON.parse(JSON.stringify(params)));
    const next = answers.shift();
    if (!next) throw new Error("no answer scripted");
    if (next instanceof Error) throw next;
    return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
  }) };
  return { client, requests, models: () => requests.map((request) => request.model) };
}
const tools = ["read_customer", "reschedule_visit", "text_customer", "finish_card"].map((name) => ({ name, description: name, input_schema: { type: "object" as const, properties: {} } }));
const conversation = [{ role: "user" as const, content: "Casey Lark asked to move Friday's cleaning to Monday." }];
const lookups = (name: string) => name === "read_customer";
const works = { escalateTo: SONNET, works: true };

describe("Settings: the new choice for the three jobs", () => {
  it("new cards, card reassessments and board answers each offer it, start on it, and can each go back to Sonnet 5.6 alone", () => {
    expect(AI_MODEL_CHOICE_LABELS.haiku_works).toBe("Haiku works, Sonnet for hard cases");
    for (const key of ["card_work", "card_recheck", "board_answer"]) {
      const fn = AI_FUNCTIONS.find((one) => one.key === key)!;
      expect(fn.defaultChoice).toBe("haiku_works");
      expect(fn.choices).toContain("haiku_works");
      expect(fn.choices).toContain("sonnet");
    }
    // Every other job keeps its choices and default.
    for (const fn of AI_FUNCTIONS.filter((one) => !["card_work", "card_recheck", "board_answer"].includes(one.key))) expect(fn.choices).not.toContain("haiku_works");
    expect(modelIdOf("haiku_works")).toBe(HAIKU);
    // Each job is chosen on its own: one back on Sonnet leaves the others as they were.
    const saved = readAiModelChoices(JSON.stringify({ ...defaultAiModelChoices(), card_work: "sonnet" }));
    expect(saved.card_work).toBe("sonnet");
    expect(saved.card_recheck).toBe("haiku_works");
    expect(saved.board_answer).toBe("haiku_works");
    expect(read("./settingsRouter.ts")).toContain('"haiku_works"');
  });

  it("chosenModel and pickRouting: Haiku with the hand-over tool and Sonnet 5.6 behind it; Sonnet alone when chosen", async () => {
    const pick = await chosenModel({ model: "x", models: async () => "haiku_works" }, "card_work");
    expect(pick).toEqual({ model: HAIKU, check: false, works: true, escalateTo: SONNET });
    const routing = pickRouting(pick, lookups);
    expect(routing).toMatchObject({ escalateTo: SONNET, handToSonnet: true });
    expect(routing.notGuarded!("read_customer")).toBe(true);
    expect(routing.notGuarded!("reschedule_visit")).toBe(false);
    const sonnet = await chosenModel({ model: "x", models: async () => "sonnet" }, "card_work");
    expect(sonnet).toEqual({ model: SONNET, check: false, works: false });
    expect(pickRouting(sonnet, lookups)).toEqual({});
  });
});

describe("Haiku works from start to finish; Sonnet carries on only for the hard cases", () => {
  beforeEach(() => { vi.spyOn(console, "info").mockImplementation(() => undefined); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); setAiUsageWriterForTests(null); });

  it("routine work (a reschedule) is done by Haiku alone, with every tool: no Sonnet call", async () => {
    const { client, requests, models } = scripted([toolUse(["reschedule_visit", { to: "Monday" }]), said("Moved to Monday.")]);
    const ran: string[] = [];
    const result = await runMayaTurn({ client, model: HAIKU, ...pickRouting(works, lookups), system: "You are Maya.", tools, conversation,
      runTool: async (name) => { ran.push(name); return { output: { ok: true }, action: { tool: name, ok: true, summary: "Moved" } }; } });
    expect(result).toMatchObject({ ok: true, text: "Moved to Monday." });
    expect(models()).toEqual([HAIKU, HAIKU]);
    expect(ran).toEqual(["reschedule_visit"]);
    // Haiku has all its usual tools plus the hand-over.
    expect(requests[0].tools.map((tool: { name: string }) => tool.name)).toEqual([...tools.map((tool) => tool.name), HAND_OVER_TOOL_NAME]);
  });

  it("Haiku hands over: what it asked for in that step never runs; Sonnet carries on from where it got to, with what it read", async () => {
    const { client, requests, models } = scripted([
      toolUse(["read_customer", { phone: "+13025550101" }]),
      toolUse(["text_customer", { text: "Haiku's text" }], [HAND_OVER_TOOL_NAME, { reason: "the customer and the card disagree" }]),
      toolUse(["text_customer", { text: "Sonnet's text" }]),
      said("Done on Sonnet."),
    ]);
    const ran: string[] = [];
    const result = await runMayaTurn({ client, model: HAIKU, ...pickRouting(works, lookups), system: "You are Maya.", tools, conversation,
      runTool: async (name, input) => { ran.push(`${name}${input.text ? `: ${String(input.text)}` : ""}`); return name === "read_customer" ? { output: { records: "Invented records ".repeat(40) } } : { output: { ok: true } }; } });
    expect(result).toMatchObject({ ok: true, text: "Done on Sonnet." });
    expect(models()).toEqual([HAIKU, HAIKU, SONNET, SONNET]);
    expect(ran).toEqual(["read_customer", "text_customer: Sonnet's text"]);
    // Sonnet starts from Haiku's conversation (its lookup and the answer), not from the start, and is told why.
    const sonnetFirstCall = requests[2];
    expect(sonnetFirstCall.messages).toHaveLength(3);
    expect(JSON.stringify(sonnetFirstCall.messages[1])).toContain("read_customer");
    expect(JSON.stringify(sonnetFirstCall.messages[2])).toContain("the customer and the card disagree");
    expect(JSON.stringify(sonnetFirstCall.messages)).not.toContain("Haiku's text");
    // Sonnet doesn't get the hand-over tool.
    expect(sonnetFirstCall.tools.map((tool: { name: string }) => tool.name)).not.toContain(HAND_OVER_TOOL_NAME);
  });

  it("an action that worked is never done again when Sonnet carries on; a lookup may be", async () => {
    const { client, models } = scripted([
      toolUse(["reschedule_visit", { to: "Monday" }]),
      Object.assign(new Error("bad request"), { status: 400 }),
      toolUse(["reschedule_visit", { to: "Monday" }], ["read_customer", {}]),
      said("Moved, and told the team."),
    ]);
    const ran: string[] = [];
    const result = await runMayaTurn({ client, model: HAIKU, ...pickRouting(works, lookups), system: "You are Maya.", tools, conversation, retryWaitMs: 0,
      runTool: async (name) => { ran.push(name); return { output: { ok: true }, action: { tool: name, ok: true, summary: "Moved" } }; } });
    expect(result.ok).toBe(true);
    expect(models()).toEqual([HAIKU, HAIKU, SONNET, SONNET]);
    expect(ran).toEqual(["reschedule_visit", "read_customer"]);
    expect(ALREADY_DONE).toContain("isn't done twice");
  });

  it("each session's usage is recorded, the Sonnet one with a route row: why it went to Sonnet and whether Haiku had acted", async () => {
    const saved: Array<{ model: string; steps: readonly AiUsageStep[] }> = [];
    setAiUsageWriterForTests(async (entry, steps) => { saved.push({ model: entry.model, steps: steps ?? [] }); });
    const { client } = scripted([toolUse(["reschedule_visit", { to: "Monday" }]), toolUse([HAND_OVER_TOOL_NAME, { reason: "a fee question" }]), said("Done.")]);
    await runMayaTurn({ client, model: HAIKU, ...pickRouting(works, lookups), usageTag: { source: "card", kind: "new:reschedule", agent: "Maya", refId: 7 },
      system: "You are Maya.", tools, conversation, runTool: async () => ({ output: { ok: true }, action: { tool: "reschedule_visit", ok: true, summary: "Moved" } }) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(saved.map((one) => one.model)).toEqual([HAIKU, SONNET]);
    const route = saved[1]!.steps.find((step) => step.type === "route")!;
    expect(route).toMatchObject({ model: SONNET, toolName: "asked", stopReason: "acted" });
    expect(saved[0]!.steps.some((step) => step.type === "route")).toBe(false);
  });

  it("Sonnet from the start (sensitive or resumed work) is recorded as such", async () => {
    const saved: Array<{ model: string; steps: readonly AiUsageStep[] }> = [];
    setAiUsageWriterForTests(async (entry, steps) => { saved.push({ model: entry.model, steps: steps ?? [] }); });
    const { client } = scripted([said("Done.")]);
    await runMayaTurn({ client, model: SONNET, routed: "sensitive", usageTag: { source: "card", kind: "new:payment_recovery" }, system: "You are Maya.", tools, conversation,
      runTool: async () => ({ output: { ok: true } }) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(saved[0]!.steps[0]).toMatchObject({ type: "route", model: SONNET, toolName: "sensitive", stopReason: "clean" });
  });

  it("the hand-over note and the carried-on conversation", () => {
    expect(handedOverNote({ asked: true, reason: "two dates" })).toContain("handed it to you (two dates)");
    expect(handedOverNote({ asked: false, reason: "AI call failed" })).toContain("couldn't finish it (it stopped: AI call failed)");
    const carried = continuedConversation([{ role: "user", content: "Start" }], "NOTE");
    expect(carried).toEqual([{ role: "user", content: [{ type: "text", text: "Start" }, { type: "text", text: "NOTE" }] }]);
    expect(callKey("reschedule_visit", { b: 1, a: 2 })).toBe(callKey("reschedule_visit", { a: 2, b: 1 }));
    expect(HAND_OVER_TOOL.description).toContain("Routine work is yours to do from start to finish");
  });
});

describe("resolve_card first; acting and finishing in one call", () => {
  beforeEach(() => { vi.spyOn(console, "info").mockImplementation(() => undefined); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => vi.restoreAllMocks());
  const finishedMessage = (names: readonly string[], allWorked: boolean) => (names[names.length - 1] === "finish_card" && (names.length === 1 || allWorked) ? "Finished." : null);

  it("a reschedule and finish_card in the same call: one AI call when the reschedule worked", async () => {
    const { client, models } = scripted([toolUse(["reschedule_visit", { to: "Monday" }], ["finish_card", { outcome: "handled" }])]);
    const ran: string[] = [];
    const result = await runMayaTurn({ client, model: HAIKU, system: "s", tools, conversation, finishedMessage, finishing: (name) => name === "finish_card",
      runTool: async (name) => { ran.push(name); return { output: { ok: true } }; } });
    expect(result).toMatchObject({ ok: true, text: "Finished." });
    expect(models()).toHaveLength(1);
    expect(ran).toEqual(["reschedule_visit", "finish_card"]);
  });

  it("when the action before it didn't work, finish_card isn't run and the AI decides what to do", async () => {
    const { client, requests } = scripted([toolUse(["reschedule_visit", { to: "Monday" }], ["finish_card", { outcome: "handled" }]), said("The day is full; I asked the team.")]);
    const ran: string[] = [];
    const result = await runMayaTurn({ client, model: HAIKU, system: "s", tools, conversation, finishedMessage, finishing: (name) => name === "finish_card",
      runTool: async (name) => { ran.push(name); return { output: { error: "That day is full (invented)." } }; } });
    expect(ran).toEqual(["reschedule_visit"]);
    expect(result).toMatchObject({ ok: true, text: "The day is full; I asked the team." });
    expect(JSON.stringify(requests[1].messages)).toContain("Not finished: reschedule_visit didn't work just before this");
  });

  it("the card notes lead with resolve_card, allow finishing in the same call, and say the preloaded records are current", () => {
    const source = read("./maya/followThrough.ts");
    expect(source).toContain("resolve_card is the way to do it");
    expect(source).toContain("put finish_card last in the same call: it counts only when everything before it worked");
    expect(source).not.toContain("call finish_card, by itself");
    expect(read("./maya/handoffs.ts")).not.toContain("call finish_card, by itself");
    // owner-2027-01-01: the preloaded records are current; the rest of the file is one read away when the work needs it.
    expect(LOOK_FIRST_READ).toContain("they are current: don't read the same again");
    expect(LOOK_FIRST_READ).toContain("nothing in the customer's file is off limits");
  });
});

describe("Sonnet from the start only for sensitive or resumed work", () => {
  const none = async () => new Map<string, string>();
  const card = (quickAction: string, items: Array<{ id: string; title: string; completedBy?: string }> = []) => ({ quickAction, cardStatus: "open", metadata: JSON.stringify({ task: { items } }) });
  it("routine cards stay on Haiku; payments, money steps, open conflict/fee/money flags and resumed work go to Sonnet", async () => {
    expect(await sonnetFirst(card("reschedule"), false, none)).toBeNull();
    expect(await sonnetFirst(card("skip"), false, none)).toBeNull();
    expect(await sonnetFirst(card("reschedule"), true, none)).toBe("resumed");
    expect(await sonnetFirst(card("payment_recovery"), false, none)).toBe("sensitive");
    expect(await sonnetFirst(card("reschedule"), false, async () => new Map([["flag-fee-12", "x"]]))).toBe("sensitive");
    expect(await sonnetFirst(card("reschedule"), false, async () => new Map([["flag-conflict-3", "x"]]))).toBe("sensitive");
    expect(await sonnetFirst(card("reschedule"), false, async () => new Map([["flag-gap-3", "x"]]))).toBeNull();
    expect(await sonnetFirst(card("reschedule"), false, async () => { throw new Error("x"); })).toBeNull();
  });
});

describe("Phase 4: no AI when code can tell nothing needs doing", () => {
  const look = (at: number, check: string, extra: Record<string, unknown> = {}) => ({ id: at, cardId: 1, authorName: "Maya", authorRole: "agent", body: "Checked.", at,
    metadata: JSON.stringify({ agentFollowThrough: { state: "handled", look: { seen: at, afterId: 0, from: "timer", reminder: true, check }, ...extra } }) });
  const person = (at: number) => ({ id: at, cardId: 1, authorName: "Jo Park", authorRole: "user", body: "Any news?", at, metadata: null });
  const now = 10_000_000;

  it("the same reminder check just done, with nobody writing since: skipped (no AI)", () => {
    expect(sameCheckJustDone([look(now - 60_000, "Did Casey reply?")], "Maya", "Did Casey reply?", now)).toBe(now - 60_000);
  });
  it("looked at as usual otherwise: another check, someone wrote since, too long ago, another teammate, or the last try failed", () => {
    expect(sameCheckJustDone([look(now - 60_000, "Did Casey reply?")], "Maya", "Is the team confirmed?", now)).toBeNull();
    expect(sameCheckJustDone([look(now - 60_000, "Did Casey reply?"), person(now - 30_000)], "Maya", "Did Casey reply?", now)).toBeNull();
    expect(sameCheckJustDone([look(now - SAME_CHECK_MS - 1, "Did Casey reply?")], "Maya", "Did Casey reply?", now)).toBeNull();
    expect(sameCheckJustDone([look(now - 60_000, "Did Casey reply?")], "Grant", "Did Casey reply?", now)).toBeNull();
    expect(sameCheckJustDone([look(now - 60_000, "Did Casey reply?", { state: "failed" })], "Maya", "Did Casey reply?", now)).toBeNull();
    expect(sameCheckJustDone([], "Maya", "Did Casey reply?", now)).toBeNull();
    expect(sameCheckJustDone([look(now - 60_000, "")], "Maya", "", now)).toBeNull();
  });
  it("wired in: a reminder a person asked for is always looked at; the customer writing is checked; the check text is saved", () => {
    const source = read("./maya/followThrough.ts");
    expect(source).toContain("if (!input.reminder.person && await sameCheckNoAi(");
    expect(source).toContain("customerWroteSince(db, card, at, now)");
    expect(source).toContain("reminder: true, check: look.reminder.check.slice(0, 300)");
    expect(source).toContain('model: "code", ok: true, aiCalls: 0');
  });
});

describe("measurement", () => {
  it("route and skip rows keep the model and the why; tool rows unchanged", () => {
    const route = aiUsageStepValues({ type: "route", step: 0, atMs: 1, ok: true, durationMs: 0, model: SONNET, toolName: "asked", stopReason: "acted" });
    expect(route.slice(0, 5)).toEqual([1, 0, "route", SONNET, "asked"]);
    expect(route).toContain("acted");
    const skip = aiUsageStepValues({ type: "skip", step: 0, atMs: 2, ok: true, durationMs: 0, model: "code", toolName: "same_check" });
    expect(skip.slice(0, 5)).toEqual([2, 0, "skip", "code", "same_check"]);
    const tool = aiUsageStepValues({ type: "tool", step: 1, atMs: 3, ok: true, durationMs: 5, toolName: "read_customer", resultChars: 10 });
    expect(tool.slice(0, 5)).toEqual([3, 1, "tool", null, "read_customer"]);
  });
  it("the cost query reports escalation, corrections, calls per piece of work, spend by model and code skips", () => {
    const sql = readFileSync(new URL("../docs/claude/ai-cost/cost-by-kind.sql", import.meta.url), "utf8");
    for (const part of ["'9 routing'", "'9b escalation'", "'9c calls per work'", "'9d spend by model'", "'9e no AI (code)'", "haiku_long"]) expect(sql).toContain(part);
  });
});
