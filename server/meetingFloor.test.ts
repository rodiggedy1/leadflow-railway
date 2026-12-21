// Who has the floor in the morning meeting's live call (owner-approved 2026-12-21, server/maya/meetingFloor.ts): the
// server hands the call over itself, confirms it from Vapi's own reports, runs only the floor holder's requests and
// recovers when a handover can't be confirmed. Offline: Vapi's control address is a fake that records the commands.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { answerMeetingCall, createMeetingPass, doingItText, liveFloorDeps, MEETING_DO_LINE, MEETING_DO_TOOL_NAME, MEETING_TOOL_NAME, meetingMembers, NOT_THIS_CALL,
  sayItYourselfText, type MeetingPass } from "./maya/meeting";
import { carryNote, FLOOR_HANDOFF_TRIES, giveFloor, MEETING_PASS_TOOL_NAME, NOT_FOR_YOU, observeCall, passedOnText, safeControlUrl, type FloorDeps } from "./maya/meetingFloor";

const NOW = Date.parse("2026-12-21T13:00:00Z");
const CONTROL = "https://phone-call-websocket.aws-us-west-2-backend-production1.vapi.ai/call-1/control";
const agents = [
  { key: "sales:Sofia", name: "Sofia", role: "Sales", channel: "sales", report: null, messageId: null },
  { key: "ops:Leela", name: "Leela", role: "Operations", channel: "ops", report: null, messageId: null },
  { key: "payroll:Diego", name: "Diego", role: "Payroll", channel: "payroll", report: null, messageId: null },
];
const SOFIA = "sales:Sofia", LEELA = "ops:Leela", DIEGO = "payroll:Diego";

/** The call's control address, faked: every command is recorded; replies can be scripted. */
function control(replies: Array<{ ok: boolean; status: number; error: string }> = []) {
  const sent: any[] = [];
  const deps: FloorDeps = {
    send: vi.fn(async (url: string, body: Record<string, unknown>) => { sent.push({ url, ...body }); return replies.shift() ?? { ok: true, status: 200, error: "" }; }),
    confirmMs: 40, controlWaitMs: 0, retryMs: 0,
    assistantFor: (member) => ({ name: member.name, invented: true }),
  };
  return { sent, deps };
}

/** A meeting with Sofia first on the line, and the call's first status message (its id and control address). */
function meeting(deps: FloorDeps): MeetingPass {
  const pass = createMeetingPass("Jo Park", meetingMembers(agents, [SOFIA, LEELA, DIEGO]), NOW);
  observeCall(pass, SOFIA, { type: "status-update", status: "in-progress", call: { id: "call-1", monitor: { controlUrl: CONTROL } } }, deps);
  return pass;
}

const started = (name: string) => ({ type: "assistant.started", call: { id: "call-1" }, newAssistant: { name } });
const toolCall = (id: string, name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ type: "tool-calls", call: { id: "call-1", monitor: { controlUrl: CONTROL } }, toolCallList: [{ id, name, parameters: args }], ...extra });
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/** A stand-in for the records: what's posted on the boards, and the teammate's answer. */
function board(reply = "Payroll is on track.") {
  const posted: any[] = [];
  const rows = (list: any[]) => { const query: any = { from: () => query, where: () => query, orderBy: () => query, limit: async () => list }; return query; };
  const db = {
    select: () => rows(posted.length ? [{ body: reply, authorRole: "agent", quickAction: null, mediaUrl: null }] : []),
    insert: () => ({ values: async (value: any) => { posted.push(value); return [{ insertId: 900 + posted.length }]; } }),
  };
  const answer = vi.fn(async () => undefined);
  return { posted, getDb: vi.fn(async () => db), answer };
}

function ask(pass: MeetingPass, agent: string, message: unknown, deps: FloorDeps, records = board()) {
  return answerMeetingCall({ pass: pass.token, agent, message }, records.getDb, { answer: records.answer, broadcast: vi.fn(), floor: deps, waitMs: 1_000 }, NOW);
}

