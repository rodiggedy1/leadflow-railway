/**
 * Sales check for the AI teammates (owner-approved 2026-12-20): a read-only lookup for chat and the morning check.
 * It never texts, calls, claims or changes a lead. It reuses the rules LeadFlow already has, so it says what the
 * Command chat lead list and the lead review say:
 * - the lead list's rules (leadBoardState: who needs a call or an answer now, calls due, callbacks, follow-up dates,
 *   the 5-call plan) and
 * - the lead review's rules (reviewLead: went quiet after the price or the booking link, started paying, lost),
 * over the lead conversations of the last 14 days (readLeadReviewInput: one lead per phone, every lead source:
 * website quotes, web forms, Thumbtack, Bark, Yelp, email, texts, calls). A website quote whose conversation could not
 * be found is listed too (from the quote records).
 * Twelve checks:
 * - new_not_called: leads not called yet (the lead list's "New — not called yet"), with whether we texted them;
 * - waiting_on_us: the customer texted last and nobody answered;
 * - missed_calls: the lead called us, nobody picked up, and nobody called back;
 * - unclaimed: open leads nobody on staff has claimed;
 * - follow_ups_due: callbacks and follow-ups due today, and overdue ones;
 * - calls_due: calls due today under the call plan;
 * - call_plan_finished: the call plan ended (5 calls, or 7 days) and the lead was never reached;
 * - started_paying: opened the booking link and started paying, but didn't finish;
 * - quiet_after_link: got the booking link, no booking and no answer since;
 * - quiet_after_price: got the price, never answered;
 * - yesterday_results: yesterday's new leads by source, how many of them booked or were lost, the booking rate, and
 *   all lead bookings made yesterday;
 * - lost_leads: leads of the last 7 days that are lost or not interested (with the reason), and calls marked
 *   "not interested" yesterday (LeadFlow doesn't record when a lead was marked lost).
 */
import { sql } from "drizzle-orm";
import { addDays, easternDate } from "./paymentsCheck";
import { leadBoardState, easternToMs, ACT_NOW_WINDOW_DAYS, type LeadBoardState } from "../leads/leadFollowUpRules";
import { leadPhoneKey, NEW_LEAD_SOURCES } from "../leads/leadCallStore";
import { readLeadReviewInput, reviewLead, type LeadReviewRow, type ReviewLeadInput } from "../leads/leadReview";
import { isThumbtackRelayNotice } from "../leads/conversationThread";
import { LOST_REASON_LABEL, type LostReason } from "../leads/leadLostStore";
import { samePhone10 } from "../leads/phone10";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const SALES_CHECKS = ["new_not_called", "waiting_on_us", "missed_calls", "unclaimed", "follow_ups_due", "calls_due", "call_plan_finished",
  "started_paying", "quiet_after_link", "quiet_after_price", "yesterday_results", "lost_leads"] as const;
export type SalesCheck = typeof SALES_CHECKS[number];

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Owner-approved defaults (2026-12-20). */
export const SALES_DEFAULTS = { openDays: ACT_NOW_WINDOW_DAYS, lostDays: 7, readLeads: 200 } as const;
/** A safety bound on the leads read at once (more than the window ever holds); the report says so when it's reached. */
export const SALES_SAFETY_LEADS = 2000;

const SOURCE_LABEL: Record<string, string> = {
  form: "Website quote", quoteform: "Website quote", widget: "Web form", "widget-popup": "Web form", webform: "Web form",
  thumbtack: "Thumbtack", "thumbtack-sms": "Thumbtack", bark: "Bark", "bark-sms": "Bark", yelp: "Yelp", email: "Email",
  "inbound-sms": "Texted in", ai_call: "Phone call", voice: "Phone call",
};
export const sourceLabel = (source: string | null | undefined) => (source && SOURCE_LABEL[source]) || (source ? source : "Unknown");

