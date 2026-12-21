// Talking back in the morning meeting (owner-approved 2026-12-20, server/maya/meeting.ts): the call's voices, the meeting
// pass, the call's requests and who a typed question is for. Offline; invented teammates and updates.
import { describe, expect, it, vi } from "vitest";
import {
  attachedPdfNames,
  addressedMember, answerMeetingCall, buildMeetingSquad, createMeetingPass, endMeetingPass, MEETING_MAX_SECONDS, MEETING_MOVE_TOOL_NAME, MEETING_TOOL_NAME,
  meetingKeywords, meetingMembers, meetingOrigin, meetingToolUrl, MOVE_DONE, MOVE_TOOL_MESSAGES, readToolCalls, spokenText, typedMove, updateText, usePass, type MeetingMember,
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
    // The fix they offered with the update goes with it, so the voice can offer it (owner-approved 2026-12-20).
    const withOffer = updateText({ ...agents[0].report!, offer: { question: "Want me to text the two leads from Friday?", steps: ["Text Sam Rivera", "Text Kim Lee"] } });
    expect(withOffer).toContain("You offered to fix it (waiting for their OK on your board): Want me to text the two leads from Friday?\n- Text Sam Rivera\n- Text Kim Lee");
    expect(members[0].update).not.toContain("You offered");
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
    expect(amara.transcriber).toEqual({ provider: "deepgram", model: "nova-3", language: "en-US", keyterm: ["Amara", "Diego"], endpointing: 300 });
    // Madison's calls are not changed: they keep Nova-2.
    expect(readFileSync("server/vapiService.ts", "utf8")).toContain('model: "nova-2"');
    expect(amara.firstMessageMode).toBe("assistant-waits-for-user");
    expect(amara.maxDurationSeconds).toBe(MEETING_MAX_SECONDS);
    expect(MEETING_MAX_SECONDS).toBe(1200);
    const prompt = amara.model.messages[0].content as string;
    expect(prompt).toContain("You are Amara");
    expect(prompt).toContain("live voice call with Jo Park");
    expect(prompt).toContain("Also in the meeting: Diego (Payroll, the Human resources board)");
    expect(prompt).toContain("Amara here: two things need you today.");
    // They know their board (owner, 2026-12-20: "they should say I posted it in the sales board").
    expect(prompt).toContain("Your board is the Human resources board: your morning update is posted there, with the full write-up as a PDF");
    expect(prompt).toContain("give the gist and say the full detail is on the Human resources board");
    expect(prompt).toContain(`If Jo Park asks you to post or share something on a board (yours or another), call ${MEETING_TOOL_NAME}`);
  });

  it("an answer with a PDF attached says so (the voice tells them where the full detail is)", () => {
    expect(attachedPdfNames(JSON.stringify(["https://pub-invented.r2.dev/chat-files/abc/Lead-calls-due.pdf", "https://pub-invented.r2.dev/x/photo.jpg"]))).toEqual(["Lead-calls-due.pdf"]);
    expect(attachedPdfNames(null)).toEqual([]);
    expect(attachedPdfNames("not json")).toEqual([]);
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
      .toEqual([{ id: "c1", name: MEETING_TOOL_NAME, request: "check payroll", to: "" }]);
    expect(readToolCalls({ type: "tool-calls", toolCalls: [{ id: "c2", function: { name: MEETING_TOOL_NAME, arguments: "{\"request\":\"who applied?\"}" } }] }))
      .toEqual([{ id: "c2", name: MEETING_TOOL_NAME, request: "who applied?", to: "" }]);
    expect(readToolCalls({ type: "tool-calls", toolCalls: [{ id: "c3", function: { name: MEETING_MOVE_TOOL_NAME, arguments: "{\"to\":\"Diego\"}" } }] }))
      .toEqual([{ id: "c3", name: MEETING_MOVE_TOOL_NAME, request: "", to: "Diego" }]);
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
    expect(Object.keys(member).sort()).toEqual(["cards", "channel", "key", "messageId", "name", "offer", "place", "role", "update"]);
  });
});

