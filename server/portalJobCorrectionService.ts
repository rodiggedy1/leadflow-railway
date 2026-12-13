/**
 * Staff corrections to a team portal job (owner-approved 2026-12-13, after a team marked the wrong customer's job completed
 * and added that job's photos to it).
 *  - Reopen job: the appointment is no longer Completed in the team portal. The portal progress (On the way / Arrived /
 *    Completed) and the customer sign-off are taken off, the visit's field job is back to not completed, and a one-time
 *    booking that the Complete step closed is open again. The team can then work the job as normal.
 *  - Remove photo: one portal photo is taken off the appointment (the stored file is left where it is).
 * Each correction is recorded on the booking's Activity tab (ops_chat_messages, channel "booking_activity"; no structure
 * change), with who did it, when, and what was there before. Nothing here sends a text or a message to anyone.
 * Past appointments are locked, as everywhere else (owner, 2026-12-10).
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { bookings, cleanerJobs, cleanerPortalJobPhotos, cleanerPortalJobProgress, cleanerPortalJobSignoffs, cleanerProfiles, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import type { getDb } from "./db";
import { easternToday } from "./pastVisitLock";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;
export const PORTAL_JOB_CHANGE_ACTION = "portal_job_change";
export const PORTAL_REOPEN_PAST_MESSAGE = "This appointment is in the past and can't be reopened.";
export const PORTAL_PHOTO_PAST_MESSAGE = "This appointment is in the past and its photos can't be removed.";
export const PORTAL_NOT_COMPLETED_MESSAGE = "This appointment isn't marked completed in the team portal, so there is nothing to reopen.";

const ms = (value: Date | null | undefined) => value instanceof Date && Number.isFinite(value.getTime()) ? value.getTime() : null;

export const portalJobChangeRecordSchema = z.object({
  version: z.literal(1),
  kind: z.literal(PORTAL_JOB_CHANGE_ACTION),
  action: z.enum(["reopen", "remove_photo"]),
  bookingId: z.number().int().positive().nullable(),
  leadflowJobId: z.number().int().positive(),
  appointment: z.object({ date: z.string(), serviceDateTime: z.string().nullable() }).strict(),
  actor: z.object({ id: z.string(), name: z.string() }).strict(),
  at: z.number().finite(),
  /** What the portal showed before the correction. */
  previous: z.object({
    jobStatus: z.string().nullable(),
    portalTeam: z.string().nullable(),
    updatedAt: z.number().nullable(),
    signedOffAt: z.number().nullable(),
    customerNotHome: z.boolean(),
    bookingStatus: z.string().nullable(),
  }).strict().nullable(),
  photo: z.object({ id: z.number().int().positive(), photoType: z.string(), filename: z.string().nullable(), uploadedAt: z.number().nullable(),
    uploadedBy: z.string().nullable(), photoUrl: z.string() }).strict().nullable(),
  /** What else the correction changed (field job rows reset, booking status). */
  effects: z.array(z.string()),
}).strict();
export type PortalJobChangeRecord = z.infer<typeof portalJobChangeRecordSchema>;
export type PortalCorrectionActor = PortalJobChangeRecord["actor"];

async function profileName(q: Q, id: number | null | undefined): Promise<string | null> {
  if (!id) return null;
  const [row] = await q.select({ name: cleanerProfiles.name }).from(cleanerProfiles).where(eq(cleanerProfiles.id, id)).limit(1);
  return row?.name ?? null;
}

/** The appointment's portal state, for the Booking CRM (read-only). */
export async function portalJobState(q: Q, jobId: number) {
  const [job] = await q.select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate }).from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
  if (!job) return null;
  const [progress] = await q.select().from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, jobId)).limit(1);
  const [signoff] = await q.select({ signedOffAt: cleanerPortalJobSignoffs.signedOffAt, cleanerProfileId: cleanerPortalJobSignoffs.cleanerProfileId })
    .from(cleanerPortalJobSignoffs).where(eq(cleanerPortalJobSignoffs.leadflowJobId, jobId)).limit(1);
  const completed = progress?.jobStatus === "completed";
  return {
    leadflowJobId: job.id,
    jobDate: job.jobDate,
    jobStatus: progress?.jobStatus ?? null,
    completed,
    completedAt: completed ? ms(progress?.updatedAt) : null,
    portalTeam: await profileName(q, progress?.cleanerProfileId ?? signoff?.cleanerProfileId),
    signedOffAt: ms(signoff?.signedOffAt),
    past: job.jobDate < easternToday(),
    canReopen: (completed || Boolean(signoff)) && job.jobDate >= easternToday(),
  };
}

