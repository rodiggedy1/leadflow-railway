// Morning meeting (owner-approved 2026-12-22): "i can hear their instructions to themselves" and "we need a clearer way to
// know that they are still engaged". The meeting's notes to the voices are never spoken, a handed-over question arrives
// as the owner's own words, and the teammate whose turn it is shows "Listening" or "Checking…". Offline only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { doingItText, isMeetingNote, MEETING_ENDED, MOVE_DONE, NOT_THIS_CALL, sayItYourselfText, spokenAs } from "./maya/meeting";
import { carryMessage, NOT_FOR_YOU, passedOnText } from "./maya/meetingFloor";
import { meetingTileState } from "../client/src/baseboard/morningMeeting";

const MEETING = readFileSync(new URL("./maya/meeting.ts", import.meta.url), "utf8");
const FLOOR = readFileSync(new URL("./maya/meetingFloor.ts", import.meta.url), "utf8");
const HOOK = readFileSync(new URL("../client/src/baseboard/useMeetingTalk.ts", import.meta.url), "utf8");
const SCREEN = readFileSync(new URL("../client/src/baseboard/MorningMeeting.tsx", import.meta.url), "utf8");
const ANSWER = MEETING.slice(MEETING.indexOf("export async function answerMeetingCall("), MEETING.indexOf("export function doingItText("));
const place = { place: "the Sales board" };

describe("the meeting's notes to the voices are never spoken", () => {
  it("a note comes with what the call says instead (Vapi request-complete, as the assistant): nothing", () => {
    expect(spokenAs("t1", MOVE_DONE)).toEqual({ toolCallId: "t1", result: MOVE_DONE, message: { type: "request-complete", role: "assistant", content: "" } });
    expect(spokenAs("t2", sayItYourselfText(place), "On it.").message?.content).toBe("On it.");
  });

  it("every note the meeting sends a voice is recognised as a note", () => {
    for (const note of [MOVE_DONE, NOT_THIS_CALL, NOT_FOR_YOU, passedOnText("Diego"), "Passed to Diego. Say nothing.", doingItText(place)]) {
      expect(isMeetingNote(note)).toBe(true);
    }
    expect(isMeetingNote("Payroll is on track.")).toBe(false);
    expect(isMeetingNote("That's you: answer it yourself, following your rules.")).toBe(false);
  });

  it("in the call's requests, every note goes out with nothing to say; only real answers are left to the voice", () => {
    expect(ANSWER).toContain("results.push(spokenAs(call.id, MEETING_ENDED, MEETING_ENDED))");
    expect(ANSWER).toContain("results.push(spokenAs(call.id, NOT_THIS_CALL))");
    // All live (owner-approved 2026-12-22): a move gives the turn (./maya/meeting moveResult, tested in meetingAllLive).
    expect(ANSWER).toContain("results.push(moveResult(pass, member.key, call, floor))");
    expect(ANSWER).toContain("results.push(passResult(call.id, passToTeammate(");
    expect(ANSWER).toContain("results.push(spokenAs(call.id, checked.result))");
    expect(ANSWER).toContain('spokenAs(call.id, said ? answer : sayItYourselfText(member), said ? "" : MEETING_DO_LINE)');
    // The rest: "not available" messages and the answer to a question, which the voice says in its own words.
    expect(ANSWER.match(/results\.push\(\{ toolCallId/g)).toHaveLength(2);
    expect(ANSWER).toContain(": { toolCallId: call.id, result: answer });");
    expect(MEETING_ENDED).not.toMatch(/ask them|say/i);
  });

  it("a question handed to a teammate arrives as the owner's own words, not a note about them", () => {
    expect(carryMessage("how's payroll?")).toEqual({ role: "user", content: "how's payroll?" });
    expect(FLOOR).toContain('{ type: "add-message", message: carryMessage(words), triggerResponseEnabled: true }');
    expect(FLOOR).not.toContain("just said this to you");
  });

  it("the voices still say nothing else after a move: the meeting gives the turn (all live, owner-approved 2026-12-22)", () => {
    expect(MEETING).toContain("call ${MEETING_MOVE_TOOL_NAME} and say nothing else: the meeting gives the turn, and tells you if it's yours.");
  });
});

describe("the teammate whose turn it is never looks like standby", () => {
  const base = { member: "diego", speaking: null, floor: "diego", callOn: true, checking: false };
  it("listening when it's their turn and nobody is talking", () => {
    expect(meetingTileState(base)).toBe("listening");
  });
  it("checking while they look something up; speaking while they talk", () => {
    expect(meetingTileState({ ...base, checking: true })).toBe("checking");
    expect(meetingTileState({ ...base, speaking: "diego" })).toBe("speaking");
  });
  it("only the teammate whose turn it is, only with the call on, and not while someone else speaks", () => {
    expect(meetingTileState({ ...base, member: "leela" })).toBe("idle");
    expect(meetingTileState({ ...base, callOn: false })).toBe("idle");
    expect(meetingTileState({ ...base, speaking: "leela" })).toBe("idle");
  });
  it("the screen follows the call: whose turn, checking until the answer or their voice, and a dropped call is said", () => {
    expect(HOOK).toContain("if (!meetingMovesIn(message, latest.current.members).length) setChecking(true);");
    expect(HOOK).toContain('if (message.type === "tool-calls-result") { setChecking(false); return; }');
    expect(HOOK).toContain('if (typeof to === "string" && byName(to)) setAnswering(to);');
    expect(HOOK).toContain('toast.message("The live call ended. Press Mic to talk again.")');
    expect(HOOK).toContain("return { status, speaking, floor, checking,");
    expect(SCREEN).toContain('Listening<span className="bb-callgoahead">, go ahead</span>');
    expect(SCREEN).toContain("Checking…</span>");
    expect(SCREEN).toContain("floor: talk?.floor ?? null, callOn: talk?.status === \"on\"");
  });
});