describe("the server hands the call over and confirms it from Vapi", () => {
  it("sends the handoff itself; Vapi accepting it (200) is not confirmation: only Vapi showing the new voice is", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    const handing = giveFloor(pass, LEELA, null, { ...deps, confirmMs: 1_000 });
    await tick();
    expect(sent).toEqual([{ url: CONTROL, type: "handoff", destination: { type: "assistant", assistantName: "Leela", contextEngineeringPlan: { type: "all" } } }]);
    expect(pass.call!.floor).toMatchObject({ key: LEELA, state: "pending" });
    observeCall(pass, LEELA, started("Leela"), deps);
    expect(await handing).toEqual({ ok: true, text: null });
    expect(pass.call!.floor).toMatchObject({ key: LEELA, state: "confirmed" });
  });

  it("a message from the new teammate's own address also confirms it (Vapi may not report the start first)", async () => {
    const { deps } = control();
    const pass = meeting(deps);
    const handing = giveFloor(pass, LEELA, null, { ...deps, confirmMs: 1_000 });
    await tick();
    const records = board();
    const result = await ask(pass, LEELA, toolCall("t1", MEETING_TOOL_NAME, { request: "How many jobs today?" }), deps, records);
    expect(await handing).toEqual({ ok: true, text: null });
    expect(result.results[0].result).toBe("Payroll is on track.");
    expect(records.posted).toEqual([expect.objectContaining({ channel: "ops", body: "@Leela How many jobs today?" })]);
  });

  it("the same teammate already on the line: nothing is sent", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    expect(await giveFloor(pass, SOFIA, null, deps)).toEqual({ ok: true, text: null });
    expect(sent).toEqual([]);
  });

  it("the voices can't hand the call over themselves: no transfers in the squad, and only Vapi's own https address is used", () => {
    const meetingCode = readFileSync("server/maya/meeting.ts", "utf8");
    expect(meetingCode).not.toContain("assistantDestinations");
    expect(safeControlUrl(CONTROL)).toBe(CONTROL);
    expect(safeControlUrl("http://x.vapi.ai/control")).toBeNull();
    expect(safeControlUrl("https://vapi.ai.example.invalid/control")).toBeNull();
    expect(safeControlUrl("https://example.invalid/x.vapi.ai")).toBeNull();
    expect(safeControlUrl(42)).toBeNull();
  });
});

describe("only the teammate with the floor acts (owner-approved 2026-12-21)", () => {
  it("while Leela's update starts, Sofia (still on the line) can't acknowledge, post or act; Leela gets the words once she's on", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    const handing = giveFloor(pass, LEELA, null, { ...deps, confirmMs: 1_000 });
    await tick();
    const records = board();
    const result = await ask(pass, SOFIA, toolCall("s1", MEETING_DO_TOOL_NAME, { request: "move Sadie to 10:30" }), deps, records);
    expect(result.results).toEqual([{ toolCallId: "s1", result: passedOnText("Leela") }]);
    expect(records.getDb).not.toHaveBeenCalled();
    expect(records.posted).toEqual([]);
    expect(records.answer).not.toHaveBeenCalled();
    expect(sent.filter((one) => one.type === "say")).toEqual([]);
    observeCall(pass, LEELA, started("Leela"), deps);
    await handing;
    await tick();
    expect(sent.at(-1)).toEqual({ url: CONTROL, type: "add-message", message: { role: "system", content: carryNote("Jo Park", "move Sadie to 10:30") }, triggerResponseEnabled: true });
  });

  it("the holder's instruction: the owner's line is said by the meeting first, then it's done on their board, and the call doesn't wait", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    const records = board();
    let posted = -1;
    deps.send = vi.fn(async (url: string, body: Record<string, unknown>) => { sent.push({ url, ...body }); posted = records.posted.length; return { ok: true, status: 200, error: "" }; });
    const result = await ask(pass, SOFIA, toolCall("d1", MEETING_DO_TOOL_NAME, { request: "yes, text the customer" }), deps, records);
    expect(sent).toEqual([{ url: CONTROL, type: "say", content: MEETING_DO_LINE }]);
    expect(posted).toBe(0);
    expect(records.posted).toEqual([expect.objectContaining({ channel: "sales", body: "@Sofia yes, text the customer" })]);
    expect(records.answer).toHaveBeenCalledTimes(1);
    expect(result.results).toEqual([{ toolCallId: "d1", result: doingItText(pass.members[0]) }]);
  });

  it("the holder's question: \"One moment.\" is said by the meeting, then the answer is the result", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    const result = await ask(pass, SOFIA, toolCall("q1", MEETING_TOOL_NAME, { request: "how's payroll?" }), deps);
    expect(sent).toEqual([{ url: CONTROL, type: "say", content: "One moment." }]);
    expect(result.results).toEqual([{ toolCallId: "q1", result: "Payroll is on track." }]);
  });

  it("a request already handled (Vapi sent it twice) runs once", async () => {
    const { deps } = control();
    const pass = meeting(deps);
    const records = board();
    const message = toolCall("dup", MEETING_DO_TOOL_NAME, { request: "send it" });
    await ask(pass, SOFIA, message, deps, records);
    const again = await ask(pass, SOFIA, message, deps, records);
    expect(again.results).toEqual([{ toolCallId: "dup", result: NOT_FOR_YOU }]);
    expect(records.posted).toHaveLength(1);
  });

  it("a request from before the holder's turn began is stale: nothing done", async () => {
    const { deps } = control();
    const pass = meeting(deps);
    const records = board();
    const result = await ask(pass, SOFIA, toolCall("old", MEETING_DO_TOOL_NAME, { request: "send it" }, { timestamp: NOW - 60_000 }), deps, records);
    expect(result.results).toEqual([{ toolCallId: "old", result: NOT_FOR_YOU }]);
    expect(records.posted).toEqual([]);
  });

  it("a request from another call is ignored", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    const records = board();
    const result = await ask(pass, SOFIA, { ...toolCall("x1", MEETING_DO_TOOL_NAME, { request: "send it" }), call: { id: "call-2" } }, deps, records);
    expect(result.results).toEqual([{ toolCallId: "x1", result: NOT_THIS_CALL }]);
    expect(records.posted).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("someone other than the holder on the line (Vapi moved the call): the server's floor stands and the words go to the holder", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    const records = board();
    const result = await ask(pass, DIEGO, toolCall("w1", MEETING_DO_TOOL_NAME, { request: "approve the pay change" }), deps, records);
    expect(result.results).toEqual([{ toolCallId: "w1", result: passedOnText("Sofia") }]);
    expect(records.posted).toEqual([]);
    await tick();
    expect(sent[0]).toMatchObject({ type: "handoff", destination: { assistantName: "Sofia" } });
    observeCall(pass, SOFIA, started("Sofia"), deps);
    await tick();
    expect(sent.at(-1)).toMatchObject({ type: "add-message", message: { content: carryNote("Jo Park", "approve the pay change") } });
  });
});

