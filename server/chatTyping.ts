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
  const map = typingStore.get(channelKey);
  if (!map) return { typers: [], agents: [] };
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
  return Object.keys(doing).length ? { typers, agents, doing } : { typers, agents };
}

/** Where an AI teammate's reply to this message appears, as the chat page names it: the thread, or the board's chat. */
export function agentTypingKey(message: { threadParentId: number | null }, channel: string): string {
  return message.threadParentId ? `thread:${message.threadParentId}` : channel;
}

/** Shows `name` typing in `channelKey` until the returned stop() is called (safe to call more than once); its doing(label)
 * changes what they're shown doing. */
export function startAgentTyping(channelKey: string, name: string): AgentTyping {
  const id = `agent:${name}`;
  const startedAt = Date.now();
  let stopped = false;
  let label: string | null = null;
  const refresh = () => {
    if (stopped) return;
    if (Date.now() - startedAt >= AGENT_TYPING_MAX_MS) { stop(); return; }
    markTyping(channelKey, id, name, AGENT_TYPING_TTL_MS, true, Date.now(), label);
  };
  const timer = setInterval(refresh, AGENT_TYPING_REFRESH_MS);
  timer.unref?.();
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearTyping(channelKey, id);
  }
  refresh();
  const typing: AgentTyping = stop;
  typing.doing = (next) => { if (stopped) return; label = next ? next.slice(0, 60) : null; refresh(); };
  return typing;
}
