// The new-assignment text names the cleaning's real day (owner-approved 2026-12-12). Offline; nothing is sent.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assignmentDayPhrase } from "./fieldMgmtEngine";

const at = (iso: string) => new Date(iso);

describe("assignmentDayPhrase: the day the team is told", () => {
  it("says today for a cleaning later the same day (ET)", () => {
    expect(assignmentDayPhrase(at("2026-12-12T19:30:00Z"), at("2026-12-12T14:00:00Z"))).toBe("today");
  });

  it("says tomorrow for a cleaning the next day (the reported problem)", () => {
    expect(assignmentDayPhrase(at("2026-12-13T19:30:00Z"), at("2026-12-12T14:00:00Z"))).toBe("tomorrow");
  });

  it("names the day for a cleaning two or more days out", () => {
    expect(assignmentDayPhrase(at("2026-12-15T14:00:00Z"), at("2026-12-12T14:00:00Z"))).toBe("on Tuesday, December 15");
    expect(assignmentDayPhrase(at("2027-01-04T14:00:00Z"), at("2026-12-31T20:00:00Z"))).toBe("on Monday, January 4");
  });

  it("uses Eastern dates, not UTC dates, late in the evening", () => {
    // 11:30 PM ET Dec 11 (already Dec 12 in UTC): a 9 AM Dec 12 cleaning is tomorrow.
    expect(assignmentDayPhrase(at("2026-12-12T14:00:00Z"), at("2026-12-12T04:30:00Z"))).toBe("tomorrow");
    // 10 AM ET Dec 12: a 9 PM ET Dec 12 cleaning (Dec 13 in UTC) is still today.
    expect(assignmentDayPhrase(at("2026-12-13T02:00:00Z"), at("2026-12-12T15:00:00Z"))).toBe("today");
    // Year end: Dec 31 evening ET -> Jan 1 morning is tomorrow.
    expect(assignmentDayPhrase(at("2027-01-01T14:00:00Z"), at("2027-01-01T03:00:00Z"))).toBe("tomorrow");
  });

  it("handles the spring and fall clock changes", () => {
    // Sat Mar 13 2027 evening ET -> Sun Mar 14 morning (clocks go forward that night).
    expect(assignmentDayPhrase(at("2027-03-14T13:00:00Z"), at("2027-03-14T02:00:00Z"))).toBe("tomorrow");
    // Sat Nov 6 2027 evening ET -> Sun Nov 7 morning (clocks go back that night).
    expect(assignmentDayPhrase(at("2027-11-07T15:00:00Z"), at("2027-11-07T02:30:00Z"))).toBe("tomorrow");
  });
});

describe("the new-assignment text: only the day word changed", () => {
  const src = readFileSync(join(__dirname, "fieldMgmtEngine.ts"), "utf8");
  const start = src.indexOf("async function sendCleanerPreJobSmsForJob");
  const body = src.slice(start, src.indexOf("\n}\n", start));

  it("the first line uses the computed day instead of a fixed 'today'", () => {
    expect(body).toContain("`Hey ${cleanerFirstName} — you've just been assigned a cleaning at ${timeStr} ${assignmentDayPhrase(serviceTime)}.`,");
    expect(body).not.toContain("${timeStr} today.");
  });

  it("everything else in the message, and when and to whom it is sent, is exactly as before", () => {
    const before = execFileSync("git", ["show", "1eb46a55:server/fieldMgmtEngine.ts"], { cwd: __dirname, encoding: "utf8" });
    const oldStart = before.indexOf("async function sendCleanerPreJobSmsForJob");
    const oldBody = before.slice(oldStart, before.indexOf("\n}\n", oldStart));
    expect(body.replace("${assignmentDayPhrase(serviceTime)}.", "today.")).toBe(oldBody);
    // The rest of the file is unchanged apart from the new helper.
    const helperStart = src.indexOf("/**\n * The day of a cleaning as the new-assignment text says it");
    const helperEnd = src.indexOf("\n}\n\n", helperStart) + 4;
    expect((src.slice(0, helperStart) + src.slice(helperEnd)).replace("${assignmentDayPhrase(serviceTime)}.", "today.")).toBe(before);
  });
});
