// Quality check on a REAL local TiDB (owner-approved 2026-12-20): every agent's read-only quality_check over LeadFlow's own
// records. Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>).
// Nothing leaves this machine: no texts. Invented customers, phones, teams and complaints.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: vi.fn(async () => undefined) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { MAYA_TEAMMATE, type ChatRow, type Teammate } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { qualityCheck, QUALITY_CHECKS } from "./maya/qualityCheck";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
// Sunday 2026-12-20, 7:00 AM in New York; tomorrow is 2026-12-21.
const NOW = Date.parse("2026-12-20T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NIA: Teammate = { name: "Nia", role: "Quality lead", channel: "office", place: "the Quality control board" };
const TABLES = ["scheduling_teams", "leadflow_jobs", "cleaner_jobs", "team_quality_incidents", "team_day_override", "team_day_unavailability", "conversation_sessions",
  "team_review_weeks", "team_review_runs", "bookings", "ops_chat_messages"];

const phone = (n: number) => `(202) 555-${String(2000 + n).padStart(4, "0")}`;
async function job(id: number, date: string, name: string, n: number, teamId: number | null, options: { bookingId?: number | null; status?: string; notes?: string; origin?: string } = {}) {
  const bookingId = options.bookingId === undefined ? id : options.bookingId;
  await pool.query("INSERT INTO leadflow_jobs (id, origin, bookingId, jobDate, serviceDateTime, customerName, customerPhone, bookingStatus, teamId, customerNotes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, options.origin ?? (bookingId === null ? "launch27_import" : "native_schedule"), bookingId, date, `${date} 09:00`, name, phone(n), options.status ?? "scheduled", teamId, options.notes ?? null]);
}
let incidentId = 0;
async function incident(options: { n: number | null; at: number; category?: string; teamId?: number | null; status?: string; reclean?: string; refund?: string; quote?: string;
  primaryId?: number; detector?: string; channel?: string; jobId?: number; rating?: number; name?: string }) {
  incidentId += 1;
  await pool.query(`INSERT INTO team_quality_incidents (id, primaryId, sourceKey, channel, detector, reportedAtMs, weekStart, customerPhone, customerName, evidenceQuote, sourceRef, category,
    severity, leadflowJobId, teamId, attribution, status, recleanStatus, refundStatus, processingStatus, processingAttempts, createdAtMs, updatedAtMs)
    VALUES (?, ?, ?, ?, ?, ?, '2026-12-14', ?, ?, ?, ?, ?, 'medium', ?, ?, 'team', ?, ?, ?, 'done', 0, ?, ?)`,
  [incidentId, options.primaryId ?? null, `test:${incidentId}`, options.channel ?? "sms", options.detector ?? "claude_sms", options.at, options.n === null ? null : phone(options.n), options.name ?? null,
    options.quote ?? null, options.rating ? JSON.stringify({ leadflowJobId: options.jobId, rating: options.rating }) : null, options.category ?? "cleaning_quality", options.jobId ?? null,
    options.teamId ?? null, options.status ?? "open", options.reclean ?? "none", options.refund ?? "none", options.at, options.at]);
  return incidentId;
}
async function textedAt(n: number, at: number) {
  await pool.query("INSERT INTO conversation_sessions (leadPhone, messageHistory) VALUES (?, ?)",
    [`+1202555${2000 + n}`, JSON.stringify([{ role: "user", content: "hello", ts: at - HOUR }, { role: "assistant", content: "So sorry, we'll make it right.", ts: at }])]);
}
const metrics = (ratings: number, complaints: number) => ({ ratings: { successful: ratings, eligible: 10, complete: true }, complaints: { successful: complaints, eligible: 10, complete: true },
  recovery: { successful: 0, eligible: 0, complete: true }, eta: { successful: 10, eligible: 10, complete: true }, photos: { successful: 10, eligible: 10, complete: true } });
async function publish(weekStart: string, runId: string, teams: Array<{ id: number; name: string; ratings: number; complaints: number }>) {
  const publication = { publication: { weekLabel: weekStart, nextWeekLabel: "", publishedLabel: "", ownIncidents: [],
    teams: teams.map((team) => ({ id: String(team.id), name: team.name, eligibleJobs: 10, metrics: metrics(team.ratings, team.complaints) })) } };
  await pool.query("INSERT INTO team_review_runs (id, weekStart, ownerId, createdAtMs, updatedAtMs, status, payload, publication, publishedAtMs, publishedBy) VALUES (?, ?, 1, 1, 1, 'published', '{}', ?, 1, 1)",
    [runId, weekStart, JSON.stringify(publication)]);
  await pool.query("INSERT INTO team_review_weeks (weekStart, latestPublicationId, updatedAtMs) VALUES (?, ?, 1)", [weekStart, runId]);
}
async function counts() {
  const result: Record<string, number> = {};
  for (const table of TABLES) { const [rows]: any = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``); result[table] = Number(rows[0].n); }
  return result;
}
const row = (channel: string, authorName: string): ChatRow => ({ id: 1, channel, cleanerJobId: null, dmThread: null, authorName, authorRole: "office",
  body: "quality?", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) });

