/**
 * Lead review (owner-requested 2026-12-13): a one-off, read-only report on the most recent leads so the owner and Claude can
 * see where each lead stopped (booked, waiting on us, never replied, went quiet after the price or after the booking link,
 * lost or opted out) before designing automatic follow-up texts for "booking link sent, no reply".
 *
 * READS ONLY: nothing is saved, changed, sent, called or charged. Only admins can run it (leadBoardRouter.review).
 * The text report masks long numbers (phones, card numbers) to their last 4 digits, hides e-mail addresses and booking-link
 * tokens, and replaces street addresses and ZIP codes typed in messages with [address] / [zip].
 * Owner-approved fixes (2026-12-13): Thumbtack's automatic "accept the lead" notice is not counted as a customer reply,
 * and a text saved in two conversations (lead + inbox copy) is counted once (conversationThread.ts).
 */
import { sql } from "drizzle-orm";
import { attemptTalked } from "./leadFollowUpRules";
import { leadPhoneKey, listLeadCalls, NEW_LEAD_SOURCES, type StoredAttempt } from "./leadCallStore";
import { listFollowUpTextsForPhones, type FollowUpTextRow } from "./leadFollowUpTextJob";
import { isThumbtackRelayNotice, threadMessages } from "./conversationThread";
import type { ConversationMessage } from "./leadFollowUpTexts";
import { followUpFor, listAllOpenLeadFollowUps, type StoredFollowUp } from "./leadFollowUpStore";
import { samePhone10 } from "./phone10";

interface Executor { execute(query: any): Promise<any> }

const MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
/** Messages and calls up to this long before the lead arrived still belong to it (clock differences between systems). */
const BEFORE_LEAD_MS = 10 * MINUTE;
/** Lead-source conversations of the same phone this close to the newest one are one lead (a form, then a Thumbtack text). */
const SAME_LEAD_WINDOW_MS = 7 * DAY;
const INTERNAL_NUMBERS = new Set(["2028519290"]);
const LOST_STAGES = new Set(["LOST", "NOT_INTERESTED"]);

export const LEAD_REVIEW_LIMITS = [30, 60, 90] as const;

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const num = (value: unknown): number | null => value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const text = (value: unknown, max = 255): string | null => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : parsed;
};
const phoneVariants = (keys: string[]) => Array.from(new Set(keys.flatMap(key => [`+1${key}`, key, `1${key}`])));

// ─── What one lead looks like ──────────────────────────────────────────────────

export interface ReviewLink { kind: "book" | "pay"; atMs: number; stage: string | null; totalCents: number | null }

export interface ReviewLeadInput {
  key: string;
  name: string | null;
  source: string | null;
  phoneKey: string | null;
  createdAtMs: number;
  stage: string | null;
  isBooked: boolean;
  optedOut: boolean;
  lostReason: string | null;
  quotedPrice: string | null;
  serviceType: string | null;
  bedrooms: string | null;
  bathrooms: string | null;
  returning: boolean;
  messages: ConversationMessage[];
  calls: StoredAttempt[];
  autoTexts: FollowUpTextRow[];
  /** Booking links found in the booking-link records (their stage tells whether the customer opened/finished them). */
  linkRecords: ReviewLink[];
  /** A booking was created for this phone after the lead arrived (not cancelled). */
  bookingAtMs: number | null;
  followUp: StoredFollowUp | null;
}

export type LeadReviewOutcome =
  | "booked" | "opted_out" | "lost" | "waiting_on_us" | "no_contact" | "never_replied"
  | "quiet_after_link" | "quiet_after_price" | "quiet_after_chat";

export const OUTCOME_LABEL: Record<LeadReviewOutcome, string> = {
  booked: "Booked",
  opted_out: "Opted out (STOP)",
  lost: "Lost / not interested",
  waiting_on_us: "Waiting on us (customer wrote last)",
  no_contact: "We never texted or called",
  never_replied: "Never replied to us",
  quiet_after_link: "Went quiet after the booking link",
  quiet_after_price: "Went quiet after the price",
  quiet_after_chat: "Went quiet during the chat",
};
const OUTCOME_ORDER = Object.keys(OUTCOME_LABEL) as LeadReviewOutcome[];

