/**
 * Talking back in the morning meeting (owner-approved 2026-12-20: "as they give their report i can ask them to do
 * something right after or to explore something more").
 *
 * One live voice call per meeting (Vapi, the same service as the hiring interviews and Madison), with the whole team in
 * it: one voice per AI teammate with an update today, in their own ElevenLabs voice. The voice only listens and speaks;
 * every request goes to the same teammate the office chats with on their board, with the same instructions, records and
 * tools: it is posted on their board as "@Name …" from the person in the meeting, they answer it there as usual, and
 * their answer is read back. So everything said in the meeting is on the teammates' boards, and they act the same as
 * in chat.
 *
 * Nothing is saved in the Vapi account: the meeting's voices are sent with the call. Only signed-in office staff can
 * start one (a one-time meeting pass, kept in memory, 30 minutes after its last use). A call ends after 20 minutes.
 * No database change: the requests and answers are ordinary chat messages.
 *
 * All live (owner-approved 2026-12-22, "why cant it all be live?"): the meeting has no recordings any more. Opening the
 * meeting starts the live call; Maya says her opening in it, and each teammate gives their update live, in their own
 * voice, when it's their turn. The server keeps whose turn it is (pass.turn) and hands the call to them (./meetingFloor).
 */
import { randomBytes } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { Express, Request, Response } from "express";
import { and, asc, desc, eq, gt, inArray, like, or } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import { boardChatTeammates, failedText, MAYA_FAILED_ACTION, MAYA_TEAMMATE, type MayaClient, type Teammate } from "./chat";
import { MORNING_VOICE_SPEED, voiceFor, type MorningReport } from "./morning";
import { sayDatesAndTimes } from "../../shared/morningVoice";
import { buildCards, cleanCardPicks, type CardPick, type MeetingCard } from "./meetingCards";
import { activePlanFor } from "./plans";
import { checkRequest, giveFloor, MEETING_ASK_LINE, MEETING_PASS_TOOL_NAME, newCallState, observeCall, passToTeammate, sayInCall, type FloorDeps, type MeetingCallState } from "./meetingFloor";

type Db = any;

export const MEETING_PASS_MINUTES = 30;
export const MEETING_MAX_SECONDS = 20 * 60;
/** How long a request may take before the voice says it is still being worked on (the answer is still posted). */
export const MEETING_ANSWER_WAIT_MS = 200_000;
export const MEETING_TOOL_TIMEOUT_SECONDS = 240;
export const MEETING_TOOL_NAME = "ask_on_my_board";
/** An instruction or a yes (owner-approved 2026-12-21, "have it respond first, go quiet and then do the thing"): its own
 *  tool, so the line is said the moment it starts and the call never waits for the work, which is done on the board. */
export const MEETING_DO_TOOL_NAME = "do_on_my_board";
/** The owner's words (2026-12-21): the whole reply to an instruction, with no "One moment" before it. */
export const MEETING_DO_LINE = "Okay, I'll take care of it. Let me know if you need anything else.";
export const MEETING_ROUTE = "/api/vapi/meeting";
/** ElevenLabs' fastest model for live talk: the voices start speaking sooner (owner, 2026-12-20). */
export const MEETING_VOICE_MODEL = "eleven_flash_v2_5";
export const MEETING_START_SPEAKING = { waitSeconds: 0.6, smartEndpointingPlan: { provider: "livekit" } } as const;
export const MEETING_STOP_SPEAKING = { numWords: 0, voiceSeconds: 0.3, backoffSeconds: 1.5 } as const;
/** Handing the floor over (owner, 2026-12-20: "why are we hardcoding the handover, this is ai"): the AI decides when the
 * person is moving the meeting along, in whatever words, and calls this; the meeting screen plays the recording. */
export const MEETING_MOVE_TOOL_NAME = "move_meeting";
/** Deepgram's setting for short replies such as a name said on its own (its default, 10 ms, can miss one-word replies). */
export const MEETING_TRANSCRIBER_ENDPOINTING_MS = 300;
/** Deepgram's newer speech-to-text model: more accurate, and its name hints work better (Madison's calls keep Nova-2). */
export const MEETING_TRANSCRIBER_MODEL = "nova-3";

export type MeetingMember = Teammate & { key: string; update: string; messageId: number | null;
  /** The records their update is about (live cards, owner-approved 2026-12-20) and the fix they offered with it. */
  cards?: CardPick[]; offer?: { question: string; steps: string[] } | null };
/** requests: the ids of the messages the meeting posted on the boards (their answers' cards and work show on the screen). */
export type MeetingPass = { token: string; person: string; members: MeetingMember[]; lastKey: string | null; usedAt: number; requests?: number[];
  /** The live cards looked up lately (the screen asks every few seconds; records are looked up again after CARD_CACHE_MS). */
  cardCache?: Map<string, { at: number; cards: MeetingCard[] }>;
  /** The live call and who has the floor (owner-approved 2026-12-21, ./meetingFloor): on the server only, in memory. */
  call?: MeetingCallState;
  /** Whose morning update is under way, or was given last (all live, owner-approved 2026-12-22): "next" goes on from them. */
  turn?: string | null };

// ── The meeting pass ─────────────────────────────────────────────────────────────────────────────────────────────────

const passes = new Map<string, MeetingPass>();

/** firstKey: the teammate on the line when the call starts (Maya, who opens the meeting); the members stay in page order. */
export function createMeetingPass(person: string, members: MeetingMember[], nowMs: number, firstKey?: string | null): MeetingPass {
  for (const [token, pass] of Array.from(passes.entries())) if (!passLive(pass, nowMs)) passes.delete(token);
  const first = members.find((member) => member.key === firstKey) ?? members[0];
  const pass: MeetingPass = { token: randomBytes(24).toString("base64url"), person, members, lastKey: null, usedAt: nowMs, requests: [],
    call: newCallState(first?.key ?? "", nowMs), turn: null };
  passes.set(pass.token, pass);
  return pass;
}

