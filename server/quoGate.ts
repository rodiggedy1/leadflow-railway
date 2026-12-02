/**
 * Quo (OpenPhone) gate — the one line every LeadFlow request to api.openphone.com goes through.
 *
 * Quo allows 10 requests per second per API key, shared by everything LeadFlow does
 * (https://www.quo.com/docs/mdx/api-reference/rate-limits). Before this gate, ~10 places called Quo
 * directly and a burst from the 2-minute reply check could make a customer or team text fail with 429.
 *
 *  1. Pacing    — at most MAX_STARTS requests start in any rolling 1-second window (safely under 10), spread evenly
 *                 (one every 125 ms), so network timing can never bunch two seconds' requests into one of Quo's windows.
 *  2. Priority  — "text" (sends, and the line check right before a customer reply) goes first, then
 *                 "live" (staff clicks, incoming-message processing), then "background" (scheduled checks).
 *  3. Retry     — a 429 means Quo did NOT process the request (nothing was sent), so it is safe to wait the
 *                 time Quo asks for (Retry-After, about 1 s) and try again, up to MAX_RETRIES more times.
 *                 The whole gate pauses for that time, because the limit is shared.
 *  4. Never drop — every request either runs or its caller gets the real outcome: the final 429 response
 *                 (same as before this gate, so every caller's existing failure handling still applies) or
 *                 the network error. There is no queue limit and no silent discard.
 *  5. Logs      — one line per retry, per final give-up, per text that had to wait, and a "busy" line.
 *
 * Network errors are NOT retried here: the request may have reached Quo, so a retry could double-send.
 */

export type QuoPriority = "text" | "live" | "background";

export interface QuoRequestOptions {
  priority: QuoPriority;
  /** Short description for log lines, e.g. "send text", "reply check". Never contains secrets. */
  label: string;
  /** Test seam / caller-injected fetch; defaults to the global fetch at the moment the request starts. */
  fetchImpl?: typeof fetch;
}

export const QUO_MAX_STARTS_PER_SECOND = 8;
export const QUO_WINDOW_MS = 1_000;
/** Requests are spread evenly (one every 125 ms) rather than sent as a burst at the start of each second: a burst plus the
 * next second's burst can land inside one of Quo's 1-second windows once network timing shifts them (seen on staging). */
export const QUO_MIN_SPACING_MS = QUO_WINDOW_MS / QUO_MAX_STARTS_PER_SECOND;
export const QUO_MAX_RETRIES = 2;
export const QUO_DEFAULT_RETRY_MS = 1_000;
export const QUO_MAX_RETRY_WAIT_MS = 10_000;
const TEXT_WAIT_LOG_MS = 1_000;
const BUSY_LOG_QUEUE = 20;
const BUSY_LOG_EVERY_MS = 60_000;

const RANK: Record<QuoPriority, number> = { text: 0, live: 1, background: 2 };

interface Clock { now: () => number; setTimer: (fn: () => void, ms: number) => unknown }

interface Pending {
  rank: number; seq: number; attempt: number; enqueuedAt: number;
  url: string; init: RequestInit | undefined; options: QuoRequestOptions;
  resolve: (response: Response) => void; reject: (error: unknown) => void;
}

