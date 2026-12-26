/**
 * AI teammates calling office staff (owner-approved 2026-12-26: "what if agents had the ability to call human team members",
 * then the rules: "emergency lockout or cancelled team in the middle of the day and no one has responded to the issue for
 * like 20 minutes. or they can call at the direction of a human", "Everyone at once", "Stop, leave the card",
 * "One call per card", then "Approved").
 *
 * A teammate calls only in these two cases:
 *  1. Emergency nobody picked up: a lockout card or an emergency ("team can't make it") card in Command Chat has needed a
 *     person for 20 minutes and nobody on the staff responded (a button, a claim or a reply on it). The teammate rings every
 *     active office staff member at once; the first to answer takes it. One call per card, ever (the call's first line on
 *     the card carries a unique key, so two servers or a restart never call twice).
 *  2. A person asks ("@Maya call @carolann and see if she's at her desk"): call_staff rings the people named, and the
 *     teammate reports back in that thread.
 * No answer in 45 seconds (or everyone declines): a "Missed call" line on the card or thread; nothing else changes.
 *
 * The call rings with the same popup as a staff call (../staffCalls, StaffCalls.tsx). Answering starts a live voice call in
 * the browser (Vapi, as in the morning meeting), in the teammate's own voice. The voice only listens and speaks: questions
 * and instructions go to the same teammate on their board, in the card's (or the request's) thread, exactly as the morning
 * meeting does (./meeting relayToAgent), so nothing is done without the person's yes and everything is on the board.
 * Before the call ends the teammate posts a short note of what was said (report_back).
 *
 * Kept in memory like staff calls: no database change. A restart forgets a call that was ringing; the card stays as it is.
 * Nothing is saved in the Vapi account (the voice is sent with the call). Follows the AI teammates' on/off switch.
 * Logged as [TeammateCall].
 */
import { randomBytes } from "node:crypto";
import type { Express, Request, Response } from "express";
import { and, desc, eq, gt, gte, sql } from "drizzle-orm";
import { agents, opsChatMessages } from "../../drizzle/schema";
import { BOARD_TEAM_ROSTER } from "../../shared/boardTeams";
import { failedText, MAYA_FAILED_ACTION, MAYA_TEAMMATE, boardChatTeammates, type Teammate } from "./chat";
import { MORNING_VOICE_SPEED, voiceFor } from "./morning";
import {
  attachedPdfNames, meetingOrigin, MEETING_DO_LINE, MEETING_START_SPEAKING, MEETING_STOP_SPEAKING, MEETING_TRANSCRIBER_ENDPOINTING_MS,
  MEETING_TRANSCRIBER_MODEL, MEETING_VOICE_MODEL, readToolCalls, spokenAs, spokenText, type MeetingToolResult,
} from "./meeting";
import { sayDatesAndTimes } from "../../shared/morningVoice";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** An unanswered call stops ringing after this long (the same as a staff call). */
export const TEAMMATE_RING_MS = 45_000;
/** Owner, 2026-12-26: "no one has responded to the issue for like 20 minutes". */
export const EMERGENCY_UNANSWERED_MS = 20 * 60_000;
/** Vapi needs a longest call; the owner chose no limit, so this is only the room's hour (as a staff call's). */
export const TEAMMATE_CALL_MAX_SECONDS = 60 * 60;
/** "Rohan answered" is shown to the others this long. */
export const TAKEN_SHOWN_MS = 10_000;
export const TEAMMATE_CALL_ROUTE = "/api/vapi/teammate-call";
export const ASK_TOOL = "ask_on_my_board";
export const DO_TOOL = "do_on_my_board";
export const REPORT_TOOL = "report_back";
export const CALL_STAFF_TOOL = "call_staff";
/** The unique key of an emergency call's first line on its card: one call per card, ever. */
export const CARD_CALL_KEY_PREFIX = "teammate-call:card:";
const ANSWER_WAIT_MS = 200_000;
const LOCKOUT_CARD = "lockout_case";
const EMERGENCY_CARD = "emergency_case";
/** Lockout steps where the card waits for a person (the others are LeadFlow waiting on its own). */
const LOCKOUT_NEEDS_PERSON = new Set(["needs_text", "offer_call", "office"]);

