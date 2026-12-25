/**
 * Step 2 (owner-approved 2026-12-01): the customer card Instinct reads with each text, so it can answer questions about a
 * returning customer's bookings and payments itself instead of making a task.
 *
 * Read-only, from LeadFlow's own records for THIS phone number only: their bookings (service, home size, extras, address,
 * how often, the first, regular and next-cleaning prices), how they pay (card on file shown only as brand and last 4
 * digits; pre-authorized; paid; no card) and their last cleaning. Nothing here changes anything, charges or sends.
 * Bookings still at the website's payment step and expired ones are left out (they were never booked).
 */
import { inArray, eq } from "drizzle-orm";
import { bookingPaymentProfiles, bookings, leadflowJobs } from "../../drizzle/schema";
import type { getDb } from "../db";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { normalizePhone } from "../utils/phone";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type BookingRow = typeof bookings.$inferSelect;
const NOT_BOOKED = new Set(["pending_payment", "expired"]);
const INACTIVE_VISIT = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);
const MAX_BOOKINGS = 3;
const money = (cents: number | null | undefined) => typeof cents === "number" && cents > 0 ? `$${(cents / 100).toFixed(2)}` : null;
const FREQUENCY: Record<string, string> = { "one-time": "one-time", weekly: "every week", biweekly: "every 2 weeks", triweekly: "every 3 weeks",
  fourweekly: "every 4 weeks", monthly: "every month" };

export type CustomerCard = {
  /** The name on their most recent LeadFlow booking (owner, 2026-12-01). */
  name?: string;
  bookings: Array<Record<string, unknown>>;
  lastCleaning: { date: string; price: string | null; team: string | null } | null;
};

/** A booking that still runs: not cancelled or expired, and not a one-time booking already completed (a recurring booking
 * reads "completed" between cleanings, so it still runs). */
const runs = (row: BookingRow) => !["cancelled", "canceled", "expired"].includes(row.status) && !(row.status === "completed" && row.recurrence === "one-time");

/** How the customer pays, in plain words (never a full card number). */
export function paymentWords(booking: Pick<BookingRow, "paymentStatus" | "paymentMethod">, profile: { paymentStatus: string; cardBrand: string | null; cardLast4: string | null } | null): string {
  const card = profile?.cardLast4 ? `${profile.cardBrand ? profile.cardBrand.charAt(0).toUpperCase() + profile.cardBrand.slice(1) : "Card"} ending ${profile.cardLast4}` : null;
  const status = profile?.paymentStatus ?? booking.paymentStatus;
  if (booking.paymentMethod === "cashapp") return status === "captured" ? "paid with Cash App" : "paying with Cash App";
  if (booking.paymentMethod === "invoice" && !card) return "pays by invoice (no card on file)";
  if (status === "captured" || status === "paid") return card ? `paid (${card})` : "paid";
  if (status === "authorized") return card ? `${card}, pre-authorized for the cleaning (charged after it's done)` : "pre-authorized";
  // Owner, 2026-12-23: a customer said their bank cleared the card and Instinct sent the card link a third time.
  if (status === "failed") return `${card ?? "The card"} was declined. If the customer says their bank has cleared it, don't send the card link again: thank them, say we'll try the card again, and make a task for staff to retry it`;
  if (status === "card_on_file") return card ? `${card} on file (charged after the cleaning)` : "card on file";
  return "no card on file yet";
}

export async function readCustomerCard(db: Db, phone: string, today = getEasternBusinessDate()): Promise<CustomerCard | null> {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  const rows = (await db.select().from(bookings).where(eq(bookings.customerPhone, normalized))).filter(row => !NOT_BOOKED.has(row.status));
  if (!rows.length) return null;
  const ids = rows.map(row => row.id);
  const [profiles, jobs] = await Promise.all([
    db.select({ bookingId: bookingPaymentProfiles.bookingId, paymentStatus: bookingPaymentProfiles.paymentStatus, cardBrand: bookingPaymentProfiles.cardBrand,
      cardLast4: bookingPaymentProfiles.cardLast4 }).from(bookingPaymentProfiles).where(inArray(bookingPaymentProfiles.bookingId, ids)),
    db.select({ bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus, jobTotalCents: leadflowJobs.jobTotalCents,
      teamName: leadflowJobs.teamName }).from(leadflowJobs).where(inArray(leadflowJobs.bookingId, ids)),
  ]);
  // Running bookings first (newest first), then the most recent finished ones.
  const ordered = [...rows].sort((a, b) => Number(runs(b)) - Number(runs(a)) || b.id - a.id).slice(0, MAX_BOOKINGS);
  const card = ordered.map(row => {
    const own = jobs.filter(job => job.bookingId === row.id);
    const next = own.filter(job => job.jobDate >= today && !INACTIVE_VISIT.has(job.bookingStatus.trim().toLowerCase()) && job.bookingStatus.trim().toLowerCase() !== "completed")
      .sort((a, b) => a.jobDate.localeCompare(b.jobDate))[0];
    const extras = (row.extras ?? []).map(extra => `${extra.label}${extra.quantity > 1 ? ` × ${extra.quantity}` : ""}`);
    return {
      booking: row.publicBookingNumber,
      status: runs(row) ? "active" : row.status === "cancelled" || row.status === "canceled" ? "cancelled" : "finished",
      service: row.serviceName,
      home: [row.bedrooms !== null ? `${row.bedrooms} bed` : null, row.bathrooms !== null ? `${row.bathrooms} bath` : null].filter(Boolean).join(" / ") || null,
      extras: extras.length ? extras : "none",
      address: row.address,
      howOften: FREQUENCY[row.recurrence] ?? row.recurrence,
      firstCleaningPrice: money(row.firstCleaningTotalCents),
      ...(row.recurrence !== "one-time" && money(row.futureVisitTotalCents) ? { regularCleaningPrice: money(row.futureVisitTotalCents) } : {}),
      ...(next ? { nextCleaning: { date: next.jobDate, price: money(next.jobTotalCents) } } : {}),
      payment: paymentWords(row, profiles.find(profile => profile.bookingId === row.id) ?? null),
    };
  });
  const last = jobs.filter(job => job.jobDate <= today && job.bookingStatus.trim().toLowerCase() === "completed").sort((a, b) => b.jobDate.localeCompare(a.jobDate))[0];
  const name = [...rows].sort((x, y) => y.id - x.id).map(row => row.customerName?.trim()).find(Boolean);
  return { ...(name ? { name } : {}), bookings: card, lastCleaning: last ? { date: last.jobDate, price: money(last.jobTotalCents), team: last.teamName ?? null } : null };
}
