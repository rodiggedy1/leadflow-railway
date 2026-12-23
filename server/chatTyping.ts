/**
 * Who is typing, per chat (moved here unchanged from opsChatRouter.ts so the AI teammates can use it too).
 * In memory only (no database): typing is momentary, and the app runs one server.
 *
 * AI teammates "type" while they work (owner-approved 2026-12-20): from the moment they start on a message until their
 * reply, or their "couldn't answer" note, is posted, in the chat where that reply will appear (the board's main chat, or
 * the thread). Their entry is refreshed every few seconds while they work and removed as soon as they post; if anything
 * goes wrong it simply expires a few seconds later, and it never lasts longer than AGENT_TYPING_MAX_MS.
 */
export type TypingEntry = { name: string; expiresAt: number; agent?: boolean; doing?: string };

/** An AI teammate's typing: call it to stop; `doing(label)` says what they're doing right now (owner-approved 2026-12-23,
 * ./maya/doingLabels), shown as "Grant is checking the schedule…". Optional, so a plain stop function still fits. */
export type AgentTyping = (() => void) & { doing?: (label: string | null) => void };

export const typingStore = new Map<string, Map<string, TypingEntry>>();

/** How long one "I'm typing" lasts for a person (unchanged). */
export const PERSON_TYPING_MS = 4_000;
/** An AI teammate's typing is refreshed this often while they work, and each refresh lasts AGENT_TYPING_TTL_MS. */
export const AGENT_TYPING_REFRESH_MS = 3_000;
export const AGENT_TYPING_TTL_MS = 6_000;
/** Never shown for longer than this, whatever happens (their work has its own step limit long before this). */
export const AGENT_TYPING_MAX_MS = 10 * 60_000;

export function markTyping(channelKey: string, id: string, name: string, ms: number, agent = false, now = Date.now(), doing?: string | null): void {
  const map = typingStore.get(channelKey) ?? new Map<string, TypingEntry>();
  map.set(id, agent ? { name, expiresAt: now + ms, agent: true, ...(doing ? { doing } : {}) } : { name, expiresAt: now + ms });
  typingStore.set(channelKey, map);
}

export function clearTyping(channelKey: string, id: string): void {
  const map = typingStore.get(channelKey);
  if (!map) return;
  map.delete(id);
  if (!map.size) typingStore.delete(channelKey);
}

/** Everyone typing here except the one asking; `agents` lists which of them are AI teammates, `doing` what each of those is
 * doing right now (by name; only teammates who said). */
export function typersFor(channelKey: string, exceptId: string, now = Date.now()): { typers: string[]; agents: string[]; doing?: Record<string, string> } {
  const map = typingStore.get(channelKey) ?? new Map<string, TypingEntry>();
  const typers: string[] = [];
  const agents: string[] = [];
  const doing: Record<string, string> = {};
  for (const [id, entry] of Array.from(map.entries())) {
    if (entry.expiresAt < now) { map.delete(id); continue; }
    if (id === exceptId) continue;
    typers.push(entry.name);
    if (entry.agent) agents.push(entry.name);
    if (entry.agent && entry.doing) doing[entry.name] = entry.doing;
  }
  // A board's main chat also lists its AI teammates working anywhere on the board (threads, cards) as `agents`, for the header
  // photos only: they are not added to `typers`, so "… is typing" under the box is unchanged.
  if (!/^(dm|thread|working):/.test(channelKey)) {
    const board = typingStore.get(boardWorkingKey(channelKey));
    for (const [id, entry] of Array.from(board?.entries() ?? [])) {
      if (entry.expiresAt < now) { board!.delete(id); continue; }
      if (agents.includes(entry.name)) continue;
      agents.push(entry.name);
      if (entry.doing) doing[entry.name] = entry.doing;
    }
  }
  return Object.keys(doing).length ? { typers, agents, doing } : { typers, agents };
}

/** Where an AI teammate's reply to this message appears, as the chat page names it: the thread, or the board's chat. */
export function agentTypingKey(message: { threadParentId: number | null }, channel: string): string {
  return message.threadParentId ? `thread:${message.threadParentId}` : channel;
}

/** The board header's "who is working here" (owner-approved 2026-12-23): an AI teammate working anywhere on a board (its
 * main chat, a thread, or a card) lights up their photo at the top of that board. Display only, in memory like typing. */
export function boardWorkingKey(board: string): string {
  return `working:${board}`;
}

/** Shows `name` typing in `channelKey` until the returned stop() is called (safe to call more than once); its doing(label)
 * changes what they're shown doing. With `board`, they also show as working on that board (its header photo). */
export function startAgentTyping(channelKey: string, name: string, board?: string | null): AgentTyping {
  return agentSignal(board && board !== channelKey ? [channelKey, boardWorkingKey(board)] : [channelKey], name);
}

/** Working on a board without typing in any chat (a card they are following through): only the board's header photo. */
export function startAgentWorking(board: string, name: string): AgentTyping {
  return agentSignal([boardWorkingKey(board)], name);
}

function agentSignal(keys: readonly string[], name: string): AgentTyping {
  const id = `agent:${name}`;
  const startedAt = Date.now();
  let stopped = false;
  let label: string | null = null;
  const refresh = () => {
    if (stopped) return;
    if (Date.now() - startedAt >= AGENT_TYPING_MAX_MS) { stop(); return; }
    for (const key of keys) markTyping(key, id, name, AGENT_TYPING_TTL_MS, true, Date.now(), label);
  };
  const timer = setInterval(refresh, AGENT_TYPING_REFRESH_MS);
  timer.unref?.();
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    for (const key of keys) clearTyping(key, id);
  }
  refresh();
  const typing: AgentTyping = stop;
  typing.doing = (next) => { if (stopped) return; label = next ? next.slice(0, 60) : null; refresh(); };
  return typing;
}
