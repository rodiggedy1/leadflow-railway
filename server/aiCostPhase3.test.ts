// AI cost Phase 3 (owner-approved 2026-12-31): a model per AI job, chosen in Settings. Offline: the AI is faked (the
// official SDK with a fake fetch, or a scripted client); no key, model call, SMS or database. Invented data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  AI_FUNCTIONS, AI_MODEL_IDS, AI_MODEL_PRICES, ESCALATION_MODEL, HAIKU_LONG_PROMPT_TOKENS, defaultAiModelChoices, modelIdOf, readAiModelChoices,
} from "../shared/aiModels";
import { AI_MODEL_CACHE_MS, AI_MODEL_SETTING, aiModelChoices, clearAiModelCache, modelFor, modelForKind, setAiModelReader } from "./aiModels";
import { ManagedAgentDemoError, runInitialLeadDraft } from "./instinct/claudeAgentClient";
import { chosenModel, runMayaTurn, type MayaClient } from "./maya/chat";
import { onlyChecking } from "./maya/followThrough";
import { salesAgentModel, SALES_AGENT_MODEL_SETTING } from "./instinct/salesAgent/live";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe("the jobs and their defaults", () => {
  it("Sonnet 5.6 for everything that decides, acts or writes to people; new cards, rechecks and board answers: Haiku works, Sonnet for hard cases (2027-01-01)", () => {
    const byDefault = Object.fromEntries(AI_FUNCTIONS.map((fn) => [fn.key, fn.defaultChoice]));
    expect(byDefault).toEqual({
      customer_reply: "sonnet", first_reply: "sonnet", email_reply: "sonnet", call_summary: "sonnet", cleaner_notice: "sonnet", follow_up: "sonnet",
      emergency: "sonnet", money_desk: "sonnet", staff_draft: "sonnet", board_answer: "haiku_works", card_work: "haiku_works", card_recheck: "haiku_works",
      morning: "sonnet", translation: "haiku", card_introduction: "haiku", complaint_check: "haiku", confirmation_reply: "haiku", board_sorting: "haiku",
      weekly_review: "sonnet",
    });
    // Every job can go back to Sonnet 5.6 in Settings.
    for (const fn of AI_FUNCTIONS) expect(fn.choices).toContain("sonnet");
    // Coming back to a card never runs on Haiku alone: Sonnet acts.
    expect(AI_FUNCTIONS.find((fn) => fn.key === "card_recheck")!.choices).not.toContain("haiku");
  });

  it("the model ids and the verified prices (per million tokens, Haiku's over-100K price included)", () => {
    expect(AI_MODEL_IDS).toEqual({ sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-5-5", opus: "claude-opus-5-6" });
    expect(ESCALATION_MODEL).toBe("claude-sonnet-5-6");
    expect(modelIdOf("haiku_check")).toBe("claude-haiku-5-5");
    expect(AI_MODEL_PRICES.sonnet).toEqual({ input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 });
    expect(AI_MODEL_PRICES.haiku).toEqual({ input: 0.1, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01, output: 0.5 });
    expect(AI_MODEL_PRICES.haikuLongPrompt).toEqual({ input: 0.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05, output: 2.5 });
    expect(AI_MODEL_PRICES.opus).toEqual({ input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 });
    expect(HAIKU_LONG_PROMPT_TOKENS).toBe(100_000);
  });

  it("the saved row is read leniently: anything missing, unknown or not allowed is the default", () => {
    expect(readAiModelChoices("")).toEqual(defaultAiModelChoices());
    expect(readAiModelChoices("not json")).toEqual(defaultAiModelChoices());
    expect(readAiModelChoices("[1,2]")).toEqual(defaultAiModelChoices());
    const read = readAiModelChoices(JSON.stringify({ customer_reply: "haiku", card_recheck: "haiku", translation: "sonnet", made_up: "opus", board_answer: "gpt" }));
    expect(read.customer_reply).toBe("haiku");
    expect(read.card_recheck).toBe("haiku_works");
    expect(read.translation).toBe("sonnet");
    expect(read.board_answer).toBe("haiku_works");
    expect(Object.keys(read)).not.toContain("made_up");
  });
});

describe("reading Settings → AI models", () => {
  afterEach(() => setAiModelReader(null));

  it("the saved choice, kept for 30 seconds; saving clears it at once", async () => {
    let saved = JSON.stringify({ translation: "sonnet" });
    const reader = vi.fn(async (key: string) => { expect(key).toBe(AI_MODEL_SETTING); return saved; });
    setAiModelReader(reader);
    expect(await modelFor("translation")).toBe("claude-sonnet-5-6");
    saved = JSON.stringify({ translation: "haiku" });
    expect(await modelFor("translation")).toBe("claude-sonnet-5-6");
    expect(reader).toHaveBeenCalledTimes(1);
    expect(AI_MODEL_CACHE_MS).toBe(30_000);
    clearAiModelCache();
    expect(await modelFor("translation")).toBe("claude-haiku-5-5");
  });

  it("if the row can't be read, every job uses its default; Instinct labels that aren't a job run on Sonnet 5.6", async () => {
    setAiModelReader(async () => { throw new Error("database down"); });
    expect(await aiModelChoices()).toEqual(defaultAiModelChoices());
    expect(await modelForKind(undefined)).toBe("claude-sonnet-5-6");
    expect(await modelForKind("customer_reply")).toBe("claude-sonnet-5-6");
    expect(await modelForKind("translation")).toBe("claude-haiku-5-5");
    expect(await modelForKind("something_else")).toBe("claude-sonnet-5-6");
  });

  it("the AI salesperson keeps its own setting, untouched (Sonnet 5.6 or Opus 5.6)", async () => {
    expect(SALES_AGENT_MODEL_SETTING).toBe("instinctSalesAgentModel");
    expect(await salesAgentModel(async () => "sonnet")).toBe("claude-sonnet-5-6");
    expect(await salesAgentModel(async () => "opus")).toBe("claude-opus-5-6");
    expect(AI_FUNCTIONS.map((fn) => fn.key)).not.toContain("salesperson");
  });
});

// ── Instinct's direct requests ───────────────────────────────────────────────────────────────────────────────────────
type Obj = Record<string, any>;
function message(patch: Obj = {}): Obj {
  return { id: "msg_SyntheticOnly01", type: "message", role: "assistant", model: "claude-sonnet-5-6",
    content: [{ type: "text", text: '{"replyText":"Synthetic reply only"}' }], stop_reason: "end_turn", stop_sequence: null, stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } }, ...patch };
}
function fakeNetwork(responses: Array<{ status: number; body: Obj }>) {
  const models: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    models.push(JSON.parse(String(init?.body)).model);
    const next = responses.shift();
    if (!next) throw new Error("UNEXPECTED_EXTRA_REQUEST");
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json", "request-id": "req_synthetic" } });
  }));
  return models;
}
const draft = (usageKind?: string, signal?: AbortSignal) => runInitialLeadDraft({ systemPrompt: "SYNTHETIC INSTRUCTIONS", userPrompt: "Synthetic customer text", ...(usageKind ? { usageKind } : {}), ...(signal ? { signal } : {}) });

