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

// Money steps and decisions: ../../shared/cardMoney (the card on the screen goes by the same rule).
export * from "../../shared/cardMoney";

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

/** A teammate's own reminders on a card: after this many checks in a row with nothing new, at least this long until the next one. */
export const CHECK_GAPS_MS: readonly number[] = [0, 0, 0, 2 * HOUR_MS, DAY_MS, 3 * DAY_MS, 7 * DAY_MS];
export const checkGap = (quiet: number) => CHECK_GAPS_MS[Math.min(Math.max(0, quiet), CHECK_GAPS_MS.length - 1)]!;

/** LeadFlow's own checks on a customer's answer (owner-approved 2027-01-01: "Three consecutive quiet checks before stopping"):
 * the first as before, the second at least 3 days later, the third at least 7 days later, then no more. Only a change that
 * mattered to the open work starts the count again (./cardFollowUp: a look that posted, or a person writing on the card). */
export const MAX_QUIET_CHECKS = 3;
export const CUSTOMER_CHECK_GAPS_MS: readonly number[] = [0, 3 * DAY_MS, 7 * DAY_MS];
const customerCheckGap = (quiet: number) => CUSTOMER_CHECK_GAPS_MS[Math.min(Math.max(0, quiet), CUSTOMER_CHECK_GAPS_MS.length - 1)]!;

/** The latest a check about an appointment still helps (owner-approved 2027-01-01: "All appointment-related reminders must
 * occur early enough to be useful before the appointment"): three hours before it starts; for a start before 11 AM, 5 PM the
 * day before (nobody can be reached in time early in the morning). */
export function latestUsefulCheck(start: number): number {
  const before = start - 3 * HOUR_MS;
  if (easternWallTime(before).hour >= OPEN_HOUR) return before;
  const wall = easternWallTime(start), day = new Date(Date.UTC(wall.year, wall.month - 1, wall.day - 1, 12));
  return easternToMs(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), 17, 0);
}
/** A check time moved up so it lands before the appointment while it still helps. Without an appointment still ahead: as given. */
export function beforeAppointment(at: number, now: number, appointment: number | null | undefined): number {
  if (!appointment || appointment <= now) return at;
  const latest = latestUsefulCheck(appointment);
  if (latest > now) return Math.min(at, latest);
  // Too late for that: soon, during the day if that is still before it.
  const soon = now + Math.min(3 * HOUR_MS, (appointment - now) / 2), day = dayTime(soon);
  return Math.min(at, day < appointment ? day : soon);
}

/** When to see whether the customer answered: the time the teammate chose, else by how soon their next cleaning is. With the
 * card's own appointment (owner-approved 2027-01-01), it is the one that counts, and the check always lands before it. */
export function customerCheckAt(input: { now: number; nextCleaning: number | null; chosen?: number | null; quiet: number; appointment?: number | null }): number {
  const appointment = input.appointment && input.appointment > input.now ? input.appointment : null;
  if (!appointment) return checkAtByCleaning(input);
  return beforeAppointment(checkAtByCleaning({ ...input, nextCleaning: appointment }), input.now, appointment);
}
/** Two reminders check the same thing: the same words, whatever the letter case, punctuation and spacing. */
const NOT_A_WORD = new RegExp("[^\\p{L}\\p{N}]+", "gu");
const purposeOf = (check: string) => check.toLowerCase().replace(NOT_A_WORD, " ").trim();
export const samePurpose = (a: string, b: string) => Boolean(purposeOf(a)) && purposeOf(a) === purposeOf(b);

/** The next check on the customer's answer, or null: three in a row found nothing new. Then one last check still comes while
 * it can help before the card's appointment ("Appointment-related checks must remain relevant to the appointment"). */
export function nextCustomerCheckAt(input: { now: number; nextCleaning: number | null; chosen?: number | null; quiet: number; appointment?: number | null }): number | null {
  if (input.quiet < MAX_QUIET_CHECKS) return customerCheckAt(input);
  const appointment = input.appointment && input.appointment > input.now ? input.appointment : null;
  if (!appointment) return null;
  const latest = latestUsefulCheck(appointment);
  return latest > input.now ? latest : null;
}
function checkAtByCleaning(input: { now: number; nextCleaning: number | null; chosen?: number | null; quiet: number }): number {
  const { now, chosen } = input, gap = now + customerCheckGap(input.quiet);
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

/** Checks in a row that found nothing new: their own reminders on this card since something changed the open work (a person
 * here wrote, or a look about news posted: ./cardFollowUp newsAt). The checks that posted nothing are noted as quietChecks. */
export function quietChecks(rows: readonly CardThreadRow[], history: LookHistory): number {
  const people = rows.filter((row) => row.authorRole !== "system" && !isAiRow(row) && row.body.trim()).map((row) => row.at);
  const outside = Math.max(0, history.newsAt ?? 0, ...people);
  const posted = rows.filter((row) => isAiRow(row) && row.at > outside && objectOf(row.metadata).agentFollowThrough?.look?.reminder === true).length;
  const silent = rows.flatMap((row) => { const at = objectOf(row.metadata).quietChecks; return Array.isArray(at) ? at.filter((ms) => typeof ms === "number" && ms > outside) : []; }).length;
  return posted + silent;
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

/** AI cost Phase 4 (owner-approved 2027-01-01: "Where code can conclusively determine that nothing needs doing, do not call
 * either Haiku or Sonnet"): a reminder comes up again with the same check on the same card, and this teammate already did
 * that very check here within SAME_CHECK_MS with nobody writing on the card since (a customer is checked apart, by the caller).
 * Nothing has changed, so the answer would be the same. Returns when that check was done (null: look as usual). A reminder a
 * person asked for is always looked at (the caller). */
export const SAME_CHECK_MS = 30 * 60_000;
export function sameCheckJustDone(rows: readonly CardThreadRow[], teammate: string, check: string, now: number): number | null {
  const wanted = check.trim();
  if (!wanted) return null;
  const last = rows.slice().reverse().find((row) => {
    if (row.authorName !== teammate || !isAiRow(row)) return false;
    const look = objectOf(row.metadata).agentFollowThrough?.look;
    return look?.reminder === true && typeof look.check === "string" && look.check.trim() === wanted;
  });
  if (!last || last.at > now || now - last.at > SAME_CHECK_MS) return null;
  if (objectOf(last.metadata).agentFollowThrough?.state === "failed") return null;
  // A person (or the customer, in the card's thread) wrote on the card since: that is news.
  return rows.some((row) => row.at > last.at && row.authorRole !== "system" && !isAiRow(row) && row.body.trim()) ? null : last.at;
}
