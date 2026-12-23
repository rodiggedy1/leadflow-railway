// Morning update (owner-approved 2026-12-19): duties, the once-a-day rule, the report, the ElevenLabs request and what
// Home shows. Offline: no database, no AI, no ElevenLabs (a fake fetch). Invented names and jobs.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_VOICES, MORNING_CRON, MORNING_LOOKUPS, changeDutyList, cleanReport, dutyKey, easternDate, easternDayStart, elevenLabsSpeech,
  mayStart, morningRequest, mp3Seconds, parseDuties, reportBody, voiceFor, type DutyAgent, type RunState,
  MORNING_DETAILS_MAX, MORNING_REPORT_TOOL, dutiesInstructions, MEETING_OPENING_TOOL, openingRequest, writeMeetingOpening,
} from "./maya/morning";
import { attentionItems, boardFor, clipLabel, clipSeconds, homeBriefings, meetingFromBriefings, morningAudioSrc, type MorningTodayView } from "../client/src/baseboard/morningUpdate";
import { morningSpeech } from "../shared/morningVoice";
import { agentMorningFromMetadata } from "../client/src/baseboard/AgentPlanSteps";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-19T12:00:00Z"); // 7:00 AM in New York
const MAYA = { name: "Maya", channel: "command", place: "Command Chat" };
const FELIX = { name: "Felix", channel: "schedule", place: "the Schedule board" };

describe("duties", () => {
  it("adds, refuses repeats and blanks, removes by number, and drops a teammate whose list is empty", () => {
    let agents: Record<string, DutyAgent> = {};
    const add = (text: string, who = MAYA) => changeDutyList(agents, who, "Rohan", { action: "add", text }, NOW);
    const first = add("Check every job tomorrow has a team");
    expect(first.ok).toBe(true);
    if (first.ok) agents = first.agents;
    expect(agents["command:Maya"]).toMatchObject({ name: "Maya", role: "Customer care", forPerson: "Rohan", duties: [{ text: "Check every job tomorrow has a team", by: "Rohan", at: NOW }] });
    expect(add("check EVERY job tomorrow has a team")).toEqual({ ok: false, error: "That's already on your list." });
    expect(add("   ")).toEqual({ ok: false, error: "Say what to check every morning." });
    const second = add("List unpaid invoices over 7 days");
    if (second.ok) agents = second.agents;
    expect(changeDutyList(agents, MAYA, "Rohan", { action: "remove", number: 3 }, NOW)).toEqual({ ok: false, error: "Pick a number from 1 to 2." });
    const removed = changeDutyList(agents, MAYA, "Rohan", { action: "remove", number: 1 }, NOW);
    expect(removed.ok && removed.agent.duties.map((duty) => duty.text)).toEqual(["List unpaid invoices over 7 days"]);
    if (removed.ok) agents = removed.agents;
    const last = changeDutyList(agents, MAYA, "Rohan", { action: "remove", number: 1 }, NOW);
    expect(last.ok && last.agents["command:Maya"]).toBeUndefined();
  });

  it("each teammate keeps its own list, posted in the chat where it was given", () => {
    expect(dutyKey(MAYA)).toBe("command:Maya");
    expect(dutyKey(FELIX)).toBe("schedule:Felix");
    const felix = changeDutyList({}, FELIX, "Jo", { action: "add", text: "Check today's teams are confirmed" }, NOW);
    expect(felix.ok && felix.agent).toMatchObject({ channel: "schedule", forPerson: "Jo" });
  });

  it("one list per teammate (owner, 2026-12-20): a duty given in another chat goes onto the list they already have", () => {
    const first = changeDutyList({}, MAYA, "Rohan", { action: "add", text: "Check every job tomorrow has a team" }, NOW);
    if (!first.ok) throw new Error("not added");
    const onBoard = { name: "Maya", channel: "same-day-operations", place: "the Same day operations board" };
    const second = changeDutyList(first.agents, onBoard, "Rohan", { action: "add", text: "Tell me who called out today" }, NOW + 1);
    if (!second.ok) throw new Error("not added");
    expect(Object.keys(second.agents)).toEqual(["command:Maya"]);
    expect(second.agent).toMatchObject({ channel: "command", place: "Command Chat", role: "Customer care",
      duties: [{ text: "Check every job tomorrow has a team" }, { text: "Tell me who called out today" }] });
    expect(changeDutyList(second.agents, onBoard, "Rohan", { action: "add", text: "tell me who called out today" }, NOW + 2)).toEqual({ ok: false, error: "That's already on your list." });
    const removed = changeDutyList(second.agents, onBoard, "Rohan", { action: "remove", number: 1 }, NOW + 3);
    expect(removed.ok && removed.agent.duties.map((duty) => duty.text)).toEqual(["Tell me who called out today"]);
  });

  it("two lists already saved for the same teammate (before this fix) read as one, under the first, oldest duty first, no repeats", () => {
    const saved = { agents: {
      "command:Maya": { name: "Maya", channel: "command", role: "Customer care", place: "Command Chat", forPerson: "Rohan",
        duties: [{ text: "Check every job tomorrow has a team", by: "Rohan", at: NOW }, { text: "Same one", by: "Rohan", at: NOW + 1 }] },
      "same-day-operations:Felix": { name: "Felix", channel: "same-day-operations", role: "Operations", place: "the Same day operations board", forPerson: "Jo",
        duties: [{ text: "Confirm teams checked in", by: "Jo", at: NOW }] },
      "same-day-operations:Maya": { name: "Maya", channel: "same-day-operations", role: "Customer success", place: "the Same day operations board", forPerson: "Jo",
        duties: [{ text: "same one", by: "Jo", at: NOW + 2 }, { text: "Tell me who called out today", by: "Jo", at: NOW + 3 }] },
    } };
    const read = parseDuties(JSON.stringify(saved));
    expect(Object.keys(read)).toEqual(["command:Maya", "same-day-operations:Felix"]);
    expect(read["command:Maya"]).toMatchObject({ channel: "command", role: "Customer care", forPerson: "Jo" });
    expect(read["command:Maya"].duties.map((duty) => duty.text)).toEqual(["Check every job tomorrow has a team", "Same one", "Tell me who called out today"]);
    expect(read["same-day-operations:Felix"].duties.map((duty) => duty.text)).toEqual(["Confirm teams checked in"]);
  });

  it("reads a damaged setting as no duties rather than failing", () => {
    expect(parseDuties("not json")).toEqual({});
    expect(parseDuties(JSON.stringify({ agents: { x: { name: 1 }, y: { name: "Maya", channel: "command", duties: [{ text: "" }, { text: "Ok" }] } } })))
      .toEqual({ y: { name: "Maya", channel: "command", role: "", place: "", forPerson: "", duties: [{ text: "Ok" }] } });
  });
});

