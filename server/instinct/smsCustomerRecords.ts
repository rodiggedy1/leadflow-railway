import { sql } from "drizzle-orm";
import { z } from "zod";
import { CLAUDE_CUSTOMER_TASK_ACTION } from "../../shared/claudeCustomerTasks";
import { projectThumbtackNativeLead } from "../../shared/thumbtackNativeLead";
import type { getDb } from "../db";
import type { ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import type { VoiceBookingContextBooking, VoiceCustomerBookingContext } from "./voiceCustomerBookingContext";

/** Saved records sent to Claude with an SMS, alongside the recent messages. Read-only; context only. */
export interface SmsCustomerRecords {
  openStaffTasks: Array<{ title: string; status: "unclaimed" | "claimed"; createdOn?: string; items: Array<{ title: string; done: boolean }> }> | null;
  bookingContext: Record<string, unknown> | null;
  /** Saved records that could not be read for this message. */
  unavailableRecords: Array<"openStaffTasks" | "bookings">;
  /** This number has an earlier LeadFlow booking (book again by text, owner 2026-12-01): only then does the AI get the
   * book-again instruction. Not sent to the AI as data. A failed or missing read means no. */
  returningCustomer?: boolean;
  /** The customer's own Thumbtack request (owner, 2026-12-08): their description and answers exactly as Thumbtack sent
   * them, plus the address they gave. Shown to Instinct as the customer's first message, so its details can be used for
   * the quote; anything missing is still asked. Only for leads that came in through Thumbtack. */
  leadRequest?: string;
}

/** Same value as THUMBTACK_FIRST_RESPONSE_CAPABILITY (claudeThumbtackFirstResponse.ts; a test keeps them equal). */
export const THUMBTACK_REQUEST_CAPABILITY = "claude_thumbtack_first_response_v1";
/** The Thumbtack ID our Thumbtack lead conversations save ("Thumbtack ID: <negotiation ID>"), both when the first text goes
 * out automatically (claudeThumbtackFirstResponseStore.ts) and when staff claim the lead (thumbtackNativeClaim.ts). */
export function thumbtackIdFromLead(barkQA: unknown): string | null {
  if (typeof barkQA !== "string") return null;
  const found = Array.from(barkQA.matchAll(/Thumbtack ID:\s*([^|\s]+)/g));
  return found.length ? found[found.length - 1][1].trim() || null : null;
}
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
/** Read-only: the customer's Thumbtack request exactly as Thumbtack sent it to our endpoint (the description and Thumbtack's
 * questions and answers, plus the address), or null.
 * Owner, 2026-12-13: read straight from the endpoint's own record of what Thumbtack sent (webhook_events), never from a copy.
 * The customer's replies are saved in the customer-service copy of the conversation (the Quo webhook keeps every text to our
 * main number there), not in the Thumbtack lead, so the lead is found by the customer's phone: this conversation when it is
 * itself the Thumbtack lead, otherwise the customer's most recent Thumbtack lead, however old. */
export async function readThumbtackRequest(db: Db, sessionId: number, phone?: string | null): Promise<string | null> {
  const digits = typeof phone === "string" && /^\+\d{10,15}$/.test(phone.trim()) ? phone.trim().replace(/\D/g, "").slice(-10) : null;
  const leads = await db.execute(digits
    ? sql`SELECT id, barkQA, address FROM conversation_sessions WHERE leadSource = 'thumbtack'
      AND (id = ${sessionId} OR RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) = ${digits})
      ORDER BY CASE WHEN id = ${sessionId} THEN 0 ELSE 1 END, createdAt DESC, id DESC LIMIT 1`
    : sql`SELECT id, barkQA, address FROM conversation_sessions WHERE id = ${sessionId} AND leadSource = 'thumbtack' LIMIT 1`);
  const lead = ((leads as any)[0] ?? [])[0] as { barkQA?: unknown; address?: unknown } | undefined;
  const thumbtackId = thumbtackIdFromLead(lead?.barkQA);
  if (!thumbtackId) return null;
  const captures = await db.execute(sql`SELECT raw_payload FROM webhook_events WHERE source = 'thumbtack' AND event_type = 'NegotiationCreatedV4'
    AND TRIM(JSON_UNQUOTE(JSON_EXTRACT(raw_payload, '$.data.negotiationID'))) = ${thumbtackId} ORDER BY id ASC LIMIT 1`);
  const capture = ((captures as any)[0] ?? [])[0] as { raw_payload?: unknown } | undefined;
  if (!capture) return null;
  let native: ReturnType<typeof projectThumbtackNativeLead>;
  try { native = projectThumbtackNativeLead(typeof capture.raw_payload === "string" ? JSON.parse(capture.raw_payload) : capture.raw_payload as any); }
  catch { return null; }
  if (!native || native.negotiationId !== thumbtackId) return null;
  const details = (Array.isArray(native.nativeDetails) ? native.nativeDetails : [])
    .map(detail => [text(detail?.question), text(detail?.answer)].filter(Boolean).join(": ")).filter(Boolean);
  const request = [text(native.description), ...details].filter(Boolean).join("\n");
  const address = text(native.address) || text(native.location) || text(lead?.address);
  if (!request && !address) return null;
  return ["My Thumbtack request:", request, address ? `Address: ${address}` : ""].filter(Boolean).join("\n").slice(0, 4000);
}

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const MAX_OPEN_TASKS = 20;
const storedTask = z.object({ task: z.object({
  title: z.string().trim().min(1), status: z.enum(["unclaimed", "claimed", "done"]), receivedAt: z.number().finite().optional(),
  items: z.array(z.object({ title: z.string().trim().min(1), completedAt: z.number().finite().nullable().optional() }).passthrough()),
}).passthrough() }).passthrough();
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

/** Unfinished staff tasks already saved for this exact conversation (unreadable rows are skipped). */
export function openStaffTasksFromRows(rows: Array<Record<string, unknown>>): NonNullable<SmsCustomerRecords["openStaffTasks"]> {
  const open: NonNullable<SmsCustomerRecords["openStaffTasks"]> = [];
  for (const row of rows) {
    let metadata: unknown;
    try { metadata = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; } catch { continue; }
    const parsed = storedTask.safeParse(metadata);
    if (!parsed.success || parsed.data.task.status === "done") continue;
    const task = parsed.data.task;
    open.push({ title: task.title, status: task.status as "unclaimed" | "claimed",
      ...(task.receivedAt !== undefined ? { createdOn: easternDate(task.receivedAt) } : {}),
      items: task.items.map(item => ({ title: item.title, done: item.completedAt != null })) });
    if (open.length === MAX_OPEN_TASKS) break;
  }
  return open;
}

function bookingFields(booking: VoiceBookingContextBooking) {
  return { date: booking.jobDate, ...(booking.serviceTime ? { time: booking.serviceTime } : {}),
    ...(booking.serviceType ? { service: booking.serviceType } : {}), ...(booking.address ? { address: booking.address } : {}),
    ...(booking.teamName ? { team: booking.teamName } : {}) };
}
/** Plain status words for Claude. The existing lookup already lists as upcoming ONLY a confirmed, scheduled visit
 * (cancelled, completed, rescheduled and unverified bookings are never upcoming). */
export function modelBookingContext(context: VoiceCustomerBookingContext): Record<string, unknown> {
  const upcoming = context.upcomingBooking, past = context.previousBooking;
  const recorded = (past?.bookingStatus ?? "").trim().toLowerCase();
  const pastStatus = recorded === "completed" ? "completed" : recorded === "cancelled" || recorded === "canceled" ? "cancelled"
    : recorded === "rescheduled" ? "rescheduled" : "past";
  return {
    customerFound: context.found,
    currentLocalDate: context.currentLocalDate,
    upcomingBooking: upcoming ? { status: "confirmed", timing: upcoming.timing, ...bookingFields(upcoming),
      ...(upcoming.etaInfo ? { arrival: upcoming.etaInfo } : {}) } : null,
    mostRecentPastBooking: past ? { status: pastStatus, ...(past.bookingStatus ? { recordedStatus: past.bookingStatus } : {}), ...bookingFields(past) } : null,
  };
}

type UpcomingVisit = { date: string; time: string | null; recurrence: string; arrivalWindow?: { start: string; end: string } | null;
  serviceName?: string | null; address?: string | null; teamName?: string | null };
const MAX_SCHEDULED_VISITS = 6;
/** The next LeadFlow appointments, plain (owner, 2026-11-30): lets a reschedule be checked against the next cleaning.
 * Each one is a booked appointment on the schedule (owner, 2026-12-01: arrival window, team, address and service too). */
export function scheduledVisitsFor(visits: UpcomingVisit[]) {
  return visits.slice(0, MAX_SCHEDULED_VISITS).map(visit => ({ date: visit.date, ...(visit.time ? { time: visit.time } : {}), frequency: visit.recurrence,
    ...(visit.arrivalWindow ? { arrivalWindow: `${visit.arrivalWindow.start}-${visit.arrivalWindow.end}` } : {}),
    ...(visit.serviceName ? { service: visit.serviceName } : {}), ...(visit.address ? { address: visit.address } : {}),
    team: visit.teamName ?? "not assigned yet" }));
}
/** The upcoming booking Claude is told about (owner, 2026-12-01): LeadFlow's own next appointment when it is the earliest.
 * The older lookup counts a LeadFlow booking only when its status is "confirmed", which booked LeadFlow bookings never
 * have ("needs attention" is their normal booked state), so without this the AI saw no upcoming booking for them. */
export function withLeadflowUpcoming(context: Record<string, unknown>, visits: UpcomingVisit[]): Record<string, unknown> {
  const next = visits[0];
  if (!next) return context;
  const current = context.upcomingBooking as { date?: string } | null | undefined;
  if (current?.date && current.date <= next.date) return context;
  const today = String(context.currentLocalDate ?? "");
  return { ...context, customerFound: true, upcomingBooking: { status: "confirmed", timing: next.date === today ? "today" : "upcoming", date: next.date,
    ...(next.time ? { time: next.time } : {}), ...(next.arrivalWindow ? { arrivalWindow: `${next.arrivalWindow.start}-${next.arrivalWindow.end}` } : {}),
    ...(next.serviceName ? { service: next.serviceName } : {}), ...(next.address ? { address: next.address } : {}),
    team: next.teamName ?? "not assigned yet", frequency: next.recurrence } };
}

/** The customer's upcoming LeadFlow appointments (read-only; the same lookup the booking-change card uses). */
async function readUpcomingVisits(db: Db, phone: string): Promise<UpcomingVisit[]> {
  const { normalizePhone } = await import("../utils/phone");
  const normalized = normalizePhone(phone);
  if (!normalized) return [];
  const { upcomingVisits } = await import("./claudeBookingActions");
  return upcomingVisits(db, normalized, undefined, { includeContinuations: true });
}

/** An earlier LeadFlow booking under this phone (any booking that got past the payment step). Read-only. */
async function readReturningCustomer(db: Db, phone: string): Promise<boolean> {
  const { normalizePhone } = await import("../utils/phone");
  const normalized = normalizePhone(phone);
  if (!normalized) return false;
  const { bookings } = await import("../../drizzle/schema");
  const { and, eq, notInArray } = await import("drizzle-orm");
  const [row] = await db.select({ id: bookings.id }).from(bookings)
    .where(and(eq(bookings.customerPhone, normalized), notInArray(bookings.status, ["pending_payment", "expired"]))).limit(1);
  return Boolean(row);
}

/** Today's live arrival status for Instinct's text replies (gap #5, owner 2026-12-05); null when no cleaning today. */
export async function readTodayArrivalForInstinct(db: Db, phone: string): Promise<Record<string, unknown> | null> {
  const { readTodayArrivalStatus } = await import("./todayArrivalStatus");
  return (await readTodayArrivalStatus(db, phone)).arrival as Record<string, unknown> | null;
}

/** Each lookup is independent: a failed one is reported as unavailable and never blocks the reply. A failed appointment
 * list is simply left out (the booking information above is unchanged). */
export function createSmsCustomerRecordsReader(db: Db, readBookings: (db: Db, phone: string) => Promise<VoiceCustomerBookingContext>,
  readVisits: (db: Db, phone: string) => Promise<UpcomingVisit[]> = readUpcomingVisits,
  readReturning: (db: Db, phone: string) => Promise<boolean> = readReturningCustomer,
  readCard: (db: Db, phone: string) => Promise<Record<string, unknown> | null> = async (db, phone) => (await import("./customerCard")).readCustomerCard(db, phone),
  /** Today's live arrival status: read for customer texts only (the text path passes readTodayArrivalForInstinct). */
  readArrival: (db: Db, phone: string) => Promise<Record<string, unknown> | null> = async () => null,
  /** Cleaner texts and YES confirmations (owner, 2026-12-05): read for texts only (the text path passes both readers). */
  handled: { readCleanerToday?: (db: Db, phone: string) => Promise<Record<string, unknown> | null>;
    readConfirmation?: (db: Db, phone: string) => Promise<Record<string, unknown> | null> } = {},
  /** The Thumbtack request (owner, 2026-12-08): read for texts only (the text path passes readThumbtackRequest). */
  readLeadRequest: (db: Db, sessionId: number, phone: string) => Promise<string | null> = async () => null) {
  return async function readSmsCustomerRecords(binding: ClaudeCustomerSmsGenerationBinding): Promise<SmsCustomerRecords> {
    const [tasks, bookings, visits, returning, card, arrival, cleanerToday, confirmation, leadRequest] = await Promise.allSettled([
      db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE channel = 'command' AND quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION}
        AND sessionId = ${binding.sessionId} ORDER BY id DESC LIMIT 200`).then(result => openStaffTasksFromRows((result as any)[0] ?? [])),
      readBookings(db, binding.fromPhone).then(modelBookingContext),
      readVisits(db, binding.fromPhone),
      readReturning(db, binding.fromPhone),
      readCard(db, binding.fromPhone),
      readArrival(db, binding.fromPhone),
      (handled.readCleanerToday ?? (async () => null))(db, binding.fromPhone),
      (handled.readConfirmation ?? (async () => null))(db, binding.fromPhone),
      readLeadRequest(db, binding.sessionId, binding.fromPhone),
    ]);
    // A failed read is logged and left out (Instinct then asks the customer for the details, as before).
    if (leadRequest.status === "rejected") console.warn(`[InstinctQuote] Thumbtack request unavailable for session ${binding.sessionId}: ${String((leadRequest.reason as Error)?.message ?? leadRequest.reason).slice(0, 200)}`);
    // "Where are the cleaners?" (owner, 2026-12-05): today's live arrival status, only when there is a cleaning today.
    // A failed read is logged and left out (Instinct then has no live status and hands the question to staff).
    if (arrival.status === "rejected") console.warn(`[InstinctETA] today's arrival status unavailable for session ${binding.sessionId}: ${String((arrival.reason as Error)?.message ?? arrival.reason).slice(0, 200)}`);
    // A failed read is logged and left out (Instinct then answers as usual, adding a task when it can't).
    if (cleanerToday.status === "rejected") console.warn(`[InstinctHandled] cleaner's jobs today unavailable for session ${binding.sessionId}: ${String((cleanerToday.reason as Error)?.message ?? cleanerToday.reason).slice(0, 200)}`);
    if (confirmation.status === "rejected") console.warn(`[InstinctHandled] pending confirmation unavailable for session ${binding.sessionId}: ${String((confirmation.reason as Error)?.message ?? confirmation.reason).slice(0, 200)}`);
    const unavailableRecords: SmsCustomerRecords["unavailableRecords"] = [];
    if (tasks.status === "rejected") unavailableRecords.push("openStaffTasks");
    if (bookings.status === "rejected") unavailableRecords.push("bookings");
    const upcoming = visits.status === "fulfilled" ? visits.value : [];
    const scheduled = upcoming.length ? scheduledVisitsFor(upcoming) : null;
    return { openStaffTasks: tasks.status === "fulfilled" ? tasks.value : null,
      // Step 2 (owner, 2026-12-01): the customer card (bookings, prices, payment, last cleaning) when this number has one.
      bookingContext: bookings.status === "fulfilled" ? { ...withLeadflowUpcoming(bookings.value, upcoming), ...(scheduled ? { scheduledVisits: scheduled } : {}),
        ...(card.status === "fulfilled" && card.value ? { customerCard: card.value } : {}),
        ...(arrival.status === "fulfilled" && arrival.value ? { todayArrival: arrival.value } : {}),
        ...(cleanerToday.status === "fulfilled" && cleanerToday.value ? { cleanerToday: cleanerToday.value } : {}),
        ...(confirmation.status === "fulfilled" && confirmation.value ? { appointmentConfirmation: confirmation.value } : {}) } : null, unavailableRecords,
      ...(returning.status === "fulfilled" && returning.value ? { returningCustomer: true } : {}),
      ...(leadRequest.status === "fulfilled" && leadRequest.value ? { leadRequest: leadRequest.value } : {}) };
  };
}
