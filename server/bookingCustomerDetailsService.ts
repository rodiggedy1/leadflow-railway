// Booking CRM "Edit details" (owner, 2026-12-16): fix a typo in the customer's name, address or email.
// The booking, its online-booking record and its upcoming open appointments take the new values; past and completed
// appointments keep what they had. The phone number is not editable here (the AI and the customer portal find the customer
// by phone). Nothing is texted, emailed or charged, and Stripe is not touched.
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { bookingFunnelRecords, bookings, leadflowJobs } from "../drizzle/schema";
import { isOpenVisit } from "./bookingLifecycleService";
import { portalCompletedJobIds } from "./completedVisitLock";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const updateBookingCustomerDetailsInputSchema = z.object({
  bookingId: z.number().int().positive(),
  customerName: z.string().trim().min(1, "Enter the customer's name.").max(255),
  customerEmail: z.string().trim().max(320).refine(value => value === "" || EMAIL.test(value), "Enter a valid email address."),
  address: z.string().trim().min(1, "Enter the address.").max(500),
}).strict();
export type UpdateBookingCustomerDetailsInput = z.infer<typeof updateBookingCustomerDetailsInputSchema>;

export class BookingCustomerDetailsError extends Error {}

type Tx = any;

export async function updateBookingCustomerDetails(tx: Tx, input: UpdateBookingCustomerDetailsInput, today: string, now = new Date()) {
  const [row] = await tx.select({ id: bookings.id, customerName: bookings.customerName, customerEmail: bookings.customerEmail, address: bookings.address })
    .from(bookings).where(eq(bookings.id, input.bookingId)).for("update").limit(1);
  if (!row) throw new BookingCustomerDetailsError("Booking not found.");
  const next = { customerName: input.customerName, customerEmail: input.customerEmail, address: input.address };
  if (row.customerName === next.customerName && (row.customerEmail ?? "") === next.customerEmail && row.address === next.address) {
    return { changed: false, updatedVisits: 0 };
  }
  await tx.update(bookings).set({ ...next, updatedAt: now }).where(eq(bookings.id, input.bookingId));
  await tx.update(bookingFunnelRecords).set({ ...next, customerEmail: next.customerEmail || null, updatedAt: now })
    .where(eq(bookingFunnelRecords.bookingId, input.bookingId));
  // Upcoming open appointments only (today and later, not completed, cancelled or completed in the team app).
  const visits: Array<{ id: number; jobDate: string; bookingStatus: string }> = await tx
    .select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus })
    .from(leadflowJobs).where(eq(leadflowJobs.bookingId, input.bookingId));
  const locked = await portalCompletedJobIds(tx, visits.map(visit => visit.id));
  const open = visits.filter(visit => isOpenVisit(visit, today) && !locked.has(visit.id)).map(visit => visit.id);
  if (open.length) {
    await tx.update(leadflowJobs).set({ customerName: next.customerName, customerEmail: next.customerEmail || null, jobAddress: next.address })
      .where(and(eq(leadflowJobs.bookingId, input.bookingId), inArray(leadflowJobs.id, open)));
  }
  return { changed: true, updatedVisits: open.length };
}
