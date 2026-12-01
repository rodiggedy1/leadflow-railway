/**
 * Every booking on the schedule from the moment it is booked, team or not (owner-approved 2026-12-01).
 *
 * Called where a booking becomes booked (next to the usual booking confirmation, and when staff create a booking), after
 * that step's own transaction. It puts the booking's appointment on the schedule in its own transaction (Unassigned
 * when it has no team, or with its team), then the operations feed and the cleaner portal follow. It never changes
 * the booking, its price or payment, and sends nothing. It never stops the step that called it: any failure is logged,
 * and the booking then appears in Settings > Recurring visits > "Bookings not on the schedule".
 */
import { getDb } from "./db";

export async function placeBookedBookingOnSchedule(bookingId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const { placeNativeBookingOnSchedule } = await import("./bookingLifecycleService");
  const placed = await db.transaction(tx => placeNativeBookingOnSchedule(tx, bookingId));
  if (placed) {
    try { (await import("./cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
    await (await import("./nativeOperationsRefresh")).refreshNativeOperations({ bookingIds: [bookingId] }, "Booking placed on the schedule");
  }
  return placed;
}

/** Fire and forget, for the places a booking becomes booked. */
export function placeOnScheduleWhenBooked(bookingId: number): void {
  void placeBookedBookingOnSchedule(bookingId).catch(error =>
    console.error("[BookingSchedule] Could not put the booking on the schedule:", error instanceof Error ? error.message : "unknown"));
}
