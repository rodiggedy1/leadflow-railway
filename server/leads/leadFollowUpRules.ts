/**
 * Leads Phase A (owner-approved 2026-12-13): the rules behind the Command chat lead list.
 *
 *  - Office hours: Monday–Saturday, 8:00 AM – 7:00 PM Eastern. Calls are only ever "due" inside office hours.
 *  - Call plan for a new lead (5 calls over 7 days): #1 right away, #2 three hours after #1, #3 the next day at 10 AM,
 *    #4 on day 3 at 10 AM, #5 on day 7 at 10 AM (each moved to the next office opening when it falls outside hours).
 *  - A lead leaves the call plan when someone talked with them, it is booked, lost or opted out, after 5 calls, or 7 days
 *    after it arrived. A customer text nobody has answered, a missed call from the lead, or a callback that is due
 *    always brings the lead back to "Act now" (for 14 days).
 *
 * Pure functions only: no database, no texts, no calls. Nothing here contacts anyone.
 */

export const OFFICE_TIME_ZONE = "America/New_York";
export const OFFICE_OPEN_HOUR = 8;
export const OFFICE_CLOSE_HOUR = 19; // 7:00 PM
export const MAX_CALL_ATTEMPTS = 5;
export const CALL_PLAN_DAYS = 7;
export const ACT_NOW_WINDOW_DAYS = 14;
/** Give Instinct a few minutes to answer a customer's text before it counts as waiting for staff. */
export const REPLY_GRACE_MS = 5 * 60_000;
/** A call that lasted at least this long counts as "talked". Shorter answered calls are usually voicemail. */
export const TALKED_MIN_SECONDS = 45;
/** A call still "in progress" after this long is treated as finished without an answer. */
export const PENDING_CALL_MAX_MS = 30 * 60_000;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type CallOutcome = "pending" | "answered" | "short" | "no_answer" | "busy" | "failed" | "voicemail" | "office_missed";
export type CallResult = "voicemail" | "talked" | "callback" | "not_interested";
export const CALL_RESULTS: readonly CallResult[] = ["voicemail", "talked", "callback", "not_interested"];

export interface LeadCallAttempt {
  callKey: string;
  source: "quo" | "bridge" | "manual";
  direction: "outgoing" | "incoming";
  startedAtMs: number;
  durationSec: number | null;
  outcome: CallOutcome;
  result: CallResult | null;
  callbackAtMs: number | null;
  agentName: string | null;
}

export interface LeadFacts {
  receivedAtMs: number;
  isBooked: boolean;
  isLost: boolean;
  optedOut: boolean;
  /** The customer's latest message has had no answer yet (customer spoke last). */
  customerSpokeLast: boolean;
  lastCustomerMessageAtMs: number | null;
  attempts: LeadCallAttempt[];
}

export type LeadGroup = "act_now" | "follow_up" | "done";
export type ActNowReason = "replied" | "missed_call" | "callback_due" | "new_not_called" | "call_due";
export type DoneReason = "booked" | "talked" | "lost" | "opted_out" | "max_attempts" | "expired";

export interface LeadBoardState {
  group: LeadGroup;
  actNowReason: ActNowReason | null;
  doneReason: DoneReason | null;
  /** Outgoing calls to the lead that count toward the 5 (office-side misses do not). */
  callCount: number;
  talked: boolean;
  callInProgress: boolean;
  lastCall: LeadCallAttempt | null;
  nextCall: { number: number; dueAtMs: number } | null;
  callbackAtMs: number | null;
  /** When the current "Act now" reason started (for the waiting timer). */
  waitingSinceMs: number | null;
  label: string;
}

// ─── Eastern-time helpers ───────────────────────────────────────────────────────

interface WallTime { year: number; month: number; day: number; hour: number; minute: number; weekday: number }
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: OFFICE_TIME_ZONE, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short", hourCycle: "h23",
});

export function easternWallTime(ms: number): WallTime {
  const parts = Object.fromEntries(partsFormatter.formatToParts(new Date(ms)).map(part => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour) % 24, minute: Number(parts.minute), weekday: WEEKDAYS.indexOf(String(parts.weekday)) };
}

