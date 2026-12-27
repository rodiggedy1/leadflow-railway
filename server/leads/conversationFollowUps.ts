/**
 * Follow-ups in conversations (owner-approved 2026-12-13, "Option 2" with the owner's adjustments): the RULES for when the
 * AI may write a follow-up to a lead who was talking with us and went quiet. The AI writes each text from the conversation
 * (conversationFollowUpWriter.ts); the job (conversationFollowUpJob.ts) claims, guards and sends it.
 *
 *  - Only a new-lead conversation in which the customer really texted us back (Thumbtack's automatic "accept the lead"
 *    notice does not count) and our text is the last one. The B1 automatic texts cover leads who never replied; they stop
 *    for good at the first reply, and these follow-ups only start after one, so the two never overlap.
 *  - A "silence" starts with our first text after the customer's last real message. A simple acknowledgment ("ok",
 *    "thanks", 👍) is not a real message: it never starts a new set of follow-ups.
 *  - At most 3 follow-ups per silence, timed by where the conversation stopped (the first day of the silence is day 1):
 *      before a price:        1 hour, next morning, day 3
 *      after a price:         2 hours, next morning, day 5
 *      after a booking link:  1 hour, next morning, day 3
 *    Seven days a week, 9 AM–8 PM Eastern only. At most one automatic text a day to a phone (these and the B1 texts
 *    together), never more than 6 in 30 days, and never within an hour of any other text we sent.
 *  - Never for silences that started before the switch was turned to Preview/On (no historical blast).
 *  - Stops: booked, opted out (or STOP), lost, Instinct paused (a staff text in the last 15 minutes or "Pause AI"), an open
 *    follow-up date set by staff or Instinct, or the AI deciding to hand the lead to staff or that a follow-up won't help.
 *  - "I'll reach out when I'm ready": no follow-up right away; if we still haven't heard from them after
 *    REACH_OUT_WAIT_MS, one light check-in (in place of the last follow-up). Owner: 2026-12-13.
 *
 * Pure functions only: no database, nothing is sent here.
 */
import { easternToMs, easternWallTime } from "./leadFollowUpRules";
import { easternDayAt, isOptOutText } from "./leadFollowUpTexts";
import { isThumbtackRelayNotice, type ThreadMessage } from "./conversationThread";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

export type NudgeStep = "c1" | "c2" | "c3";
export const NUDGE_STEPS: readonly NudgeStep[] = ["c1", "c2", "c3"];
export const NUDGE_STEP_LABEL: Record<NudgeStep, string> = { c1: "Follow-up 1", c2: "Follow-up 2", c3: "Follow-up 3" };
export type NudgeStage = "before_price" | "after_price" | "after_link";
export const NUDGE_STAGE_LABEL: Record<NudgeStage, string> = { before_price: "before a price", after_price: "after a price", after_link: "after a booking link" };

/** Emoji (and their joiners) – built with the constructor because the project targets ES5 for regex literals. */
const EMOJI_PARTS = new RegExp("[\\p{Extended_Pictographic}\\u200d\\ufe0f]", "gu");

/** Row statuses in lead_followup_texts for these steps (B1 statuses plus "staff" = handed to staff with a follow-up task,
 *  "stopped" = the AI decided a follow-up won't help, "waiting" = the customer will reach out: one check-in later). */
export type NudgeStatus = "sending" | "sent" | "failed" | "preview" | "held" | "skipped" | "staff" | "stopped" | "waiting" | "preview_staff" | "preview_stop" | "preview_wait"
  /** The "Waiting on customer" card for an existing customer (step "cw"): posted, or would be in Preview. */
  | "card" | "preview_card";
/** Reasons that end the whole silence (no later follow-up in it). */
export const ENDING_REASONS: ReadonlySet<string> = new Set(["needs_staff", "not_needed"]);
/** The customer said they'll reach out when ready: one light check-in if we haven't heard from them after this long. */
export const REACH_OUT_WAIT_MS = 5 * DAY;
/** Rows that count as an automatic text to the phone (for one-a-day and the 30-day cap), B1 rows included. */
export const COUNTED_STATUSES: ReadonlySet<string> = new Set(["sending", "sent", "preview", "held"]);

export const SEND_WINDOW = { startHour: 9, endHour: 20 } as const;
export const FIRST_DELAY_MS: Record<NudgeStage, number> = { before_price: HOUR, after_price: 2 * HOUR, after_link: HOUR };
/** The day of the last follow-up, the silence's first day being day 1. */
export const LAST_DAY: Record<NudgeStage, number> = { before_price: 3, after_price: 5, after_link: 3 };
/** The first follow-up ("in an hour") is dropped if it can't go out within this long of the silence (e.g. late evening). */
export const FIRST_LATEST_MS = 6 * HOUR;
export const MIN_GAP_AFTER_OUR_TEXT_MS = HOUR;
export const MAX_PER_30_DAYS = 6;
/** Silences older than this are no longer followed up (the 5-day plan, or a check-in after "I'll reach out", plus margin). */
export const MAX_SILENCE_AGE_MS = 10 * DAY;

