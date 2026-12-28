/**
 * Quo call transcripts and length (owner, 2026-12-27: 48 Quo calls on Dec 26-27 all showed 0 minutes and no transcript;
 * Quo's AI transcripts turned back on, "so proceed"). Offline: Quo and the database are fakes.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { callLengthSeconds, pullQuoTranscriptOnce, readQuoSummary, readQuoTranscript, scheduleQuoTranscriptPull, TRANSCRIPT_PULL_DELAYS_MS, type TranscriptPullDeps } from "./quoCallTranscripts";

const CALL = "AC123abc";
const turns = [
  { identifier: "+12025550100", userId: "US1", content: "Maids in Black, this is Ana.", start: 0, end: 2 },
  { identifier: "+12025550199", userId: null, content: "Hi, can you come Friday?", start: 2, end: 5 },
];
const transcriptBody = (over: Record<string, unknown> = {}) => ({ data: { callId: CALL, status: "completed", duration: 184, dialogue: turns, ...over } });

describe("call length: never 0 when Quo says how long the call was", () => {
  it("Quo's own number, else the recording's length, else answered → ended, else 0", () => {
    expect(callLengthSeconds({ duration: 95 }, { duration: 80 })).toBe(95);
    expect(callLengthSeconds({}, { duration: 80 })).toBe(80);
    expect(callLengthSeconds({ answeredAt: "2026-12-26T21:28:05Z", completedAt: "2026-12-26T21:31:09Z" }, { duration: 0 })).toBe(184);
    expect(callLengthSeconds({ answeredAt: null, completedAt: "2026-12-26T21:31:09Z" }, {})).toBe(0);
    expect(callLengthSeconds({ answeredAt: "2026-12-26T21:31:09Z", completedAt: "2026-12-26T21:28:05Z" })).toBe(0);
    expect(callLengthSeconds(null, null)).toBe(0);
  });
});

describe("reading Quo's transcript answer", () => {
  it("only a completed transcript of this same call, with words in it, is ready", () => {
    expect(readQuoTranscript(transcriptBody(), CALL)).toEqual({ kind: "ready", dialogue: turns, durationSeconds: 184 });
    expect(readQuoTranscript(transcriptBody({ status: "in-progress" }), CALL)).toEqual({ kind: "not_ready" });
    expect(readQuoTranscript(transcriptBody({ status: "absent" }), CALL)).toEqual({ kind: "not_ready" });
    expect(readQuoTranscript(transcriptBody({ status: "failed" }), CALL)).toEqual({ kind: "none" });
    expect(readQuoTranscript(transcriptBody({ callId: "ACother" }), CALL)).toEqual({ kind: "none" });
    expect(readQuoTranscript(transcriptBody({ dialogue: [{ content: "  " }] }), CALL)).toEqual({ kind: "none" });
    expect(readQuoTranscript(null, CALL)).toEqual({ kind: "none" });
    expect(readQuoTranscript(undefined, CALL)).toEqual({ kind: "not_ready" });
  });
  it("Quo's summary: lines and next steps of this call only", () => {
    expect(readQuoSummary({ data: { callId: CALL, status: "completed", summary: ["Wants Friday", " "], nextSteps: ["Send price"] } }, CALL))
      .toEqual({ summary: ["Wants Friday"], nextSteps: ["Send price"] });
    expect(readQuoSummary({ data: { callId: "ACother", summary: ["x"] } }, CALL)).toBeNull();
    expect(readQuoSummary({ data: { callId: CALL, status: "in-progress", summary: ["x"] } }, CALL)).toBeNull();
    expect(readQuoSummary({ data: { callId: CALL, summary: [] } }, CALL)).toBeNull();
  });
});

function deps(answers: unknown[], over: Partial<TranscriptPullDeps> = {}) {
  const saved: Array<[string, string, number | null]> = [];
  const onSaved = vi.fn();
  let n = 0;
  const d: TranscriptPullDeps = {
    read: async () => answers[Math.min(n++, answers.length - 1)],
    hasTranscript: async () => saved.length > 0,
    save: async (id, json, seconds) => { saved.push([id, json, seconds]); return true; },
    onSaved, ...over,
  };
  return { d, saved, onSaved, reads: () => n };
}

describe("asking Quo for the transcript after a call is saved", () => {
  it("saves a ready transcript once, then runs Instinct's call task and the coaching notes", async () => {
    const { d, saved, onSaved } = deps([transcriptBody()]);
    expect(await pullQuoTranscriptOnce(CALL, d)).toBe("saved");
    expect(saved).toEqual([[CALL, JSON.stringify(turns), 184]]);
    expect(onSaved).toHaveBeenCalledWith(CALL, turns);
    expect(await pullQuoTranscriptOnce(CALL, d)).toBe("done");
    expect(saved).toHaveLength(1);
  });
  it("not ready yet: waits; the call already has one (Quo's message came): stops without asking Quo", async () => {
    expect(await pullQuoTranscriptOnce(CALL, deps([transcriptBody({ status: "in-progress" })]).d)).toBe("wait");
    expect(await pullQuoTranscriptOnce(CALL, deps([undefined]).d)).toBe("wait");
    const has = deps([transcriptBody()], { hasTranscript: async () => true });
    expect(await pullQuoTranscriptOnce(CALL, has.d)).toBe("done");
    expect(has.reads()).toBe(0);
  });
  it("the save finds a transcript already there: nothing runs twice", async () => {
    const { d, onSaved } = deps([transcriptBody()], { save: async () => false });
    expect(await pullQuoTranscriptOnce(CALL, d)).toBe("done");
    expect(onSaved).not.toHaveBeenCalled();
  });
  it("tries at 1, 3, 10 and 30 minutes until it is saved, then stops", async () => {
    const waits: number[] = [];
    const queue: Array<() => void> = [];
    const timer = (fn: () => void, ms: number) => { waits.push(ms); queue.push(fn); };
    const { d, saved } = deps([transcriptBody({ status: "in-progress" }), undefined, transcriptBody()]);
    scheduleQuoTranscriptPull(CALL, d, timer);
    for (let i = 0; i < 6 && queue.length; i++) { queue.shift()!(); await new Promise((r) => setTimeout(r, 0)); }
    expect(waits).toEqual([60_000, 180_000, 600_000]);
    expect(saved).toHaveLength(1);
    expect(TRANSCRIPT_PULL_DELAYS_MS).toEqual([60_000, 180_000, 600_000, 1_800_000]);
  });
  it("Quo never has one: four tries, then it gives up", async () => {
    const waits: number[] = [];
    const queue: Array<() => void> = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    scheduleQuoTranscriptPull(CALL, deps([null]).d, (fn, ms) => { waits.push(ms); queue.push(fn); });
    for (let i = 0; i < 10 && queue.length; i++) { queue.shift()!(); await new Promise((r) => setTimeout(r, 0)); }
    expect(waits).toEqual([...TRANSCRIPT_PULL_DELAYS_MS]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("after 4 tries"));
    warn.mockRestore();
  });
});

describe("wiring (source checks)", () => {
  const webhooks = readFileSync("server/webhooks.ts", "utf8");
  const handler = webhooks.slice(webhooks.indexOf("async function handleCallRecordingCompleted"), webhooks.indexOf("async function transcribeAndDebriefRecording"));
  const pull = webhooks.slice(webhooks.indexOf("function startQuoTranscriptPull"), webhooks.indexOf("async function generatePostCallDebrief"));
  it("the saved call gets its real length and the transcript pull starts after it is stored", () => {
    expect(handler).not.toMatch(/call\.duration \?\? 0/);
    expect(handler).toMatch(/const durationSeconds: number = callLengthSeconds\(call, recording\);/);
    expect(handler.indexOf("startQuoTranscriptPull(callId)")).toBeGreaterThan(handler.indexOf("Stored recording for callId"));
  });
  it("the pull never runs on Preview, saves only when the call has no transcript, and only reads from Quo", () => {
    expect(pull).toMatch(/PREVIEW_MODE === "true"\) return;/);
    expect(pull).toMatch(/WHERE openphoneCallId = \$\{id\} AND \(transcript IS NULL OR TRIM\(transcript\) = ''\)/);
    expect(pull).toMatch(/fetchQuoCallText\("transcript", id\)/);
    const own = readFileSync("server/quoCallTranscripts.ts", "utf8");
    const reader = own.slice(own.indexOf("export async function fetchQuoCallText"));
    expect(reader.slice(0, reader.indexOf("\n}\n"))).not.toMatch(/method:/);
  });
  it("Quo's transcript message and the existing steps are unchanged", () => {
    expect(webhooks).toMatch(/if \(event\?\.type === "call\.transcript\.completed" \|\| event\?\.type === "callTranscript"\) \{\n\s+await handleCallTranscriptCompleted\(event\);/);
  });
});
