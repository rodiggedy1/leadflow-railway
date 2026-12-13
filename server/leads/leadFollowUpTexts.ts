/**
 * Leads Phase B1 (owner-approved 2026-12-13): the rules for the automatic follow-up texts to a new lead.
 *
 * Four texts, signed Madison, wording approved by the owner (exact text in `followUpTextBody`):
 *   t1    – a few minutes after our first call to the lead went unanswered (only then: it says "just tried calling")
 *   t2    – day 1, 10:30 AM (after call 3)
 *   offer – day 2 or day 5 at 11:00 AM (half the leads each, by phone number), $20 off / $30 off recurring
 *   last  – day 7, 10:30 AM (after call 5)
 * Only Monday–Saturday 8 AM–7 PM Eastern, at most one automatic text per lead per day, never within 3 hours of any other
 * text we sent the lead. The whole plan stops when the lead is booked, lost, opted out, talked with us, replied (by text
 * or by calling us) or asked for a callback.
 *
 * Pure functions only: no database, nothing is sent here.
 */
import {
  attemptTalked,
  callPlanEndsAt,
  easternToMs,
  easternWallTime,
  isOfficeOpen,
  nextOfficeTime,
  type LeadCallAttempt,
} from "./leadFollowUpRules";

export type FollowUpStep = "t1" | "t2" | "offer" | "last";
export const FOLLOW_UP_STEPS: readonly FollowUpStep[] = ["t1", "t2", "offer", "last"];
export type OfferVariant = "day2" | "day5";
export type FollowUpTextMode = "off" | "preview" | "on";
/** Every row status. Any row ends that step for the lead: nothing is ever retried, so a text can never go twice. */
export type FollowUpTextStatus = "sending" | "sent" | "failed" | "preview" | "held" | "skipped";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const T1_AFTER_UNANSWERED_CALL_MS = 5 * MINUTE;
/** No automatic text within this long after any text we (staff, Instinct or these texts) sent the lead. */
export const RECENT_TEXT_GAP_MS = 3 * HOUR;
/** "Morning …" is only sent before noon. */
const T2_LAST_HOUR = 12;
export const OFFER_VALID_DAYS = 7;

/** Whole-message opt-out words (as carriers use them). "cancel" is left out on purpose: customers use it for cleanings. */
const OPT_OUT_PATTERN = /^\s*(stop|stop all|stopall|unsubscribe|opt[\s-]?out|remove me|end texts|stop texting( me)?)[\s.!]*$/i;
export function isOptOutText(text: unknown): boolean {
  return typeof text === "string" && OPT_OUT_PATTERN.test(text);
}

/**
 * True only for a real US phone number: digits with ordinary separators (+ - . ( ) spaces), 10 digits or 11 starting
 * with 1. Lead "phones" such as Bark's "bark-sms-1796648284946" (an ID, not a number) are never texted.
 */
export function isTextableLeadPhone(phone: unknown): boolean {
  if (typeof phone !== "string" || !/^[\d\s+().-]+$/.test(phone.trim())) return false;
  const digits = phone.replace(/\D/g, "");
  return digits.length === 10 || (digits.length === 11 && digits.startsWith("1"));
}

/** Half the leads get the offer on day 2, half on day 5 (by the last digit of the phone number). */
export function offerVariant(phoneKey: string): OfferVariant {
  const last = Number(phoneKey.slice(-1));
  return Number.isFinite(last) && last % 2 === 0 ? "day2" : "day5";
}

/** Eastern wall time `hour:minute` on the calendar day `dayOffset` days after the day containing `ms`. */
export function easternDayAt(ms: number, dayOffset: number, hour: number, minute = 0): number {
  const wall = easternWallTime(ms);
  const date = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + dayOffset, 12));
  return easternToMs(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute);
}

/** When a step is planned (inside office hours), or null for t1 while no call to the lead has gone unanswered yet. */
export function stepPlannedAt(step: FollowUpStep, planStartMs: number, variant: OfferVariant, firstUnansweredCallAtMs: number | null): number | null {
  switch (step) {
    case "t1": return firstUnansweredCallAtMs === null ? null : nextOfficeTime(firstUnansweredCallAtMs + T1_AFTER_UNANSWERED_CALL_MS);
    case "t2": return nextOfficeTime(easternDayAt(planStartMs, 1, 10, 30));
    case "offer": return nextOfficeTime(easternDayAt(planStartMs, variant === "day2" ? 2 : 5, 11, 0));
    case "last": return nextOfficeTime(easternDayAt(planStartMs, 7, 10, 30));
  }
}

