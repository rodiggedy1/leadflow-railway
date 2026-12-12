/**
 * Release 2 (owner, 2026-11-30): operations follow LeadFlow's visits straight away.
 *
 * Reminders, ETA calls, tracker texts and schedule confirmations run from the operations table (cleaner_jobs), which the
 * "Sync from Launch27" button fills for a date. When a LeadFlow visit is moved, skipped, cancelled, re-teamed or re-priced
 * after that date was synced, this re-runs the existing native feed for every affected date that has been synced:
 * - the visit's row moves to its new date (communications happen on the new date, from the visit's new time),
 * - a skipped or cancelled visit's row leaves (nothing is sent for it),
 * - Launch27 copies of migrated visits leave too (no duplicate from Launch27).
 * Nothing here sends a message itself; it never touches Launch27 rows other than copies of migrated visits, payments or bookings.
 *
 * Owner, 2026-12-05: Sync is no longer part of the workflow. Every active LeadFlow appointment is on its day's field jobs list
 * without anyone syncing, re-saving or reopening a booking:
 * - a booking change fills every affected date, even a day with no field jobs yet;
 * - the automatic check (every 5 minutes for today and tomorrow, when a day's list is opened, and when Instinct needs today's
 *   cleaning) fills in appointments that are missing and takes off ones that no longer apply.
 * The automatic check never triggers the new-assignment text: it only fills in the list. A booking change keeps that text for
 * the changed booking's own visits, on dates that already had field jobs (as before) and on today.
 * One run per date at a time, so two runs can never add the same appointment twice.
 */
import { randomBytes } from "node:crypto";
import type { NativeFeedResult } from "./qualityRouter";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { cleanerJobs, leadflowJobs } from "../drizzle/schema";
import { getDb } from "./db";
import { getEasternBusinessDate } from "./leadflowJobsService";

const MAX_DATES = 40;

export async function refreshNativeOperations(input: { bookingIds?: number[]; visitIds?: number[] }, by: string,
  // Launch27 migration (owner, 2026-12-09: nothing is sent to teams): the visits only go on the list, no new-assignment text.
  // Booking CRM saves (owner, 2026-12-11: assigning a team took very long): only today and later days are refreshed. Past
  // appointments are locked, so a save never changes a past day's list; re-checking every past day made each save slow.
  options: { assignmentText?: boolean; upcomingOnly?: boolean } = {}): Promise<{ dates: string[]; errors: string[] }> {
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
    const today = getEasternBusinessDate();
    const fedDates = (await db.select({ jobDate: cleanerJobs.jobDate }).from(cleanerJobs).where(inArray(cleanerJobs.bookingId, ids.map(id => -id)))).map(row => row.jobDate)
      .filter(date => !options.upcomingOnly || date >= today);
    const checkDates = nativeFieldJobsCheckDates();
    const candidates = Array.from(new Set([...fedDates, ...visits.map(visit => visit.jobDate).filter(date => date >= today)])).sort().slice(0, MAX_DATES);
    for (const date of candidates) {
      // Dates with field jobs, and today and tomorrow even with none yet. A later day without field jobs is filled when its list
      // is opened and by the automatic check once it is tomorrow (filling every later date on each save would slow saves down).
      // The new-assignment text stays as before for dates that already had field jobs, and is also allowed today; otherwise
      // the appointment is only put on the list.
      const hadRows = fedDates.includes(date) || (await db.select({ id: cleanerJobs.id }).from(cleanerJobs).where(eq(cleanerJobs.jobDate, date)).limit(1)).length > 0;
      if (!hadRows && !checkDates.includes(date)) continue;
      try {
        const result = await feedNativeDate(db, date, by, options.assignmentText !== false && (hadRows || date === today) ? new Set(ids) : new Set());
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

// One run per date at a time (one server): a later run for the same date waits for the earlier one.
const runningByDate = new Map<string, Promise<unknown>>();
const lastCheckByDate = new Map<string, number>();

function feedNativeDate(db: any, date: string, by: string, assignmentTextVisitIds: ReadonlySet<number>): Promise<NativeFeedResult> {
  const previous = runningByDate.get(date) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(async () => {
    const { syncNativeVisitsIntoCleanerJobs } = await import("./qualityRouter");
    const result = await syncNativeVisitsIntoCleanerJobs(db, date, { runId: randomBytes(12).toString("hex"), implementation: "nativeVisitChange",
      requestRouteOrRuntimeCaller: `runtime:${by}`, authenticatedActorId: null, targetDate: date }, { assignmentTextVisitIds });
    lastCheckByDate.set(date, Date.now());
    return result;
  });
  const tracked = run.finally(() => { if (runningByDate.get(date) === tracked) runningByDate.delete(date); });
  runningByDate.set(date, tracked);
  return run;
}

/**
 * The automatic check: puts every active LeadFlow appointment of these dates on the field jobs list and takes off rows that
 * no longer apply. It never triggers the new-assignment text. With maxAgeMs, a date checked more recently is skipped.
 */
export async function reconcileNativeFieldJobs(dates: string[], by: string, maxAgeMs = 0): Promise<{ dates: string[]; created: number; removed: number; errors: string[] }> {
  const out = { dates: [] as string[], created: 0, removed: 0, errors: [] as string[] };
  try {
    const db = await getDb();
    if (!db) return out;
    for (const date of Array.from(new Set(dates))) {
      if (maxAgeMs > 0 && Date.now() - (lastCheckByDate.get(date) ?? 0) < maxAgeMs) continue;
      try {
        const result = await feedNativeDate(db, date, by, new Set());
        out.dates.push(date);
        out.created += result.created;
        out.removed += result.removed;
        out.errors.push(...result.errors);
      } catch (error) {
        out.errors.push(`${date}: ${(error as Error).message}`);
      }
    }
  } catch (error) {
    out.errors.push((error as Error).message);
  }
  if (out.errors.length) console.error(`[NativeOperations] Check after ${by}:`, out.errors.slice(0, 5));
  else if (out.created || out.removed) console.log(`[NativeOperations] Check after ${by}: ${out.created} added, ${out.removed} removed (${out.dates.join(", ")})`);
  return out;
}

/** Today and tomorrow (Eastern), the days the field jobs automations work on. */
export function nativeFieldJobsCheckDates(now = new Date()): string[] {
  const today = getEasternBusinessDate(now);
  return [today, new Date(Date.parse(`${today}T12:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)];
}
