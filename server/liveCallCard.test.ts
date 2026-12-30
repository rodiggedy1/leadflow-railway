/**
 * The live call card (owner-approved 2026-12-30: "when the ai is on a call … a cooler experience"): while a board teammate's
 * call rings and runs, the board shows it (who, a timer, who is talking, the last lines said); when it ends, the usual
 * result message takes its place. Offline, invented people and numbers, fakes only: nothing is ever dialled.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const fakes = vi.hoisted(() => ({ broadcast: vi.fn(), push: vi.fn(), inserted: [] as Record<string, unknown>[] }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { addLiveCall, clearLiveCallsForTests, endLiveCall, lastLines, liveCallAnswered, liveCallsFor, noteLiveCallUpdate } from "./maya/liveCalls";
import { startAgentCall, watchAgentCall, type AgentCallCheck } from "./maya/calls";
import type { ChatRow, Teammate } from "./maya/chat";
import { LiveCallDock, callClock, liveCallStatus, liveCallTitle, type LiveCall } from "../client/src/baseboard/LiveCallCard";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");
const NOW = Date.parse("2026-12-30T15:00:00Z");
const message: ChatRow = { id: 88, channel: "operations", cleanerJobId: null, dmThread: null, authorName: "Robin Vale", authorRole: "office",
  body: "@Felix can you call Casey Lark and let them know the team is running early?", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
const felix: Teammate = { name: "Felix", role: "Operations", channel: "operations", place: "the Operations board" };
const check = (status: AgentCallCheck["status"], extra: Partial<AgentCallCheck> = {}): AgentCallCheck =>
  ({ status, endedReason: null, summary: null, transcript: null, durationSeconds: null, recordingUrl: null, ...extra });
function fakeDb() {
  return {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    insert: () => ({ values: async (row: Record<string, unknown>) => { fakes.inserted.push(row); return [{ insertId: 900 + fakes.inserted.length }]; } }),
  };
}
const post = { broadcast: fakes.broadcast, push: fakes.push };
const vapi = (type: string, extra: Record<string, unknown>, id = "call-invented-7") => ({ type, call: { id }, ...extra });

beforeEach(() => { vi.clearAllMocks(); fakes.inserted.length = 0; clearLiveCallsForTests(); });

describe("the live call list (memory only)", () => {
  it("a call shows where it was asked (and on the board) while it rings, then live with who is talking and the last 3 lines", () => {
    addLiveCall("call-invented-7", { keys: ["thread:55", "operations"], teammate: "Felix", personName: "Casey Lark", about: "Team arriving at 10:10" }, NOW);
    expect(liveCallsFor("operations", NOW)).toMatchObject([{ state: "ringing", personName: "Casey Lark", lines: [], liveForMs: 0 }]);
    expect(liveCallsFor("thread:55", NOW)).toHaveLength(1);
    expect(liveCallsFor("command", NOW)).toEqual([]);
    expect(noteLiveCallUpdate(vapi("status-update", { status: "in-progress" }), NOW + 4_000)).toBe(true);
    expect(noteLiveCallUpdate(vapi("speech-update", { role: "user", status: "started" }), NOW + 9_000)).toBe(true);
    expect(noteLiveCallUpdate(vapi("conversation-update", { messages: [
      { role: "system", message: "You are Ava…" },
      { role: "bot", message: "Hi Casey, it's Ava from Maids in Black." },
      { role: "bot", message: "Your team can be there at 10:10. Is that okay?" },
      { role: "tool_calls", toolCalls: [] },
      { role: "user", message: "Sure,   that's fine." },
      { role: "user", message: "I'll leave the side door open." },
    ] }), NOW + 10_000)).toBe(true);
    const [live] = liveCallsFor("operations", NOW + 14_000);
    expect(live).toMatchObject({ state: "live", speaking: "person", liveForMs: 10_000 });
    expect(live.lines).toEqual([
      { who: "ai", text: "Your team can be there at 10:10. Is that okay?" },
      { who: "person", text: "Sure, that's fine." },
      { who: "person", text: "I'll leave the side door open." },
    ]);
    expect(noteLiveCallUpdate(vapi("speech-update", { role: "user", status: "stopped" }))).toBe(true);
    expect(liveCallsFor("operations")[0].speaking).toBeNull();
    // Ended: off the board (the result message takes its place).
    noteLiveCallUpdate(vapi("status-update", { status: "ended" }));
    expect(liveCallsFor("operations")).toEqual([]);
  });
  it("other calls' updates (Madison's, the AI Calls page's) are ignored and change nothing", () => {
    addLiveCall("call-invented-7", { keys: ["operations"], teammate: "Felix", personName: "Casey Lark", about: "x" }, NOW);
    expect(noteLiveCallUpdate(vapi("status-update", { status: "in-progress" }, "someone-else"))).toBe(false);
    expect(noteLiveCallUpdate(vapi("conversation-update", { messages: [{ role: "user", message: "hi" }] }, "someone-else"))).toBe(false);
    expect(noteLiveCallUpdate(undefined)).toBe(false);
    expect(noteLiveCallUpdate({ type: "end-of-call-report", call: { id: "call-invented-7" } })).toBe(false);
    expect(liveCallsFor("operations", NOW)[0]).toMatchObject({ state: "ringing", lines: [] });
  });
  it("long lines are cut, never kept past 25 minutes, and the same call is added once", () => {
    expect(lastLines([{ role: "assistant", content: "x".repeat(400) }])[0].text).toHaveLength(240);
    expect(lastLines("nope")).toEqual([]);
    addLiveCall("a", { keys: ["operations"], teammate: "Felix", personName: "Casey Lark", about: "first" }, NOW);
    addLiveCall("a", { keys: ["operations"], teammate: "Felix", personName: "Casey Lark", about: "second" }, NOW);
    expect(liveCallsFor("operations", NOW)).toHaveLength(1);
    expect(liveCallsFor("operations", NOW)[0].about).toBe("first");
    expect(liveCallsFor("operations", NOW + 26 * 60_000)).toEqual([]);
    addLiveCall("b", { keys: ["operations"], teammate: "Felix", personName: "Casey Lark", about: "x" }, NOW);
    liveCallAnswered("b", NOW + 1_000);
    endLiveCall("b");
    expect(liveCallsFor("operations", NOW)).toEqual([]);
  });
});

describe("the call itself feeds the card", () => {
  it("placed: ringing on the board; its check says answered: live; the result posted: gone", async () => {
    let job: (() => Promise<unknown>) | null = null;
    const checks = [check("ringing"), check("in_progress"), check("completed", { summary: "Casey is fine with 10:10." })];
    await startAgentCall(fakeDb(), message, felix, { phone: "+15555550142", personName: "Casey Lark", about: "Team arriving at 10:10",
      instructions: "Let Casey know the team can be there at 10:10.", audience: "customer", language: "en" },
    { post, nowMs: () => NOW, byName: "Felix", place: async () => ({ vapiCallId: "call-invented-8" }), pretend: false,
      check: async () => checks.shift()!, watch: (run) => { job = run; } });
    expect(liveCallsFor("operations", NOW)).toMatchObject([{ id: "call-invented-8", teammate: "Felix", personName: "Casey Lark", state: "ringing", about: "Team arriving at 10:10" }]);
    vi.useFakeTimers();
    const done = job!();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(liveCallsFor("operations", NOW)[0].state).toBe("ringing");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(liveCallsFor("operations", NOW)[0].state).toBe("live");
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    vi.useRealTimers();
    expect(liveCallsFor("operations", NOW)).toEqual([]);
    expect(fakes.inserted).toHaveLength(1);
    expect(fakes.inserted[0]).toMatchObject({ channel: "operations", body: "@Robin Vale I called Casey Lark. Casey is fine with 10:10." });
  });
  it("a call that never reports back is taken off when the wait gives up", async () => {
    addLiveCall("call-invented-9", { keys: ["operations"], teammate: "Felix", personName: "Casey Lark", about: "x" }, NOW);
    let clock = NOW;
    await watchAgentCall({ vapiCallId: "call-invented-9", personName: "Casey Lark", phone: "1", requester: "" },
      { check: async () => check("in_progress"), post: async () => undefined, sleep: async (ms) => { clock += ms; }, now: () => clock, everyMs: 10_000, forMs: 30_000 });
    expect(liveCallsFor("operations", NOW)).toEqual([]);
  });
});

describe("wiring", () => {
  it("the Vapi webhook passes every message to the card first, and changes nothing else", () => {
    const hook = read("vapiWebhook.ts");
    const at = hook.indexOf("noteLiveCallUpdate(message);");
    expect(at).toBeGreaterThan(hook.indexOf('return res.status(400).json({ error: "Missing message.type" });'));
    expect(at).toBeLessThan(hook.indexOf('if (msgType === "tool-calls") {'));
    expect(hook.match(/noteLiveCallUpdate/g)).toHaveLength(2); // the import and the one call
  });
  it("no Vapi setting changes: the call is placed exactly as before (no serverMessages, no server URL)", () => {
    const router = read("leadflowCallMatrixRouter.ts");
    expect(router).not.toContain("serverMessages");
    expect(router).not.toMatch(/server:\s*\{/);
  });
  it("the chat's typing check carries the calls, and the board and thread show them above the typing box", () => {
    expect(read("opsChatRouter.ts")).toContain("const calls = liveCallsFor(input.channelKey);");
    const page = read("../client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("<LiveCallDock calls={commandTypers.calls ?? []}");
    expect(page).toContain("<LiveCallDock calls={typers.calls ?? []}");
    expect(page).toContain("<LiveCallFaceLabel call={onCall} />");
  });
});

describe("the card", () => {
  beforeEach(() => vi.stubGlobal("React", React));
  const ringing: LiveCall = { id: "c1", teammate: "Maya", personName: "Nora Fictional", about: "Team arriving at 10:10 instead of 10:30", state: "ringing", speaking: null, lines: [] };
  it("ringing: who she's calling, Ringing…, what it's about", () => {
    const html = renderToStaticMarkup(createElement(LiveCallDock, { calls: [ringing] }));
    expect(html).toContain("bb-live-call is-ringing");
    expect(html).toContain("Maya is calling Nora Fictional");
    expect(html).toContain("Ringing…");
    expect(html).toContain("Team arriving at 10:10 instead of 10:30");
    expect(html).not.toContain("bb-live-call-lines");
  });
  it("live: the timer, who is talking, the last lines with first names", () => {
    const live: LiveCall = { ...ringing, state: "live", speaking: "person", liveForMs: 23_000,
      lines: [{ who: "ai", text: "Is 10:10 okay?" }, { who: "person", text: "That's fine!" }] };
    expect(liveCallTitle(live)).toBe("Maya is on a call with Nora Fictional");
    expect(liveCallStatus(live, 23_000)).toBe("0:23 · Nora is talking");
    expect(liveCallStatus({ ...live, speaking: "ai" }, 83_000)).toBe("1:23 · Maya is talking");
    expect(liveCallStatus({ ...live, speaking: null }, 5_000)).toBe("0:05");
    const html = renderToStaticMarkup(createElement(LiveCallDock, { calls: [live] }));
    expect(html).toContain("bb-live-call is-live is-talking");
    expect(html).toContain("<b>Maya</b><span>Is 10:10 okay?</span>");
    expect(html).toContain("<b>Nora</b><span>That&#x27;s fine!</span>");
    expect(html).toContain("0:23 · Nora is talking");
  });
  it("nothing when there's no call; staging says it's pretend", () => {
    expect(renderToStaticMarkup(createElement(LiveCallDock, { calls: [] }))).toBe("");
    expect(renderToStaticMarkup(createElement(LiveCallDock, { calls: [{ ...ringing, pretend: true }] }))).toContain("pretend call");
    expect(callClock(605_000)).toBe("10:05");
  });
});
