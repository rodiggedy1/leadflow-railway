// AI Inspector (Phase 1, staging-only diagnostics): what the recorder captures around the direct Claude connection.
// Offline: the official SDK runs for real with the network replaced by a fake fetch. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runInitialLeadDraft } from "./claudeAgentClient";
import { clearAiTraces, getAiTrace, listAiTraces, runWithAiTrace, setAiTraceEnabledForTests, type AiTrace } from "./aiTrace";

const FAKE_KEY = "mocked-transport-key-not-a-credential";
const SYSTEM = "FIXED INSTRUCTIONS (synthetic)";
const USER = JSON.stringify({ incomingMessage: "Synthetic customer 555-010-0199: price for 2 bed?" });
const REPLY = '{"replyText":"Synthetic reply only"}';
const SCHEMA = { type: "object", properties: { replyText: { type: "string" } }, required: ["replyText"], additionalProperties: false };

function message(): Record<string, unknown> {
  return { id: "msg_SyntheticOnly02", type: "message", role: "assistant", model: "claude-sonnet-5-5",
    content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: REPLY }],
    stop_reason: "end_turn", stop_sequence: null, stop_details: null,
    usage: { input_tokens: 1_000, output_tokens: 200, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } } };
}
function fakeNetwork(responses: Array<{ status: number; body: Record<string, unknown> }>) {
  const fetchMock = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error("UNEXPECTED_EXTRA_REQUEST");
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json", "request-id": "req_synthetic" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
async function traced(run: () => Promise<unknown>): Promise<AiTrace> {
  await runWithAiTrace({ agent: "current_sms_ai", phone: "+15550100199", inboundText: "price?" }, async () => { try { await run(); } catch { /* outcome checked separately */ } });
  return getAiTrace(listAiTraces()[0].id)!;
}

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", FAKE_KEY);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  clearAiTraces();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); clearAiTraces(); setAiTraceEnabledForTests(null); });

describe("AI Inspector around the direct Claude connection", () => {
  it("off staging: nothing is recorded and the request is unchanged", async () => {
    setAiTraceEnabledForTests(false);
    const fetchMock = fakeNetwork([{ status: 200, body: message() }]);
    const result = await runWithAiTrace({ agent: "current_sms_ai" }, () => runInitialLeadDraft({ systemPrompt: SYSTEM, userPrompt: USER }));
    expect(result.finalSmsText).toBe(REPLY);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(listAiTraces()).toEqual([]);
  });

  it("records the instructions sent, the raw answer, tokens, cost and latency", async () => {
    setAiTraceEnabledForTests(true);
    fakeNetwork([{ status: 200, body: message() }]);
    const trace = await traced(() => runInitialLeadDraft({ systemPrompt: SYSTEM, userPrompt: USER, outputSchema: SCHEMA }));
    expect(trace.events.map(e => e.kind)).toEqual(["context", "model_call"]);
    const context = trace.events[0].data as Record<string, unknown>;
    expect(context).toMatchObject({ model: "claude-sonnet-5-5", effort: "low", answerFormatRequested: true, systemPrompt: SYSTEM });
    expect(String(context.userPrompt)).toContain("•••-•••-0199");
    expect(String(context.userPrompt)).not.toContain("555-010-0199");
    expect(trace.events[1].data).toMatchObject({ messageId: "msg_SyntheticOnly02", rawAnswer: REPLY, blockTypes: ["thinking", "text"],
      stopReason: "end_turn", answerFormat: true, inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 10_000 });
    expect(trace.totals).toMatchObject({ modelCalls: 1, inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 10_000 });
    expect(trace.totals.costUsd).toBeCloseTo(0.005, 9);
    expect(JSON.stringify(trace)).not.toContain(FAKE_KEY);
  });

  it("records a refused answer format (400): the API's error message, the fallback, then the second answer", async () => {
    setAiTraceEnabledForTests(true);
    const fetchMock = fakeNetwork([
      { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "Synthetic: schema not supported" } } },
      { status: 200, body: message() },
    ]);
    const trace = await traced(() => runInitialLeadDraft({ systemPrompt: SYSTEM, userPrompt: USER, outputSchema: SCHEMA }));
    expect(fetchMock).toHaveBeenCalledTimes(2); // unchanged behaviour: one resend without the format
    expect(trace.events.map(e => e.kind)).toEqual(["context", "api_error", "fallback", "model_call"]);
    expect(trace.events[1].data).toMatchObject({ status: 400, type: "invalid_request_error", message: "Synthetic: schema not supported",
      requestId: "req_synthetic", answerFormat: true });
    expect(trace.events[3].data).toMatchObject({ answerFormat: false });
    expect(trace.fallbacks).toEqual(["answer format refused (400): same request sent again without it"]);
  });

  it("records a server error and the request still fails exactly as before", async () => {
    setAiTraceEnabledForTests(true);
    fakeNetwork([{ status: 529, body: { type: "error", error: { type: "overloaded_error", message: "Synthetic overloaded" } } }]);
    await expect(runWithAiTrace({ agent: "current_sms_ai" }, () => runInitialLeadDraft({ systemPrompt: SYSTEM, userPrompt: USER })))
      .rejects.toMatchObject({ code: "UNKNOWN_POST_OUTCOME" });
    const trace = getAiTrace(listAiTraces()[0].id)!;
    expect(trace.events.map(e => e.kind)).toEqual(["context", "api_error"]);
    expect(trace.events[1].data).toMatchObject({ status: 529, type: "overloaded_error", message: "Synthetic overloaded" });
    expect(trace.outcome).toMatch(/^error: /);
  });
});