describe("Instinct: the chosen model, and Sonnet 5.6 when a cheaper one can't finish", () => {
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "mocked-transport-key-not-a-credential");
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setAiModelReader(async () => "");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setAiModelReader(null); });

  it("customer replies stay on Sonnet 5.6; translations go to Haiku 5.5 (the defaults)", async () => {
    const models = fakeNetwork([{ status: 200, body: message() }, { status: 200, body: message({ model: "claude-haiku-5-5" }) }]);
    await draft();
    await draft("translation");
    expect(models).toEqual(["claude-sonnet-5-6", "claude-haiku-5-5"]);
  });

  it("a Settings change applies from the next request, without a redeploy", async () => {
    setAiModelReader(async () => JSON.stringify({ customer_reply: "opus" }));
    const models = fakeNetwork([{ status: 200, body: message({ model: "claude-opus-5-6" }) }]);
    await draft("customer_reply");
    expect(models).toEqual(["claude-opus-5-6"]);
  });

  it("Haiku refuses, is cut off or errors: the same request once on Sonnet 5.6, whose answer is used", async () => {
    for (const failed of [{ status: 200, body: message({ stop_reason: "refusal", content: [] }) }, { status: 200, body: message({ stop_reason: "max_tokens" }) },
      { status: 529, body: { type: "error", error: { type: "overloaded_error", message: "x" } } }, { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "x" } } }]) {
      const models = fakeNetwork([failed, { status: 200, body: message() }]);
      const result = await draft("translation");
      expect(models).toEqual(["claude-haiku-5-5", "claude-sonnet-5-6"]);
      expect(result.finalSmsText).toContain("Synthetic reply only");
    }
  });

  it("Sonnet's own failure isn't tried again (as before), and a cancelled request is never handed over", async () => {
    let models = fakeNetwork([{ status: 200, body: message({ stop_reason: "refusal", content: [] }) }]);
    await expect(draft("customer_reply")).rejects.toBeInstanceOf(ManagedAgentDemoError);
    expect(models).toEqual(["claude-sonnet-5-6"]);
    const controller = new AbortController();
    controller.abort();
    models = fakeNetwork([]);
    await expect(draft("translation", controller.signal)).rejects.toMatchObject({ code: "CANCELLED" });
    expect(models).toEqual([]);
  });
});

