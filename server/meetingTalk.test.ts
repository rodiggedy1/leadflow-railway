// Talking back in the morning meeting (owner-approved 2026-12-20, server/maya/meeting.ts): the call's voices, the meeting
// pass, the call's requests and who a typed question is for. Offline; invented teammates and updates.
import { describe, expect, it, vi } from "vitest";
import {
  addressedMember, answerMeetingCall, buildMeetingSquad, createMeetingPass, endMeetingPass, MEETING_MAX_SECONDS, MEETING_TOOL_NAME,
  meetingMembers, meetingOrigin, meetingToolUrl, readToolCalls, spokenText, updateText, usePass, type MeetingMember,
} from "./maya/meeting";
import { AGENT_VOICES } from "./maya/morning";
import { meetingAgentKey, meetingOrder } from "../client/src/baseboard/morningUpdate";

const NOW = Date.parse("2026-12-20T13:00:00Z");
const report = (name: string, channel: string) => ({
  date: "2026-12-20", name, channel, role: "", forPerson: "Jo Park", status: "needs_attention" as const, title: "Two things", intro: "Morning.",
  spoken: `${name} here: two things need you today.`, checks: [{ text: "Invented check A", ok: true }, { text: "Invented check B", ok: false, note: "3 open" }],
  audioUrl: null, seconds: null, at: NOW,
});
const agents = [
  { key: "outbound-sales:Amara", name: "Amara", role: "Hiring", channel: "outbound-sales", report: report("Amara", "outbound-sales"), messageId: 41 },
  { key: "outbound-sales:Diego", name: "Diego", role: "Payroll", channel: "outbound-sales", report: report("Diego", "outbound-sales"), messageId: 42 },
  { key: "command:Maya", name: "Maya", role: "Customer care", channel: "command", report: null, messageId: null },
];

describe("who is in the meeting", () => {
  it("takes the picked teammates in order, with their board, job and this morning's update; unknown keys are left out", () => {
    const members = meetingMembers(agents, ["outbound-sales:Diego", "nope:Nobody", "outbound-sales:Amara", "outbound-sales:Diego"]);
    expect(members.map((m) => m.key)).toEqual(["outbound-sales:Diego", "outbound-sales:Amara"]);
    expect(members[0]).toMatchObject({ name: "Diego", channel: "outbound-sales", role: "Payroll", place: "the Human resources board", messageId: 42 });
    expect(members[0].update).toContain("Diego here: two things need you today.");
    expect(members[0].update).toContain("- Needs attention: Invented check B (3 open)");
    expect(meetingMembers(agents, ["command:Maya"])[0]).toMatchObject({ name: "Maya", place: "Command Chat" });
    expect(updateText(null)).toBe("No update today.");
  });

  it("a typed question goes to the name it starts with (or @name), else whoever answered last, else the first", () => {
    const members = meetingMembers(agents, ["outbound-sales:Amara", "outbound-sales:Diego"]);
    expect(addressedMember(members, "Diego, what changed in payroll?", null)).toMatchObject({ member: { name: "Diego" }, text: "what changed in payroll?" });
    expect(addressedMember(members, "@diego check last week", null)).toMatchObject({ member: { name: "Diego" }, text: "check last week" });
    expect(addressedMember(members, "What's stuck?", "outbound-sales:Diego")).toMatchObject({ member: { name: "Diego" }, text: "What's stuck?" });
    expect(addressedMember(members, "What's stuck?", null)).toMatchObject({ member: { name: "Amara" } });
    expect(addressedMember(members, "Dave, hello", null)).toMatchObject({ member: { name: "Amara" }, text: "Dave, hello" });
    expect(addressedMember([], "hi", null)).toBeNull();
  });

  it("the meeting screen asks for the teammates behind its tiles, the one speaking first", () => {
    expect(meetingAgentKey("outbound-sales:Diego@1766235600000")).toBe("outbound-sales:Diego");
    expect(meetingOrder(["a@1", "b@2", "c@3"], "b@2")).toEqual(["b@2", "a@1", "c@3"]);
    expect(meetingOrder(["a@1", "b@2"], null)).toEqual(["a@1", "b@2"]);
  });
});

describe("the meeting pass", () => {
  it("works for 30 minutes after its last use; unknown, ended or expired passes are refused", () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara"]), NOW);
    expect(pass.token.length).toBeGreaterThanOrEqual(30);
    expect(usePass(pass.token, NOW + 29 * 60_000)).toBe(pass);
    expect(usePass(pass.token, NOW + 58 * 60_000)).toBe(pass);
    expect(usePass(pass.token, NOW + 89 * 60_000)).toBeNull();
    expect(usePass("invented", NOW)).toBeNull();
    expect(usePass(undefined, NOW)).toBeNull();
    const other = createMeetingPass("Jo Park", [], NOW);
    endMeetingPass(other.token);
    expect(usePass(other.token, NOW)).toBeNull();
  });
});