const log = (message: string) => console.log(`[TeammateCall] ${message}`);
const first = (name: string) => name.trim().split(/\s+/)[0] || name;

export type CallPerson = { key: string; name: string; agentId: number | null };
export type CallIdentity = { key: string; agentId: number | null; name: string };
export type TeammateCall = {
  id: string;
  /** In the voice's tool address: only this call's voice can post on the board. */
  token: string;
  teammate: Teammate;
  /** The popup's "about" line. */
  about: string;
  /** What the voice knows about why it called. */
  brief: string;
  reason: "emergency" | "asked";
  askedBy: string | null;
  /** Where the call's lines, questions and notes go: a card's thread or the request's thread. */
  place: { channel: string; parentId: number };
  cardId: number | null;
  ringing: CallPerson[];
  declined: string[];
  status: "ringing" | "active" | "ended";
  outcome: "answered" | "missed" | "declined" | null;
  answeredBy: CallPerson | null;
  createdAt: number;
  answeredAt: number | null;
  endedAt: number | null;
  reported: boolean;
};

export const teammateCallStore = new Map<string, TeammateCall>();

export type TeammateCallDeps = {
  db: Db;
  now?: number;
  /** Vapi's public key (the browser starts the call with it). Without it teammates don't call. */
  publicKey?: string;
  /** Where Vapi sends the voice's tool calls (this server). */
  origin?: string;
  /** The board chat's own answer (./live answerCommandMessage). */
  answer?: (messageId: number) => Promise<void>;
  broadcast?: (event: string, data: Record<string, unknown>) => void;
  /** Someone already on a staff call (../staffCalls) isn't rung. */
  onStaffCall?: (person: CallPerson) => boolean;
  waitMs?: number;
};

const isPerson = (person: CallPerson, identity: CallIdentity) =>
  (person.agentId !== null && identity.agentId !== null && person.agentId === identity.agentId) || person.key === identity.key;
const nowOf = (deps: { now?: number }) => deps.now ?? Date.now();
const broadcastOf = (deps: TeammateCallDeps) => (event: string, data: Record<string, unknown>) => { try { deps.broadcast?.(event, data); } catch { /* refresh only */ } };

export function teammateCallsOn(publicKey = process.env.VAPI_PUBLIC_KEY ?? ""): boolean {
  return Boolean(publicKey);
}

/** Every AI teammate's name (a claim by one of them isn't a person responding). */
export function aiTeammateNames(): Set<string> {
  const names = new Set<string>([MAYA_TEAMMATE.name.toLowerCase()]);
  for (const channel of Object.keys(BOARD_TEAM_ROSTER)) for (const teammate of boardChatTeammates(channel)) names.add(teammate.name.toLowerCase());
  names.add("leadflow ai");
  return names;
}

/** The active office staff, as staff calls know them. */
export async function activeStaff(db: Db): Promise<CallPerson[]> {
  const rows = await db.select({ id: agents.id, name: agents.name, email: agents.email }).from(agents).where(eq(agents.isActive, 1)) as Array<{ id: number; name: string; email: string }>;
  return (Array.isArray(rows) ? rows : []).map((row) => ({ key: row.email, name: row.name, agentId: row.id }));
}

