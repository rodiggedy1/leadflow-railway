// One source of truth (owner, 2026-11-28): the admin page, the team portal and the SMS reports all read the same week
// results, calculated from the saved quality records; there is no publishing step. Offline, fictional data.
import { describe, expect, it, vi } from "vitest";
import { createTeamLeaderboardHistoryService, LEGACY_TEAM_WEEK_ID } from "./teamLeaderboardHistoryService";
import { createMemoryTeamHistoryRepository } from "./teamLeaderboardHistoryRepository";
import { TEAM_SCORE_METRICS } from "../shared/teamLeaderboard";
import type { StoredIncident, TeamWeekCounts } from "./teamLeaderboardHistoryMetrics";
import baseline from "./teamLeaderboardWeeklySnapshot.json";

const NOW = Date.parse("2026-11-28T17:00:00Z"); // Saturday; current week starts 2026-11-22
const row = (id: string, jobs: number) => ({ id, name: `Team ${id}`, eligibleJobs: jobs,
  metrics: Object.fromEntries(TEAM_SCORE_METRICS.map(({ key }) => [key, { successful: jobs, eligible: jobs, complete: true }])) as never });
const countsFor = (weekStart: string): TeamWeekCounts => ({ period: { weekStart, weekEnd: new Date(Date.parse(`${weekStart}T12:00:00Z`) + 6 * 864e5).toISOString().slice(0, 10),
  weekConvention: "Sunday-start", coverageStart: weekStart, coverageEnd: weekStart }, teams: [row("1", 9), row("2", 6)], complete: true, warnings: [] });
const incident = (id: number, teamId: number, weekStart: string): StoredIncident & { weekStart: string } => ({ id, teamId, leadflowJobId: 100 + id, category: "cleaning_quality", attribution: "auto",
  status: "open", recleanStatus: "none", refundStatus: "none", processingStatus: "ok", reportedAtMs: NOW, severity: "medium", jobDate: weekStart, evidenceQuote: `complaint ${id}`,
  evidenceText: null, customerName: `Customer ${id}`, weekStart });
function make() {
  const saved: Array<StoredIncident & { weekStart: string }> = [];
  const service = createTeamLeaderboardHistoryService({ repository: createMemoryTeamHistoryRepository(), readWeek: vi.fn() as never,
    readCounts: vi.fn(async window => countsFor(window.weekStart)), now: () => NOW,
    quality: { readIncidents: async week => saved.filter(i => i.weekStart === week), record: vi.fn() as never, refresh: vi.fn(async () => undefined) } });
  return { service, saved };
}

describe("one source of truth for every week", () => {
  it("a newly recorded complaint is in the week's results at once (no publishing)", async () => {
    const { service, saved } = make();
    expect((await service.live("2026-11-22")).snapshot.details["1"].complaintCases).toBe(0);
    saved.push(incident(1, 1, "2026-11-22"), incident(2, 1, "2026-11-22"));
    const week = await service.live("2026-11-22");
    expect(week.snapshot.details["1"].complaintCases).toBe(2);
    expect(week.snapshot.publication.ownIncidents.map(i => i.complaint?.customerName)).toEqual(["Customer 1", "Customer 2"]);
    expect(week.historyId).toBeNull();
  });
  it("every week up to this one is listed (never 'not published'), newest first, at least 8 weeks", async () => {
    const weeks = await make().service.teamWeeks();
    expect(weeks[0].weekStart).toBe("2026-11-22");
    expect(weeks.length).toBeGreaterThanOrEqual(8);
    expect(weeks.every((w, i) => i === 0 || Date.parse(weeks[i - 1].weekStart) - Date.parse(w.weekStart) === 7 * 864e5)).toBe(true);
    expect(weeks.map(w => w.weekStart)).toContain(baseline.period.weekStart); // the historical week stays available
  });
  it("historical week reviewed by the older AI review, with no saved quality records: its historical result is kept", async () => {
    const { service } = make();
    const week = await service.live(baseline.period.weekStart);
    expect(week.historyId).toBe(LEGACY_TEAM_WEEK_ID);
    expect(week.snapshot.publication.ownIncidents).toEqual(baseline.publication.ownIncidents);
  });
  it("as soon as a week has saved quality records, it is calculated from them (same as the admin page)", async () => {
    const { service, saved } = make();
    saved.push(incident(3, 2, baseline.period.weekStart));
    const week = await service.live(baseline.period.weekStart);
    expect(week.historyId).toBeNull(); expect(week.snapshot.details["2"].complaintCases).toBe(1);
  });
  it("the Summary combines the same week results", async () => {
    const { service, saved } = make();
    saved.push(incident(1, 1, "2026-11-22"), incident(4, 1, "2026-11-08"));
    const summary = await service.teamSummary();
    expect(summary.publication.ownIncidents.filter(i => i.teamId === "1").length).toBeGreaterThanOrEqual(2);
  });
});
