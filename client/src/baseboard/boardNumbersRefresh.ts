// Board numbers update right away (owner-approved 2026-12-21). The sidebar's new-message numbers follow the live
// "something changed" signal instead of only the 30-second check, at most once every few seconds so a busy burst of
// messages does not load the server. Read only: nothing here changes data.

/** How often, at most, a live signal refreshes the board numbers. */
export const BOARD_NUMBERS_REFRESH_MS = 3_000;

type Timers = {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const browserTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Refreshes at once when nothing ran in the last `waitMs`; otherwise once at the end of that wait, however many signals
 * came in meanwhile. `cancel` drops a waiting refresh (the sidebar is gone).
 */
export function createThrottledRefresh(refresh: () => void, waitMs = BOARD_NUMBERS_REFRESH_MS, timers: Timers = browserTimers) {
  let lastRun = Number.NEGATIVE_INFINITY;
  let pending: unknown = null;
  const run = () => { pending = null; lastRun = timers.now(); refresh(); };
  return {
    request() {
      if (pending !== null) return;
      const wait = lastRun + waitMs - timers.now();
      if (wait <= 0) run();
      else pending = timers.setTimeout(run, wait);
    },
    cancel() {
      if (pending !== null) timers.clearTimeout(pending);
      pending = null;
    },
  };
}

/** Board chat messages and cards change the numbers; private messages and thread replies do not. */
export function signalChangesBoardNumbers(channel?: string, threadParentId?: number): boolean {
  if (threadParentId) return false;
  return channel !== "dm";
}

/** The board you are on shows no number (you are reading it), like Slack. */
export function shownBoardNumber(boardKey: string, activeBoard: string | undefined, counts: Record<string, number>): number | undefined {
  return boardKey === activeBoard ? undefined : counts[boardKey];
}