/** After this a step that has not gone out is skipped: the next step is due, or the 7-day plan is over. */
export function stepWindowEndsAt(step: FollowUpStep, planStartMs: number, variant: OfferVariant): number {
  switch (step) {
    case "t1": return stepPlannedAt("t2", planStartMs, variant, null)!;
    case "t2": return stepPlannedAt("offer", planStartMs, variant, null)!;
    case "offer": return stepPlannedAt("last", planStartMs, variant, null)!;
    case "last": return callPlanEndsAt(planStartMs);
  }
}

// ─── Wording (owner-approved 2026-12-13; do not change without approval) ─────────

const NAME_STOP_WORDS = new Set(["unknown", "customer", "lead", "client", "thumbtack", "bark", "yelp", "new", "test", "n/a", "na", "none", "caller", "wireless"]);

/** "sarah j." → "Sarah"; null when the name is missing or does not look like a first name. */
export function leadFirstName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const first = name.trim().split(/\s+/)[0] ?? "";
  if (!/^[A-Za-z][A-Za-z'-]{1,19}$/.test(first) || NAME_STOP_WORDS.has(first.toLowerCase())) return null;
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

/** "Deep Cleaning" → "deep cleaning", "Move-out" → "move-out cleaning", nothing → "cleaning". */
export function serviceWords(serviceType: unknown): string {
  if (typeof serviceType !== "string") return "cleaning";
  const words = serviceType.replace(/[^A-Za-z0-9 &/'-]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (!words || words.length > 40) return "cleaning";
  return /clean/.test(words) ? words : `${words} cleaning`;
}

export function followUpTextBody(step: FollowUpStep, input: { firstName: string | null; service: string }): string {
  const name = input.firstName;
  switch (step) {
    case "t1": return `${name ? `Hi ${name}!` : "Hi!"} 👋 Madison from Maids in Black. Just tried calling about your ${input.service} quote. Is there a good time to chat, or should I text you times and pricing here? Reply STOP to opt out.`;
    case "t2": return `${name ? `Morning ${name}!` : "Morning!"} Madison again. We still have a few openings this week for your ${input.service}. Our whole team is background checked and insured. Want me to grab one for you?`;
    case "offer": return `${name ? `Hi ${name},` : "Hi there,"} quick one: book your first cleaning this week and I'll take $20 off. If you go weekly or every 2 weeks, it's $30 off. Want me to check times?`;
    case "last": return `${name ? `Hi ${name},` : "Hi there,"} I'll stop following up so I don't crowd your phone. If you still want help with the cleaning, just reply here anytime and I'll check the schedule for you 😊`;
  }
}

export const STEP_LABEL: Record<FollowUpStep, string> = { t1: "Text 1", t2: "Text 2", offer: "Offer text", last: "Last text" };

// ─── The decision for one lead ────────────────────────────────────────────────

export interface ConversationMessage { from: "customer" | "us"; atMs: number; text: string }

export interface LeadTextFacts {
  phoneKey: string;
  planStartMs: number;
  /** Steps that already have a row (any status). */
  doneSteps: ReadonlySet<FollowUpStep>;
  attempts: LeadCallAttempt[];
  isBooked: boolean;
  isLost: boolean;
  optedOut: boolean;
  /** Every message with this phone, from all of its conversations. */
  messages: ConversationMessage[];
  /** Latest automatic text to this phone (sent, previewed or held), any plan. */
  lastAutoTextAtMs: number | null;
}

export type TextDecision =
  | { step: FollowUpStep; action: "send"; dueAtMs: number }
  | { step: FollowUpStep; action: "skip"; reason: string; dueAtMs: number | null }
  | { step: FollowUpStep | null; action: "wait"; reason: string };

/** The next step for the lead with no row yet. */
export function nextStep(doneSteps: ReadonlySet<FollowUpStep>): FollowUpStep | null {
  return FOLLOW_UP_STEPS.find(step => !doneSteps.has(step)) ?? null;
}

function sameEasternDay(a: number, b: number): boolean {
  const x = easternWallTime(a), y = easternWallTime(b);
  return x.year === y.year && x.month === y.month && x.day === y.day;
}

/** Why the whole plan is over for this lead, or null. */
export function stopReason(facts: LeadTextFacts, now: number): string | null {
  if (facts.isBooked) return "booked";
  if (facts.optedOut || facts.messages.some(message => message.from === "customer" && isOptOutText(message.text))) return "opted_out";
  if (facts.isLost || facts.attempts.some(attempt => attempt.result === "not_interested")) return "not_interested";
  if (facts.attempts.some(attempt => attemptTalked(attempt, now))) return "talked";
  if (facts.attempts.some(attempt => attempt.callbackAtMs !== null)) return "callback_set";
  const since = facts.planStartMs - MINUTE;
  const firstOutgoingCall = facts.attempts.filter(a => a.direction === "outgoing" && a.startedAtMs >= since).map(a => a.startedAtMs).sort((a, b) => a - b)[0];
  const firstOurText = facts.messages.filter(m => m.from === "us" && m.atMs >= since).map(m => m.atMs).sort((a, b) => a - b)[0];
  const firstContact = Math.min(firstOutgoingCall ?? Infinity, firstOurText ?? Infinity);
  if (Number.isFinite(firstContact)) {
    if (facts.messages.some(m => m.from === "customer" && m.atMs > firstContact)) return "replied";
    if (facts.attempts.some(a => a.direction === "incoming" && a.startedAtMs > firstContact)) return "called_us";
  }
  return null;
}

export function decideFollowUpText(facts: LeadTextFacts, now: number): TextDecision {
  const step = nextStep(facts.doneSteps);
  if (!step) return { step: null, action: "wait", reason: "finished" };
  const variant = offerVariant(facts.phoneKey);
  const since = facts.planStartMs - MINUTE;
  const firstUnanswered = facts.attempts
    .filter(a => a.direction === "outgoing" && a.startedAtMs >= since && !attemptTalked(a, now) && a.outcome !== "pending" && a.outcome !== "office_missed")
    .map(a => a.startedAtMs).sort((a, b) => a - b)[0] ?? null;
  const plannedAt = stepPlannedAt(step, facts.planStartMs, variant, firstUnanswered);
  const windowEnd = stepWindowEndsAt(step, facts.planStartMs, variant);
  if (plannedAt === null) {
    return now >= windowEnd ? { step, action: "skip", reason: "no_unanswered_call", dueAtMs: null } : { step, action: "wait", reason: "waiting_for_first_call" };
  }
  if (now < plannedAt) return { step, action: "wait", reason: "not_due" };
  if (now >= windowEnd) return { step, action: "skip", reason: "too_late", dueAtMs: plannedAt };
  const stopped = stopReason(facts, now);
  if (stopped) return { step, action: "skip", reason: stopped, dueAtMs: plannedAt };
  if (!isOfficeOpen(now)) return { step, action: "wait", reason: "office_closed" };
  if (step === "t2" && easternWallTime(now).hour >= T2_LAST_HOUR) return { step, action: "wait", reason: "after_noon" };
  const lastOurText = Math.max(-Infinity, ...facts.messages.filter(m => m.from === "us").map(m => m.atMs));
  if (now - lastOurText < RECENT_TEXT_GAP_MS) return { step, action: "wait", reason: "recent_text" };
  if (facts.lastAutoTextAtMs !== null && sameEasternDay(facts.lastAutoTextAtMs, now)) return { step, action: "wait", reason: "one_per_day" };
  return { step, action: "send", dueAtMs: plannedAt };
}

/** Normalize a test-number list ("(215) 555-0101, 2155550102") to 10-digit keys. */
export function parseTestPhones(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return Array.from(new Set(value.split(/[,;\n]/).map(part => part.replace(/\D/g, "").slice(-10)).filter(digits => digits.length === 10))).slice(0, 20);
}

export function parseMode(value: unknown): FollowUpTextMode {
  return value === "preview" || value === "on" ? value : "off";
}
