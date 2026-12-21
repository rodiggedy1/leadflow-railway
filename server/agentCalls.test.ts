/**
 * Board teammates make calls (owner-approved 2026-12-19): "@maya can you call Rohan Gilkes and let him know the team is
 * running late?" — any AI teammate, the AI Caller the AI Calls page uses, then the message back with the recording and
 * transcript. Offline, invented people and numbers, fakes only: nothing is ever dialled.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const fakes = vi.hoisted(() => ({ broadcast: vi.fn(), push: vi.fn(), inserted: [] as Record<string, unknown>[] }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { agentCallMeta, callFollowUpText, placeQueuedAgentCall, pretendCheck, PRETEND_PREFIX, startAgentCall, watchAgentCall, type AgentCallCheck } from "./maya/calls";
import { createMayaTools } from "./maya/tools";
import { MAYA_TEAMMATE, type ChatRow, type Teammate } from "./maya/chat";
import { AGENT_CALL_LONGEST_SECONDS } from "./leadflowCallMatrixRouter";
import { agentCallFromMetadata, transcriptTurns } from "../client/src/baseboard/AgentCallResult";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");
const NOW = Date.parse("2026-12-19T15:00:00Z");
const message: ChatRow = { id: 88, channel: "operations", cleanerJobId: null, dmThread: null, authorName: "Robin Vale", authorRole: "office",
  body: "@Felix can you call Casey Lark and let them know the team is running late?", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
const felix: Teammate = { name: "Felix", role: "Operations", channel: "operations", place: "the Operations board" };
const ended = (status: AgentCallCheck["status"], extra: Partial<AgentCallCheck> = {}): AgentCallCheck =>
  ({ status, endedReason: null, summary: null, transcript: null, durationSeconds: null, recordingUrl: null, ...extra });

/** Enough of the database for the teammate's message back (postMayaMessage): one insert. newer: the chat has moved on since
 * the request (a normal reply would quote it). */
function fakeDb(newer = false) {
  return {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => newer ? [{ id: 120 }] : [] }) }) }),
    insert: () => ({ values: async (row: Record<string, unknown>) => { fakes.inserted.push(row); return [{ insertId: 900 + fakes.inserted.length }]; } }),
  };
}
const post = { broadcast: fakes.broadcast, push: fakes.push };

beforeEach(() => { vi.clearAllMocks(); fakes.inserted.length = 0; });

describe("what the teammate says when the call is over", () => {
  const base = { requester: "Robin Vale", personName: "Casey Lark" };
  it("@s the person who asked (first name) and gives the call's summary and length when they picked up", () => {
    expect(callFollowUpText({ ...base, result: ended("completed", { durationSeconds: 72, summary: "Casey said no problem and thanked us." }) }))
      .toBe("@Robin Vale I called Casey Lark (1:12). Casey said no problem and thanked us.");
    expect(callFollowUpText({ ...base, result: ended("completed") })).toBe("@Robin Vale I called Casey Lark. They picked up; the recording and transcript are below.");
  });
  it("says voicemail, no answer or that the call didn't go through", () => {
    expect(callFollowUpText({ ...base, result: ended("voicemail") })).toBe("@Robin Vale I called Casey Lark and got their voicemail, so I left a message.");
    expect(callFollowUpText({ ...base, result: ended("no_answer") })).toBe("@Robin Vale I called Casey Lark but nobody picked up.");
    expect(callFollowUpText({ ...base, result: ended("failed", { endedReason: "twilio-failed-to-connect-call" }) }))
      .toBe("@Robin Vale I tried to call Casey Lark but the call didn't go through (twilio-failed-to-connect-call).");
  });
  it("says so when the result never came back", () => {
    expect(callFollowUpText({ ...base, result: null })).toBe("@Robin Vale I called Casey Lark, but the call's result never came back. If it shows up, it'll be on the AI Calls page.");
  });
});

