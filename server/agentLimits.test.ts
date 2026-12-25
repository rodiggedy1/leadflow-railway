// Agent limits fix (owner-approved 2026-12-20): 1) teammates never say they can't call or text; 2) every rating, 1-5
// stars; 3) the five team checks cover today and tomorrow. Offline, invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dutiesInstructions, MORNING_LOOKUPS, morningRequest, morningSystem, type DutyAgent } from "./maya/morning";
import { buildQualityReport, QUALITY_CHECKS, type QualityFacts, type TomorrowJob } from "./maya/qualityCheck";
import { buildRatingsReport, ratingDates, RATINGS_LIST_LIMIT, type Rating } from "./maya/ratingsCheck";

const read = (path: string) => readFileSync(path, "utf8");
const NOW = Date.parse("2026-12-20T12:00:00Z"); // 7 AM Eastern, Sunday Dec 20
const HOUR = 3600_000;

describe("1. never says it can't call or text", () => {
  const agent: DutyAgent = { name: "Bloom", channel: "office", role: "Quality", place: "the Quality control board", forPerson: "Rohan",
    duties: [{ text: "Check yesterday's ratings", by: "Rohan", at: NOW }] };
  it("the 7 AM check stays lookups-only but tells the teammate to offer calls and texts as fix steps", () => {
    const request = morningRequest(agent, NOW);
    expect(request).toContain("Only look things up: don't change, book or send anything in this check.");
    expect(request).toContain("never say you can't call, text, book or change something");
    expect(request).toContain("put it in fixSteps and offer it at the end of spoken");
    expect(request).toContain("as soon as Rohan OKs your plan");
    expect(request).not.toContain("If you can't check a duty with your lookups");
  });
  it("the check's instructions name the board tools it can use once OK'd", () => {
    const system = morningSystem(["text_customer", "call_person", "text_team"]);
    expect(system).toContain("On your board you also have these tools for doing things: text_customer, call_person, text_team.");
    expect(system).toContain("offer them in fixSteps instead of saying you can't");
    expect(morningSystem([])).not.toContain("On your board you also have");
    const source = read("server/maya/morning.ts");
    expect(source).toContain("const boardActions = tools.definitions.map((tool) => tool.name).filter((name) => !MORNING_LOOKUPS.includes(name));");
    expect(source).toContain("system: `${system}\\n\\n${morningSystem(boardActions)}`");
    // Still only lookups (and the report) are offered in the check: nothing is sent while nobody is watching.
    expect(source).toContain("const definitions = [...tools.definitions.filter((tool) => MORNING_LOOKUPS.includes(tool.name)), MORNING_REPORT_TOOL];");
    for (const action of ["text_customer", "call_person", "text_team", "change_booking", "book_cleaning", "send_payment_link"]) expect(MORNING_LOOKUPS).not.toContain(action);
  });
  it("the board summary instructions say the same", () => {
    const text = dutiesInstructions(agent);
    expect(text).toContain("Calling, texting, booking and changing cleanings are among your tools here: never say you can't do them.");
  });
});

const rating = (over: Partial<Rating>): Rating => ({ source: "portal", jobId: 1, cleaningDate: "2026-12-19", phone10: "5550001111", customer: "Ivy Reed", stars: 5,
  team: "Team Alba", tags: null, comment: null, ...over });

