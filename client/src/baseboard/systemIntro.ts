// Baseboard boards (owner, 2026-12-18): "audit all automated cards and notifications ... and insert the ai introducing it
// and finding resolution". Every automatic alert in the board feed is introduced by an AI teammate in the first person,
// like a real employee would say it. Display only: the saved message, its buttons and what it triggers are unchanged.
// Pure (no React) so it can be tested. The production Command Chat page does not use it.
import { NEW_BOOKING_LINE, newBookingNotice } from "./boardFeed";
import { BOARD_TEAM_ROSTER } from "@shared/boardTeams";

/** Who introduces the alert: Maya (customers), Felix (operations and systems), Mabel (invoices and payments), or the
 *  team member who made it. */
export type IntroPersona = "maya" | "felix" | "mabel" | "person";

export type SystemIntro = {
  persona: IntroPersona;
  /** What the AI teammate says, first person. */
  line: string;
  /** Whether the alert's own text still shows in the card under the line (false when the line already says it all). */
  keepBody: boolean;
};

type AlertMessage = { quickAction: string | null; body: string; metadata: string | null; from: string };

const meta = (metadata: string | null): Record<string, unknown> => {
  if (!metadata) return {};
  try {
    const parsed = JSON.parse(metadata);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
};
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const count = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
const first = (name: string | null): string | null => name?.split(/\s+/)[0] || null;
/** Emoji, symbols and markdown stars removed, for reading parts of an alert's text. */
const plain = (value: string) => value.replace(/\*\*/g, "").replace(/^(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2000-\u2BFF\uFE0F\u200D\u20E3\s])+/, "").trim();
const lineOf = (body: string, index: number) => plain(body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[index] ?? "");
/** "Sheila Grant · +1555…" → "Sheila Grant". */
const beforeDot = (value: string) => value.split(" · ")[0]?.trim() || null;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The first-person introduction for one automatic alert, or null to keep the board's plain layout (an alert this
 * doesn't know). Only reads the alert's saved text and details; never sends or changes anything.
 */