describe("a question for another teammate goes through the meeting (owner-approved 2026-12-21)", () => {
  it("\"Diego, how's payroll?\" while Leela has the floor: Diego is handed the call and gets the question, without repeating it", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    const toLeela = giveFloor(pass, LEELA, null, { ...deps, confirmMs: 1_000 });
    await tick();
    observeCall(pass, LEELA, started("Leela"), deps);
    await toLeela;
    sent.length = 0;
    const passed = await ask(pass, LEELA, toolCall("p1", MEETING_PASS_TOOL_NAME, { to: "Diego", request: "how's payroll?" }), deps);
    expect(passed.results).toEqual([{ toolCallId: "p1", result: "Passed to Diego. Say nothing." }]);
    await tick();
    expect(sent).toEqual([{ url: CONTROL, type: "handoff", destination: { type: "assistant", assistantName: "Diego", contextEngineeringPlan: { type: "all" } } }]);
    // Leela, still on the line until the handover lands, can't answer it.
    const records = board();
    expect((await ask(pass, LEELA, toolCall("l2", MEETING_TOOL_NAME, { request: "how's payroll?" }), deps, records)).results[0].result).toBe(NOT_FOR_YOU);
    observeCall(pass, DIEGO, started("Diego"), deps);
    await tick();
    expect(sent.at(-1)).toEqual({ url: CONTROL, type: "add-message", message: { role: "system", content: carryNote("Jo Park", "how's payroll?") }, triggerResponseEnabled: true });
    const answered = await ask(pass, DIEGO, toolCall("d2", MEETING_TOOL_NAME, { request: "how's payroll?" }), deps, records);
    expect(answered.results[0].result).toBe("Payroll is on track.");
    expect(records.posted).toEqual([expect.objectContaining({ channel: "payroll", body: "@Diego how's payroll?" })]);
  });

  it("a name not in the meeting, or the teammate themselves: nothing is handed over", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    expect((await ask(pass, SOFIA, toolCall("n1", MEETING_PASS_TOOL_NAME, { to: "Zed", request: "hi" }), deps)).results[0].result).toBe("Zed isn't in this meeting. Say so in a few words.");
    expect((await ask(pass, SOFIA, toolCall("n2", MEETING_PASS_TOOL_NAME, { to: "Sofia", request: "hi" }), deps)).results[0].result).toBe("That's you: answer it yourself, following your rules.");
    await tick();
    expect(sent).toEqual([]);
  });
});

