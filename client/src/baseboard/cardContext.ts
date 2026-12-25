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
export type ProfileVisit = { date: string; serviceName?: string | null; serviceDateTime?: string | null; address?: string | null; teamName?: string | null; status?: string | null;
  /** The cleaner app's progress for this visit (on_the_way, arrived, in_progress, completed…). */ jobStatus?: string | null };

/** The cleaner app's words for a visit that has started (owner, 2026-12-18: Jen's finished cleaning showed as "Next cleaning"). */
const STARTED_WORDS: Record<string, string> = { on_the_way: "Team on the way", running_late: "Team running late", arrived: "Team arrived",
  in_progress: "Cleaning in progress", finishing_up: "Finishing up", wrapping_up: "Finishing up", completed: "Finished",
  issue_at_property: "Issue reported at the home" };

/** "Next cleaning", or "Today's cleaning" with the cleaner app's status once today's visit has started or finished. */
export function visitSlotLabel(visit: ProfileVisit, now: number): { label: string; state: string | null } {
  const state = visit.jobStatus ? STARTED_WORDS[visit.jobStatus] ?? null : null;
  return state && dayWord(visit.date, now) === "today" ? { label: "Today's cleaning", state } : { label: "Next cleaning", state: null };
}

/** "10 AM" / "10:30 AM" from a stored service time ("2026-12-19T10:30:00", "2026-12-19 14:00"), else null. */
export function visitClock(serviceDateTime: string | null | undefined): string | null {
  // Owner, 2026-12-18: a 2:30 PM cleaning showed as "7:30 PM … tonight". Visits are saved as UTC instants ("…Z" or with an
  // offset); show those in New York time, like the rest of the app. A plain local time ("2026-12-19 14:30") is read as is.
  if (serviceDateTime && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(serviceDateTime.trim())) {
    const instant = new Date(serviceDateTime.trim());
    if (!Number.isNaN(instant.getTime())) {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(instant);
      const part = (type: string) => parts.find(p => p.type === type)?.value ?? "";
      const minute = part("minute");
      return `${part("hour")}${minute === "00" ? "" : `:${minute}`} ${part("dayPeriod").toUpperCase()}`;
    }
  }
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
export function confirmationIntro(input: { name: string; intent: "cancellation" | "reschedule" | "unclear"; replyText: string; serviceDate: string | null; isLink: boolean; now: number }): string {
  const first = firstNameOf(input.name) && input.name !== "Customer" ? firstNameOf(input.name)! : "The customer";
  const when = input.serviceDate ? dayPhrase(input.serviceDate, input.now) : "that's coming up";
  const who = first === "The customer" ? "them" : first;
  if (input.intent === "cancellation") return `${first} wants to cancel the cleaning ${when}. Can someone take care of it?`;
  // Owner-approved 2026-12-22: Claude reads confirmation replies; "Can I postpone" is a reschedule request.
  if (input.intent === "reschedule") {
    const text = input.replyText.trim();
    const reply = text.length > 90 ? `${text.slice(0, 87)}…` : text;
    return `${first} wants to move the cleaning ${when} (“${reply}”). Can someone text ${who} to pick a new day?`;
  }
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

/**
 * Owner, 2026-12-18: on the boards every teammate's @mention is blue, with the whole name ("@Rohan Gilkes"), in everyone's
 * messages including your own. Longest names first so a full name wins over a first name. Display only.
 */
export function displayMentionPattern(names: Iterable<string>): RegExp | null {
  const unique = Array.from(new Set(Array.from(names).map((name) => name.trim()).filter((name) => name.length > 1)));
  if (!unique.length) return null;
  const alternatives = unique.sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`@(${alternatives})(?![A-Za-z0-9])`, "i");
}

const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** The Eastern date of a moment, "2026-12-18". */
export function easternDay(ts: number): string {
  return ET_DAY.format(new Date(ts));
}

/** Board date dividers (owner, 2026-12-18): "Today", "Yesterday", "Wed, Dec 16" (with the year when it isn't this year). */
export function boardDayLabel(ts: number, now: number): string {
  const day = easternDay(ts);
  const today = easternDay(now);
  if (day === today) return "Today";
  const yesterday = new Date(`${today}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (day === yesterday.toISOString().slice(0, 10)) return "Yesterday";
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(new Date(`${day}T12:00:00Z`));
}

/** "this morning" / "this afternoon" / "this evening" for today; "yesterday" / "on Wed, Dec 16" otherwise (Eastern). */
function whenPhrase(ts: number, now: number): string {
  const label = boardDayLabel(ts, now);
  if (label === "Yesterday") return "yesterday";
  if (label !== "Today") return `on ${label}`;
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date(ts)));
  return hour < 12 ? "this morning" : hour < 17 ? "this afternoon" : "this evening";
}

const HUNG_UP = /hung up|hang up|ended (?:immediately|quickly|abruptly|right away)|no details|intent (?:was )?not (?:stated|clear)|did not state|didn't state|no information|without (?:saying|stating)|silen(?:t|ce)|no response from the caller/i;

/**
 * What Maya says above a call she answered (owner, 2026-12-18: "put the context of the call ... sounds like a robot").
 * Built only from what the call record already says: the summary, the outcome and the length.
 */
export function callIntroLine(input: { name: string | null; summary: string | null; outcome: string | null; durationSeconds: number | null; ts: number; now: number }): string {
  const first = firstNameOf(input.name) && !/^unknown/i.test(input.name ?? "") ? firstNameOf(input.name)! : null;
  const who = first ?? "Someone";
  const when = whenPhrase(input.ts, input.now);
  const summary = (input.summary ?? "").toLowerCase();
  const outcome = (input.outcome ?? "").toLowerCase();
  const short = input.durationSeconds !== null && input.durationSeconds > 0 && input.durationSeconds < 20;
  if (/voicemail|voice mail/.test(summary)) return `${who} left a voicemail ${when}. Here's what they said 👇`;
  if (outcome === "booked") return `🎉 ${who} called ${when} and I got them booked! Here's how it went 👇`;
  if (/\bcancel|stop (?:the )?service|refund/.test(summary)) return `Heads up, ${who} called ${when} to cancel. Details below.`;
  if (outcome === "callback_requested") return `${who} wants a call back. Can someone give ${first ?? "them"} a ring? Details below.`;
  if (outcome === "quote_given") return `${who} called ${when} for a quote, and I gave them pricing. Here's how it went 👇`;
  if (outcome === "transferred") return `${who} called ${when} and I passed them over to the team. Details below.`;
  if (outcome === "faq_answered") return `${who} called ${when} with a question, and I answered it. Here's the rundown 👇`;
  if (HUNG_UP.test(summary) || short) return `${who} called ${when} but hung up before telling me what they needed. Might be worth a quick text to check in.`;
  if (/call ?back|callback/.test(summary)) return `${who} wants a call back. Can someone give ${first ?? "them"} a ring? Details below.`;
  if (/quote|estimate|pric/.test(summary)) return `${who} called ${when} asking about pricing. Here's how it went 👇`;
  if (/book|reserve|schedul|appointment/.test(summary)) return `${who} called ${when} about booking a cleaning. Here's how it went 👇`;
  return `I took a call from ${who} ${when}. Here's the rundown 👇`;
}
