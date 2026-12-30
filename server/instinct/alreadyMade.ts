// A change a customer asked for that LeadFlow left to staff ("Skip January 30") and that was then made another way: in the Booking
// CRM, or on another card (owner-approved 2026-12-30, "Investigate the seven cards that none of these fixes help"). The card
// never noticed, so the step stayed open. Here the schedule itself is read, in the same 15-minute check as ./changeFlags, no AI:
// - only a skip, a cancellation or a move of one cleaning, asked for at least 15 minutes ago and never made from this card;
// - ticked only when the schedule shows exactly that result now, never because time passed;
// - the change is set aside as "dismissed" with its history (as staff's own Dismiss does), so nobody makes it a second time;
// - when no text of ours since then names the date, "tell the customer" becomes a step in its place.
import { eq, inArray, sql } from "drizzle-orm";
import { bookings, leadflowJobs } from "../../drizzle/schema";
import { bookingActionKey, bookingActionRecordSchema, dismissedBookingActionKey, formatBookingDate, type BookingActionRecord } from "../../shared/claudeBookingActions";
import { changePartIdOf, type CustomerTask, type TaskActor } from "../../shared/claudeCustomerTasks";
import { operationalBookingLocalTime } from "../bookingRescheduleService";
import { normalizePhone } from "../utils/phone";
import type { BookingActionDb } from "./claudeBookingActions";

export const ASKED_LONG_ENOUGH_MS = 15 * 60_000;
const CANCELLED = new Set(["cancelled", "canceled"]), OFF = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27"]);
const rowsOf = (result: unknown): Record<string, any>[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : (result as Record<string, any>[]) ?? []);
const decode = (value: unknown): any => { if (typeof value !== "string") return value; try { return JSON.parse(value); } catch { return null; } };
const askedAt = (record: BookingActionRecord) => record.history[0]?.at ?? Infinity;

/** What the schedule shows already, in words; null when the change isn't (exactly) there. */
export async function alreadyMade(db: Pick<BookingActionDb, "select">, customerPhone: string | null, record: BookingActionRecord, nowMs: number): Promise<string | null> {
  const { type, visitDate, newDate, newTime, scope, jobId } = record.request, phone = customerPhone ? normalizePhone(customerPhone) : null;
  if (!phone || record.status !== "proposed" || record.source !== "claude" || record.execution || nowMs - askedAt(record) < ASKED_LONG_ENOUGH_MS) return null;
  if (scope === "future" || !["skip_visit", "cancel_visit", "reschedule_visit"].includes(type)) return null;
  const own = await db.select({ id: bookings.id, zone: bookings.requestedTimeZone }).from(bookings).where(eq(bookings.customerPhone, phone));
  if (!own.length) return null;
  const visits = (await db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, date: leadflowJobs.jobDate, status: leadflowJobs.bookingStatus, at: leadflowJobs.serviceDateTime }).from(leadflowJobs)
    .where(inArray(leadflowJobs.bookingId, own.map(row => row.id)))).map(visit => ({ ...visit, status: visit.status.trim().toLowerCase() }));
  const on = (date: string) => visits.filter(visit => visit.date === date), active = (date: string) => on(date).filter(visit => !OFF.has(visit.status));
  if (type !== "reschedule_visit") {
    const there = jobId === null ? on(visitDate) : on(visitDate).filter(visit => visit.id === jobId);
    return there.some(visit => CANCELLED.has(visit.status)) && !active(visitDate).length ? `the ${formatBookingDate(visitDate)} cleaning is off the schedule` : null;
  }
  if (!newDate || active(visitDate).length) return null;
  const moved = active(newDate).filter(visit => visit.status !== "completed" && (jobId === null || visit.id === jobId)
    && (!newTime || operationalBookingLocalTime(visit.at, own.find(row => row.id === visit.bookingId)?.zone || "America/New_York") === newTime));
  return moved.length === 1 ? `the cleaning is on ${formatBookingDate(newDate)} now` : null;
}

/** Ticks the change's step on the card (inside the caller's transaction). `told`: a text of ours since then names the date.
 * False when the change was made, dismissed or edited meanwhile: nothing is touched then. */
export async function tickAlreadyMade(tx: { execute: (query: any) => Promise<unknown> }, card: CustomerTask, record: BookingActionRecord, found: string, told: boolean, by: TaskActor, now: number): Promise<boolean> {
  const step = card.items.find(item => record.taskId === card.id ? item.id === record.itemId : changePartIdOf(item.id) === record.taskId);
  if (!step) return false;
  const [row] = rowsOf(await tx.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE activeDedupKey = ${bookingActionKey(record.taskId)} FOR UPDATE`));
  const fresh = bookingActionRecordSchema.safeParse(decode(row?.metadata)).data;
  if (!fresh || fresh.status !== "proposed" || fresh.revision !== record.revision) return false;
  const next = bookingActionRecordSchema.parse({ ...fresh, history: [...fresh.history, { action: "dismissed", actor: by, at: now, note: `Already made another way: ${found}` }] });
  await tx.execute(sql`UPDATE ops_chat_messages SET metadata = ${JSON.stringify(next)}, activeDedupKey = ${dismissedBookingActionKey(record.taskId, now)}, cardStatus = 'dismissed', lastActivityAt = ${now} WHERE id = ${row!.id}`);
  if (!step.completedBy) {
    step.title = `${step.title} (already done: ${found})`; step.completedBy = { id: by.id, name: by.name }; step.completedAt = now;
    card.activity.push({ action: "item_completed", actor: { id: by.id, name: by.name }, at: now, note: step.id });
  }
  const id = `tell-${record.taskId}`;
  if (!told && !card.items.some(item => item.id === id)) card.items.push({ id, title: `Tell the customer: ${found}`, evidenceQuote: record.request.evidenceQuote || step.evidenceQuote, completedBy: null, completedAt: null });
  return true;
}
