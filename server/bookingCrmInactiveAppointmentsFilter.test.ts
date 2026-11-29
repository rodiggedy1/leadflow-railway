// Booking CRM day list (owner, 2026-11-29): skipped, cancelled and moved-away appointments are hidden by default and
// shown with one option in the Filters menu. Display only: no request, write or record changes.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspace = readFileSync("client/src/components/NativeBookingsWorkspace.tsx", "utf8");
const page = readFileSync("client/src/pages/BookingsCRMExactLive.tsx", "utf8");

describe("Booking CRM: hide skipped and cancelled appointments by default", () => {
  it("hidden by default, shown only when staff tick the Filters option", () => {
    expect(workspace).toContain('const INACTIVE_APPOINTMENT_STATES: readonly string[] = ["skipped", "cancelled", "rescheduled"];');
    expect(workspace).toContain("const [showInactiveAppointments, setShowInactiveAppointments] = useState(false);");
    expect(workspace).toContain(".filter(appointment => showInactiveAppointments || (!appointment.bookingCancelled && !INACTIVE_APPOINTMENT_STATES.includes(appointment.state)))");
    // A cancelled booking stays hidden by default, as before; with the option on, its open appointments read Cancelled.
    const router = readFileSync("server/bookingsRouter.ts", "utf8");
    expect(router).toContain('const bookingCancelled = ["cancelled", "canceled"].includes(row.status.toLowerCase());');
    expect(workspace).toContain('const state = appointment.bookingCancelled && appointment.state !== "completed" && appointment.state !== "skipped" ? "cancelled" : appointment.state;');
    // Scheduled, past and completed appointments are never hidden.
    for (const state of ["scheduled", "past", "completed"]) expect(workspace.match(/INACTIVE_APPOINTMENT_STATES: readonly string\[\] = \[[^\]]*\]/)![0]).not.toContain(`"${state}"`);
  });
  it("display only: the day request and the booking's Appointments section are unchanged", () => {
    expect(workspace).toContain("trpc.bookings.dayAppointments.useQuery(\n    { date, query: query.trim() || undefined },");
    expect(workspace).not.toMatch(/dayAppointments\.useQuery\([^)]*showInactive/);
    expect(workspace).toContain("trpc.bookings.appointments.useQuery(\n    { bookingId: selectedBookingId ?? 0 },");
    const filterLine = workspace.slice(workspace.indexOf("const appointmentRows ="), workspace.indexOf("const funnelRows ="));
    expect(filterLine).not.toMatch(/mutate|fetch\(/);
  });
  it("the Filters menu has the one option, on the bookings view", () => {
    expect(page).toContain("Show skipped and cancelled appointments");
    expect(page).toContain("<input type=\"checkbox\" checked={showInactive} onChange={event => onShowInactive(event.target.checked)} />");
    expect(page).toContain("onShowInactive={model.setShowInactiveAppointments}");
    expect(page).toContain('{view === "bookings" ? (\n            // Filters menu');
    expect(page).not.toContain("@/components/ui/popover"); // the page's imports are unchanged
  });
});