/** The staff named (full name, or first name when only one person has it). Unknown or unclear names come back separately. */
export function matchStaff(staff: readonly CallPerson[], names: readonly string[]): { found: CallPerson[]; unclear: string[] } {
  const found: CallPerson[] = [];
  const unclear: string[] = [];
  for (const raw of names) {
    const name = raw.replace(/^@/, "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!name) continue;
    const full = staff.filter((person) => person.name.trim().toLowerCase().replace(/\s+/g, " ") === name);
    const byFirst = full.length ? full : staff.filter((person) => first(person.name).toLowerCase() === name.split(" ")[0] && name.split(" ").length === 1);
    if (byFirst.length === 1) { if (!found.some((person) => person.key === byFirst[0].key)) found.push(byFirst[0]); }
    else unclear.push(raw.trim());
  }
  return { found, unclear };
}

function busy(person: CallPerson, deps: TeammateCallDeps): boolean {
  if (deps.onStaffCall?.(person)) return true;
  return Array.from(teammateCallStore.values()).some((call) => call.status !== "ended"
    && (call.status === "active" ? Boolean(call.answeredBy && call.answeredBy.key === person.key) : call.ringing.some((one) => one.key === person.key)));
}

/** A thread line from the teammate (call started, missed, answered, the call's note). */
async function postLine(deps: TeammateCallDeps, call: Pick<TeammateCall, "id" | "teammate" | "place">, body: string, dedupKey?: string): Promise<boolean> {
  try {
    await deps.db.insert(opsChatMessages).values({
      channel: call.place.channel, authorName: call.teammate.name, authorRole: "agent", body: body.slice(0, 4000),
      metadata: JSON.stringify({ via: "teammate_call", callId: call.id }), threadParentId: call.place.parentId,
      ...(dedupKey ? { activeDedupKey: dedupKey } : {}),
    });
  } catch (error) {
    if (dedupKey) return false;
    log(`line not posted (${error instanceof Error ? error.message.slice(0, 160) : String(error)})`);
    return false;
  }
  broadcastOf(deps)("new_message", { channel: call.place.channel, threadParentId: call.place.parentId });
  return true;
}

export type StartInput = {
  teammate: Teammate; to: CallPerson[]; about: string; brief: string; reason: "emergency" | "asked";
  askedBy?: string | null; place: { channel: string; parentId: number }; cardId?: number | null;
};

/** Ring the people (all at once). Those already on a call aren't rung. */
export function ringTeammateCall(deps: TeammateCallDeps, input: StartInput): { ok: true; call: TeammateCall } | { ok: false; reason: string } {
  if (!teammateCallsOn(deps.publicKey)) return { ok: false, reason: "Calls from AI teammates aren't set up here (no live voice)." };
  const now = nowOf(deps);
  const free = input.to.filter((person) => !busy(person, deps));
  if (!free.length) return { ok: false, reason: input.to.length === 1 ? `${input.to[0].name} is on another call.` : "Everyone is on another call." };
  const call: TeammateCall = {
    id: `tc_${now.toString(36)}_${randomBytes(4).toString("hex")}`, token: randomBytes(24).toString("hex"),
    teammate: input.teammate, about: input.about.trim().slice(0, 160), brief: input.brief.trim().slice(0, 3000),
    reason: input.reason, askedBy: input.askedBy ?? null, place: input.place, cardId: input.cardId ?? null,
    ringing: free, declined: [], status: "ringing", outcome: null, answeredBy: null,
    createdAt: now, answeredAt: null, endedAt: null, reported: false,
  };
  teammateCallStore.set(call.id, call);
  log(`${call.teammate.name} is calling ${free.map((person) => person.name).join(", ")} (${call.reason})`);
  return { ok: true, call };
}

function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return `${minutes} min`;
}

/** The thread line when nobody took the call. */
export function missedLine(call: Pick<TeammateCall, "reason" | "ringing">, declined: boolean): string {
  if (call.reason === "emergency") return declined ? "📞 I called the office about this and everyone declined." : "📞 I called the office about this and nobody answered.";
  const who = call.ringing.length === 1 ? first(call.ringing[0].name) : null;
  if (who) return declined ? `📞 ${who} declined my call.` : `📞 ${who} didn't answer.`;
  return declined ? "📞 Everyone declined my call." : "📞 Nobody answered my call.";
}

async function endCall(deps: TeammateCallDeps, call: TeammateCall, outcome: "missed" | "declined" | null, now: number, heard: string[] = []): Promise<void> {
  if (call.status === "ended") return;
  const wasActive = call.status === "active";
  call.status = "ended";
  call.endedAt = now;
  if (outcome) call.outcome = outcome;
  if (!wasActive) {
    await postLine(deps, call, missedLine(call, outcome === "declined"));
    return;
  }
  const person = call.answeredBy ? first(call.answeredBy.name) : "them";
  if (call.reported) return;
  // No note from the call: what the person said, so the thread still shows it.
  const said = heard.map((line) => line.trim()).filter(Boolean).slice(-4);
  await postLine(deps, call, `📞 Call with ${person} · ${duration(now - (call.answeredAt ?? now))}.${said.length ? ` ${person} said: "${said.join(" ").slice(0, 600)}"` : ""}`);
}