function passLive(pass: MeetingPass, nowMs: number): boolean {
  return nowMs - pass.usedAt <= MEETING_PASS_MINUTES * 60_000;
}

/** The pass, if it exists and was used in the last 30 minutes (each use keeps it going). */
export function usePass(token: unknown, nowMs: number): MeetingPass | null {
  if (typeof token !== "string" || !token) return null;
  const pass = passes.get(token);
  if (!pass) return null;
  if (!passLive(pass, nowMs)) { passes.delete(token); return null; }
  pass.usedAt = nowMs;
  return pass;
}

export function endMeetingPass(token: unknown): void {
  if (typeof token === "string") passes.delete(token);
}

// ── Who is in the meeting ────────────────────────────────────────────────────────────────────────────────────────────

/** The teammate as their chat knows them (Maya in Command Chat, else from their board). */
export function meetingTeammate(name: string, channel: string, role: string): Teammate {
  if (channel === MAYA_TEAMMATE.channel && name === MAYA_TEAMMATE.name) return MAYA_TEAMMATE;
  const onBoard = boardChatTeammates(channel).find((mate) => mate.name === name);
  return onBoard ?? { name, role, channel, place: channel === MAYA_TEAMMATE.channel ? MAYA_TEAMMATE.place : `the ${channel} board` };
}

/** What they said this morning, as their voice keeps it in mind. */
export function updateText(report: MorningReport | null): string {
  if (!report) return NO_UPDATE;
  const checks = report.checks.map((check) => `- ${check.ok ? "OK" : "Needs attention"}: ${check.text}${check.note ? ` (${check.note})` : ""}`);
  const offer = report.offer?.steps.length
    ? [`You offered to fix it (waiting for their OK on your board): ${report.offer.question}`, ...report.offer.steps.map((step) => `- ${step}`)] : [];
  return [report.spoken || report.intro, ...checks, ...offer].join("\n").slice(0, 3000);
}

/** The teammates the person picked (the order they show in), from today's updates. Unknown keys are left out. */
export function meetingMembers(agents: Array<{ key: string; name: string; role: string; channel: string; report: MorningReport | null; messageId: number | null }>,
  keys: readonly string[]): MeetingMember[] {
  const byKey = new Map(agents.map((agent) => [agent.key, agent]));
  const members: MeetingMember[] = [];
  for (const key of keys) {
    const agent = byKey.get(key);
    if (!agent || members.some((member) => member.key === key)) continue;
    members.push({ ...meetingTeammate(agent.name, agent.channel, agent.role), key, update: updateText(agent.report), messageId: agent.messageId,
      cards: cleanCardPicks(agent.report?.cards), offer: agent.report?.offer?.steps.length ? agent.report.offer : null });
  }
  return members;
}