describe("once a day", () => {
  const ran: RunState = { date: "2026-12-19", trigger: "schedule", startedAt: NOW, finishedAt: NOW + 60_000, results: {} };
  it("Refresh any time, even before 7:00, never stops that day's 7:00 AM run", () => {
    const refreshed: RunState = { ...ran, trigger: "refresh" };
    expect(mayStart(refreshed, "schedule", "2026-12-19", NOW)).toEqual({ ok: true });
    expect(mayStart({ ...refreshed, scheduledOn: "2026-12-19" }, "schedule", "2026-12-19", NOW)).toEqual({ ok: false, reason: "Today's check already ran." });
    expect(mayStart({ ...refreshed, scheduledOn: "2026-12-18" }, "schedule", "2026-12-19", NOW)).toEqual({ ok: true });
  });
  it("the 7:00 AM job runs once per New York day; Refresh runs whenever nothing is running", () => {
    expect(MORNING_CRON).toBe("0 0 7 * * *");
    expect(mayStart(null, "schedule", "2026-12-19", NOW)).toEqual({ ok: true });
    expect(mayStart(ran, "schedule", "2026-12-19", NOW + 3_600_000)).toEqual({ ok: false, reason: "Today's check already ran." });
    expect(mayStart(ran, "schedule", "2026-12-20", NOW + 86_400_000)).toEqual({ ok: true });
    expect(mayStart(ran, "refresh", "2026-12-19", NOW + 3_600_000)).toEqual({ ok: true });
  });
  it("nothing starts while a check is running; a run stuck for 20 minutes (a restart) no longer blocks", () => {
    const going = { ...ran, finishedAt: null };
    expect(mayStart(going, "refresh", "2026-12-19", NOW + 60_000)).toEqual({ ok: false, reason: "The team is already checking." });
    expect(mayStart(going, "refresh", "2026-12-19", NOW + 21 * 60_000)).toEqual({ ok: true });
  });
  it("New York dates and day starts, through daylight saving", () => {
    expect(easternDate(Date.parse("2026-12-20T04:59:00Z"))).toBe("2026-12-19");
    expect(new Date(easternDayStart(NOW)).toISOString()).toBe("2026-12-19T05:00:00.000Z");
    expect(new Date(easternDayStart(Date.parse("2026-07-04T16:00:00Z"))).toISOString()).toBe("2026-07-04T04:00:00.000Z");
  });
});