// Owner's changes, 2026-12-20: updates keep playing with the mic on, everyone fits on screen, a moving voice wave,
// each person introduces themselves and signs off.
import { morningIntro, morningSignOff, morningSpeech } from "../shared/morningVoice";
import { closingQuestion, finishedNote, fitTiles, floorNote, heardNote, MEETING_MOVE_TOOL_NAME as SCREEN_MOVE_TOOL, meetingMove, meetingMovesIn } from "../client/src/baseboard/morningMeeting";
import { meetingOpening, withOpening } from "../client/src/baseboard/morningUpdate";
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
  // Owner, 2026-12-20: nothing moves on by itself. The AI decides when the owner moves the meeting along ("why are we
  // hardcoding the handover, this is ai"): no fixed phrases, only its answer ("next", "carry_on" or a first name).
  const team = [{ key: "payroll:Diego@1", name: "Diego" }, { key: "outbound-sales:Amara@1", name: "Amara" }, { key: "command:Maya@1", name: "Maya" }];
  it("the AI's hand-off becomes a meeting command; no fixed phrase list is left", () => {
    expect(SCREEN_MOVE_TOOL).toBe(MEETING_MOVE_TOOL_NAME);
    expect(meetingMove("next", team)).toEqual({ kind: "next" });
    expect(meetingMove("carry_on", team)).toEqual({ kind: "resume" });
    expect(meetingMove("carry on", team)).toEqual({ kind: "resume" });
    expect(meetingMove("Diego", team)).toEqual({ kind: "person", key: "payroll:Diego@1" });
    expect(meetingMove("amara", team)).toEqual({ kind: "person", key: "outbound-sales:Amara@1" });
    expect(meetingMove("Felix", team)).toBeNull();
    expect(meetingMove("", team)).toBeNull();
    expect(meetingMove(undefined, team)).toBeNull();
    // Both shapes of the live call's tool-calls message; the board question tool isn't a move.
    expect(meetingMovesIn({ type: "tool-calls", toolCallList: [{ id: "a", type: "function", function: { name: "move_meeting", arguments: { to: "Diego" } } }] }, team))
      .toEqual([{ kind: "person", key: "payroll:Diego@1" }]);
    expect(meetingMovesIn({ type: "tool-calls", toolCalls: [{ id: "b", function: { name: "move_meeting", arguments: "{\"to\":\"next\"}" } }] }, team))
      .toEqual([{ kind: "next" }]);
    expect(meetingMovesIn({ type: "tool-calls", toolCallList: [{ id: "c", function: { name: MEETING_TOOL_NAME, arguments: { request: "who's next on the schedule?" } } }] }, team)).toEqual([]);
    expect(meetingMovesIn({ type: "transcript" }, team)).toEqual([]);
    expect(floorNote("Diego")).toBe("Status (private, never said aloud): Diego has the floor. Diego's recorded update: playing.");
    const meetingScreen = readFileSync("client/src/baseboard/morningMeeting.ts", "utf8");
    expect(meetingScreen).not.toMatch(/meetingCommand|who\(\?:'s|carry on\|continue/);
  });

  it("every voice can move the meeting (move_meeting, silent) and knows its update plays from the recording", () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara", "outbound-sales:Diego"]), NOW);
    for (const member of (buildMeetingSquad(pass, "https://quote.example.invalid") as any).members) {
      const tool = member.assistant.model.tools[1];
      expect(tool.function.name).toBe(MEETING_MOVE_TOOL_NAME);
      // Silence after a move is Vapi's own rule, not a request to the AI (owner-approved 2026-12-21).
      expect(tool.messages).toEqual([{ type: "request-start", content: "" }, { type: "request-complete", content: " " }]);
      expect(tool.server.url).toBe(member.assistant.model.tools[0].server.url);
      expect(tool.function.parameters.required).toEqual(["to"]);
      expect(tool.function.parameters.properties.to.description).toContain("Amara (Hiring), Diego (Payroll)");
      expect(tool.function.description).toContain("in any words");
      const prompt = member.assistant.model.messages[0].content as string;
      expect(prompt).toContain("Your morning update plays from your recording when Jo Park calls on you; live, you are here for follow-ups. Never ask in general what Jo Park needs or how you can help.");
      expect(prompt).toContain('offer that one thing in a short question with the specifics, for example "Want me to move Sadie from 8:30 to 10:30?"');
      expect(prompt).toContain("When Jo Park says yes, call ask_on_my_board with their yes and what it's for. Never do it without their yes");
      expect(prompt).toContain("When Jo Park hands the floor to someone or moves the meeting along, in whatever words, call move_meeting and say nothing at all");
      expect(prompt).toContain('A private "Status" line says whose recorded update is playing');
      expect(prompt).not.toContain("only moving the meeting along");
      // Owner, 2026-12-20: "when i call people they start with morning rohan instead of knowing it is their turn".
      expect(prompt).toContain('Calling on a teammate to speak, in any words ("Diego, your turn", "go ahead Diego", "let\'s hear from Diego"), means it\'s their turn: call move_meeting with their first name yourself, whoever you are, and don\'t transfer. Their update plays, or if it already played, they have the floor and listen.');
      expect(prompt).toContain("If you were just handed this call and Jo Park's last words called on you to speak or give your update, call move_meeting with your own name at once and say nothing: no greeting");
      expect(prompt).toContain('Use "carry_on" only when Jo Park asks for the update that was paused to continue, never when Jo Park names a teammate.');
      expect(prompt).toContain("This rule comes before every other rule here: when Jo Park calls on someone, it is their turn.");
      expect(prompt).toContain("transfer to them without saying anything when Jo Park next asks a question; if Jo Park calls on someone to speak instead, call move_meeting with that name.");
      expect(prompt).toContain("never greet Jo Park or say good morning");
      expect(prompt).toContain("If Jo Park asks someone else in the meeting a question or request about work by name, transfer to them");
      expect(tool.function.description).toContain("Calling on a teammate by name is always this, never a transfer.");
      expect(tool.function.parameters.properties.to.description).toContain('"carry_on" to carry on with the update that was playing (only when asked to continue it, never when a teammate is named)');
      for (const destination of member.assistantDestinations) {
        expect(destination.description).toContain(`Transfer when Jo Park asks ${destination.assistantName}`);
        expect(destination.description).toContain("a question or request about work. Not when Jo Park calls on");
        expect(destination.description).toContain("call move_meeting with their name for that.");
      }
    }
    expect(meetingKeywords({ members: [{ name: "Zuri" }, { name: "Kai O'Neil" }, { name: "Zuri" }] as any })).toEqual(["Zuri", "Kai"]);
  });

  it("the call's move_meeting is answered at once, and Vapi doesn't ask the AI to reply; nothing is posted", async () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara"]), NOW);
    const answer = vi.fn(async () => undefined);
    const getDb = vi.fn(async () => ({}));
    const message = { type: "tool-calls", toolCallList: [{ id: "m1", function: { name: MEETING_MOVE_TOOL_NAME, arguments: { to: "next" } } }] };
    const result = await answerMeetingCall({ pass: pass.token, agent: "outbound-sales:Amara", message }, getDb, { answer, broadcast: vi.fn() }, NOW);
    expect(result).toEqual({ results: [{ toolCallId: "m1", result: MOVE_DONE }] });
    expect(MOVE_DONE).toBe("Done: the meeting screen is playing it.");
    // Vapi: with a request-complete message the model isn't asked to respond; a single space speaks nothing.
    expect(MOVE_TOOL_MESSAGES).toEqual([{ type: "request-start", content: "" }, { type: "request-complete", content: " " }]);
    expect(MOVE_TOOL_MESSAGES.find((entry) => entry.type === "request-complete")).not.toHaveProperty("role");
    expect(answer).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it("a typed message: the AI decides if it moves the meeting along; otherwise (or without the AI) it's a question", async () => {
    const pass = { person: "Jo Park", members: meetingMembers(agents, ["outbound-sales:Amara", "outbound-sales:Diego"]) };
    const moving = { create: vi.fn(async () => ({ content: [{ type: "tool_use", id: "t", name: "move_meeting", input: { to: "Diego" } }] })) };
    expect(await typedMove({ client: moving as any, model: "invented-model" }, pass, "ok Diego, you're on")).toBe("Diego");
    const params = (moving.create.mock.calls[0] as any)[0];
    expect(params.model).toBe("invented-model");
    expect(params.tools[0].name).toBe("move_meeting");
    expect(params.system).toContain("Amara (Hiring), Diego (Payroll)");
    expect(params.messages).toEqual([{ role: "user", content: "ok Diego, you're on" }]);
    const asking = { create: vi.fn(async () => ({ content: [{ type: "text", text: "question" }] })) };
    expect(await typedMove({ client: asking as any, model: "m" }, pass, "Diego, how many pay changes?")).toBeNull();
    const failing = { create: vi.fn(async () => { throw new Error("invented outage"); }) };
    expect(await typedMove({ client: failing as any, model: "m" }, pass, "who's next")).toBeNull();
    expect(await typedMove(null, pass, "who's next")).toBeNull();
    const router = readFileSync("server/morningUpdateRouter.ts", "utf8");
    expect(router).toContain("const move = await typedMove(await liveMoveDecider().catch(() => null), pass, input.text);");
    expect(router).toContain('if (move) return { move, key: null, name: null, text: "", audio: null };');
  });

  it("the call tells the screen when anyone talks or an answer is looked up, and the voices ignore the recorded updates", () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara"]), NOW);
    const assistant = (buildMeetingSquad(pass, "https://quote.example.invalid") as any).members[0].assistant;
    expect(assistant.clientMessages).toEqual(expect.arrayContaining(["speech-update", "tool-calls", "tool-calls-result", "transcript", "transfer-update"]));
    expect(assistant.model.messages[0].content).toContain("recorded morning updates may be playing");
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
    // Opening the meeting plays Maya's opening (else only the first update); the AI's hand-off moves it on.
    expect(home).toContain("if (opening) { meetingAt.current = null; voice.playList([opening.key]); return; }");
    expect(home).toContain("if (first) voice.playList([first]);");
    expect(home).not.toContain("voice.playList(liveMeeting.team.map");
    expect(home).toContain(`addMeetingLine({ who: "Meeting", text: "That's everyone." })`);
    expect(home).toContain("has no update today.");
    // The AI's hand-off (live: move_meeting; typed: the server's answer) plays the update; the live voice is muted while
    // it plays, until the owner speaks again, and is told whose update it is.
    expect(talk).not.toContain("command(text)");
    expect(talk).toContain("const moves = meetingMovesIn(message, latest.current.members);");
    expect(talk).toContain("setMuted(true);");
    expect(talk).toContain('if (message.status === "started") { setMuted(false); latest.current.hold(); }');
    // Vapi's server mute isn't used (owner, 2026-12-21: "now it's stuck on listening"); the page's lock is.
    expect(talk).not.toContain("mute-assistant");
    expect(talk).toContain("if (vapi.current !== call || muted.current) return;");
    expect(talk).toContain('{ type: "add-message", message: { role: "system", content: turn.playing ? floorNote(name) : heardNote(name) }, triggerResponseEnabled: false }');
    expect(talk).toContain("if (answer.move) {");
  });

  it("Maya's opening plays first in the meeting, in the transcript after the greeting, on her tile", () => {
    const today = { date: "2026-12-20", time: "7:00 AM", running: false, ranAt: NOW, agents: [],
      opening: { text: "Morning, Jo. Invented opening.", audioUrl: "https://files.example.invalid/o.mp3", seconds: 12, at: 7 } };
    const opening = meetingOpening(today as any)!;
    expect(opening).toEqual({ key: "meeting-opening@7", who: "Maya", text: "Morning, Jo. Invented opening.", audio: "https://files.example.invalid/o.mp3", seconds: 12 });
    expect(meetingOpening({ ...today, opening: null } as any)).toBeNull();
    expect(meetingOpening({ ...today, opening: undefined } as any)).toBeNull();
    const lines = [{ who: "You", text: "Hey team" }, { who: "Amara", text: "Amara's update" }];
    expect(withOpening(lines, opening)).toEqual([{ who: "You", text: "Hey team" }, { who: "Maya", text: "Morning, Jo. Invented opening." }, { who: "Amara", text: "Amara's update" }]);
    expect(withOpening(lines, null)).toEqual(lines);
    expect(home).toContain("setMeeting(startMeeting(Date.now(), withOpening(liveMeeting.lines, opening)));");
    expect(home).toContain("speaking={live ? (opening && voice.activeUpdate === opening.key ? mayaTile : voice.activeUpdate) : null}");
  });

  // Quiet tiles (owner-approved 2026-12-21: "i don't like the ugly standby tag"): nothing when idle; Listening on their turn.
  it("speaking is a moving voice wave beside the name and a green ring; idle tiles are quiet; nothing covers the picture", () => {
    expect(screen).toContain('className="bb-callstatus bb-callspeaking" role="status" aria-label="Speaking"');
    expect(screen).not.toContain("Standing by");
    expect(screen).not.toContain('<span className="bb-callwave">·······</span>');
    expect(screen).toContain('? <span className="bb-calllistening" role="status"><i aria-hidden="true" />Listening</span>');
    expect(screen).toContain('className={`bb-calltile${speakingNow === member.key ? " bb-tilespeaking" : ""}`}');
    expect(talk).toContain('listening: status === "on" ? floor : null');
    expect(talk).toContain("if (tile) giveFloor(tile.key);");
    const css = readFileSync("client/src/baseboard/baseboard.css", "utf8");
    expect(css).toContain(".bb-root .bb-callspeaking .bb-vwave i { animation: bb-voicewave");
    expect(css).not.toMatch(/\.bb-callstatus \{ position: absolute/);
  });
});

