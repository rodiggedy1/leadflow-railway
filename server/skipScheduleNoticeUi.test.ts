// Owner, 2026-12-29: a skip or cancel always goes through; staff see a message only when no next visit was added.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SCHEDULE_NOTICE } from "./bookingVisitChangeService";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
describe("two-schedules note on the staff screens", () => {
  it("Skip and Cancel show it only when the server sends one (otherwise still no green banner)", () => {
    expect(read("../client/src/components/NativeBookingsWorkspace.tsx")).toContain("setImportSummary(result.scheduleNotice ? `Skipped. ${result.scheduleNotice}` : null);");
    const cancel = read("../client/src/components/BookingCancelReinstate.tsx");
    expect(cancel).toContain("result.scheduleNotice ? `Cancelled. ${result.scheduleNotice}` : null);");
    expect(cancel).toContain("notice: string | null = null");
  });
  it("the booking-change card shows the same notes the server writes", () => {
    const panel = read("../client/src/components/ClaudeBookingChangePanel.tsx");
    for (const start of ["This customer already has a cleaning on", "This booking has no next appointment"]) {
      expect(panel).toContain(`^${start}`);
      expect(SCHEDULE_NOTICE.test(`${start} x`)).toBe(true);
    }
  });
});
