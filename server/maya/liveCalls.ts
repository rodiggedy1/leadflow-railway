/**
 * The live call card (owner-approved 2026-12-30: "when the ai is on a call … a cooler experience", per the demo): while a board
 * teammate's call (./calls) rings and runs, the board shows who they're calling, a timer, who is talking and the last few
 * lines said. In memory only, like "… is typing" (../chatTyping): nothing is saved, sent or dialled from here.
 *
 * Fed by:
 * - the call itself (./calls startAgentCall): added as "ringing" when it's placed, and its 10-second checks say when it's
 *   answered; it is removed when the result is posted.
 * - the updates Vapi already sends our webhook during every call (../vapiWebhook.ts; status-update, speech-update and
 *   conversation-update are in Vapi's default list, so no Vapi setting changes). Only calls added here are followed; every
 *   other call's updates are ignored.
 * A server restart forgets the list (the result is still posted as before); an entry is never kept longer than MAX_MS.
 */
export type LiveCallLine = { who: "ai" | "person"; text: string };
export type LiveCallView = {
  id: string; teammate: string; personName: string; about: string; state: "ringing" | "live";
  startedAtMs: number; answeredAtMs: number | null; speaking: "ai" | "person" | null; lines: LiveCallLine[]; pretend?: true;
  /** How long it has been answered, by the server's clock (the screen counts on from here; 0 while it rings). */
  liveForMs?: number;
};
type Entry = LiveCallView & { keys: string[] };

/** A board call runs 20 minutes at most (../leadflowCallMatrixRouter AGENT_CALL_LONGEST_SECONDS); a little longer here. */
const MAX_MS = 25 * 60_000;
const LAST_LINES = 3;
const LINE_CHARS = 240;
const calls = new Map<string, Entry>();

/** `keys`: where it shows, as the chat page names them (the board's main chat, and the thread it was asked in). */
export function addLiveCall(id: string, call: { keys: string[]; teammate: string; personName: string; about: string; pretend?: boolean }, nowMs = Date.now()): void {
  if (!id || calls.has(id)) return;
  calls.set(id, { id, keys: Array.from(new Set(call.keys.filter(Boolean))), teammate: call.teammate, personName: call.personName,
    about: call.about.slice(0, 200), state: "ringing", startedAtMs: nowMs, answeredAtMs: null, speaking: null, lines: [],
    ...(call.pretend ? { pretend: true as const } : {}) });
}

/** The call was answered (its check or Vapi's update said so). */
export function liveCallAnswered(id: string, nowMs = Date.now()): void {
  const call = calls.get(id);
  if (call && call.state !== "live") { call.state = "live"; call.answeredAtMs = nowMs; }
}

export function endLiveCall(id: string): void {
  calls.delete(id);
}

const text = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

/** The last lines said, from Vapi's conversation-update (its `messages`: role "bot"/"assistant" is the AI caller, "user" the
 * person; system and tool messages are left out). */
export function lastLines(messages: unknown): LiveCallLine[] {
  if (!Array.isArray(messages)) return [];
  const lines: LiveCallLine[] = [];
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const who = row.role === "bot" || row.role === "assistant" ? "ai" : row.role === "user" ? "person" : null;
    const said = text(row.message ?? row.content);
    if (!who || !said) continue;
    lines.push({ who, text: said.length > LINE_CHARS ? `${said.slice(0, LINE_CHARS - 1)}…` : said });
  }
  return lines.slice(-LAST_LINES);
}

/** One of Vapi's webhook messages. True when it was about a call followed here. Never throws. */
export function noteLiveCallUpdate(message: Record<string, unknown> | undefined, nowMs = Date.now()): boolean {
  try {
    const id = text((message?.call as Record<string, unknown> | undefined)?.id);
    const call = id ? calls.get(id) : undefined;
    if (!call || !message) return false;
    if (message.type === "status-update") {
      if (message.status === "in-progress") liveCallAnswered(id, nowMs);
      else if (message.status === "ended") endLiveCall(id);
    } else if (message.type === "speech-update") {
      const who = message.role === "assistant" ? "ai" : message.role === "user" ? "person" : null;
      if (who && message.status === "started") { call.speaking = who; liveCallAnswered(id, nowMs); }
      else if (who && message.status === "stopped" && call.speaking === who) call.speaking = null;
    } else if (message.type === "conversation-update") {
      const lines = lastLines(message.messages);
      if (lines.length) { call.lines = lines; liveCallAnswered(id, nowMs); }
    } else return false;
    return true;
  } catch {
    return false;
  }
}

/** The calls to show in this chat now (the chat page's typing check asks). */
export function liveCallsFor(channelKey: string, nowMs = Date.now()): LiveCallView[] {
  const shown: LiveCallView[] = [];
  for (const [id, call] of Array.from(calls.entries())) {
    if (nowMs - call.startedAtMs > MAX_MS) { calls.delete(id); continue; }
    if (!call.keys.includes(channelKey)) continue;
    const { keys: _keys, ...view } = call;
    shown.push({ ...view, lines: [...view.lines], liveForMs: view.answeredAtMs ? Math.max(0, nowMs - view.answeredAtMs) : 0 });
  }
  return shown;
}

/** Tests only. */
export function clearLiveCallsForTests(): void { calls.clear(); }
