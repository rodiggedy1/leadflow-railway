// Phase 2 (owner, 2026-12-07): the Booking CRM sends each appointment change to that appointment. Offline source checks
// of the screen wiring (the server side is covered by equalAppointments.localdb.test.ts).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const workspace = read("client/src/components/NativeBookingsWorkspace.tsx");
const drawer = read("client/src/pages/BookingsCRMExactLive.tsx");

describe("Booking CRM: every appointment changed on its own", () => {
  it("rescheduling an upcoming appointment of a recurring booking moves that appointment (as on the Day Board), not the booking", () => {
    expect(workspace).toMatch(/isRecurringBookingFrequency\(booking\.recurrence \?\? "one-time"\) && activeAppointment\?\.state === "scheduled" \? activeAppointmentJobId : null/);
    expect(workspace).toMatch(/updateLeadflowJob\.mutate\(\s*\{ jobId: appointmentJobId, jobDate: targetDate, jobTime: targetTime, rescheduleMode, source: "booking_crm" \}/);
    // One save for date and time (owner, 2026-12-16): "Save booking updates" no longer moves an appointment.
    expect(workspace).not.toContain("await updateLeadflowJob.mutateAsync(");
    // A frequency change still goes through the booking.
    expect(workspace).toContain(`input.recurrence === undefined ? movableAppointmentJobId(booking) : null`);
  });
  it("no first-appointment fallback: without an open upcoming appointment, a recurring booking with appointments is never moved by its own date", () => {
    expect(workspace).toContain(`if (activeAppointment) return "Completed or inactive visits cannot be rescheduled.";`);
    expect(workspace).toContain(`return appointmentsQuery.data?.appointments?.length === 0 ? null : "Choose the appointment to move: open it from its day, then change its date or time.";`);
    // The refusal shows inside the Reschedule window (owner, 2026-12-16), or as a message when saved elsewhere.
    expect(workspace.match(/if \(refusal\) \{ scheduleFailed\(result, refusal\); return; \}/g)).toHaveLength(1);
    // The existing "this visit / this and subsequent" choice is still asked for every recurring change.
    expect(workspace).toContain("if (changed && isRecurringBookingFrequency(active.recurrence)) {");
  });
  it("extras have one way in: on a recurring booking only through the opened upcoming appointment, otherwise staff are asked to choose it", () => {
    expect(workspace).toContain(`if (activeAppointment && activeAppointment.state !== "scheduled") return "Only an upcoming appointment's extras can be changed.";`);
    expect(workspace).toContain(`return appointmentsQuery.data?.appointments?.length === 0 ? null : "Choose the appointment to change: open it from its day, then change its extras.";`);
    expect(workspace).toContain("const throughAppointment = options?.appointmentExtras !== undefined && options.appointmentExtras.jobId === movableAppointmentJobId(booking);");
    expect(workspace).toContain("if (extrasRefusal) { setImportSummary(extrasRefusal); return Promise.resolve(false); }");
  });
  it("extras start from the open appointment's own extras, default to this appointment only, and save through the appointment", () => {
    expect(drawer).toContain(`const [extrasScope, setExtrasScope] = useState<"visit" | "future">("visit")`);
    expect(drawer).toContain("This appointment only");
    expect(drawer).toContain("This and future appointments");
    expect(drawer).toContain("(appointmentExtras ?? active.extras).map");
    expect(workspace).toContain("await updateAppointmentExtras.mutateAsync({ bookingId: booking.id, ...appointmentExtras })");
  });
  it("switching to one-time asks which upcoming appointment to keep, the next one preselected", () => {
    expect(drawer).toContain(`frequency === "one-time" && active.recurrence !== "one-time" && upcomingAppointments(model).length`);
    expect(drawer).toContain("useState<number | null>(upcoming[0]?.jobId ?? null)");
    expect(drawer).toContain(`model.updateActiveBookingSchedule({ recurrence: "one-time", keepJobId: jobId! })`);
  });
});