/** Who a typed question is for: a name (or @name) at the start, else whoever answered last, else the first. */
export function addressedMember(members: readonly MeetingMember[], text: string, lastKey: string | null): { member: MeetingMember; text: string } | null {
  if (!members.length) return null;
  const match = /^\s*@?([A-Za-z][A-Za-z'-]*)\b[\s,:;.!?-]*/.exec(text);
  if (match) {
    const named = members.find((member) => member.name.toLowerCase() === match[1].toLowerCase());
    if (named) return { member: named, text: text.slice(match[0].length).trim() || text.trim() };
  }
  const last = members.find((member) => member.key === lastKey);
  return { member: last ?? members[0], text: text.trim() };
}

// ── The voices (sent with the call; nothing is saved in the Vapi account) ────────────────────────────────────────────

/** The meeting's web address on this server (the same host Madison's calls use). */
export function meetingOrigin(webhookUrl = process.env.VAPI_WEBHOOK_URL ?? "https://quote.maidinblack.com/api/webhooks/vapi"): string {
  return new URL(webhookUrl).origin;
}

export function meetingToolUrl(origin: string, token: string, key: string): string {
  return `${origin}${MEETING_ROUTE}?pass=${encodeURIComponent(token)}&agent=${encodeURIComponent(key)}`;
}

/** The teammates' first names (letters only, once each), for the speech-to-text to listen for. */
export function meetingKeywords(pass: Pick<MeetingPass, "members">): string[] {
  const names = pass.members.map((member) => member.name.trim().split(/\s+/)[0]?.replace(/[^A-Za-z]/g, "") ?? "").filter(Boolean);
  return Array.from(new Set(names));
}

/** What move_meeting is for: the AI decides from what the person says, in any words. */
export function moveDescription(pass: Pick<MeetingPass, "person">): string {
  return `Use when ${pass.person} hands the floor to someone or moves the meeting along, in any words: calling on a teammate to give their update, asking for the next person, or asking for the update that was interrupted to carry on. Calling on a teammate by name is always this, never a transfer. Not for questions or requests about work.`;
}

export function moveParameters(pass: Pick<MeetingPass, "members">): Record<string, unknown> {
  const names = pass.members.map((member) => `${member.name} (${member.role})`).join(", ");
  return {
    type: "object",
    properties: { to: { type: "string", description: `"next" for the next person, "carry_on" to carry on with the update that was interrupted (only when asked to continue it, never when a teammate is named), or the first name of the teammate to hear from: ${names}. For a team or a job, give that teammate's name.` } },
    required: ["to"],
  };
}

/** How a teammate's board is said out loud ("the Sales board", "Command Chat"). */
export function boardName(member: Pick<MeetingMember, "place">): string {
  return member.place;
}

function voicePrompt(member: MeetingMember, pass: MeetingPass): string {
  const others = pass.members.filter((other) => other.key !== member.key).map((other) => `${other.name} (${other.role}, ${boardName(other)})`);
  return [
    `You are ${member.name}, an AI teammate at Maids in Black, a home cleaning company. Your job: ${member.role}.`,
    `You are in the morning meeting, on a live voice call with ${pass.person} from the office.${others.length ? ` Also in the meeting: ${others.join(", ")}.` : ""}`,
    // Owner, 2026-12-20: "they don't seem to understand what board their summary is associated with".
    `Your board is ${boardName(member)}: your morning update is posted there, with the full write-up as a PDF, and so are your answers here. Say so when it helps, for example "it's on ${boardName(member)}". "The board" on its own means yours, or the one being talked about.`,
    `This morning you gave this update:\n${sayDatesAndTimes(member.update)}`,
    `How to answer:`,
    `- For any question about work (your update, customers, bookings, the team, anything to check or find out), call ${MEETING_TOOL_NAME} with ${pass.person}'s words, then say what it returns, in your own words, short and natural for speech. Do not answer work questions from memory, and do not say you did something unless the result says so.`,
    // All live (owner-approved 2026-12-22): no recordings; each teammate gives their update themselves when it's their turn.
    `- When it's your turn (${pass.person} calls on you, or the meeting tells you it's your turn), give your morning update yourself, live: in your own words, short and natural for speech (about a minute at most), from your update above. Keep every name, number, amount, date and time exactly as in your update. No greeting: start with the update. End with the fix you offered, if any, as a short question; otherwise just stop. Don't call on the next person yourself.`,
    `- Outside your turn you are here for follow-ups. Never ask in general what ${pass.person} needs or how you can help.`,
    // Owner-approved 2026-12-20: "they should at least offer something if it's within their capability".
    `- When you talk about a problem you could fix with your tools on your board, offer that one thing in a short question with the specifics, for example "Want me to move Sadie from 8:30 to 10:30?". Answers from your board often end with such an offer: say it. When ${pass.person} says yes, call ${MEETING_DO_TOOL_NAME} with their yes and what it's for. Never do it without their yes, and don't offer again what they turned down.`,
    // Owner-approved 2026-12-21: "respond first, go quiet and then do the thing" (not "do the thing and then say ok done").
    `- When ${pass.person} gives an instruction or says yes to something to do (not a question), call ${MEETING_DO_TOOL_NAME} with their words and what it's for. It says "${MEETING_DO_LINE}" for you and it's done on your board while the meeting goes on: say nothing more until ${pass.person} speaks to you again.`,
    `- When ${pass.person} hands the floor to someone or moves the meeting along, in whatever words, call ${MEETING_MOVE_TOOL_NAME} and say nothing else: the meeting gives the turn, and tells you if it's yours.`,
    // Owner-approved 2026-12-20 ("when i call people they start with morning rohan instead of knowing it is their turn"):
    // calling on someone is always move_meeting, never a transfer; no greetings; carry_on never when a name is called.
    `- Calling on a teammate to speak, in any words ("Diego, your turn", "go ahead Diego", "let's hear from Diego"), means it's their turn to give their update: call ${MEETING_MOVE_TOOL_NAME} with their first name yourself, whoever you are, and don't transfer. If it's you being called on, call ${MEETING_MOVE_TOOL_NAME} with your own name. This rule comes before every other rule here: when ${pass.person} calls on someone, it is their turn.`,
    `- If you were just handed this call and the last words give you your turn, give your morning update right away: no greeting, no "good morning".`,
    `- Use "carry_on" only when ${pass.person} asks for the update that was interrupted to continue, never when ${pass.person} names a teammate. When you're told to carry on, continue from where you stopped without repeating what you already said.`,
    `- The meeting is already under way: never greet ${pass.person} or say good morning; go straight to the point.`,
    // Owner-approved 2026-12-21: the meeting (the server) hands the call over, never the voices themselves.
    `- If ${pass.person} asks or tells another teammate in the meeting something by name (not calling on them to speak), call ${MEETING_PASS_TOOL_NAME} with their first name and ${pass.person}'s words, and say nothing: the meeting hands it to them.`,
    `- Small talk: answer briefly yourself. Keep every answer short; this is a spoken meeting.`,
    // Owner, 2026-12-20: the team was saying "Dec 19" and 24-hour times.
    `- Say dates and times the way people say them out loud ("December 19th", "Tuesday the 22nd", "8:30 in the morning", "2 in the afternoon"), never short month names like "Dec", 24-hour times like "14:00" or dates written in numbers.`,
    `- If ${pass.person} cuts in, stop and listen; don't go back to what you were saying unless they ask. If an answer comes back after the conversation has moved on, give it in one short sentence, or leave it out if it no longer matters.`,
    `- Never read out links, IDs or long lists; give the gist and say the full detail is on ${boardName(member)} (in a PDF when the answer says one is attached).`,
    `- If ${pass.person} asks you to post or share something on a board (yours or another), call ${MEETING_DO_TOOL_NAME} with their words: you can post on any board from there.`,
  ].join("\n");
}

/** The squad for the call: everyone in the meeting, the one on the line first (Maya, who opens it). The meeting hands the
 *  call from one to another itself (./meetingFloor), so the voices have no transfers of their own (owner-approved 2026-12-21). */
export function buildMeetingSquad(pass: MeetingPass, origin: string): Record<string, unknown> {
  const state = (pass.call ??= newCallState(pass.members[0]?.key ?? "", pass.usedAt));
  state.origin = origin;
  const first = pass.members.find((member) => member.key === state.onLine);
  const ordered = first ? [first, ...pass.members.filter((member) => member !== first)] : pass.members;
  return { name: "Morning meeting", members: ordered.map((member) => ({ assistant: meetingAssistant(pass, member, origin) })) };
}

/** For the tools that hand the call over (owner-approved 2026-12-22): if the hand-over ends the request, nothing is said
 *  (Vapi's own fallback is "Sorry, an unexpected error occurred"). */
export const SILENT_IF_CUT_OFF = { type: "request-failed", content: "" } as const;

/** One teammate's voice in the call. */
export function meetingAssistant(pass: MeetingPass, member: MeetingMember, origin: string): Record<string, unknown> {
  const url = meetingToolUrl(origin, pass.token, member.key);
  return {
    name: member.name,
    firstMessageMode: "assistant-waits-for-user",
    model: {
      provider: "openai", model: "gpt-4o", temperature: 0.4,
      messages: [{ role: "system", content: voicePrompt(member, pass) }],
      tools: [{
        type: "function",
        function: {
          name: MEETING_TOOL_NAME,
          description: `Pass ${pass.person}'s question or request to you on your board, where you have all your records and tools. Returns your answer.`,
          parameters: { type: "object", properties: { request: { type: "string", description: `${pass.person}'s question or request, in their words.` } }, required: ["request"] },
        },
        // "One moment." is said by the meeting once the request is checked (./meetingFloor), so nothing here at the start.
        messages: [
          { type: "request-start", content: "" },
          { type: "request-response-delayed", timingMilliseconds: 20_000, content: "Still on it." },
        ],
        server: { url, timeoutSeconds: MEETING_TOOL_TIMEOUT_SECONDS },
      }, {
        type: "function",
        function: {
          name: MEETING_DO_TOOL_NAME,
          description: `${pass.person} gave you an instruction or said yes to something to do (not a question): it's done on your board, where you have all your records and tools, and the result is posted there. "${MEETING_DO_LINE}" is said as it starts.`,
          parameters: { type: "object", properties: { request: { type: "string", description: `What ${pass.person} wants done, in their words, and what a yes is for.` } }, required: ["request"] },
        },
        // The whole reply is said by the meeting once the request is checked (no "One moment"); the call doesn't wait for
        // the work. Nothing here at the start.
        messages: [{ type: "request-start", content: "" }],
        server: { url, timeoutSeconds: 20 },
      }, {
        type: "function",
        function: { name: MEETING_MOVE_TOOL_NAME, description: moveDescription(pass), parameters: moveParameters(pass) },
        // Nothing said if it's cut off: the meeting hands the call over as the update starts, which ends this request, and
        // without this Vapi says "Sorry, an unexpected error occurred" (owner-approved 2026-12-22).
        messages: [SILENT_IF_CUT_OFF],
        server: { url, timeoutSeconds: 10 },
      }, {
        type: "function",
        function: { name: MEETING_PASS_TOOL_NAME, description: passDescription(pass), parameters: passParameters(pass) },
        // Also hands the call over, so nothing said if it's cut off (as above).
        messages: [{ type: "request-start", content: "" }, SILENT_IF_CUT_OFF],
        server: { url, timeoutSeconds: 10 },
      }],
    },
    voice: { provider: "11labs", model: MEETING_VOICE_MODEL, voiceId: voiceFor(member.name), stability: 0.5, similarityBoost: 0.75, style: 0.3, useSpeakerBoost: true, speed: MORNING_VOICE_SPEED },
    // The teammates' names as words to listen for, and Deepgram's setting for short replies, so a name said on its
    // own is heard the first time (owner, 2026-12-20). Deepgram's newer model, Nova-3, with its name hints ("keyterm",
    // which replaces Nova-2's "keywords") (owner, 2026-12-20: "let's just try 1").
    transcriber: { provider: "deepgram", model: MEETING_TRANSCRIBER_MODEL, language: "en-US", keyterm: meetingKeywords(pass), endpointing: MEETING_TRANSCRIBER_ENDPOINTING_MS },
    // Smoother talk (owner, 2026-12-20): wait until the person has really finished (smart end-of-sentence detection,
    // not any short pause); one interruption stops them cleanly; background noise filtered, as on Madison's calls.
    startSpeakingPlan: MEETING_START_SPEAKING,
    stopSpeakingPlan: MEETING_STOP_SPEAKING,
    backgroundSpeechDenoisingPlan: { smartDenoisingPlan: { enabled: true } },
    // The tool calls, and what the meeting needs to know who has the floor (the call's control address, and which voice
    // Vapi started), go to this server, to the meeting's own address (never to Madison's call webhook).
    server: { url, timeoutSeconds: MEETING_TOOL_TIMEOUT_SECONDS },
    serverMessages: ["tool-calls", "status-update", "assistant.started"],
    // The meeting screen pauses the morning update playing while someone talks or an answer is looked up.
    clientMessages: ["transcript", "transfer-update", "speech-update", "status-update", "tool-calls", "tool-calls-result", "assistant.started"],
    // Commands to the call's control address need the public key (owner-approved 2026-12-21).
    monitorPlan: { controlAuthenticationEnabled: true },
    maxDurationSeconds: MEETING_MAX_SECONDS,
    silenceTimeoutSeconds: 300,
    backgroundSound: "off",
  };
}

/** pass_to_teammate (owner-approved 2026-12-21): a question or request for another teammate goes through the meeting. */
export function passDescription(pass: Pick<MeetingPass, "person">): string {
  return `Use when ${pass.person} asks or tells another teammate in the meeting something by name (not calling on them to speak: that's ${MEETING_MOVE_TOOL_NAME}). The meeting hands them the call and gives them ${pass.person}'s words.`;
}

export function passParameters(pass: Pick<MeetingPass, "person" | "members">): Record<string, unknown> {
  const names = pass.members.map((member) => member.name).join(", ");
  return {
    type: "object",
    properties: {
      to: { type: "string", description: `The first name of the teammate it's for: ${names}.` },
      request: { type: "string", description: `${pass.person}'s words to them, exactly as said.` },
    },
    required: ["to", "request"],
  };
}

// ── The request, on the teammate's board ─────────────────────────────────────────────────────────────────────────────

export type RelayDeps = {
  /** The chat's own answer (answerCommandMessage): the teammate reads the request and posts their answer. */
  answer(messageId: number): Promise<void>;
  broadcast(event: string, data: Record<string, unknown>): void;
  waitMs?: number;
  /** The live call's control (./meetingFloor): the acknowledgement and handovers. Without it nothing is said by the meeting. */
  floor?: FloorDeps;
};

/** Where the meeting's requests go: in the thread of the teammate's update today (so they see it), else on their board. */
async function threadFor(db: Db, member: MeetingMember): Promise<number | null> {
  if (!member.messageId) return null;
  const [row] = await db.select({ id: opsChatMessages.id, channel: opsChatMessages.channel, threadParentId: opsChatMessages.threadParentId })
    .from(opsChatMessages).where(eq(opsChatMessages.id, member.messageId)).limit(1);
  if (!row || row.channel !== member.channel) return null;
  return row.threadParentId ?? row.id;
}

/** Posts the request as the person, has the teammate answer it as in chat, and returns their answer. */
/** doIt (owner-approved 2026-12-21, "respond first, go quiet and then do the thing"): an instruction or a yes is posted and
 *  done on the board as usual, but the call doesn't wait for it: the line was already said and the result goes on the board. */
export async function relayToAgent(db: Db, pass: MeetingPass, member: MeetingMember, text: string, deps: RelayDeps, options: { doIt?: boolean } = {}): Promise<string> {
  const request = text.trim().slice(0, 3500);
  if (!request) return "I didn't catch that.";
  pass.lastKey = member.key;
  // Their morning plan waiting for this person's OK is in their main chat: the request goes there, so a yes runs the plan
  // the way it does in chat (owner-approved 2026-12-20: "ask if i want them to do the thing that will solve the issue").
  const waitingPlan = await activePlanFor(db, { channel: member.channel, threadParentId: null }, member.name).catch(() => null);
  const threadParentId = waitingPlan && waitingPlan.plan.state === "awaiting_ok" && waitingPlan.plan.requester === pass.person ? null : await threadFor(db, member);
  const [insert] = await db.insert(opsChatMessages).values({
    channel: member.channel, authorName: pass.person, authorRole: "office", body: `@${member.name} ${request}`,
    metadata: JSON.stringify({ via: "morning_meeting" }), threadParentId,
  });
  const requestId = Number((insert as { insertId?: number })?.insertId ?? 0);
  if (requestId) (pass.requests ??= []).push(requestId);
  deps.broadcast("new_message", { channel: member.channel, threadParentId: threadParentId ?? undefined });
  const finished = deps.answer(requestId).then(() => true, () => true);
  if (options.doIt) return doingItText(member);
  const waited = await Promise.race([finished, new Promise<false>((resolve) => setTimeout(() => resolve(false), deps.waitMs ?? MEETING_ANSWER_WAIT_MS))]);
  if (!waited) return "That's taking a while. I'll post the answer on my board.";
  const [reply] = await db.select({ body: opsChatMessages.body, authorRole: opsChatMessages.authorRole, quickAction: opsChatMessages.quickAction, mediaUrl: opsChatMessages.mediaUrl })
    .from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, member.channel), eq(opsChatMessages.authorName, member.name), gt(opsChatMessages.id, requestId),
      ...(threadParentId ? [eq(opsChatMessages.threadParentId, threadParentId)] : [])))
    .orderBy(desc(opsChatMessages.id)).limit(1);
  if (!reply) return "No answer came back. The AI teammates may be switched off.";
  if (reply.quickAction === MAYA_FAILED_ACTION) return failedText(member);
  const pdfs = attachedPdfNames(reply.mediaUrl);
  return `${spokenText(String(reply.body ?? ""))}${pdfs.length ? `\n\n(The full detail is in ${pdfs.length > 1 ? "PDFs" : "a PDF"} attached to this answer on ${boardName(member)}: ${pdfs.join(", ")}.)` : ""}`;
}