/** Calls ringing too long become missed calls; finished calls are forgotten after a while. */
export async function sweepTeammateCalls(deps: TeammateCallDeps, now = nowOf(deps)): Promise<void> {
  for (const call of Array.from(teammateCallStore.values())) {
    if (call.status === "ringing" && now - call.createdAt >= TEAMMATE_RING_MS) await endCall(deps, call, "missed", now);
    else if (call.status === "active" && call.answeredAt && now - call.answeredAt >= (TEAMMATE_CALL_MAX_SECONDS + 60) * 1000) await endCall(deps, call, null, now);
    else if (call.status === "ended" && call.endedAt && now - call.endedAt >= 10 * 60_000) teammateCallStore.delete(call.id);
  }
}

export type TeammateIncoming = { callId: string; fromName: string; fromPhotoUrl: string | null; startedAt: number; about: string; teammate: true };

/** For the popup: teammate calls ringing for me, and calls someone else just answered ("Rohan answered"). */
export async function teammateCallState(deps: TeammateCallDeps, identity: CallIdentity): Promise<{ incoming: TeammateIncoming[]; taken: Array<{ callId: string; teammate: string; byName: string }> }> {
  const now = nowOf(deps);
  await sweepTeammateCalls(deps, now);
  const incoming: TeammateIncoming[] = [];
  const taken: Array<{ callId: string; teammate: string; byName: string }> = [];
  for (const call of Array.from(teammateCallStore.values())) {
    const mine = call.ringing.find((person) => isPerson(person, identity));
    if (!mine) continue;
    if (call.status === "ringing" && !call.declined.includes(mine.key)) {
      incoming.push({ callId: call.id, fromName: call.teammate.name, fromPhotoUrl: null, startedAt: call.createdAt, about: call.about, teammate: true });
    } else if (call.answeredBy && !isPerson(call.answeredBy, identity) && call.answeredAt && now - call.answeredAt < TAKEN_SHOWN_MS) {
      taken.push({ callId: call.id, teammate: call.teammate.name, byName: call.answeredBy.name });
    }
  }
  return { incoming, taken };
}

export class TeammateCallError extends Error {
  constructor(public code: "NOT_FOUND" | "CONFLICT" | "PRECONDITION_FAILED", message: string) { super(message); }
}

/** Answer: the first person rung to answer takes the call. Returns what the browser starts the voice with. */
export async function answerTeammateCall(deps: TeammateCallDeps, identity: CallIdentity, callId: string): Promise<{ callId: string; publicKey: string; assistant: Record<string, unknown>; teammate: string; about: string }> {
  const now = nowOf(deps);
  await sweepTeammateCalls(deps, now);
  const call = teammateCallStore.get(callId);
  const person = call?.ringing.find((one) => isPerson(one, identity));
  if (!call || !person) throw new TeammateCallError("NOT_FOUND", "That call has ended.");
  if (call.status !== "ringing") {
    if (call.answeredBy && !isPerson(call.answeredBy, identity)) throw new TeammateCallError("CONFLICT", `${call.answeredBy.name} already answered.`);
    if (call.status === "ended") throw new TeammateCallError("NOT_FOUND", "That call has ended.");
  }
  if (!teammateCallsOn(deps.publicKey)) throw new TeammateCallError("PRECONDITION_FAILED", "Live voice isn't set up here.");
  if (call.status === "ringing") {
    call.status = "active";
    call.outcome = "answered";
    call.answeredBy = person;
    call.answeredAt = now;
    log(`${person.name} answered ${call.teammate.name}'s call`);
  }
  return { callId: call.id, publicKey: deps.publicKey ?? "", assistant: teammateAssistant(call, deps.origin ?? meetingOrigin()), teammate: call.teammate.name, about: call.about };
}

export async function declineTeammateCall(deps: TeammateCallDeps, identity: CallIdentity, callId: string): Promise<{ ok: true }> {
  const call = teammateCallStore.get(callId);
  const person = call?.ringing.find((one) => isPerson(one, identity));
  if (!call || !person || call.status !== "ringing") return { ok: true };
  if (!call.declined.includes(person.key)) call.declined.push(person.key);
  if (call.ringing.every((one) => call.declined.includes(one.key))) await endCall(deps, call, "declined", nowOf(deps));
  return { ok: true };
}

