// "this pissed off the client" (owner, 2026-12-20; approved "texts and calls"): a customer said the team was at their home
// cleaning, the cleaner app hadn't been updated, and Instinct kept telling them the app showed no arrival, that nothing was
// confirmed and what time it was. One judgment line, for texts (Instinct) and calls (Madison): believe the customer.
// Every existing arrival rule stays word for word.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SMS_TODAY_ARRIVAL_INSTRUCTIONS } from "./instinct/smsBookingQuoteGeneration";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const BELIEVE = "believe them. They can see their own home, and the cleaner app can lag (teams don't always tap arrived, and a time changed today can be out of date). Thank them warmly and go with it. Never tell them what the app shows, that nothing is confirmed, or what time it is, and don't ask them to double-check.";

describe("the customer says the team is there: believe them", () => {
  it("texts: Instinct's arrival instructions say so, with a staff task for anything that doesn't match", () => {
    expect(SMS_TODAY_ARRIVAL_INSTRUCTIONS).toContain(`- The customer says the team is already there or cleaning, whatever the status shows (owner-approved 2026-12-20): ${BELIEVE}`);
    expect(SMS_TODAY_ARRIVAL_INSTRUCTIONS).toContain("If something about the visit doesn't match (for example the scheduled time), add a task for staff instead of raising it with the customer.");
  });
  it("calls: Madison's arrival instructions say the same, leaving anything that doesn't match for the office", () => {
    const vapi = read("server/vapiService.ts");
    expect(vapi).toContain(`  - The caller says the team is already there or cleaning, whatever the status shows (owner-approved 2026-12-20): ${BELIEVE}`);
    expect(vapi).toContain("If something about the visit doesn't match (for example the scheduled time), leave it for the office instead of raising it with the caller.");
  });
  it("every existing arrival rule is unchanged, and the new line is the only addition", () => {
    const existing = [
      "Answer ONLY from it: never guess, estimate or promise a time it doesn't show.",
      "- arrived, cleaning_in_progress or finished: say so (arrivedAt or startedAt when shown). If the customer says the team isn't there, say you're checking right away and add a task.",
      "- issue_reported: say you're checking with the team and add a task; don't describe the issue.",
      "- Several cleanings today: answer about the one the customer means.",
      "askTeamForEta is true ONLY when askTeam is allowed or already_asked and the CURRENT incomingMessage asks about the team's arrival; otherwise false.",
    ];
    for (const line of existing) expect(SMS_TODAY_ARRIVAL_INSTRUCTIONS).toContain(line);
    expect(SMS_TODAY_ARRIVAL_INSTRUCTIONS.split("\n")).toHaveLength(8);
    const vapi = read("server/vapiService.ts");
    expect(vapi).toContain("  - arrived, cleaning_in_progress or finished: say so (arrivedAt or startedAt when shown). If the caller says the team isn't there, say you're checking right away.");
    expect(vapi.split("whatever the status shows (owner-approved 2026-12-20)")).toHaveLength(2);
  });
});
