import { dayWord } from "./taskIntro";
import { firstNameOf } from "./boardFeed";

/**
 * Context on the Baseboard board cards (owner, 2026-12-18: "these are employees, we need full context on the card and in
 * the conversation from the AI agent"). Display only: wording and formatting from data LeadFlow already has.
 */

/** "(202) 555-0142" for a US number, else the value as given. */
export function displayPhone(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : raw;
}

/** The phone in a conversation key ("phone:+12025550142"), else null. */
export function phoneFromKey(key: string | null | undefined): string | null {
  return key?.startsWith("phone:") ? key.slice("phone:".length) || null : null;
}

/** The email in a conversation key ("email:…"), else null. */
export function emailFromKey(key: string | null | undefined): string | null {
  return key?.startsWith("email:") ? key.slice("email:".length) || null : null;
}

/** A cleaning from the customer profile (leadflowJobs.customerProfile). */
export type ProfileVisit = { date: string; serviceName?: string | null; serviceDateTime?: string | null; address?: string | null; teamName?: string | null; status?: string | null };

/** "10 AM" / "10:30 AM" from a stored service time ("2026-12-19T10:30:00", "2026-12-19 14:00"), else null. */
export function visitClock(serviceDateTime: string | null | undefined): string | null {
  const match = serviceDateTime?.match(/(?:T|\s)(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  const suffix = hour >= 12 ? "PM" : "AM";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}${match[2] === "00" ? "" : `:${match[2]}`} ${suffix}`;
}

/** "Today, Thu Dec 18" / "Tomorrow, Fri Dec 19" / "Mon, Dec 22". */
export function visitDay(date: string, now: number): string {
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
  const word = dayWord(date, now);
  return word === "today" ? `Today, ${label}` : word === "tomorrow" ? `Tomorrow, ${label}` : label;
}

/** One line for a cleaning: "Tomorrow, Fri, Dec 19 · 10 AM · Deep Cleaning · Team Rosa". */
export function visitLine(visit: ProfileVisit, now: number): string {
  return [visitDay(visit.date, now), visitClock(visit.serviceDateTime), visit.serviceName?.trim() || null, visit.teamName?.trim() || null].filter(Boolean).join(" · ");
}

/** "today (Thu, Dec 18)", "tomorrow (Fri, Dec 19)" or "on Mon, Dec 22". */
function dayPhrase(date: string, now: number): string {
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
  const word = dayWord(date, now);
  return word === "today" || word === "tomorrow" ? `${word} (${label})` : `on ${label}`;
}

const MOVE_WORDS = /\b(next|another|different|instead|reschedul\w*|move|change|later|earlier|tomorrow|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thur?s?|fri|sat|sun)\b|\d{1,2}\/\d{1,2}/i;

/** What the AI says about a customer's reply to a confirmation text (owner, 2026-12-18: not just "Next Thursday?"). */
export function confirmationIntro(input: { name: string; intent: "cancellation" | "unclear"; replyText: string; serviceDate: string | null; isLink: boolean; now: number }): string {
  const first = firstNameOf(input.name) && input.name !== "Customer" ? firstNameOf(input.name)! : "The customer";
  const when = input.serviceDate ? dayPhrase(input.serviceDate, input.now) : "that's coming up";
  const who = first === "The customer" ? "them" : first;
  if (input.intent === "cancellation") return `${first} wants to cancel the cleaning ${when}. Can someone take care of it?`;
  if (input.isLink) return `${first} sent a link in reply to the confirmation for the cleaning ${when}. Can someone check with ${who}?`;
  const text = input.replyText.trim();
  const reply = text.length > 90 ? `${text.slice(0, 87)}…` : text;
  const meaning = MOVE_WORDS.test(text) ? `It sounds like ${first === "The customer" ? "they" : first} may want to move it.` : "It isn't clear what they mean.";
  return `${first} replied “${reply}” to the confirmation for the cleaning ${when}. ${meaning} Can someone check with ${who}?`;
}

/** A Super Alert's text as paragraphs and lines; "Amber Baker: …" and "Katy Harvey (2:30 PM): …" get a bold label. */
export type AlertLine = { label: string | null; text: string };
export function superAlertParagraphs(body: string): AlertLine[][] {
  return body.replace(/\r/g, "").split(/\n\s*\n/)
    .map((paragraph) => paragraph.split("\n").map((line) => line.trim()).filter(Boolean).map((line): AlertLine => {
      const match = line.match(/^((?:[^:@(\n]|\([^)\n]*\)){2,60}?):\s+(.+)$/);
      return match && !/^https?$/i.test(match[1].trim()) ? { label: match[1].trim(), text: match[2] } : { label: null, text: line };
    }))
    .filter((paragraph) => paragraph.length > 0);
}

/** The item every booking-link follow-up task carries (server/instinct/callBookingQuoteTask.ts). */
export const BOOKING_LINK_ITEM = "Review the customer's booking-link completion";
export const BOOKING_LINK_TITLE = "Follow up on cleaning booking link";

/** The AI booked the job (on a call or by text) and texted the card link: this task is the payment follow-up. */
export function bookingLinkVia(task: { items: ReadonlyArray<{ title: string }> }, isCall: boolean): "call" | "text" | null {
  return task.items.some((item) => item.title === BOOKING_LINK_ITEM) ? (isCall ? "call" : "text") : null;
}