describe("waiting for the call to end", () => {
  const call = { vapiCallId: "call-invented-1", personName: "Casey Lark", phone: "+15555550142", requester: "Robin Vale" };
  it("checks until the call has ended, then posts once with the outcome, summary, recording and transcript", async () => {
    const results = [ended("queued"), ended("in_progress"), ended("completed", { summary: "All good.", transcript: "AI: Hi Casey\nUser: Thanks", recordingUrl: "https://recordings.invalid/1.wav", durationSeconds: 40 })];
    const check = vi.fn(async () => results.shift()!);
    const postFn = vi.fn(async () => undefined);
    let clock = NOW;
    const outcome = await watchAgentCall(call, { check, post: postFn, sleep: async (ms) => { clock += ms; }, now: () => clock, everyMs: 10_000, forMs: 60 * 60_000 });
    expect(outcome).toBe("posted");
    expect(check).toHaveBeenCalledTimes(3);
    expect(postFn).toHaveBeenCalledTimes(1);
    expect(postFn).toHaveBeenCalledWith("@Robin Vale I called Casey Lark (0:40). All good.", { agentCall: {
      vapiCallId: "call-invented-1", personName: "Casey Lark", phone: "+15555550142", outcome: "completed", summary: "All good.",
      transcript: "AI: Hi Casey\nUser: Thanks", recordingUrl: "https://recordings.invalid/1.wav", durationSeconds: 40 } });
  });
  it("a failed check is tried again; when the time is up it says the result never came back", async () => {
    const check = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValue(ended("in_progress"));
    const postFn = vi.fn(async () => undefined);
    let clock = NOW;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const outcome = await watchAgentCall(call, { check, post: postFn, sleep: async (ms) => { clock += ms; }, now: () => clock, everyMs: 10_000, forMs: 60_000 });
    warn.mockRestore();
    expect(outcome).toBe("timed_out");
    expect(check).toHaveBeenCalledTimes(6);
    expect(postFn.mock.calls[0][0]).toContain("never came back");
    expect((postFn.mock.calls[0][1] as { agentCall: { outcome: string } }).agentCall.outcome).toBe("unknown");
  });
});

