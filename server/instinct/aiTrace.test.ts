import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AI_TRACE_MAX_EVENTS, AI_TRACE_MAX_TRACES, aiTraceEnabled, aiTraceEvent, aiTraceUsage, aiTracesForPhone, clearAiTraces,
  currentAiTrace, estimateCostUsd, getAiTrace, listAiTraces, maskPhoneForTrace, phoneFingerprint, runWithAiTrace,
  sanitizeTraceText, setAiTraceEnabledForTests,
} from "./aiTrace";

// Invented test data only.
const PHONE = "+1 (555) 010-0199";

const usage = (over: Partial<Parameters<typeof estimateCostUsd>[0]> = {}) => ({
  model: "claude-sonnet-5-5", inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 10_000,
  cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, latencyMs: 1_500, ...over,
});

beforeEach(() => { clearAiTraces(); setAiTraceEnabledForTests(null); delete (globalThis as { __stagingSimLoaded?: unknown }).__stagingSimLoaded; });
afterEach(() => { clearAiTraces(); setAiTraceEnabledForTests(null); delete (globalThis as { __stagingSimLoaded?: unknown }).__stagingSimLoaded; });

describe("AI Inspector recorder: only on staging", () => {
  it("is off on production, Preview, and staging without the simulator loaded", () => {
    expect(aiTraceEnabled({ RAILWAY_ENVIRONMENT_NAME: "production" })).toBe(false);
    expect(aiTraceEnabled({ RAILWAY_ENVIRONMENT_NAME: "preview", PREVIEW_MODE: "true" })).toBe(false);
    expect(aiTraceEnabled({})).toBe(false);
    expect(aiTraceEnabled({ RAILWAY_ENVIRONMENT_NAME: "staging" })).toBe(false);
    (globalThis as { __stagingSimLoaded?: unknown }).__stagingSimLoaded = true;
    expect(aiTraceEnabled({ RAILWAY_ENVIRONMENT_NAME: "production" })).toBe(false);
    expect(aiTraceEnabled({ RAILWAY_ENVIRONMENT_NAME: "staging" })).toBe(true);
  });

  it("records nothing when off, and the work runs exactly as before", async () => {
    const result = await runWithAiTrace({ agent: "current_sms_ai", sessionId: 7, phone: PHONE, inboundText: "hi" }, async () => {
      expect(currentAiTrace()).toBeNull();
      aiTraceEvent("note", "ignored", { a: 1 });
      aiTraceUsage(usage());
      return 42;
    });
    expect(result).toBe(42);
    expect(listAiTraces()).toEqual([]);
  });

  it("passes errors through unchanged when off", async () => {
    const boom = new Error("send failed");
    await expect(runWithAiTrace({ agent: "x" }, async () => { throw boom; })).rejects.toBe(boom);
  });

  it("events outside a trace are ignored even when on", () => {
    setAiTraceEnabledForTests(true);
    expect(() => aiTraceEvent("note", "no trace", {})).not.toThrow();
    expect(listAiTraces()).toEqual([]);
  });
});

