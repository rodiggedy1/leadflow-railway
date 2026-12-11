import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardSmarts, SPOTLIGHTS, type ScheduleJobSignals } from "../shared/scheduleCardSignals";

// Smart schedule cards, step 1 (owner-approved 2026-12-11): the tag rules, with invented customers only.
const base: ScheduleJobSignals = { jobId: 1, isVip: false, usualTeam: null, memory: [], lastVisit: null, lastRated: null, complaint: null, complaintsIn90Days: 0,
  reschedulesIn30Days: 0, confirmationProblem: null, cardMissing: false, teamRequest: null };
const job = (extra: Partial<Parameters<typeof cardSmarts>[0]> = {}) => ({ assignedTeamId: 7, assignedTeamName: "Team Rosa", driveTimeSecs: 900, isNewClient: false, ...extra });
const labels = (smart: ReturnType<typeof cardSmarts>) => smart.tags.map(tag => tag.label);

describe("smart schedule cards: tag rules", () => {
  it("a customer with nothing to flag is green with no tags", () => {
    const smart = cardSmarts(job(), base);
    expect(smart).toMatchObject({ health: "green", tags: [], reasons: [], spotlight: [] });
  });

  it("works before the day's facts arrive: only drive time and new customer", () => {
    expect(labels(cardSmarts(job({ driveTimeSecs: 1800, isNewClient: true }), null))).toEqual(["30 min drive", "New customer"]);
    expect(cardSmarts(job({ driveTimeSecs: 1799 }), undefined).tags).toEqual([]);
  });

  it("a complaint about the booked team is red, says so, and is in the At risk and Complaint spotlights", () => {
    const smart = cardSmarts(job(), { ...base, complaint: { daysAgo: 12, teamId: 7, teamName: "Team Rosa", teamAttributable: true, category: "cleaning_quality", quote: "Baseboards skipped" }, complaintsIn90Days: 2 });
    expect(smart.health).toBe("red");
    expect(labels(smart)).toEqual(["Complaint · 12d ago", "Same team as complaint"]);
    expect(smart.reasons[0]).toBe("Complained 12 days ago about cleaning quality: “Baseboards skipped” (2 complaints in 90 days)");
    expect(smart.spotlight).toEqual(expect.arrayContaining(["complaints", "risk"]));
  });

  it("a complaint about another team, or one not traced to a team, is not 'same team'", () => {
    const other = { daysAgo: 0, teamId: 9, teamName: "Team Ivy", teamAttributable: true, category: "team_service", quote: null };
    expect(labels(cardSmarts(job(), { ...base, complaint: other }))).toEqual(["Complaint · today"]);
    expect(labels(cardSmarts(job(), { ...base, complaint: { ...other, teamId: 7, teamAttributable: false } }))).toEqual(["Complaint · today"]);
  });

  it("a low rating (3★ or less) is red; with the same team booked it also says so; 4★ is not flagged", () => {
    const low = cardSmarts(job(), { ...base, lastRated: { date: "2031-01-02", teamName: "team rosa", rating: 3 } });
    expect(labels(low)).toEqual(["Same team as low rating", "3★ last visit"]);
    expect(low.health).toBe("red");
    expect(cardSmarts(job(), { ...base, lastRated: { date: "2031-01-02", teamName: "Team Rosa", rating: 4 } }).tags).toEqual([]);
  });

  it("team requests: asked-for team booked is a green check; another team is amber; 'don't send' is red only when that team is booked", () => {
    const want = (teamId: number) => ({ ...base, teamRequest: { kind: "want" as const, teamId, teamName: teamId === 7 ? "Team Rosa" : "Team Ivy", quote: "Prefers them", source: "office" as const } });
    expect(cardSmarts(job(), want(7))).toMatchObject({ health: "green", tags: [{ label: "Requested Team Rosa ✓", tone: "green" }], spotlight: ["team_requests"] });
    const wrong = cardSmarts(job(), want(9));
    expect(wrong).toMatchObject({ health: "amber", tags: [{ label: "Asked for Team Ivy", tone: "amber" }] });
    expect(wrong.reasons).toEqual(["The office notes ask for Team Ivy, but Team Rosa is booked."]);
    expect(cardSmarts(job({ assignedTeamId: null, assignedTeamName: null }), want(9)).reasons).toEqual(["The office notes ask for Team Ivy and no team is assigned yet."]);
    const avoid = (teamId: number) => ({ ...base, teamRequest: { kind: "avoid" as const, teamId, teamName: "Team Rosa", quote: "Don't send Team Rosa", source: "general" as const } });
    expect(cardSmarts(job(), avoid(7))).toMatchObject({ health: "red", tags: [{ label: "Asked not to send Team Rosa" }] });
    expect(cardSmarts(job({ assignedTeamId: 9 }), avoid(7))).toMatchObject({ health: "green", tags: [], spotlight: ["team_requests"] });
  });

  it("confirmation call problems: cancel and reschedule are red, no answer is amber", () => {
    expect(cardSmarts(job(), { ...base, confirmationProblem: "cancel" })).toMatchObject({ health: "red", tags: [{ label: "Asked to cancel" }] });
    expect(cardSmarts(job(), { ...base, confirmationProblem: "reschedule" })).toMatchObject({ health: "red", tags: [{ label: "Asked to reschedule" }] });
    expect(cardSmarts(job(), { ...base, confirmationProblem: "no_answer" })).toMatchObject({ health: "amber", tags: [{ label: "Confirmation: no answer" }] });
  });

  it("reschedules: once is nothing, twice is amber, three times is red", () => {
    expect(cardSmarts(job(), { ...base, reschedulesIn30Days: 1 }).tags).toEqual([]);
    expect(cardSmarts(job(), { ...base, reschedulesIn30Days: 2 })).toMatchObject({ health: "amber", tags: [{ label: "Rescheduled 2× in 30d" }] });
    expect(cardSmarts(job(), { ...base, reschedulesIn30Days: 3 })).toMatchObject({ health: "red", tags: [{ label: "Rescheduled 3× in 30d" }] });
  });

  it("no card is amber, VIP is purple and does not change the edge colour", () => {
    expect(cardSmarts(job(), { ...base, cardMissing: true })).toMatchObject({ health: "amber", tags: [{ label: "No card", tone: "amber" }] });
    expect(cardSmarts(job(), { ...base, isVip: true })).toMatchObject({ health: "green", tags: [{ label: "VIP", tone: "purple" }], spotlight: ["vip"] });
  });

  it("tags come most-serious first, so the three shown on the card are the ones that matter", () => {
    const smart = cardSmarts(job({ driveTimeSecs: 2700, isNewClient: true }), { ...base, isVip: true, cardMissing: true, reschedulesIn30Days: 2, confirmationProblem: "no_answer",
      complaint: { daysAgo: 3, teamId: null, teamName: null, teamAttributable: false, category: "other", quote: null } });
    expect(labels(smart)).toEqual(["Complaint · 3d ago", "Confirmation: no answer", "Rescheduled 2× in 30d", "No card", "45 min drive", "VIP", "New customer"]);
  });

  it("every Spotlight key a card can carry has a pill", () => {
    const keys = new Set(SPOTLIGHTS.map(item => item.key));
    for (const key of ["risk", "complaints", "team_requests", "confirmation", "no_card", "long_drive", "vip", "new"]) expect(keys.has(key as never)).toBe(true);
  });
});

describe("smart schedule cards: reads only", () => {
  it("the day lookup is a read (query), never a change", () => {
    const router = readFileSync(new URL("./leadflowScheduleRouter.ts", import.meta.url), "utf8");
    expect(router).toMatch(/daySignals: agentProcedure\n\s+\.input\(z\.object\(\{ date: dateInput \}\)\)\n\s+\.query\(/);
    const reader = readFileSync(new URL("./scheduleDaySignals.ts", import.meta.url), "utf8");
    expect(reader).not.toMatch(/\.(insert|update|delete)\(|INSERT |UPDATE |DELETE /);
  });
});
