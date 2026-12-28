/**
 * Follow-ups for EXISTING customers who asked to book (owner-approved 2026-12-27, after a customer thread): the same
 * follow-ups in conversations as for leads (conversationFollowUps.ts: timing, 9 AM–8 PM, one a day, 6 in 30 days, stops,
 * the same AI writer), for a customer texting the main line when all three are true:
 *   1. In the current exchange (their texts in the 2 days before our reply) they asked to book or reschedule a cleaning.
 *   2. Our last text is waiting on them: it asks them something or gives them a link to finish. A closing line
 *      ("Have a nice day!", "You're all set", "See you Tuesday") never is.
 *   3. Nothing was booked after they asked (checked by the job), and the AI writer still reads the conversation first and
 *      stops when it is finished.
 * After the last follow-up, if they still haven't answered a day later, a "Waiting on customer" card goes on the board
 * (customerWaitingCard.ts). Own switch (Off / Preview / On), Off by default.
 *
 * Pure functions only: no database, nothing is sent here.
 */
import { isAcknowledgment, isRealCustomerMessage, NUDGE_STEPS, type NudgeRow, type NudgeStage } from "./conversationFollowUps";
import type { ThreadMessage } from "./conversationThread";

const HOUR = 3_600_000, DAY = 24 * HOUR;

/** lead_followup_texts.variant for customer follow-ups (VARCHAR(8)), so the log can tell them from lead follow-ups. */
export const CUSTOMER_STAGE_CODE: Record<NudgeStage, string> = { before_price: "cbefore", after_price: "cprice", after_link: "clink" };
/** lead_followup_texts.step for the "Waiting on customer" card: one per silence (the table's unique key). */
export const WAITING_CARD_STEP = "cw";
/** The card goes up this long after the last follow-up if the customer still hasn't answered. */
export const WAITING_CARD_AFTER_MS = DAY;
/** Their texts this long before our reply count as the same exchange (for the booking request). */
export const REQUEST_WINDOW_MS = 2 * DAY;

/** "Can I schedule a cleaning?", "I'd like to book", "Can we move Friday?", "do you have availability", "we need a deep clean". */
const BOOKING_REQUEST = new RegExp([
  "\\b(book|booking|booked|schedul\\w*|reschedul\\w*|appointments?|availab\\w*|openings?|open slots?)\\b",
  "\\b(need|want|like|get|have|set up|setup)\\s+(a|an|another|our|my|the)?\\s*(deep\\s+|move[- ]?out\\s+|move[- ]?in\\s+|regular\\s+|standard\\s+|monthly\\s+|weekly\\s+)?clean(ing)?\\b",
  "\\b(another|next|new)\\s+clean(ing)?\\b",
  "\\bcome\\s+(out|over|back|clean)\\b",
  "\\b(move|change|switch)\\s+(my|our|the|it|that)\\b.*\\b(day|date|time|cleaning|appointment)\\b",
].join("|"), "i");