const LINK_PATTERN = /\/(book|pay)\/[A-Za-z0-9_-]{4,}/i;
const PRICE_PATTERN = /\$\s?\d/;

// ─── Small helpers ────────────────────────────────────────────────────────────

/** True between 9 AM and 8 PM Eastern, any day of the week. */
export function inSendWindow(ms: number): boolean {
  const hour = easternWallTime(ms).hour;
  return hour >= SEND_WINDOW.startHour && hour < SEND_WINDOW.endHour;
}

/** The first moment at or after `ms` inside the send window. */
export function nextSendTime(ms: number): number {
  if (inSendWindow(ms)) return ms;
  const wall = easternWallTime(ms);
  const today9 = easternToMs(wall.year, wall.month, wall.day, SEND_WINDOW.startHour, 0);
  return wall.hour < SEND_WINDOW.startHour ? today9 : easternDayAt(ms, 1, SEND_WINDOW.startHour, 0);
}

function sameEasternDay(a: number, b: number): boolean {
  const x = easternWallTime(a), y = easternWallTime(b);
  return x.year === y.year && x.month === y.month && x.day === y.day;
}

const ACK_WORDS = new Set([
  "ok", "okay", "k", "kk", "ok thanks", "okay thanks", "ok thank you", "okay thank you", "ok thx", "ok ty", "thanks", "thank you",
  "thank you so much", "thanks so much", "thanks a lot", "thank u", "thx", "ty", "tysm", "got it", "got it thanks", "gotcha", "noted",
  "got it thank you", "ok got it", "ok great", "okay great", "ok cool", "ok perfect", "ok sounds good", "ok will do",
  "sounds good", "sounds good thanks", "sounds good thank you", "cool", "great", "great thanks", "great thank you", "awesome", "perfect",
  "perfect thanks", "will do", "alright", "all right",
]);

/** A simple acknowledgment ("ok", "thanks!", "👍", "Got it, thank you") — not a real message for starting a new silence. */
export function isAcknowledgment(text: unknown): boolean {
  if (typeof text !== "string") return false;
  const words = text.toLowerCase().replace(EMOJI_PARTS, " ").replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return text.trim().length > 0 && text.trim().length <= 12; // emoji only
  return ACK_WORDS.has(words);
}

/** Customer messages that are really from the customer (not Thumbtack's notice). */
export function isRealCustomerMessage(message: ThreadMessage): boolean {
  return message.from === "customer" && !isThumbtackRelayNotice(message.text);
}

/** Where the conversation stopped: a booking link we sent, a price we sent, or neither. */
export function nudgeStage(messages: ThreadMessage[]): NudgeStage {
  const ours = messages.filter(m => m.from === "us");
  if (ours.some(m => LINK_PATTERN.test(m.text))) return "after_link";
  if (ours.some(m => PRICE_PATTERN.test(m.text))) return "after_price";
  return "before_price";
}

/** The silence: our first text after the customer's last real (non-acknowledgment) message. Null when the customer never
 *  replied to us (B1's job), or when the customer's real message is the last one (waiting on us, not a silence). */
export function silenceAnchor(messages: ThreadMessage[]): { anchorMs: number; reason?: undefined } | { anchorMs: null; reason: string } {
  const sorted = [...messages].sort((a, b) => a.atMs - b.atMs);
  const firstOurs = sorted.find(m => m.from === "us");
  if (!firstOurs) return { anchorMs: null, reason: "no_text_from_us" };
  const replies = sorted.filter(m => isRealCustomerMessage(m) && m.atMs > firstOurs.atMs);
  if (!replies.length) return { anchorMs: null, reason: "never_replied" };
  const lastReal = [...replies].reverse().find(m => !isAcknowledgment(m.text)) ?? replies[0];
  const anchor = sorted.find(m => m.from === "us" && m.atMs > lastReal.atMs);
  if (!anchor) return { anchorMs: null, reason: "waiting_on_us" };
  return { anchorMs: anchor.atMs };
}

/** When a step is planned, and until when it may still go out (after that it is skipped). */
export function stepTimes(step: NudgeStep, stage: NudgeStage, anchorMs: number): { plannedAt: number; windowEnd: number } {
  const c2 = nextSendTime(easternDayAt(anchorMs, 1, 10, 0));
  const c3 = nextSendTime(easternDayAt(anchorMs, LAST_DAY[stage] - 1, 11, 0));
  switch (step) {
    case "c1": return { plannedAt: nextSendTime(anchorMs + FIRST_DELAY_MS[stage]), windowEnd: Math.min(c2, anchorMs + FIRST_LATEST_MS) };
    case "c2": return { plannedAt: c2, windowEnd: c3 };
    case "c3": return { plannedAt: c3, windowEnd: c3 + DAY };
  }
}

