// Quality check (owner-approved 2026-12-20): the report from the facts, offline. Invented data only.
import { describe, expect, it } from "vitest";
import { buildQualityReport, QUALITY_CHECKS, type Complaint, type QualityFacts, type TomorrowJob } from "./maya/qualityCheck";

const NOW = Date.parse("2026-12-20T12:00:00Z"); // 7 AM Eastern, Dec 20
const HOUR = 3600_000, DAY = 24 * HOUR;
const complaint = (over: Partial<Complaint>): Complaint => ({ id: 1, reportedAtMs: NOW - HOUR, phone10: "5550001111", customer: "Ivy Reed", channel: "sms",
  category: "cleaning_quality", severity: "medium", said: "The bathroom wasn't cleaned", teamId: 7, teamName: "Team Alba", cleaningDate: "2026-12-19",
  status: "open", reclean: "none", refund: "none", ...over });
const job = (over: Partial<TomorrowJob>): TomorrowJob => ({ jobId: 100, customer: "Ivy Reed", phone10: "5550001111", time: "09:00", teamId: 7, teamName: "Team Alba",
  teamRequest: null, firstTime: false, ...over });
const facts = (over: Partial<QualityFacts>): QualityFacts => ({ complaints: [], ratings: [], lastTextedAt: new Map(), tomorrow: [], offTeams: new Map(), leaderboard: null, ...over });
const run = (over: Partial<QualityFacts>, checks?: typeof QUALITY_CHECKS[number][]) => buildQualityReport({ today: "2026-12-20", nowMs: NOW, facts: facts(over), checks }) as any;