export interface LeadReviewRow {
  key: string;
  firstName: string;
  source: string;
  receivedAtMs: number;
  returning: boolean;
  outcome: LeadReviewOutcome;
  /** Minutes from the lead arriving to our first text or call (null: never). */
  firstContactMin: number | null;
  customerMessages: number;
  ourMessages: number;
  /** Customer texts after our first text or call. */
  replies: number;
  callsOut: number;
  talked: boolean;
  autoTextsSent: number;
  autoTextsPreview: number;
  priceSentAtMs: number | null;
  linkSentAtMs: number | null;
  linkKind: "book" | "pay" | null;
  /** Furthest stage any booking link reached: lead (made), payment_incomplete (started), booked. */
  linkStage: string | null;
  repliedAfterLink: boolean | null;
  /** Our texts and calls after the link (did we chase?). */
  chasesAfterLink: number | null;
  /** Hours since the customer's last text (or since the lead arrived, if they never texted). */
  hoursSinceCustomer: number;
  /** For "quiet" outcomes: hours since the last thing in the conversation. */
  quietHours: number | null;
  openFollowUpDueAtMs: number | null;
  quotedPrice: string | null;
}

export interface LeadReview {
  generatedAtMs: number;
  limit: number;
  leads: number;
  rows: LeadReviewRow[];
  outcomes: Array<{ outcome: LeadReviewOutcome; label: string; count: number }>;
  sources: Array<{ source: string; leads: number; booked: number; replied: number }>;
  medianFirstContactMin: number | null;
  linksSent: number;
  bookedAfterLink: number;
  repliedAfterLink: number;
  quietAfterLinkByAge: Array<{ label: string; count: number }>;
  text: string;
}

// ─── Pure rules (exported for tests) ──────────────────────────────────────────

const LINK_PATTERN = /\/(book|pay)\/[A-Za-z0-9_-]{4,}/i;
const PRICE_PATTERN = /\$\s?\d{2,4}/;

/** The first of our texts that contains a booking (/book/…) or payment (/pay/…) link. */
export function firstLinkMessage(messages: ConversationMessage[]): { atMs: number; kind: "book" | "pay" } | null {
  for (const message of messages) {
    if (message.from !== "us") continue;
    const match = LINK_PATTERN.exec(message.text);
    if (match) return { atMs: message.atMs, kind: match[1].toLowerCase() === "pay" ? "pay" : "book" };
  }
  return null;
}

const STREET_WORDS = "St|Street|Rd|Road|Ave|Av|Avenue|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Pl|Place|Ter|Terrace|Pkwy|Parkway|Cir|Circle|Hwy|Highway|Trl|Trail|Pike|Turnpike|Tpke";
/** Street words that are also everyday words ("no way", "square feet"): only when capitalized. */
const CAPITAL_STREET_WORDS = "Way|Run|Row|Loop|Square";
const addressPattern = (words: string, flags: string) =>
  new RegExp(`\\b\\d{1,6}\\s+(?:[A-Za-z0-9.'-]+\\s+){0,4}?(?:${words})\\b\\.?(?:[^\\n$]{0,60}?\\b\\d{5}(?:-\\d{4})?\\b)?`, flags);
/** "1407 Jefferson Rd., Fort Washington MD 20744" → "[address]" (house number, up to 4 words, a street word, and the
 *  city/state/ZIP that follows on the same line). */
const ADDRESS_PATTERNS = [addressPattern(STREET_WORDS, "gi"), addressPattern(CAPITAL_STREET_WORDS, "g")];
const ZIP_PATTERN = /\b\d{5}(?:-\d{4})?\b/g;

/** Mask what should not be copied around: e-mails, link tokens, street addresses and ZIP codes, and long numbers to
 *  their last 4 digits. */
export function maskForReport(value: string): string {
  return value
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(ADDRESS_PATTERNS[0], "[address]")
    .replace(ADDRESS_PATTERNS[1], "[address]")
    .replace(ZIP_PATTERN, "[zip]")
    .replace(/\/(book|pay)\/[A-Za-z0-9_-]+/gi, (_match, kind: string) => `/${kind}/[link]`)
    .replace(/(?:\+|\()?\d[\d\s().-]{6,}\d/g, match => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 7 ? `…${digits.slice(-4)}` : match;
    });
}