// Owner, 2026-12-21: "it asks me a question like 'want me to text the customer' ... then it goes back on standby and doesn't
// hear my answer and then i have to call the name again ... and then it just starts the audio playing again".
describe("after a recorded update: the answer is heard, and calling the name doesn't replay it", () => {
  const team = [{ key: "payroll:Diego@1", name: "Diego" }, { key: "outbound-sales:Amara@1", name: "Amara" }];
  const talk = readFileSync("client/src/baseboard/useMeetingTalk.ts", "utf8");
  const home = readFileSync("client/src/pages/BaseboardHome.tsx", "utf8");

  it("the question an update ended on is passed to the live call, and that teammate has the floor", () => {
    expect(closingQuestion("Quick one from me. Two leads went quiet on Friday. Want me to text them at 8:30 in the morning?")).toBe("Want me to text them at 8:30 in the morning?");
    expect(closingQuestion("All quiet on payroll today.")).toBeNull();
    expect(closingQuestion("")).toBeNull();
    expect(closingQuestion(null)).toBeNull();
    expect(finishedNote("Diego", "Want me to text the customer?"))
      .toBe('Status (private, never said aloud): Diego has the floor. Diego\'s recorded update: finished. Its last question: "Want me to text the customer?" Next words: for Diego, most likely the answer.');
    expect(finishedNote("Diego", null)).toBe("Status (private, never said aloud): Diego has the floor. Diego's recorded update: finished. Next words: for Diego.");
    expect(heardNote("Diego")).toBe("Status (private, never said aloud): Diego has the floor. Diego's recorded update: already played, not played again. Next words: for Diego.");
    // Short state lines, not sentences that read like speech.
    for (const note of [floorNote("Diego"), finishedNote("Diego", null), heardNote("Diego")]) expect(note).not.toContain("Meeting note");
    // The screen: when an update ends in the meeting, the live voice is told, and stays muted until the owner speaks
    // (owner, 2026-12-21: unmuting at the end let a leftover "no reply, the update is playing" be heard).
    expect(talk).toContain("if (!call) return;\n    control(call, { type: \"add-message\", message: { role: \"system\", content: finishedNote(name, closingQuestion(text)) }, triggerResponseEnabled: false });");
    // The lock comes off as the recording ends, fails or stops: no update playing.
    expect(talk).toContain("useEffect(() => { if (!current) setMuted(false); }, [current]);");
    expect(talk).toContain('if (message.status === "started") { setMuted(false); latest.current.hold(); }');
    expect(home).toContain("latest.current.onFinished?.(key);");
    expect(home).toContain("meetingPlayed.current.add(key);\n    talk.finished(key, sources[key]?.text ?? null);");
    expect(home).toContain("if (!meeting || !meetingLive) return;");
  });

  it("calling on someone never restarts their update; 'again' replays only when asked", () => {
    expect(meetingMove("again", team)).toEqual({ kind: "again", key: null });
    expect(meetingMove("again Diego", team)).toEqual({ kind: "again", key: "payroll:Diego@1" });
    expect(meetingMove("again_amara", team)).toEqual({ kind: "again", key: "outbound-sales:Amara@1" });
    expect(meetingMove("again Felix", team)).toBeNull();
    expect(meetingMove("Diego", team)).toEqual({ kind: "person", key: "payroll:Diego@1" });
    // Playing now (or paused): it carries on; already played in this meeting: they listen; else it plays.
    expect(home).toContain("if (voice.activeUpdate === command.key) { voice.carryOn(); return { key: command.key, playing: true }; }");
    expect(home).toContain("if (meetingPlayed.current.has(command.key)) return { key: command.key, playing: false };");
    expect(home).toContain("const key = command.key ?? meetingAt.current;");
    expect(home).toContain("meetingPlayed.current = new Set();");
    // Not playing: the live voice isn't kept quiet.
    expect(talk).toContain("if (!moved(moves[0])) setMuted(false);");
  });

  it("the voices know: a yes after an update is for that teammate; again only when asked", () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Amara", "outbound-sales:Diego"]), NOW);
    for (const member of (buildMeetingSquad(pass, "https://quote.example.invalid") as any).members) {
      const prompt = member.assistant.model.messages[0].content as string;
      expect(prompt).toContain('A private "Status" line can also say a recorded update has finished, with the question it ended on, or that the teammate has the floor.');
      expect(prompt).toContain('a "yes" means yes to that question. If that isn\'t you, transfer to them without saying anything when Jo Park next speaks to the meeting.');
      expect(prompt).toContain("If it's you and Jo Park says yes to what your update offered, call ask_on_my_board with their yes and what it's for.");
      expect(prompt).toContain('Use "again" only when Jo Park asks to hear an update again');
      expect(prompt).toContain('Saying nothing means no words at all. Never say "no reply", a "Status" line or any part of one, or anything about a recording playing or staying quiet.');
      const move = member.assistant.model.tools[1].function;
      expect(move.description).toContain("or asking to hear an update again");
      expect(move.parameters.properties.to.description).toContain('"again" to play the last update again from the start');
    }
  });
});