export function systemIntro(message: AlertMessage): SystemIntro | null {
  const m = meta(message.metadata);
  const body = message.body ?? "";
  const action = message.quickAction;
  switch (action) {
    // ── Customers (Maya) ──
    case "unanswered_alarm": {
      // Our own "New booking: …" notice to the office line (owner, 2026-12-18).
      if (newBookingNotice(body)) return { persona: "maya", line: NEW_BOOKING_LINE, keepBody: true };
      const name = text(m.leadName) ?? (lineOf(body, 1) || null);
      const head = lineOf(body, 0);
      const overdue = head.match(/OVERDUE\s*[—–-]\s*(.+)$/i)?.[1]?.trim();
      const minutes = head.match(/UNANSWERED\s*[—–-]\s*(\d+)\s*MIN/i)?.[1];
      const waited = overdue ? overdue.toLowerCase() : minutes ? `${minutes} minutes` : null;
      return { persona: "maya", line: `${first(name) ?? "A customer"} has been waiting${waited ? ` ${waited}` : ""} for a reply and nobody has gotten back to them yet. Can someone jump on this? 🙏`, keepBody: true };
    }
    case "low_rating": {
      const rating = count(m.rating);
      const who = body.match(/Customer:\s*([^\n]+)/)?.[1]?.trim() ?? null;
      return { persona: "maya", line: `Oof, ${first(who) ?? "a customer"} gave their cleaning ${rating ? `${rating} ${rating === 1 ? "star" : "stars"}` : "a low rating"} 😕 Could someone reach out personally and make it right?`, keepBody: true };
    }
    // The photo page's "Something's not right" (owner-approved 2026-12-31).
    case "reclean_request": {
      const who = body.match(/Customer:\s*([^\n]+)/)?.[1]?.trim() ?? null;
      return { persona: "maya", line: `${first(who) ?? "A customer"} looked at their cleaning photos and says something isn't right 😕 Can someone call them today and set up the re-clean?`, keepBody: true };
    }
    case "customer_portal_message":
      return { persona: "maya", line: `${first(text(m.customerName) ?? beforeDot(lineOf(body, 1))) ?? "A customer"} just sent us a message through the customer portal. Here it is 👇`, keepBody: true };
    case "customer_portal_reschedule_request":
      return { persona: "maya", line: `${first(beforeDot(lineOf(body, 1))) ?? "A customer"} wants to reschedule (asked through the customer portal). I haven't changed anything yet. Can someone sort out a new time?`, keepBody: true };
    case "customer_portal_visit_changed": {
      // My Home changes (owner-approved 2026-12-26): the customer already moved, skipped or cancelled it themselves.
      const change = text(m.change);
      const did = change === "moved" ? "moved their cleaning" : change === "skipped" ? "skipped a cleaning" : "cancelled their cleaning";
      return { persona: "maya", line: `${first(text(m.customerName) ?? beforeDot(lineOf(body, 1))) ?? "A customer"} ${did} in My Home. It's already on the schedule; here are the details 👇`, keepBody: true };
    }
    case "customer_portal_add_extras_request":
      return { persona: "maya", line: `${first(beforeDot(lineOf(body, 1))) ?? "A customer"} would like to add extras (asked through the customer portal). Nothing has been charged yet.`, keepBody: true };
    case "customer_portal_service_request":
      return { persona: "maya", line: `${first(text(m.customerName) ?? beforeDot(lineOf(body, 1))) ?? "A customer"} just asked for a cleaning through the customer portal! 🙌`, keepBody: true };
    case "announce_booking":
      return { persona: "maya", line: `🎉 ${first(text(m.personName)) ?? "A customer"} just booked a cleaning online${text(m.amount) ? ` (${text(m.amount)})` : ""}!`, keepBody: true };
    case "sms_undelivered": {
      const who = text(m.customerName) ?? body.match(/ to (.+?) was \*\*undelivered/)?.[1] ?? null;
      return { persona: "maya", line: `Ugh, my text to ${first(who) ?? "a customer"} bounced. Looks like it might be a landline. Does anyone have a cell number for ${first(who) ?? "them"}?`, keepBody: true };
    }
    case "voice_call_completed":
      return { persona: "maya", line: `I gave ${first(text(m.contactName)) ?? "the customer"} a call for you${text(m.outcome) ? `: ${text(m.outcome)}` : ". 📞"}`, keepBody: false };
    case "voice_text_sent":
      return { persona: "maya", line: `I sent ${first(text(m.contactName)) ?? "the customer"} a text for you 👍`, keepBody: false };
    case "madison_sms_result":
      return { persona: "maya", line: `I sent ${first(text(m.recipientName)) ?? "the customer"} a text 👍`, keepBody: false };
    case "madison_call_result":
      return { persona: "maya", line: `Just wrapped up a call with ${first(text(m.recipientName)) ?? "the customer"}. 📞`, keepBody: false };
    case "madison_email_result":
      return { persona: "maya", line: `I sent ${first(text(m.recipientName)) ?? "the customer"} an email${text(m.subject) ? `: "${text(m.subject)}"` : ". ✉️"}`, keepBody: false };
    case "madison_post":
      return null; // Already written by the AI; shown as it is.

    // ── Invoices and payments (Mabel) ──
    case "madison_payment_result":
      return { persona: "mabel", line: `I sent ${first(text(m.recipientName)) ?? "the customer"} a payment link 💳`, keepBody: false };
    case "madison_invoice_result": {
      const number = text(m.invoiceNumber) ?? (count(m.invoiceNumber) !== null ? String(count(m.invoiceNumber)) : null);
      return { persona: "mabel", line: `I put together ${number ? `invoice #${number}` : "an invoice"} for ${first(text(m.customerName)) ?? "the customer"} 🧾`, keepBody: false };
    }

    // ── Field and schedule (Felix) ──
    case "schedule_escalation_flag": {
      const cleaner = text(m.cleanerName) ?? lineOf(body, 0).split(/\s[—–-]\s/)[1] ?? null;
      const failed = /call failed/i.test(body) || text(m.reason) === "call_failed";
      return { persona: "felix", line: `I called ${cleaner ?? "a cleaner"} at 8 PM to confirm their schedule, but ${failed ? "the call didn't go through" : "they didn't pick up"}. Can someone give them a try?`, keepBody: true };
    }
    case "ops_summary":
      return { persona: "felix", line: `Here's how the day went${text(m.summaryDate) ? ` for ${text(m.summaryDate)}` : ""} 📋`, keepBody: true };
    case "eta_call_result": {
      const cleaner = text(m.cleanerName) ?? "the cleaner";
      const customer = first(text(m.customerName)) ?? "the customer";
      const eta = body.match(/ETA confirmed:\s*([^—–]+?)\s*[—–-]/i)?.[1]?.trim();
      if (eta) return { persona: "felix", line: /client notified/i.test(body) ? `Good news: ${cleaner} will be there around ${eta}, and I let ${customer} know 👍` : `${cleaner} will be there around ${eta}. I haven't been able to text ${customer} yet, so someone may want to.`, keepBody: false };
      if (/no answer/i.test(body)) return { persona: "felix", line: `I called ${cleaner} for an ETA, but they didn't pick up. Can someone try them?`, keepBody: false };
      if (/unclear/i.test(body)) return { persona: "felix", line: `I called ${cleaner} for an ETA, but couldn't get a straight answer. Can someone follow up?`, keepBody: false };
      return null;
    }
    case "stale_eta":
      return { persona: "felix", line: `${text(m.cleanerName) ?? "The team"} is running past their ETA and still on the way${text(m.customerName) ? ` to ${first(text(m.customerName))}` : ""}. Can someone check in with them?`, keepBody: false };
    case "noshow_alert":
    case "post_start_overdue":
    case "possible_noshow":
      return { persona: "felix", line: `Heads up: ${text(m.cleanerName) ?? "the team"} hasn't checked in yet${text(m.customerName) ? ` for ${first(text(m.customerName))}'s cleaning` : ""}${text(m.timeStr) ? ` (${text(m.timeStr)})` : ""}. Can someone reach them?`, keepBody: true };
    case "new_application":
      return { persona: "felix", line: `${text(m.applicantName) ?? "Someone"} just applied${text(m.position) ? ` for ${text(m.position)}` : " to join the team"}! 👋`, keepBody: false };
    case "reminder":
      return { persona: "felix", line: `⏰ ${text(m.setBy) ?? "Someone"} asked me to remind you: ${text(m.reminderBody) ?? plain(body)}`, keepBody: false };

    // ── Systems (Felix) ──
    case "sync_ok":
      return { persona: "felix", line: `All good ✅ Launch27 and LeadFlow match${text(m.date) ? ` for ${text(m.date)}` : ""}: every Launch27 job is in LeadFlow.`, keepBody: false };
    case "sync_mismatch":
      return { persona: "felix", line: `Hmm, Launch27 and LeadFlow don't match${text(m.date) ? ` for ${text(m.date)}` : ""}${count(m.l27Count) !== null && count(m.dbCount) !== null ? `: ${count(m.l27Count)} bookings in Launch27, ${count(m.dbCount)} in LeadFlow` : ""}. I've listed the missing jobs below.`, keepBody: true };
    case "portal_ghost": {
      const n = count(m.ghostJobCount);
      return { persona: "felix", line: `Heads up: ${n !== null ? plural(n, "job") : "some jobs"}${text(m.date) ? ` on ${text(m.date)}` : ""} won't show in the cleaner portal because the cleaner profile has no login. Details below.`, keepBody: true };
    }
    case "cron_error":
      return { persona: "felix", line: `One of my scheduled jobs failed${text(m.jobName) ? ` (${text(m.jobName)})` : ""}. Could someone technical take a look? 🛠️`, keepBody: true };
    case "field_mgmt_watchdog":
    case "eta_trigger_watchdog": {
      const label = action === "eta_trigger_watchdog" ? "The ETA call check" : "Field management";
      if (m.recovered === true || /recovered/i.test(body)) return { persona: "felix", line: `Good news: ${label.charAt(0).toLowerCase()}${label.slice(1)} is running again ✅`, keepBody: false };
      const minutes = count(m.minutesSince);
      return { persona: "felix", line: `${label} hasn't run${minutes !== null ? ` in ${minutes} minutes` : " for a while"}, so ETA calls and field updates may be stuck. Can someone check?`, keepBody: true };
    }
    case "gmail_watch_expiring":
      return { persona: "felix", line: "Heads up: the Gmail connection expires within 48 hours. No need to do anything, I'll renew it automatically at the next 6 AM or 6 PM check.", keepBody: true };
    case "gmail_reauth_required":
      return { persona: "felix", line: "Gmail got disconnected and needs someone to sign in again. New emails won't come in until then.", keepBody: true };
    case "cron_failure":
      return { persona: "felix", line: "I couldn't renew the Gmail connection on my own. It needs a manual fix.", keepBody: true };

    // ── Made by a team member ──
    case "issue_engine_created":
      return { persona: "person", line: `New issue: ${text(m.issueTitle) ?? plain(body)}`, keepBody: Boolean(text(m.notes)) };
    case "kudos_card":
      return { persona: "person", line: `Kudos to ${text(m.recipientName) ?? "the team"}${text(m.tagLabel) ? ` for ${text(m.tagLabel)!.toLowerCase()}` : ""}!`, keepBody: false };
    case "customer_waiting":
      // Existing customer who asked to book and hasn't answered our follow-ups (owner-approved 2026-12-27).
      return { persona: "maya", line: text(m.staffReason)
        ? `${first(text(m.customerName)) ?? "A customer"} asked to book and needs a person to answer. Can someone take this?`
        : `${first(text(m.customerName)) ?? "A customer"} asked to book but hasn't answered my follow-ups. Can someone give them a call?`, keepBody: true };
    case "follow_up_created":
      return { persona: "person", line: `I set a follow-up for ${text(m.name) ?? "a customer"}${text(m.dueLabel) ? ` (${text(m.dueLabel)})` : ""}.`, keepBody: false };
  }
  // Alerts saved without a card type, recognised by who posted them.
  if (/rating alert/i.test(message.from)) {
    const stars = body.match(/(\d)-star/)?.[1];
    const who = body.match(/Customer:\s*([^·\n]+)/)?.[1]?.trim() ?? null;
    return { persona: "maya", line: `${first(who) ?? "A customer"} just rated their cleaning${stars ? ` ${stars} ${stars === "1" ? "star" : "stars"}` : ""}.`, keepBody: true };
  }
  if (/cleaner reply/i.test(message.from)) {
    const team = body.match(/\*\*(.+?)\*\*/)?.[1] ?? null;
    return { persona: "felix", line: `${team ?? "A cleaner"} replied to a rating alert.`, keepBody: true };
  }
  return null;
}

const AI_TEAMMATE_NAMES = new Set(["Maya", ...Object.values(BOARD_TEAM_ROSTER).flatMap((board) => board.team.map((member) => member.name))]);

/** A reminder a board teammate set (owner-approved 2026-12-19): posted by that teammate with their face, saying the
 *  reminder (it already tags the person it is for). Null for a reminder a person set (Felix keeps introducing those). */
export function teammateReminder(message: Pick<AlertMessage, "quickAction" | "body" | "metadata">): { name: string; line: string } | null {
  if (message.quickAction !== "reminder") return null;
  const m = meta(message.metadata);
  const setBy = text(m.setBy);
  if (!setBy || !AI_TEAMMATE_NAMES.has(setBy)) return null;
  return { name: setBy, line: `⏰ ${text(m.reminderBody) ?? plain(message.body)}` };
}
