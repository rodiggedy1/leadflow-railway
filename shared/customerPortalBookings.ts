/**
 * A booking made in LeadFlow is shown in the customer portal through its own visits: the same records Booking CRM, the
 * team app and payroll read, so each visit has its real date, time and team. The booking's original "preferred
 * appointment" card is shown only while the booking has no visit yet (owner, 2026-12-20).
 */
export function portalBookingsWithoutVisits<Booking extends { id: number }>(
  bookings: Booking[],
  visits: Array<{ bookingId: number | null }>,
): Booking[] {
  const withVisits = new Set(visits.flatMap(visit => visit.bookingId == null ? [] : [visit.bookingId]));
  return bookings.filter(booking => !withVisits.has(booking.id));
}