describe("quality check report", () => {
  it("runs all ten checks when none are named, and only the named ones otherwise", () => {
    const all = run({});
    for (const check of QUALITY_CHECKS) expect(all[check], check).toBeDefined();
    const one = run({}, ["team_trends"]);
    expect(Object.keys(one).filter((key) => (QUALITY_CHECKS as readonly string[]).includes(key))).toEqual(["team_trends"]);
    expect(all.tomorrow).toBe("2026-12-21");
  });

  it("new complaints: last 24 hours, newest first, with texted-back and reclean/refund", () => {
    const report = run({ complaints: [complaint({ id: 1, reportedAtMs: NOW - 2 * HOUR }), complaint({ id: 2, reportedAtMs: NOW - HOUR, phone10: "5550002222", customer: "Max Cole", reclean: "requested" }),
      complaint({ id: 3, reportedAtMs: NOW - 30 * HOUR, customer: "Old One" })], lastTextedAt: new Map([["5550001111", NOW - HOUR]]) });
    expect(report.new_complaints.total).toBe(2);
    expect(report.new_complaints.items.map((item: any) => item.customer)).toEqual(["Max Cole", "Ivy Reed"]);
    expect(report.new_complaints.items[0]).toMatchObject({ phone: "(555) 000-2222", textedBackSince: false, reclean: "requested", about: "cleaning quality", how: "text" });
    expect(report.new_complaints.items[1].textedBackSince).toBe(true);
  });

  it("open complaints: open over 48 hours with no reclean and no refund", () => {
    const report = run({ complaints: [complaint({ id: 1, reportedAtMs: NOW - 3 * DAY, customer: "A" }), complaint({ id: 2, reportedAtMs: NOW - 3 * DAY, reclean: "requested", customer: "B" }),
      complaint({ id: 3, reportedAtMs: NOW - 3 * DAY, status: "resolved", customer: "C" }), complaint({ id: 4, reportedAtMs: NOW - 47 * HOUR, customer: "D" })] });
    expect(report.open_complaints.items.map((item: any) => item.customer)).toEqual(["A"]);
    expect(report.open_complaints.items[0].daysOpen).toBe(3);
  });

  it("complaint customers tomorrow: within 60 days, shows tomorrow's team and the team complained about", () => {
    const report = run({ complaints: [complaint({ reportedAtMs: NOW - 10 * DAY, teamName: "Team Bloom" }), complaint({ phone10: "5550009999", reportedAtMs: NOW - 70 * DAY })],
      tomorrow: [job({}), job({ jobId: 101, customer: "Long Ago", phone10: "5550009999" }), job({ jobId: 102, customer: "Never", phone10: "5550003333" })] });
    expect(report.complaint_customers_tomorrow.items).toHaveLength(1);
    expect(report.complaint_customers_tomorrow.items[0]).toMatchObject({ customer: "Ivy Reed", teamTomorrow: "Team Alba", latestComplaint: { daysAgo: 10, teamComplainedAbout: "Team Bloom" } });
  });

  it("low ratings: yesterday's 1-3 stars with no text since and nothing recorded", () => {
    const yesterday = Date.parse("2026-12-19T18:00:00Z");
    const rating = { id: 1, reportedAtMs: yesterday, rating: 2, phone10: "5550001111", customer: "Ivy Reed", teamName: "Team Alba", cleaningDate: "2026-12-19", complaintStatus: "open", reclean: "none", refund: "none" };
    const report = run({ ratings: [rating, { ...rating, id: 2, phone10: "5550002222", customer: "Texted" }, { ...rating, id: 3, customer: "Refunded", phone10: "5550004444", refund: "issued" },
      { ...rating, id: 4, customer: "Today", phone10: "5550005555", reportedAtMs: NOW - HOUR }], lastTextedAt: new Map([["5550002222", yesterday + HOUR]]) });
    expect(report.low_ratings.lowRatings).toBe(3);
    expect(report.low_ratings.items.map((item: any) => item.customer)).toEqual(["Ivy Reed"]);
    expect(report.low_ratings.items[0].stars).toBe(2);
  });

  it("requested and avoided teams", () => {
    const report = run({ tomorrow: [
      job({ jobId: 1, customer: "Wants Bloom", teamRequest: { kind: "want", teamId: 8, teamName: "Team Bloom", quote: "Always send Bloom" } }),
      job({ jobId: 2, customer: "Has Alba", teamRequest: { kind: "want", teamId: 7, teamName: "Team Alba", quote: "Alba please" } }),
      job({ jobId: 3, customer: "Avoid Alba", teamRequest: { kind: "avoid", teamId: 7, teamName: "Team Alba", quote: "Not Alba" } }),
      job({ jobId: 4, customer: "Avoid Bloom", teamRequest: { kind: "avoid", teamId: 8, teamName: "Team Bloom", quote: "Not Bloom" } }),
      job({ jobId: 5, customer: "Unassigned", teamId: null, teamName: null, teamRequest: { kind: "want", teamId: 8, teamName: "Team Bloom", quote: "Bloom" } }),
    ] });
    expect(report.requested_team.items.map((item: any) => item.customer)).toEqual(["Wants Bloom", "Unassigned"]);
    expect(report.requested_team.items[1].teamTomorrow).toBe("no team assigned");
    expect(report.avoided_team.items.map((item: any) => item.customer)).toEqual(["Avoid Alba"]);
  });

  it("same team after complaint: team categories only, within 90 days, same team", () => {
    const report = run({ complaints: [complaint({ reportedAtMs: NOW - 20 * DAY }), complaint({ phone10: "5550002222", category: "pricing_billing" }),
      complaint({ phone10: "5550003333", reportedAtMs: NOW - 100 * DAY }), complaint({ phone10: "5550004444", teamId: 8 })],
      tomorrow: [job({}), job({ jobId: 2, customer: "Billing", phone10: "5550002222" }), job({ jobId: 3, customer: "Old", phone10: "5550003333" }), job({ jobId: 4, customer: "Other team", phone10: "5550004444" })] });
    expect(report.same_team_after_complaint.items.map((item: any) => item.customer)).toEqual(["Ivy Reed"]);
  });

  it("called-out team still booked, with the note", () => {
    const report = run({ offTeams: new Map([[7, "Off — Ana texted \"sick\""], [9, null]]), tomorrow: [job({}), job({ jobId: 2, customer: "Second" }), job({ jobId: 3, customer: "Bloom job", teamId: 8, teamName: "Team Bloom" })] });
    expect(report.called_out_team.total).toBe(1);
    expect(report.called_out_team.items[0]).toMatchObject({ team: "Team Alba", markedOff: "Off — Ana texted \"sick\"" });
    expect(report.called_out_team.items[0].cleanings).toHaveLength(2);
  });

  it("first-time customer with a lowest-scoring team, and team trends", () => {
    const leaderboard = { weekStart: "2026-12-07", teams: [{ teamId: 7, name: "Team Alba", total: 61 }, { teamId: 8, name: "Team Bloom", total: 92 }, { teamId: 9, name: "Team Cove", total: 70 },
      { teamId: 10, name: "Team Dune", total: 80 }] };
    const report = run({ leaderboard, tomorrow: [job({ firstTime: true }), job({ jobId: 2, customer: "Returning" }), job({ jobId: 3, customer: "New Bloom", firstTime: true, teamId: 8, teamName: "Team Bloom" })],
      complaints: [complaint({ id: 1 }), complaint({ id: 2, reportedAtMs: NOW - 3 * DAY }), complaint({ id: 3, teamId: 8, teamName: "Team Bloom" }), complaint({ id: 4, reportedAtMs: NOW - 9 * DAY }),
        complaint({ id: 5, teamId: 8, category: "scheduling" })] });
    expect(report.first_time_low_team.lowestTeams).toEqual(["Team Alba", "Team Cove", "Team Dune"]);
    expect(report.first_time_low_team.items).toEqual([expect.objectContaining({ customer: "Ivy Reed", teamScore: 61 })]);
    expect(report.team_trends.complaintsInLast7Days).toEqual([{ team: "Team Alba", complaints: 2 }]);
    expect(report.team_trends.lowestScores[0]).toEqual({ team: "Team Alba", score: 61 });
  });

  it("says so when no leaderboard week is published", () => {
    const report = run({ tomorrow: [job({ firstTime: true })] });
    expect(report.first_time_low_team).toMatchObject({ total: 0, note: expect.stringContaining("No leaderboard week") });
    expect(report.team_trends).toMatchObject({ lowestScores: [], note: expect.stringContaining("No leaderboard week") });
  });
});
