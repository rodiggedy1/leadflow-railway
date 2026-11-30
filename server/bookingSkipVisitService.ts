/**
 * Booking CRM "Skip this visit" (owner-approved 2026-11-30): skips ONE visit of a recurring native booking and keeps the
 * schedule going, using exactly the existing skip rules (planVisitChange / applyVisitChange, the same ones LeadFlow AI and
 * the booking-change card use). "Cancel booking" still ends the whole booking. Nothing is sent; prices, payments and
 * completed visits are untouched.
 */
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { bookings, cleanerPortalJobProgress, leadflowJobs } from "../drizzle/schema";
import { isRecurringBookingFrequency } from "../shared/bookingReschedule";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import { applyVisitChange, planVisitChange } from "./bookingVisitChangeService";
import type { getDb } from "./db";
import { getEasternBusinessDate } from "./leadflowJobsService";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export async function skipNativeVisit(db: Db, input: { bookingId: number; jobId: number; actorAgentId: number | null }, today = getEasternBusinessDate()) {
  return db.transaction(async tx => {
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1).for("update");
    if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
    const bookingJobs = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id)).for("update");
    const job = bookingJobs.find(row => row.id === input.jobId);
    if (!job) throw new TRPCError({ code: "NOT_FOUND", message: "This appointment does not belong to the booking." });
    const refuse = (message: string): never => { throw new TRPCError({ code: "BAD_REQUEST", message }); };
    if (["cancelled", "canceled"].includes(booking.status.trim().toLowerCase())) refuse("The booking is cancelled.");
    if (booking.recurrence === "one-time" || !isRecurringBookingFrequency(job.frequency)) refuse("Only a visit of a recurring booking can be skipped. Use Cancel booking for a one-time booking.");
    if (job.jobDate < today) refuse("This visit is in the past.");
    if (job.jobDate === booking.requestedLocalDate) refuse("This is the booking's own date (its first visit). Reschedule it, or cancel the booking.");
    const [progress] = await tx.select({ startedAt: cleanerPortalJobProgress.startedAt, jobStatus: cleanerPortalJobProgress.jobStatus })
      .from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, job.id)).limit(1);
    if (progress && (progress.startedAt !== null || !["assigned", "new", "not_started"].includes(progress.jobStatus))) refuse("The team has already started this visit.");
    const timeZone = booking.requestedTimeZone || "America/New_York";
    const previousTime = operationalBookingLocalTime(job.serviceDateTime, timeZone) ?? booking.requestedLocalTime;
    const plan = await planVisitChange(tx, { kind: "skip_visit", scope: "visit", booking, job, bookingJobs, today, previousTime, timeZone,
      instructions: null, team: null, forUpdate: true });
    if (plan.manual.length) refuse(plan.manual.join(" "));
    const outcome = await applyVisitChange(tx, plan, { booking, instructions: null, team: null, actorAgentId: input.actorAgentId, now: new Date() });
    const [after] = await tx.select({ bookingStatus: leadflowJobs.bookingStatus }).from(leadflowJobs).where(and(eq(leadflowJobs.id, job.id), eq(leadflowJobs.bookingId, booking.id)));
    if (after?.bookingStatus !== "cancelled") throw new Error("The visit could not be skipped.");
    return { skippedJobId: job.id, skippedDate: job.jobDate, nextVisitDate: plan.continuation?.date ?? null, nextVisitJobId: outcome.continuationJobId };
  });
}