const LINK_STAGE_RANK: Record<string, number> = { lead: 1, payment_incomplete: 2, booked: 3 };

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function reviewLead(lead: ReviewLeadInput, now: number): LeadReviewRow {
  const from = lead.createdAtMs - BEFORE_LEAD_MS;
  const messages = lead.messages.filter(m => m.atMs >= from).sort((a, b) => a.atMs - b.atMs);
  const calls = lead.calls.filter(c => c.startedAtMs >= from).sort((a, b) => a.startedAtMs - b.startedAtMs);
  const outCalls = calls.filter(c => c.direction === "outgoing");
  const ours = messages.filter(m => m.from === "us");
  const theirs = messages.filter(m => m.from === "customer" && !isThumbtackRelayNotice(m.text));
  const firstContactAt = Math.min(ours[0]?.atMs ?? Infinity, outCalls[0]?.startedAtMs ?? Infinity);
  const contacted = Number.isFinite(firstContactAt);
  const replies = contacted ? theirs.filter(m => m.atMs > firstContactAt).length : 0;
  const talked = calls.some(c => attemptTalked(c, now));

  const textLink = firstLinkMessage(messages);
  const recordLinks = lead.linkRecords.filter(l => l.atMs >= from).sort((a, b) => a.atMs - b.atMs);
  const linkAt = Math.min(textLink?.atMs ?? Infinity, recordLinks[0]?.atMs ?? Infinity);
  const linkSentAtMs = Number.isFinite(linkAt) ? linkAt : null;
  const linkKind = textLink && textLink.atMs === linkSentAtMs ? textLink.kind : recordLinks[0]?.kind ?? textLink?.kind ?? null;
  const linkStage = recordLinks.reduce<string | null>((best, l) => l.stage && (LINK_STAGE_RANK[l.stage] ?? 0) > (best ? LINK_STAGE_RANK[best] ?? 0 : 0) ? l.stage : best, null);
  const priceMessage = ours.find(m => PRICE_PATTERN.test(m.text));

  const lastCustomerAt = theirs.at(-1)?.atMs ?? null;
  const lastOurAt = Math.max(ours.at(-1)?.atMs ?? -Infinity, outCalls.at(-1)?.startedAtMs ?? -Infinity);
  const lastAnything = Math.max(lastCustomerAt ?? -Infinity, lastOurAt, calls.at(-1)?.startedAtMs ?? -Infinity, lead.createdAtMs);
  const booked = lead.isBooked || lead.bookingAtMs !== null || linkStage === "booked";
  const lost = LOST_STAGES.has(lead.stage ?? "") || !!lead.lostReason || calls.some(c => c.result === "not_interested");
  const engaged = replies > 0 || talked;

  let outcome: LeadReviewOutcome;
  if (booked) outcome = "booked";
  else if (lead.optedOut) outcome = "opted_out";
  else if (lost) outcome = "lost";
  else if (lastCustomerAt !== null && lastCustomerAt > lastOurAt) outcome = "waiting_on_us";
  else if (!contacted) outcome = "no_contact";
  else if (!engaged) outcome = "never_replied";
  else if (linkSentAtMs !== null && !(lastCustomerAt !== null && lastCustomerAt > linkSentAtMs)) outcome = "quiet_after_link";
  else if (priceMessage && !(lastCustomerAt !== null && lastCustomerAt > priceMessage.atMs)) outcome = "quiet_after_price";
  else outcome = "quiet_after_chat";

  const sentTexts = lead.autoTexts.filter(t => t.status === "sent").length;
  const previewTexts = lead.autoTexts.filter(t => t.status === "preview").length;
  return {
    key: lead.key,
    firstName: (lead.name ?? "").trim().split(/\s+/)[0] || "(no name)",
    source: lead.source ?? "unknown",
    receivedAtMs: lead.createdAtMs,
    returning: lead.returning,
    outcome,
    firstContactMin: contacted ? Math.max(0, Math.round((firstContactAt - lead.createdAtMs) / MINUTE)) : null,
    customerMessages: theirs.length,
    ourMessages: ours.length,
    replies,
    callsOut: outCalls.length,
    talked,
    autoTextsSent: sentTexts,
    autoTextsPreview: previewTexts,
    priceSentAtMs: priceMessage?.atMs ?? null,
    linkSentAtMs,
    linkKind,
    linkStage,
    repliedAfterLink: linkSentAtMs === null ? null : theirs.some(m => m.atMs > linkSentAtMs) || calls.some(c => c.startedAtMs > linkSentAtMs && attemptTalked(c, now)),
    chasesAfterLink: linkSentAtMs === null ? null : ours.filter(m => m.atMs > linkSentAtMs + MINUTE).length + outCalls.filter(c => c.startedAtMs > linkSentAtMs).length,
    hoursSinceCustomer: Math.max(0, Math.round((now - (lastCustomerAt ?? lead.createdAtMs)) / HOUR)),
    quietHours: outcome.startsWith("quiet_") || outcome === "never_replied" ? Math.max(0, Math.round((now - lastAnything) / HOUR)) : null,
    openFollowUpDueAtMs: lead.followUp?.dueAtMs ?? null,
    quotedPrice: lead.quotedPrice,
  };
}

const etFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const et = (ms: number) => etFormat.format(new Date(ms));
const hoursText = (hours: number | null) => hours === null ? "—" : hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
const minutesText = (minutes: number | null) => minutes === null ? "never" : minutes < 120 ? `${minutes} min` : hoursText(Math.round(minutes / 60));

function callLine(call: StoredAttempt, now: number): string {
  const how = call.direction === "incoming" ? "Customer called us" : `We called${call.agentName ? ` (${call.agentName})` : ""}`;
  const length = call.durationSec ? `, ${Math.floor(call.durationSec / 60)}m${String(call.durationSec % 60).padStart(2, "0")}s` : "";
  const result = call.result ? `, result: ${call.result}${call.resultNote ? ` — "${maskForReport(call.resultNote)}"` : ""}` : "";
  return `${how}: ${attemptTalked(call, now) ? "talked" : call.outcome}${length}${result}`;
}

const MESSAGE_CHARS = 600;
const EVENTS_PER_LEAD = 60;

function leadSection(lead: ReviewLeadInput, row: LeadReviewRow, now: number): string {
  const from = lead.createdAtMs - BEFORE_LEAD_MS;
  type Event = { atMs: number; line: string };
  const events: Event[] = [
    ...lead.messages.filter(m => m.atMs >= from).map(m => ({ atMs: m.atMs, line: `${m.from === "us" ? "US" : isThumbtackRelayNotice(m.text) ? "THUMBTACK NOTICE (not the customer)" : "CUSTOMER"}: ${maskForReport(m.text).replace(/\s+/g, " ").trim().slice(0, MESSAGE_CHARS)}` })),
    ...lead.calls.filter(c => c.startedAtMs >= from).map(c => ({ atMs: c.startedAtMs, line: `CALL — ${callLine(c, now)}` })),
    ...lead.autoTexts.map(t => ({ atMs: t.sentAtMs ?? t.createdAtMs, line: `AUTO TEXT ${t.step} (${t.status}${t.reason ? `: ${t.reason}` : ""})${t.body ? `: ${maskForReport(t.body).slice(0, MESSAGE_CHARS)}` : ""}` })),
    ...lead.linkRecords.filter(l => l.atMs >= from).map(l => ({ atMs: l.atMs, line: `BOOKING LINK made (${l.kind}), now at stage "${l.stage ?? "?"}"${l.totalCents ? `, first cleaning $${(l.totalCents / 100).toFixed(0)}` : ""}` })),
  ].sort((a, b) => a.atMs - b.atMs);
  const shown = events.slice(-EVENTS_PER_LEAD);
  const details = [lead.serviceType, lead.bedrooms ? `${lead.bedrooms} bed` : null, lead.bathrooms ? `${lead.bathrooms} bath` : null, lead.quotedPrice ? `quoted $${lead.quotedPrice}` : null].filter(Boolean).join(", ");
  const header = [
    `── ${row.firstName} · ${row.source}${row.returning ? " · RETURNING CUSTOMER" : ""} · phone …${lead.phoneKey?.slice(-4) ?? "none"} · arrived ${et(row.receivedAtMs)}`,
    `   Outcome: ${OUTCOME_LABEL[row.outcome]}${row.quietHours !== null ? ` (quiet ${hoursText(row.quietHours)})` : ""}${details ? ` · ${details}` : ""}`,
    `   First contact: ${minutesText(row.firstContactMin)} · texts: ${row.ourMessages} ours / ${row.customerMessages} theirs (${row.replies} replies) · calls out: ${row.callsOut}${row.talked ? " (talked)" : ""} · auto texts: ${row.autoTextsSent} sent, ${row.autoTextsPreview} preview`,
    `   Link: ${row.linkSentAtMs === null ? "none" : `${row.linkKind} link ${et(row.linkSentAtMs)}, stage ${row.linkStage ?? "unknown"}, ${row.repliedAfterLink ? "customer answered after it" : "no answer after it"}, ${row.chasesAfterLink} chase(s) after`}${row.openFollowUpDueAtMs ? ` · open follow-up due ${et(row.openFollowUpDueAtMs)}` : ""}`,
  ];
  if (events.length > shown.length) header.push(`   (${events.length - shown.length} earlier events left out)`);
  return [...header, ...shown.map(e => `   [${et(e.atMs)}] ${e.line}`)].join("\n");
}

