// Morning meeting, no echo + tags on the photo (owner-approved 2026-12-22): while a saved recording plays out loud, the
// live voice is muted, so a teammate can't say their update over their own recording; interrupting still works (the
// recording pauses and the voice speaks again at once). The voices are also told never to give their update themselves.
// The Listening / Checking / Speaking / Standing by tag sits on the bottom edge of the photo, not beside the name.
// Offline; invented teammates.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildMeetingSquad, createMeetingPass, MEETING_DO_TOOL_NAME, MEETING_MOVE_TOOL_NAME, MEETING_TOOL_NAME, meetingMembers } from "./maya/meeting";
import { MEETING_PASS_TOOL_NAME } from "./maya/meetingFloor";

const HOOK = readFileSync(new URL("../client/src/baseboard/useMeetingTalk.ts", import.meta.url), "utf8");
const HOME = readFileSync(new URL("../client/src/pages/BaseboardHome.tsx", import.meta.url), "utf8");
const SCREEN = readFileSync(new URL("../client/src/baseboard/MorningMeeting.tsx", import.meta.url), "utf8");
const CSS = readFileSync(new URL("../client/src/baseboard/baseboard.css", import.meta.url), "utf8");

const NOW = Date.parse("2026-12-22T13:00:00Z");
const report = (name: string) => ({
  date: "2026-12-22", name, channel: "outbound-sales", role: "", forPerson: "Jo Park", status: "needs_attention" as const, title: "Two things",
  intro: "Morning.", spoken: `${name} here: two things need you today.`, checks: [{ text: "Invented check", ok: true }], audioUrl: null, seconds: null, at: NOW,
});
const agents = [
  { key: "outbound-sales:Amara", name: "Amara", role: "Hiring", channel: "outbound-sales", report: report("Amara"), messageId: 41 },
  { key: "outbound-sales:Diego", name: "Diego", role: "Payroll", channel: "outbound-sales", report: report("Diego"), messageId: 42 },
];

describe("no echo while a saved recording plays", () => {
  it("every voice is told never to give its update itself, and still answers questions about it", () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara", "outbound-sales:Diego"]), NOW);
    const squad = buildMeetingSquad(pass, "https://example.test") as any;
    for (const member of squad.members) {
      const prompt: string = member.assistant.model.messages[0].content;
      expect(prompt).toContain("- Never give or read out your morning update yourself: the recording of it is played in the meeting. If Jo Park asks about it, answer the question.");
      // Unchanged: they still know their update, and still ignore the recordings playing in the room.
      expect(prompt).toContain("This morning you gave this update:");
      expect(prompt).toContain("The team's recorded morning updates may be playing in the room.");
    }
  });

  it("the live voice is muted exactly while a recording plays out loud (playing and not paused), with the call on", () => {
    expect(HOME).toContain("recordingPlaying: Boolean(voice.activeUpdate) && !voice.voicePaused,");
    expect(HOOK).toContain("useMeetingTalk({ members, current, recordingPlaying = false, onLine, hold, onCommand }");
    expect(HOOK).toContain('useEffect(() => { if (status === "on") setMuted(recordingPlaying); }, [recordingPlaying, status]);');
  });

  it("interrupting still works: you talking pauses the recording and unmutes the voice (unchanged)", () => {
    expect(HOOK).toContain('if (message.status === "started") { setMuted(false); latest.current.hold(); }');
    // The pause makes recordingPlaying false, so the new rule agrees: the voice stays unmuted to answer.
    expect(HOME).toContain("const hold = () => {");
    expect(HOME).toMatch(/const hold = \(\) => \{[\s\S]*?setPaused\(true\);/);
  });
});

describe("the tag sits on the bottom edge of the photo", () => {
  it("the tag is inside the photo box, the name row keeps only the name, job and dots", () => {
    const photo = SCREEN.indexOf('<div className={`bb-calltilephoto${member.portrait ? " bb-calltilephoto-on" : ""}`}>');
    const tag = SCREEN.indexOf('<div className="bb-calltiletag">');
    const foot = SCREEN.indexOf('<div className="bb-calltilefoot">');
    expect(photo).toBeGreaterThan(-1);
    expect(tag).toBeGreaterThan(photo);
    expect(foot).toBeGreaterThan(tag);
    for (const label of ['className="bb-callstatus bb-callspeaking"', 'className="bb-callstatus bb-calllistening"', 'className="bb-callstatus bb-callchecking"', '<span className="bb-callstatus">Standing by</span>']) {
      const at = SCREEN.indexOf(label);
      expect(at).toBeGreaterThan(tag);
      expect(at).toBeLessThan(foot);
    }
    const footBlock = SCREEN.slice(foot, SCREEN.indexOf("</div>\n              </div>\n            ))}", foot));
    expect(footBlock).not.toContain("bb-callstatus");
    expect(footBlock).toContain("<strong>{member.name}</strong>");
  });

  it("CSS: on the photo's bottom edge, centred; without a photo it simply sits above the name", () => {
    expect(CSS).toContain(".bb-root .bb-calltilephoto { position: relative; }");
    expect(CSS).toContain(".bb-root .bb-calltilephoto-on .bb-calltiletag { position: absolute; left: 0; right: 0; bottom: 10px; padding: 0 8px; pointer-events: none; }");
    expect(CSS).toContain(".bb-root .bb-calltiletag { display: flex; justify-content: center; padding: 10px 10px 0; }");
  });
});

// "Sorry, an unexpected error occurred" said as each update started (owner, 2026-12-22; fix owner-approved 2026-12-22):
// the hand-over ends the AI's move request, Vapi counts that as failed and, with no failure message, says its own line.
// And a new voice on the call starts unmuted, so it was heard over the recording.
describe("nothing said when a hand-over cuts a request off", () => {
  const squad = () => buildMeetingSquad(createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara", "outbound-sales:Diego"]), NOW), "https://example.test") as any;
  const tool = (member: any, name: string) => member.assistant.model.tools.find((one: any) => one.function?.name === name);

  it("the two tools that hand the call over say nothing if cut off; the others are unchanged", () => {
    for (const member of squad().members) {
      expect(tool(member, MEETING_MOVE_TOOL_NAME).messages).toEqual([{ type: "request-failed", content: "" }]);
      expect(tool(member, MEETING_PASS_TOOL_NAME).messages).toEqual([{ type: "request-start", content: "" }, { type: "request-failed", content: "" }]);
      // A real failure on a question or an instruction is still explained out loud (no silent failure message there).
      expect(tool(member, MEETING_TOOL_NAME).messages.some((one: any) => one.type === "request-failed")).toBe(false);
      expect(tool(member, MEETING_DO_TOOL_NAME).messages.some((one: any) => one.type === "request-failed")).toBe(false);
    }
  });

  it("a new voice handed the call while a recording plays is muted again at once", () => {
    expect(HOOK).toMatch(/message\.type === "assistant\.started"\) \{\s*\/\/[^\n]*\n[^\n]*\n\s*if \(muted\.current\) control\(call, \{ type: "control", control: "mute-assistant" \}\);/);
  });
});