// ── The live cards (owner-approved 2026-12-20, ./meetingCards) ─────────────────────────────────────────────────────

export type MeetingDone = { id: string; teammate: string; teammateKey: string; at: number; text: string };
export type MeetingFeed = {
  /** By teammate (their key): the cards of their update, shown while it plays. */
  updates: Record<string, MeetingCard[]>;
  /** The cards of their answers in this meeting, newest first. */
  answers: MeetingCard[];
  /** The fix each teammate offered with their update, while it still waits for this person's OK. */
  offers: Record<string, { question: string; steps: string[] }>;
  /** What the teammates did during this meeting, newest first. */
  done: MeetingDone[];
};

const atMs = (value: unknown) => value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(String(value ?? "")) || 0;
const parse = (metadata: unknown): Record<string, any> | null => { try { const value = typeof metadata === "string" ? JSON.parse(metadata) : null; return value && typeof value === "object" ? value : null; } catch { return null; } };

export const CARD_CACHE_MS = 30_000;
async function cachedCards(pass: MeetingPass, id: string, nowMs: number, build: () => Promise<MeetingCard[]>): Promise<MeetingCard[]> {
  const cache = (pass.cardCache ??= new Map());
  const hit = cache.get(id);
  if (hit && nowMs - hit.at < CARD_CACHE_MS) return hit.cards;
  const cards = await build();
  cache.set(id, { at: nowMs, cards });
  return cards;
}