describe("the page's own lock on the live voice's sound (owner-approved 2026-12-21)", () => {
  const talk = readFileSync("client/src/baseboard/useMeetingTalk.ts", "utf8");
  it("mutes every Vapi audio player and its track while a recording plays, new ones too, and unlocks with the mute", () => {
    expect(talk).toContain('document.querySelectorAll<HTMLAudioElement>("audio[data-participant-id]")');
    expect(talk).toContain("player.muted = off;");
    expect(talk).toContain("stream.getAudioTracks().forEach((track) => { track.enabled = !off; });");
    expect(talk).toContain("lock.current = new MutationObserver(apply);");
    expect(talk).toContain("lock.current.observe(document.body, { childList: true });");
    // Locked and unlocked exactly when the live voice is muted and unmuted (a recording plays / the owner speaks).
    expect(talk).toContain("muted.current = value;\n    silence(value);");
    expect(talk).toContain("muted.current = false;\n    silence(false);");
    expect(talk).toContain("lock.current?.disconnect(); vapi.current?.stop();");
  });

  it("the lock follows the recording, so the live voice is never left silent (owner, 2026-12-21: stuck on listening)", () => {
    expect(talk).not.toContain("mute-assistant");
    // Off when no update is playing (ended, failed, stopped), when an answer is looked up, and when the owner talks:
    // Vapi's talking signal, or the owner's words in the transcript as a backup.
    expect(talk).toContain("useEffect(() => { if (!current) setMuted(false); }, [current]);");
    expect(talk).toContain("if (!moves.length) { setMuted(false); latest.current.hold(); return; }");
    expect(talk).toContain('if (message.status === "started") { setMuted(false); latest.current.hold(); }');
    expect(talk).toContain('if (message.type === "transcript" && message.role === "user" && muted.current && typeof message.transcript === "string" && message.transcript.trim()) {\n          setMuted(false);\n          latest.current.hold();');
  });
});
