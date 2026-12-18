import { LEADFLOW_AI_ACTOR, formatBookingTime, type BookingActionRecord } from "@shared/claudeBookingActions";

/**
 * How Maya introduces a task card on the Baseboard boards (owner, 2026-12-18), display only, read from the task and its
 * booking change record:
 * - the AI made the booking change (after staff approved it, or on its own): Maya says what she did, in the first
 *   person ("I scheduled Sheila's appointment for tomorrow, 1–3 PM.");
 * - the label under the card says who approved it ("Approved by Rizalina") or who confirmed the finished task
 *   ("Confirmed by Rizalina"); "Done · name" is no longer used on the boards.
 */

const ET = "America/New_York";
const etDate = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const shortTime = (time: string) => formatBookingTime(time).replace(":00 ", " ");

/** "today", "tomorrow" or "Fri, Dec 19", seen from the moment the change was made (Eastern time). */
export function dayWord(date: string, at: number): string {
  const today = etDate(at);
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
}

/** "today", "tomorrow" or "on Fri, Dec 19". */
const onDay = (date: string, at: number) => { const day = dayWord(date, at); return day === "today" || day === "tomorrow" ? day : `on ${day}`; };

function whenWords(date: string, time: string | null, window: { start: string; end: string } | null, at: number): string {
  const day = dayWord(date, at);
  const clock = window ? `${shortTime(window.start)}–${shortTime(window.end)}` : time ? shortTime(time) : null;
  return clock ? `${day}, ${clock}` : day;
}

/** What the AI did, in Maya's words. null when no change was made by the AI (nothing executed, or staff set it up). */
export function aiActionLine(record: BookingActionRecord | null | undefined, first: string): string | null {
  const execution = record?.execution;
  if (!record || !execution || record.source !== "claude") return null;
  const at = execution.at;
  const type = record.request.type;
  const expected = execution.expected;
  if (type === "book_again" && expected.date) return `All set! I booked ${first}'s next cleaning for ${whenWords(expected.date, expected.time, expected.arrivalWindow, at)}.`;
  if (type === "cancel_visit" || expected.cancelled) return `I cancelled ${first}'s cleaning ${onDay(execution.previous.date, at)}.`;
  if (type === "reschedule_visit" && expected.date) {
    const when = whenWords(expected.date, expected.time, expected.arrivalWindow, at);
    if (execution.series) return `I moved ${first}'s regular cleanings to start ${when}.`;
    return expected.date === execution.previous.date ? `I scheduled ${first}'s appointment for ${when}.` : `I moved ${first}'s appointment to ${when}.`;
  }
  const change = execution.change;
  const on = change?.scope === "future" ? `${first}'s cleanings from ${dayWord(execution.previous.date, at)} on` : `${first}'s cleaning ${onDay(execution.previous.date, at)}`;
  if (change?.kind === "skip_visit") return `I skipped ${first}'s cleaning ${onDay(execution.previous.date, at)}.`;
  if (change?.kind === "update_instructions") return change.extras ? `I updated the extras on ${first}'s cleaning ${onDay(change.extras.date, at)}.` : `I added the instructions to ${on}.`;
  if (change?.kind === "reassign_team") return `I changed the team on ${on}${change.team?.name ? ` to ${change.team.name}` : ""}.`;
  return `I updated ${first}'s booking.`;
}

/** Who approved the AI's change: the staff member who ran it (null when the AI ran it on its own). */
export function approvedBy(record: BookingActionRecord | null | undefined): string | null {
  const by = record?.execution?.by;
  return by && by.id !== LEADFLOW_AI_ACTOR.id ? by.name : null;
}

export type TaskIntroInput = {
  first: string; name: string;
  done: boolean; completedBy: string | null; owner: string | null;
  record: BookingActionRecord | null | undefined;
  /** Instinct ran it on its own: "handled" fully, "partial" part of it (null = it didn't). */
  instinct: "handled" | "partial" | null;
  /** Instinct handled it without a booking change (cleaner texts, YES confirmations). */
  handledWithoutChange: boolean;
  /** The AI booked the job (on a call or by text) and texted the card link; this task is the payment follow-up. */
  bookingLink?: "call" | "text" | null;
  /** A cleaner's text or a customer's YES the AI handled: what happened, in Maya's words (boardHandled.ts). */
  handled?: { line: string; needsStaff: boolean } | null;
};

/** Maya's line above the card and the status label on it. */
export function taskIntro(input: TaskIntroInput): { line: string; chip: string; attention: boolean } {
  const { first, name, done, completedBy, owner, record } = input;
  const staff = completedBy || "Staff";
  const action = aiActionLine(record, first);
  const approver = approvedBy(record);
  // Owner, 2026-12-18: a booking the AI made is announced and celebrated, with the payment follow-up it needs.
  if (input.bookingLink && !action) {
    const how = input.bookingLink === "call" ? "on a phone call" : "over text";
    if (done) return { line: `✅ ${staff} followed up on the payment for ${first}'s new booking.`, chip: `Confirmed by ${staff}`, attention: false };
    if (owner) return { line: `🎉 I booked ${first} ${how} and texted the card link. ${owner} is following up on the payment.`, chip: `Claimed by ${owner}`, attention: false };
    return { line: `🎉 New booking! I booked ${first} ${how} and texted the card link. Can someone follow up to make sure the payment goes through?`, chip: "Payment follow-up", attention: true };
  }
  // Owner, 2026-12-18: say what the text was and what was already done ("... I already let Jane know 👍").
  if (input.handled && !action) {
    if (!input.handled.needsStaff) return { line: input.handled.line, chip: done ? `Confirmed by ${staff}` : "Handled by Instinct", attention: false };
    if (!done && !owner) return { line: input.handled.line, chip: "Needs staff", attention: true };
  }
  if (input.instinct === "partial") return { line: `I took care of part of ${first}'s request, but the rest needs someone on the team. Can someone finish it up?`, chip: done ? `Confirmed by ${staff}` : "Handled by Instinct", attention: false };
  if (action && approver) return { line: action, chip: `Approved by ${approver}`, attention: false };
  if (action) return { line: action, chip: done ? `Confirmed by ${staff}` : "Handled by Instinct", attention: false };
  if (input.instinct === "handled" || input.handledWithoutChange) return { line: `I took care of ${first}'s request 👍`, chip: done ? `Confirmed by ${staff}` : "Handled by Instinct", attention: false };
  if (done) return { line: `${staff} wrapped up ${first}'s request ✅`, chip: `Confirmed by ${staff}`, attention: false };
  if (owner) return { line: `${owner} is on ${first}'s request 👍`, chip: `Claimed by ${owner}`, attention: false };
  return { line: `${name} sent in a new request and it needs someone on the team. Who can take it?`, chip: "Needs staff", attention: true };
}
