/**
 * Lead follow-ups (owner-approved 2026-12-13): Instinct's optional "leadFollowUp" note on a lead's text ("I have to check
 * with my husband" → follow up on a day). Pure: the instruction sentence and the independent check of the note. The note
 * never changes Instinct's reply, task, booking change or quote, and nothing is sent to the customer because of it.
 */
import { followUpDueAt } from "./leadFollowUpRules";

/** Given to Instinct only for leads (texts from numbers with no booking on record). */
export const SMS_LEAD_FOLLOW_UP_INSTRUCTIONS = `LEAD FOLLOW-UP (internal note for our team, never shown to the customer): when the CURRENT incomingMessage puts off the decision or asks us to come back later (for example "I have to check with my husband", "let me think about it", "I'll get back to you", "maybe next month", "call me Friday after 3"), set leadFollowUp to {"date":"YYYY-MM-DD" (the day they name, resolved from currentLocalDate, or "" if they name no day),"time":"HH:MM" (24-hour, only the time they name, otherwise ""),"reason":"a few words, e.g. checking with husband","evidenceQuote":"literal quote from CURRENT incomingMessage"}. LeadFlow shows our team a follow-up for that day (the next office day when no day is named); nothing is sent to the customer. leadFollowUp is null otherwise, including when they book, say no or simply ask a question. It never changes replyText, task, bookingAction or bookingQuote: write those exactly as you would without it.`;

export interface LeadFollowUpNote { date: string | null; time: string | null; reason: string | null; evidenceQuote: string }

const comparable = (value: string) => value.normalize("NFKC").replace(/[‘’]/g, "'").replace(/[“”]/g, "\"").replace(/\s+/g, " ").trim().toLowerCase();
const realDate = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]);
};
const clean = (value: unknown, max: number) => typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ").slice(0, max) : null;

/** The note when it is usable, or why it was left out. Never throws. */
export function validateLeadFollowUpNote(raw: unknown, incomingMessage: string): { note: LeadFollowUpNote | null; dropped: string | null } {
  try {
    if (raw === undefined || raw === null) return { note: null, dropped: null };
    if (typeof raw !== "object" || Array.isArray(raw)) return { note: null, dropped: "FOLLOW_UP_INVALID_SHAPE" };
    const value = raw as Record<string, unknown>;
    const evidenceQuote = clean(value.evidenceQuote, 500);
    if (!evidenceQuote || !comparable(incomingMessage).includes(comparable(evidenceQuote))) return { note: null, dropped: "FOLLOW_UP_EVIDENCE_NOT_CURRENT_INBOUND" };
    const date = typeof value.date === "string" && realDate(value.date.trim()) ? value.date.trim() : null;
    const time = typeof value.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.time.trim()) ? value.time.trim() : null;
    return { note: { date, time, reason: clean(value.reason, 120), evidenceQuote }, dropped: null };
  } catch {
    return { note: null, dropped: "FOLLOW_UP_VALIDATION_ERROR" };
  }
}

/** When the follow-up is due for a note on a message received at `receivedAtMs` (office hours, never in the past). */
export function noteDueAt(note: LeadFollowUpNote, receivedAtMs: number): number {
  return followUpDueAt({ date: note.date, time: note.time }, receivedAtMs);
}
