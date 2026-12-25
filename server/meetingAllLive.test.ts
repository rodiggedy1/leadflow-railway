// Morning meeting, all live (owner-approved 2026-12-22, "why cant it all be live?"): no recordings in the meeting. Opening
// it starts the live call with Maya on the line first; she says her opening, and each teammate gives their update live
// when it's their turn. The server keeps whose turn it is and hands the call over itself.
// Offline; invented teammates; the live call's control address is a fake (nothing is sent anywhere).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  answerMeetingCall, buildMeetingSquad, CARRY_ON, carryOnWords, createMeetingPass, EVERYONE_LINE, MEETING_MOVE_TOOL_NAME, meetingMembers, MOVE_DONE,
  moveResult, nextTurn, spokenAs, turnWords, typedTurn, YOUR_TURN,
} from "./maya/meeting";
import { observeCall, type FloorDeps } from "./maya/meetingFloor";

const NOW = Date.parse("2026-12-22T13:00:00Z");
const report = (name: string) => ({
  date: "2026-12-22", name, channel: "c", role: "", forPerson: "Jo Park", status: "needs_attention" as const, title: "Two things",
  intro: "Morning.", spoken: `${name} here: two things need you today.`, checks: [{ text: "Invented check", ok: true }], audioUrl: null, seconds: null, at: NOW,
});
const agents = [
  { key: "command:Maya", name: "Maya", role: "Operations", channel: "command", report: report("Maya"), messageId: 40 },
  { key: "hiring:Amara", name: "Amara", role: "Hiring", channel: "hiring", report: report("Amara"), messageId: 41 },
  { key: "sales:Leela", name: "Leela", role: "Sales", channel: "sales", report: null, messageId: null },
  { key: "payroll:Diego", name: "Diego", role: "Payroll", channel: "payroll", report: report("Diego"), messageId: 42 },
];
const KEYS = agents.map((agent) => agent.key);
const newPass = (first: string | null = "command:Maya") => createMeetingPass("Jo Park", meetingMembers(agents, KEYS), NOW, first);
const fakeControl = () => {
  const sent: Array<Record<string, unknown>> = [];
  const deps: FloorDeps = { send: vi.fn(async (_url: string, body: Record<string, unknown>) => { sent.push(body); return { ok: true, status: 200, error: "" }; }), confirmMs: 50, controlWaitMs: 0, retryMs: 0 };
  return { sent, deps };
};
const onCall = (pass: ReturnType<typeof newPass>) => { pass.call!.controlUrl = "https://phone-control.vapi.ai/invented"; pass.call!.id = "call-1"; };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("whose turn it is (the server keeps it)", () => {
  it("next goes through the page in order, skips teammates with no update, then says that's everyone", () => {
    const pass = newPass();
    const order: string[] = [];
    for (;;) {
      const turn = nextTurn(pass, "next");
      if (turn.kind === "say") { expect(turn.line).toBe(EVERYONE_LINE); break; }
      order.push(turn.member.name);
    }
    expect(order).toEqual(["Maya", "Amara", "Diego"]);
  });

  it("a name gives that teammate the turn (first name, any case), and next goes on from them", () => {
    const pass = newPass();
    expect(nextTurn(pass, "amara")).toMatchObject({ kind: "give", carryOn: false, member: { name: "Amara" } });
    expect(nextTurn(pass, "next")).toMatchObject({ kind: "give", member: { name: "Diego" } });
  });

  it("someone with no update, or not in the meeting, is said plainly and the turn stays", () => {
    const pass = newPass();
    nextTurn(pass, "Amara");
    expect(nextTurn(pass, "Leela")).toEqual({ kind: "say", line: "Leela has no update today." });
    expect(nextTurn(pass, "Felix")).toEqual({ kind: "say", line: "Felix isn't in this meeting." });
    expect(pass.turn).toBe("hiring:Amara");
  });

  it("carry on goes back to whoever's update was cut off; with none under way it's the next one", () => {
    const pass = newPass();
    expect(nextTurn(pass, "carry_on")).toMatchObject({ kind: "give", carryOn: false, member: { name: "Maya" } });
    expect(nextTurn(pass, "carry on")).toMatchObject({ kind: "give", carryOn: true, member: { name: "Maya" } });
  });
});