/** One lead with what the check needs besides the lead review's facts. */
export type SalesLead = { lead: ReviewLeadInput; claimedBy: string | null };
/** A website quote whose conversation could not be found (only the quote record). */
export type QuoteOnly = { phone10: string; name: string | null; service: string | null; size: string | null; createdAtMs: number };
export type SalesFacts = { leads: SalesLead[]; quoteOnly: QuoteOnly[]; bookedYesterday: Array<{ name: string | null; source: string | null; amount: string | null }>;
  /** Lead conversations in the window when there were more than SALES_SAFETY_LEADS (only the newest were read). */
  leadsInWindowCapped?: number };

const phoneLabel = (phone10: string | null) => phone10 ? `(${phone10.slice(0, 3)}) ${phone10.slice(3, 6)}-${phone10.slice(6)}` : null;
const when = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const ago = (nowMs: number, ms: number) => {
  const hours = Math.max(0, Math.round((nowMs - ms) / HOUR));
  return hours < 48 ? `${hours} hour${hours === 1 ? "" : "s"}` : `${Math.round(hours / 24)} days`;
};
// Owner, 2026-12-27: "Remove the caps that hide data" — every row.
const limited = <T,>(items: T[]) => ({ total: items.length, items });
const dayRange = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  const start = easternToMs(year, month, day);
  const [y2, m2, d2] = addDays(date, 1).split("-").map(Number);
  return { start, end: easternToMs(y2, m2, d2) };
};
const lostReasonLabel = (reason: string | null) => reason ? LOST_REASON_LABEL[reason as LostReason] ?? reason : null;

/** The customer's latest text has had no answer from us (the lead review's thread, Thumbtack's notice left out). */
function customerSpokeLast(lead: ReviewLeadInput): { spokeLast: boolean; lastCustomerAtMs: number | null } {
  const thread = lead.messages.filter((message) => !(message.from === "customer" && isThumbtackRelayNotice(message.text)));
  const lastCustomer = [...thread].reverse().find((message) => message.from === "customer") ?? null;
  const lastOurs = [...thread].reverse().find((message) => message.from === "us") ?? null;
  return { spokeLast: Boolean(lastCustomer && (!lastOurs || lastCustomer.atMs > lastOurs.atMs)), lastCustomerAtMs: lastCustomer?.atMs ?? null };
}

/** The lead list's state for one lead (the same rules as the Command chat lead list). */
export function boardStateFor(lead: ReviewLeadInput, review: LeadReviewRow, nowMs: number): LeadBoardState {
  const spoke = customerSpokeLast(lead);
  return leadBoardState({
    receivedAtMs: lead.createdAtMs,
    isBooked: review.outcome === "booked",
    isLost: review.outcome === "lost",
    optedOut: lead.optedOut,
    customerSpokeLast: spoke.spokeLast,
    lastCustomerMessageAtMs: spoke.lastCustomerAtMs,
    attempts: lead.calls,
    followUp: lead.followUp ? { dueAtMs: lead.followUp.dueAtMs, setAtMs: lead.followUp.setAtMs, reason: lead.followUp.reason, byName: lead.followUp.byName } : null,
  }, nowMs);
}