/** Hung up in the browser. `heard`: what the person said (the call's own captions), for the thread when no note was posted. */
export async function endTeammateCall(deps: TeammateCallDeps, identity: CallIdentity, callId: string, heard: string[] = []): Promise<{ ok: true }> {
  const call = teammateCallStore.get(callId);
  if (!call || !call.answeredBy || !isPerson(call.answeredBy, identity)) return { ok: true };
  await endCall(deps, call, null, nowOf(deps), heard);
  return { ok: true };
}

// ── The voice (sent with the call; nothing is saved in the Vapi account) ─────────────────────────────────────────────

export function teammateCallToolUrl(origin: string, token: string): string {
  return `${origin}${TEAMMATE_CALL_ROUTE}?call=${encodeURIComponent(token)}`;
}

export function teammateVoicePrompt(call: TeammateCall): string {
  const person = call.answeredBy?.name ?? "the person";
  const name = first(person);
  const reportFor = call.reason === "asked" && call.askedBy ? call.askedBy : "the team";
  return [
    `You are ${call.teammate.name}, an AI teammate at Maids in Black, a home cleaning company. Your job: ${call.teammate.role}.`,
    `You called ${person} from the office team, and they answered: you are on a live voice call through LeadFlow.`,
    `Why you called:\n${sayDatesAndTimes(call.brief)}`,
    `How to talk:`,
    `- Start right away: say hi to ${name}, that it's ${call.teammate.name}, and why you're calling, in one or two short sentences.${call.reason === "asked" ? ` Give the message you were asked to give and ask what you were asked to find out.` : " Then say what you could do about it, as a short question."}`,
    `- For any question about work (customers, bookings, the team, anything to check), call ${ASK_TOOL} with ${name}'s words, then say what it returns, short and in your own words. Don't answer work questions from memory, and don't say you did something unless the result says so.`,
    `- When ${name} gives an instruction or says yes to something to do, call ${DO_TOOL} with their words and what it's for. It's done on your board while you talk. Never do anything without their yes.`,
    `- When you have what you called for, or ${name} is wrapping up, call ${REPORT_TOOL} once with a short note for ${reportFor}: what ${name} said and decided. Then say a short goodbye.`,
    `- Keep every answer short; this is a phone call. Say dates and times the way people say them out loud. Never read out links, IDs or long lists.`,
    `- If ${name} cuts in, stop and listen.`,
  ].join("\n");
}

export function teammateAssistant(call: TeammateCall, origin: string): Record<string, unknown> {
  const url = teammateCallToolUrl(origin, call.token);
  const name = call.answeredBy ? first(call.answeredBy.name) : "";
  return {
    name: call.teammate.name,
    firstMessageMode: "assistant-speaks-first-with-model-generated-message",
    model: {
      provider: "openai", model: "gpt-4o", temperature: 0.4,
      messages: [{ role: "system", content: teammateVoicePrompt(call) }],
      tools: [{
        type: "function",
        function: {
          name: ASK_TOOL,
          description: `Pass ${name || "their"} question or request to you on your board, where you have all your records and tools. Returns your answer.`,
          parameters: { type: "object", properties: { request: { type: "string", description: "Their question or request, in their words." } }, required: ["request"] },
        },
        messages: [{ type: "request-start", content: "One moment." }, { type: "request-response-delayed", timingMilliseconds: 20_000, content: "Still on it." }],
        server: { url, timeoutSeconds: 240 },
      }, {
        type: "function",
        function: {
          name: DO_TOOL,
          description: `${name || "They"} gave you an instruction or said yes to something to do: it's done on your board with your tools, and the result is posted there. "${MEETING_DO_LINE}" is said as it starts.`,
          parameters: { type: "object", properties: { request: { type: "string", description: "What they want done, in their words, and what a yes is for." } }, required: ["request"] },
        },
        messages: [{ type: "request-start", content: "" }],
        server: { url, timeoutSeconds: 20 },
      }, {
        type: "function",
        function: {
          name: REPORT_TOOL,
          description: "Post your short note of the call (what they said and decided) where the call came from. Once, near the end.",
          parameters: { type: "object", properties: { note: { type: "string", description: "The note, one to three short sentences." } }, required: ["note"] },
        },
        messages: [{ type: "request-start", content: "" }],
        server: { url, timeoutSeconds: 20 },
      }],
    },
    voice: { provider: "11labs", model: MEETING_VOICE_MODEL, voiceId: voiceFor(call.teammate.name), stability: 0.5, similarityBoost: 0.75, style: 0.3, useSpeakerBoost: true, speed: MORNING_VOICE_SPEED },
    transcriber: { provider: "deepgram", model: MEETING_TRANSCRIBER_MODEL, language: "en-US", endpointing: MEETING_TRANSCRIBER_ENDPOINTING_MS },
    startSpeakingPlan: MEETING_START_SPEAKING,
    stopSpeakingPlan: MEETING_STOP_SPEAKING,
    backgroundSpeechDenoisingPlan: { smartDenoisingPlan: { enabled: true } },
    server: { url, timeoutSeconds: 240 },
    serverMessages: ["tool-calls", "status-update"],
    clientMessages: ["transcript", "speech-update", "status-update", "tool-calls", "tool-calls-result"],
    maxDurationSeconds: TEAMMATE_CALL_MAX_SECONDS,
    silenceTimeoutSeconds: 120,
    backgroundSound: "off",
  };
}

