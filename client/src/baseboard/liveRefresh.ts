// Spread-out live refreshes (owner-approved 2026-12-23, after a text coming in made 20+ open screens reload their lists in
// the same second and filled the database's waiting line). When the live "something changed" signal arrives, a screen
// no longer reloads at once: it waits a random 0–3 seconds, and every signal that arrives meanwhile joins the same
// refresh (each list once). While a refresh is running no second one starts; signals that arrive during it are gathered
// into one refresh after it. Only background refreshes from live signals use this; anything a person clicks or saves
// still reloads at once, as before. One line per browser tab, shared by Command Chat, the boards and the sidebar.
// Read only: nothing here saves anything.

/** Background refreshes from a live signal start somewhere in this window, so open screens do not all reload together. */
export const LIVE_REFRESH_SPREAD_MS = 3_000;

type Timers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const browserTimers: Timers = {
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type LiveRefresh = {
  /** Asks for `reload` (named by `key`) in the next refresh. The same key asked twice reloads once (the latest ask). */
  request(key: string, reload: () => unknown): void;
  /** Drops anything waiting (tests, or a screen that is going away). */
  cancel(): void;
};

/** Exported for tests; screens use `liveRefresh` below. */
export function createLiveRefresh(timers: Timers = browserTimers, random: () => number = Math.random, spreadMs = LIVE_REFRESH_SPREAD_MS): LiveRefresh {
  const waiting = new Map<string, () => unknown>();
  let timer: unknown = null;
  let running = false;
  const schedule = () => {
    if (timer !== null || running || waiting.size === 0) return;
    timer = timers.setTimeout(run, Math.floor(Math.max(0, Math.min(1, random())) * spreadMs));
  };
  const run = () => {
    timer = null;
    const reloads = Array.from(waiting.values());
    waiting.clear();
    running = true;
    // A reload is a list invalidation; its promise ends when the list has loaded again (or failed, which is fine).
    void Promise.allSettled(reloads.map((reload) => Promise.resolve().then(reload))).then(() => {
      running = false;
      schedule();
    });
  };
  return {
    request(key, reload) {
      waiting.set(key, reload);
      schedule();
    },
    cancel() {
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      waiting.clear();
    },
  };
}

/** The one shared line for this browser tab. */
export const liveRefresh: LiveRefresh = createLiveRefresh();

/** An open thread reloads unless the signal names a different thread (most signals name none). */
export function signalMayChangeThread(openThreadId: number | null, signalThreadParentId?: number): boolean {
  if (openThreadId === null) return false;
  return !signalThreadParentId || signalThreadParentId === openThreadId;
}
