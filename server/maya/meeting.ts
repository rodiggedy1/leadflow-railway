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
import type { Express, Request, Response } from "express";
import { and, desc, eq, gt } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import { boardChatTeammates, failedText, MAYA_FAILED_ACTION, MAYA_TEAMMATE, type Teammate } from "./chat";
import { MORNING_VOICE_SPEED, voiceFor, type MorningReport } from "./morning";

type Db = any;

export const MEETING_PASS_MINUTES = 30;
export const MEETING_MAX_SECONDS = 20 * 60;
/** How long a request may take before the voice says it is still being worked on (the answer is still posted). */
export const MEETING_ANSWER_WAIT_MS = 200_000;
export const MEETING_TOOL_TIMEOUT_SECONDS = 240;
export const MEETING_TOOL_NAME = "ask_on_my_board";
export const MEETING_ROUTE = "/api/vapi/meeting";
/** ElevenLabs' fastest model for live talk: the voices start speaking sooner (owner, 2026-12-20). */
export const MEETING_VOICE_MODEL = "eleven_flash_v2_5";
export const MEETING_START_SPEAKING = { waitSeconds: 0.6, smartEndpointingPlan: { provider: "livekit" } } as const;
export const MEETING_STOP_SPEAKING = { numWords: 0, voiceSeconds: 0.3, backoffSeconds: 1.5 } as const;

export type MeetingMember = Teammate & { key: string; update: string; messageId: number | null };
export type MeetingPass = { token: string; person: string; members: MeetingMember[]; lastKey: string | null; usedAt: number };

// ── The meeting pass ─────────────────────────────────────────────────────────────────────────────────────────────────

const passes = new Map<string, MeetingPass>();

export function createMeetingPass(person: string, members: MeetingMember[], nowMs: number): MeetingPass {
  for (const [token, pass] of Array.from(passes.entries())) if (!passLive(pass, nowMs)) passes.delete(token);
  const pass: MeetingPass = { token: randomBytes(24).toString("base64url"), person, members, lastKey: null, usedAt: nowMs };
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
  return [report.spoken || report.intro, ...checks].join("\n").slice(0, 3000);
}

/** The teammates the person picked (the order they show in), from today's updates. Unknown keys are left out. */
export function meetingMembers(agents: Array<{ key: string; name: string; role: string; channel: string; report: MorningReport | null; messageId: number | null }>,
  keys: readonly string[]): MeetingMember[] {
  const byKey = new Map(agents.map((agent) => [agent.key, agent]));
  const members: MeetingMember[] = [];
  for (const key of keys) {
    const agent = byKey.get(key);
    if (!agent || members.some((member) => member.key === key)) continue;
    members.push({ ...meetingTeammate(agent.name, agent.channel, agent.role), key, update: updateText(agent.report), messageId: agent.messageId });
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

function voicePrompt(member: MeetingMember, pass: MeetingPass): string {
  const others = pass.members.filter((other) => other.key !== member.key).map((other) => `${other.name} (${other.role})`);
  return [
    `You are ${member.name}, an AI teammate at Maids in Black, a home cleaning company. Your job: ${member.role}.`,
    `You are in the morning meeting, on a live voice call with ${pass.person} from the office.${others.length ? ` Also in the meeting: ${others.join(", ")}.` : ""}`,
    `This morning you gave this update:\n${member.update}`,
    `How to answer:`,
    `- For any question or request about work (your update, customers, bookings, the team, anything to check, find out or do), call ${MEETING_TOOL_NAME} with ${pass.person}'s words, then say what it returns, in your own words, short and natural for speech. Do not answer work questions from memory, and do not say you did something unless the result says so.`,
    `- If ${pass.person} speaks to someone else in the meeting by name, transfer to them right away without saying anything.`,
    `- Small talk: answer briefly yourself. Keep every answer short; this is a spoken meeting.`,
    `- If ${pass.person} cuts in, stop and listen; don't go back to what you were saying unless they ask. If an answer comes back after the conversation has moved on, give it in one short sentence, or leave it out if it no longer matters.`,
    `- Never read out links, IDs or long lists; give the gist and say it's on your board.`,
    `- If ${pass.person} is only moving the meeting along ("who's next", "next", "carry on", or calling someone up by name to give their update), say nothing at all: their recorded update plays by itself.`,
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
            }],
          },
          voice: { provider: "11labs", model: MEETING_VOICE_MODEL, voiceId: voiceFor(member.name), stability: 0.5, similarityBoost: 0.75, style: 0.3, useSpeakerBoost: true, speed: MORNING_VOICE_SPEED },
          transcriber: { provider: "deepgram", model: "nova-2", language: "en-US" },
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
          description: `Transfer when ${pass.person} speaks to ${other.name} (${other.role}).`,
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
export async function relayToAgent(db: Db, pass: MeetingPass, member: MeetingMember, text: string, deps: RelayDeps): Promise<string> {
  const request = text.trim().slice(0, 3500);
  if (!request) return "I didn't catch that.";
  pass.lastKey = member.key;
  const threadParentId = await threadFor(db, member);
  const [insert] = await db.insert(opsChatMessages).values({
    channel: member.channel, authorName: pass.person, authorRole: "office", body: `@${member.name} ${request}`,
    metadata: JSON.stringify({ via: "morning_meeting" }), threadParentId,
  });
  const requestId = Number((insert as { insertId?: number })?.insertId ?? 0);
  deps.broadcast("new_message", { channel: member.channel, threadParentId: threadParentId ?? undefined });
  const finished = deps.answer(requestId).then(() => true, () => true);
  const waited = await Promise.race([finished, new Promise<false>((resolve) => setTimeout(() => resolve(false), deps.waitMs ?? MEETING_ANSWER_WAIT_MS))]);
  if (!waited) return "That's taking a while. I'll post the answer on my board.";
  const [reply] = await db.select({ body: opsChatMessages.body, authorRole: opsChatMessages.authorRole, quickAction: opsChatMessages.quickAction })
    .from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, member.channel), eq(opsChatMessages.authorName, member.name), gt(opsChatMessages.id, requestId),
      ...(threadParentId ? [eq(opsChatMessages.threadParentId, threadParentId)] : [])))
    .orderBy(desc(opsChatMessages.id)).limit(1);
  if (!reply) return "No answer came back. The AI teammates may be switched off.";
  if (reply.quickAction === MAYA_FAILED_ACTION) return failedText(member);
  return spokenText(String(reply.body ?? ""));
}

/** Chat formatting out, for the voice and the meeting's transcript. */
export function spokenText(body: string): string {
  return body
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ── The call's requests (POST /api/vapi/meeting) ─────────────────────────────────────────────────────────────────────

export type ToolCall = { id: string; name: string; request: string };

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
    const request = (args as { request?: unknown })?.request;
    return [{ id, name, request: typeof request === "string" ? request : "" }];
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
    if (call.name !== MEETING_TOOL_NAME) { results.push({ toolCallId: call.id, result: "That isn't available here." }); continue; }
    const db = await getDb();
    if (!db) { results.push({ toolCallId: call.id, result: "The records aren't available right now." }); continue; }
    results.push({ toolCallId: call.id, result: await relayToAgent(db, pass, member, call.request, deps) });
  }
  return { results };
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
