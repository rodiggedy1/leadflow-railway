/**
 * Speed timing in staff browsers (owner-approved 2027-01-02, speed stage 1).
 *
 * On staff pages only (/admin, /agent, /review), the browser notes:
 *   - "click": how long each click or key press took until the screen showed its result (the browser's own measure);
 *   - "request": how long each server request took, as this browser waited for it;
 *   - "page": how long the page took to open.
 * Only the page pattern, the kind of button or request and the time are noted (shared/speedNames.ts); never names,
 * phones or message text. Every 30 seconds, and when the tab is hidden, the notes go to /api/speed-report, which keeps
 * them in server memory for the admin Speed page. Nothing here can change what a click or request does.
 */
import { speedElementName, speedPagePattern, speedRequestNames } from "@shared/speedNames";

type SpeedEntry = { kind: "click" | "request" | "page"; name: string; ms: number };

const STAFF_PAGE = /^\/(admin|agent|review)(\/|$)/;
const SEND_EVERY_MS = 30_000;
const MAX_WAITING = 400;

let started = false;
let waiting: SpeedEntry[] = [];

function onStaffPage(): boolean {
  return typeof window !== "undefined" && STAFF_PAGE.test(window.location.pathname);
}

function note(entry: SpeedEntry) {
  if (!started || !onStaffPage()) return;
  if (!(entry.ms >= 0) || !Number.isFinite(entry.ms)) return;
  if (waiting.length >= MAX_WAITING) return;
  waiting.push({ ...entry, ms: Math.round(entry.ms) });
}

/** Called by the request links with each request's address and how long it took. */
export function noteRequestSpeed(url: string, ms: number) {
  if (!started) return;
  for (const name of speedRequestNames(url)) note({ kind: "request", name, ms });
}

function send(useBeacon: boolean) {
  if (waiting.length === 0) return;
  const body = JSON.stringify({ entries: waiting.slice(0, 200) });
  waiting = waiting.slice(200);
  try {
    if (useBeacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon("/api/speed-report", new Blob([body], { type: "application/json" }));
      return;
    }
    void fetch("/api/speed-report", { method: "POST", headers: { "Content-Type": "application/json" }, body, credentials: "include", keepalive: true }).catch(() => undefined);
  } catch {
    // Speed notes are never worth an error on screen.
  }
}

type EventTimingEntry = PerformanceEntry & { interactionId?: number; target?: unknown };

export function startSpeedTimings() {
  if (started || !onStaffPage() || typeof PerformanceObserver === "undefined") return;
  started = true;
  try {
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries() as EventTimingEntry[]) {
        if (!entry.interactionId || (entry.name !== "click" && entry.name !== "keydown")) continue;
        note({ kind: "click", name: `${speedPagePattern(window.location.pathname)} ${speedElementName(entry.target)}`, ms: entry.duration });
      }
    });
    observer.observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
  } catch {
    // Older browsers without click timing still report requests.
  }
  const pageOpened = () => {
    const nav = performance.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined;
    if (nav && nav.loadEventEnd > 0) note({ kind: "page", name: speedPagePattern(window.location.pathname), ms: nav.loadEventEnd });
  };
  if (document.readyState === "complete") setTimeout(pageOpened, 0);
  else window.addEventListener("load", () => setTimeout(pageOpened, 0), { once: true });
  window.setInterval(() => send(false), SEND_EVERY_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") send(true);
  });
}
