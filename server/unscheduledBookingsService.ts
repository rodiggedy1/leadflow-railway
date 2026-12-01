/**
 * One-time catch-up (owner-approved 2026-12-01): LeadFlow bookings made before "every booking is on the schedule from the
 * moment it is booked" that still have no appointment (no team was assigned) are listed for the owner, who confirms, and
 * then each one gets its appointment exactly as a new booking does now (Unassigned, or with its team when it has one).
 *
 * - The list is read-only. Only booked, upcoming LeadFlow bookings without any visit are listed (the same rule new
 *   bookings follow); Launch27 migrations, public bookings still at the payment step and past dates are never listed.
 * - Placing them changes nothing else: no price, payment, team, message or Launch27 record. Each booking is placed in its
 *   own transaction and re-checked there, so one that changed (or already got a visit) is simply skipped.
 * - The created appointment IDs are saved with the run (app setting below), so they can be found and removed if needed.
 */
import { and, asc, eq, gte, inArray, ne, or, sql } from "drizzle-orm";
import { appSettings, bookingAssignments, bookings, leadflowJobs } from "../drizzle/schema";
import { placeNativeBookingOnSchedule, placeableWithoutTeam } from "./bookingLifecycleService";
import type { getDb } from "./db";
import { getEasternBusinessDate } from "./leadflowJobsService";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const UNSCHEDULED_PLACEMENT_SETTING = "unscheduledBookingsPlacement";
export const UNSCHEDULED_LIST_LIMIT = 500;

export interface UnscheduledBooking { bookingId: number; publicBookingNumber: string; customerName: string; date: string; time: string; status: string; teamName: string | null }
export interface UnscheduledPlacementRun { at: number; by: string; placed: Array<{ bookingId: number; publicBookingNumber: string; jobId: number }>; skipped: number }

export async function listUnscheduledBookings(db: Db, today = getEasternBusinessDate()): Promise<UnscheduledBooking[]> {
  const rows = await db.select().from(bookings)
    .where(and(gte(bookings.requestedLocalDate, today), ne(bookings.source, "launch27_migration"),
      or(inArray(bookings.status, ["needs_attention", "confirmed"]), and(eq(bookings.status, "pending_payment"), sql`${bookings.bookedByAgentId} IS NOT NULL`)),
      sql`NOT EXISTS (SELECT 1 FROM leadflow_jobs WHERE leadflow_jobs.bookingId = ${bookings.id})`))
    .orderBy(asc(bookings.requestedLocalDate), asc(bookings.requestedLocalTime), asc(bookings.id)).limit(UNSCHEDULED_LIST_LIMIT);
  const eligible = rows.filter(row => placeableWithoutTeam(row, today));
  const teams = new Map<number, string>();
  if (eligible.length) for (const row of await db.select({ bookingId: bookingAssignments.bookingId, teamName: bookingAssignments.teamName }).from(bookingAssignments)
    .where(and(inArray(bookingAssignments.bookingId, eligible.map(booking => booking.id)), eq(bookingAssignments.status, "assigned"))))
    if (row.teamName) teams.set(row.bookingId, row.teamName);
  return eligible.map(row => ({ bookingId: row.id, publicBookingNumber: row.publicBookingNumber, customerName: row.customerName, date: row.requestedLocalDate,
    time: row.requestedLocalTime, status: row.status, teamName: teams.get(row.id) ?? null }));
}

/** Places the listed bookings the owner confirmed (only those still eligible). Nothing is sent. */
export async function placeUnscheduledBookings(db: Db, bookingIds: number[], by: string): Promise<UnscheduledPlacementRun> {
  const run: UnscheduledPlacementRun = { at: Date.now(), by, placed: [], skipped: 0 };
  for (const bookingId of Array.from(new Set(bookingIds))) {
    const placed = await db.transaction(async tx => {
      if (!await placeNativeBookingOnSchedule(tx, bookingId)) return null;
      const [job] = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)).limit(1);
      const [booking] = await tx.select({ publicBookingNumber: bookings.publicBookingNumber }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
      return job && booking ? { bookingId, publicBookingNumber: booking.publicBookingNumber, jobId: job.id } : null;
    });
    if (placed) run.placed.push(placed); else run.skipped++;
  }
  const value = JSON.stringify(run);
  const [existing] = await db.select({ id: appSettings.id }).from(appSettings).where(eq(appSettings.key, UNSCHEDULED_PLACEMENT_SETTING)).limit(1);
  if (existing) await db.update(appSettings).set({ value }).where(eq(appSettings.key, UNSCHEDULED_PLACEMENT_SETTING));
  else await db.insert(appSettings).values({ key: UNSCHEDULED_PLACEMENT_SETTING, value, label: "Bookings put on the schedule (one-time catch-up)", fieldType: "text" });
  if (run.placed.length) {
    try { (await import("./cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
    await (await import("./nativeOperationsRefresh")).refreshNativeOperations({ bookingIds: run.placed.map(row => row.bookingId) }, "Bookings put on the schedule");
  }
  return run;
}

export async function lastUnscheduledPlacement(db: Db): Promise<UnscheduledPlacementRun | null> {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, UNSCHEDULED_PLACEMENT_SETTING)).limit(1);
  try { return row?.value ? JSON.parse(row.value) as UnscheduledPlacementRun : null; } catch { return null; }
}