// ── The board teammates' AI loop ─────────────────────────────────────────────────────────────────────────────────────
const toolUse = (name: string, input: Record<string, unknown> = {}) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random()}`, name, input }] });
const said = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
function scripted(answers: Array<Record<string, unknown> | Error>) {
  const models: string[] = [];
  const client: MayaClient = { create: vi.fn(async (params: any) => {
    models.push(params.model);
    const next = answers.shift();
    if (!next) throw new Error("no answer scripted");
    if (next instanceof Error) throw next;
    return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
  }) };
  return { client, models };
}
const tools = ["read_customer", "text_customer", "finish_card"].map((name) => ({ name, description: name, input_schema: { type: "object" as const, properties: {} } }));
const conversation = [{ role: "user" as const, content: "Look at this card again." }];

describe("teammates: hand-over to Sonnet 5.6", () => {
  beforeEach(() => { vi.spyOn(console, "info").mockImplementation(() => undefined); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => vi.restoreAllMocks());

  it("a cheaper model that fails after only lookups: Sonnet 5.6 starts the request again and its answer is used", async () => {
    const { client, models } = scripted([toolUse("read_customer"), Object.assign(new Error("bad request"), { status: 400 }), said("Done on Sonnet.")]);
    const ran: string[] = [];
    const result = await runMayaTurn({ client, model: "claude-haiku-5-5", escalateTo: "claude-sonnet-5-6", repeatable: (name) => name === "read_customer",
      system: "You are Maya.", tools, conversation, runTool: async (name) => { ran.push(name); return { output: { ok: true } }; }, retryWaitMs: 0 });
    expect(result).toMatchObject({ ok: true, text: "Done on Sonnet." });
    expect(models).toEqual(["claude-haiku-5-5", "claude-haiku-5-5", "claude-sonnet-5-6"]);
    expect(ran).toEqual(["read_customer"]);
  });

  it("never after something that isn't safe to do twice: the failure stands, as before", async () => {
    const { client, models } = scripted([toolUse("text_customer"), Object.assign(new Error("bad request"), { status: 400 })]);
    const result = await runMayaTurn({ client, model: "claude-haiku-5-5", escalateTo: "claude-sonnet-5-6", repeatable: (name) => name === "read_customer",
      system: "You are Maya.", tools, conversation, runTool: async (name) => ({ output: { ok: true }, action: { tool: name, ok: true, summary: "Texted" } }), retryWaitMs: 0 });
    expect(result.ok).toBe(false);
    expect(models).toEqual(["claude-haiku-5-5", "claude-haiku-5-5"]);
  });

  it("'Haiku checks, Sonnet acts': the step Haiku wanted never runs; Sonnet does the work from the start", async () => {
    const { client, models } = scripted([toolUse("read_customer"), toolUse("text_customer", { text: "Haiku's text" }), toolUse("text_customer", { text: "Sonnet's text" }), said("Done.")]);
    const ran: string[] = [];
    const result = await runMayaTurn({ client, model: "claude-haiku-5-5", escalateTo: "claude-sonnet-5-6", handOver: (calls) => !onlyChecking(calls), handOverText: true,
      system: "You are Maya.", tools, conversation, runTool: async (name, input) => { ran.push(`${name}${input.text ? `: ${String(input.text)}` : ""}`); return { output: { ok: true } }; } });
    expect(result).toMatchObject({ ok: true, text: "Done." });
    expect(models).toEqual(["claude-haiku-5-5", "claude-haiku-5-5", "claude-sonnet-5-6", "claude-sonnet-5-6"]);
    expect(ran).toEqual(["read_customer", "text_customer: Sonnet's text"]);
  });

  it("without a choice from Settings (tests, or Settings can't be read), the teammates use their usual model", async () => {
    expect(await chosenModel({ model: "claude-sonnet-5-6" }, "card_recheck")).toEqual({ model: "claude-sonnet-5-6", check: false, works: false });
    expect(await chosenModel({ model: "claude-sonnet-5-6", models: async () => { throw new Error("x"); } }, "board_answer")).toEqual({ model: "claude-sonnet-5-6", check: false, works: false });
    expect(await chosenModel({ model: "x", models: async () => "haiku_check" }, "card_recheck")).toEqual({ model: "claude-haiku-5-5", check: true, works: false, escalateTo: "claude-sonnet-5-6" });
    expect(await chosenModel({ model: "x", models: async () => "sonnet" }, "board_answer")).toEqual({ model: "claude-sonnet-5-6", check: false, works: false });
  });

  it("what the checking model may do alone: lookups, or 'nothing new' with nothing done, sent or changed", () => {
    const call = (name: string, input: Record<string, unknown> = {}) => ({ name, input });
    expect(onlyChecking([call("read_customer"), call("look_up_data")])).toBe(true);
    expect(onlyChecking([call("finish_card", { outcome: "needs_you", nothing_new: true, summary: "Still waiting." })])).toBe(true);
    expect(onlyChecking([])).toBe(false);
    expect(onlyChecking([call("text_customer")])).toBe(false);
    expect(onlyChecking([call("resolve_card")])).toBe(false);
    expect(onlyChecking([call("set_timer")])).toBe(false);
    expect(onlyChecking([call("finish_card", { outcome: "needs_you", summary: "x" })])).toBe(false);
    expect(onlyChecking([call("finish_card", { outcome: "handled", nothing_new: true })])).toBe(false);
    expect(onlyChecking([call("finish_card", { nothing_new: true, done_items: ["item-1"] })])).toBe(false);
    expect(onlyChecking([call("finish_card", { nothing_new: true, drop_reminders: ["t1"] })])).toBe(false);
    expect(onlyChecking([call("finish_card", { nothing_new: true, same_job_as: 4 })])).toBe(false);
    expect(onlyChecking([call("finish_card", { nothing_new: true, check_back: "2027-01-08 10:00" })])).toBe(false);
    expect(onlyChecking([call("finish_card", { nothing_new: true, only_ok_left: true })])).toBe(false);
    expect(onlyChecking([call("read_customer"), call("finish_card", { nothing_new: true })])).toBe(false);
  });
});

describe("wiring", () => {
  it("every AI call reads its model from Settings: Instinct, sessions, teammates, morning, meeting, board sorting, confirmations", () => {
    const client = read("./instinct/claudeAgentClient.ts");
    expect(client).toContain('modelForKind(options.usageKind).catch(() => SESSION_MODEL_ID)');
    expect(client).toContain("model,\n      max_tokens: MESSAGES_API_MAX_TOKENS");
    expect(client).toContain("const sessionModel: ObjectValue = { ...(base.model as ObjectValue), id: sessionModelId };");
    expect(client).toContain('measured.tell(options.usageKind ?? "agent_session", sessionModelId, finished);');
    const chat = read("./maya/chat.ts");
    expect(chat.match(/chosenModel\(deps, "board_answer"\)/g)).toHaveLength(2);
    expect(read("./maya/morning.ts").match(/chosenModel\(deps, "morning"\)/g)).toHaveLength(2);
    expect(read("./maya/followThrough.ts")).toContain('chosenModel(deps, look ? "card_recheck" : "card_work")');
    expect(read("./maya/live.ts").match(/models: async \(key\) => \(await import\("\.\.\/aiModels"\)\)\.choiceFor\(key\)/g)).toHaveLength(2);
    expect(read("./maya/meeting.ts")).toContain('modelFor("morning")');
    expect(read("./boardRouting.ts")).toContain('modelFor("board_sorting")');
    expect(read("./confirmationReplyReader.ts")).toContain('modelFor("confirmation_reply")');
  });

  it("Settings: an AI models box beside the AI salesperson's, admin staff only, saving one settings row", () => {
    const page = read("../client/src/pages/SettingsExactLive.tsx");
    expect(page).toContain("<SalesAgentSwitchLive /><AiModelsLive /><AutopilotSwitchesLive />");
    expect(page).toContain("trpc.settings.setAiModel.useMutation");
    const router = read("./settingsRouter.ts");
    expect(router).toContain("aiModels: adminAgentProcedure.query(");
    expect(router).toContain("setAiModel: adminAgentProcedure.input(");
    expect(router).toContain("clearAiModelCache();");
  });

  it("Felix stays paused and the salesperson keeps its own model (nothing here touches them)", () => {
    expect(read("./instinct/salesAgent/live.ts")).toContain('export const SALES_AGENT_MODEL_SETTING = "instinctSalesAgentModel";');
    expect(read("./maya/followThrough.ts")).toContain("felix?(): Promise<FelixSwitch>;");
  });

  it("the cost query prices each call by its own model, Haiku's over-100K price and Opus included", () => {
    const sql = read("../docs/claude/ai-cost/cost-by-kind.sql");
    expect(sql).toContain("SELECT 'sonnet' AS m, 2 AS i, 0.1 AS r, 2.5 AS w5, 4 AS w1, 10 AS o");
    expect(sql).toContain("UNION ALL SELECT 'haiku', 0.1, 0.01, 0.125, 0.2, 0.5");
    expect(sql).toContain("UNION ALL SELECT 'haiku_long', 0.5, 0.05, 0.625, 1, 2.5");
    expect(sql).toContain("UNION ALL SELECT 'opus', 4, 0.2, 5, 8, 20");
    expect(sql).toContain("> 100000 THEN 'haiku_long'");
    expect(sql).not.toContain("0.05, 1) AS usd");
  });
});