async function record(q: Q, value: PortalJobChangeRecord) {
  const parsed = portalJobChangeRecordSchema.parse(value);
  await q.insert(opsChatMessages).values({ channel: "booking_activity", quickAction: PORTAL_JOB_CHANGE_ACTION, authorName: parsed.actor.name.slice(0, 128),
    authorRole: "office", body: (parsed.action === "reopen" ? "Portal job reopened" : "Portal photo removed").slice(0, 500), cardStatus: "resolved",
    metadata: JSON.stringify(parsed), lastActivityAt: parsed.at });
}

/** The visit's field job rows: native rows by -visit id; a Launch27-only visit by its Launch27 booking that day (as the Complete step). */
function fieldJobRows(job: { id: number; bookingId: number | null; launch27BookingId: number | null; jobDate: string }) {
  if (job.bookingId === null && job.launch27BookingId) return and(eq(cleanerJobs.bookingId, job.launch27BookingId), eq(cleanerJobs.jobDate, job.jobDate));
  return eq(cleanerJobs.bookingId, -job.id);
}

/** Reopen a portal-completed appointment. Sends nothing. */
export async function reopenPortalJob(db: Db, input: { jobId: number; actor: PortalCorrectionActor; today?: string; now?: Date }) {
  const today = input.today ?? easternToday();
  const now = input.now ?? new Date();
  return db.transaction(async tx => {
    const [job] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
    if (!job) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment not found." });
    if (job.jobDate < today) throw new TRPCError({ code: "BAD_REQUEST", message: PORTAL_REOPEN_PAST_MESSAGE });
    const [progress] = await tx.select().from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, job.id)).limit(1).for("update");
    const [signoff] = await tx.select().from(cleanerPortalJobSignoffs).where(eq(cleanerPortalJobSignoffs.leadflowJobId, job.id)).limit(1).for("update");
    if (progress?.jobStatus !== "completed" && !signoff) throw new TRPCError({ code: "BAD_REQUEST", message: PORTAL_NOT_COMPLETED_MESSAGE });
    const effects: string[] = [];
    let bookingStatus: string | null = null;

    if (progress) await tx.delete(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, job.id));
    if (signoff) { await tx.delete(cleanerPortalJobSignoffs).where(eq(cleanerPortalJobSignoffs.leadflowJobId, job.id)); effects.push("Customer sign-off removed"); }
    // The field job the Complete step marked completed is open again, so the usual day-of steps apply to it (sends nothing now).
    const fieldRows = await tx.select({ id: cleanerJobs.id }).from(cleanerJobs)
      .where(and(fieldJobRows(job), or(eq(cleanerJobs.jobStatus, "completed"), eq(cleanerJobs.bookingStatus, "completed"))));
    if (fieldRows.length) {
      await tx.update(cleanerJobs).set({ jobStatus: null, completedAt: null, bookingStatus: job.bookingId !== null && job.teamId === null ? "unassigned" : job.bookingStatus })
        .where(inArray(cleanerJobs.id, fieldRows.map(row => row.id)));
      effects.push("Field job no longer completed");
    }
    // A one-time booking the Complete step closed is open again ("confirmed", as when a booking is reinstated).
    if (job.bookingId !== null) {
      const [booking] = await tx.select({ status: bookings.status, recurrence: bookings.recurrence }).from(bookings).where(eq(bookings.id, job.bookingId)).limit(1).for("update");
      bookingStatus = booking?.status ?? null;
      if (booking && booking.recurrence === "one-time" && booking.status === "completed") {
        await tx.update(bookings).set({ status: "confirmed", updatedAt: now }).where(eq(bookings.id, job.bookingId));
        effects.push("Booking status: completed → confirmed");
      }
    }
    const previous = {
      jobStatus: progress?.jobStatus ?? null,
      portalTeam: await profileName(tx, progress?.cleanerProfileId ?? signoff?.cleanerProfileId),
      updatedAt: ms(progress?.updatedAt),
      signedOffAt: ms(signoff?.signedOffAt),
      customerNotHome: Boolean(signoff?.customerNotHome),
      bookingStatus,
    };
    await record(tx, { version: 1, kind: PORTAL_JOB_CHANGE_ACTION, action: "reopen", bookingId: job.bookingId, leadflowJobId: job.id,
      appointment: { date: job.jobDate, serviceDateTime: job.serviceDateTime ?? null }, actor: input.actor, at: now.getTime(), previous, photo: null, effects });
    return { leadflowJobId: job.id, bookingId: job.bookingId, previous, effects };
  });
}

