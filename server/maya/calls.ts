/**
 * Board teammates make calls (owner-approved 2026-12-19): "@maya can you call Rohan Gilkes and let him know the team is
 * running late?" — any AI teammate, the same AI Caller the AI Calls page and the lockout card use (placeAiCall), then they
 * come back to the chat, @ the person who asked, and say what happened with the recording and transcript.
 *
 * - The call: placeAiCall with the teammate's instructions ("instructions" mode, as the AI Calls page offers), at most 20
 *   minutes instead of the page's 3 (owner, 2026-12-19: "remove the 3 minute maximum restriction", then "ok put 20 minute").
 * - The result: the AI Calls page's own check (checkAiCall), every 10 seconds until the call has ended.
 * - The message back: posted as the teammate where the request was made, with the call's outcome, summary, recording and
 *   transcript in its metadata (agentCall) for the chat to show a player and the transcript.
 * - Staging (no Vapi key there): a pretend call, so the whole flow can be seen; nothing is dialled.
 */
import type { ChatRow, MayaPostDeps, Teammate } from "./chat";
import { agentTypingKey } from "../chatTyping";
import { addLiveCall, endLiveCall, liveCallAnswered } from "./liveCalls";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type AgentCallStatus = "queued" | "ringing" | "in_progress" | "completed" | "voicemail" | "no_answer" | "failed";
export type AgentCallCheck = { status: AgentCallStatus; endedReason: string | null; summary: string | null; transcript: string | null;
  durationSeconds: number | null; recordingUrl: string | null };
export type AgentCallMeta = { vapiCallId: string; personName: string; phone: string; outcome: AgentCallStatus | "unknown"; summary: string | null;
  transcript: string | null; recordingUrl: string | null; durationSeconds: number | null; pretend?: true };

const ENDED: AgentCallStatus[] = ["completed", "voicemail", "no_answer", "failed"];
export const AGENT_CALL_CHECK_EVERY_MS = 10_000;

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name.trim();

function duration(seconds: number | null): string | null {
  if (!seconds || seconds <= 0) return null;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

/** What the teammate says when the call is over (or when its result never came back). */
export function callFollowUpText(input: { requester: string; personName: string; result: AgentCallCheck | null }): string {
  // A real tag: @ and their full name, as the chat's @ suggestions write it (owner, 2026-12-19).
  // Nobody to tag: the message starts with what happened.
  const at = input.requester.trim() ? `@${input.requester.trim()} ` : "";
  const who = input.personName;
  const result = input.result;
  if (!result) return `${at}I called ${who}, but the call's result never came back. If it shows up, it'll be on the AI Calls page.`;
  if (result.status === "voicemail") return `${at}I called ${who} and got their voicemail, so I left a message.`;
  if (result.status === "no_answer") return `${at}I called ${who} but nobody picked up.`;
  if (result.status === "failed") return `${at}I tried to call ${who} but the call didn't go through${result.endedReason ? ` (${result.endedReason})` : ""}.`;
  const length = duration(result.durationSeconds);
  return `${at}I called ${who}${length ? ` (${length})` : ""}. ${result.summary?.trim() || "They picked up; the recording and transcript are below."}`;
}

export function agentCallMeta(call: { vapiCallId: string; personName: string; phone: string; pretend?: boolean }, result: AgentCallCheck | null): AgentCallMeta {
  return { vapiCallId: call.vapiCallId, personName: call.personName, phone: call.phone, outcome: result?.status ?? "unknown",
    summary: result?.summary ?? null, transcript: result?.transcript ?? null, recordingUrl: result?.recordingUrl ?? null,
    durationSeconds: result?.durationSeconds ?? null, ...(call.pretend ? { pretend: true as const } : {}) };
}

export type AgentCallWatchDeps = {
  check(vapiCallId: string): Promise<AgentCallCheck>;
  post(body: string, metadata: Record<string, unknown>): Promise<unknown>;
  sleep?(ms: number): Promise<void>;
  now?(): number;
  everyMs?: number;
  /** How long to keep checking before saying the result never came back. */
  forMs: number;
  /** A plan's next steps (owner-approved 2026-12-19, ./plans): run after the message back is posted. */
  then?: (result: AgentCallCheck | null) => Promise<void>;
};

/** Waits for the call to end, then posts the message back. Never throws (a failed check is tried again next time). */
export async function watchAgentCall(call: { vapiCallId: string; personName: string; phone: string; requester: string; pretend?: boolean }, deps: AgentCallWatchDeps): Promise<"posted" | "timed_out" | "post_failed"> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const until = now() + deps.forMs;
  let result: AgentCallCheck | null = null;
  while (now() < until) {
    await sleep(deps.everyMs ?? AGENT_CALL_CHECK_EVERY_MS);
    try {
      const checked = await deps.check(call.vapiCallId);
      if (ENDED.includes(checked.status)) { result = checked; break; }
      if (checked.status === "in_progress") liveCallAnswered(call.vapiCallId, now()); // the live call card (./liveCalls)
    } catch (error) {
      console.warn(`[Agent call] check of ${call.vapiCallId} failed (trying again):`, error instanceof Error ? error.message : error);
    }
  }
  endLiveCall(call.vapiCallId); // the result takes the live call card's place
  try {
    await deps.post(callFollowUpText({ requester: call.requester, personName: call.personName, result }), { agentCall: agentCallMeta(call, result) });
  } catch (error) {
    console.error(`[Agent call] message back for ${call.vapiCallId} not saved:`, error instanceof Error ? error.message : error);
    return "post_failed";
  }
  await runThen(deps.then, result);
  return result ? "posted" : "timed_out";
}

