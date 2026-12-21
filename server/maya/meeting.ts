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
  cardCache?: Map<string, { at: number; cards: MeetingCard[] }> };

// ── The meeting pass ─────────────────────────────────────────────────────────────────────────────────────────────────

const passes = new Map<string, MeetingPass>();

export function createMeetingPass(person: string, members: MeetingMember[], nowMs: number): MeetingPass {
  for (const [token, pass] of Array.from(passes.entries())) if (!passLive(pass, nowMs)) passes.delete(token);
  const pass: MeetingPass = { token: randomBytes(24).toString("base64url"), person, members, lastKey: null, usedAt: nowMs, requests: [] };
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
  if (!report) return "No update today.";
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
  return `Use when ${pass.person} hands the floor to someone or moves the meeting along, in any words: calling on a teammate to give their update, asking for the next person, or asking for the update that was playing to carry on. Calling on a teammate by name is always this, never a transfer. Not for questions or requests about work.`;
}

export function moveParameters(pass: Pick<MeetingPass, "members">): Record<string, unknown> {
  const names = pass.members.map((member) => `${member.name} (${member.role})`).join(", ");
  return {
    type: "object",
    properties: { to: { type: "string", description: `"next" for the next person, "carry_on" to carry on with the update that was playing (only when asked to continue it, never when a teammate is named), or the first name of the teammate to hear from: ${names}. For a team or a job, give that teammate's name.` } },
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
    `- Your morning update plays from your recording when ${pass.person} calls on you; live, you are here for follow-ups. Never ask in general what ${pass.person} needs or how you can help.`,
    // Owner-approved 2026-12-20: "they should at least offer something if it's within their capability".
    `- When you talk about a problem you could fix with your tools on your board, offer that one thing in a short question with the specifics, for example "Want me to move Sadie from 8:30 to 10:30?". Answers from your board often end with such an offer: say it. When ${pass.person} says yes, call ${MEETING_DO_TOOL_NAME} with their yes and what it's for. Never do it without their yes, and don't offer again what they turned down.`,
    // Owner-approved 2026-12-21: "respond first, go quiet and then do the thing" (not "do the thing and then say ok done").
    `- When ${pass.person} gives an instruction or says yes to something to do (not a question), call ${MEETING_DO_TOOL_NAME} with their words and what it's for. It says "${MEETING_DO_LINE}" for you and it's done on your board while the meeting goes on: say nothing more until ${pass.person} speaks to you again.`,
    `- When ${pass.person} hands the floor to someone or moves the meeting along, in whatever words, call ${MEETING_MOVE_TOOL_NAME} and say nothing at all: the recording plays by itself.`,
    // Owner-approved 2026-12-20 ("when i call people they start with morning rohan instead of knowing it is their turn"):
    // calling on someone is always move_meeting, never a transfer; no greetings; carry_on never when a name is called.
    `- Calling on a teammate to speak, in any words ("Diego, your turn", "go ahead Diego", "let's hear from Diego"), means playing their update: call ${MEETING_MOVE_TOOL_NAME} with their first name yourself, whoever you are, and don't transfer. If it's you being called on, call ${MEETING_MOVE_TOOL_NAME} with your own name. This rule comes before every other rule here: when ${pass.person} calls on someone, it is their turn.`,
    `- If you were just handed this call and ${pass.person}'s last words called on you to speak or give your update, call ${MEETING_MOVE_TOOL_NAME} with your own name at once and say nothing: no greeting, no "good morning".`,
    `- Use "carry_on" only when ${pass.person} asks for the update that was paused to continue, never when ${pass.person} names a teammate.`,
    `- The meeting is already under way: never greet ${pass.person} or say good morning; go straight to the point.`,
    `- If ${pass.person} asks someone else in the meeting a question or request about work by name, transfer to them right away without saying anything.`,
    `- A "Meeting note" says whose recorded update is playing: ${pass.person}'s next questions are for that teammate. If that isn't you, transfer to them without saying anything when ${pass.person} next asks a question; if ${pass.person} calls on someone to speak instead, call ${MEETING_MOVE_TOOL_NAME} with that name.`,
    // Owner-approved 2026-12-21: "keep listening after it asks its question".
    `- A "Meeting note" can also say a recorded update has finished, with the question it ended on: ${pass.person}'s next words are the answer, for that teammate (a "yes" means yes to that question). If that isn't you, transfer to them without saying anything.`,
    `- Small talk: answer briefly yourself. Keep every answer short; this is a spoken meeting.`,
    // Owner, 2026-12-20: the team was saying "Dec 19" and 24-hour times.
    `- Say dates and times the way people say them out loud ("December 19th", "Tuesday the 22nd", "8:30 in the morning", "2 in the afternoon"), never short month names like "Dec", 24-hour times like "14:00" or dates written in numbers.`,
    `- If ${pass.person} cuts in, stop and listen; don't go back to what you were saying unless they ask. If an answer comes back after the conversation has moved on, give it in one short sentence, or leave it out if it no longer matters.`,
    `- Never read out links, IDs or long lists; give the gist and say the full detail is on ${boardName(member)} (in a PDF when the answer says one is attached).`,
    `- If ${pass.person} asks you to post or share something on a board (yours or another), call ${MEETING_DO_TOOL_NAME} with their words: you can post on any board from there.`,
    `- The team's recorded morning updates may be playing in the room. If what you hear is one of those updates (someone giving their morning update) and not ${pass.person} talking to you, don't answer it.`,
  ].join("\n");
}

