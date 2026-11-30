// Team portal instructions for a native visit (owner, 2026-11-30): the booking's general instructions, plus any
// instructions added for that appointment only. Offline, no database.
import { describe, expect, it } from "vitest";
import { nativeVisitInstructions } from "./cleanerPortalReadOnlyRouter";
import { appendInstructions } from "./bookingVisitChangeService";

describe("nativeVisitInstructions", () => {
  const general = "Gate code 1234\nPlease use the side door";

  it("a visit with nothing extra shows exactly the general instructions (unchanged behaviour)", () => {
    expect(nativeVisitInstructions(general, general)).toBe(general);
    expect(nativeVisitInstructions(general, null)).toBe(general);
    expect(nativeVisitInstructions(null, null)).toBeNull();
  });

  it("adds the instructions saved for this appointment only, after the general ones", () => {
    const visit = appendInstructions(appendInstructions(general, "Bring the ladder this time"), "Skip the oven");
    expect(nativeVisitInstructions(general, visit)).toBe(`${general}\nBring the ladder this time\nSkip the oven`);
  });

  it("shows appointment-only instructions even when the booking has no general instructions", () => {
    expect(nativeVisitInstructions(null, "Key under the mat")).toBe("Key under the mat");
  });

  it("uses the booking's current general instructions and never repeats a line", () => {
    const visit = appendInstructions(appendInstructions(general, "Extra: windows"), "Extra: windows");
    expect(nativeVisitInstructions(general, visit)).toBe(`${general}\nExtra: windows`);
    expect(nativeVisitInstructions(`${general}\nNew dog`, visit)).toBe(`${general}\nNew dog\nExtra: windows`);
  });
});