describe("the report", () => {
  const input = { status: "needs_attention", title: "2 jobs tomorrow have no team", intro: "Morning @Rohan ☀️ two things need you.",
    spoken: "Morning Rohan. Two jobs tomorrow have no team yet.", checks: [{ text: "2 jobs tomorrow have no team", ok: false, note: "Casey Lark 10:00 AM" }, { text: "Every job today has a team", ok: true }] };
  it("needs a status, the three lines and at least one check", () => {
    expect(cleanReport({ ...input, status: "fine" })).toMatchObject({ ok: false });
    expect(cleanReport({ ...input, spoken: "" })).toMatchObject({ ok: false });
    expect(cleanReport({ ...input, checks: [] })).toMatchObject({ ok: false });
    const clean = cleanReport(input);
    expect(clean.ok && clean.report).toMatchObject({ status: "needs_attention", fixSteps: null, fixQuestion: "OK to go ahead?" });
  });
  it("a fix can be one step or several; steps become a plan that waits for the OK", () => {
    const one = cleanReport({ ...input, fixSteps: ["Text Team Alba to take Casey Lark at 10"] });
    expect(one.ok && one.report.fixSteps).toEqual(["Text Team Alba to take Casey Lark at 10"]);
    const two = cleanReport({ ...input, fixSteps: ["Text Team Alba", "Remind Rohan at 4"], fixQuestion: "Want me to handle these?" });
    expect(two.ok && two.report).toMatchObject({ fixSteps: ["Text Team Alba", "Remind Rohan at 4"], fixQuestion: "Want me to handle these?" });
  });
  it("the chat post lists each check with ✅ or ⚠️", () => {
    expect(reportBody({ intro: "Morning!", checks: [{ text: "A", ok: true }, { text: "B", ok: false, note: "n" }] })).toBe("Morning!\n\n✅ A\n⚠️ B (n)");
  });
  it("the check only looks things up, and says so to the teammate", () => {
    expect(MORNING_LOOKUPS).toEqual(["find_customer", "read_customer", "upcoming_visits", "schedule_for_day", "get_price", "open_tasks", "find_team_member", "find_team", "team_availability", "payments_check", "quality_check", "sales_check", "hr_check", "ratings"]);
    const agent: DutyAgent = { name: "Maya", channel: "command", role: "Customer care", place: "Command Chat", forPerson: "Rohan", duties: [{ text: "Check tomorrow's teams", by: "Rohan", at: NOW }] };
    const request = morningRequest(agent, NOW);
    expect(request).toContain("today is 2026-12-19, tomorrow is 2026-12-20");
    expect(request).toContain("1. Check tomorrow's teams");
    expect(request).toContain("Only look things up: don't change, book or send anything in this check.");
  });
  it("the full write-up (owner-approved 2026-12-20): asked for, kept (clipped), posted under the list and shown on the board", () => {
    const schema = MORNING_REPORT_TOOL.input_schema as { required: string[]; properties: Record<string, unknown> };
    expect(schema.required).toContain("details");
    expect(schema.properties.details).toBeDefined();
    const details = "New complaints\n- Ivy Reed (202) 555-2001: bathroom skipped, Team Alba";
    const clean = cleanReport({ ...input, details });
    expect(clean.ok && clean.report.details).toBe(details);
    const long = cleanReport({ ...input, details: "x".repeat(MORNING_DETAILS_MAX + 50) });
    expect(long.ok && long.report.details.length).toBe(MORNING_DETAILS_MAX);
    const none = cleanReport(input);
    expect(none.ok && none.report.details).toBe("");
    expect(reportBody({ intro: "Morning!", checks: [{ text: "A", ok: true }], details })).toBe(`Morning!\n\n✅ A\n\n${details}`);
    expect(reportBody({ intro: "Morning!", checks: [{ text: "A", ok: true }], details: "" })).toBe("Morning!\n\n✅ A");
    const agent: DutyAgent = { name: "Leela", channel: "office", role: "Customer complaints", place: "the Quality control board", forPerson: "Rohan", duties: [{ text: "Run the quality check", by: "Rohan", at: NOW }] };
    expect(morningRequest(agent, NOW)).toContain("with your full write-up in details");
    const view = agentMorningFromMetadata(JSON.stringify({ agentMorning: { intro: "Morning", checks: [{ text: "A", ok: true }], details } }));
    expect(view?.details).toBe(details);
    expect(agentMorningFromMetadata(JSON.stringify({ agentMorning: { intro: "Morning", checks: [{ text: "A", ok: true }] } }))?.details).toBeNull();
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    // One step per turn (owner-approved 2026-12-23): a plan's checklist gets its message id for its buttons; a morning update gets none.
    expect(page).toContain('<AgentPlanSteps plan={agentPlan} planId={agentPlanFromMetadata(message.metadata) ? message.id : undefined} />{agentPlan.details && <p className="bb-agent-plan-details">{renderMessageBody(agentPlan.details, mentionPattern)}</p>}');
  });
  it("duties in the chat (owner-approved 2026-12-20): ask about any duty, or for a summary, any time; nothing added without duties", () => {
    expect(dutiesInstructions(null)).toBe("");
    expect(dutiesInstructions({ name: "Nia", channel: "office", role: "", place: "", forPerson: "Rohan", duties: [] })).toBe("");
    const text = dutiesInstructions({ name: "Leela", channel: "office", role: "", place: "", forPerson: "Rohan",
      duties: [{ text: "Run the quality check for new complaints", by: "Rohan", at: NOW }, { text: "Low ratings", by: "Rohan", at: NOW }] });
    expect(text).toContain("=== YOUR MORNING DUTIES ===");
    expect(text).toContain("1. Run the quality check for new complaints\n2. Low ratings");
    expect(text).toContain("Anyone can ask you about any of these at any time");
    expect(text).toContain("When someone asks for your summary, update or check-in, check every duty now with your lookups (only look things up for this: don't change, book or send anything)");
    const live = read("server/maya/live.ts");
    expect(live).toContain("dutiesFor(db, teammate)");
    expect(live).toContain("const section = dutiesInstructions(duties);");
  });
  it("the board shows the update as a finished checklist", () => {
    const steps = agentMorningFromMetadata(JSON.stringify({ agentMorning: { intro: "Morning", checks: [{ text: "A", ok: true }, { text: "B", ok: false }] } }));
    expect(steps).toMatchObject({ intro: "Morning", state: "finished", steps: [{ text: "A", status: "done" }, { text: "B", status: "failed" }] });
    expect(agentMorningFromMetadata(null)).toBeNull();
  });
});