/** The plan's next steps after a call; never throws. */
async function runThen(then: AgentCallWatchDeps["then"], result: AgentCallCheck | null): Promise<void> {
  if (!then) return;
  try { await then(result); } catch (error) { console.error("[Agent call] next plan steps stopped:", error instanceof Error ? error.message : error); }
}

/** Staging only (no Vapi key there): calls are pretend, so the flow can be seen without dialling anyone. */
export async function pretendCallsOnly(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  return (await import("../lockoutCase")).lockoutStagingToolsAllowed(env);
}

export const PRETEND_PREFIX = "staging-pretend-";
const PRETEND_AFTER_MS = 20_000;

/** The pretend call's result: an invented transcript and no recording, clearly marked. */
export function pretendCheck(startedAt: number, personName: string, instructions: string, nowMs: number): AgentCallCheck {
  if (nowMs - startedAt < PRETEND_AFTER_MS) return { status: "in_progress", endedReason: null, summary: null, transcript: null, durationSeconds: null, recordingUrl: null };
  return { status: "completed", endedReason: "customer-ended-call", durationSeconds: 42, recordingUrl: null,
    summary: `(Staging pretend call: nobody was dialled.) ${firstName(personName)} heard the message and said thanks.`,
    transcript: `AI: Hi ${firstName(personName)}, this is Ava from Maids in Black. ${instructions}\nUser: Okay, thanks for letting me know.\nAI: You're welcome, have a good day!` };
}

/** The call after the teammate's reply is posted (owner, 2026-12-19: "post the response first and then call"). If it can't be
 * placed, the teammate says so in the chat (the reply already said they're calling). */
