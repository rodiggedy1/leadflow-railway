/**
 * Who has the floor in the morning meeting's live call (owner-approved 2026-12-21: "The server must be the single source
 * of truth for who has the floor. No competing AI-controlled handovers.").
 *
 * - The server keeps, in memory with the meeting pass, the call's id, its control address (Vapi's live call control, only
 *   ever used here on the server) and the floor: the teammate who has it, and whether the handover to them is confirmed.
 * - When a teammate's update starts (the meeting screen tells the server), or a question is passed to another teammate,
 *   the server sends Vapi the handoff itself. Vapi accepting the command (200) is not taken as done: the floor is
 *   confirmed only when Vapi reports that teammate's voice started ("assistant.started"), or a message comes from that
 *   teammate's own address.
 * - Only the confirmed floor holder's requests run (./meeting answerMeetingCall). Anyone else's: nothing said, posted or
 *   done; the words go to the holder instead, so they're never lost.
 * - A handover that can't be confirmed is tried once more, then the floor goes back to the teammate actually on the line
 *   and, if a question was waiting, they say it couldn't be passed on.
 * No database change.
 */
import type { MeetingMember, MeetingPass } from "./meeting";

/** How long to wait for Vapi to report the new voice before trying again (then giving up). */
export const FLOOR_CONFIRM_MS = 8_000;
export const FLOOR_HANDOFF_TRIES = 2;
/** How long to wait for the call's control address when a handover is asked for right as the call starts. */
export const FLOOR_CONTROL_WAIT_MS = 3_000;
/** A request made more than this before the holder's turn began is from an earlier turn (Vapi's clock vs ours). */
export const FLOOR_STALE_MS = 2_000;
export const MEETING_PASS_TOOL_NAME = "pass_to_teammate";
export const MEETING_ASK_LINE = "One moment.";

export type Floor = { key: string; seq: number; state: "pending" | "confirmed"; since: number;
  /** What the person said that's waiting for the new holder (given to them once the handover is confirmed). */
  carry: string | null };
export type MeetingCallState = {
  id: string | null;
  controlUrl: string | null;
  ended: boolean;
  /** The teammate Vapi last showed on the line. */
  onLine: string;
  floor: Floor;
  /** Tool-call ids already handled (Vapi can send one twice). */
  seen: Set<string>;
  /** The meeting's web address, for the voices when a handover sends one in full. */
  origin: string | null;
  /** Handover by the voice in full (Vapi didn't take the name). */
  inline: boolean;
  waiters: Array<{ seq: number; done: (confirmed: boolean) => void }>;
};

export type FloorDeps = {
  /** POSTs one command to the call's control address (with the public key); never throws. */
  send(url: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; error: string }>;
  /** The teammate's voice in full (the same one the call started with), for a handover by the voice itself. */
  assistantFor?(member: MeetingMember): Record<string, unknown> | null;
  confirmMs?: number;
  controlWaitMs?: number;
  retryMs?: number;
};

export function newCallState(firstKey: string, nowMs: number): MeetingCallState {
  return { id: null, controlUrl: null, ended: false, onLine: firstKey, floor: { key: firstKey, seq: 0, state: "confirmed", since: nowMs, carry: null },
    seen: new Set(), origin: null, inline: false, waiters: [] };
}

function callState(pass: MeetingPass): MeetingCallState {
  return (pass.call ??= newCallState(pass.members[0]?.key ?? "", pass.usedAt));
}

/** Only Vapi's own https addresses are used to control the call. */
export function safeControlUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "vapi.ai" || url.hostname.endsWith(".vapi.ai")) ? url.toString() : null;
  } catch { return null; }
}

const firstName = (name: string) => name.trim().toLowerCase().split(/\s+/)[0] ?? "";
const memberByName = (pass: MeetingPass, name: unknown) => typeof name === "string" && name.trim()
  ? pass.members.find((member) => member.name === name) ?? pass.members.find((member) => firstName(member.name) === firstName(name)) ?? null : null;
const memberByKey = (pass: MeetingPass, key: string) => pass.members.find((member) => member.key === key) ?? null;

