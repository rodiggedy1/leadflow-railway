/**
 * Who an open card waits for, when the teammate checks back, and what a general "I handled it" may settle (owner-approved
 * 2026-12-30: "When waiting for a customer, set an appropriate follow-up based on the nature and urgency of the request. Do
 * not repeatedly contact customers unnecessarily." and "Never interpret a general \"I handled it\" as authorization to settle
 * an outstanding financial decision."). Decided in code, whatever the AI says; the AI judges everything else as before.
 * Pure functions only.
 */
import { easternToMs, easternWallTime } from "../leads/leadFollowUpRules";
import type { ThreadMessage } from "../leads/conversationThread";
import { DAY_MS, isAiRow, objectOf, type CardThreadRow, type LookHistory } from "./cardNews";

const HOUR_MS = 3_600_000;

// ── Money ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Ordinary work that only sounds like money. */
const NOT_A_DECISION = /\b(?:credit|debit|gift) cards?\b|\bpayment (?:link|page|method)s?\b|\bcard (?:link|on file)\b/gi;
const MONEY = /\b(?:refund|credit|discount|(?:over)?charg|waive|waiv|compensat|reimburs|invoic|payout|payroll)\w*|\b(?:fees?|payments?|pay|paid|unpaid|billed|billing|deposits?|tips?|damages?|comped|money back|price (?:change|match|adjustment))\b/i;
const AMOUNT = /\$\s?\d/;
/** Is this step an outstanding money decision? */
export const isMoneyStep = (title: string): boolean => { const text = title.replace(NOT_A_DECISION, " "); return MONEY.test(text) || AMOUNT.test(text); };
/** The same for a card without steps, by its text, where a price alone (a cleaning's) says nothing. */
export const isMoneyText = (text: string): boolean => /\b(?:refund|overcharg|waive|waiv|compensat|reimburs|damage)\w*|\bcharged (?:twice|wrong)|\b(?:late|cancellation) fee\b/i.test(text);

const NOT_YET = /\b(?:should|shall|will|might|maybe|if|need(?:s)? to|has to|have to|going to|gonna|later|tomorrow|pending|waiting|whether|look(?:ing)? into|not sure|ask(?:ing)?|check(?:ing)? (?:on|with|if))\b|\b\w+(?:'|’)ll\b/i;
const sentences = (text: string) => text.replace(/([.!?])\s+/g, "$1\n").split("\n").map((part) => part.trim()).filter(Boolean);
const DECIDED = new RegExp([
  "\\b(?:refunded|credited|waived?|comped|reimbursed|compensated|invoiced|discounted|paid)\\b",
  "\\b(?:no|without|not|never|(?:do|did|wo)(?:n['’]?t| not)) (?:an? |any |the )?(?:late |cancellation )?(?:fees?|charg\\w+|refund\\w*|credit\\w*|discount|compensation)\\b",
  "\\b(?:charged?|refund|credit|billed?|reimburse|waive|keep) (?:her|him|them|it|the|this|that|for|\\$)",
  "^(?:yes|yep|ok|okay|sure|please|go ahead|approved)?[,.! ]*(?:please |and )?(?:charge|refund|credit|waive|bill)\\b",
  "\\b(?:refund|credit|payment|invoice|fee|charge|discount|deposit|compensation|money) (?:is |was |has been |went |already |all )*(?:sent|issued|done|processed|applied|given|collected|received|through|removed|cancel+ed|approved|settled|fine|stands)\\b",
  "\\bnothing (?:is )?ow(?:ed|ing)\\b", "\\$\\s?\\d[\\d.,]* (?:refund|credit|back|off|sent|given|applied)\\b"].join("|"), "i");
/** What the customer wants or says, or what hasn't happened, is not a decision. */
const UNDECIDED = new RegExp("\\b(?:wants?|asked|asks|requested|requests|demands?|says?|said|claims?|complain\\w*|(?:has|have|is|was|had)(?:n['’]?t| not)|(?:was|were|got|been) (?:over)?charged|not (?:yet |been )*(?:refunded|credited|paid|waived|reimbursed|invoiced))\\b", "i");
/** Did this person say what was decided about the money? "I refunded her", "no fee this time", "charge her": yes. "I handled
 * it", "did you refund her?", "I'll refund her tomorrow", "she wants a refund": no. */
export const saysMoneyDecision = (text: string): boolean => sentences(text).some((part) => !part.endsWith("?") && !NOT_YET.test(part) && !UNDECIDED.test(part) && DECIDED.test(part));
/** A plain answer to a question about the money ("yes", "it's settled"), not another question or a plan. */
export const answersPlainly = (text: string): boolean => Boolean(text.trim()) && !/\?/.test(text) && !NOT_YET.test(text);

export const MONEY_QUESTION = "What was decided: charged, refunded, credited, waived, or nothing owed?";

// ── Waiting ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const WAITING_FOR = ["customer", "approval", "staff", "date"] as const;
export type WaitingFor = (typeof WAITING_FOR)[number];
export const readWaitingFor = (value: unknown): WaitingFor | null => (WAITING_FOR as readonly unknown[]).includes(value) ? value as WaitingFor : null;

const OPEN_HOUR = 8, CLOSE_HOUR = 20;
function morning(ms: number, days: number): number {
  const wall = easternWallTime(ms), day = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + days, 12));
  return easternToMs(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), 9, 0);
}
/** The time itself during the day, else the next 9 AM (New York). */
function dayTime(ms: number): number {
  const { hour } = easternWallTime(ms);
  return hour >= OPEN_HOUR && hour < CLOSE_HOUR ? ms : morning(ms, hour < OPEN_HOUR ? 0 : 1);
}

