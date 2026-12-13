import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { bookings, leadflowJobs } from "../drizzle/schema";
import { PUBLIC_BOOKING_PRICED_EXTRAS } from "../shared/publicBookingPricing";
import { effectiveNativeVisitAmount, parseNativeBookingManualAmounts } from "../shared/nativeBookingManualAmounts";
import { isOpenVisit } from "./bookingLifecycleService";
import { COMPLETED_VISIT_MESSAGE, portalCompletedJobIds } from "./completedVisitLock";
import { updateNativeBookingManualAmount, type NativeBookingManualAmountActor, type NativeBookingManualAmountTx } from "./nativeBookingManualAmountService";

/**
 * Extras on one appointment of a recurring booking (owner, 2026-12-07): by default the selected appointment only; staff can
 * choose this and future appointments (those the schedule adds later included). Each appointment keeps its own other
 * extras and its own price, which changes only by its own extras difference (list price), through the same function as
 * Edit price. The booking's own extras are not changed. Nothing is charged; payment holds and charges are not touched.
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
  // A visit the team completed in the portal is locked (owner, 2026-12-13): refused when chosen, skipped with "this and future".
  const portalCompleted = await portalCompletedJobIds(tx, jobs.map(row => row.id));
  if (portalCompleted.has(job!.id)) fail("BAD_REQUEST", COMPLETED_VISIT_MESSAGE);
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
  const added = Array.from(after.keys()).filter(id => !before.has(id));
  const removed = Array.from(before.keys()).filter(id => !after.has(id));
  // This appointment, and (this and future) each later upcoming appointment, each with its own extras and price kept.
  const targets = (input.scope === "future" ? jobs.filter(row => row.id === job!.id || (row.jobDate > job!.jobDate && isOpenVisit(row, today) && !portalCompleted.has(row.id))) : [job!])
    .sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
  /** The change for one appointment: an extra it already has is not added (or charged) again; one it lacks is not removed. */
  const changeFor = (row: typeof job) => {
    const own = idsOf(row!.extras);
    let deltaCents = 0;
    for (const id of Array.from(new Set([...Array.from(before.keys()), ...Array.from(after.keys())]))) {
      // The quantity this appointment has now: the selected one as staff saw it; another one as the drawer shows it.
      const had = row!.id === job!.id ? before.get(id) ?? 0 : own.includes(id) ? booking!.extras.find(extra => extra.id === id)?.quantity ?? 1 : 0;
      const next = !after.has(id) ? 0 : before.has(id) ? (had > 0 ? after.get(id)! : 0) : (had > 0 ? had : after.get(id)!);
      if (next !== had) deltaCents += (next - had) * unitPrice(id);
    }
    const ids = own.filter(id => !removed.includes(id));
    for (const id of added) if (!ids.includes(id)) ids.push(id);
    return { deltaCents, extras: JSON.stringify(ids.sort()) };
  };
  const changes = targets.map(row => ({ row: row!, ...changeFor(row) }));
  const now = new Date();
  for (const { row, extras } of changes) if (extras !== (row.extras ?? "[]"))
    await tx.update(leadflowJobs).set({ extras, updatedAt: now }).where(eq(leadflowJobs.id, row.id));

  // The price: each appointment's own current price (as Edit price reads it) plus its own extras difference, through the
  // same function as Edit price. With this and future, appointments the schedule adds later copy the last appointment's
  // extras; they get the same difference through Edit price's "This and all future" on that last appointment.
  const onBookingDate = jobs.filter(row => row.jobDate === booking!.requestedLocalDate);
  const currentOf = (row: typeof job) => onBookingDate.length === 1 && onBookingDate[0].id === row!.id
    ? effectiveNativeVisitAmount(booking!, row!.jobDate, { jobId: row!.id, firstVisit: true }) : row!.jobTotalCents ?? 0;
  const carriesSchedule = (row: typeof job) => row!.nextOccurrenceCreatedAt === null && !["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(row!.bookingStatus.trim().toLowerCase());
  const tails = jobs.filter(carriesSchedule);
  const tail = input.scope === "future" && tails.length === 1 ? changes.find(change => change.row.id === tails[0].id) ?? null : null;
  let revision = parseNativeBookingManualAmounts(booking!.manualAmountOverrides)?.revision ?? 0;
  const setPrice = async (row: NonNullable<typeof job>, from: number, to: number, scope: "visit" | "subsequent") => {
    revision = (await updateNativeBookingManualAmount(tx, { bookingId: booking!.id, expectedDate: row.jobDate, expectedAmountCents: from,
      expectedRevision: revision, amountCents: Math.max(0, to), scope, requestId: crypto.randomUUID() }, actor, { portalCompletedJobIds: portalCompleted })).manualAmountRevision;
  };
  for (const { row, deltaCents } of changes) {
    if (deltaCents === 0) continue;
    const current = currentOf(row);
    if (tail && tail.row.id === row.id) {
      // What a newly added appointment costs today, plus the difference; then this appointment's own price plus the difference.
      const newVisit = booking!.manualAmountOverrides != null ? effectiveNativeVisitAmount(booking!, row.jobDate, { firstVisit: false })
        : booking!.futureVisitTotalCents ?? row.jobTotalCents ?? 0;
      await setPrice(row, current, newVisit + deltaCents, "subsequent");
      if (newVisit !== current) await setPrice(row, Math.max(0, newVisit + deltaCents), current + deltaCents, "visit");
    } else await setPrice(row, current, current + deltaCents, "visit");
  }
  const [saved] = await tx.select({ extras: leadflowJobs.extras, jobTotalCents: leadflowJobs.jobTotalCents }).from(leadflowJobs)
    .where(and(eq(leadflowJobs.id, job!.id), eq(leadflowJobs.bookingId, booking!.id))).limit(1);
  return { jobId: job!.id, extras: idsOf(saved?.extras ?? null), amountCents: saved?.jobTotalCents ?? null, deltaCents: changes.find(change => change.row.id === job!.id)?.deltaCents ?? 0 };
}