/** The report from the facts (no database; tested on its own). */
export function buildSalesReport(input: { nowMs: number; facts: SalesFacts; checks?: SalesCheck[] }) {
  const { nowMs, facts } = input;
  const today = easternDate(nowMs), yesterday = addDays(today, -1);
  const todayRange = dayRange(today), yesterdayRange = dayRange(yesterday);
  const wanted = new Set(input.checks?.length ? input.checks : SALES_CHECKS);
  const rows = facts.leads.map(({ lead, claimedBy }) => {
    const review = reviewLead(lead, nowMs);
    return { lead, claimedBy, review, state: boardStateFor(lead, review, nowMs) };
  });
  type Row = typeof rows[number];
  const open = rows.filter((row) => row.lead.createdAtMs >= nowMs - SALES_DEFAULTS.openDays * DAY || row.lead.followUp);
  const view = (row: Row) => ({
    customer: row.lead.name ?? "(no name)", phone: phoneLabel(row.lead.phoneKey), source: sourceLabel(row.lead.source), received: when(row.lead.createdAtMs),
    ...(row.lead.serviceType ? { service: row.lead.serviceType } : {}), ...(row.lead.quotedPrice ? { price: row.lead.quotedPrice } : {}),
    calls: row.state.callCount, claimedBy: row.claimedBy ?? "nobody",
  });
  const report: Record<string, unknown> = { today, yesterday,
    note: "From LeadFlow's own records (lead conversations, lead calls, follow-ups, booking links, quote records), with the same rules as the Command chat lead list. Read-only: nothing was texted, called, claimed or changed." };
  if (facts.leadsInWindowCapped) report.more = `Only the newest ${SALES_SAFETY_LEADS} of ${facts.leadsInWindowCapped} lead conversations were read; the oldest leads of the period may be missing.`;
  const reason = (state: LeadBoardState) => state.label;

  if (wanted.has("new_not_called")) {
    // Not called yet, whether the first call is already due or comes when the office opens (the morning check runs before 8 AM).
    const items: Array<Record<string, unknown>> = open.filter((row) => row.state.group !== "done" && row.state.callCount === 0 && !row.state.talked
        && (row.state.actNowReason === "new_not_called" || row.state.nextCall?.number === 1))
      .sort((a, b) => a.lead.createdAtMs - b.lead.createdAtMs)
      .map((row) => ({ ...view(row), waiting: ago(nowMs, row.lead.createdAtMs), textedByUs: row.review.ourMessages > 0,
        ...(row.state.nextCall ? { firstCallDue: when(row.state.nextCall.dueAtMs) } : {}) }));
    for (const quote of facts.quoteOnly.filter((q) => q.createdAtMs >= nowMs - SALES_DEFAULTS.openDays * DAY)) {
      items.push({ customer: quote.name ?? "(no name)", phone: phoneLabel(quote.phone10), source: "Website quote", received: when(quote.createdAtMs),
        ...(quote.service ? { service: quote.service } : {}), ...(quote.size ? { size: quote.size } : {}), waiting: ago(nowMs, quote.createdAtMs),
        note: "Quote record only: no conversation or calls found for this phone." });
    }
    report.new_not_called = { covers: `leads of the last ${SALES_DEFAULTS.openDays} days`, ...limited(items) };
  }
  if (wanted.has("waiting_on_us")) {
    const items = open.filter((row) => row.state.actNowReason === "replied").sort((a, b) => (a.state.waitingSinceMs ?? 0) - (b.state.waitingSinceMs ?? 0))
      .map((row) => ({ ...view(row), theyTexted: when(row.state.waitingSinceMs ?? nowMs), waiting: ago(nowMs, row.state.waitingSinceMs ?? nowMs) }));
    report.waiting_on_us = limited(items);
  }
  if (wanted.has("missed_calls")) {
    const items = open.filter((row) => row.state.actNowReason === "missed_call").sort((a, b) => (a.state.waitingSinceMs ?? 0) - (b.state.waitingSinceMs ?? 0))
      .map((row) => ({ ...view(row), theyCalled: when(row.state.waitingSinceMs ?? nowMs), waiting: ago(nowMs, row.state.waitingSinceMs ?? nowMs) }));
    report.missed_calls = limited(items);
  }
  if (wanted.has("unclaimed")) {
    const items = open.filter((row) => row.state.group !== "done" && !row.claimedBy).sort((a, b) => a.lead.createdAtMs - b.lead.createdAtMs)
      .map((row) => ({ ...view(row), status: reason(row.state) }));
    report.unclaimed = { covers: "open leads (not booked, lost, opted out or finished)", ...limited(items) };
  }
  if (wanted.has("follow_ups_due")) {
    const dueAt = (row: Row) => row.state.followUp?.dueAtMs ?? row.state.callbackAtMs ?? null;
    const items = open.filter((row) => (row.state.actNowReason === "callback_due" || row.state.actNowReason === "follow_up_due")
        || (row.state.group === "follow_up" && (dueAt(row) ?? Infinity) < todayRange.end))
      .sort((a, b) => (dueAt(a) ?? 0) - (dueAt(b) ?? 0))
      .map((row) => {
        const due = dueAt(row) ?? nowMs;
        return { ...view(row), kind: row.state.followUp ? "follow-up" : "callback", due: when(due), overdue: due < todayRange.start,
          ...(row.state.followUp?.reason ? { why: row.state.followUp.reason } : {}), ...(row.state.followUp?.byName ? { setBy: row.state.followUp.byName } : {}) };
      });
    report.follow_ups_due = { covers: "due today and overdue", ...limited(items) };
  }
  if (wanted.has("calls_due")) {
    const items = open.filter((row) => row.state.nextCall && row.state.nextCall.dueAtMs < todayRange.end && (row.state.actNowReason === "call_due" || row.state.group === "follow_up"))
      .filter((row) => row.state.nextCall!.number > 1)
      .sort((a, b) => a.state.nextCall!.dueAtMs - b.state.nextCall!.dueAtMs)
      .map((row) => ({ ...view(row), call: `call ${row.state.nextCall!.number} of 5`, due: when(row.state.nextCall!.dueAtMs),
        ...(row.state.lastCall ? { lastCall: when(row.state.lastCall.startedAtMs) } : {}) }));
    report.calls_due = { covers: "calls 2 to 5 due today (first calls are under new_not_called)", ...limited(items) };
  }
  if (wanted.has("call_plan_finished")) {
    const items = open.filter((row) => (row.state.doneReason === "max_attempts" || row.state.doneReason === "expired")
        && (row.review.outcome === "never_replied" || row.review.outcome === "no_contact"))
      .sort((a, b) => b.lead.createdAtMs - a.lead.createdAtMs)
      .map((row) => ({ ...view(row), why: row.state.doneReason === "max_attempts" ? "5 calls, no answer" : "7-day call plan ended", textsFromUs: row.review.ourMessages }));
    report.call_plan_finished = { covers: "never reached by call or text", ...limited(items) };
  }
  const stillOpen = (row: Row) => !["booked", "lost", "opted_out"].includes(row.review.outcome);
  if (wanted.has("started_paying")) {
    const items = open.filter((row) => stillOpen(row) && row.review.linkStage === "payment_incomplete").sort((a, b) => (b.review.linkSentAtMs ?? 0) - (a.review.linkSentAtMs ?? 0))
      .map((row) => ({ ...view(row), linkSent: row.review.linkSentAtMs ? when(row.review.linkSentAtMs) : null, answeredAfterLink: row.review.repliedAfterLink }));
    report.started_paying = limited(items);
  }
  if (wanted.has("quiet_after_link")) {
    const items = open.filter((row) => row.review.outcome === "quiet_after_link" && row.review.linkStage !== "payment_incomplete")
      .sort((a, b) => (b.review.linkSentAtMs ?? 0) - (a.review.linkSentAtMs ?? 0))
      .map((row) => ({ ...view(row), linkSent: row.review.linkSentAtMs ? when(row.review.linkSentAtMs) : null,
        quietFor: row.review.quietHours !== null ? ago(nowMs, nowMs - row.review.quietHours * HOUR) : null, chasedSince: row.review.chasesAfterLink ?? 0 }));
    report.quiet_after_link = limited(items);
  }
  if (wanted.has("quiet_after_price")) {
    const items = open.filter((row) => row.review.outcome === "quiet_after_price").sort((a, b) => (b.review.priceSentAtMs ?? 0) - (a.review.priceSentAtMs ?? 0))
      .map((row) => ({ ...view(row), priceSent: row.review.priceSentAtMs ? when(row.review.priceSentAtMs) : null,
        quietFor: row.review.quietHours !== null ? ago(nowMs, nowMs - row.review.quietHours * HOUR) : null }));
    report.quiet_after_price = limited(items);
  }
  if (wanted.has("yesterday_results")) {
    const inYesterday = (ms: number) => ms >= yesterdayRange.start && ms < yesterdayRange.end;
    const newRows = rows.filter((row) => inYesterday(row.lead.createdAtMs));
    const newQuotes = facts.quoteOnly.filter((quote) => inYesterday(quote.createdAtMs));
    const bySource = new Map<string, { new: number; booked: number; lost: number }>();
    const add = (source: string, key: "new" | "booked" | "lost") => {
      const counts = bySource.get(source) ?? { new: 0, booked: 0, lost: 0 };
      counts[key] += 1; bySource.set(source, counts);
    };
    for (const row of newRows) {
      const source = sourceLabel(row.lead.source);
      add(source, "new");
      if (row.review.outcome === "booked") add(source, "booked");
      if (row.review.outcome === "lost") add(source, "lost");
    }
    for (const _quote of newQuotes) add("Website quote", "new");
    const total = newRows.length + newQuotes.length;
    const booked = newRows.filter((row) => row.review.outcome === "booked").length;
    report.yesterday_results = {
      date: yesterday,
      newLeads: total,
      bookedSoFar: booked,
      lostSoFar: newRows.filter((row) => row.review.outcome === "lost").length,
      bookingRate: total ? `${Math.round((booked / total) * 100)}%` : "no new leads",
      bySource: Array.from(bySource.entries()).sort((a, b) => b[1].new - a[1].new).map(([source, counts]) => ({ source, ...counts })),
      leadBookingsMadeYesterday: { total: facts.bookedYesterday.length,
        items: facts.bookedYesterday.map((booking) => ({ customer: booking.name ?? "(no name)", source: sourceLabel(booking.source), ...(booking.amount ? { amount: booking.amount } : {}) })) },
      note: "bookedSoFar and lostSoFar are yesterday's new leads as they stand now; leadBookingsMadeYesterday is every lead marked booked yesterday, whenever it came in.",
    };
  }
  if (wanted.has("lost_leads")) {
    const items = rows.filter((row) => row.review.outcome === "lost" && row.lead.createdAtMs >= nowMs - SALES_DEFAULTS.lostDays * DAY)
      .sort((a, b) => b.lead.createdAtMs - a.lead.createdAtMs)
      .map((row) => {
        const notInterested = [...row.lead.calls].reverse().find((call) => call.result === "not_interested");
        return { ...view(row), reason: lostReasonLabel(row.lead.lostReason) ?? (notInterested ? "Said not interested on a call" : "Not interested"),
          ...(notInterested?.resultNote ? { callNote: notInterested.resultNote } : {}), ...(notInterested ? { notInterestedCall: when(notInterested.startedAtMs), markedYesterday: notInterested.startedAtMs >= yesterdayRange.start && notInterested.startedAtMs < yesterdayRange.end } : {}) };
      });
    report.lost_leads = { covers: `leads of the last ${SALES_DEFAULTS.lostDays} days that are lost or not interested (LeadFlow doesn't record when a lead was marked lost)`, ...limited(items) };
  }
  return report;
}

