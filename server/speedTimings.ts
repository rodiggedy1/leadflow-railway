/**
 * Speed timing (owner-approved 2027-01-02, speed stage 1).
 *
 * Staff browsers report how long each click took to show a result, how long each server request took as they saw it,
 * and how long a page took to open; the server adds how long it spent on each request. Only the page type, the kind of
 * button or request, and the time are kept: never names, phones, message text or record numbers. Every name is checked
 * here against a strict pattern, and anything that could hold customer data is dropped, not stored.
 *
 * The numbers live in this server's memory only (no database, no files) and start again at each release or restart.
 * The admin Speed page reads them; nothing else does.
 */

export { speedPagePattern } from "@shared/speedNames";

export type SpeedKind = "click" | "request" | "page" | "server";
export const SPEED_KINDS: readonly SpeedKind[] = ["click", "request", "page", "server"];

/** The "feels instant" line the owner set for every click and screen. */
export const SPEED_TARGET_MS = 80;

const MAX_NAMES = 1_000; // different names kept in all (a fixed code base has far fewer)
const SAMPLES_PER_NAME = 200; // most recent timings kept per name, for the middle and slow-end figures
const MAX_MS = 10 * 60_000;
const MAX_REPORT_ENTRIES = 200;

type Stat = { kind: SpeedKind; name: string; count: number; over: number; totalMs: number; maxMs: number; samples: number[]; next: number; lastAt: number };

const stats = new Map<string, Stat>();
let startedAt = Date.now();

const PAGE_NAME = /^\/(?:[a-z][a-z-]{0,30}|:id)(?:\/(?:[a-z][a-z-]{0,30}|:id)){0,5}$|^\/$/;
const PROCEDURE_NAME = /^[A-Za-z][A-Za-z0-9]{0,60}(?:\.[A-Za-z][A-Za-z0-9]{0,60}){1,3}$/;
const ELEMENT_NAME = /^[a-z][a-z0-9]{0,15}(?:\.[A-Za-z_-]{1,40})?$/;

/**
 * The only names kept:
 *   - "server" and "request": a server request name such as "opsChat.listChannelMessages" (these are fixed code names).
 *   - "page": a page pattern from speedPagePattern.
 *   - "click": a page pattern, a space, then the clicked element's tag and its first style name, such as
 *     "/admin/board button.bb-card-btn" (style names are fixed code; a style name holding a digit is dropped).
 * Anything else is refused, so free text (a name, a phone number, a message) can never be stored.
 */
export function cleanSpeedName(kind: SpeedKind, raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 160) return null;
  if (kind === "server" || kind === "request") return PROCEDURE_NAME.test(raw) ? raw : null;
  if (kind === "page") return PAGE_NAME.test(raw) ? raw : null;
  const space = raw.indexOf(" ");
  if (space <= 0) return null;
  const page = raw.slice(0, space);
  const element = raw.slice(space + 1);
  return PAGE_NAME.test(page) && ELEMENT_NAME.test(element) ? raw : null;
}

export function recordSpeed(kind: SpeedKind, rawName: unknown, rawMs: unknown, now = Date.now()): boolean {
  if (!SPEED_KINDS.includes(kind)) return false;
  const name = cleanSpeedName(kind, rawName);
  const ms = typeof rawMs === "number" && Number.isFinite(rawMs) ? Math.round(rawMs) : NaN;
  if (!name || !(ms >= 0) || ms > MAX_MS) return false;
  const key = `${kind}|${name}`;
  let stat = stats.get(key);
  if (!stat) {
    if (stats.size >= MAX_NAMES) return false;
    stat = { kind, name, count: 0, over: 0, totalMs: 0, maxMs: 0, samples: [], next: 0, lastAt: now };
    stats.set(key, stat);
  }
  stat.count += 1;
  if (ms > SPEED_TARGET_MS) stat.over += 1;
  stat.totalMs += ms;
  stat.maxMs = Math.max(stat.maxMs, ms);
  stat.lastAt = now;
  if (stat.samples.length < SAMPLES_PER_NAME) stat.samples.push(ms);
  else {
    stat.samples[stat.next] = ms;
    stat.next = (stat.next + 1) % SAMPLES_PER_NAME;
  }
  return true;
}

/** A browser's report: a list of { kind, name, ms }. Returns how many were kept. */
export function recordSpeedReport(body: unknown, now = Date.now()): number {
  const entries = body && typeof body === "object" ? (body as { entries?: unknown }).entries : undefined;
  if (!Array.isArray(entries)) return 0;
  let kept = 0;
  for (const entry of entries.slice(0, MAX_REPORT_ENTRIES)) {
    if (!entry || typeof entry !== "object") continue;
    const { kind, name, ms } = entry as { kind?: unknown; name?: unknown; ms?: unknown };
    if (kind !== "click" && kind !== "request" && kind !== "page") continue; // "server" comes from the server only
    if (recordSpeed(kind, name, ms, now)) kept += 1;
  }
  return kept;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

export type SpeedRow = { kind: SpeedKind; name: string; count: number; overTarget: number; middleMs: number; slowMs: number; slowestMs: number; averageMs: number; lastAt: number };

export function speedSummary(now = Date.now()): { since: number; now: number; targetMs: number; rows: SpeedRow[] } {
  const rows: SpeedRow[] = [];
  for (const stat of Array.from(stats.values())) {
    const sorted = [...stat.samples].sort((a, b) => a - b);
    rows.push({
      kind: stat.kind,
      name: stat.name,
      count: stat.count,
      overTarget: stat.over,
      middleMs: percentile(sorted, 50),
      slowMs: percentile(sorted, 95),
      slowestMs: stat.maxMs,
      averageMs: Math.round(stat.totalMs / Math.max(1, stat.count)),
      lastAt: stat.lastAt,
    });
  }
  rows.sort((a, b) => b.slowMs - a.slowMs || b.count - a.count);
  return { since: startedAt, now, targetMs: SPEED_TARGET_MS, rows };
}

/** Tests only. */
export function resetSpeedTimings(now = Date.now()): void {
  stats.clear();
  startedAt = now;
}