/** UTC milliseconds for a wall-clock time in Eastern time (handles daylight saving). */
export function easternToMs(year: number, month: number, day: number, hour = 0, minute = 0): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let ms = guess;
  for (let i = 0; i < 3; i += 1) {
    const wall = easternWallTime(ms);
    const shown = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
    const diff = shown - guess;
    if (diff === 0) break;
    ms -= diff;
  }
  return ms;
}

/** Midnight Eastern of the calendar day `offsetDays` after the day containing `ms`. */
function easternDayStart(ms: number, offsetDays: number): WallTime {
  const wall = easternWallTime(ms);
  const noonUtc = Date.UTC(wall.year, wall.month - 1, wall.day + offsetDays, 12);
  const date = new Date(noonUtc);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: 0, minute: 0, weekday: date.getUTCDay() };
}

export function isOfficeOpen(ms: number): boolean {
  const wall = easternWallTime(ms);
  return wall.weekday !== 0 && wall.hour >= OFFICE_OPEN_HOUR && wall.hour < OFFICE_CLOSE_HOUR;
}

/** `ms` itself when the office is open then, otherwise the next opening (8:00 AM Mon–Sat). */
export function nextOfficeTime(ms: number): number {
  if (isOfficeOpen(ms)) return ms;
  const wall = easternWallTime(ms);
  for (let offset = 0; offset < 8; offset += 1) {
    const day = easternDayStart(ms, offset);
    if (day.weekday === 0) continue;
    if (offset === 0 && wall.hour >= OFFICE_OPEN_HOUR) continue; // already past today's opening (evening)
    return easternToMs(day.year, day.month, day.day, OFFICE_OPEN_HOUR, 0);
  }
  return ms;
}

function dayAtTen(receivedAtMs: number, dayOffset: number): number {
  const day = easternDayStart(receivedAtMs, dayOffset);
  return easternToMs(day.year, day.month, day.day, 10, 0);
}

// ─── Call outcomes ──────────────────────────────────────────────────────────────

/** Outcome of a Quo call from its webhook fields. `completed` is false for ringing/answered events. */
export function classifyQuoCall(input: { status?: unknown; answeredAtMs: number | null; durationSec: number | null; completed: boolean }): CallOutcome {
  const status = typeof input.status === "string" ? input.status.toLowerCase() : "";
  if (status === "busy") return "busy";
  if (status === "failed" || status === "canceled" || status === "cancelled") return "failed";
  if (["no-answer", "missed", "abandoned"].includes(status)) return "no_answer";
  if (!input.completed) return "pending";
  if (input.answeredAtMs === null) return "no_answer";
  return (input.durationSec ?? 0) >= TALKED_MIN_SECONDS ? "answered" : "short";
}

/** Outcome of an office-bridge call from its twilio_lead_bridges row. */
export function classifyBridgeCall(input: { state: string; failureCode: string | null; customerCallStartedAtMs: number | null; completedAtMs: number | null; createdAtMs: number }, now: number): { outcome: CallOutcome; durationSec: number | null } {
  const failure = input.failureCode ?? "";
  if (input.state === "cancelled" || failure.startsWith("office_")) return { outcome: "office_missed", durationSec: null };
  if (failure === "customer_busy") return { outcome: "busy", durationSec: null };
  if (failure === "customer_no-answer") return { outcome: "no_answer", durationSec: null };
  if (input.state === "failed") return { outcome: "failed", durationSec: null };
  if (input.state === "completed") {
    const start = input.customerCallStartedAtMs ?? input.createdAtMs;
    const durationSec = input.completedAtMs !== null ? Math.max(0, Math.round((input.completedAtMs - start) / 1000)) : null;
    // The bridge time includes about 15 seconds of ringing.
    return { outcome: (durationSec ?? 0) >= TALKED_MIN_SECONDS + 15 ? "answered" : "short", durationSec };
  }
  if (now - input.createdAtMs < PENDING_CALL_MAX_MS) return { outcome: "pending", durationSec: null };
  return { outcome: input.state === "connected" ? "answered" : input.customerCallStartedAtMs !== null ? "no_answer" : "office_missed", durationSec: null };
}

