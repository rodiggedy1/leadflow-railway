import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { bookings, leadflowJobs } from "../drizzle/schema";
import { PUBLIC_BOOKING_PRICED_EXTRAS } from "../shared/publicBookingPricing";
import { effectiveNativeVisitAmount, parseNativeBookingManualAmounts } from "../shared/nativeBookingManualAmounts";
import { isOpenVisit } from "./bookingLifecycleService";
import { updateNativeBookingManualAmount, type NativeBookingManualAmountActor, type NativeBookingManualAmountTx } from "./nativeBookingManualAmountService";

/**
 * Extras on one appointment of a recurring booking (owner, 2026-12-07): by default the selected appointment only; staff can
 * choose this and future appointments. The appointment's extras change, and its price changes by the extras' list price
 * through the same function as Edit price ("This appointment" or "This and all future"), as the AI extras change does.
 * Other appointments keep their own extras; the booking's own extras and prices are not changed. Nothing is charged.
 */
const selection = z.array(z.object({ id: z.string().trim().min(1).max(80), quantity: z.number().int().min(1).max(50) })).max(20);
export const updateAppointmentExtrasInputSchema = z.object({
  bookingId: z.number().int().positive(),
  jobId: z.number().int().positive(),
  /** The extras staff saw on the appointment, so a change made meanwhile is never overwritten. */
  previous: selection,
  extras: selection,
  scope: z.enum(["visit", "future"]),
}).strict();
export type UpdateAppointmentExtrasInput = z.infer<typeof updateAppointmentExtrasInputSchema>;

const fail = (code: "NOT_FOUND" | "CONFLICT" | "BAD_REQUEST", message: string): never => { throw new TRPCError({ code, message }); };
const idsOf = (value: string | null): string[] => {
  try { const list = JSON.parse(value ?? "[]"); return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : []; } catch { return []; }
};
const sameIds = (left: string[], right: string[]) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

export async function updateAppointmentExtras(tx: NativeBookingManualAmountTx, rawInput: UpdateAppointmentExtrasInput, actor: NativeBookingManualAmountActor, today: string) {
  const input = updateAppointmentExtrasInputSchema.parse(rawInput);
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1).for("update");
  if (!booking) fail("NOT_FOUND", "Booking not found.");
  if (booking!.recurrence === "one-time") fail("BAD_REQUEST", "A one-time booking's extras are saved with the booking.");
  const jobs = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, input.bookingId)).for("update");
  const job = jobs.find(row => row.id === input.jobId);
  if (!job) fail("NOT_FOUND", "Appointment not found on this booking.");
  if (!isOpenVisit(job!, today)) fail("CONFLICT", "Only an upcoming appointment's extras can be changed.");
  if (!sameIds(idsOf(job!.extras), input.previous.map(extra => extra.id)))
    fail("CONFLICT", "This appointment's extras were changed by someone else. Reload the booking and try again.");

  const before = new Map(input.previous.map(extra => [extra.id, extra.quantity]));
  const after = new Map(input.extras.map(extra => [extra.id, extra.quantity]));
  const unitPrice = (id: string) => {
    const catalog = PUBLIC_BOOKING_PRICED_EXTRAS[id];
    const own = booking!.extras.find(extra => extra.id === id);
    if (!catalog && !own) fail("BAD_REQUEST", "Unsupported booking extra.");
    return catalog ? catalog.unitPrice * 100 : own!.unitPriceCents;
  };
  let deltaCents = 0;
  for (const id of Array.from(new Set([...Array.from(before.keys()), ...Array.from(after.keys())])))
    deltaCents += ((after.get(id) ?? 0) - (before.get(id) ?? 0)) * unitPrice(id);
  const added = Array.from(after.keys()).filter(id => !before.has(id));
  const removed = Array.from(before.keys()).filter(id => !after.has(id));

  // The extras: this appointment, and (this and future) each later upcoming appointment with its own extras kept.
  const now = new Date();
  const targets = input.scope === "future" ? jobs.filter(row => row.id === job!.id || (row.jobDate > job!.jobDate && isOpenVisit(row, today))) : [job!];
  for (const row of targets) {
    const ids = idsOf(row.extras).filter(id => !removed.includes(id));
    for (const id of added) if (!ids.includes(id)) ids.push(id);
    const next = JSON.stringify(ids.sort());
    if (next !== (row.extras ?? "[]")) await tx.update(leadflowJobs).set({ extras: next, updatedAt: now }).where(eq(leadflowJobs.id, row.id));
  }

  // The price: the appointment's current price (as Edit price reads it) plus the extras' list price.
  if (deltaCents !== 0) {
    const onBookingDate = jobs.filter(row => row.jobDate === booking!.requestedLocalDate);
    const current = onBookingDate.length === 1 && onBookingDate[0].id === job!.id
      ? effectiveNativeVisitAmount(booking!, job!.jobDate, { jobId: job!.id, firstVisit: true })
      : job!.jobTotalCents ?? 0;
    await updateNativeBookingManualAmount(tx, {
      bookingId: booking!.id, expectedDate: job!.jobDate, expectedAmountCents: current,
      expectedRevision: parseNativeBookingManualAmounts(booking!.manualAmountOverrides)?.revision ?? 0,
      amountCents: Math.max(0, current + deltaCents), scope: input.scope === "future" ? "subsequent" : "visit", requestId: crypto.randomUUID(),
    }, actor);
  }
  const [saved] = await tx.select({ extras: leadflowJobs.extras, jobTotalCents: leadflowJobs.jobTotalCents }).from(leadflowJobs)
    .where(and(eq(leadflowJobs.id, job!.id), eq(leadflowJobs.bookingId, booking!.id))).limit(1);
  return { jobId: job!.id, extras: idsOf(saved?.extras ?? null), amountCents: saved?.jobTotalCents ?? null, deltaCents };
}
