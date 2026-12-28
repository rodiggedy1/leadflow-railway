/**
 * Text bookings (owner-approved 2026-12-16, option A). When Instinct books a customer by text, the booking is made right away
 * and the customer gets the payment link. Staff get a task only when something may need them:
 *  - the cleaning is today or tomorrow → at booking time: "New text booking: check team & payment";
 *  - otherwise, no card was added 3 hours after booking → "Text booking: no card yet" (from the existing 2-minute Instinct
 *    check, once per booking).
 * Logged as [TextBookingCheck].
 */
import { sql } from "drizzle-orm";
import type { ProposedCustomerTask } from "../../shared/claudeCustomerTasks";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rows = (result: unknown): Record<string, any>[] => (result as any)[0] ?? [];
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const dayLabel = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));

export const TEXT_BOOKING_CHECK_TITLE = "New text booking: check team & payment";
export const TEXT_BOOKING_NO_CARD_TITLE = "Text booking: no card yet";
/** No card this long after booking → a staff task (bookings older than a day are left alone). */
export const NO_CARD_AFTER_MS = 3 * 3_600_000;
const LOOK_BACK_MS = 24 * 3_600_000;

/** Is this cleaning today or tomorrow (New York) as of nowMs? A booking without a date counts as soon (staff check it). */
export function isSoonCleaning(requestedLocalDate: string | undefined, nowMs: number): boolean {
  if (!requestedLocalDate) return true;
  return requestedLocalDate <= easternDate(nowMs + 86_400_000);
}

/** The reply's task for a text booking: the check item for a cleaning today or tomorrow; otherwise the task is unchanged. */
export function textBookingCheckTask(task: ProposedCustomerTask | null, evidenceQuote: string, booking: { publicBookingNumber: string; requestedLocalDate?: string },
  nowMs: number): ProposedCustomerTask | null {
  if (!isSoonCleaning(booking.requestedLocalDate, nowMs)) return task;
  const when = booking.requestedLocalDate ? `${booking.requestedLocalDate === easternDate(nowMs) ? "today" : "tomorrow"} (${dayLabel(booking.requestedLocalDate)})` : "soon";
  const item = { title: `Booked by text for ${when}, booking ${booking.publicBookingNumber}: check a team is free and the card gets added.`, evidenceQuote };
  if (!task) return { title: TEXT_BOOKING_CHECK_TITLE, items: [item] };
  return { ...task, items: [...task.items, item] };
}

/** Instinct's text bookings with no card 3 hours after booking → one staff task each. Never throws for one booking. */
export async function runTextBookingCardChecks(db: Db, nowMs = Date.now()): Promise<{ checked: number; tasks: number }> {
  const { INSTINCT_BOOKING_AGENT_NAME } = await import("./smsQuoteBooking");
  const found = rows(await db.execute(sql`SELECT id, publicBookingNumber, customerPhone, requestedLocalDate, createdAt FROM bookings
    WHERE bookedByAgentName = ${INSTINCT_BOOKING_AGENT_NAME} AND createdAt <= ${new Date(nowMs - NO_CARD_AFTER_MS)} AND createdAt >= ${new Date(nowMs - LOOK_BACK_MS)}
      AND paymentStatus <> 'card_on_file' AND status NOT IN ('cancelled', 'expired') ORDER BY id LIMIT 50`));
  let tasks = 0;
  for (const booking of found) {
    try {
      const createdMs = new Date(booking.createdAt).getTime();
      // Today/tomorrow bookings already got the check task when they were booked.
      if (isSoonCleaning(String(booking.requestedLocalDate ?? ""), createdMs)) continue;
      const dedupKey = `text-booking-card:v1:booking:${Number(booking.id)}`;
      if (rows(await db.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${dedupKey} LIMIT 1`)).length) continue;
      const source = await textBookingSource(db, String(booking.customerPhone ?? ""), createdMs);
      if (!source) { console.log(`[TextBookingCheck] booking ${booking.publicBookingNumber}: no text conversation found (booked on a call?); no task`); continue; }
      const { createInstinctTask } = await import("./etaRequest");
      const id = await createInstinctTask(db, source, { title: TEXT_BOOKING_NO_CARD_TITLE, items: [{
        title: `Booked by text for ${dayLabel(String(booking.requestedLocalDate))}, booking ${booking.publicBookingNumber}, but no card was added 3 hours later. Check with the customer.` }] },
        dedupKey, () => nowMs, { mergeIntoOpenTask: { itemPrefix: "nocard" } }); // joins today's open card (owner, 2026-12-27)
      if (id !== null) { tasks++; console.log(`[TextBookingCheck] booking ${booking.publicBookingNumber}: no card after 3 hours — task #${id}`); }
    } catch (error) {
      console.error(`[TextBookingCheck] booking ${booking.id}: check failed:`, (error instanceof Error ? error.message : String(error)).slice(0, 200));
    }
  }
  return { checked: found.length, tasks };
}

/** The customer text Instinct answered when it made the booking (its reply receipt from around the booking time). */
async function textBookingSource(db: Db, phone: string, createdMs: number) {
  const digits = phone.replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) return null;
  const [receipt] = rows(await db.execute(sql`SELECT resolvedContext FROM madison_sms_drafts WHERE capability = 'claude_customer_reply_v1'
    AND RIGHT(REGEXP_REPLACE(fromPhone, '[^0-9]', ''), 10) = ${digits} AND createdAt >= ${new Date(createdMs - 10 * 60_000)} AND createdAt <= ${new Date(createdMs + 2 * 60_000)}
    ORDER BY id DESC LIMIT 1`));
  if (!receipt) return null;
  try {
    const binding = typeof receipt.resolvedContext === "string" ? JSON.parse(receipt.resolvedContext) : receipt.resolvedContext;
    if (!binding || typeof binding.providerMessageId !== "string" || typeof binding.fromPhone !== "string") return null;
    return (await import("./etaRequest")).sourceFromBinding(binding);
  } catch { return null; }
}