function effectiveOutcome(attempt: LeadCallAttempt, now: number): CallOutcome {
  if (attempt.outcome === "pending" && now - attempt.startedAtMs >= PENDING_CALL_MAX_MS) return "no_answer";
  return attempt.outcome;
}

export function attemptTalked(attempt: LeadCallAttempt, now = Date.now()): boolean {
  if (attempt.result === "talked" || attempt.result === "callback" || attempt.result === "not_interested") return true;
  if (attempt.result === "voicemail") return false;
  return effectiveOutcome(attempt, now) === "answered";
}

/** Outgoing calls that reached the customer's phone (office-side misses are not a call to the lead). */
export function countedCalls(attempts: LeadCallAttempt[], now = Date.now()): LeadCallAttempt[] {
  return attempts
    .filter(attempt => attempt.direction === "outgoing" && effectiveOutcome(attempt, now) !== "office_missed")
    .sort((a, b) => a.startedAtMs - b.startedAtMs);
}

/** When call number `n` (1-based) is due. */
export function callDueAt(n: number, receivedAtMs: number, previousCallAtMs: number | null): number {
  let planned: number;
  if (n <= 1) planned = receivedAtMs;
  else if (n === 2) planned = (previousCallAtMs ?? receivedAtMs) + 3 * HOUR;
  else planned = dayAtTen(receivedAtMs, n === 3 ? 1 : n === 4 ? 3 : CALL_PLAN_DAYS);
  // Never two planned calls within the same hour.
  if (previousCallAtMs !== null && n > 1) planned = Math.max(planned, previousCallAtMs + HOUR);
  return nextOfficeTime(planned);
}

/** The call plan ends at the close of the office day of the last planned call (day 7). */
export function callPlanEndsAt(receivedAtMs: number): number {
  const lastCall = nextOfficeTime(dayAtTen(receivedAtMs, CALL_PLAN_DAYS));
  const wall = easternWallTime(lastCall);
  return easternToMs(wall.year, wall.month, wall.day, OFFICE_CLOSE_HOUR, 0);
}

// ─── Labels ─────────────────────────────────────────────────────────────────────

const timeFormatter = new Intl.DateTimeFormat("en-US", { timeZone: OFFICE_TIME_ZONE, hour: "numeric", minute: "2-digit" });
const dayFormatter = new Intl.DateTimeFormat("en-US", { timeZone: OFFICE_TIME_ZONE, weekday: "short" });

export function formatDue(dueAtMs: number, now: number): string {
  if (dueAtMs <= now) return "now";
  const due = easternWallTime(dueAtMs), today = easternWallTime(now);
  const sameDay = due.year === today.year && due.month === today.month && due.day === today.day;
  const tomorrow = easternDayStart(now, 1);
  const isTomorrow = due.year === tomorrow.year && due.month === tomorrow.month && due.day === tomorrow.day;
  const time = timeFormatter.format(new Date(dueAtMs));
  if (sameDay) return `today ${time}`;
  if (isTomorrow) return `tomorrow ${time}`;
  return `${dayFormatter.format(new Date(dueAtMs))} ${time}`;
}

const ORDINAL = ["", "1st", "2nd", "3rd", "4th", "5th"];

// ─── Board state ────────────────────────────────────────────────────────────────