describe("the call's voices", () => {
  const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara", "outbound-sales:Diego"]), NOW);
  const squad = buildMeetingSquad(pass, meetingOrigin("https://quote.example.invalid/api/webhooks/vapi")) as any;

  it("one voice per teammate, in their own ElevenLabs voice, with Madison's model and listening settings", () => {
    expect(squad.members.map((m: any) => m.assistant.name)).toEqual(["Amara", "Diego"]);
    const amara = squad.members[0].assistant;
    expect(amara.voice).toEqual({ provider: "11labs", model: "eleven_flash_v2_5", voiceId: AGENT_VOICES.Amara ?? AGENT_VOICES.Sofia, stability: 0.5, similarityBoost: 0.75, style: 0.3, useSpeakerBoost: true, speed: 1.1 });
    expect(amara.model).toMatchObject({ provider: "openai", model: "gpt-4o", temperature: 0.4 });
    expect(amara.transcriber).toEqual({ provider: "deepgram", model: "nova-2", language: "en-US" });
    expect(amara.firstMessageMode).toBe("assistant-waits-for-user");
    expect(amara.maxDurationSeconds).toBe(MEETING_MAX_SECONDS);
    expect(MEETING_MAX_SECONDS).toBe(1200);
    const prompt = amara.model.messages[0].content as string;
    expect(prompt).toContain("You are Amara");
    expect(prompt).toContain("live voice call with Jo Park");
    expect(prompt).toContain("Also in the meeting: Diego (Payroll)");
    expect(prompt).toContain("Amara here: two things need you today.");
  });

  it("every work request goes to the teammate on their board, at the meeting's own address with the pass; nothing to Madison's webhook", () => {
    for (const [index, member] of squad.members.entries()) {
      const key = pass.members[index].key;
      const tool = member.assistant.model.tools[0];
      expect(tool.function.name).toBe(MEETING_TOOL_NAME);
      expect(tool.server.url).toBe(meetingToolUrl("https://quote.example.invalid", pass.token, key));
      expect(tool.server.url).toContain("/api/vapi/meeting?pass=");
      expect(tool.server.timeoutSeconds).toBeLessThanOrEqual(300);
      expect(member.assistant.server.url).toBe(tool.server.url);
      expect(member.assistant.serverMessages).toEqual(["tool-calls"]);
      expect(JSON.stringify(member)).not.toContain("/api/webhooks/vapi");
    }
  });

  it("saying another teammate's name hands over to them, silently", () => {
    expect(squad.members[0].assistantDestinations).toEqual([expect.objectContaining({ type: "assistant", assistantName: "Diego", message: "" })]);
    expect(squad.members[1].assistantDestinations).toEqual([expect.objectContaining({ type: "assistant", assistantName: "Amara", message: "" })]);
  });
});