describe("Maya opens the morning meeting (owner-approved 2026-12-20)", () => {
  const NOW_OPEN = Date.parse("2026-12-20T12:00:00Z");
  const reports = [
    { name: "Amara", role: "Payments", status: "needs_attention" as const, title: "2 refunds waiting" },
    { name: "Diego", role: "Payroll", status: "on_track" as const, title: "All clear today" },
  ];
  it("is told every update in order, and who has none", () => {
    expect(openingRequest("Jo Park", reports, ["Felix"], NOW_OPEN)).toBe([
      "It's Sunday, December 20. Jo Park is opening the morning meeting now. The updates, in the order they show:",
      "- Amara (Payments): needs attention, \"2 refunds waiting\"",
      "- Diego (Payroll): on track, \"All clear today\"",
      "No update today from: Felix.",
    ].join("\n"));
    expect(MEETING_OPENING_TOOL.input_schema.required).toEqual(["spoken"]);
  });
  const full = reports.map((report) => ({ ...report, date: "2026-12-20", channel: "c", forPerson: "Jo Park", intro: "", spoken: "", checks: [], audioUrl: null, seconds: null, at: 1 }));
  it("written by the AI and recorded in Maya's voice; without the AI, or if it fails, there is none (the meeting starts as before)", async () => {
    const speak = vi.fn(async () => ({ url: "https://files.example.invalid/opening.mp3", seconds: 11 }));
    const client = { create: vi.fn()
      .mockResolvedValueOnce({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", id: "t1", name: "meeting_opening", input: { spoken: "Morning, Jo. Invented opening." } }] })
      .mockResolvedValueOnce({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: "OK" }] }) };
    expect(await writeMeetingOpening({ client: () => client as any, model: "m", speak, nowMs: () => NOW_OPEN }, "Jo Park", full as any, [], "2026-12-20"))
      .toEqual({ text: "Morning, Jo. Invented opening.", audioUrl: "https://files.example.invalid/opening.mp3", seconds: 11, at: NOW_OPEN });
    expect(speak).toHaveBeenCalledWith("Morning, Jo. Invented opening.", expect.objectContaining({ name: "Maya" }), "2026-12-20");
    const system = (client.create.mock.calls[0] as any)[0].system[0].text as string;
    expect(system).toContain("greet the person by first name");
    expect(system).toContain("don't call on anyone yourself");
    expect(system).toContain("word it your own way each day");
    expect(await writeMeetingOpening({ client: () => null, model: "m", speak }, "Jo Park", full as any, [], "2026-12-20")).toBeNull();
    expect(await writeMeetingOpening({ client: () => client as any, model: "m", speak }, "Jo Park", [], [], "2026-12-20")).toBeNull();
    const failing = { create: vi.fn(async () => { throw new Error("invented outage"); }) };
    expect(await writeMeetingOpening({ client: () => failing as any, model: "m", speak }, "Jo Park", full as any, [], "2026-12-20")).toBeNull();
    // No voice (no key, or ElevenLabs failed): the words are kept and Home reads them with the browser voice.
    const silent = { create: vi.fn().mockResolvedValueOnce({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", id: "t2", name: "meeting_opening", input: { spoken: "Morning." } }] })
      .mockResolvedValueOnce({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: "OK" }] }) };
    expect(await writeMeetingOpening({ client: () => silent as any, model: "m", speak: async () => { throw new Error("ElevenLabs answered 500"); }, nowMs: () => 5 }, "Jo Park", full as any, [], "2026-12-20"))
      .toEqual({ text: "Morning.", audioUrl: null, seconds: null, at: 5 });
  });
});