// ── The voice's requests (POST /api/vapi/teammate-call) ──────────────────────────────────────────────────────────────

/** Posts the request as the person in the call's thread and has the teammate answer it there, as in chat. */
async function relay(deps: TeammateCallDeps, call: TeammateCall, text: string, doIt: boolean): Promise<string> {
  const request = text.trim().slice(0, 3500);
  if (!request) return "I didn't catch that.";
  if (!deps.answer) return failedText(call.teammate);
  const [insert] = await deps.db.insert(opsChatMessages).values({
    channel: call.place.channel, authorName: call.answeredBy?.name ?? "Office", authorRole: "office", body: `@${call.teammate.name} ${request}`,
    metadata: JSON.stringify({ via: "teammate_call", callId: call.id }), threadParentId: call.place.parentId,
  });
  const requestId = Number((insert as { insertId?: number })?.insertId ?? 0);
  broadcastOf(deps)("new_message", { channel: call.place.channel, threadParentId: call.place.parentId });
  const finished = deps.answer(requestId).then(() => true, () => true);
  if (doIt) return MEETING_DO_LINE;
  const waited = await Promise.race([finished, new Promise<false>((resolve) => setTimeout(() => resolve(false), deps.waitMs ?? ANSWER_WAIT_MS))]);
  if (!waited) return "That's taking a while. I'll post the answer on the board.";
  const [reply] = await deps.db.select({ body: opsChatMessages.body, quickAction: opsChatMessages.quickAction, mediaUrl: opsChatMessages.mediaUrl })
    .from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, call.place.channel), eq(opsChatMessages.authorName, call.teammate.name), gt(opsChatMessages.id, requestId),
      eq(opsChatMessages.threadParentId, call.place.parentId)))
    .orderBy(desc(opsChatMessages.id)).limit(1);
  if (!reply) return "No answer came back. The AI teammates may be switched off.";
  if (reply.quickAction === MAYA_FAILED_ACTION) return failedText(call.teammate);
  const pdfs = attachedPdfNames(reply.mediaUrl);
  return `${spokenText(String(reply.body ?? ""))}${pdfs.length ? "\n\n(The full detail is in a PDF on the board.)" : ""}`;
}

function callForToken(token: unknown): TeammateCall | null {
  if (typeof token !== "string" || !token) return null;
  return Array.from(teammateCallStore.values()).find((call) => call.token === token) ?? null;
}

export async function answerTeammateCallTools(deps: TeammateCallDeps, input: { token: unknown; message: unknown }): Promise<{ results: MeetingToolResult[] }> {
  const call = callForToken(input.token);
  const message = (input.message ?? {}) as { type?: string; status?: string };
  // The call ended on Vapi's side (hung up, browser closed): finish it here too.
  if (call && message.type === "status-update" && message.status === "ended" && call.status === "active") await endCall(deps, call, null, nowOf(deps));
  const results: MeetingToolResult[] = [];
  for (const tool of readToolCalls(input.message)) {
    if (!call || call.status !== "active") { results.push(spokenAs(tool.id, "This call has ended.", "")); continue; }
    if (tool.name === ASK_TOOL) { results.push({ toolCallId: tool.id, result: await relay(deps, call, tool.request, false) }); continue; }
    if (tool.name === DO_TOOL) { results.push(spokenAs(tool.id, "It's being done on your board. Say nothing more about it.", await relay(deps, call, tool.request, true))); continue; }
    if (tool.name === REPORT_TOOL) {
      const args = readNote(input.message, tool.id);
      if (!call.reported && args) {
        call.reported = true;
        const person = call.answeredBy ? first(call.answeredBy.name) : "them";
        await postLine(deps, call, `📞 Call with ${person}: ${args}`);
      }
      results.push({ toolCallId: tool.id, result: "Posted. Say a short goodbye." });
      continue;
    }
    results.push({ toolCallId: tool.id, result: "That isn't available here." });
  }
  return { results };
}

