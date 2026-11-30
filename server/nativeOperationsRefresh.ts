/**
 * Release 2 (owner, 2026-11-30): operations follow LeadFlow's visits straight away.
 *
 * Reminders, ETA calls, tracker texts and schedule confirmations run from the operations table (cleaner_jobs), which the
 * "Sync from Launch27" button fills for a date. When a LeadFlow visit is moved, skipped, cancelled, re-teamed or re-priced
 * after that date was synced, this re-runs the existing native feed for every affected date that has been synced:
 * - the visit's row moves to its new date (communications happen on the new date, from the visit's new time),
 * - a skipped or cancelled visit's row leaves (nothing is sent for it),
 * - Launch27 copies of migrated visits leave too (no duplicate from Launch27).
 * Dates nobody has synced yet are left alone: the next sync builds them as usual. Nothing here sends a message itself; it
 * never touches Launch27 rows other than copies of migrated visits, payments or bookings.
 */
import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { cleanerJobs, leadflowJobs } from "../drizzle/schema";
import { getDb } from "./db";
import { getEasternBusinessDate } from "./leadflowJobsService";

const MAX_DATES = 40;

export async function refreshNativeOperations(input: { bookingIds?: number[]; visitIds?: number[] }, by: string): Promise<{ dates: string[]; errors: string[] }> {
  const out = { dates: [] as string[], errors: [] as string[] };
  try {
    const db = await getDb();
    if (!db) return out;
    const visitIds = Array.from(new Set((input.visitIds ?? []).filter(id => Number.isSafeInteger(id) && id > 0)));
    const bookingIds = new Set((input.bookingIds ?? []).filter(id => Number.isSafeInteger(id) && id > 0));
    // A Day Board change names a visit: take its whole native booking (a "this and later visits" move changes several).
    if (visitIds.length) for (const row of await db.select({ bookingId: leadflowJobs.bookingId }).from(leadflowJobs).where(and(inArray(leadflowJobs.id, visitIds), isNotNull(leadflowJobs.bookingId))))
      bookingIds.add(row.bookingId!);
    const visits = bookingIds.size ? await db.select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate }).from(leadflowJobs).where(inArray(leadflowJobs.bookingId, Array.from(bookingIds))) : [];
    const ids = Array.from(new Set([...visits.map(visit => visit.id), ...visitIds]));
    if (!ids.length) return out;
    // Dates where these visits already have an operations row (it may have to move or leave), and their upcoming dates.
    const fedDates = (await db.select({ jobDate: cleanerJobs.jobDate }).from(cleanerJobs).where(inArray(cleanerJobs.bookingId, ids.map(id => -id)))).map(row => row.jobDate);
    const today = getEasternBusinessDate();
    const candidates = Array.from(new Set([...fedDates, ...visits.map(visit => visit.jobDate).filter(date => date >= today)])).sort().slice(0, MAX_DATES);
    const { syncNativeVisitsIntoCleanerJobs } = await import("./qualityRouter");
    for (const date of candidates) {
      // Only dates already synced (they have operations rows); the next sync builds the others.
      if (!fedDates.includes(date) && !(await db.select({ id: cleanerJobs.id }).from(cleanerJobs).where(eq(cleanerJobs.jobDate, date)).limit(1)).length) continue;
      try {
        const result = await syncNativeVisitsIntoCleanerJobs(db, date, { runId: randomBytes(12).toString("hex"), implementation: "nativeVisitChange",
          requestRouteOrRuntimeCaller: `runtime:${by}`, authenticatedActorId: null, targetDate: date });
        out.dates.push(date);
        out.errors.push(...result.errors);
      } catch (error) {
        out.errors.push(`${date}: ${(error as Error).message}`);
      }
    }
  } catch (error) {
    out.errors.push((error as Error).message);
  }
  if (out.errors.length) console.error(`[NativeOperations] Refresh after ${by}:`, out.errors.slice(0, 5));
  return out;
}