describe("the spoken update starts like a person would (owner, 2026-12-20)", () => {
  it("asks for a short line saying what they'll cover first, and not to repeat the name and job said before it", () => {
    const spoken = (MORNING_REPORT_TOOL.input_schema as any).properties.spoken.description as string;
    expect(spoken).toContain("one short line saying what you're about to cover");
    expect(spoken).toContain("I'll walk you through a couple of payment issues.");
    expect(spoken).toContain("Your name and job are said just before this, so don't repeat them.");
    expect(spoken).toContain("2 to 4 short sentences");
  });
});

describe("the voice (ElevenLabs)", () => {
  it("every AI teammate has their own voice: no two share one", async () => {
    const { BOARD_TEAM_ROSTER } = await import("../shared/boardTeams");
    const names = [...new Set(["Maya", ...Object.values(BOARD_TEAM_ROSTER).flatMap((board) => board.team.map((member) => member.name))])];
    expect(names.filter((name) => !AGENT_VOICES[name])).toEqual([]);
    const voices = names.map(voiceFor);
    expect(new Set(voices).size).toBe(names.length);
  });
  it("Maya uses the AI phone calls' voice", () => {
    expect(voiceFor("Maya")).toBe("9FuMHon7Kyk1AGgnR8C2");
    expect(voiceFor("Nobody")).toBe(AGENT_VOICES.Sofia);
    expect(mp3Seconds(160_000)).toBe(10);
  });
  it("needs the key; asks ElevenLabs for an mp3 with the calls' voice settings", async () => {
    await expect(elevenLabsSpeech("Hi", "v1", { apiKey: "", fetch: vi.fn() as any })).rejects.toThrow("ELEVENLABS_API_KEY is not set");
    const fetch = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer, text: async () => "" }));
    const audio = await elevenLabsSpeech("Morning Rohan.", "v1", { apiKey: "invented-key", fetch });
    expect(audio.byteLength).toBe(3);
    const [url, init] = fetch.mock.calls[0] as any;
    expect(url).toBe("https://api.elevenlabs.io/v1/text-to-speech/v1?output_format=mp3_44100_128");
    expect(init.headers["xi-api-key"]).toBe("invented-key");
    expect(JSON.parse(init.body)).toEqual({ text: "Morning Rohan.", model_id: "eleven_multilingual_v2", voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.3, use_speaker_boost: true, speed: 1.1 } });
  });
  it("a refusal or an empty answer is an error (the update is still posted; Home uses the browser voice)", async () => {
    const refused = vi.fn(async () => ({ ok: false, status: 401, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "bad key" }));
    await expect(elevenLabsSpeech("Hi", "v1", { apiKey: "k", fetch: refused })).rejects.toThrow("ElevenLabs answered 401");
    const empty = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" }));
    await expect(elevenLabsSpeech("Hi", "v1", { apiKey: "k", fetch: empty })).rejects.toThrow("ElevenLabs sent no audio");
  });
});