export async function placeQueuedAgentCall(db: Db, message: ChatRow, teammate: Teammate, input: AgentCallInput, deps: Parameters<typeof startAgentCall>[4]): Promise<boolean> {
  try {
    await startAgentCall(db, message, teammate, input, deps);
    return true;
  } catch (error) {
    const why = error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
    console.warn(`[Agent call] ${teammate.name} could not call ${input.personName}: ${why}`);
    const result: AgentCallCheck = { status: "failed", endedReason: why, summary: null, transcript: null, durationSeconds: null, recordingUrl: null };
    const chat = await import("./chat");
    const requester = await (await import("./askPeople")).personToTell(db, message, deps.nowMs()) ?? "";
    await chat.postMayaMessage(db, message, callFollowUpText({ requester, personName: input.personName, result }), deps.post,
      { agentCall: agentCallMeta({ vapiCallId: "", personName: input.personName, phone: input.phone }, result) }, teammate, { quote: false })
      .catch((postError) => console.error("[Agent call] failure message not saved:", postError instanceof Error ? postError.message : postError));
    await runThen(deps.then, result);
    return false;
  }
}

export type AgentCallInput = { phone: string; personName: string; about: string; instructions: string; audience: "customer" | "cleaner"; language: "en" | "es" };

/** Starts the call and the wait for its result. Returns what the teammate tells the AI (the call is under way). */
export async function startAgentCall(db: Db, message: ChatRow, teammate: Teammate, input: AgentCallInput, deps: {
  post: MayaPostDeps; nowMs: () => number; byName: string;
  place?: (db: Db, input: import("../leadflowCallMatrixRouter").AiCallInput, by: string) => Promise<{ vapiCallId: string | null }>;
  check?: (vapiCallId: string) => Promise<AgentCallCheck>;
  pretend?: boolean;
  watch?: (run: () => Promise<unknown>) => void;
  /** A plan's next steps after the call (./plans). */
  then?: (result: AgentCallCheck | null) => Promise<void>;
}): Promise<{ vapiCallId: string; pretend: boolean }> {
  const [router, { getEasternBusinessDate }, chat] = await Promise.all([import("../leadflowCallMatrixRouter"), import("../leadflowJobsService"), import("./chat")]);
  const pretend = deps.pretend ?? await pretendCallsOnly();
  const startedAt = deps.nowMs();
  let vapiCallId: string | null;
  if (pretend) vapiCallId = `${PRETEND_PREFIX}${startedAt}`;
  else {
    const placed = await (deps.place ?? router.placeAiCall)(db, {
      leadflowJobId: null, jobDate: getEasternBusinessDate(new Date(startedAt)), personName: input.personName, phone: input.phone,
      scenario: input.about, script: input.instructions, scriptMode: "instructions", audience: input.audience, language: input.language,
      maxDurationSeconds: router.AGENT_CALL_LONGEST_SECONDS,
    }, deps.byName);
    vapiCallId = placed.vapiCallId;
  }
  if (!vapiCallId) throw new Error("The call was placed but Vapi gave no call id, so I can't follow it. Check the AI Calls page.");
  const id = vapiCallId;
  const check = deps.check ?? (pretend
    ? async () => pretendCheck(startedAt, input.personName, input.instructions, deps.nowMs())
    : async (callId: string) => await router.checkAiCall({ vapiCallId: callId }) as AgentCallCheck);
  // A call from a card reports to a person, never to "@Instinct" (owner-approved 2026-12-30).
  const requester = await (await import("./askPeople")).personToTell(db, message, startedAt) ?? "";
  // The live call card (owner-approved 2026-12-30, ./liveCalls): where the result will be posted, and the board's main chat.
  addLiveCall(id, { keys: [agentTypingKey(message, teammate.channel), teammate.channel], teammate: teammate.name,
    personName: input.personName, about: input.about, pretend }, startedAt);
  const run = () => watchAgentCall({ vapiCallId: id, personName: input.personName, phone: input.phone, requester, pretend }, {
    check, now: deps.nowMs, forMs: (router.AGENT_CALL_LONGEST_SECONDS + 10 * 60) * 1000, then: deps.then,
    post: (body, metadata) => chat.postMayaMessage(db, message, body, deps.post, metadata, teammate, { quote: false }),
  });
  (deps.watch ?? ((job) => { void job(); }))(run);
  return { vapiCallId: id, pretend };
}