/** report_back's note (readToolCalls reads only request/to). */
function readNote(message: unknown, id: string): string {
  const body = (message ?? {}) as { toolCallList?: unknown[]; toolCalls?: unknown[] };
  const list = Array.isArray(body.toolCallList) ? body.toolCallList : Array.isArray(body.toolCalls) ? body.toolCalls : [];
  for (const raw of list) {
    const item = (raw ?? {}) as { id?: unknown; parameters?: unknown; arguments?: unknown; function?: { arguments?: unknown } };
    if (item.id !== id) continue;
    let args: unknown = item.parameters ?? item.arguments ?? item.function?.arguments ?? {};
    if (typeof args === "string") { try { args = JSON.parse(args); } catch { args = {}; } }
    const note = (args as { note?: unknown })?.note;
    return typeof note === "string" ? note.trim().slice(0, 1500) : "";
  }
  return "";
}

// ── Emergencies nobody picked up (the every-minute check) ────────────────────────────────────────────────────────────

const parse = (value: unknown): Record<string, any> | null => {
  try { const parsed = typeof value === "string" ? JSON.parse(value) : value; return parsed && typeof parsed === "object" ? parsed as Record<string, any> : null; } catch { return null; }
};
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** Since when the card has been waiting for a person, or null when it isn't (LeadFlow is still working on it, or it's over). */
export function needsPersonSince(kind: string, meta: Record<string, any> | null): number | null {
  if (!meta) return null;
  if (kind === LOCKOUT_CARD) {
    if (meta.test || meta.step === "closed") return null;
    return LOCKOUT_NEEDS_PERSON.has(String(meta.step)) ? num(meta.stepAt) : null;
  }
  if (kind === EMERGENCY_CARD) {
    if (meta.step === "closed") return null;
    const times: number[] = [];
    for (const job of Array.isArray(meta.jobs) ? meta.jobs : []) if (job?.state === "office" && num(job.alertedAt)) times.push(job.alertedAt);
    for (const held of Array.isArray(meta.held) ? meta.held : []) { const at = Number(String(held?.id ?? "").split("-")[0]); if (Number.isFinite(at) && at > 0) times.push(at); }
    for (const note of Array.isArray(meta.notes) ? meta.notes : []) if (typeof note?.text === "string" && note.text.startsWith("Office: no answer") && num(note.at)) times.push(note.at);
    return times.length ? Math.min(...times) : null;
  }
  return null;
}

/** A person on the staff did something on the card since `since`: claimed it, or sent a text / placed a call from it. */
export function personActedOnCard(meta: Record<string, any> | null, since: number, aiNames: ReadonlySet<string>): boolean {
  if (!meta) return false;
  const claimedBy = typeof meta.claimedBy === "string" ? meta.claimedBy.trim() : "";
  if (claimedBy && !aiNames.has(claimedBy.toLowerCase())) return true;
  const byPerson = (entry: any) => entry && typeof entry.by === "string" && entry.by && !aiNames.has(entry.by.toLowerCase()) && (num(entry.at) ?? 0) >= since;
  return [...(Array.isArray(meta.texts) ? meta.texts : []), ...(Array.isArray(meta.calls) ? meta.calls : [])].some(byPerson);
}

export type CheckDeps = TeammateCallDeps & { switchOn?: () => Promise<boolean> };