/** Pure: the whole report from the leads (newest first). */
export function buildLeadReview(leads: ReviewLeadInput[], limit: number, now: number): LeadReview {
  const rows = leads.map(lead => reviewLead(lead, now));
  const outcomes = OUTCOME_ORDER.map(outcome => ({ outcome, label: OUTCOME_LABEL[outcome], count: rows.filter(r => r.outcome === outcome).length })).filter(o => o.count > 0);
  const bySource = new Map<string, { source: string; leads: number; booked: number; replied: number }>();
  for (const row of rows) {
    const entry = bySource.get(row.source) ?? { source: row.source, leads: 0, booked: 0, replied: 0 };
    entry.leads++; if (row.outcome === "booked") entry.booked++; if (row.replies > 0 || row.talked) entry.replied++;
    bySource.set(row.source, entry);
  }
  const sources = Array.from(bySource.values()).sort((a, b) => b.leads - a.leads);
  const withLink = rows.filter(r => r.linkSentAtMs !== null);
  const quietLink = rows.filter(r => r.outcome === "quiet_after_link");
  const ageBuckets: Array<{ label: string; max: number }> = [
    { label: "under 1 day", max: 24 }, { label: "1–3 days", max: 72 }, { label: "3–7 days", max: 168 }, { label: "over 7 days", max: Infinity },
  ];
  const quietAfterLinkByAge = ageBuckets.map((bucket, index) => ({
    label: bucket.label,
    count: quietLink.filter(r => (r.quietHours ?? 0) < bucket.max && (index === 0 || (r.quietHours ?? 0) >= ageBuckets[index - 1].max)).length,
  }));
  const medianFirstContactMin = median(rows.map(r => r.firstContactMin).filter((m): m is number => m !== null));
  const review: Omit<LeadReview, "text"> = {
    generatedAtMs: now, limit, leads: rows.length, rows, outcomes, sources, medianFirstContactMin,
    linksSent: withLink.length,
    bookedAfterLink: withLink.filter(r => r.outcome === "booked").length,
    repliedAfterLink: withLink.filter(r => r.repliedAfterLink).length,
    quietAfterLinkByAge,
  };

  const lines = [
    `LEAD REVIEW — last ${rows.length} leads (asked for ${limit}) · made ${et(now)} ET · read-only`,
    "",
    "WHERE THEY STOPPED",
    ...outcomes.map(o => `  ${o.label}: ${o.count}`),
    "",
    "BY SOURCE (leads / replied or talked / booked)",
    ...sources.map(s => `  ${s.source}: ${s.leads} / ${s.replied} / ${s.booked}`),
    "",
    `First contact (median): ${minutesText(medianFirstContactMin === null ? null : Math.round(medianFirstContactMin))}`,
    `Booking or payment link sent: ${withLink.length} · customer answered after it: ${review.repliedAfterLink} · booked: ${review.bookedAfterLink}`,
    `Went quiet after the link: ${quietLink.length} (${quietAfterLinkByAge.map(b => `${b.label}: ${b.count}`).join(", ")})`,
    "",
    "LEADS (newest first)",
    "",
    ...leads.map((lead, index) => leadSection(lead, rows[index], now) + "\n"),
  ];
  return { ...review, text: lines.join("\n") };
}

// ─── Reading from the database ────────────────────────────────────────────────

interface SessionRow {
  id: number; phoneKey: string | null; name: string | null; source: string | null; stage: string | null; isBooked: boolean; optedOut: boolean;
  lostReason: string | null; createdAtMs: number; quotedPrice: string | null; serviceType: string | null; bedrooms: string | null; bathrooms: string | null;
}