describe("starting the call", () => {
  it("uses the AI Calls page's call (instructions mode, today in New York, the teammate's name) at most 20 minutes, and posts back as the teammate", async () => {
    expect(AGENT_CALL_LONGEST_SECONDS).toBe(20 * 60);
    const place = vi.fn(async () => ({ vapiCallId: "call-invented-2" }));
    let job: (() => Promise<unknown>) | null = null;
    const db = fakeDb(true);
    const started = await startAgentCall(db, message, felix, { phone: "(555) 555-0142", personName: "Casey Lark", about: "the team running late",
      instructions: "Let Casey know the team is running about 30 minutes late today.", audience: "customer", language: "en" },
    { post, nowMs: () => NOW, byName: "Felix", place, pretend: false, check: async () => ended("completed", { summary: "Casey is fine with it." }), watch: (run) => { job = run; } });
    expect(started).toEqual({ vapiCallId: "call-invented-2", pretend: false });
    expect(place).toHaveBeenCalledWith(db, { leadflowJobId: null, jobDate: "2026-12-19", personName: "Casey Lark", phone: "(555) 555-0142", scenario: "the team running late",
      script: "Let Casey know the team is running about 30 minutes late today.", scriptMode: "instructions", audience: "customer", language: "en", maxDurationSeconds: 1200 }, "Felix");
    expect(fakes.inserted).toHaveLength(0);
    // The wait (no real timers here: the first check says the call has ended).
    vi.useFakeTimers();
    const done = job!();
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    vi.useRealTimers();
    expect(fakes.inserted).toHaveLength(1);
    expect(fakes.inserted[0]).toMatchObject({ channel: "operations", authorName: "Felix", authorRole: "agent", body: "@Robin Vale I called Casey Lark. Casey is fine with it." });
    expect(JSON.parse(String(fakes.inserted[0].metadata)).agentCall).toMatchObject({ vapiCallId: "call-invented-2", outcome: "completed" });
    // Their regular message, not a quote of the request, even though the chat has moved on (owner, 2026-12-19).
    expect(fakes.inserted[0].replyToId).toBeUndefined();
    expect(fakes.inserted[0].threadParentId).toBeNull();
    expect(fakes.broadcast).toHaveBeenCalledWith("new_message", { channel: "operations", threadParentId: undefined });
  });
  it("staging: a pretend call, nobody is dialled; its invented result comes after 20 seconds, clearly marked", async () => {
    const place = vi.fn();
    const started = await startAgentCall(fakeDb(), message, felix, { phone: "+15555550142", personName: "Casey Lark", about: "test", instructions: "Let Casey know we're running late.",
      audience: "customer", language: "en" }, { post, nowMs: () => NOW, byName: "Felix", place, pretend: true, watch: () => undefined });
    expect(place).not.toHaveBeenCalled();
    expect(started.pretend).toBe(true);
    expect(started.vapiCallId.startsWith(PRETEND_PREFIX)).toBe(true);
    expect(pretendCheck(NOW, "Casey Lark", "Hi", NOW + 5_000).status).toBe("in_progress");
    const result = pretendCheck(NOW, "Casey Lark", "Let Casey know we're running late.", NOW + 21_000);
    expect(result).toMatchObject({ status: "completed", recordingUrl: null });
    expect(result.summary).toContain("Staging pretend call");
    expect(agentCallMeta({ vapiCallId: "x", personName: "Casey Lark", phone: "1", pretend: true }, result).pretend).toBe(true);
  });
  it("an error from the AI Caller (for example no Vapi key) reaches the teammate, nothing is watched", async () => {
    const watch = vi.fn();
    await expect(startAgentCall(fakeDb(), message, felix, { phone: "+15555550142", personName: "Casey Lark", about: "x", instructions: "Tell Casey hello there.",
      audience: "customer", language: "en" }, { post, nowMs: () => NOW, byName: "Felix", pretend: false, watch,
      place: async () => { throw new Error("VAPI call failed: VAPI_PRIVATE_KEY not configured"); } })).rejects.toThrow("VAPI_PRIVATE_KEY not configured");
    expect(watch).not.toHaveBeenCalled();
  });
});

