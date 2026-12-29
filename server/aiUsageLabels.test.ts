// Separate AI cost labels (owner-approved 2026-12-29): each kind of AI work is recorded under its own label, and the AI calls
// that were not recorded at all now are. Counts and labels only; what the AI is sent does not change.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAiUsageWriterForTests, type AiUsageEntry, type AiUsageStep } from "./aiUsage";
import { recordDirectAiCall } from "./aiUsageDirect";
import { readConfirmationReply } from "./confirmationReplyReader";
import { measureSession } from "./instinct/claudeAgentClient";
import { createQualityLabelRunner } from "./instinct/qualityComplaintLabelRunner";

const root = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const settle = () => new Promise((done) => setTimeout(done, 30));
let rows: Array<{ entry: AiUsageEntry; steps: readonly AiUsageStep[] }> = [];
beforeEach(() => { rows = []; setAiUsageWriterForTests(async (entry, steps) => { rows.push({ entry, steps: steps ?? [] }); }); });
afterEach(() => { setAiUsageWriterForTests(null); vi.restoreAllMocks(); });

describe("every AI call has a label", () => {
  it("only the automatic reply to a customer text goes without one (it is recorded as customer_reply, as before)", () => {
    const files = execFileSync("grep", ["-rlE", "runInitialLeadDraft(On)?\\b", "server", "--include=*.ts", "--exclude=*.test.ts"], { cwd: root, encoding: "utf8" }).trim().split("\n");
    const unlabelled = files.flatMap((file) => [...read(file).matchAll(/runInitialLeadDraft(?:On)?\((?:"messages_api", )?\{[\s\S]*?\}\)/g)]
      .filter((call) => !call[0].includes("usageKind")).map(() => file));
    expect(unlabelled).toEqual(["server/instinct/claudeCustomerSmsApplication.ts"]);
  });

  it("translations, card introductions, call summaries, emails, first replies and complaint checks are told apart", () => {
    expect(read("server/smsTranslate.ts")).toContain('usageKind: "translation"');
    expect(read("server/boardAgentLines.ts")).toContain('usageKind: "card_introduction"');
    for (const file of ["claudeCustomerCallsApplication", "claudeStaffCallsApplication"])
      expect(read(`server/instinct/${file}.ts`)).toContain('createQualityLabelRunner(undefined, "call_summary")');
    expect(read("server/instinct/claudeCustomerEmailApplication.ts")).toContain('createQualityLabelRunner(options.replyGeneration?.runner, "email_reply")');
    expect(read("server/instinct/claudeInitialLead.ts")).toContain('usageKind: "first_reply"');
    expect(read("server/teamLeaderboardComplaintDetect.ts")).toContain('usageKind: "complaint_check"');
  });

  it("the email and call label travels beside the request, never inside it", async () => {
    const base = vi.fn(async (_request: Record<string, unknown>) => ({ finalSmsText: "{}" }));
    await createQualityLabelRunner(base as never, "call_summary").runner({ systemPrompt: "S", userPrompt: "U" });
    await createQualityLabelRunner(base as never).runner({ systemPrompt: "S", userPrompt: "U" });
    const [labelled, plain] = base.mock.calls.map(([request]) => request);
    expect(labelled).toEqual({ ...plain, usageKind: "call_summary" });
    expect(plain).not.toHaveProperty("usageKind");
  });
});

describe("calls that were not recorded before", () => {
  const usage = { input_tokens: 700, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

  it("reading a confirmation reply is recorded, even when the answer cannot be used; the request is unchanged", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const create = vi.fn(async (_params: Record<string, unknown>) => ({ content: [{ type: "text", text: "not json" }], usage, stop_reason: "end_turn" }));
    expect(await readConfirmationReply({ reply: "yes invented", earlierReplies: [], cleaningDate: null }, { create })).toBeNull();
    await settle();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.entry).toEqual({ source: "instinct_text", kind: "confirmation_reply", model: "claude-haiku-5-5", ok: true, aiCalls: 1,
      inputTokens: 700, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 40 });
    expect(rows[0]!.steps).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("invented");
    expect(Object.keys(create.mock.calls[0]![0]).sort()).toEqual(["max_tokens", "messages", "model", "output_config", "system"]);
  });

  it("sorting a conversation to its board is recorded", () => {
    expect(read("server/boardRouting.ts")).toContain('recordDirectAiCall({ kind: "board_sorting", model: BOARD_SORT_MODEL, message,');
  });

  it("a broken recorder, or an answer without counts, changes nothing", async () => {
    setAiUsageWriterForTests((() => { throw new Error("broken"); }) as never);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const input = { kind: "board_sorting", model: "m", startedMs: 0, systemChars: 1, messageChars: 1 };
    expect(() => recordDirectAiCall({ ...input, message: { usage } })).not.toThrow();
    expect(() => recordDirectAiCall({ ...input, message: null })).not.toThrow();
    await settle();
  });

  it("a saved-agent session (weekly review, review replies, staff drafts) is one row with its calls as steps", async () => {
    const session = measureSession();
    const end = (fields: object) => session.event({ type: "span.model_request_end", id: "x", ...fields });
    session.event({ type: "span.model_request_start" });
    end({ model_usage: { input_tokens: 3571, cache_read_input_tokens: 6656, cache_creation_input_tokens: 10, output_tokens: 727 } });
    session.event({ type: "agent.message", content: "never recorded" });
    end({ model_usage: { input_tokens: 1, output_tokens: 2 } });
    end({}); // counts missing: still a call
    session.tell("weekly_review", "claude-sonnet-5-6", false);
    await settle();
    expect(rows.map((row) => row.entry)).toEqual([{ source: "instinct_text", kind: "weekly_review", model: "claude-sonnet-5-6", ok: false, aiCalls: 3,
      inputTokens: 3572, cacheReadTokens: 6656, cacheWriteTokens: 10, outputTokens: 729 }]);
    expect(rows[0]!.steps.map((step) => [step.type, step.step, step.inputTokens])).toEqual([["call", 0, 3571], ["call", 1, 1], ["call", 2, 0]]);
    expect(JSON.stringify(rows)).not.toContain("never recorded");
  });

  it("a session that made no AI call records nothing", async () => {
    measureSession().tell("weekly_review", "m", false);
    await settle();
    expect(rows).toEqual([]);
  });

  it("each kind of session has its label", () => {
    const client = read("server/instinct/claudeAgentClient.ts");
    expect(client).toContain('usageKind: "weekly_review"');
    expect(client).toContain('usageKind: "staff_draft"');
    expect(read("server/reviewResponses/managedAgent.ts")).toContain('measured.tell("review_reply", model, finished)');
  });
});