export function leadBoardState(facts: LeadFacts, now = Date.now()): LeadBoardState {
  const attempts = [...facts.attempts].sort((a, b) => a.startedAtMs - b.startedAtMs);
  const calls = countedCalls(attempts, now);
  const callCount = calls.length;
  const lastCall = attempts.length ? attempts[attempts.length - 1] : null;
  const lastOutgoing = calls.length ? calls[calls.length - 1] : null;
  const talked = attempts.some(attempt => attemptTalked(attempt, now));
  const callInProgress = attempts.some(attempt => effectiveOutcome(attempt, now) === "pending");
  const withResult = attempts.filter(attempt => attempt.result !== null);
  const latestResult = withResult.length ? withResult[withResult.length - 1] : null;
  // A promised callback stays until a newer callback replaces it or a later call actually reaches the customer
  // (a voicemail on the way does not cancel it).
  const lastCallback = [...attempts].reverse().find(attempt => attempt.result === "callback");
  const callbackAtMs = lastCallback && !attempts.some(attempt => attempt.startedAtMs > lastCallback.startedAtMs && attempt.result !== "callback" && attemptTalked(attempt, now))
    ? lastCallback.callbackAtMs : null;
  const ageMs = now - facts.receivedAtMs;
  const base = { callCount, talked, callInProgress, lastCall, callbackAtMs };
  const done = (doneReason: DoneReason, label: string): LeadBoardState => ({ ...base, group: "done", actNowReason: null, doneReason, nextCall: null, waitingSinceMs: null, label });
  const actNow = (actNowReason: ActNowReason, label: string, waitingSinceMs: number, nextCall: LeadBoardState["nextCall"] = null): LeadBoardState => ({ ...base, group: "act_now", actNowReason, doneReason: null, nextCall, waitingSinceMs, label });
  const followUp = (label: string, nextCall: LeadBoardState["nextCall"] = null): LeadBoardState => ({ ...base, group: "follow_up", actNowReason: null, doneReason: null, nextCall, waitingSinceMs: null, label });

  if (facts.isBooked) return done("booked", "Booked");
  if (facts.optedOut) return done("opted_out", "Opted out of texts");
  if (facts.isLost || latestResult?.result === "not_interested") return done("lost", "Not interested");

  const recent = ageMs < ACT_NOW_WINDOW_DAYS * DAY;
  // 1. The customer texted and nobody has answered yet.
  if (recent && facts.customerSpokeLast && facts.lastCustomerMessageAtMs !== null && now - facts.lastCustomerMessageAtMs >= REPLY_GRACE_MS) {
    return actNow("replied", "Replied — needs you", facts.lastCustomerMessageAtMs);
  }
  // 2. The lead called us and nobody picked up (after our latest call to them).
  const lastIncoming = [...attempts].reverse().find(attempt => attempt.direction === "incoming");
  if (recent && lastIncoming && ["no_answer", "busy", "failed"].includes(effectiveOutcome(lastIncoming, now))
    && (!lastOutgoing || lastOutgoing.startedAtMs < lastIncoming.startedAtMs)) {
    return actNow("missed_call", "Called us — call back", lastIncoming.startedAtMs);
  }
  // 3. A callback someone promised.
  if (callbackAtMs !== null) {
    if (callbackAtMs <= now) return actNow("callback_due", "Callback due", callbackAtMs);
    return followUp(`Callback ${formatDue(callbackAtMs, now)}`);
  }
  if (callInProgress) return followUp("Call in progress");
  if (talked) return done("talked", "Talked");
  if (callCount >= MAX_CALL_ATTEMPTS) return done("max_attempts", `${MAX_CALL_ATTEMPTS} calls, no answer`);

  const nextNumber = callCount + 1;
  const dueAtMs = callDueAt(nextNumber, facts.receivedAtMs, lastOutgoing?.startedAtMs ?? null);
  if (now >= callPlanEndsAt(facts.receivedAtMs)) return done("expired", "Follow-up finished");
  const nextCall = { number: nextNumber, dueAtMs };
  if (dueAtMs <= now) {
    return nextNumber === 1
      ? actNow("new_not_called", "New — not called yet", dueAtMs, nextCall)
      : actNow("call_due", `${ORDINAL[nextNumber]} call due`, dueAtMs, nextCall);
  }
  return followUp(`${ORDINAL[nextNumber]} call ${formatDue(dueAtMs, now)}`, nextCall);
}

/** Sort order inside "Act now": replies and missed calls first, then oldest waiting first. */
export function actNowRank(state: LeadBoardState): number {
  switch (state.actNowReason) {
    case "replied": return 0;
    case "missed_call": return 1;
    case "callback_due": return 2;
    case "new_not_called": return 3;
    case "call_due": return 4;
    default: return 9;
  }
}