describe("a handover that can't be confirmed recovers (owner-approved 2026-12-21)", () => {
  it("tried once more, then the floor goes back to whoever is on the line, the waiting question gets a sorry, and the meeting isn't stuck", async () => {
    const { sent, deps } = control();
    const pass = meeting(deps);
    const result = await giveFloor(pass, DIEGO, "how's payroll?", deps);
    expect(result).toEqual({ ok: false, text: "Couldn't hand the call to Diego. Call on them again, or ask your question again." });
    expect(sent.filter((one) => one.type === "handoff")).toHaveLength(FLOOR_HANDOFF_TRIES);
    expect(pass.call!.floor).toMatchObject({ key: SOFIA, state: "confirmed" });
    await tick();
    expect(sent.at(-1)).toEqual({ url: CONTROL, type: "say", content: "Sorry, I couldn't bring Diego in. Please ask again." });
    // Sofia, really on the line, can take requests again.
    const records = board();
    expect((await ask(pass, SOFIA, toolCall("after", MEETING_TOOL_NAME, { request: "how's payroll?" }), deps, records)).results[0].result).toBe("Payroll is on track.");
  });

  it("the name not taken: the voice is sent in full (documented for handoffs); a passing 500 is tried once more", async () => {
    const { sent, deps } = control([{ ok: false, status: 500, error: "failed to route call" }, { ok: false, status: 400, error: "invalid destination" }, { ok: true, status: 200, error: "" }]);
    const pass = meeting(deps);
    const handing = giveFloor(pass, LEELA, null, { ...deps, confirmMs: 1_000 });
    await tick(20);
    expect(sent.map((one) => one.destination?.assistantName ?? one.destination?.assistant?.name)).toEqual(["Leela", "Leela", "Leela"]);
    expect(sent[2].destination).toEqual({ type: "assistant", assistant: { name: "Leela", invented: true }, contextEngineeringPlan: { type: "all" } });
    observeCall(pass, LEELA, started("Leela"), deps);
    expect((await handing).ok).toBe(true);
    expect(pass.call!.inline).toBe(true);
  });

  it("the call has ended (Vapi: Not Active): no more commands, nothing to say", async () => {
    const { sent, deps } = control([{ ok: false, status: 400, error: "Call `call-1` Not Active" }]);
    const pass = meeting(deps);
    expect(await giveFloor(pass, LEELA, "hi", deps)).toEqual({ ok: false, text: null });
    expect(sent).toHaveLength(1);
    expect(pass.call!.ended).toBe(true);
  });

  it("no control of the call: the request still runs for the holder and the voice says the line itself", async () => {
    const { deps } = control();
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, [SOFIA, LEELA]), NOW);
    const records = board();
    const result = await ask(pass, SOFIA, { type: "tool-calls", call: { id: "call-1" }, toolCallList: [{ id: "d9", name: MEETING_DO_TOOL_NAME, parameters: { request: "send it" } }] }, deps, records);
    expect(result.results).toEqual([{ toolCallId: "d9", result: sayItYourselfText(pass.members[0]) }]);
    expect(records.posted).toHaveLength(1);
  });
});

describe("the control address is used from the server only, with the public key", () => {
  const saved = process.env.VAPI_PUBLIC_KEY;
  afterEach(() => { vi.unstubAllGlobals(); if (saved === undefined) delete process.env.VAPI_PUBLIC_KEY; else process.env.VAPI_PUBLIC_KEY = saved; });

  it("POSTs JSON to the call's control address with the public key; a network failure is reported, never thrown", async () => {
    process.env.VAPI_PUBLIC_KEY = "invented-public-key";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const deps = liveFloorDeps(null);
    expect(await deps.send(CONTROL, { type: "say", content: "One moment." })).toEqual({ ok: true, status: 200, error: "" });
    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe(CONTROL);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: "Bearer invented-public-key", "Content-Type": "application/json" });
    expect(JSON.parse(init.body)).toEqual({ type: "say", content: "One moment." });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("invented outage"); }));
    expect(await deps.send(CONTROL, { type: "say", content: "x" })).toEqual({ ok: false, status: 0, error: "invented outage" });
  });

  it("the page never gets the control address: the screen only names the update that started", () => {
    const router = readFileSync("server/morningUpdateRouter.ts", "utf8");
    expect(router).toContain("meetingFloor: opsChatProcedure.input(z.object({ pass: z.string().max(200), key: z.string().max(200) }))");
    expect(router).toContain("return { ok: result.ok, text: result.text };");
    const talk = readFileSync("client/src/baseboard/useMeetingTalk.ts", "utf8");
    expect(talk).not.toMatch(/controlUrl|handoff/);
  });
});