/** Remove one portal photo from an appointment. The stored file is left in place. Sends nothing. */
export async function removePortalPhoto(db: Db, input: { jobId: number; photoId: number; actor: PortalCorrectionActor; today?: string; now?: Date }) {
  const today = input.today ?? easternToday();
  const now = input.now ?? new Date();
  return db.transaction(async tx => {
    const [job] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
    if (!job) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment not found." });
    const [photo] = await tx.select().from(cleanerPortalJobPhotos)
      .where(and(eq(cleanerPortalJobPhotos.id, input.photoId), eq(cleanerPortalJobPhotos.leadflowJobId, job.id))).limit(1).for("update");
    if (!photo) throw new TRPCError({ code: "NOT_FOUND", message: "This photo is not on this appointment (it may already be removed). Refresh and try again." });
    if (job.jobDate < today) throw new TRPCError({ code: "BAD_REQUEST", message: PORTAL_PHOTO_PAST_MESSAGE });
    await tx.delete(cleanerPortalJobPhotos).where(eq(cleanerPortalJobPhotos.id, photo.id));
    const remaining = Number((await tx.select({ count: sql<number>`count(*)` }).from(cleanerPortalJobPhotos).where(eq(cleanerPortalJobPhotos.leadflowJobId, job.id)))[0]?.count ?? 0);
    await record(tx, { version: 1, kind: PORTAL_JOB_CHANGE_ACTION, action: "remove_photo", bookingId: job.bookingId, leadflowJobId: job.id,
      appointment: { date: job.jobDate, serviceDateTime: job.serviceDateTime ?? null }, actor: input.actor, at: now.getTime(), previous: null,
      photo: { id: photo.id, photoType: photo.photoType, filename: photo.filename ?? null, uploadedAt: ms(photo.createdAt), uploadedBy: await profileName(tx, photo.cleanerProfileId),
        photoUrl: photo.photoUrl }, effects: [] });
    return { leadflowJobId: job.id, bookingId: job.bookingId, removedPhotoId: photo.id, remaining };
  });
}

/** The booking's portal corrections, oldest first (for the Activity tab). */
export async function portalJobChangeRecords(q: Q, bookingId: number): Promise<PortalJobChangeRecord[]> {
  const result = await q.execute(sql`SELECT metadata FROM ops_chat_messages WHERE channel = 'booking_activity' AND quickAction = ${PORTAL_JOB_CHANGE_ACTION}
    AND metadata LIKE ${`%"bookingId":${bookingId},%`} ORDER BY id ASC LIMIT 2000`);
  const first = Array.isArray(result) ? result[0] : result;
  const rows = Array.isArray(first) ? first as Array<Record<string, unknown>> : [];
  return rows.flatMap(row => {
    let value: unknown;
    try { value = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; } catch { return []; }
    const parsed = portalJobChangeRecordSchema.safeParse(value);
    return parsed.success && parsed.data.bookingId === bookingId ? [parsed.data] : [];
  });
}

/** Any of these visits marked completed in the team portal, with the team that did it (for the reschedule refusal). */
export async function portalCompletedVisits(q: Q, jobIds: number[]): Promise<Array<{ leadflowJobId: number; portalTeam: string | null }>> {
  if (!jobIds.length) return [];
  const rows = await q.select({ leadflowJobId: cleanerPortalJobProgress.leadflowJobId, cleanerProfileId: cleanerPortalJobProgress.cleanerProfileId })
    .from(cleanerPortalJobProgress).where(and(inArray(cleanerPortalJobProgress.leadflowJobId, jobIds), eq(cleanerPortalJobProgress.jobStatus, "completed")));
  const out: Array<{ leadflowJobId: number; portalTeam: string | null }> = [];
  for (const row of rows) out.push({ leadflowJobId: row.leadflowJobId, portalTeam: await profileName(q, row.cleanerProfileId) });
  return out;
}

export function portalCompletedRescheduleMessage(portalTeam: string | null): string {
  return `This appointment is marked completed in the portal by ${portalTeam ?? "the team"} — reopen it first (Booking CRM → Reopen job), or keep it as done.`;
}
