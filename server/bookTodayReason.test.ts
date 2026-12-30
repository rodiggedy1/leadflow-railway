// The card tells the real reason a booking waits (owner, 2026-12-30: a booking for today said "Choose the new team.").
import { describe, expect, it } from "vitest";
import { plainReason } from "../client/src/components/ClaudeBookingChangePanel";

describe("why a booking change waits, on the card", () => {
  it("only a team the customer named reads as choosing a team", () => {
    expect(plainReason('The customer asked for "Team Two". Choose the new team.')).toBe("Choose the new team.");
    expect(plainReason("8:30 AM today has already passed. Pick a new time.")).toBe("8:30 AM today has already passed. Pick a new time.");
    expect(plainReason("The customer asked for today: check availability and book it by hand.")).not.toContain("team");
  });
});
