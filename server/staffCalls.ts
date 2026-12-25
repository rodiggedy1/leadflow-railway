/**
 * Calls between office staff inside the app, like Slack huddles (owner-approved 2026-12-25: "let's try daily",
 * "Approve calls plan"). Voice first; each person can turn their camera on or share their screen in the call window.
 *
 * - A call is between the two people of a private conversation in Command Chat. Pressing 📞 asks Daily (daily.co) for a
 *   private, temporary call room (it closes itself after an hour) and one join pass for each of the two people. Nobody
 *   else can join: the room is private and only these two passes open it.
 * - The ringing is kept in memory on the server, like "typing…" (./chatTyping): no database table. A restart forgets a
 *   ringing call (call again); a call already going on keeps going, because it runs on Daily.
 * - One line is added to the private conversation when the call is over ("📞 Call · 12 min", "📞 Missed call" or
 *   "📞 Declined call"), as an ordinary private message from the person who called.
 * - Nothing is recorded or transcribed. Without DAILY_API_KEY calls are off and the 📞 button is not shown.
 */
import { eq } from "drizzle-orm";
import { agents } from "../drizzle/schema";
import { ChatActionError, sendDirectMessage, type ChatIdentity } from "./commandChatSlack";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const DAILY_API = "https://api.daily.co/v1";
/** The call room, and every join pass, stop working after this long. */
export const CALL_ROOM_MS = 60 * 60_000;
/** An unanswered call stops ringing after this long and becomes a missed call. */
export const RING_MS = 45_000;
/** A finished call is still reported to its two people this long, so the caller sees "Declined" / "No answer". */
export const ENDED_SHOWN_MS = 20_000;

export type DailyFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export type CallParty = { key: string; name: string; photoUrl: string | null; agentId: number | null };
export type CallOutcome = "answered" | "declined" | "missed";
export type StaffCall = {
  id: string;
  room: string;
  url: string;
  caller: CallParty;
  callee: CallParty;
  status: "ringing" | "active" | "ended";
  outcome: CallOutcome | null;
  createdAt: number;
  answeredAt: number | null;
  endedAt: number | null;
  /** The caller, as the chat knew them when they called: the call's line is posted as their private message. */
  callerIdentity: ChatIdentity;
  linePosted: boolean;
};

export type StaffCallDeps = {
  db: Db;
  apiKey?: string;
  fetch?: DailyFetch;
  now?: number;
  /** Told when a call's line was added to the private conversation (the page refreshes it). */
  onLinePosted?: () => void;
};

export const callStore = new Map<string, StaffCall>();

export function dailyApiKey(): string {
  return process.env.DAILY_API_KEY?.trim() ?? "";
}

export function staffCallsEnabled(apiKey = dailyApiKey()): boolean {
  return Boolean(apiKey);
}

function isParty(party: CallParty, identity: ChatIdentity) {
  return party.key === identity.key || (identity.agentId !== null && party.agentId === identity.agentId);
}