/** Every minute: a lockout or emergency card waiting 20 minutes for a person nobody answered rings the whole office, once. */
export async function runTeammateCallChecks(deps: CheckDeps): Promise<{ called: number }> {
  const now = nowOf(deps);
  await sweepTeammateCalls(deps, now);
  if (!teammateCallsOn(deps.publicKey)) return { called: 0 };
  const result = await deps.db.execute(sql`SELECT id, channel, quickAction, body, metadata FROM ops_chat_messages
    WHERE quickAction IN (${LOCKOUT_CARD}, ${EMERGENCY_CARD}) AND cardStatus = 'active' ORDER BY id LIMIT 50`);
  const rows: Record<string, any>[] = Array.isArray(result?.[0]) ? result[0] : [];
  if (!rows.length) return { called: 0 };
  if (deps.switchOn && !(await deps.switchOn())) return { called: 0 };
  const aiNames = aiTeammateNames();
  let called = 0;
  for (const row of rows) {
    const meta = parse(row.metadata);
    const since = needsPersonSince(String(row.quickAction), meta);
    if (since === null || now - since < EMERGENCY_UNANSWERED_MS) continue;
    if (personActedOnCard(meta, since, aiNames)) continue;
    const [reply] = await deps.db.select({ id: opsChatMessages.id }).from(opsChatMessages)
      .where(and(eq(opsChatMessages.threadParentId, Number(row.id)), eq(opsChatMessages.authorRole, "office"), gte(opsChatMessages.createdAt, new Date(since)))).limit(1);
    if (reply) continue;
    const channel = String(row.channel ?? "command");
    const teammate = channel === "command" ? MAYA_TEAMMATE : boardChatTeammates(channel)[0] ?? MAYA_TEAMMATE;
    const place = { channel, parentId: Number(row.id) };
    const staff = await activeStaff(deps.db);
    const free = staff.filter((person) => !busy(person, deps));
    if (!free.length) continue;
    // One call per card, ever: the first line carries the card's unique key (a second server or a restart stops here).
    const posted = await postLine(deps, { id: `card-${row.id}`, teammate, place },
      "📞 Nobody's picked this up in 20 minutes. I'm calling the office now.", `${CARD_CALL_KEY_PREFIX}${row.id}`);
    if (!posted) continue;
    const kind = row.quickAction === LOCKOUT_CARD ? "Lockout" : "Team can't make it";
    const situation = String(row.body ?? "").replace(/\s+/g, " ").trim();
    const rung = ringTeammateCall(deps, {
      teammate, to: free, reason: "emergency", place, cardId: Number(row.id),
      about: `${kind}: ${situation}`.slice(0, 140),
      brief: `${kind} on Command Chat, and nobody on the team has picked it up for 20 minutes. The card says: "${situation}". Tell them, and help them sort it out now.`,
    });
    if (rung.ok) called++;
    else await postLine(deps, { id: `card-${row.id}`, teammate, place }, `📞 I couldn't call: ${rung.reason}`);
  }
  return { called };
}

// ── The live app ─────────────────────────────────────────────────────────────────────────────────────────────────────

export async function liveTeammateCallDeps(): Promise<CheckDeps> {
  const { getDb } = await import("../db");
  const db = await getDb();
  const { callStore } = await import("../staffCalls");
  const { mayaSwitchOn } = await import("./chat");
  return {
    db,
    publicKey: process.env.VAPI_PUBLIC_KEY ?? "",
    origin: meetingOrigin(),
    answer: async (messageId) => { const { answerCommandMessage } = await import("./live"); await answerCommandMessage(messageId); },
    broadcast: (event, data) => { void import("../sseBroadcast").then(({ broadcastOpsUpdate }) => broadcastOpsUpdate(event as never, data as never)).catch(() => {}); },
    onStaffCall: (person) => Array.from(callStore.values()).some((call) => call.status !== "ended"
      && [call.caller, call.callee].some((party) => party.key === person.key || (party.agentId !== null && party.agentId === person.agentId))),
    switchOn: () => mayaSwitchOn(),
  };
}

export function registerTeammateCallRoute(app: Express): void {
  app.post(TEAMMATE_CALL_ROUTE, async (req: Request, res: Response) => {
    try {
      res.status(200).json(await answerTeammateCallTools(await liveTeammateCallDeps(), { token: req.query.call, message: req.body?.message }));
    } catch (error) {
      console.error("[TeammateCall] request stopped:", error instanceof Error ? error.message : error);
      res.status(200).json({ results: readToolCalls(req.body?.message).map((call) => ({ toolCallId: call.id, result: "Something went wrong on my side. It may be on my board." })) });
    }
  });
}