const rowsOf = (result: unknown): Array<Record<string, unknown>> => {
  const value = result as { rows?: unknown } | unknown[];
  if (Array.isArray(value) && Array.isArray(value[0])) return value[0] as Array<Record<string, unknown>>;
  if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  return Array.isArray((value as { rows?: unknown })?.rows) ? (value as { rows: Array<Record<string, unknown>> }).rows : [];
};
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
};
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
const phoneVariants = (keys: string[]) => Array.from(new Set(keys.flatMap((key) => [`+1${key}`, key, `1${key}`])));

/** Reads the facts. Reads only. */
export async function loadSalesFacts(db: Db, nowMs: number): Promise<SalesFacts> {
  const since = nowMs - SALES_DEFAULTS.openDays * DAY;
  // Owner, 2026-12-27: "Remove the caps that hide data" — every row: every lead conversation of the window is read (at
  // least the newest SALES_DEFAULTS.readLeads, as before), up to a safety bound the report mentions.
  const [counted] = rowsOf(await db.execute(sql`SELECT COUNT(*) AS n FROM conversation_sessions
    WHERE leadSource IN (${sql.join(NEW_LEAD_SOURCES.map((s) => sql`${s}`), sql`, `)}) AND createdAt >= ${new Date(since)}`));
  const inWindow = Number(counted?.n ?? 0) || 0;
  const reviewed = await readLeadReviewInput(db, Math.min(SALES_SAFETY_LEADS, Math.max(SALES_DEFAULTS.readLeads, inWindow)), nowMs);
  // The last 14 days, plus older leads that still have an open follow-up.
  const leads = reviewed.filter((lead) => lead.createdAtMs >= since || lead.followUp);
  const phones = leads.map((lead) => lead.phoneKey).filter((key): key is string => Boolean(key));

  // Who claimed each lead (the lead list's Claim saves it on the conversation).
  const claims = new Map<string, string>();
  if (phones.length) {
    for (const row of rowsOf(await db.execute(sql`SELECT leadPhone, assignedAgentName, createdAt FROM conversation_sessions
        WHERE leadPhone IN (${sql.join(phoneVariants(phones).map((p) => sql`${p}`), sql`, `)}) AND ${samePhone10(phoneVariants(phones))} AND assignedAgentName IS NOT NULL AND assignedAgentName <> ''
        AND createdAt >= ${new Date(since - SALES_DEFAULTS.openDays * DAY)} ORDER BY createdAt ASC`))) {
      const key = leadPhoneKey(row.leadPhone), name = text(row.assignedAgentName);
      if (key && name) claims.set(key, name);
    }
  }

  // Website quotes whose phone has no conversation at all.
  const quoteRows = rowsOf(await db.execute(sql`SELECT name, phone, serviceType, bedrooms, bathrooms, createdAt FROM quote_leads
    WHERE createdAt >= ${new Date(since)} ORDER BY id DESC`));
  const quotePhones = Array.from(new Set(quoteRows.map((row) => leadPhoneKey(row.phone)).filter((key): key is string => Boolean(key))));
  const withConversation = new Set<string>();
  if (quotePhones.length) {
    for (const row of rowsOf(await db.execute(sql`SELECT DISTINCT leadPhone FROM conversation_sessions
        WHERE leadPhone IN (${sql.join(phoneVariants(quotePhones).map((p) => sql`${p}`), sql`, `)}) AND ${samePhone10(phoneVariants(quotePhones))}`))) {
      const key = leadPhoneKey(row.leadPhone);
      if (key) withConversation.add(key);
    }
  }
  const quoteOnly: QuoteOnly[] = [];
  const seenQuote = new Set<string>();
  for (const row of quoteRows) {
    const key = leadPhoneKey(row.phone), at = msOf(row.createdAt);
    if (!key || at === null || withConversation.has(key) || seenQuote.has(key)) continue;
    seenQuote.add(key);
    const size = [text(row.bedrooms), text(row.bathrooms)].filter(Boolean).join(" / ");
    quoteOnly.push({ phone10: key, name: text(row.name), service: text(row.serviceType), size: size || null, createdAtMs: at });
  }

  // Every lead marked booked yesterday (New York time).
  const yesterday = addDays(easternDate(nowMs), -1);
  const range = dayRange(yesterday);
  const bookedRows = rowsOf(await db.execute(sql`SELECT leadPhone, leadName, leadSource, bookedAmount FROM conversation_sessions
    WHERE bookedAt >= ${new Date(range.start)} AND bookedAt < ${new Date(range.end)}
      AND leadSource IN (${sql.join(NEW_LEAD_SOURCES.map((s) => sql`${s}`), sql`, `)}) ORDER BY bookedAt ASC`));
  const bookedPhones = new Set<string>();
  const bookedYesterday: SalesFacts["bookedYesterday"] = [];
  for (const row of bookedRows) {
    const key = leadPhoneKey(row.leadPhone);
    if (key && bookedPhones.has(key)) continue;
    if (key) bookedPhones.add(key);
    const amount = row.bookedAmount === null || row.bookedAmount === undefined || row.bookedAmount === "" ? null : `$${row.bookedAmount}`;
    bookedYesterday.push({ name: text(row.leadName), source: text(row.leadSource), amount });
  }
  return { leads: leads.map((lead) => ({ lead, claimedBy: lead.phoneKey ? claims.get(lead.phoneKey) ?? null : null })), quoteOnly, bookedYesterday,
    ...(inWindow > SALES_SAFETY_LEADS ? { leadsInWindowCapped: inWindow } : {}) };
}

/** The check for the AI teammates. Reads only. */
export async function salesCheck(db: Db, nowMs: number, checks?: SalesCheck[]) {
  return buildSalesReport({ nowMs, facts: await loadSalesFacts(db, nowMs), checks });
}
