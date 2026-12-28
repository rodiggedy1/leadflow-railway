/**
 * Database cost (owner-approved 2026-12-28): one shared Command Chat text list for every open board.
 *
 * The text list read the whole conversations table (every conversation's full message history), about 3.7 seconds a
 * time. Every open board asked for it every 15 seconds and again on every live signal, so the database ran it about
 * every 6 seconds. Now the server builds it once and every board gets that copy. The list takes no input and does not
 * depend on who is asking, so every board's request is the same and one copy serves them all.
 *
 *   - Fresh: a copy is used for at most FRESH_MS (the boards' own refresh interval), as before.
 *   - Immediate: a new text or call (the "lead_update" live signal the screens already refresh on) marks the copy out of
 *     date; the next request builds a new one, so new texts show as fast as before.
 *   - One build at a time: requests that arrive while a build is running wait for it instead of starting another. If a
 *     text arrives during a build, that build may have missed it, so exactly one more build follows when it finishes,
 *     shared by everyone waiting; a burst of texts never starts overlapping builds.
 *   - Failures: a failed build is not kept; the last good copy stays for the next fresh check and the next request tries
 *     again. The screens keep showing their last list while a refresh runs, as they always have.
 * The list itself is built by exactly the same code as before, so it shows the same conversations, order and unread state.
 */
export const COMMAND_CHAT_INBOX_FRESH_MS = 15_000;

/**
 * The same shared copy (owner, 2026-12-28: database cost) also serves the other lists every open board asks for
 * every few seconds, each under the same rules as the text list above:
 *   - "texts": the Command Chat text list.
 *   - "board": the board feed of a channel, the Thumbtack lead list and the thread list. Any live board signal (a new
 *     post, card, reaction, task, call...) marks them out of date, as well as everything that marks the text list.
 * A shared copy holds only what every signed-in staff member already gets from that request (none of these lists
 * depends on who asks); anything personal, such as which threads someone has read, is still read for each person.
 */
export type SharedTopic = "texts" | "board";

type Built = { result: unknown; version: number; startedAt: number };
type Running = { promise: Promise<unknown>; version: number };
type Slot = { lastGood: Built | null; running: Running | null; usedAt: number };

const versions: Record<SharedTopic, number> = { texts: 0, board: 0 };
const slots = new Map<string, Slot>();
const MAX_SLOTS = 100;

/** A text, call or conversation change happened: the next request for any shared list builds a fresh one. */
export function markCommandChatInboxChanged(): void {
  versions.texts += 1;
  versions.board += 1;
}

/** Something on a board changed (a post, card, reaction, task...): the next board-list request builds a fresh one. */
export function markSharedChanged(topic: SharedTopic): void {
  versions[topic] += 1;
}

function isFresh(built: Built | null, version: number, now: number): built is Built {
  return Boolean(built && built.version === version && now - built.startedAt >= 0 && now - built.startedAt < COMMAND_CHAT_INBOX_FRESH_MS);
}

function slotFor(id: string, now: number): Slot {
  let slot = slots.get(id);
  if (!slot) {
    if (slots.size >= MAX_SLOTS) {
      // Forget the least recently used idle copy (only reachable with many different channel names).
      let oldest: [string, Slot] | null = null;
      for (const entry of Array.from(slots.entries())) if (!entry[1].running && (!oldest || entry[1].usedAt < oldest[1].usedAt)) oldest = entry;
      if (oldest) slots.delete(oldest[0]);
    }
    slot = { lastGood: null, running: null, usedAt: now };
    slots.set(id, slot);
  }
  slot.usedAt = now;
  return slot;
}

/** One shared copy per topic and key: fresh for 15 seconds unless marked, one build at a time, failures never kept. */
export async function sharedRead<T>(topic: SharedTopic, key: string, build: () => Promise<T>, clock: () => number = Date.now): Promise<T> {
  const slot = slotFor(`${topic}|${key}`, clock());
  for (;;) {
    const version = versions[topic];
    if (isFresh(slot.lastGood, version, clock())) return slot.lastGood.result as T;
    const current = slot.running;
    if (current) {
      // A build is already running. If it started after the last change, its result is what this request needs.
      if (current.version === version) return (await current.promise) as T;
      // It started before a newer change: wait for it to finish (never two builds at once), then look again.
      await current.promise.catch(() => undefined);
      continue;
    }
    const startedAt = clock();
    const promise = Promise.resolve().then(build);
    const mine: Running = { promise, version };
    slot.running = mine;
    try {
      const result = await promise;
      slot.lastGood = { result, version, startedAt };
      return result;
    } finally {
      if (slot.running === mine) slot.running = null;
    }
  }
}

export function sharedCommandChatInbox<T>(build: () => Promise<T>, clock: () => number = Date.now): Promise<T> {
  return sharedRead("texts", "commandCenter.listCommandChatInbox", build, clock);
}

/**
 * Staff changes made in the app (send a text, resolve, rename, mark read, call results...) mark the list out of date as
 * soon as they succeed, before the screen asks for the list again, so the person who made the change sees it at once.
 * Only typing signals, presence pings and the team chat's / Gmail's read marks are left out: they come every few seconds
 * and never change the text list. Called by the app's request handler just before it answers; it never changes the answer.
 */
const CHANGES_THAT_NEVER_TOUCH_THE_TEXT_LIST = new Set([
  "leads.setTyping",
  "opsChat.setTyping",
  "opsChat.pingPresence",
  "opsChat.markRead",
  "gmail.markRead",
]);

type CallInfo = { path?: string; procedure?: { _def?: { type?: string } } | null };
type ResponseMetaOptions = { info?: { calls?: readonly CallInfo[] } | undefined; data?: readonly unknown[] };

export function commandChatInboxResponseMeta(opts: ResponseMetaOptions): Record<string, never> {
  try {
    const calls = opts.info?.calls ?? [];
    const results = opts.data ?? [];
    const changed = calls.some((call, index) => {
      if (call?.procedure?._def?.type !== "mutation") return false;
      if (CHANGES_THAT_NEVER_TOUCH_THE_TEXT_LIST.has(String(call.path ?? ""))) return false;
      const result = results[index];
      return !(result && typeof result === "object" && "error" in result);
    });
    if (changed) markCommandChatInboxChanged();
  } catch {
    // Never let this bookkeeping affect a response.
  }
  return {};
}

export function resetCommandChatInboxSharedForTests(): void {
  versions.texts = 0;
  versions.board = 0;
  slots.clear();
}