function sessionRow(row: any): SessionRow {
  return {
    id: Number(row.id), phoneKey: leadPhoneKey(row.leadPhone), name: text(row.leadName), source: text(row.leadSource, 50), stage: text(row.stage, 40),
    isBooked: Number(row.isBooked) === 1, optedOut: Number(row.smsOptOut) === 1, lostReason: text(row.lostReason, 50), createdAtMs: msOf(row.createdAt) ?? 0,
    quotedPrice: text(row.quotedPrice, 20), serviceType: text(row.serviceType, 100), bedrooms: text(row.bedrooms, 50), bathrooms: text(row.bathrooms, 50),
  };
}

/** The newest `limit` leads (one per phone), with everything the report needs. Reads only. */
export async function readLeadReviewInput(db: Executor, limit: number, now = Date.now()): Promise<ReviewLeadInput[]> {
  const leadRows = rowsOf(await db.execute(sql`SELECT id, leadPhone, leadName, leadSource, stage, isBooked, smsOptOut, lostReason, createdAt,
      quotedPrice, serviceType, bedrooms, bathrooms
    FROM conversation_sessions WHERE leadSource IN (${sql.join(NEW_LEAD_SOURCES.map(s => sql`${s}`), sql`, `)})
    ORDER BY createdAt DESC LIMIT ${Math.max(1, limit * 4)}`)).map(sessionRow);

  // One lead per phone: the newest lead conversation, starting at the earliest lead conversation of that phone within 7 days.
  const groups = new Map<string, { newest: SessionRow; sessions: SessionRow[] }>();
  for (const row of leadRows) {
    if (row.phoneKey && INTERNAL_NUMBERS.has(row.phoneKey)) continue;
    const key = row.phoneKey ?? `session:${row.id}`;
    const group = groups.get(key);
    if (!group) { if (groups.size < limit) groups.set(key, { newest: row, sessions: [row] }); continue; }
    if (group.newest.createdAtMs - row.createdAtMs <= SAME_LEAD_WINDOW_MS) group.sessions.push(row);
  }
  if (!groups.size) return [];
  const phoneKeys = Array.from(groups.keys()).filter(key => !key.startsWith("session:"));
  const variants = phoneVariants(phoneKeys).map(p => sql`${p}`);
  const earliestLead = Math.min(...Array.from(groups.values()).map(g => Math.min(...g.sessions.map(s => s.createdAtMs))));
  const sinceMs = earliestLead - DAY;

  // Every conversation of these phones touched since the oldest lead (existing-customer threads too), with messages.
  const historyRows = phoneKeys.length ? rowsOf(await db.execute(sql`SELECT id, leadPhone, isBooked, smsOptOut, stage, lostReason, messageHistory
    FROM conversation_sessions WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND ${samePhone10(phoneVariants(phoneKeys))} AND updatedAt >= ${new Date(sinceMs)}
    ORDER BY updatedAt DESC LIMIT 1000`)) : [];
  const noPhoneIds = Array.from(groups.keys()).filter(key => key.startsWith("session:")).map(key => Number(key.slice("session:".length)));
  const noPhoneRows = noPhoneIds.length ? rowsOf(await db.execute(sql`SELECT id, leadPhone, isBooked, smsOptOut, stage, lostReason, messageHistory
    FROM conversation_sessions WHERE id IN (${sql.join(noPhoneIds.map(id => sql`${id}`), sql`, `)})`)) : [];

  const firstSeen = new Map<string, number>();
  if (phoneKeys.length) {
    for (const row of rowsOf(await db.execute(sql`SELECT leadPhone, MIN(createdAt) AS firstAt FROM conversation_sessions
        WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND ${samePhone10(phoneVariants(phoneKeys))} GROUP BY leadPhone`))) {
      const key = leadPhoneKey(row.leadPhone), at = msOf(row.firstAt);
      if (key && at !== null) firstSeen.set(key, Math.min(firstSeen.get(key) ?? at, at));
    }
  }
  const bookings = new Map<string, number[]>();
  const linkRecords = new Map<string, ReviewLink[]>();
  if (phoneKeys.length) {
    for (const row of rowsOf(await db.execute(sql`SELECT customerPhone, createdAt FROM bookings
        WHERE customerPhone IN (${sql.join(variants, sql`, `)}) AND createdAt >= ${new Date(sinceMs)} AND status NOT IN ('cancelled', 'canceled')`))) {
      const key = leadPhoneKey(row.customerPhone), at = msOf(row.createdAt);
      if (key && at !== null) bookings.set(key, [...(bookings.get(key) ?? []), at]);
    }
    for (const row of rowsOf(await db.execute(sql`SELECT customerPhone, stage, createdAt, firstCleaningTotalCents FROM booking_funnel_records
        WHERE customerPhone IN (${sql.join(variants, sql`, `)}) AND createdAt >= ${new Date(sinceMs)}`))) {
      const key = leadPhoneKey(row.customerPhone), at = msOf(row.createdAt);
      if (key && at !== null) linkRecords.set(key, [...(linkRecords.get(key) ?? []), { kind: "book", atMs: at, stage: text(row.stage, 32), totalCents: num(row.firstCleaningTotalCents) }]);
    }
  }
  const allSessionIds = Array.from(groups.values()).flatMap(g => g.sessions.map(s => s.id));
  const calls = await listLeadCalls(db, { phones: phoneKeys, sessionIds: allSessionIds, sinceMs }, now);
  const autoTexts = phoneKeys.length ? await listFollowUpTextsForPhones(db, phoneKeys, sinceMs) : [];
  const followUps = await listAllOpenLeadFollowUps(db, 500, now);

  const leads: ReviewLeadInput[] = [];
  for (const [key, group] of Array.from(groups.entries())) {
    const phoneKey = key.startsWith("session:") ? null : key;
    const createdAtMs = Math.min(...group.sessions.map(s => s.createdAtMs));
    const sessionIds = new Set(group.sessions.map(s => s.id));
    const related = phoneKey ? historyRows.filter(r => leadPhoneKey(r.leadPhone) === phoneKey) : noPhoneRows.filter(r => sessionIds.has(Number(r.id)));
    const messages: ConversationMessage[] = threadMessages(related.map(row => row.messageHistory)).map(({ from, atMs, text }) => ({ from, atMs, text }));
    const isBooked = group.sessions.some(s => s.isBooked) || related.some(r => Number(r.isBooked) === 1);
    const optedOut = group.sessions.some(s => s.optedOut) || related.some(r => Number(r.smsOptOut) === 1);
    const lostRow = related.find(r => LOST_STAGES.has(String(r.stage)) || text(r.lostReason, 50));
    const first = phoneKey ? firstSeen.get(phoneKey) : undefined;
    const bookingAtMs = phoneKey ? (bookings.get(phoneKey) ?? []).filter(at => at >= createdAtMs - BEFORE_LEAD_MS).sort((a, b) => a - b)[0] ?? null : null;
    leads.push({
      key, name: group.newest.name, source: group.newest.source, phoneKey, createdAtMs,
      stage: lostRow ? String(lostRow.stage) : group.newest.stage, isBooked, optedOut,
      lostReason: group.sessions.find(s => s.lostReason)?.lostReason ?? (lostRow ? text(lostRow.lostReason, 50) : null),
      quotedPrice: group.newest.quotedPrice, serviceType: group.newest.serviceType, bedrooms: group.newest.bedrooms, bathrooms: group.newest.bathrooms,
      returning: first !== undefined && first < createdAtMs - DAY,
      messages: messages.sort((a, b) => a.atMs - b.atMs),
      calls: calls.filter(c => (phoneKey && leadPhoneKey(c.leadPhone) === phoneKey) || (c.sessionId !== null && sessionIds.has(c.sessionId))),
      autoTexts: phoneKey ? autoTexts.filter(t => t.leadPhone === phoneKey) : [],
      linkRecords: phoneKey ? linkRecords.get(phoneKey) ?? [] : [],
      bookingAtMs,
      followUp: followUpFor(followUps, group.newest.id, phoneKey),
    });
  }
  return leads;
}

/** The report, admins only (see leadBoardRouter). Reads only. */
export async function runLeadReview(db: Executor, limit: number, now = Date.now()): Promise<LeadReview & { tookMs: number }> {
  const started = Date.now();
  const safeLimit = Math.max(10, Math.min(100, Math.floor(limit)));
  const review = buildLeadReview(await readLeadReviewInput(db, safeLimit, now), safeLimit, now);
  return { ...review, tookMs: Date.now() - started };
}
