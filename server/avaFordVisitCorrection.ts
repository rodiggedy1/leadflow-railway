/**
 * One-time correction (owner-approved 2026-12-10): booking MIB-D109A39F9040 (Ava Ford).
 *
 * On Dec 6 the Dec 3 2:30 PM visit, which had already been cleaned, was moved by mistake to Dec 9 12:30 PM (the later
 * visits' changes were right and stay). This puts that visit back on Dec 3 2:30 PM, puts the booking's own date back,
 * and records the visit as Completed the way the team app's Complete step does (progress row, field job, Completed Jobs
 * list stored as already sent). It sends NOTHING: no review text, no customer or team message.
 *
 * Guards: it acts only while the visit is still exactly where the mistake left it (the booking on Dec 9 12:30, exactly one
 * visit on Dec 9 at 12:30 that still takes place, no visit on Dec 3, no team progress on it, a team to record it for).
 * Otherwise it changes nothing and logs why, so it is safe on every restart (after it ran once, it always skips).
 * Undo: docs/claude/recovery/ava-ford-visit-correction/undo.sql (owner approval needed to run it).
 */
import { and, eq } from "drizzle-orm";
import { bookingAssignments, bookings, cleanerPortalJobProgress, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Visit = typeof leadflowJobs.$inferSelect;

export const AVA_FORD_CORRECTION = {
  publicBookingNumber: "MIB-D109A39F9040",
  wrong: { date: "2026-12-09", time: "12:30" },
  right: { date: "2026-12-03", time: "14:30" },
} as const;

export const AVA_FORD_CORRECTION_NOTE = "Corrected (owner-approved): the Dec 3, 2026 2:30 PM cleaning was done, but on Dec 6 it was moved by mistake to Dec 9 at 12:30 PM. " +
  "It is back on Dec 3 at 2:30 PM and marked Completed. Later appointments were not changed. No texts were sent.";

export type AvaFordCorrectionOutcome =
  | { status: "corrected"; bookingId: number; jobId: number; fieldJobs: number; completedJobsAdded: number }
  | { status: "skipped"; reason: string };

export type AvaFordCorrectionDeps = {
  /** Field jobs list check for these dates (adds/removes rows only, never sends the new-assignment text). */
  reconcileFieldJobs: (dates: string[], by: string) => Promise<unknown>;
  /** The team app's field-job mirror (sends nothing). */
  mirrorCompleted: (visit: Pick<Visit, "id" | "bookingId" | "launch27BookingId" | "jobDate">) => Promise<number>;
  /** The Completed Jobs list feed (rows stored as already sent: no review text). */
  addCompletedVisits: (db: Db, date: string) => Promise<{ inserted: number; skipped: number }>;
};

const TAKES_PLACE = new Set(["assigned", "unassigned"]);
const skip = (reason: string): AvaFordCorrectionOutcome => ({ status: "skipped", reason });

export async function runAvaFordVisitCorrection(db: Db, deps: AvaFordCorrectionDeps, now = new Date()): Promise<AvaFordCorrectionOutcome> {
  const { publicBookingNumber, wrong, right } = AVA_FORD_CORRECTION;
  const decided = await db.transaction(async (tx): Promise<AvaFordCorrectionOutcome | { status: "write"; bookingId: number; visit: Visit }> => {
    const [booking] = await tx.select().from(bookings).where(eq(bookings.publicBookingNumber, publicBookingNumber)).limit(1).for("update");
    if (!booking) return skip("booking not found");
    if (booking.requestedLocalDate !== wrong.date || booking.requestedLocalTime !== wrong.time)
      return skip(`booking is on ${booking.requestedLocalDate} ${booking.requestedLocalTime}, not ${wrong.date} ${wrong.time} (already corrected or changed since)`);
    const timeZone = booking.requestedTimeZone || "America/New_York";
    const visits = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id)).for("update");
    const onWrong = visits.filter(row => row.jobDate === wrong.date && operationalBookingLocalTime(row.serviceDateTime, timeZone) === wrong.time);
    if (onWrong.length !== 1) return skip(`${onWrong.length} visits on ${wrong.date} at ${wrong.time} (expected exactly 1)`);
    const visit = onWrong[0];
    if (!TAKES_PLACE.has(visit.bookingStatus.trim().toLowerCase())) return skip(`the ${wrong.date} visit is ${visit.bookingStatus}`);
    if (visits.some(row => row.jobDate === right.date)) return skip(`the booking already has a visit on ${right.date}`);
    const [progress] = await tx.select({ id: cleanerPortalJobProgress.id }).from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, visit.id)).limit(1);
    if (progress) return skip("the team app has recorded progress on this visit since");

    // The team the completion is recorded for: the visit's own team, else the booking's assigned team (as the team app).
    let schedulingTeamId: number | null = null;
    if (visit.teamId !== null) {
      const [own] = await tx.select({ id: schedulingTeams.id }).from(schedulingTeams).where(eq(schedulingTeams.id, visit.teamId)).limit(1);
      schedulingTeamId = own?.id ?? null;
    }
    if (schedulingTeamId === null) {
      const [assignment] = await tx.select({ teamId: bookingAssignments.teamId }).from(bookingAssignments)
        .where(and(eq(bookingAssignments.bookingId, booking.id), eq(bookingAssignments.status, "assigned"))).limit(1);
      schedulingTeamId = assignment?.teamId ?? null;
    }
    if (schedulingTeamId === null) return skip("no team on the visit or the booking");
    const [team] = await tx.select({ launch27TeamId: schedulingTeams.launch27TeamId }).from(schedulingTeams).where(eq(schedulingTeams.id, schedulingTeamId)).limit(1);
    if (team?.launch27TeamId === null || team?.launch27TeamId === undefined) return skip("the team has no team app link");
    const [cleaner] = await tx.select({ id: cleanerProfiles.id }).from(cleanerProfiles).where(eq(cleanerProfiles.launch27TeamId, team.launch27TeamId)).limit(1);
    if (!cleaner) return skip("the team has no team app profile");

    // The writes, all in this transaction.
    const serviceDateTime = new Date(businessLocalDateTimeToUtcMs(right.date, right.time, timeZone)).toISOString();
    const requestedStartAt = businessLocalDateTimeToUtcMs(right.date, right.time, booking.requestedTimeZone);
    const affected = (value: unknown) => Number((value as { affectedRows?: number })?.affectedRows ?? (value as Array<{ affectedRows?: number }>)?.[0]?.affectedRows ?? 0);
    if (affected(await tx.update(leadflowJobs).set({ jobDate: right.date, serviceDateTime, updatedAt: now })
      .where(and(eq(leadflowJobs.id, visit.id), eq(leadflowJobs.jobDate, wrong.date)))) !== 1) throw new Error("The visit changed while it was being corrected.");
    if (affected(await tx.update(bookings).set({ requestedLocalDate: right.date, requestedLocalTime: right.time, requestedStartAt, updatedAt: now })
      .where(and(eq(bookings.id, booking.id), eq(bookings.requestedLocalDate, wrong.date)))) !== 1) throw new Error("The booking changed while it was being corrected.");
    await tx.insert(cleanerPortalJobProgress).values({ leadflowJobId: visit.id, cleanerProfileId: cleaner.id, teamId: team.launch27TeamId,
      jobStatus: "completed", createdAt: now, updatedAt: now } as typeof cleanerPortalJobProgress.$inferInsert);
    const { addOfficeNote } = await import("./bookingNotesService");
    await addOfficeNote(tx as never, { bookingId: booking.id, text: AVA_FORD_CORRECTION_NOTE, actor: { id: "system-correction", name: "LeadFlow (owner-approved correction)" }, now });
    return { status: "write", bookingId: booking.id, visit: { ...visit, jobDate: right.date, serviceDateTime } };
  });
  if (decided.status !== "write") return decided;

  // After the commit: the field jobs list follows the visit (Dec 9 row off, Dec 3 row on), then it reads Completed, and the
  // visit goes on the Completed Jobs list. None of these send anything.
  const by = "Ava Ford correction";
  await deps.reconcileFieldJobs([AVA_FORD_CORRECTION.wrong.date, AVA_FORD_CORRECTION.right.date], by);
  const fieldJobs = await deps.mirrorCompleted(decided.visit);
  const completed = await deps.addCompletedVisits(db, AVA_FORD_CORRECTION.right.date);
  return { status: "corrected", bookingId: decided.bookingId, jobId: decided.visit.id, fieldJobs, completedJobsAdded: completed.inserted };
}