describe("move_meeting in the live call", () => {
  const call = (id: string, to: string) => ({ id, name: MEETING_MOVE_TOOL_NAME, request: "", to });

  it("the voice on the line whose turn it is gives its update now (it isn't told to say nothing)", () => {
    const pass = newPass();
    const { deps } = fakeControl();
    expect(moveResult(pass, "command:Maya", call("m1", "next"), deps)).toEqual({ toolCallId: "m1", result: YOUR_TURN });
    expect(moveResult(pass, "command:Maya", call("m2", "carry_on"), deps)).toEqual({ toolCallId: "m2", result: CARRY_ON });
    expect(deps.send).not.toHaveBeenCalled();
    // The same request twice (Vapi can resend): handled once.
    expect(moveResult(pass, "command:Maya", call("m1", "next"), deps)).toEqual(spokenAs("m1", MOVE_DONE));
  });

  it("another teammate's turn: this voice says nothing, the server hands them the call and gives them their turn", async () => {
    const pass = newPass();
    onCall(pass);
    const { sent, deps } = fakeControl();
    expect(moveResult(pass, "command:Maya", call("m3", "Diego"), deps)).toEqual(spokenAs("m3", "Passed to Diego. Say nothing."));
    await tick();
    expect(sent[0]).toMatchObject({ type: "handoff", destination: { type: "assistant", assistantName: "Diego" } });
    // Vapi shows Diego on the line: he's given his turn, as the person's words, and answers by giving his update.
    observeCall(pass, "payroll:Diego", { type: "assistant.started", newAssistant: { name: "Diego" }, call: { id: "call-1" } }, deps);
    await tick();
    expect(sent[1]).toEqual({ type: "add-message", message: { role: "user", content: turnWords({ name: "Diego" }) }, triggerResponseEnabled: true });
    expect(turnWords({ name: "Diego" })).toBe("Diego, your turn: please give your morning update.");
    expect(carryOnWords({ name: "Diego" })).toBe("Diego, please carry on with your update from where you stopped.");
  });

  it("that's everyone, or someone with no update: said in the call by the voice on the line", () => {
    const pass = newPass();
    const { deps } = fakeControl();
    nextTurn(pass, "Diego");
    expect(moveResult(pass, "payroll:Diego", call("m4", "next"), deps)).toEqual(spokenAs("m4", "Said for you. Say nothing.", EVERYONE_LINE));
    expect(moveResult(pass, "payroll:Diego", call("m5", "Leela"), deps)).toEqual(spokenAs("m5", "Said for you. Say nothing.", "Leela has no update today."));
  });

  it("through the call's own route: nothing is posted on a board and no records are read", async () => {
    const pass = newPass();
    const answer = vi.fn(async () => undefined);
    const getDb = vi.fn(async () => ({}));
    const message = { type: "tool-calls", toolCallList: [{ id: "m6", function: { name: MEETING_MOVE_TOOL_NAME, arguments: { to: "Maya" } } }] };
    const result = await answerMeetingCall({ pass: pass.token, agent: "command:Maya", message }, getDb, { answer, broadcast: vi.fn() }, NOW);
    expect(result).toEqual({ results: [{ toolCallId: "m6", result: YOUR_TURN }] });
    expect(answer).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("a typed move (Ask the team…)", () => {
  it("with the live call on, the turn is given in the call; the transcript gets a short line", async () => {
    const pass = newPass();
    onCall(pass);
    const { sent, deps } = fakeControl();
    expect(await typedTurn(pass, "Amara", deps)).toBe("Amara's turn.");
    await tick();
    expect(sent[0]).toMatchObject({ type: "handoff", destination: { assistantName: "Amara" } });
    nextTurn(pass, "Diego");
    expect(await typedTurn(pass, "next", deps)).toBe(EVERYONE_LINE);
    expect(sent.at(-1)).toEqual({ type: "say", content: EVERYONE_LINE });
  });

  it("with the call off, nothing changes and it says how to start it", async () => {
    const pass = newPass();
    const { deps } = fakeControl();
    expect(await typedTurn(pass, "Amara", deps)).toBe("The live call is off. Press Mic to start it.");
    expect(pass.turn).toBeNull();
    expect(deps.send).not.toHaveBeenCalled();
  });
});

describe("the call starts with Maya on the line", () => {
  it("Maya is first in the squad and has the floor; the others follow in page order", () => {
    const pass = newPass("command:Maya");
    const squad = buildMeetingSquad(pass, "https://quote.example.invalid") as any;
    expect(squad.members.map((member: any) => member.assistant.name)).toEqual(["Maya", "Amara", "Leela", "Diego"]);
    expect(pass.call?.floor.key).toBe("command:Maya");
    // Members stay in page order, so "next" follows the page.
    expect(pass.members.map((member) => member.name)).toEqual(["Maya", "Amara", "Leela", "Diego"]);
    const other = createMeetingPass("Jo Park", meetingMembers(agents, KEYS), NOW, "payroll:Diego");
    expect((buildMeetingSquad(other, "https://quote.example.invalid") as any).members[0].assistant.name).toBe("Diego");
    const none = createMeetingPass("Jo Park", meetingMembers(agents, KEYS), NOW);
    expect((buildMeetingSquad(none, "https://quote.example.invalid") as any).members[0].assistant.name).toBe("Maya");
  });

  it("every voice still waits for you; Maya's opening is said by the screen once the call connects", () => {
    const squad = buildMeetingSquad(newPass(), "https://quote.example.invalid") as any;
    for (const member of squad.members) expect(member.assistant.firstMessageMode).toBe("assistant-waits-for-user");
    const hook = readFileSync(new URL("../client/src/baseboard/useMeetingTalk.ts", import.meta.url), "utf8");
    expect(hook).toMatch(/call\.on\("call-start", \(\) => \{[\s\S]*?setStatus\("on"\);[\s\S]*?call\.say\(sayDatesAndTimes\(opening\), false, true\);/);
    // Once per meeting (a call started again doesn't say it twice); ending the meeting resets it.
    expect(hook).toContain("opened.current = true;");
    expect(hook).toMatch(/const end = \(\) => \{\s*stopCall\(\);\s*opened\.current = false;/);
    // One pass: the screen's cards wait while a call is starting.
    expect(hook).toContain("if (pass.current || following.current || starting.current) return;");
    expect(hook).toContain("first: firstKey ? meetingAgentKey(firstKey) : undefined");
    const router = readFileSync(new URL("./morningUpdateRouter.ts", import.meta.url), "utf8");
    expect(router).toContain("const pass = createMeetingPass(person, members, Date.now(), input.first ?? null);");
  });
});

describe("unchanged around it", () => {
  const home = readFileSync(new URL("../client/src/pages/BaseboardHome.tsx", import.meta.url), "utf8");
  it("Home's own update players are unchanged (play one, play all, pause) and the meeting no longer drives them", () => {
    expect(home).toContain("playUpdate, playAll, playList, stopAll, hold, carryOn };");
    expect(home).toContain("<VoicePill");
    expect(home).not.toMatch(/voice\.playList\(\[/);
  });
  it("questions, instructions and passing a question to a teammate work as before", () => {
    const meeting = readFileSync(new URL("./maya/meeting.ts", import.meta.url), "utf8");
    expect(meeting).toContain("if (call.name === MEETING_PASS_TOOL_NAME) { results.push(passResult(call.id, passToTeammate(pass, member.key, call.id, call.to, call.request, input.message, floor))); continue; }");
    expect(meeting).toContain("const checked = checkRequest(pass, member.key, call.id, call.request, input.message, floor);");
    expect(meeting).toContain("const answer = await relayToAgent(db, pass, member, call.request, deps, { doIt });");
  });
});
