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

type Built = { result: unknown; version: number; startedAt: number };
type Running = { promise: Promise<unknown>; version: number };

let version = 0;
let lastGood: Built | null = null;
let running: Running | null = null;

/** A text, call or conversation change happened: the next request builds a fresh list. */
export function markCommandChatInboxChanged(): void {
  version += 1;
}

function isFresh(built: Built | null, now: number): built is Built {
  return Boolean(built && built.version === version && now - built.startedAt >= 0 && now - built.startedAt < COMMAND_CHAT_INBOX_FRESH_MS);
}

export async function sharedCommandChatInbox<T>(build: () => Promise<T>, clock: () => number = Date.now): Promise<T> {
  for (;;) {
    if (isFresh(lastGood, clock())) return lastGood.result as T;
    const current = running;
    if (current) {
      // A build is already running. If it started after the last change, its result is what this request needs.
      if (current.version === version) return (await current.promise) as T;
      // It started before a newer change: wait for it to finish (never two builds at once), then look again.
      await current.promise.catch(() => undefined);
      continue;
    }
    const startedVersion = version, startedAt = clock();
    const promise = Promise.resolve().then(build);
    const mine: Running = { promise, version: startedVersion };
    running = mine;
    try {
      const result = await promise;
      lastGood = { result, version: startedVersion, startedAt };
      return result;
    } finally {
      if (running === mine) running = null;
    }
  }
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
  version = 0;
  lastGood = null;
  running = null;
}