describe("the call_person and find_team_member tools (every teammate has them)", () => {
  const tools = (extra: Record<string, unknown> = {}) => createMayaTools(fakeDb(), message, { nowMs: () => NOW, teammate: felix, ...extra });
  it("call_person: the teammate says it's calling, and the call starts only after their reply (afterReply); the teammate's name is the caller", async () => {
    const place = vi.fn(async () => ({ vapiCallId: "call-invented-3" }));
    const watch = vi.fn();
    const { run, afterReply } = await tools({ post, calls: { place, watch, pretend: false } });
    const result = await run("call_person", { phone: "+15555550142", personName: "Casey Lark", about: "the team running late",
      instructions: "Let Casey know the team is running late.", who: "cleaner", language: "es" });
    expect(result).toEqual({ output: { calling: true, startsAfterYourReply: true }, action: { tool: "call_person", ok: true, summary: "Calling Casey Lark" } });
    expect(place).not.toHaveBeenCalled();
    await afterReply();
    expect(place).toHaveBeenCalledTimes(1);
    expect(place).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ audience: "cleaner", language: "es", scriptMode: "instructions", maxDurationSeconds: 1200 }), "Felix");
    expect(watch).toHaveBeenCalledTimes(1);
    await afterReply(); // each call is placed once
    expect(place).toHaveBeenCalledTimes(1);
  });
  it("two calls in one reply are placed one after the other, after the reply", async () => {
    const place = vi.fn(async (_db: unknown, input: { personName: string }) => ({ vapiCallId: `call-${input.personName}` }));
    const { run, afterReply } = await tools({ post, calls: { place, watch: vi.fn(), pretend: false } });
    for (const personName of ["Casey Lark", "Jordan Pike"]) {
      await run("call_person", { phone: "+15555550142", personName, about: "x", instructions: "Tell them hello there.", who: "customer" });
    }
    expect(place).not.toHaveBeenCalled();
    await afterReply();
    expect(place.mock.calls.map((call) => call[1].personName)).toEqual(["Casey Lark", "Jordan Pike"]);
  });
  it("call_person needs a number, a name and what to say", async () => {
    const place = vi.fn();
    const { run } = await tools({ post, calls: { place, pretend: false } });
    expect((await run("call_person", { personName: "Casey Lark", about: "x", instructions: "Tell them hello there.", who: "customer" })).action?.ok).toBe(false);
    expect((await run("call_person", { phone: "+15555550142", personName: "Casey Lark", about: "", instructions: "hi", who: "customer" })).action?.ok).toBe(false);
    expect(place).not.toHaveBeenCalled();
  });
  it("a call that can't be placed after the reply: the teammate says so in the chat (their regular message, @ the person who asked)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { run, afterReply } = await createMayaTools(fakeDb(true), message, { nowMs: () => NOW, teammate: felix, post,
      calls: { pretend: false, place: async () => { throw new Error("VAPI call failed: invented"); } } });
    await run("call_person", { phone: "+15555550142", personName: "Casey Lark", about: "x", instructions: "Tell them hello there.", who: "customer" });
    await afterReply();
    warn.mockRestore();
    expect(fakes.inserted).toHaveLength(1);
    expect(fakes.inserted[0]).toMatchObject({ channel: "operations", authorName: "Felix", authorRole: "agent",
      body: "@Robin Vale I tried to call Casey Lark but the call didn't go through (VAPI call failed: invented)." });
    expect(fakes.inserted[0].replyToId).toBeUndefined();
    expect(JSON.parse(String(fakes.inserted[0].metadata)).agentCall).toMatchObject({ outcome: "failed", personName: "Casey Lark" });
  });
  it("placeQueuedAgentCall says whether the call was placed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const input = { phone: "+15555550142", personName: "Casey Lark", about: "x", instructions: "Tell them hello there.", audience: "customer" as const, language: "en" as const };
    expect(await placeQueuedAgentCall(fakeDb(), message, felix, input, { post, nowMs: () => NOW, byName: "Felix", pretend: false, watch: () => undefined,
      place: async () => ({ vapiCallId: "call-invented-4" }) })).toBe(true);
    expect(await placeQueuedAgentCall(fakeDb(), message, felix, input, { post, nowMs: () => NOW, byName: "Felix", pretend: false, watch: () => undefined,
      place: async () => { throw new Error("invented"); } })).toBe(false);
    warn.mockRestore();
  });
  // Owner-approved 2026-12-21 (./maya/pageAccess): the same actions everywhere; read tools follow the board's pages.
  it("Maya in Command Chat has the same tools as every board teammate, apart from read tools for pages their board doesn't read", async () => {
    const mine = await createMayaTools(fakeDb(), { ...message, channel: "command" }, { nowMs: () => NOW, teammate: MAYA_TEAMMATE });
    const pageReads = ["schedule_for_day", "team_availability", "payments_check", "quality_check", "sales_check", "hr_check", "ratings", "metrics_report"];
    expect(mine.definitions.map((tool) => tool.name).filter((name) => !pageReads.includes(name))).toEqual((await tools()).definitions.map((tool) => tool.name));
  });
  it("find_team_member reads active cleaners by name (name, phone, language)", async () => {
    const rows = [{ name: "Casey Lark", phone: "+15555550142", language: "en" }];
    const limit = vi.fn(async () => rows);
    const db = { select: vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) })) };
    const { run } = await createMayaTools(db, message, { nowMs: () => NOW, teammate: felix });
    expect(await run("find_team_member", { name: "Casey" })).toEqual({ output: { cleaners: rows, total: 1 } });
    expect(limit).toHaveBeenCalledWith(10);
    expect((await run("find_team_member", { name: " " })).output).toEqual({ error: "Say which name to look for." });
  });
});