type CallMessage = { type?: unknown; status?: unknown; timestamp?: unknown; call?: { id?: unknown; monitor?: { controlUrl?: unknown } };
  assistant?: { name?: unknown }; newAssistant?: { name?: unknown } };

/** What a message from the call tells the server (any message to the meeting's address). false: it's from another call. */
export function observeCall(pass: MeetingPass, agentKey: string, raw: unknown, deps: FloorDeps): boolean {
  const state = callState(pass);
  const message = (raw ?? {}) as CallMessage;
  const id = typeof message.call?.id === "string" && message.call.id ? message.call.id : null;
  if (id) {
    if (!state.id) state.id = id;
    else if (state.id !== id) return false;
  }
  const controlUrl = safeControlUrl(message.call?.monitor?.controlUrl);
  if (controlUrl) state.controlUrl = controlUrl;
  if (message.type === "status-update" && message.status === "ended") { state.ended = true; settle(state, false); return true; }
  if (message.type === "assistant.started") {
    const started = memberByName(pass, message.newAssistant?.name);
    if (started) onLine(pass, started.key, deps);
    return true;
  }
  // A message from a teammate's own address is that teammate on the line (if it names a voice, it must be theirs).
  const from = memberByKey(pass, agentKey);
  const named = message.assistant?.name;
  if (from && (message.type === "tool-calls" || message.type === "status-update") && (typeof named !== "string" || !named || memberByName(pass, named)?.key === from.key)) {
    onLine(pass, from.key, deps);
  }
  return true;
}

function onLine(pass: MeetingPass, key: string, deps: FloorDeps): void {
  const state = callState(pass);
  state.onLine = key;
  if (state.floor.state === "pending" && state.floor.key === key) {
    state.floor.state = "confirmed";
    const carry = state.floor.carry;
    state.floor.carry = null;
    settle(state, true);
    if (carry) void giveCarry(pass, carry, deps);
  }
}

function settle(state: MeetingCallState, confirmed: boolean): void {
  const waiting = state.waiters;
  state.waiters = [];
  for (const waiter of waiting) waiter.done(confirmed && waiter.seq === state.floor.seq);
}

/** Given to the new holder once the handover is confirmed: what the person said, so they don't have to repeat it.
 *  As the person's own words (owner-approved 2026-12-22: "i can hear their instructions to themselves"): a note about
 *  them could be read out; their words are simply answered. */
export function carryMessage(words: string): { role: "user"; content: string } {
  return { role: "user", content: words };
}

async function giveCarry(pass: MeetingPass, words: string, deps: FloorDeps): Promise<void> {
  const sent = await command(pass, { type: "add-message", message: carryMessage(words), triggerResponseEnabled: true }, deps);
  if (!sent.ok) console.warn(`[Meeting] couldn't give the waiting words to the floor holder (${sent.status}): ${sent.error.slice(0, 200)}`);
}

/** One command to the live call. Waits briefly for the control address if the call has only just started. */
async function command(pass: MeetingPass, body: Record<string, unknown>, deps: FloorDeps): Promise<{ ok: boolean; status: number; error: string }> {
  const state = callState(pass);
  if (state.ended) return { ok: false, status: 0, error: "The call has ended." };
  for (let waited = 0; !state.controlUrl && waited < (deps.controlWaitMs ?? FLOOR_CONTROL_WAIT_MS); waited += 100) await sleep(100);
  if (!state.controlUrl) return { ok: false, status: 0, error: "No control address for this call yet." };
  const sent = await deps.send(state.controlUrl, body);
  // Vapi: 400 "Not Active" = the call has ended.
  if (!sent.ok && sent.status === 400 && /not active/i.test(sent.error)) state.ended = true;
  return sent;
}

