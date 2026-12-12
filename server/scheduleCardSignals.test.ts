import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardSmarts, SPOTLIGHTS, type ScheduleAppointmentRisk, type ScheduleJobSignals } from "../shared/scheduleCardSignals";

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

// Part B (owner-approved 2026-12-11): the "may leave" score on the card. Invented customers only.
const risk = (extra: Partial<ScheduleAppointmentRisk> = {}): ScheduleAppointmentRisk => ({ jobId: 1, tier: "green", overdueWeeks: null, daysSinceLast: 14, usualGapDays: 14, newCleaningNumber: null, complaint: false, ...extra });

describe("smart schedule cards: may-leave score", () => {
  it("a customer back after a long gap gets a calm amber note, not red, and is not in May leave or At risk", () => {
    const smart = cardSmarts(job(), base, risk({ tier: "red", overdueWeeks: 3, daysSinceLast: 35, usualGapDays: 14 }));
    expect(smart).toMatchObject({ health: "amber", tags: [{ key: "returning", label: "Back after 5 wks", tone: "amber" }] });
    expect(smart.reasons).toEqual(["Back after a long gap: last cleaning 35 days ago, they usually come every 14 days. Worth making this one go well."]);
    expect(smart.spotlight).toEqual([]);
    expect(labels(cardSmarts(job(), null, risk({ tier: "red", overdueWeeks: 1, daysSinceLast: null })))).toEqual(["Back after a long gap"]);
    // It sits with the informational tags, after real problems.
    const busy = cardSmarts(job({ driveTimeSecs: 2700 }), { ...base, cardMissing: true }, risk({ tier: "red", overdueWeeks: 3, daysSinceLast: 35 }));
    expect(labels(busy)).toEqual(["No card", "45 min drive", "Back after 5 wks"]);
  });

  it("a new customer's 2nd to 4th cleaning says which one, amber, in May leave and New", () => {
    const smart = cardSmarts(job(), base, risk({ tier: "amber", newCleaningNumber: 2 }));
    expect(smart).toMatchObject({ health: "amber", tags: [{ key: "new_cleaning", label: "New · 2nd cleaning", tone: "amber" }] });
    expect(smart.reasons).toEqual(["New customer: this is their 2nd cleaning. About 4 in 10 new customers leave within 90 days."]);
    expect(smart.spotlight).toEqual(expect.arrayContaining(["may_leave", "new"]));
    expect(labels(cardSmarts(job(), base, risk({ tier: "amber", newCleaningNumber: 3 })))).toEqual(["New · 3rd cleaning"]);
    expect(labels(cardSmarts(job(), base, risk({ tier: "amber", newCleaningNumber: 4 })))).toEqual(["New · 4th cleaning"]);
  });

  it("a first cleaning keeps the existing New customer tag (no second tag) but the edge is amber", () => {
    const smart = cardSmarts(job({ isNewClient: true }), base, risk({ tier: "amber", newCleaningNumber: 1 }));
    expect(labels(smart)).toEqual(["New customer"]);
    expect(smart.health).toBe("amber");
    expect(smart.spotlight).toEqual(expect.arrayContaining(["may_leave", "new"]));
    // The page did not know they were new, but their history says so.
    expect(labels(cardSmarts(job(), base, risk({ tier: "amber", newCleaningNumber: 1 })))).toEqual(["New · 1st cleaning"]);
  });

  it("a green score adds nothing, and no score at all leaves step 1 unchanged", () => {
    expect(cardSmarts(job(), base, risk())).toMatchObject({ health: "green", tags: [], reasons: [], spotlight: [] });
    expect(cardSmarts(job(), base, null)).toEqual(cardSmarts(job(), base));
    const complaint = { ...base, complaint: { daysAgo: 3, teamId: null, teamName: null, teamAttributable: false, category: "other", quote: null } };
    expect(cardSmarts(job(), complaint, risk({ tier: "amber", complaint: true }))).toMatchObject({ health: "red", spotlight: expect.arrayContaining(["complaints", "risk", "may_leave"]) });
    expect(cardSmarts(job(), base, risk({ tier: "red", overdueWeeks: 4, daysSinceLast: 42, newCleaningNumber: 3 }))).toMatchObject({ health: "amber", spotlight: expect.arrayContaining(["may_leave", "new"]) });
  });

  it("a complaint note with no complaint record explains the amber edge", () => {
    expect(cardSmarts(job(), base, risk({ tier: "amber", complaint: true }))).toMatchObject({ health: "amber", tags: [], reasons: ["A complaint was noted on one of their cleanings in the last 90 days."], spotlight: ["may_leave"] });
  });

  it("May leave is a Spotlight pill, first in the row", () => {
    expect(SPOTLIGHTS[0]).toEqual({ key: "may_leave", label: "May leave", tone: "red" });
  });
});

describe("smart schedule cards part B: reads only", () => {
  it("the score and the overdue list are reads (queries), never changes", () => {
    const router = readFileSync(new URL("./leadflowScheduleRouter.ts", import.meta.url), "utf8");
    expect(router).toMatch(/dayRisk: agentProcedure\n\s+\.input\(z\.object\(\{ date: dateInput \}\)\)\n\s+\.query\(/);
    expect(router).toMatch(/overdueRegulars: agentProcedure\n\s+\.query\(/);
    const reader = readFileSync(new URL("./scheduleRiskToday.ts", import.meta.url), "utf8");
    expect(reader).not.toMatch(/\.(insert|update|delete)\(|INSERT |UPDATE |DELETE /);
  });
});