/** Closing lines: the conversation is finished, nothing is waiting on the customer. */
const CLOSING = /\b(you'?re|you are|we'?re|it'?s|is)\s+(all set|booked|confirmed|scheduled)\b|\b(booking|appointment|cleaning) is (confirmed|booked|scheduled|set)\b|\bsee you\b|\bhave an? (great|nice|good|wonderful|lovely|amazing)\b|\benjoy (your|the)\b|\bthanks? (again )?for (choosing|booking)\b/i;
const LINK = /https?:\/\/|\/(book|pay)\/[A-Za-z0-9_-]{4,}/i;

export function isBookingRequest(text: unknown): boolean {
  return typeof text === "string" && BOOKING_REQUEST.test(text);
}

/** Our text waits on the customer: it asks them something or gives them a link, and it is not a closing line. */
export function isWaitingOnCustomer(text: unknown): boolean {
  if (typeof text !== "string" || !text.trim()) return false;
  if (CLOSING.test(text)) return false;
  return text.includes("?") || text.includes("¿") || LINK.test(text);
}

export type CustomerSilence =
  | { anchorMs: number; requestAtMs: number; reason?: undefined }
  | { anchorMs: null; requestAtMs?: undefined; reason: "no_customer_message" | "waiting_on_us" | "not_booking_request" | "not_waiting_on_customer" };

/**
 * The silence for an existing customer: our first text after their last real message (a simple "ok"/"thanks" doesn't
 * count, as for leads). Only when that exchange was a booking request and our latest text waits on them.
 * requestAtMs = their first booking-request text in the exchange (a booking made after it stops the follow-ups).
 * `started`: silences that already have follow-up rows. Our own follow-ups are then our latest texts, so from there on
 * only a closing line ("you're all set", "have a nice day") ends it, not a follow-up without a question mark.
 */
export function customerBookingSilence(messages: ThreadMessage[], started: ReadonlySet<number> = new Set()): CustomerSilence {
  const sorted = [...messages].sort((a, b) => a.atMs - b.atMs);
  const real = sorted.filter(isRealCustomerMessage);
  const lastReal = [...real].reverse().find(m => !isAcknowledgment(m.text));
  if (!lastReal) return { anchorMs: null, reason: "no_customer_message" };
  const anchor = sorted.find(m => m.from === "us" && m.atMs > lastReal.atMs);
  if (!anchor) return { anchorMs: null, reason: "waiting_on_us" };
  const request = real.find(m => m.atMs <= anchor.atMs && m.atMs >= anchor.atMs - REQUEST_WINDOW_MS && isBookingRequest(m.text));
  if (!request) return { anchorMs: null, reason: "not_booking_request" };
  const lastOurs = [...sorted].reverse().find(m => m.from === "us")!;
  const waiting = started.has(anchor.atMs) ? !CLOSING.test(lastOurs.text) : isWaitingOnCustomer(lastOurs.text);
  if (!waiting) return { anchorMs: null, reason: "not_waiting_on_customer" };
  return { anchorMs: anchor.atMs, requestAtMs: request.atMs };
}

/**
 * Whether the "Waiting on customer" card is due for this silence: all three follow-ups were dealt with (at least one went
 * out, or was previewed), none ended it (handed to staff or "won't help"), no card yet, and a day has passed since the
 * last one. The caller only asks while the silence is unchanged (no reply, not booked, not opted out).
 */
export function waitingCardDue(rows: NudgeRow[], anchorMs: number, now: number): boolean {
  const silence = rows.filter(row => row.planStartMs === anchorMs);
  if (silence.some(row => row.step === WAITING_CARD_STEP)) return false;
  const steps = silence.filter(row => (NUDGE_STEPS as readonly string[]).includes(row.step));
  if (!NUDGE_STEPS.every(step => steps.some(row => row.step === step))) return false;
  if (steps.some(row => ["staff", "stopped", "preview_staff", "preview_stop", "sending"].includes(row.status))) return false;
  if (!steps.some(row => ["sent", "preview", "held"].includes(row.status))) return false;
  return now - Math.max(...steps.map(row => row.at)) >= WAITING_CARD_AFTER_MS;
}

/** "Sat 12/27" in New York time, for the card. */
export function cardDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "numeric", day: "numeric" }).replace(",", "");
}

/** The card's text (shown in the board card: title line, detail lines, our last text quoted). */
export function waitingCardBody(input: { name: string | null; phone: string; requestAtMs: number; followUpsSent: number; lastText: string | null; staffReason: string | null }): string {
  const who = input.name?.trim() || `…${input.phone.slice(-4)}`;
  const lines = [`⏳ Waiting on customer — ${who}`, `Asked to book on ${cardDay(input.requestAtMs)}.`];
  if (input.staffReason) lines.push(`Needs a person: ${input.staffReason}`);
  else lines.push(`No reply to ${input.followUpsSent === 1 ? "our follow-up" : `${input.followUpsSent} follow-ups`}. Please call or text them, or mark this done.`);
  if (input.lastText) lines.push(`"${input.lastText.replace(/\s+/g, " ").trim().slice(0, 300)}"`);
  return lines.join("\n");
}