describe("2. every rating, 1 to 5 stars", () => {
  it("defaults to yesterday; takes a range either way round; ignores a bad date", () => {
    expect(ratingDates(NOW, {})).toEqual({ from: "2026-12-19", to: "2026-12-19" });
    expect(ratingDates(NOW, { from: "2026-12-01", to: "2026-12-19" })).toEqual({ from: "2026-12-01", to: "2026-12-19" });
    expect(ratingDates(NOW, { from: "2026-12-19", to: "2026-12-01" })).toEqual({ from: "2026-12-01", to: "2026-12-19" });
    expect(ratingDates(NOW, { from: "2026-12-14" })).toEqual({ from: "2026-12-14", to: "2026-12-14" });
    expect(ratingDates(NOW, { from: "last week" })).toEqual({ from: "2026-12-19", to: "2026-12-19" });
  });
  it("lists every star from 1 to 5 with the comment, and counts and averages overall and per team", () => {
    const report: any = buildRatingsReport({ from: "2026-12-19", to: "2026-12-19", ratings: [
      rating({ jobId: 1, stars: 5, tags: "on time,friendly", comment: "Spotless!" }),
      rating({ jobId: 2, phone10: "5550002222", customer: "Max Cole", stars: 4 }),
      rating({ jobId: 3, phone10: "5550003333", customer: "Ana Lee", stars: 3, team: "Team Bloom", source: "text_or_tracker", comment: "Missed the oven" }),
      rating({ jobId: 4, phone10: "5550004444", customer: "Bo Ray", stars: 2, team: "Team Bloom", source: "text_or_tracker" }),
      rating({ jobId: 5, phone10: "5550005555", customer: "Cy Moe", stars: 1, team: null }),
    ] });
    expect(report.covers).toBe("cleanings on 2026-12-19");
    expect(report.ratings.map((item: any) => item.stars).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(report.overall).toEqual({ count: 5, average: 3, stars: { 5: 1, 4: 1, 3: 1, 2: 1, 1: 1 } });
    expect(report.perTeam).toEqual([
      { team: "Team Alba", count: 2, average: 4.5, stars: { 5: 1, 4: 1, 3: 0, 2: 0, 1: 0 } },
      { team: "Team Bloom", count: 2, average: 2.5, stars: { 5: 0, 4: 0, 3: 1, 2: 1, 1: 0 } },
      { team: "No team recorded", count: 1, average: 1, stars: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 1 } },
    ]);
    expect(report.ratings.find((item: any) => item.customer === "Ivy Reed")).toEqual({ customer: "Ivy Reed", phone: "(555) 000-1111", stars: 5, cleaningDate: "2026-12-19",
      team: "Team Alba", tags: "on time,friendly", comment: "Spotless!" });
    expect(report.ratings.find((item: any) => item.customer === "Ana Lee").comment).toBe("Missed the oven");
  });
  it("a visit rated on the portal and by text counts once (the portal review)", () => {
    const report: any = buildRatingsReport({ from: "2026-12-19", to: "2026-12-19", ratings: [
      rating({ source: "text_or_tracker", jobId: 9, stars: 4 }), rating({ source: "portal", jobId: 1, stars: 5, comment: "Great" })] });
    expect(report.overall.count).toBe(1);
    expect(report.ratings[0]).toMatchObject({ stars: 5, comment: "Great" });
  });
  it("one team only, newest first, and only the newest 100 listed while the totals count all", () => {
    const many = Array.from({ length: 130 }, (_, i) => rating({ jobId: i + 1, phone10: `555000${String(i).padStart(4, "0")}`, cleaningDate: i < 65 ? "2026-12-18" : "2026-12-19",
      stars: i % 2 ? 4 : 5, team: i % 13 === 0 ? "Team Bloom" : "Team Alba" }));
    const all: any = buildRatingsReport({ from: "2026-12-18", to: "2026-12-19", ratings: many });
    expect(all.covers).toBe("cleanings from 2026-12-18 to 2026-12-19");
    expect(all.ratings).toHaveLength(RATINGS_LIST_LIMIT);
    expect(all.overall.count).toBe(130);
    expect(all.listed).toBe("the newest 100 of 130; the count and averages include all 130");
    expect(all.ratings[0].cleaningDate).toBe("2026-12-19");
    const bloom: any = buildRatingsReport({ from: "2026-12-18", to: "2026-12-19", ratings: many, team: "bloom" });
    expect(bloom.team).toBe("bloom");
    expect(bloom.overall.count).toBe(10);
    expect(bloom.perTeam.map((team: any) => team.team)).toEqual(["Team Bloom"]);
  });
  it("is a read-only tool every teammate has, in chat and in the 7 AM check; low_ratings is unchanged", () => {
    const tools = read("server/maya/tools.ts");
    expect(tools).toContain('{ name: "ratings", description: "Every star rating customers gave, 1 to 5,');
    expect(tools).toContain('case "ratings": {');
    expect(tools).toMatch(/const READ_ONLY = \[[^\]]*"ratings"/);
    expect(MORNING_LOOKUPS).toContain("ratings");
    const source = read("server/maya/ratingsCheck.ts");
    expect(source).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b|sendSms|\.insert\(|\.update\(|\.delete\(/);
    expect(read("server/maya/qualityCheck.ts")).toContain("rule: \"1-3 stars, no text from us since and nothing recorded on the complaint\"");
  });
});

const job = (over: Partial<TomorrowJob>): TomorrowJob => ({ jobId: 100, customer: "Ivy Reed", phone10: "5550001111", time: "09:00", teamId: 7, teamName: "Team Alba",
  teamRequest: null, firstTime: false, ...over });
const facts = (over: Partial<QualityFacts>): QualityFacts => ({ complaints: [], ratings: [], lastTextedAt: new Map(), tomorrow: [], offTeams: new Map(), leaderboard: null, ...over });
const run = (over: Partial<QualityFacts>, checks?: typeof QUALITY_CHECKS[number][]) => buildQualityReport({ today: "2026-12-20", nowMs: NOW, facts: facts(over), checks }) as any;

describe("3. team checks cover today and tomorrow", () => {
  it("requested and avoided teams: today's and tomorrow's, each labelled with its day", () => {
    const want = { kind: "want" as const, teamId: 8, teamName: "Team Bloom", quote: "Always send Bloom" };
    const avoid = { kind: "avoid" as const, teamId: 7, teamName: "Team Alba", quote: "Not Alba" };
    const report = run({ today: [job({ jobId: 1, customer: "Today Wants", teamRequest: want }), job({ jobId: 2, customer: "Today Avoids", teamRequest: avoid })],
      tomorrow: [job({ jobId: 3, customer: "Tomorrow Wants", teamRequest: want })] });
    // Plus saved preferred teams for the next 7 days (owner-approved 2026-12-25, "Approve team plan").
    expect(report.requested_team.covers).toBe("today (2026-12-20) and tomorrow (2026-12-21); saved preferred teams through 2026-12-27");
    expect(report.requested_team.items).toEqual([
      expect.objectContaining({ day: "today", customer: "Today Wants", teamToday: "Team Alba", asked: "Team Bloom" }),
      expect.objectContaining({ day: "tomorrow", customer: "Tomorrow Wants", teamTomorrow: "Team Alba", asked: "Team Bloom" })]);
    expect(report.avoided_team.items).toEqual([expect.objectContaining({ day: "today", customer: "Today Avoids", teamToday: "Team Alba" })]);
  });
  it("same team after a complaint, and first-time customers with a low team, today too", () => {
    const complaint = { id: 1, reportedAtMs: NOW - 20 * 24 * HOUR, phone10: "5550001111", customer: "Ivy Reed", channel: "sms", category: "cleaning_quality", severity: "medium",
      said: "The bathroom wasn't cleaned", teamId: 7, teamName: "Team Alba", cleaningDate: "2026-11-30", status: "open", reclean: "none", refund: "none" };
    const leaderboard = { weekStart: "2026-12-07", teams: [{ teamId: 7, name: "Team Alba", total: 61 }, { teamId: 8, name: "Team Bloom", total: 92 }, { teamId: 9, name: "Team Cove", total: 70 },
      { teamId: 10, name: "Team Dune", total: 80 }] };
    const report = run({ complaints: [complaint], leaderboard, today: [job({}), job({ jobId: 5, customer: "New Today", phone10: "5550009999", firstTime: true })],
      tomorrow: [job({ jobId: 6, customer: "New Tomorrow", phone10: "5550008888", firstTime: true })] });
    expect(report.same_team_after_complaint.items).toEqual([expect.objectContaining({ day: "today", customer: "Ivy Reed", teamToday: "Team Alba" })]);
    expect(report.first_time_low_team.items).toEqual([expect.objectContaining({ day: "today", customer: "New Today", teamScore: 61 }),
      expect.objectContaining({ day: "tomorrow", customer: "New Tomorrow", teamScore: 61 })]);
  });
  it("called-out team: marked off today with cleanings today, and marked off tomorrow with cleanings tomorrow, kept apart", () => {
    const report = run({ offTeamsToday: new Map([[7, "Off — Ana texted \"sick today\""]]), offTeams: new Map([[8, null]]),
      today: [job({ jobId: 1 }), job({ jobId: 2, customer: "Bloom today", teamId: 8, teamName: "Team Bloom" })],
      tomorrow: [job({ jobId: 3, customer: "Alba tomorrow" }), job({ jobId: 4, customer: "Bloom tomorrow", teamId: 8, teamName: "Team Bloom" })] });
    expect(report.called_out_team.total).toBe(2);
    expect(report.called_out_team.items).toEqual([
      expect.objectContaining({ day: "today", team: "Team Alba", markedOff: "Off — Ana texted \"sick today\"", cleanings: [expect.objectContaining({ day: "today", customer: "Ivy Reed" })] }),
      expect.objectContaining({ day: "tomorrow", team: "Team Bloom", cleanings: [expect.objectContaining({ day: "tomorrow", customer: "Bloom tomorrow" })] })]);
  });
  it("complaint customers stays tomorrow only", () => {
    const complaint = { id: 1, reportedAtMs: NOW - 10 * 24 * HOUR, phone10: "5550001111", customer: "Ivy Reed", channel: "sms", category: "cleaning_quality", severity: "medium",
      said: "The bathroom wasn't cleaned", teamId: 7, teamName: "Team Alba", cleaningDate: "2026-12-10", status: "open", reclean: "none", refund: "none" };
    const report = run({ complaints: [complaint], today: [job({ jobId: 1 })], tomorrow: [] }, ["complaint_customers_tomorrow"]);
    expect(report.complaint_customers_tomorrow.total).toBe(0);
  });
  it("the loader reads today's cleanings and day-off teams too, and the tool says today and tomorrow", () => {
    const source = read("server/maya/qualityCheck.ts");
    expect(source).toContain("const todayJobs: TomorrowJob[] = needToday ? await dayJobs(today) : [];");
    expect(source).toContain("const offTeamsToday = checks.has(\"called_out_team\") ? await offTeamsOn(today) : new Map<number, string | null>();");
    expect(source).toContain("return { complaints, ratings, lastTextedAt, tomorrow: tomorrowJobs, offTeams, leaderboard, today: todayJobs, offTeamsToday, preferredAhead, avoidedAhead };");
    const tools = read("server/maya/tools.ts");
    expect(tools).toContain("called_out_team (a team marked off today or tomorrow still has cleanings that day)");
    expect(tools).toContain("requested_team (today's or tomorrow's notes ask for a team that isn't assigned, or a customer's saved preferred team isn't the team assigned in the next 7 days)");
  });
});