describe("Home", () => {
  const report = (over: Record<string, unknown> = {}) => ({ name: "Maya", role: "Customer care", channel: "command", status: "needs_attention" as const, title: "2 jobs tomorrow have no team",
    intro: "Morning", spoken: "Morning Rohan. Two jobs tomorrow have no team.", checks: [{ text: "2 jobs tomorrow have no team", ok: false, note: "Casey Lark 10:00 AM" }, { text: "Today is covered", ok: true }],
    audioUrl: "https://pub-invented.r2.dev/morning-updates/2026-12-19/maya.mp3", seconds: 9, at: NOW, ...over });
  const today = (over: Partial<MorningTodayView> = {}): MorningTodayView => ({ date: "2026-12-19", time: "7:00 AM", running: false, ranAt: NOW, agents: [
    { key: "command:Maya", name: "Maya", role: "Customer care", channel: "command", duties: ["Check tomorrow's teams", "Check today"], report: report(), result: { ok: true }, messageId: 5 },
    { key: "schedule:Felix", name: "Felix", role: "Scheduling", channel: "schedule", duties: ["Check confirmations"], report: null, result: { ok: false, reason: "x" }, messageId: null },
    { key: "payments:Mabel", name: "Mabel", role: "Payments", channel: "payments", duties: ["Unpaid invoices"], report: null, result: null, messageId: null },
  ], ...over });

  it("one card per teammate with duties: its update, or where its check stands", () => {
    const cards = homeBriefings(today());
    expect(cards.map((card) => [card.name, card.priority, card.urgent, card.href])).toEqual([
      ["Maya", "Needs attention", true, "/admin/boards/mib-command"],
      ["Felix", "Couldn't check", true, "/admin/boards/schedule"],
      ["Mabel", "Not checked yet", false, "/admin/boards/payments"],
    ]);
    expect(cards[0]).toMatchObject({ title: "2 jobs tomorrow have no team", detail: "2 checked · 1 needs attention", seconds: 9, voiceKey: `command:Maya@${NOW}`,
      audio: `/api/media-proxy?url=${encodeURIComponent("https://pub-invented.r2.dev/morning-updates/2026-12-19/maya.mp3")}` });
    expect(cards[2]).toMatchObject({ title: "Checks at 7:00 AM", voiceKey: null, text: null });
    expect(homeBriefings(today({ running: true }))[2].priority).toBe("Checking…");
    expect(homeBriefings(today({ agents: [{ ...today().agents[0], report: report({ status: "on_track", checks: [{ text: "All good", ok: true }] }) }] }))[0])
      .toMatchObject({ priority: "On track", urgent: false, detail: "1 checked · all fine" });
  });

  it("What needs your attention lists every ⚠️ and opens that teammate's board", () => {
    expect(attentionItems(today())).toEqual([{ key: "command:Maya:0", name: "Maya", dept: "Customer care", text: "2 jobs tomorrow have no team", note: "Casey Lark 10:00 AM",
      href: "/admin/boards/mib-command", portrait: expect.any(String) }]);
  });

  it("the Morning meeting has everyone with duties, in the page's order, and plays the ones who reported after the opening question", () => {
    // Owner, 2026-12-20: "make sure the entire team with duties is present".
    const meeting = meetingFromBriefings(homeBriefings(today()));
    expect(meeting.team.map((member) => [member.name, member.key])).toEqual([["Maya", `command:Maya@${NOW}`], ["Felix", "schedule:Felix"], ["Mabel", "payments:Mabel"]]);
    // An update recorded before the intro and sign-off (no "introduced"): the transcript says what the clip says.
    expect(meeting.lines).toEqual([{ who: "You", text: "Hey team, how are things going today?" }, { who: "Maya", text: "Morning Rohan. Two jobs tomorrow have no team." }]);
  });

  it("an update recorded with the intro and sign-off (or with no clip) reads the same way in the transcript and browser voice", () => {
    const introduced = homeBriefings(today({ agents: [{ ...today().agents[0], report: report({ introduced: true }) }] }))[0];
    expect(introduced.text).toBe(morningSpeech("Maya", "Customer care", "Morning Rohan. Two jobs tomorrow have no team."));
    expect(introduced.text).toMatch(/^.*Maya.*customer care.*Morning Rohan\. Two jobs tomorrow have no team\. .+$/);
    const noClip = homeBriefings(today({ agents: [{ ...today().agents[0], report: report({ audioUrl: null }) }] }))[0];
    expect(noClip.text).toBe(introduced.text);
    // The written update on the card is unchanged.
    expect(introduced.summary).toBe("Morning Rohan. Two jobs tomorrow have no team.");
  });

  it("clip links, lengths and boards", () => {
    expect(morningAudioSrc(null)).toBeNull();
    expect(morningAudioSrc("https://cdn.invented.example/a.mp3")).toBe("https://cdn.invented.example/a.mp3");
    expect(clipSeconds("one two three", 0)).toBe(2);
    expect(clipSeconds("x", 41)).toBe(41);
    expect(clipLabel(9)).toBe("0:09");
    expect(clipLabel(75)).toBe("1:15");
    expect(boardFor("nope")).toEqual({ label: "Command Chat", href: "/admin/command-chat" });
  });

  const page = read("client/src/pages/BaseboardHome.tsx");
  it("polls today's updates; Refresh runs the check now; with nobody on duty the sample briefing stays, with a note", () => {
    expect(page).toContain("trpc.morningUpdate.today.useQuery(undefined, {\n    refetchInterval: (query) => (query.state.data?.running ? 10_000 : 60_000),");
    expect(page).toContain("trpc.morningUpdate.refresh.useMutation(");
    expect(page).toContain('{refreshing || live.running ? "Checking…" : "↻ Refresh"}');
    expect(page).toContain("These are sample updates. Give an agent duties in chat");
    expect(page).toContain('<BriefingPage key={live ? "live" : "sample"}');
  });
  it("plays the clip, and falls back to the browser's voice when there is none or it won't play", () => {
    expect(page).toContain("const audio = player.current ?? (player.current = new Audio());");
    expect(page).toContain("audio.onerror = () => { audio.onerror = null; speak(); };");
    expect(page).toContain('void audio.play().catch(() => { if (mode.current === "audio") speak(); });');
  });
  it("the Human team section is unchanged (sample voices)", () => {
    expect(page).toContain("{HUMAN_TEAM.map((person) => (");
    expect(page).toContain("label={`${NAMES[person.key]} sample audio update`}");
  });
});

describe("wiring", () => {
  it("the 7:00 AM job, Home's two calls and the my_duties tool", () => {
    const cron = read("server/internalCron.ts");
    expect(cron).toContain('cron.schedule("0 0 7 * * *"');
    expect(cron).toContain('startMorningUpdatesLive("schedule")');
    expect(read("server/routers.ts")).toContain("morningUpdate: morningUpdateRouter,");
    const router = read("server/morningUpdateRouter.ts");
    expect(router.match(/opsChatProcedure\.(query|mutation)/g)).toEqual(["opsChatProcedure.query", "opsChatProcedure.mutation"]);
    const live = read("server/maya/live.ts");
    expect(live).toContain("if (!process.env.ELEVENLABS_API_KEY) return null;");
    expect(live).toContain('storagePut(`morning-updates/');
  });
});
