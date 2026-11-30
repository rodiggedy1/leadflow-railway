// Team portal instructions for a native visit (owner, 2026-11-30): the booking's general instructions, plus the
// instructions staff added for that appointment only (recorded booking changes). Offline, no database.
import { describe, expect, it } from "vitest";
import { nativeVisitInstructions } from "./cleanerPortalReadOnlyRouter";
import { appendInstructions } from "./bookingVisitChangeService";

describe("nativeVisitInstructions", () => {
  const general = "Gate code 1234\nPlease use the side door";

  it("with no instructions added for the appointment, exactly the general instructions (unchanged behaviour)", () => {
    expect(nativeVisitInstructions(general, general)).toBe(general);
    expect(nativeVisitInstructions(general, "Stale copied note")).toBe(general);        // an old copy never comes back
    expect(nativeVisitInstructions(null, null)).toBeNull();
  });

  it("adds the instructions added for this appointment, after the general ones, in order", () => {
    const visit = appendInstructions(appendInstructions(general, "Bring the ladder this time"), "Skip the oven");
    expect(nativeVisitInstructions(general, visit, ["Bring the ladder this time", "Skip the oven"])).toBe(`${general}\nBring the ladder this time\nSkip the oven`);
  });

  it("uses the current general instructions; an added instruction shows only while it is still on the appointment, once", () => {
    const visit = appendInstructions("Old gate code", "Extra: windows");
    expect(nativeVisitInstructions("New gate code", visit, ["Extra: windows", "Extra: windows"])).toBe("New gate code\nExtra: windows");
    expect(nativeVisitInstructions("New gate code", "Old gate code", ["Extra: windows"])).toBe("New gate code");  // removed from the visit
    expect(nativeVisitInstructions(null, "Key under the mat", ["Key under the mat"])).toBe("Key under the mat");
  });

  it("an instruction already in the general instructions (added for the whole booking) is not repeated", () => {
    expect(nativeVisitInstructions(`${general}\nUse the side door.`, `${general}\nUse the side door.`, ["Use the side door."])).toBe(`${general}\nUse the side door.`);
  });
});