/** Startup entry: the real helpers; logs the outcome and never throws. */
export async function runAvaFordVisitCorrectionAtStartup(): Promise<AvaFordCorrectionOutcome | null> {
  try {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return null;
    const { reconcileNativeFieldJobs } = await import("./nativeOperationsRefresh");
    const { mirrorTeamAppStatus } = await import("./teamAppFieldJobStatus");
    const { addNativeCompletedVisits } = await import("./nativeCompletedJobsFeed");
    const outcome = await runAvaFordVisitCorrection(db, {
      reconcileFieldJobs: (dates, by) => reconcileNativeFieldJobs(dates, by),
      mirrorCompleted: visit => mirrorTeamAppStatus(visit, "completed"),
      addCompletedVisits: (database, date) => addNativeCompletedVisits(database, date),
    });
    console.log(`[AvaFordCorrection] ${outcome.status === "corrected"
      ? `corrected booking ${outcome.bookingId} visit ${outcome.jobId} (field jobs: ${outcome.fieldJobs}, completed list: ${outcome.completedJobsAdded})`
      : `nothing changed: ${outcome.reason}`}`);
    return outcome;
  } catch (error) {
    console.error("[AvaFordCorrection] failed (nothing was committed if the error came before the commit):", error);
    return null;
  }
}