describe("live wiring and the AI Calls page", () => {
  it("live: the teammates' tools get the chat's live update and phone notification for the message back", () => {
    // Plans (owner-approved 2026-12-19) add the wake-up after a call; the live update and notification are unchanged.
    expect(read("maya/live.ts")).toContain("createMayaTools(db, message, { teammate, post: { broadcast: deps.broadcast, push: deps.push },");
  });
  it("the teammate's reply is posted first, then the call (also after a failure note)", () => {
    const chat = read("maya/chat.ts");
    const answer = chat.slice(chat.indexOf("async function answerAs("));
    // Plans (owner-approved 2026-12-19): the reply is posted by postReply (with the checklist when a plan was written).
    const reply = answer.indexOf("await postReply(db, message, teammate, result.text");
    expect(reply).toBeGreaterThan(0);
    expect(answer.indexOf("await after();", reply)).toBeGreaterThan(reply);
    expect(answer).toContain("if (!result.ok) { const failed = await fail(result.reason, result.actions); await after(); return failed; }");
  });
  it("the AI Calls page keeps its 3 minutes and its own check (moved into checkAiCall unchanged)", () => {
    const router = read("leadflowCallMatrixRouter.ts");
    expect(router).toContain("maxDurationSeconds: input.maxDurationSeconds ?? 180,");
    expect(router).toContain(".query(({ input }) => checkAiCall(input)),");
    expect(read("../client/src/pages/AiCallsExactLive.tsx")).not.toContain("maxDurationSeconds");
  });
});

describe("the chat shows the recording and transcript", () => {
  it("reads the call result from the message's metadata (and nothing from other messages)", () => {
    expect(agentCallFromMetadata(JSON.stringify({ agentCall: { personName: "Casey Lark", recordingUrl: "https://recordings.invalid/1.wav", transcript: "AI: Hi" } })))
      .toEqual({ personName: "Casey Lark", recordingUrl: "https://recordings.invalid/1.wav", transcript: "AI: Hi" });
    expect(agentCallFromMetadata(JSON.stringify({ mayaActions: [] }))).toBeNull();
    expect(agentCallFromMetadata("not json")).toBeNull();
    expect(agentCallFromMetadata(null)).toBeNull();
  });
  it("the chat message renders the player and transcript under the teammate's words", () => {
    const page = read("../client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("const agentCall = agentCallFromMetadata(message.metadata);");
    expect(page).toContain("{agentCall && <AgentCallResult call={agentCall} />}");
    const card = read("../client/src/baseboard/AgentCallResult.tsx");
    expect(card).toContain("className=\"bb-agent-call-play\"");
    expect(card).toContain("className=\"bb-agent-call-seek\"");
    expect(card).toContain("View transcript");
  });
  it("a call's result always shows the teammate's name and picture (never grouped under the message before)", () => {
    expect(read("../client/src/pages/CommandChatExactLive.tsx")).toContain("if (agentCallFromMetadata(entry.message.metadata)) continue;");
  });
  it("the transcript reads as turns: Ava (the AI caller) and the person called, by first name", () => {
    expect(transcriptTurns("AI: Hi Casey\nAI: It's Ava.\nUser: Thanks\n\nnoise line", "Casey Lark")).toEqual([
      { who: "caller", label: "Ava (AI caller)", text: "Hi Casey It's Ava." },
      { who: "person", label: "Casey", text: "Thanks" },
      { who: "other", label: "", text: "noise line" },
    ]);
    expect(agentCallFromMetadata(JSON.stringify({ agentCall: { personName: "Casey Lark", durationSeconds: 72 } }))?.durationSeconds).toBe(72);
  });
});