/** What the meeting screen shows beside the call: everything looked up now, read-only. */
export async function meetingFeed(db: Db, pass: MeetingPass, nowMs: number): Promise<MeetingFeed> {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(nowMs));
  const updates: MeetingFeed["updates"] = {};
  const offers: MeetingFeed["offers"] = {};
  for (const member of pass.members) {
    if (member.cards?.length) {
      const picks = member.cards;
      updates[member.key] = await cachedCards(pass, `u:${member.key}`, nowMs, () => buildCards(db, picks, { teammate: member.name, teammateKey: member.key, at: nowMs, source: "update", id: `u:${member.key}` }, today));
    }
    if (member.offer) {
      const plan = await activePlanFor(db, { channel: member.channel, threadParentId: null }, member.name).catch(() => null);
      if (plan && plan.plan.state === "awaiting_ok" && plan.plan.requester === pass.person) offers[member.key] = member.offer;
    }
  }
  const answers: MeetingCard[] = [];
  const done: MeetingDone[] = [];
  const firstRequest = Math.min(...(pass.requests ?? []));
  if (Number.isFinite(firstRequest)) {
    const byName = new Map(pass.members.map((member) => [`${member.channel}|${member.name}`, member]));
    const rows = await db.select({ id: opsChatMessages.id, channel: opsChatMessages.channel, authorName: opsChatMessages.authorName, metadata: opsChatMessages.metadata, createdAt: opsChatMessages.createdAt })
      .from(opsChatMessages)
      .where(and(gt(opsChatMessages.id, firstRequest - 1), eq(opsChatMessages.authorRole, "agent"),
        inArray(opsChatMessages.channel, Array.from(new Set(pass.members.map((member) => member.channel)))),
        inArray(opsChatMessages.authorName, Array.from(new Set(pass.members.map((member) => member.name)))),
        or(like(opsChatMessages.metadata, '%"meetingCards"%'), like(opsChatMessages.metadata, '%"mayaActions"%'))))
      .orderBy(asc(opsChatMessages.id)).limit(200);
    for (const row of Array.isArray(rows) ? rows : []) {
      const member = byName.get(`${row.channel}|${row.authorName}`);
      const metadata = parse(row.metadata);
      if (!member || !metadata) continue;
      const at = atMs(row.createdAt);
      const picks = cleanCardPicks(metadata.meetingCards);
      if (picks.length) answers.push(...await cachedCards(pass, `a:${row.id}`, nowMs, () => buildCards(db, picks, { teammate: member.name, teammateKey: member.key, at, source: "answer", id: `a:${row.id}` }, today)));
      const actions: any[] = Array.isArray(metadata.mayaActions) ? metadata.mayaActions : [];
      for (let index = 0; index < actions.length; index++) {
        const action = actions[index];
        if (action?.ok && typeof action.summary === "string" && action.summary.trim()) {
          done.push({ id: `d:${row.id}:${index}`, teammate: member.name, teammateKey: member.key, at, text: action.summary.trim().slice(0, 300) });
        }
      }
    }
  }
  return { updates, answers: answers.reverse(), offers, done: done.reverse() };
}