/** The squad for the call: everyone in the meeting, the first one listening first. */
export function buildMeetingSquad(pass: MeetingPass, origin: string): Record<string, unknown> {
  return {
    name: "Morning meeting",
    members: pass.members.map((member) => {
      const url = meetingToolUrl(origin, pass.token, member.key);
      return {
        assistant: {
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
              messages: [
                { type: "request-start", content: "One moment." },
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
              // The whole reply, said at once (no "One moment"); the call doesn't wait for the work.
              messages: [{ type: "request-start", content: MEETING_DO_LINE }],
              server: { url, timeoutSeconds: 20 },
            }, {
              type: "function",
              function: { name: MEETING_MOVE_TOOL_NAME, description: moveDescription(pass), parameters: moveParameters(pass) },
              messages: [],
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
          // Only the tool calls go to this server, to the meeting's own address (never to Madison's call webhook).
          server: { url, timeoutSeconds: MEETING_TOOL_TIMEOUT_SECONDS },
          serverMessages: ["tool-calls"],
          // The meeting screen pauses the morning update playing while someone talks or an answer is looked up.
          clientMessages: ["transcript", "transfer-update", "speech-update", "status-update", "tool-calls", "tool-calls-result"],
          maxDurationSeconds: MEETING_MAX_SECONDS,
          silenceTimeoutSeconds: 300,
          backgroundSound: "off",
        },
        assistantDestinations: pass.members.filter((other) => other.key !== member.key).map((other) => ({
          type: "assistant", assistantName: other.name, message: "", transferMode: "swap-system-message-in-history",
          description: `Transfer when ${pass.person} asks ${other.name} (${other.role}) a question or request about work. Not when ${pass.person} calls on ${other.name} to speak or give their update: call ${MEETING_MOVE_TOOL_NAME} with their name for that.`,
        })),
      };
    }),
  };
}

// ── The request, on the teammate's board ─────────────────────────────────────────────────────────────────────────────

export type RelayDeps = {
  /** The chat's own answer (answerCommandMessage): the teammate reads the request and posts their answer. */
  answer(messageId: number): Promise<void>;
  broadcast(event: string, data: Record<string, unknown>): void;
  waitMs?: number;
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

export async function answerMeetingCall(input: { pass: unknown; agent: unknown; message: unknown }, getDb: () => Promise<Db>, deps: RelayDeps, nowMs: number):
  Promise<{ results: Array<{ toolCallId: string; result: string }> }> {
  const calls = readToolCalls(input.message);
  if (!calls.length) return { results: [] };
  const pass = usePass(input.pass, nowMs);
  const member = pass?.members.find((one) => one.key === input.agent) ?? null;
  const results: Array<{ toolCallId: string; result: string }> = [];
  for (const call of calls) {
    if (!pass || !member) { results.push({ toolCallId: call.id, result: "This meeting has ended. Ask them to start the meeting again." }); continue; }
    // The meeting screen plays the recording (it gets the same call); nothing to do here.
    if (call.name === MEETING_MOVE_TOOL_NAME) { results.push({ toolCallId: call.id, result: MOVE_DONE }); continue; }
    if (call.name !== MEETING_TOOL_NAME && call.name !== MEETING_DO_TOOL_NAME) { results.push({ toolCallId: call.id, result: "That isn't available here." }); continue; }
    const db = await getDb();
    if (!db) { results.push({ toolCallId: call.id, result: "The records aren't available right now." }); continue; }
    results.push({ toolCallId: call.id, result: await relayToAgent(db, pass, member, call.request, deps, { doIt: call.name === MEETING_DO_TOOL_NAME }) });
  }
  return { results };
}

export function doingItText(member: Pick<MeetingMember, "place">): string {
  return `Passed on: it's being done on ${boardName(member)} now, and the result will be posted there. "${MEETING_DO_LINE}" has been said already: say nothing.`;
}

export const MOVE_DONE = "Done: the meeting screen is playing it now. Say nothing.";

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
      system: `You are in the office's morning meeting with the AI team (${team}); their recorded morning updates play when ${pass.person} calls on them. ${pass.person} typed the message below. If it hands the floor to someone or moves the meeting along, call ${MEETING_MOVE_TOOL_NAME}. Otherwise (a question or a request) reply with just: question.`,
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
  return { client: createSalesAgentClient(apiKey), model: SALES_AGENT_MODEL };
}

/** The live app's way of answering: the board chat's own (./live). */
export function liveRelayDeps(): RelayDeps {
  return {
    answer: async (messageId) => { const { answerCommandMessage } = await import("./live"); await answerCommandMessage(messageId); },
    broadcast: (event, data) => { void import("../sseBroadcast").then(({ broadcastOpsUpdate }) => broadcastOpsUpdate(event as never, data as never)).catch(() => {}); },
  };
}

export function registerMeetingCallRoute(app: Express): void {
  app.post(MEETING_ROUTE, async (req: Request, res: Response) => {
    try {
      const { getDb } = await import("../db");
      const answer = await answerMeetingCall({ pass: req.query.pass, agent: req.query.agent, message: req.body?.message }, getDb, liveRelayDeps(), Date.now());
      res.status(200).json(answer);
    } catch (error) {
      console.error("[Meeting] request stopped:", error instanceof Error ? error.message : error);
      res.status(200).json({ results: readToolCalls(req.body?.message).map((call) => ({ toolCallId: call.id, result: "Something went wrong on my side. It may be on my board." })) });
    }
  });
}