function newCallId(now: number) {
  return `call_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** The log's reason: the error's message plus its hidden network causes ("fetch failed" hides e.g. ENOTFOUND or a
 *  timeout in `cause`), owner-approved 2026-12-25 ("Add reason to log"). Never includes the key: only error names,
 *  codes and messages. */
export function failureReason(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (current instanceof Error) {
      const code = (current as { code?: unknown }).code;
      parts.push([current.name !== "Error" ? current.name : "", typeof code === "string" ? code : "", current.message].filter(Boolean).join(" "));
      current = (current as { cause?: unknown }).cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join(" ← ").slice(0, 500);
}

async function daily(path: string, method: string, apiKey: string, fetcher: DailyFetch, body?: unknown): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetcher(`${DAILY_API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Daily answered ${response.status}: ${(await response.text().catch(() => "")).slice(0, 200)}`);
    return method === "DELETE" ? null : await response.json();
  } catch (error) {
    // The details go to the server log; the person sees a plain sentence.
    console.warn(`[StaffCalls] Daily ${method} ${path.split("/")[1]} failed:`, failureReason(error));
    throw new ChatActionError("BAD_REQUEST", "The call service didn't answer. Please try again.");
  } finally {
    clearTimeout(timer);
  }
}

/** What Daily is asked for: a private room for two, camera off at the start, closing itself after an hour. Recording and
 * transcription are never switched on. */
export function callRoomRequest(nowMs: number) {
  return {
    privacy: "private",
    properties: {
      exp: Math.floor((nowMs + CALL_ROOM_MS) / 1000),
      eject_at_room_exp: true,
      max_participants: 2,
      start_video_off: true,
      start_audio_off: false,
      enable_prejoin_ui: false,
      enable_knocking: false,
      enable_screenshare: true,
      enable_chat: false,
    },
  };
}

export function callPassRequest(room: string, party: CallParty, nowMs: number) {
  return {
    properties: {
      room_name: room,
      user_name: party.name,
      ...(party.agentId !== null ? { user_id: `staff-${party.agentId}` } : {}),
      exp: Math.floor((nowMs + CALL_ROOM_MS) / 1000),
      eject_at_token_exp: true,
    },
  };
}

async function createRoom(deps: Required<Pick<StaffCallDeps, "apiKey" | "fetch">>, nowMs: number) {
  const room = await daily("/rooms", "POST", deps.apiKey, deps.fetch, callRoomRequest(nowMs)) as { name?: unknown; url?: unknown };
  if (typeof room?.name !== "string" || typeof room?.url !== "string") throw new ChatActionError("BAD_REQUEST", "The call service didn't answer. Please try again.");
  return { name: room.name, url: room.url };
}

async function createPass(deps: Required<Pick<StaffCallDeps, "apiKey" | "fetch">>, room: string, party: CallParty, nowMs: number) {
  const pass = await daily("/meeting-tokens", "POST", deps.apiKey, deps.fetch, callPassRequest(room, party, nowMs)) as { token?: unknown };
  if (typeof pass?.token !== "string") throw new ChatActionError("BAD_REQUEST", "The call service didn't answer. Please try again.");
  return pass.token;
}

function ready(deps: StaffCallDeps) {
  const apiKey = deps.apiKey ?? dailyApiKey();
  if (!apiKey) throw new ChatActionError("BAD_REQUEST", "Calls aren't set up yet.");
  return { apiKey, fetch: deps.fetch ?? (fetch as unknown as DailyFetch) };
}

/** The call's line in the private conversation, once. */
export function callLine(call: Pick<StaffCall, "outcome" | "answeredAt" | "endedAt">): string {
  if (call.outcome === "answered") {
    const minutes = Math.max(1, Math.round(((call.endedAt ?? 0) - (call.answeredAt ?? 0)) / 60_000));
    return `📞 Call · ${minutes} min`;
  }
  return call.outcome === "declined" ? "📞 Declined call" : "📞 Missed call";
}

async function finish(deps: StaffCallDeps, call: StaffCall, outcome: CallOutcome, now: number) {
  if (call.status === "ended") return;
  call.status = "ended";
  call.outcome = outcome;
  call.endedAt = now;
  if (!call.linePosted) {
    call.linePosted = true;
    try {
      await sendDirectMessage(deps.db, call.callerIdentity, { toKey: call.callee.key, body: callLine(call) });
      deps.onLinePosted?.();
    } catch (error) {
      console.warn("[StaffCalls] the call's line could not be added:", error instanceof Error ? error.message : error);
    }
  }
  const apiKey = deps.apiKey ?? dailyApiKey();
  if (apiKey) {
    // Close the room straight away (it would close itself within the hour anyway).
    void daily(`/rooms/${encodeURIComponent(call.room)}`, "DELETE", apiKey, deps.fetch ?? (fetch as unknown as DailyFetch))
      .catch((error) => console.warn("[StaffCalls] the call room could not be closed:", error instanceof Error ? error.message : error));
  }
}

/** Ringing calls nobody answered become missed calls; calls past the room's hour end; old ended calls are forgotten. */
export async function sweepCalls(deps: StaffCallDeps, now = deps.now ?? Date.now()) {
  for (const call of Array.from(callStore.values())) {
    if (call.status === "ringing" && now - call.createdAt >= RING_MS) await finish(deps, call, "missed", now);
    else if (call.status === "active" && now - call.createdAt >= CALL_ROOM_MS) await finish(deps, call, "answered", now);
    else if (call.status === "ended" && now - (call.endedAt ?? now) > ENDED_SHOWN_MS) callStore.delete(call.id);
  }
}

function openCallFor(identity: ChatIdentity) {
  return Array.from(callStore.values()).find((call) => call.status !== "ended" && (isParty(call.caller, identity) || isParty(call.callee, identity))) ?? null;
}

function findCall(identity: ChatIdentity, callId: string) {
  const call = callStore.get(callId);
  if (!call || (!isParty(call.caller, identity) && !isParty(call.callee, identity))) throw new ChatActionError("NOT_FOUND", "That call isn't there any more.");
  return call;
}

export type CallJoin = { callId: string; url: string; token: string; withName: string; withPhotoUrl: string | null; role: "caller" | "callee" };

/** 📞 in a private conversation: rings the other person. If they are already calling you, this answers their call. */
export async function startStaffCall(deps: StaffCallDeps, identity: ChatIdentity, input: { toKey: string }): Promise<CallJoin> {
  const access = ready(deps);
  const now = deps.now ?? Date.now();
  await sweepCalls(deps, now);
  const [person] = await deps.db.select({ id: agents.id, name: agents.name, email: agents.email, profilePhotoUrl: agents.profilePhotoUrl, isActive: agents.isActive })
    .from(agents).where(eq(agents.email, input.toKey)).limit(1) as Array<{ id: number; name: string; email: string; profilePhotoUrl: string | null; isActive: number }>;
  const isMe = person && ((identity.agentId !== null && person.id === identity.agentId) || person.email === identity.key);
  if (!person || person.isActive !== 1 || isMe) throw new ChatActionError("NOT_FOUND", "That person isn't on the active staff list.");
  const callee: CallParty = { key: person.email, name: person.name, photoUrl: person.profilePhotoUrl ?? null, agentId: person.id };

  const open = openCallFor(identity);
  if (open) {
    const between = (isParty(open.caller, identity) && open.callee.key === callee.key) || (isParty(open.callee, identity) && open.caller.key === callee.key);
    if (!between) throw new ChatActionError("CONFLICT", "You're already on a call. Hang up first.");
    if (isParty(open.callee, identity)) return answerStaffCall(deps, identity, { callId: open.id });
    return { callId: open.id, url: open.url, token: await createPass(access, open.room, open.caller, now), withName: open.callee.name, withPhotoUrl: open.callee.photoUrl, role: "caller" };
  }

  const calleeBusy = Array.from(callStore.values()).some((other) => other.status !== "ended"
    && [other.caller, other.callee].some((party) => party.key === callee.key || party.agentId === callee.agentId));
  if (calleeBusy) throw new ChatActionError("CONFLICT", `${callee.name} is on another call.`);
  const caller: CallParty = { key: identity.key, name: identity.name, photoUrl: null, agentId: identity.agentId };
  if (identity.agentId !== null) {
    const [me] = await deps.db.select({ profilePhotoUrl: agents.profilePhotoUrl }).from(agents).where(eq(agents.id, identity.agentId)).limit(1) as Array<{ profilePhotoUrl: string | null }>;
    caller.photoUrl = me?.profilePhotoUrl ?? null;
  }
  const room = await createRoom(access, now);
  const token = await createPass(access, room.name, caller, now);
  const call: StaffCall = {
    id: newCallId(now), room: room.name, url: room.url, caller, callee, status: "ringing", outcome: null,
    createdAt: now, answeredAt: null, endedAt: null, callerIdentity: identity, linePosted: false,
  };
  callStore.set(call.id, call);
  return { callId: call.id, url: room.url, token, withName: callee.name, withPhotoUrl: callee.photoUrl, role: "caller" };
}

/** Join: only the person being called, while the call is ringing or going on. */
export async function answerStaffCall(deps: StaffCallDeps, identity: ChatIdentity, input: { callId: string }): Promise<CallJoin> {
  const access = ready(deps);
  const now = deps.now ?? Date.now();
  await sweepCalls(deps, now);
  const call = findCall(identity, input.callId);
  if (!isParty(call.callee, identity)) throw new ChatActionError("FORBIDDEN", "Only the person being called can answer.");
  if (call.status === "ended") throw new ChatActionError("CONFLICT", "That call has ended.");
  const token = await createPass(access, call.room, call.callee, now);
  if (call.status === "ringing") { call.status = "active"; call.answeredAt = now; }
  return { callId: call.id, url: call.url, token, withName: call.caller.name, withPhotoUrl: call.caller.photoUrl, role: "callee" };
}

export async function declineStaffCall(deps: StaffCallDeps, identity: ChatIdentity, input: { callId: string }) {
  const now = deps.now ?? Date.now();
  const call = findCall(identity, input.callId);
  if (!isParty(call.callee, identity)) throw new ChatActionError("FORBIDDEN", "Only the person being called can decline.");
  if (call.status === "ringing") await finish(deps, call, "declined", now);
  return { ok: true as const };
}

/** Hanging up (either person). Before it was answered, the caller hanging up makes it a missed call. */
export async function leaveStaffCall(deps: StaffCallDeps, identity: ChatIdentity, input: { callId: string }) {
  const now = deps.now ?? Date.now();
  const call = callStore.get(input.callId);
  if (!call || (!isParty(call.caller, identity) && !isParty(call.callee, identity))) return { ok: true as const };
  if (call.status === "ringing") {
    if (isParty(call.caller, identity)) await finish(deps, call, "missed", now);
  } else if (call.status === "active") {
    await finish(deps, call, "answered", now);
  }
  return { ok: true as const };
}

export type StaffCallState = {
  enabled: boolean;
  /** Calls ringing for me right now. */
  incoming: Array<{ callId: string; fromName: string; fromPhotoUrl: string | null; startedAt: number }>;
  /** My own call (ringing, going on, or just ended), so the call window knows when the other person answered or hung up. */
  mine: { callId: string; status: StaffCall["status"]; outcome: CallOutcome | null; withName: string; role: "caller" | "callee" } | null;
};

export async function staffCallState(deps: StaffCallDeps, identity: ChatIdentity): Promise<StaffCallState> {
  const enabled = staffCallsEnabled(deps.apiKey ?? dailyApiKey());
  if (!enabled) return { enabled, incoming: [], mine: null };
  const now = deps.now ?? Date.now();
  await sweepCalls(deps, now);
  const calls = Array.from(callStore.values()).sort((left, right) => right.createdAt - left.createdAt);
  const incoming = calls
    .filter((call) => call.status === "ringing" && isParty(call.callee, identity))
    .map((call) => ({ callId: call.id, fromName: call.caller.name, fromPhotoUrl: call.caller.photoUrl, startedAt: call.createdAt }));
  const own = calls.find((call) => (isParty(call.caller, identity) || isParty(call.callee, identity)) && !(call.status === "ringing" && isParty(call.callee, identity)));
  const mine = own ? {
    callId: own.id, status: own.status, outcome: own.outcome,
    withName: isParty(own.caller, identity) ? own.callee.name : own.caller.name,
    role: isParty(own.caller, identity) ? "caller" as const : "callee" as const,
  } : null;
  return { enabled, incoming, mine };
}