/** The PDF names in a message's file list (the chat's JSON list of links). */
export function attachedPdfNames(mediaUrl: unknown): string[] {
  if (typeof mediaUrl !== "string" || !mediaUrl) return [];
  try {
    const urls = JSON.parse(mediaUrl);
    return Array.isArray(urls) ? urls.filter((url): url is string => typeof url === "string" && /\.pdf($|[?#])/i.test(url))
      .map((url) => decodeURIComponent(url.split(/[?#]/)[0].split("/").pop() ?? "")).filter(Boolean) : [];
  } catch { return []; }
}

/** Chat formatting out, for the voice and the meeting's transcript. */
export function spokenText(body: string): string {
  return sayDatesAndTimes(body)
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ── The call's requests (POST /api/vapi/meeting) ─────────────────────────────────────────────────────────────────────

export type ToolCall = { id: string; name: string; request: string; to: string };

/** Both shapes Vapi sends ({id, name, parameters} and {id, function: {name, arguments}}), as vapiWebhook.ts reads them. */
export function readToolCalls(message: unknown): ToolCall[] {
  const body = (message ?? {}) as { type?: string; toolCallList?: unknown[]; toolCalls?: unknown[] };
  if (body.type !== "tool-calls") return [];
  const list = Array.isArray(body.toolCallList) ? body.toolCallList : Array.isArray(body.toolCalls) ? body.toolCalls : [];
  return list.flatMap((raw) => {
    const item = (raw ?? {}) as { id?: unknown; name?: unknown; parameters?: unknown; arguments?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const id = typeof item.id === "string" ? item.id : "";
    if (!id) return [];
    const name = typeof item.name === "string" ? item.name : typeof item.function?.name === "string" ? item.function.name : "";
    let args: unknown = item.parameters ?? item.arguments ?? item.function?.arguments ?? {};
    if (typeof args === "string") { try { args = JSON.parse(args); } catch { args = {}; } }
    const { request, to } = (args ?? {}) as { request?: unknown; to?: unknown };
    return [{ id, name, request: typeof request === "string" ? request : "", to: typeof to === "string" ? to : "" }];
  });
}

/** What the call says after a tool (Vapi's "request-complete" message, role assistant): exactly this, and the voice
 *  isn't asked to reply to the result (owner-approved 2026-12-22: "i can hear their instructions to themselves").
 *  Empty: nothing is said. */
export type MeetingSpoken = { type: "request-complete"; role: "assistant"; content: string };
export type MeetingToolResult = { toolCallId: string; result: string; message?: MeetingSpoken };
/** The meeting's notes to the voices ("Say nothing", "Passed to…") are never spoken: the call says `say` instead. */
export function spokenAs(toolCallId: string, result: string, say = ""): MeetingToolResult {
  return { toolCallId, result, message: { type: "request-complete", role: "assistant", content: say } };
}
/** A note from the meeting to the voice, not something to say (see spokenAs). */
export function isMeetingNote(result: string): boolean {
  return /\bsay nothing\b/i.test(result);
}

export async function answerMeetingCall(input: { pass: unknown; agent: unknown; message: unknown }, getDb: () => Promise<Db>, deps: RelayDeps, nowMs: number):
  Promise<{ results: MeetingToolResult[] }> {
  const calls = readToolCalls(input.message);
  const pass = usePass(input.pass, nowMs);
  const member = pass?.members.find((one) => one.key === input.agent) ?? null;
  const floor = deps.floor ?? NO_CONTROL;
  // Every message from the call tells the meeting who is on the line (./meetingFloor). From another call: ignored.
  const sameCall = pass && member ? observeCall(pass, member.key, input.message, floor) : false;
  if (!calls.length) return { results: [] };
  const results: MeetingToolResult[] = [];
  for (const call of calls) {
    if (!pass || !member) { results.push(spokenAs(call.id, MEETING_ENDED, MEETING_ENDED)); continue; }
    if (!sameCall) { results.push(spokenAs(call.id, NOT_THIS_CALL)); continue; }
    // Whose turn it is (all live, owner-approved 2026-12-22): the server gives it and hands them the call.
    if (call.name === MEETING_MOVE_TOOL_NAME) { results.push(moveResult(pass, member.key, call, floor)); continue; }
    // A question for another teammate: the meeting hands them the call and their question (owner-approved 2026-12-21).
    if (call.name === MEETING_PASS_TOOL_NAME) { results.push(passResult(call.id, passToTeammate(pass, member.key, call.id, call.to, call.request, input.message, floor))); continue; }
    if (call.name !== MEETING_TOOL_NAME && call.name !== MEETING_DO_TOOL_NAME) { results.push({ toolCallId: call.id, result: "That isn't available here." }); continue; }
    // Only the teammate with the floor, handover confirmed, and not a request already handled or from before their turn
    // (owner-approved 2026-12-21). Anyone else: nothing said, posted or done; the words go to the floor holder.
    const checked = checkRequest(pass, member.key, call.id, call.request, input.message, floor);
    if (!checked.ok) { results.push(spokenAs(call.id, checked.result)); continue; }
    const db = await getDb();
    if (!db) { results.push({ toolCallId: call.id, result: "The records aren't available right now." }); continue; }
    const doIt = call.name === MEETING_DO_TOOL_NAME;
    // The acknowledgement, in their voice, only now that the request is theirs.
    const said = await sayInCall(pass, doIt ? MEETING_DO_LINE : MEETING_ASK_LINE, floor);
    const answer = await relayToAgent(db, pass, member, call.request, deps, { doIt });
    // An instruction: the line was said by the meeting (or, if it couldn't be, is said now), then quiet; the work goes on
    // on the board. A question: the voice says the answer in its own words, as before.
    results.push(doIt ? spokenAs(call.id, said ? answer : sayItYourselfText(member), said ? "" : MEETING_DO_LINE) : { toolCallId: call.id, result: answer });
  }
  return { results };
}

/** pass_to_teammate's results: passed on or not for this voice, nothing is said; not in the meeting, said plainly; for
 *  this voice itself, it answers as usual. */
function passResult(toolCallId: string, result: string): MeetingToolResult {
  const missing = /^(.*) isn't in this meeting\. Say so in a few words\.$/.exec(result);
  if (missing) return spokenAs(toolCallId, result, `${missing[1]} isn't in this meeting.`);
  return isMeetingNote(result) ? spokenAs(toolCallId, result) : { toolCallId, result };
}

export function doingItText(member: Pick<MeetingMember, "place">): string {
  return `Passed on: it's being done on ${boardName(member)} now, and the result will be posted there. "${MEETING_DO_LINE}" has been said already: say nothing.`;
}

/** The meeting couldn't say the line (no control of the call): the voice says it. */
export function sayItYourselfText(member: Pick<MeetingMember, "place">): string {
  return `Passed on: it's being done on ${boardName(member)} now, and the result will be posted there. Say exactly "${MEETING_DO_LINE}" and nothing more.`;
}

export const MOVE_DONE = "Done: the meeting has given the turn. Say nothing.";
export const MEETING_ENDED = "This meeting has ended. Please start it again.";
export const NOT_THIS_CALL = "This isn't the meeting's call. Say nothing.";
/** No live call control (tests, or the typed box): nothing can be said or handed over by the meeting. */
const NO_CONTROL: FloorDeps = { send: async () => ({ ok: false, status: 0, error: "No live call control." }), controlWaitMs: 0 };

// ── Whose turn it is (all live, owner-approved 2026-12-22) ─────────────────────────────────────────────────────────

/** Said to a voice whose turn it is (its own move_meeting): it gives its update, live. */
export const YOUR_TURN = "It's your turn: give your morning update now, following your rules for giving it.";
/** Said to a voice asked to carry on with its update after being cut off. */
export const CARRY_ON = "Carry on with your morning update from where you stopped, without repeating what you already said.";
export const EVERYONE_LINE = "That's everyone for today.";
export const NO_UPDATE = "No update today.";
const firstNameOf = (name: string) => name.trim().split(/\s+/)[0] ?? name;
/** What the meeting says to a teammate it hands the call to, as the person's own words (./meetingFloor carryMessage). */
export const turnWords = (member: Pick<MeetingMember, "name">) => `${firstNameOf(member.name)}, your turn: please give your morning update.`;
export const carryOnWords = (member: Pick<MeetingMember, "name">) => `${firstNameOf(member.name)}, please carry on with your update from where you stopped.`;

export type MeetingTurn = { kind: "give"; member: MeetingMember; carryOn: boolean } | { kind: "say"; line: string };

/** Whose turn it is now ("next", "carry_on" or a first name), and keeps it (pass.turn). Teammates with no update are
 *  skipped by "next"; called by name, the meeting says they have none. */
export function nextTurn(pass: MeetingPass, to: string): MeetingTurn {
  const said = to.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const hasUpdate = (member: MeetingMember) => member.update !== NO_UPDATE;
  if (said === "carry_on") {
    const member = pass.members.find((one) => one.key === pass.turn);
    if (member) return { kind: "give", member, carryOn: true };
    return nextTurn(pass, "next");
  }
  if (said === "next") {
    const at = pass.members.findIndex((one) => one.key === pass.turn);
    const member = pass.members.slice(at + 1).find(hasUpdate);
    if (!member) return { kind: "say", line: EVERYONE_LINE };
    pass.turn = member.key;
    return { kind: "give", member, carryOn: false };
  }
  const wanted = to.trim().toLowerCase();
  const member = pass.members.find((one) => one.name.toLowerCase() === wanted) ?? pass.members.find((one) => firstNameOf(one.name).toLowerCase() === firstNameOf(wanted));
  if (!member) return { kind: "say", line: `${to.trim() || "That teammate"} isn't in this meeting.` };
  if (!hasUpdate(member)) return { kind: "say", line: `${member.name} has no update today.` };
  pass.turn = member.key;
  return { kind: "give", member, carryOn: false };
}

/** move_meeting from a voice: if the turn is theirs they give their update now; otherwise the meeting hands the call over
 *  and gives the new holder their turn, and this voice says nothing. */
export function moveResult(pass: MeetingPass, agentKey: string, call: ToolCall, floor: FloorDeps): MeetingToolResult {
  const seen = pass.call?.seen;
  if (seen?.has(call.id)) return spokenAs(call.id, MOVE_DONE);
  seen?.add(call.id);
  const turn = nextTurn(pass, call.to);
  if (turn.kind === "say") return spokenAs(call.id, "Said for you. Say nothing.", turn.line);
  if (turn.member.key === agentKey) return { toolCallId: call.id, result: turn.carryOn ? CARRY_ON : YOUR_TURN };
  void giveFloor(pass, turn.member.key, turn.carryOn ? carryOnWords(turn.member) : turnWords(turn.member), floor).catch(() => undefined);
  return spokenAs(call.id, `Passed to ${turn.member.name}. Say nothing.`);
}

/** A typed move (meetingAsk): the same turn, given in the live call. Returns the line for the meeting's transcript. */
export async function typedTurn(pass: MeetingPass, to: string, floor: FloorDeps): Promise<string> {
  const state = pass.call;
  if (!state?.controlUrl || state.ended) return "The live call is off. Press Mic to start it.";
  const turn = nextTurn(pass, to);
  if (turn.kind === "say") { await sayInCall(pass, turn.line, floor); return turn.line; }
  void giveFloor(pass, turn.member.key, turn.carryOn ? carryOnWords(turn.member) : turnWords(turn.member), floor).catch(() => undefined);
  return `${turn.member.name}'s turn.`;
}

// ── A typed message: moving the meeting along, or a question? (the same decision the live voices make) ───────────────

export type MoveDecider = { client: MayaClient; model: string };

/** "next", "carry_on" or a teammate's first name when the typed message moves the meeting along; null for a question
 * (or if the AI can't be asked: then it goes to the teammate as a question, as before). */
export async function typedMove(decider: MoveDecider | null, pass: Pick<MeetingPass, "person" | "members">, text: string): Promise<string | null> {
  if (!decider) return null;
  const tool: Anthropic.Tool = { name: MEETING_MOVE_TOOL_NAME, description: moveDescription(pass), input_schema: moveParameters(pass) as Anthropic.Tool.InputSchema };
  const team = pass.members.map((member) => `${member.name} (${member.role})`).join(", ");
  try {
    const response = await decider.client.create({
      model: decider.model, max_tokens: 300, tools: [tool],
      system: `You are in the office's morning meeting with the AI team (${team}); they give their morning updates live when ${pass.person} calls on them. ${pass.person} typed the message below. If it hands the floor to someone or moves the meeting along, call ${MEETING_MOVE_TOOL_NAME}. Otherwise (a question or a request) reply with just: question.`,
      messages: [{ role: "user", content: text.slice(0, 1000) }],
      output_config: { effort: "low" },
    } as Anthropic.MessageCreateParamsNonStreaming);
    const call = response.content.find((block): block is Anthropic.ToolUseBlock => block.type === "tool_use" && block.name === MEETING_MOVE_TOOL_NAME);
    const to = (call?.input as { to?: unknown } | undefined)?.to;
    return typeof to === "string" && to.trim() ? to.trim() : null;
  } catch (error) {
    console.warn("[Meeting] couldn't tell if the typed message moves the meeting:", error instanceof Error ? error.message : error);
    return null;
  }
}

/** The live app's decider: the same Claude client and model as the teammates' chat (./live). */
export async function liveMoveDecider(): Promise<MoveDecider | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const { createSalesAgentClient, SALES_AGENT_MODEL } = await import("../instinct/salesAgent/agent");
  // AI cost Phase 3: the "Morning check and meeting" choice in Settings → AI models (Sonnet 5.6 unless changed).
  const model = await (await import("../aiModels")).modelFor("morning").catch(() => SALES_AGENT_MODEL);
  return { client: createSalesAgentClient(apiKey), model };
}

/** The live app's way of answering: the board chat's own (./live). */
export function liveRelayDeps(pass?: MeetingPass | null): RelayDeps {
  return {
    answer: async (messageId) => { const { answerCommandMessage } = await import("./live"); await answerCommandMessage(messageId); },
    broadcast: (event, data) => { void import("../sseBroadcast").then(({ broadcastOpsUpdate }) => broadcastOpsUpdate(event as never, data as never)).catch(() => {}); },
    floor: liveFloorDeps(pass ?? null),
  };
}

/** The live call's control address (owner-approved 2026-12-21): commands with Vapi's public key, from this server only. */
export function liveFloorDeps(pass: MeetingPass | null): FloorDeps {
  return {
    send: async (url, body) => {
      try {
        const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${process.env.VAPI_PUBLIC_KEY ?? ""}`, "Content-Type": "application/json" },
          body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) });
        return { ok: response.ok, status: response.status, error: response.ok ? "" : (await response.text().catch(() => "")).slice(0, 300) };
      } catch (error) {
        return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) };
      }
    },
    assistantFor: (member) => (pass?.call?.origin ? meetingAssistant(pass, member, pass.call.origin) : null),
  };
}

export function registerMeetingCallRoute(app: Express): void {
  app.post(MEETING_ROUTE, async (req: Request, res: Response) => {
    try {
      const { getDb } = await import("../db");
      const answer = await answerMeetingCall({ pass: req.query.pass, agent: req.query.agent, message: req.body?.message }, getDb, liveRelayDeps(usePass(req.query.pass, Date.now())), Date.now());
      res.status(200).json(answer);
    } catch (error) {
      console.error("[Meeting] request stopped:", error instanceof Error ? error.message : error);
      res.status(200).json({ results: readToolCalls(req.body?.message).map((call) => ({ toolCallId: call.id, result: "Something went wrong on my side. It may be on my board." })) });
    }
  });
}
