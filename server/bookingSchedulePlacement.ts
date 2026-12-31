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

/** Waits between tries when placing fails (owner, 2026-12-30: an AI booking must not be left off the schedule by one error). */
export const PLACEMENT_RETRY_WAITS_MS: readonly number[] = [2_000, 10_000];

export async function placeBookedBookingOnSchedule(bookingId: number,
  options: { sleep?: (ms: number) => Promise<void> } = {}): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const { placeNativeBookingOnSchedule } = await import("./bookingLifecycleService");
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(done => setTimeout(done, ms)));
  // Up to 3 tries. Each try is its own transaction and re-checks, so a booking never gets a second appointment.
  let placed = false;
  for (let attempt = 0; ; attempt++) {
    try { placed = await db.transaction(tx => placeNativeBookingOnSchedule(tx, bookingId)); break; } catch (error) {
      if (attempt >= PLACEMENT_RETRY_WAITS_MS.length) throw error;
      console.warn(`[BookingSchedule] Putting booking ${bookingId} on the schedule failed; trying again:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
      await sleep(PLACEMENT_RETRY_WAITS_MS[attempt]);
    }
  }
  if (placed) {
    try { (await import("./cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
    await (await import("./nativeOperationsRefresh")).refreshNativeOperations({ bookingIds: [bookingId] }, "Booking placed on the schedule");
  }
  return placed;
}

/** After a customer saves their booking on its booking link before paying (owner, 2026-12-31): its visit is placed, or
 * follows the new details. Fire and forget: never stops the customer's step; any failure is logged. */
export function followCustomerLinkEditWhenSaved(bookingId: number): void {
  void (async () => {
    const db = await getDb();
    if (!db) return;
    const { followCustomerLinkEdit } = await import("./bookingLifecycleService");
    if (!await db.transaction(tx => followCustomerLinkEdit(tx, bookingId))) return;
    try { (await import("./cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
    await (await import("./nativeOperationsRefresh")).refreshNativeOperations({ bookingIds: [bookingId] }, "Booking link saved by the customer");
  })().catch(error => console.error("[BookingSchedule] Could not update the booking's visit after a booking link save:", error instanceof Error ? error.message : "unknown"));
}

/** Fire and forget, for the places a booking becomes booked. */
export function placeOnScheduleWhenBooked(bookingId: number): void {
  void placeBookedBookingOnSchedule(bookingId).catch(error =>
    console.error("[BookingSchedule] Could not put the booking on the schedule:", error instanceof Error ? error.message : "unknown"));
}