/** After this many checks in a row with nothing new, at least this long until the next one. The checks never stop. */
export const CHECK_GAPS_MS: readonly number[] = [0, 0, 0, 2 * HOUR_MS, DAY_MS, 3 * DAY_MS, 7 * DAY_MS];
export const checkGap = (quiet: number) => CHECK_GAPS_MS[Math.min(Math.max(0, quiet), CHECK_GAPS_MS.length - 1)]!;

/** When to see whether the customer answered: the time the teammate chose, else by how soon their next cleaning is. */
export function customerCheckAt(input: { now: number; nextCleaning: number | null; chosen?: number | null; quiet: number }): number {
  const { now, chosen } = input, gap = now + checkGap(input.quiet);
  if (chosen && chosen > now) return chosen >= gap ? chosen : dayTime(gap);
  const left = input.nextCleaning && input.nextCleaning > now ? input.nextCleaning - now : null;
  if (left !== null && left < DAY_MS) {
    const soon = Math.max(now + Math.min(3 * HOUR_MS, left / 2), gap), day = dayTime(soon);
    // Not after the cleaning only because it's evening: they ask a coworker then, not the customer.
    return day < input.nextCleaning! ? day : soon;
  }
  const at = left === null || left >= 14 * DAY_MS ? now + 3 * DAY_MS : left < 3 * DAY_MS ? morning(now, 1) : now + 2 * DAY_MS;
  return dayTime(Math.max(at, gap));
}

/** Checks in a row that found nothing new: their own reminders on this card since a customer or a person here did something. */
export function quietChecks(rows: readonly CardThreadRow[], history: LookHistory): number {
  const people = rows.filter((row) => row.authorRole !== "system" && !isAiRow(row) && row.body.trim()).map((row) => row.at);
  const outside = Math.max(0, history.newsAt ?? 0, ...people);
  return rows.filter((row) => isAiRow(row) && row.at > outside && objectOf(row.metadata).agentFollowThrough?.look?.reminder === true).length;
}

/** Our texts since the customer last wrote. */
export function unansweredTexts(messages: readonly ThreadMessage[]): { count: number; lastAt: number | null } {
  const theirs = messages.map((message) => message.from).lastIndexOf("customer"), ours = messages.slice(theirs + 1).filter((message) => message.from === "us");
  return { count: ours.length, lastAt: ours.at(-1)?.atMs ?? null };
}

/** What the teammate reads when that check comes up. `sent`: our texts the customer hasn't answered. */
export function customerCheckNote(sent: { count: number; when: string | null } | null): string {
  return [
    "This card waits for the customer. First see whether they answered anywhere: their texts, emails, calls, the portal, their bookings. If they did, take it from there.",
    ...(sent?.count ? [`LeadFlow counted ${sent.count} text${sent.count === 1 ? "" : "s"} from us since they last wrote${sent.when ? ` (the last one ${sent.when})` : ""}.`] : []),
    sent && sent.count >= 2 ? "Don't propose another text: they already got more than one. Tag a person and ask whether to call them or close this, and finish with waiting_for staff."
      : "No answer: is one still needed? If not, finish the card. If it is, write one short, friendly follow-up for a person's OK, only when it helps the customer, and never a second one: after that, ask a person whether to call them or close this.",
  ].join(" ");
}