run("quality check on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    const migration = (file: string) => readFileSync(new URL(`./versioned-migrations/${file}`, import.meta.url), "utf8").replace(/^--.*$/gm, "");
    for (const file of ["0079_create_team_review_runs.sql", "0080_create_team_review_weeks.sql", "0083_create_team_quality_incidents.sql"])
      for (const statement of migration(file).split(";").map((part) => part.trim()).filter(Boolean)) await pool.query(statement);
    for (const table of TABLES) await pool.query(`DELETE FROM \`${table}\``);

    // Teams (scheduling team IDs; Launch27 imports carry the Launch27 team ID).
    for (const [id, name] of [[7, "Team Alba"], [8, "Team Bloom"], [9, "Team Cove"], [10, "Team Dune"]] as const)
      await pool.query("INSERT INTO scheduling_teams (id, name, launch27TeamId) VALUES (?, ?, ?)", [id, name, 500 + id]);

    // Earlier cleanings (so these customers are not first-time).
    await job(1, "2026-12-10", "Ivy Invented", 1, 7, { status: "completed" });
    await job(2, "2026-12-03", "Max Invented", 2, 8, { status: "completed" });
    await pool.query("INSERT INTO cleaner_jobs (completedJobId, cleanerProfileId, cleanerName, jobDate, customerPhone) VALUES (0, 0, 'Invented Cleaner', '2026-11-01', ?)", [phone(4)]);
    await job(3, "2026-12-19", "Rae Invented", 5, 9, { status: "completed" });
    await job(4, "2026-12-19", "Sam Invented", 6, 9, { status: "completed" });

    // Tomorrow.
    await job(101, "2026-12-21", "Ivy Invented", 1, 7, { notes: "Please send Team Bloom." });
    await job(102, "2026-12-21", "Max Invented", 2, 7, { notes: "Do not send Team Alba." });
    await job(103, "2026-12-21", "Nora Invented", 3, 508, { bookingId: null });            // Launch27 import: Launch27 team 508 = Team Bloom
    await job(104, "2026-12-21", "Otto Invented", 4, 9);
    await job(105, "2026-12-21", "Cancelled Invented", 1, 7, { status: "cancelled" });
    // Team Alba marked off tomorrow (a cleaner's text); Team Dune too, but Dune has no cleanings.
    await pool.query("INSERT INTO team_day_override (teamId, date, isAvailable, note) VALUES (7, '2026-12-21', 0, 'Off — Ana texted \"sick tomorrow\"')");
    await pool.query("INSERT INTO team_day_unavailability (teamId, date) VALUES (10, '2026-12-21')");
    // Today (owner, 2026-12-20: the team checks cover today and tomorrow): a first-time customer who asked for Team Bloom
    // got Team Cove, and Team Cove is marked off today.
    await job(201, "2026-12-20", "Gia Invented", 12, 9, { notes: "Please send Team Bloom." });
    await pool.query("INSERT INTO team_day_unavailability (teamId, date) VALUES (9, '2026-12-20')");

    // Every rating (owner, 2026-12-20): yesterday's portal reviews (Rae 2 stars with words, Sam 5 with tags), a rating
    // texted back (Una 4), Rae's same visit rated by text too (counted once), and one from the day before.
    await pool.query("UPDATE leadflow_jobs SET customerRating = 2, reviewFreeText = 'The oven was not done' WHERE id = 3");
    await pool.query("UPDATE leadflow_jobs SET customerRating = 5, reviewChipsSelected = 'on time,friendly' WHERE id = 4");
    for (const [jobDate, n, name, team, stars, said] of [["2026-12-19", 14, "Una Invented", "Team Bloom", 4, null], ["2026-12-19", 5, "Rae Invented", "Team Cove", 3, null],
      ["2026-12-18", 15, "Vic Invented", "Team Alba", 1, "Kitchen floor sticky"]] as const)
      await pool.query("INSERT INTO cleaner_jobs (completedJobId, cleanerProfileId, cleanerName, jobDate, customerPhone, customerName, teamName, customerRating, customerComplaint) VALUES (0, 0, 'Invented Cleaner', ?, ?, ?, ?, ?, ?)",
        [jobDate, phone(n), name, team, stars, said]);

    // Complaints.
    await incident({ n: 1, at: NOW - 10 * DAY, teamId: 7, quote: "The bathroom was skipped", jobId: 1, name: "Ivy Invented" });              // open 10 days
    const pat = await incident({ n: 7, at: NOW - 3 * HOUR, category: "team_service", teamId: 8, quote: "The team was rude", name: "Pat Invented" });
    await incident({ n: 7, at: NOW - 2 * HOUR, category: "team_service", teamId: 8, quote: "Still waiting", primaryId: pat });             // a further message: not counted twice
    await textedAt(7, NOW - HOUR);
    await incident({ n: 8, at: NOW - 5 * HOUR, category: "pricing_billing", quote: "I was charged twice", name: "Quinn Invented" });
    await incident({ n: 9, at: NOW - HOUR, status: "dismissed", quote: "Not a complaint" });
    await incident({ n: 10, at: NOW - 3 * DAY, category: "team_service", teamId: 7, status: "resolved" });
    await incident({ n: 11, at: NOW - 2 * DAY, teamId: 7, reclean: "requested" });
    // Ratings yesterday (2026-12-19, ET): Rae 2 stars, no text since; Sam 1 star, texted after.
    await incident({ n: null, at: Date.parse("2026-12-19T18:00:00Z"), category: "unclassified", channel: "rating", detector: "portal_rating", jobId: 3, rating: 2 });
    await incident({ n: null, at: Date.parse("2026-12-19T19:00:00Z"), category: "unclassified", channel: "rating", detector: "portal_rating", jobId: 4, rating: 1 });
    await textedAt(6, Date.parse("2026-12-19T20:00:00Z"));

    // Leaderboard: an older week and the latest published week (Alba 74, Cove 80, Bloom 82, Dune 100).
    await publish("2026-11-30", "00000000-0000-4000-8000-000000000001", [{ id: 8, name: "Team Bloom", ratings: 0, complaints: 0 }]);
    await publish("2026-12-07", "00000000-0000-4000-8000-000000000002", [{ id: 7, name: "Team Alba", ratings: 5, complaints: 8 }, { id: 8, name: "Team Bloom", ratings: 4, complaints: 10 },
      { id: 9, name: "Team Cove", ratings: 7, complaints: 8 }, { id: 10, name: "Team Dune", ratings: 10, complaints: 10 }]);
  });
  afterAll(async () => { await pool?.end(); });

  it("complaints: new in 24 hours (texted back or not), open over 48 hours, never dismissed ones or bare ratings", async () => {
    const report: any = await qualityCheck(db, NOW, ["new_complaints", "open_complaints"]);
    expect(Object.keys(report)).toEqual(["today", "tomorrow", "note", "new_complaints", "other_customer_issues", "open_complaints"]);
    expect(report.new_complaints.items).toEqual([
      expect.objectContaining({ customer: "Pat Invented", phone: "(202) 555-2007", said: "The team was rude", about: "team service", team: "Team Bloom", textedBackSince: true }),
    ]);
    // A double charge isn't a complaint (owner, 2026-12-20): it's listed apart, as what it is about.
    expect(report.other_customer_issues.items).toEqual([
      expect.objectContaining({ customer: "Quinn Invented", about: "pricing or billing", team: null, textedBackSince: false }),
    ]);
    expect(report.open_complaints.items).toEqual([expect.objectContaining({ customer: "Ivy Invented", daysOpen: 10, said: "The bathroom was skipped", team: "Team Alba", cleaningDate: "2026-12-10" })]);
  });

  it("low ratings: yesterday's, with no text from us since", async () => {
    const report: any = await qualityCheck(db, NOW, ["low_ratings"]);
    expect(report.low_ratings).toMatchObject({ date: "2026-12-19", lowRatings: 2, total: 1 });
    expect(report.low_ratings.items[0]).toMatchObject({ customer: "Rae Invented", phone: "(202) 555-2005", stars: 2, cleaningDate: "2026-12-19" });
  });

  it("today and tomorrow: complaint customers (tomorrow only), requested and avoided teams, same team after a complaint, called-out team", async () => {
    const report: any = await qualityCheck(db, NOW, ["complaint_customers_tomorrow", "requested_team", "avoided_team", "same_team_after_complaint", "called_out_team"]);
    expect(report.complaint_customers_tomorrow.items).toEqual([expect.objectContaining({ customer: "Ivy Invented", teamTomorrow: "Team Alba",
      latestComplaint: expect.objectContaining({ daysAgo: 10, teamComplainedAbout: "Team Alba" }) })]);
    expect(report.requested_team.items).toEqual([expect.objectContaining({ day: "today", customer: "Gia Invented", asked: "Team Bloom", teamToday: "Team Cove" }),
      expect.objectContaining({ day: "tomorrow", customer: "Ivy Invented", asked: "Team Bloom", teamTomorrow: "Team Alba" })]);
    expect(report.avoided_team.items).toEqual([expect.objectContaining({ customer: "Max Invented", teamTomorrow: "Team Alba" })]);
    expect(report.same_team_after_complaint.items).toEqual([expect.objectContaining({ customer: "Ivy Invented", teamTomorrow: "Team Alba" })]);
    expect(report.called_out_team.items).toEqual([{ day: "today", team: "Team Cove", markedOff: null, cleanings: [expect.objectContaining({ day: "today", customer: "Gia Invented" })] },
      { day: "tomorrow", team: "Team Alba", markedOff: "Off — Ana texted \"sick tomorrow\"",
        cleanings: [expect.objectContaining({ customer: "Ivy Invented" }), expect.objectContaining({ customer: "Max Invented" })] }]);
  });

  it("first-time customer with a lowest-scoring team (a Launch27 import mapped by its Launch27 team), and team trends", async () => {
    const report: any = await qualityCheck(db, NOW, ["first_time_low_team", "team_trends"]);
    expect(report.first_time_low_team).toMatchObject({ lowestTeams: ["Team Alba", "Team Cove", "Team Bloom"], scoresFrom: "the week of 2026-12-07" });
    expect(report.first_time_low_team.items).toEqual([expect.objectContaining({ day: "today", customer: "Gia Invented", teamToday: "Team Cove", teamScore: 80 }),
      expect.objectContaining({ day: "tomorrow", customer: "Nora Invented", teamTomorrow: "Team Bloom", teamScore: 82 })]);
    expect(report.team_trends.complaintsInLast7Days).toEqual([{ team: "Team Alba", complaints: 2 }]);
    expect(report.team_trends.lowestScores).toEqual([{ team: "Team Alba", score: 74 }, { team: "Team Cove", score: 80 }, { team: "Team Bloom", score: 82 }]);
  });

  it("every rating, 1 to 5 stars, for every agent: yesterday by default or the dates asked, per team; reads only", async () => {
    const before = await counts();
    for (const [teammate, channel] of [[MAYA_TEAMMATE, "command"], [NIA, "office"]] as const) {
      const tools = await createMayaTools(db, row(channel, "Jo Park"), { teammate, nowMs: () => NOW });
      expect(tools.definitions.some((tool) => tool.name === "ratings")).toBe(true);
      const yesterday: any = (await tools.run("ratings", {})).output;
      expect(yesterday.covers).toBe("cleanings on 2026-12-19");
      expect(yesterday.overall).toEqual({ count: 3, average: 3.67, stars: { 5: 1, 4: 1, 3: 0, 2: 1, 1: 0 } });
      expect(yesterday.ratings).toEqual(expect.arrayContaining([
        { customer: "Rae Invented", phone: "(202) 555-2005", stars: 2, cleaningDate: "2026-12-19", team: "Team Cove", comment: "The oven was not done" },
        { customer: "Sam Invented", phone: "(202) 555-2006", stars: 5, cleaningDate: "2026-12-19", team: "Team Cove", tags: "on time,friendly" },
        { customer: "Una Invented", phone: "(202) 555-2014", stars: 4, cleaningDate: "2026-12-19", team: "Team Bloom" }]));
      expect(yesterday.perTeam).toEqual([{ team: "Team Cove", count: 2, average: 3.5, stars: { 5: 1, 4: 0, 3: 0, 2: 1, 1: 0 } },
        { team: "Team Bloom", count: 1, average: 4, stars: { 5: 0, 4: 1, 3: 0, 2: 0, 1: 0 } }]);
      const twoDays: any = (await tools.run("ratings", { from: "2026-12-18", to: "2026-12-19" })).output;
      expect(twoDays.overall.count).toBe(4);
      expect(twoDays.ratings[twoDays.ratings.length - 1]).toMatchObject({ customer: "Vic Invented", stars: 1, comment: "Kitchen floor sticky", team: "Team Alba" });
      const bloom: any = (await tools.run("ratings", { from: "2026-12-18", to: "2026-12-19", team: "Bloom" })).output;
      expect(bloom.overall.count).toBe(1);
    }
    expect(await counts()).toEqual(before);
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });

  it("every agent has quality_check; it reads only (no rows change, no texts)", async () => {
    const before = await counts();
    for (const [teammate, channel] of [[MAYA_TEAMMATE, "command"], [NIA, "office"]] as const) {
      const tools = await createMayaTools(db, row(channel, "Jo Park"), { teammate, nowMs: () => NOW });
      expect(tools.definitions.some((tool) => tool.name === "quality_check")).toBe(true);
      const all: any = (await tools.run("quality_check", {})).output;
      expect(Object.keys(all)).toEqual(["today", "tomorrow", "note", "new_complaints", "other_customer_issues", ...QUALITY_CHECKS.slice(1)]);
      const one: any = (await tools.run("quality_check", { checks: ["avoided_team", "not_a_check"] })).output;
      expect(Object.keys(one)).toEqual(["today", "tomorrow", "note", "avoided_team"]);
    }
    expect(await counts()).toEqual(before);
    expect(fakes.sendSms).not.toHaveBeenCalled();
    const source = readFileSync(new URL("./maya/qualityCheck.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\bdb\.(insert|update|delete)\(|\b(INSERT|UPDATE|DELETE|REPLACE)\s/);
    expect(source).not.toMatch(/sendSms|openphone/i);
  });
});