/** Says a line in the call's current voice (the acknowledgement, after the request is checked). */
export async function sayInCall(pass: MeetingPass, content: string, deps: FloorDeps): Promise<boolean> {
  const sent = await command(pass, { type: "say", content }, deps);
  if (!sent.ok) console.warn(`[Meeting] couldn't say the acknowledgement (${sent.status}): ${sent.error.slice(0, 200)}`);
  return sent.ok;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function sendHandoff(pass: MeetingPass, member: MeetingMember, deps: FloorDeps): Promise<boolean> {
  const state = callState(pass);
  const byName = { type: "handoff", destination: { type: "assistant", assistantName: member.name, contextEngineeringPlan: { type: "all" } } };
  const full = deps.assistantFor?.(member) ?? null;
  const inline = full ? { type: "handoff", destination: { type: "assistant", assistant: full, contextEngineeringPlan: { type: "all" } } } : null;
  let sent = await command(pass, state.inline && inline ? inline : byName, deps);
  // Vapi: 500 "failed to route call" can be a passing hiccup: once more after a moment.
  if (!sent.ok && sent.status >= 500 && !state.ended) { await sleep(deps.retryMs ?? 1_500); sent = await command(pass, state.inline && inline ? inline : byName, deps); }
  // The name not taken: the voice in full (documented for handoffs from the control address).
  if (!sent.ok && sent.status >= 400 && sent.status < 500 && !state.ended && !state.inline && inline) {
    sent = await command(pass, inline, deps);
    if (sent.ok) state.inline = true;
  }
  if (!sent.ok) console.warn(`[Meeting] handoff to ${member.name} not accepted (${sent.status}): ${sent.error.slice(0, 200)}`);
  return sent.ok;
}

function confirmedWithin(state: MeetingCallState, seq: number, ms: number): Promise<boolean> {
  if (state.floor.seq !== seq) return Promise.resolve(false);
  if (state.floor.state === "confirmed") return Promise.resolve(true);
  return new Promise((resolve) => {
    let finished = false;
    const done = (confirmed: boolean) => { if (finished) return; finished = true; clearTimeout(timer); resolve(confirmed); };
    const timer = setTimeout(() => { state.waiters = state.waiters.filter((waiter) => waiter.done !== done); done(false); }, ms);
    state.waiters.push({ seq, done });
  });
}

export type FloorResult = { ok: boolean; text: string | null };

/**
 * Gives the floor to a teammate: the server hands the call to them and waits for Vapi to show them on the line.
 * words: what the person said that they should answer once they're on (a question passed to them).
 */
export async function giveFloor(pass: MeetingPass, key: string, words: string | null, deps: FloorDeps): Promise<FloorResult> {
  const state = callState(pass);
  const member = memberByKey(pass, key);
  if (!member) return { ok: false, text: null };
  if (state.ended) return { ok: false, text: null };
  const floor = state.floor;
  // Already theirs and they're on the line: only the waiting words, if any. (Theirs but someone else on the line: handed
  // to them again below.)
  if (floor.key === key && floor.state === "confirmed" && state.onLine === key) {
    if (words) void giveCarry(pass, words, deps);
    return { ok: true, text: null };
  }
  // Already being handed to them: the words wait with it.
  if (floor.key === key && floor.state === "pending") {
    if (words && !floor.carry) floor.carry = words;
    return { ok: await confirmedWithin(state, floor.seq, (deps.confirmMs ?? FLOOR_CONFIRM_MS) * FLOOR_HANDOFF_TRIES), text: null };
  }
  const seq = floor.seq + 1;
  settle(state, false);
  state.floor = { key, seq, state: "pending", since: Date.now(), carry: words };
  for (let attempt = 1; attempt <= FLOOR_HANDOFF_TRIES; attempt++) {
    if (state.floor.seq !== seq || state.ended) break;
    // Vapi may already show them on the line (a message from them while this was sent).
    if (state.onLine === key) { onLine(pass, key, deps); return { ok: true, text: null }; }
    const accepted = await sendHandoff(pass, member, deps);
    if (state.floor.seq !== seq) break;
    if (state.floor.state === "confirmed") return { ok: true, text: null };
    if (!accepted && state.ended) break;
    if (await confirmedWithin(state, seq, deps.confirmMs ?? FLOOR_CONFIRM_MS)) return { ok: true, text: null };
  }
  // Moved on to someone else meanwhile: nothing to undo here.
  if (state.floor.seq !== seq) return { ok: false, text: null };
  // Couldn't confirm: the floor goes back to whoever Vapi last showed on the line, so their requests work again.
  const back = memberByKey(pass, state.onLine) ? state.onLine : floor.key;
  const waiting = state.floor.carry;
  state.floor = { key: back, seq: seq + 1, state: "confirmed", since: Date.now(), carry: null };
  console.warn(`[Meeting] couldn't confirm the handoff to ${member.name}; the floor stays with ${memberByKey(pass, back)?.name ?? back}`);
  if (waiting && !state.ended) void sayInCall(pass, `Sorry, I couldn't bring ${member.name} in. Please ask again.`, deps);
  return { ok: false, text: state.ended ? null : `Couldn't hand the call to ${member.name}. Call on them again, or ask your question again.` };
}

export type GateResult = { ok: true } | { ok: false; result: string };

export const NOT_FOR_YOU = "Not for you. Say nothing.";
export const passedOnText = (name: string) => `Not for you: ${name} has the floor and it has been passed to them. Say nothing.`;

/**
 * Before a teammate's request runs (owner-approved 2026-12-21): it must be this call, not a request already handled, from
 * the teammate with the floor (handover confirmed), and not from before their turn began. Otherwise nothing is said,
 * posted or done, and the words go to the floor holder.
 */
export function checkRequest(pass: MeetingPass, agentKey: string, toolCallId: string, words: string, message: unknown, deps: FloorDeps): GateResult {
  const state = callState(pass);
  const id = (message as CallMessage | null)?.call?.id;
  if (typeof id === "string" && id && state.id && id !== state.id) return { ok: false, result: NOT_FOR_YOU };
  if (state.seen.has(toolCallId)) return { ok: false, result: NOT_FOR_YOU };
  state.seen.add(toolCallId);
  const floor = state.floor;
  const holder = memberByKey(pass, floor.key);
  if (agentKey !== floor.key) {
    if (!holder || !words.trim()) return { ok: false, result: NOT_FOR_YOU };
    if (floor.state === "pending") {
      if (floor.carry) return { ok: false, result: NOT_FOR_YOU };
      floor.carry = words.trim();
    } else {
      // The floor holder isn't the one on the line (Vapi moved the call): the server's floor stands, the words go with it.
      void forceFloor(pass, holder.key, words.trim(), deps);
    }
    return { ok: false, result: passedOnText(holder.name) };
  }
  if (floor.state !== "confirmed") return { ok: false, result: NOT_FOR_YOU };
  const at = (message as CallMessage | null)?.timestamp;
  if (typeof at === "number" && Number.isFinite(at) && at < floor.since - FLOOR_STALE_MS) return { ok: false, result: NOT_FOR_YOU };
  return { ok: true };
}

/** Hands the call to the floor holder again (they have the floor, but Vapi shows someone else on the line). */
function forceFloor(pass: MeetingPass, key: string, words: string, deps: FloorDeps): Promise<FloorResult> {
  return giveFloor(pass, key, words, deps).catch(() => ({ ok: false, text: null }));
}

/** A question for another teammate (pass_to_teammate): the server hands them the call and gives them the question. */
export function passToTeammate(pass: MeetingPass, agentKey: string, toolCallId: string, to: string, words: string, message: unknown, deps: FloorDeps): string {
  const state = callState(pass);
  const id = (message as CallMessage | null)?.call?.id;
  if (typeof id === "string" && id && state.id && id !== state.id) return NOT_FOR_YOU;
  if (state.seen.has(toolCallId)) return NOT_FOR_YOU;
  state.seen.add(toolCallId);
  const target = memberByName(pass, to);
  if (!target) return `${to || "That teammate"} isn't in this meeting. Say so in a few words.`;
  if (target.key === agentKey) return "That's you: answer it yourself, following your rules.";
  if (!words.trim()) return NOT_FOR_YOU;
  void giveFloor(pass, target.key, words.trim(), deps).catch(() => undefined);
  return `Passed to ${target.name}. Say nothing.`;
}
