// Baseboard Bookings (owner, 2026-12-17): small pure rules for /admin/bookings-board, kept here so tests can check them
// without loading the page. The data, the list rows, the booking drawer and every action stay in the old Bookings page
// (BookingsCRMExactLive.tsx and NativeBookingsWorkspace.tsx); this file only decides what the new layout shows.

export type BookingsView = "bookings" | "leads" | "quotes";
export type BookingsTab = BookingsView | "cancelled";

/** The four tabs of the old page, in its order. Cancelled is a panel of its own, not a list view. */
export const BOOKINGS_TABS: Array<{ key: BookingsTab; label: string }> = [
  { key: "bookings", label: "Bookings" },
  { key: "leads", label: "Leads" },
  { key: "quotes", label: "Quotes" },
  { key: "cancelled", label: "Cancelled" },
];

/** The old page's status buttons for the Bookings view (the server filters on them). */
export const BOOKINGS_STATUS_FILTERS = ["All", "Confirmed", "Needs attention", "Completed"] as const;

/** The line under the page title: the old page's wording for each view. */
export function bookingsIntro(tab: BookingsTab): string {
  if (tab === "cancelled") return "Cancelled bookings and appointments. Open one or reinstate it.";
  if (tab === "leads") return "Phone-captured booking leads appear here while customers finish the flow.";
  if (tab === "quotes") return "Personalized customer booking links created by your team.";
  return "Native requests and isolated Launch27 imports appear here for review.";
}

/** First stat card label and its line, as on the old page. */
export function bookingsFirstStat(view: BookingsView): { label: string; note: string } {
  if (view === "leads") return { label: "Leads", note: "in progress" };
  if (view === "quotes") return { label: "Quotes", note: "created by agents" };
  return { label: "Bookings", note: "on selected date" };
}

/** "3 appointments shown" / "1 lead shown" under the list. */
export function bookingsCountLabel(count: number, view: BookingsView): string {
  const noun = view === "leads" ? "lead" : view === "quotes" ? "quote" : "appointment";
  return `${count} ${noun}${count === 1 ? "" : "s"} shown`;
}

/** The prototype's date row: a day and the next three days ("Thu" over "17"). */
export function bookingsDayButton(date: string): { weekday: string; day: number } {
  const value = new Date(`${date}T12:00:00`);
  return { weekday: value.toLocaleDateString("en-US", { weekday: "short" }), day: value.getDate() };
}