describe("AI Inspector recorder: recording", () => {
  beforeEach(() => setAiTraceEnabledForTests(true));

  it("records every step, outcome, fallbacks, totals and latency for one text", async () => {
    const result = await runWithAiTrace({ agent: "current_sms_ai", sessionId: 7, phone: PHONE, inboundText: "How much for 2 bed?" }, async () => {
      aiTraceEvent("context", "instructions", { systemPrompt: "You are…", userPrompt: "Customer said…" }, { long: true });
      aiTraceEvent("model_call", "answer", { answerText: "{}" });
      aiTraceUsage(usage());
      await new Promise(resolve => setTimeout(resolve, 5));
      // Still the same trace after an await (async propagation).
      aiTraceEvent("fallback", "holding text sent", { code: "X" });
      aiTraceUsage(usage({ inputTokens: 500, outputTokens: 100, cacheReadTokens: 0, cacheWrite1hTokens: 2_000 }));
      return { outcome: "sent" };
    }, r => r.outcome);
    expect(result).toEqual({ outcome: "sent" });

    const [summary] = listAiTraces();
    expect(summary).toMatchObject({ agent: "current_sms_ai", sessionId: 7, outcome: "sent", fallbacks: ["holding text sent"], eventCount: 3 });
    expect(summary.totals).toMatchObject({ modelCalls: 2, inputTokens: 1_500, outputTokens: 300, cacheReadTokens: 10_000, cacheWriteTokens: 2_000, modelLatencyMs: 3_000 });
    // (1000*2 + 200*10 + 10000*0.1)/1e6 + (500*2 + 100*10 + 2000*4)/1e6 = 0.005 + 0.01
    expect(summary.totals.costUsd).toBeCloseTo(0.015, 9);
    expect(summary.totals.totalLatencyMs).toBeGreaterThanOrEqual(0);
    expect(summary.finishedAt).not.toBeNull();
    const full = getAiTrace(summary.id)!;
    expect(full.events.map(e => e.kind)).toEqual(["context", "model_call", "fallback"]);
  });

  it("keeps separate texts in separate traces even when they run at the same time", async () => {
    await Promise.all(["A", "B"].map(name => runWithAiTrace({ agent: "current_sms_ai", phone: name === "A" ? PHONE : "+15550100200", inboundText: name }, async () => {
      await new Promise(resolve => setTimeout(resolve, name === "A" ? 10 : 1));
      aiTraceEvent("note", `step ${name}`);
      return name;
    })));
    const traces = listAiTraces();
    expect(traces).toHaveLength(2);
    for (const t of traces) expect(getAiTrace(t.id)!.events.map(e => e.label)).toEqual([`step ${t.inboundText}`]);
    expect(aiTracesForPhone(PHONE).map(t => t.inboundText)).toEqual(["A"]);
    expect(listAiTraces({ phone: "555-010-0200" }).map(t => t.inboundText)).toEqual(["B"]);
  });

  it("records an error outcome and passes the error through unchanged", async () => {
    const boom = new Error("API down for 555-010-0199");
    await expect(runWithAiTrace({ agent: "x", phone: PHONE }, async () => { throw boom; })).rejects.toBe(boom);
    expect(listAiTraces()[0].outcome).toBe("error: API down for •••-•••-0199");
  });

  it("caps events per trace and counts the ones not kept", async () => {
    await runWithAiTrace({ agent: "x" }, async () => { for (let i = 0; i < AI_TRACE_MAX_EVENTS + 5; i++) aiTraceEvent("note", `n${i}`); });
    const full = getAiTrace(listAiTraces()[0].id)!;
    expect(full.events).toHaveLength(AI_TRACE_MAX_EVENTS);
    expect(full.droppedEvents).toBe(5);
  });

  it("keeps only the newest traces", async () => {
    for (let i = 0; i < AI_TRACE_MAX_TRACES + 3; i++) await runWithAiTrace({ agent: "x", inboundText: `t${i}` }, async () => i);
    const all = listAiTraces({ limit: 1_000 });
    expect(all).toHaveLength(AI_TRACE_MAX_TRACES);
    expect(all[0].inboundText).toBe(`t${AI_TRACE_MAX_TRACES + 2}`);
  });

  it("a broken outcome reader never changes the result", async () => {
    const result = await runWithAiTrace({ agent: "x" }, async () => "ok", () => { throw new Error("bad"); });
    expect(result).toBe("ok");
    expect(listAiTraces()[0].outcome).toBe("finished");
  });

  it("never throws on odd data (circular, bigint, deep)", async () => {
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    await runWithAiTrace({ agent: "x" }, async () => {
      expect(() => aiTraceEvent("note", "odd", { circular, big: 10n, fn: () => 1 })).not.toThrow();
    });
    const event = getAiTrace(listAiTraces()[0].id)!.events[0];
    expect((event.data as { big: string }).big).toBe("10");
  });
});

describe("AI Inspector recorder: privacy", () => {
  beforeEach(() => setAiTraceEnabledForTests(true));

  it("masks phones and emails and removes secrets in text", () => {
    const text = sanitizeTraceText("Call 555-010-0199 or (555) 010-0123, mail jo.doe@example.com, key sk-ant-abcdefghijkl123 and Bearer abcdefghijklmnopqrstuv");
    expect(text).not.toMatch(/010-0199|010-0123|jo\.doe|sk-ant-abc|abcdefghijklmnopqrstuv/);
    expect(text).toContain("•••-•••-0199");
    expect(text).toContain("•••@example.com");
    expect(text).toContain("[removed secret]");
  });

  it("never stores a full phone number in a trace; matches by fingerprint only", async () => {
    await runWithAiTrace({ agent: "x", phone: PHONE, inboundText: `my number is ${PHONE}` }, async () => {
      aiTraceEvent("context", "ctx", { phone: "5550100199", nested: [{ note: "text me at 555.010.0199" }], apiKey: "abc", token: "def" });
    });
    const full = getAiTrace(listAiTraces()[0].id)!;
    const stored = JSON.stringify(full);
    expect(stored).not.toMatch(/5550100199|010-0199|010\.0199|"abc"|"def"/);
    expect(full.phoneMasked).toBe("•••-•••-0199");
    expect(full.phoneFingerprint).toBe(phoneFingerprint("5550100199"));
    expect((full.events[0].data as { apiKey: string }).apiKey).toBe("[removed]");
  });

  it("fingerprints ignore formatting and country code", () => {
    expect(phoneFingerprint("+1 555 010 0199")).toBe(phoneFingerprint("(555) 010-0199"));
    expect(phoneFingerprint("12")).toBeNull();
    expect(maskPhoneForTrace(null)).toBeNull();
  });

  it("caps very long text", () => {
    const capped = sanitizeTraceText("x".repeat(30_000));
    expect(capped.length).toBeLessThan(20_100);
    expect(capped).toContain("more characters not kept");
  });
});

describe("AI Inspector recorder: cost estimate", () => {
  it("knows Sonnet 5.5 list prices (also with a date suffix) and nothing else", () => {
    expect(estimateCostUsd(usage({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0 }))).toBeCloseTo(2, 9);
    expect(estimateCostUsd(usage({ model: "claude-sonnet-5-5-20260101", inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 0 }))).toBeCloseTo(10, 9);
    expect(estimateCostUsd(usage({ model: "some-other-model" }))).toBeNull();
  });
});