describe("the call's requests", () => {
  it("reads both shapes Vapi sends; anything else is ignored", () => {
    expect(readToolCalls({ type: "tool-calls", toolCallList: [{ id: "c1", name: MEETING_TOOL_NAME, parameters: { request: "check payroll" } }] }))
      .toEqual([{ id: "c1", name: MEETING_TOOL_NAME, request: "check payroll" }]);
    expect(readToolCalls({ type: "tool-calls", toolCalls: [{ id: "c2", function: { name: MEETING_TOOL_NAME, arguments: "{\"request\":\"who applied?\"}" } }] }))
      .toEqual([{ id: "c2", name: MEETING_TOOL_NAME, request: "who applied?" }]);
    expect(readToolCalls({ type: "end-of-call-report" })).toEqual([]);
    expect(readToolCalls(null)).toEqual([]);
  });

  it("an unknown or expired pass, or a teammate not in the meeting, gets a spoken refusal and nothing is posted", async () => {
    const answer = vi.fn(async () => undefined);
    const getDb = vi.fn(async () => ({}));
    const message = { type: "tool-calls", toolCallList: [{ id: "c1", name: MEETING_TOOL_NAME, parameters: { request: "hi" } }] };
    const refused = await answerMeetingCall({ pass: "invented", agent: "outbound-sales:Amara", message }, getDb, { answer, broadcast: vi.fn() }, NOW);
    expect(refused).toEqual({ results: [{ toolCallId: "c1", result: "This meeting has ended. Ask them to start the meeting again." }] });
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara"]), NOW);
    const stranger = await answerMeetingCall({ pass: pass.token, agent: "outbound-sales:Diego", message }, getDb, { answer, broadcast: vi.fn() }, NOW);
    expect(stranger.results[0].result).toContain("This meeting has ended");
    expect(getDb).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it("chat formatting comes out for speech", () => {
    expect(spokenText("**Two** things: see [the list](https://example.invalid/x) and https://example.invalid/y\n\n\n\nDone.")).toBe("Two things: see the list and \n\nDone.");
  });
});

describe("member type", () => {
  it("keeps the chat teammate fields", () => {
    const member: MeetingMember = meetingMembers(agents, ["outbound-sales:Amara"])[0];
    expect(Object.keys(member).sort()).toEqual(["channel", "key", "messageId", "name", "place", "role", "update"]);
  });
});

// Owner's changes, 2026-12-20: updates keep playing with the mic on, everyone fits on screen, a moving voice wave,
// each person introduces themselves and signs off.
import { morningIntro, morningSignOff, morningSpeech } from "../shared/morningVoice";
import { fitTiles, meetingCommand } from "../client/src/baseboard/morningMeeting";
import { MEETING_COMMAND_GRACE_MS } from "../client/src/baseboard/useMeetingTalk";
import { readFileSync } from "node:fs";

describe("intro and sign-off", () => {
  it("name and job first, the update, then a sign-off; the same person always says it the same way, and not everyone the same", () => {
    expect(morningSpeech("Diego", "Payroll", "Two pay changes after completion.")).toBe(`${morningIntro("Diego", "Payroll")} Two pay changes after completion. ${morningSignOff("Diego")}`);
    expect(morningIntro("Diego", "Payroll")).toContain("Diego");
    expect(morningIntro("Diego", "Payroll")).toContain("payroll");
    expect(morningIntro("Kai", "AI route planning")).toContain("AI route planning");
    expect(morningIntro("Nia", "")).toBe("Hi, Nia here.");
    expect(morningSpeech("Diego", "Payroll", "  ")).toBe("");
    expect(morningSignOff("Diego")).toBe(morningSignOff("Diego"));
    const team = ["Maya", "Sofia", "Leela", "Diego", "Amara", "Felix", "Marcus", "Nia", "Elena"];
    expect(new Set(team.map(morningSignOff)).size).toBeGreaterThan(2);
    expect(new Set(team.map((name) => morningIntro(name, "Payroll").replace(name, "")).values()).size).toBeGreaterThan(1);
  });
});

describe("everyone fits on screen", () => {
  const fits = (count: number, width: number, height: number) => {
    const side = fitTiles(count, width, height);
    const ok = Array.from({ length: count }, (_, i) => i + 1).some((columns) => {
      const rows = Math.ceil(count / columns);
      return columns * side + (columns - 1) * 18 <= width && rows * (side + 84) + (rows - 1) * 18 <= height;
    });
    return { side, ok };
  };
  it("6, 9 and 12 teammates fit in the stage of a laptop screen without scrolling, pictures square", () => {
    for (const count of [1, 3, 6, 9, 12]) {
      const { side, ok } = fits(count, 820, 620);
      expect(ok).toBe(true);
      expect(side).toBeGreaterThan(80);
    }
    expect(fitTiles(1, 2000, 2000)).toBe(310);
    expect(fitTiles(0, 800, 600)).toBe(310);
  });
});

describe("updates keep playing with the mic on", () => {
  // Owner, 2026-12-20: nothing moves on by itself; "who's next", "carry on" or a name does.
  const team = [{ key: "payroll:Diego@1", name: "Diego" }, { key: "outbound-sales:Amara@1", name: "Amara" }, { key: "command:Maya@1", name: "Maya" }];
  it("who's next, carry on and a name move the meeting; questions and the updates' own words don't", () => {
    for (const said of ["Who's next?", "who is next", "Okay, who's next", "Next.", "next person", "Moving on.", "Alright, let's move on", "Thanks. Who’s up next?"])
      expect(meetingCommand(said, team), said).toEqual({ kind: "next" });
    for (const said of ["Carry on.", "Sorry, go on", "continue please", "Keep going", "Go ahead."])
      expect(meetingCommand(said, team), said).toEqual({ kind: "resume" });
    for (const said of ["Diego", "Diego, go ahead.", "Diego, you're up", "Over to Diego", "Let's hear from Diego.", "Okay, Diego, your turn"])
      expect(meetingCommand(said, team), said).toEqual({ kind: "person", key: "payroll:Diego@1" });
    expect(meetingCommand("Amara, you're next", team)).toEqual({ kind: "person", key: "outbound-sales:Amara@1" });
    for (const said of ["Diego, how many pay changes are there?", "Hi, Diego here, payroll.", "That's it for me today.", "Back to you.", "What's next on the schedule for Felix?",
      "Next week I'm away", "Can you continue the refund for Jo?", "", "Maya can you check the Lark booking"])
      expect(meetingCommand(said, team), said).toBeNull();
    expect(MEETING_COMMAND_GRACE_MS).toBe(4000);
  });

  it("the call tells the screen when anyone talks or an answer is looked up, and the voices ignore the recorded updates", () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara"]), NOW);
    const assistant = (buildMeetingSquad(pass, "https://quote.example.invalid") as any).members[0].assistant;
    expect(assistant.clientMessages).toEqual(expect.arrayContaining(["speech-update", "tool-calls", "tool-calls-result", "transcript", "transfer-update"]));
    expect(assistant.model.messages[0].content).toContain("recorded morning updates may be playing");
    expect(assistant.model.messages[0].content).toContain(`If Jo Park is only moving the meeting along ("who's next", "next", "carry on", or calling someone up by name to give their update), say nothing at all`);
    expect(assistant.voice.speed).toBe(1.1);
  });

  // Smoother live talk (owner, 2026-12-20): A waits for the end of the sentence, B one interruption stops them cleanly
  // and late answers stay short, C background noise filtered, D ElevenLabs' fastest model.
  it("smart end-of-sentence detection, clean interruptions, noise filter and the fast voice model", () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara"]), NOW);
    for (const member of (buildMeetingSquad(pass, "https://quote.example.invalid") as any).members) {
      const assistant = member.assistant;
      expect(assistant.startSpeakingPlan).toEqual({ waitSeconds: 0.6, smartEndpointingPlan: { provider: "livekit" } });
      expect(assistant.stopSpeakingPlan).toEqual({ numWords: 0, voiceSeconds: 0.3, backoffSeconds: 1.5 });
      expect(assistant.backgroundSpeechDenoisingPlan).toEqual({ smartDenoisingPlan: { enabled: true } });
      expect(assistant.voice.model).toBe("eleven_flash_v2_5");
      expect(assistant.model.messages[0].content).toContain("If Jo Park cuts in, stop and listen; don't go back to what you were saying unless they ask.");
      expect(assistant.model.messages[0].content).toContain("give it in one short sentence, or leave it out if it no longer matters");
    }
  });

  const talk = readFileSync("client/src/baseboard/useMeetingTalk.ts", "utf8");
  const home = readFileSync("client/src/pages/BaseboardHome.tsx", "utf8");
  const screen = readFileSync("client/src/baseboard/MorningMeeting.tsx", "utf8");
  it("turning the mic on doesn't stop the updates; talking pauses them; nothing carries on or moves on by itself", () => {
    expect(talk).not.toContain("beforeTalk");
    expect(talk).not.toMatch(/setTimeout|resume\(/);
    expect(home).toContain("hold: () => voice.hold(),");
    expect(home).toContain("onCommand: moveMeeting,");
    expect(home).not.toContain("voice.resume");
    expect(home).not.toMatch(/beforeTalk:\s*\(\)\s*=>\s*voice\.stopAll\(\)/);
    // Opening the meeting plays only the first update; who's next / a name / carry on move it.
    expect(home).toContain("if (first) voice.playList([first]);");
    expect(home).not.toContain("voice.playList(liveMeeting.team.map");
    expect(home).toContain(`addMeetingLine({ who: "Meeting", text: "That's everyone." })`);
    expect(home).toContain("has no update today.");
    // Typed "who's next" moves the meeting instead of going to a teammate; spoken, it does both.
    expect(talk).toContain("if (command(text)) return;");
    expect(talk).toContain('if (message.role === "user") command(text);');
  });

  it("speaking is a moving voice wave beside the name; Standing by stays; nothing covers the picture", () => {
    expect(screen).toContain('className="bb-callstatus bb-callspeaking" role="status" aria-label="Speaking"');
    expect(screen).toContain('<span className="bb-callstatus">Standing by</span>');
    expect(screen).toContain('<span className="bb-callwave">·······</span>');
    const css = readFileSync("client/src/baseboard/baseboard.css", "utf8");
    expect(css).toContain(".bb-root .bb-callspeaking .bb-vwave i { animation: bb-voicewave");
    expect(css).not.toMatch(/\.bb-callstatus \{ position: absolute/);
  });
});