/** Retry-After as milliseconds (seconds or HTTP date); null when absent or unreadable. */
export function quoRetryAfterMs(value: string | null, now = Date.now()): number | null {
  if (!value?.trim()) return null;
  if (/^\d+(\.\d+)?$/.test(value.trim())) return Math.round(Number(value.trim()) * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export function createQuoGate(clock: Clock) {
  const queue: Pending[] = [];
  const starts: number[] = [];
  let pausedUntil = 0;
  let timerAt: number | null = null;
  let seq = 0;
  let lastBusyLog = -Infinity;

  function schedule(at: number) {
    if (timerAt !== null && timerAt <= at) return;
    timerAt = at;
    clock.setTimer(() => { timerAt = null; pump(); }, Math.max(0, at - clock.now()));
  }

  function pump() {
    while (queue.length) {
      const now = clock.now();
      while (starts.length && starts[0] <= now - QUO_WINDOW_MS) starts.shift();
      if (pausedUntil > now) return schedule(pausedUntil);
      if (starts.length >= QUO_MAX_STARTS_PER_SECOND) return schedule(starts[0] + QUO_WINDOW_MS);
      const lastStart = starts[starts.length - 1];
      if (lastStart !== undefined && now - lastStart < QUO_MIN_SPACING_MS) return schedule(lastStart + QUO_MIN_SPACING_MS);
      let best = 0;
      for (let i = 1; i < queue.length; i++) {
        const a = queue[i], b = queue[best];
        if (a.rank < b.rank || (a.rank === b.rank && a.seq < b.seq)) best = i;
      }
      const item = queue.splice(best, 1)[0];
      starts.push(now);
      void run(item, now);
    }
  }

  // Never leaves a caller waiting: any unexpected error is handed back to the caller as the request's failure.
  async function run(item: Pending, startedAt: number) {
    try { await attempt(item, startedAt); }
    catch (error) { item.reject(error); }
  }

  async function attempt(item: Pending, startedAt: number) {
    const waited = startedAt - item.enqueuedAt;
    if (item.options.priority === "text" && item.attempt === 1 && waited >= TEXT_WAIT_LOG_MS) {
      console.log(`[QuoGate] ${item.options.label}: waited ${waited} ms for a free slot (texts go first)`);
    }
    let response: Response;
    try {
      response = await (item.options.fetchImpl ?? fetch)(item.url, item.init);
    } catch (error) {
      item.reject(error);
      return;
    }
    // Anything but a 429 (even an odd answer) goes back to the caller exactly as fetch gave it, as before the gate.
    if (response?.status !== 429) { item.resolve(response); return; }

    const asked = quoRetryAfterMs(response.headers?.get?.("retry-after") ?? null, Date.now());
    const waitMs = Math.min(Math.max(asked ?? QUO_DEFAULT_RETRY_MS, 250), QUO_MAX_RETRY_WAIT_MS);
    if (item.attempt > QUO_MAX_RETRIES) {
      console.error(`[QuoGate] ${item.options.label}: Quo still said "too many requests" after ${item.attempt} tries — giving up; the caller reports the failure (nothing was sent)`);
      item.resolve(response);
      return;
    }
    pausedUntil = Math.max(pausedUntil, clock.now() + waitMs); // first, so nothing else starts meanwhile
    try { await response.body?.cancel(); } catch { /* already consumed or not a stream */ }
    console.warn(`[QuoGate] ${item.options.label}: Quo said "too many requests" (nothing was sent) — waiting ${waitMs} ms, then try ${item.attempt + 1} of ${QUO_MAX_RETRIES + 1}`);
    queue.push({ ...item, attempt: item.attempt + 1, enqueuedAt: clock.now() });
    pump();
  }

  function request(url: string, init: RequestInit | undefined, options: QuoRequestOptions): Promise<Response> {
    return new Promise<Response>((resolve, reject) => {
      const now = clock.now();
      queue.push({ rank: RANK[options.priority], seq: seq++, attempt: 1, enqueuedAt: now, url, init, options, resolve, reject });
      if (queue.length >= BUSY_LOG_QUEUE && now - lastBusyLog >= BUSY_LOG_EVERY_MS) {
        lastBusyLog = now;
        console.log(`[QuoGate] busy: ${queue.length} Quo requests waiting; sending at most ${QUO_MAX_STARTS_PER_SECOND} per second, texts first`);
      }
      pump();
    });
  }

  return { request, waiting: () => queue.length };
}

// Quo's limit is wall-clock time, so the shared gate uses the real clock and real timer captured at load
// (performance.now is not faked by test fake timers; a captured setTimeout keeps the gate moving even when a
// test fakes timers for other reasons). The timer is deliberately not unref'd: a waiting request keeps the
// process alive until it has run, so nothing is dropped.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
let shared = createQuoGate({
  now: () => performance.now(),
  setTimer: (fn, ms) => realSetTimeout(fn, ms),
});

/** Every request to api.openphone.com goes through here. Same arguments and result as fetch. */
export function quoFetch(url: string, init: RequestInit | undefined, options: QuoRequestOptions): Promise<Response> {
  return shared.request(url, init, options);
}

/** A fetch-shaped function that goes through the gate, for code that takes a `request: typeof fetch`. */
export function quoGatedFetch(priority: QuoPriority, label: string): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    quoFetch(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init, { priority, label })) as typeof fetch;
}

/** Tests only: start from an empty gate. */
export function resetQuoGateForTests(): void {
  shared = createQuoGate({
    now: () => performance.now(),
    setTimer: (fn, ms) => realSetTimeout(fn, ms),
  });
}