// ─── The decision for one phone ───────────────────────────────────────────────

export interface NudgeRow { planStartMs: number; step: string; status: string; reason: string | null; at: number }

export interface NudgeFacts {
  /** All texts with the phone since the lead arrived (conversationThread.threadMessages). */
  messages: ThreadMessage[];
  isBooked: boolean;
  isLost: boolean;
  optedOut: boolean;
  /** Instinct is paused for this phone (staff texted in the last 15 minutes, or Pause AI). */
  paused: boolean;
  /** An open follow-up date (set by staff or Instinct) for this lead. */
  openFollowUp: boolean;
  /** Every lead_followup_texts row for the phone (B1 and these). */
  rows: NudgeRow[];
  /** When the switch was last turned to Preview or On. */
  sinceMs: number;
  /** Existing customers (customerBookingFollowUps.ts): the silence is worked out there (their booking request), and only
   *  our texts from this time on set where the conversation stopped. Leads leave both out. */
  anchorMs?: number;
  stageFromMs?: number;
}

export type NudgeDecision =
  | { action: "none"; reason: string }
  | { action: "wait"; reason: string; step: NudgeStep; anchorMs: number }
  | { action: "skip"; reason: string; step: NudgeStep; anchorMs: number; stage: NudgeStage; dueAtMs: number }
  | { action: "write"; step: NudgeStep; anchorMs: number; stage: NudgeStage; dueAtMs: number; checkIn: boolean };

export function decideNudge(facts: NudgeFacts, now: number): NudgeDecision {
  const messages = [...facts.messages].sort((a, b) => a.atMs - b.atMs);
  if (facts.isBooked) return { action: "none", reason: "booked" };
  if (facts.optedOut || messages.some(m => m.from === "customer" && isOptOutText(m.text))) return { action: "none", reason: "opted_out" };
  if (facts.isLost) return { action: "none", reason: "lost" };
  const silence = facts.anchorMs !== undefined ? { anchorMs: facts.anchorMs } : silenceAnchor(messages);
  if (silence.anchorMs === null) return { action: "none", reason: silence.reason };
  const anchorMs = silence.anchorMs;
  if (anchorMs < facts.sinceMs) return { action: "none", reason: "before_switch" };
  if (now - anchorMs > MAX_SILENCE_AGE_MS) return { action: "none", reason: "too_old" };

  const silenceRows = facts.rows.filter(row => row.planStartMs === anchorMs && (NUDGE_STEPS as readonly string[]).includes(row.step));
  if (silenceRows.some(row => row.reason !== null && ENDING_REASONS.has(row.reason))) return { action: "none", reason: "ended" };
  const done = new Set(silenceRows.map(row => row.step));
  // "I'll reach out when I'm ready": the next follow-up is a single check-in (the last step), not before the wait is over.
  const reachOut = silenceRows.find(row => row.reason === "customer_will_reach_out");
  const step = reachOut ? (done.has("c3") ? undefined : "c3" as const) : NUDGE_STEPS.find(s => !done.has(s));
  if (!step) return { action: "none", reason: "finished" };

  const stage = nudgeStage(facts.stageFromMs !== undefined ? messages.filter(m => m.atMs >= facts.stageFromMs!) : messages);
  const normal = stepTimes(step, stage, anchorMs);
  const plannedAt = reachOut ? nextSendTime(Math.max(normal.plannedAt, reachOut.at + REACH_OUT_WAIT_MS)) : normal.plannedAt;
  const windowEnd = reachOut ? plannedAt + DAY : normal.windowEnd;
  if (now < plannedAt) return { action: "wait", reason: "not_due", step, anchorMs };
  const skip = (reason: string): NudgeDecision => ({ action: "skip", reason, step, anchorMs, stage, dueAtMs: plannedAt });
  if (now >= windowEnd) return skip("too_late");
  if (facts.openFollowUp) return skip("follow_up_set");
  const counted = facts.rows.filter(row => COUNTED_STATUSES.has(row.status));
  if (counted.filter(row => row.at > now - 30 * DAY).length >= MAX_PER_30_DAYS) return skip("30_day_limit");
  if (facts.paused) return { action: "wait", reason: "paused", step, anchorMs };
  if (!inSendWindow(now)) return { action: "wait", reason: "quiet_hours", step, anchorMs };
  const lastOurs = Math.max(-Infinity, ...messages.filter(m => m.from === "us").map(m => m.atMs));
  if (now - lastOurs < MIN_GAP_AFTER_OUR_TEXT_MS) return { action: "wait", reason: "recent_text", step, anchorMs };
  if (counted.some(row => sameEasternDay(row.at, now))) return { action: "wait", reason: "one_per_day", step, anchorMs };
  return { action: "write", step, anchorMs, stage, dueAtMs: plannedAt, checkIn: !!reachOut };
}
