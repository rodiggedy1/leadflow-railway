/**
 * Schedule = Booking CRM (owner, 2026-12-30): "the same jobs on booking crm should be on schedule".
 *
 * Booking CRM counts a booking on its date even when it has no Schedule appointment at all (its row comes from the
 * booking itself). The Schedule page reads only appointments, so those bookings were missing there. This reads them,
 * with Booking CRM's own rule, so the Schedule page can show them in Unassigned. Reads only; changes nothing.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { bookings } from "../drizzle/schema";
import { placeableWithoutTeam } from "./bookingLifecycleService";
import type { getDb } from "./db";
import { getEasternBusinessDate } from "./leadflowJobsService";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** The booking states Booking CRM does not count (isInactiveBookingStatus in NativeBookingsWorkspace). */
export const NOT_COUNTED_BOOKING_STATUSES: readonly string[] = ["cancelled", "canceled", "skipped", "rescheduled", "missing_from_launch27"];
/** Booking CRM reads up to 200 bookings for a day. */
export const BOOKINGS_WITHOUT_VISIT_LIMIT = 200;

export interface ScheduleBookingWithoutVisit {
  bookingId: number;
  publicBookingNumber: string;
  customerName: string;
  address: string;
  serviceName: string;
  time: string;
  status: string;
  /** True when the usual "booked = on the schedule" step can place it now (Put on schedule). */
  placeable: boolean;
}

export function countedByBookingCrm(status: string): boolean {
  return !NOT_COUNTED_BOOKING_STATUSES.includes(status.trim().toLowerCase());
}

export async function readBookingsWithoutVisit(db: Db, date: string, today = getEasternBusinessDate()): Promise<ScheduleBookingWithoutVisit[]> {
  const rows = await db.select({
    id: bookings.id, publicBookingNumber: bookings.publicBookingNumber, customerName: bookings.customerName, address: bookings.address,
    serviceName: bookings.serviceName, requestedLocalDate: bookings.requestedLocalDate, requestedLocalTime: bookings.requestedLocalTime,
    status: bookings.status, source: bookings.source, bookedByAgentId: bookings.bookedByAgentId,
  }).from(bookings)
    .where(and(eq(bookings.requestedLocalDate, date),
      sql`NOT EXISTS (SELECT 1 FROM leadflow_jobs WHERE leadflow_jobs.bookingId = ${bookings.id})`))
    .orderBy(asc(bookings.requestedLocalTime), asc(bookings.id))
    .limit(BOOKINGS_WITHOUT_VISIT_LIMIT);
  return rows.filter(row => countedByBookingCrm(row.status)).map(row => ({
    bookingId: row.id, publicBookingNumber: row.publicBookingNumber, customerName: row.customerName, address: row.address,
    serviceName: row.serviceName, time: row.requestedLocalTime, status: row.status, placeable: placeableWithoutTeam(row, today),
  }));
}
