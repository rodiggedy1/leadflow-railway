// A customer's preferred team (owner-approved 2026-12-25, "Approve team plan"). Offline: no database, AI, texts or calls.
// Invented data only. The database side is in server/instinct/teamPreferences.localdb.test.ts.
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pickTeam, teamKey } from "./teams/teamPreferences";
import { cardSmarts, type ScheduleJobSignals } from "../shared/scheduleCardSignals";
import { buildQualityReport, type QualityFacts } from "./maya/qualityCheck";
import { modelBookingActionSchema } from "../shared/claudeBookingActions";
import { SMS_HISTORY_AND_RECORDS_INSTRUCTIONS } from "./instinct/smsBookingQuoteGeneration";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const TEAMS = [{ id: 4, name: "Team Go Green" }, { id: 5, name: "Team Blue" }, { id: 6, name: "Team Blue Sky" }];

describe("finding the team a customer or a person names", () => {
  it("reads names the way people write them", () => {
    expect(teamKey("Team GoGreen")).toBe("gogreen");
    expect(teamKey("go green")).toBe("gogreen");
    expect(teamKey("GOGREEN")).toBe("gogreen");
  });
  it("an exact name first, then the one team that contains it; otherwise a plain question", () => {
    expect(pickTeam(TEAMS, "gogreen")).toEqual({ team: TEAMS[0] });
    expect(pickTeam(TEAMS, "Team Blue")).toEqual({ team: TEAMS[1] }); // exact beats "Blue Sky"
    expect(pickTeam(TEAMS, "sky")).toEqual({ team: TEAMS[2] });
    expect(pickTeam(TEAMS, "Purple")).toEqual({ error: 'No active team is called "Purple".' });
    expect(pickTeam([TEAMS[1], TEAMS[2], { id: 7, name: "Blue Moon" }], "blu")).toMatchObject({ error: expect.stringContaining("Which one?") });
    expect(pickTeam(TEAMS, "  ")).toMatchObject({ error: expect.any(String) });
  });
});

describe("schedule cards: the saved preferred team", () => {
  const signals = (teamRequest: ScheduleJobSignals["teamRequest"]): ScheduleJobSignals => ({ jobId: 1, isVip: false, usualTeam: null, memory: [], lastVisit: null,
    lastRated: null, complaint: null, complaintsIn90Days: 0, reschedulesIn30Days: 0, confirmationProblem: null, cardMissing: false, teamRequest });
  const job = { assignedTeamId: 5, assignedTeamName: "Team Blue", driveTimeSecs: null, isNewClient: false };
  it("a different team booked: an amber Prefers tag saying which team is booked", () => {
    const smarts = cardSmarts(job, signals({ kind: "want", teamId: 4, teamName: "Team Go Green", quote: "Preferred team", source: "preferred" }));
    expect(smarts.tags).toContainEqual({ key: "wrong_team", label: "Prefers Team Go Green", tone: "amber" });
    expect(smarts.reasons).toContain("The customer's preferred team is Team Go Green, but Team Blue is booked.");
    expect(smarts.spotlight).toContain("team_requests");
  });
  it("the preferred team booked: the same green tick as a request", () => {
    const smarts = cardSmarts(job, signals({ kind: "want", teamId: 5, teamName: "Team Blue", quote: "Preferred team", source: "preferred" }));
    expect(smarts.tags).toContainEqual({ key: "requested_team", label: "Requested Team Blue ✓", tone: "green" });
  });
  it("a booked don't-send team: the red tag, saying the customer is tagged", () => {
    const smarts = cardSmarts(job, signals({ kind: "avoid", teamId: 5, teamName: "Team Blue", quote: "don't send them again", source: "preferred" }));
    expect(smarts.tags).toContainEqual({ key: "avoid_team", label: "Asked not to send Team Blue", tone: "red" });
    expect(smarts.reasons).toContain("The customer is tagged don't send Team Blue, and that team is booked.");
  });
  it("notes asking for a team still read Asked for, as before", () => {
    const smarts = cardSmarts(job, signals({ kind: "want", teamId: 4, teamName: "Team Go Green", quote: "Go Green please", source: "appointment" }));
    expect(smarts.tags).toContainEqual({ key: "wrong_team", label: "Asked for Team Go Green", tone: "amber" });
  });
  it("the day signals use the saved preference first, then the notes", () => {
    const source = read("server/scheduleDaySignals.ts");
    expect(source).toContain("readTeamPreferences(db, bookingIds).catch(() => new Map<number, TeamPreference>())");
    expect(source).toContain('source: "preferred"');
    // A booked don't-send team comes before the preference; the job's own team is read for it.
    expect(source).toContain("readAvoidedTeams(db, bookingIds).catch(() => new Map<number, TeamPreference[]>())");
    expect(source).toContain("customerNotes: leadflowJobs.customerNotes, teamId: leadflowJobs.teamId })");
    expect(source.indexOf("const teamRequest = notSent")).toBeGreaterThan(0);
  });
});

describe("the morning check (quality_check requested_team): saved preferred teams, today through 7 days ahead", () => {
  const facts = (extra: Partial<QualityFacts>): QualityFacts => ({ complaints: [], ratings: [], lastTextedAt: new Map(), tomorrow: [], offTeams: new Map(), leaderboard: null, ...extra });
  it("lists each cleaning whose saved preferred team isn't the team assigned, with its day", () => {
    const report = buildQualityReport({ today: "2026-12-20", nowMs: Date.parse("2026-12-20T12:00:00Z"), checks: ["requested_team"], facts: facts({
      preferredAhead: [{ date: "2026-12-24", jobId: 31, customer: "Nova Test", phone10: "3025550101", time: "10:00 AM", teamName: "Team Blue", preferred: "Team Go Green", quote: "make Go Green my regular team" },
        { date: "2026-12-26", jobId: 32, customer: "Rosa Prueba", phone10: null, time: null, teamName: null, preferred: "Team Blue", quote: null }] }) }) as any;
    expect(report.requested_team.covers).toBe("today (2026-12-20) and tomorrow (2026-12-21); saved preferred teams through 2026-12-27");
    expect(JSON.stringify(report.requested_team)).toContain('"day":"2026-12-24","customer":"Nova Test"');
    expect(JSON.stringify(report.requested_team)).toContain('"teamThatDay":"Team Blue","asked":"Team Go Green","notes":"make Go Green my regular team"');
    expect(JSON.stringify(report.requested_team)).toContain('"teamThatDay":"no team assigned","asked":"Team Blue","notes":"Preferred team"');
  });
  it("a cleaning already listed from its notes is listed once", () => {
    const tomorrowJob = { jobId: 31, customer: "Nova Test", phone10: "3025550101", time: "10:00 AM", teamId: 5, teamName: "Team Blue", firstTime: false, day: "tomorrow" as const,
      teamRequest: { kind: "want" as const, teamId: 4, teamName: "Team Go Green", quote: "Go Green please" } };
    const report = buildQualityReport({ today: "2026-12-20", nowMs: Date.parse("2026-12-20T12:00:00Z"), checks: ["requested_team"], facts: facts({ tomorrow: [tomorrowJob],
      preferredAhead: [{ date: "2026-12-21", jobId: 31, customer: "Nova Test", phone10: "3025550101", time: "10:00 AM", teamName: "Team Blue", preferred: "Team Go Green", quote: null }] }) }) as any;
    expect(JSON.stringify(report.requested_team).match(/Nova Test/g)).toHaveLength(1);
  });
  it("avoided_team lists each cleaning in the next 7 days with a team the customer is tagged don't send", () => {
    const report = buildQualityReport({ today: "2026-12-20", nowMs: Date.parse("2026-12-20T12:00:00Z"), checks: ["avoided_team"], facts: facts({
      avoidedAhead: [{ date: "2026-12-25", jobId: 41, customer: "Kit Noone", phone10: "3025550102", time: "9:00 AM", teamName: "Team Blue", quote: "don't send that team again" }] }) }) as any;
    expect(report.avoided_team.covers).toBe("today (2026-12-20) and tomorrow (2026-12-21); saved don't-send teams through 2026-12-27");
    expect(JSON.stringify(report.avoided_team)).toContain('"day":"2026-12-25","customer":"Kit Noone"');
    expect(JSON.stringify(report.avoided_team)).toContain('"teamThatDay":"Team Blue","notes":"don\'t send that team again"');
  });
  it("the loader reads booking_team_preferences only for these two checks, and never fails the check", () => {
    const source = read("server/maya/qualityCheck.ts");
    expect(source).toContain("WHERE jobDate >= ${today} AND jobDate <= ${addDays(today, 7)} AND bookingId IS NOT NULL");
    expect(source).toContain('if (checks.has("requested_team") || checks.has("avoided_team")) {');
    expect(source).toContain('checks.has("requested_team") ? readTeamPreferences(db, bookingIdsAhead).catch(() => new Map()) : new Map()');
    expect(source).toContain('checks.has("avoided_team") ? readAvoidedTeams(db, bookingIdsAhead).catch(() => new Map()) : new Map()');
  });
});

describe("Instinct saves the preferred team from a customer's text, and leaves the switch with staff", () => {
  it("the booking change accepts preferredTeam only as an optional true/false", () => {
    const base = { type: "reassign_team", visitDate: "2026-12-26", newDate: null, newTime: null, evidenceQuote: "make Go Green my team", teamName: "Go Green" };
    expect(modelBookingActionSchema.safeParse({ ...base, preferredTeam: true }).success).toBe(true);
    expect(modelBookingActionSchema.safeParse(base).success).toBe(true);
    expect(modelBookingActionSchema.safeParse({ ...base, preferredTeam: "yes" }).success).toBe(false);
  });
  it("the instructions add one short sentence for it", () => {
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.split('"preferredTeam":true').length - 1).toBe(1);
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.split('"avoidTeam"').length - 1).toBe(1);
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain('; "preferredTeam":true if they want it as their regular team, "avoidTeam":"the team" if they never want one again ("last" = their last team).');
  });
  it("a don't-send team is a short optional name on a team change, passed through only for reassign_team", async () => {
    const base = { type: "reassign_team", visitDate: "2026-12-26", newDate: null, newTime: null, evidenceQuote: "don't send that team again", teamName: null };
    expect(modelBookingActionSchema.safeParse({ ...base, avoidTeam: "last" }).success).toBe(true);
    expect(modelBookingActionSchema.safeParse({ ...base, avoidTeam: "x".repeat(121) }).success).toBe(false);
    const answer = read("server/instinct/structuredAnswer.ts");
    expect(answer).toContain('...(raw.type === "reassign_team" && orNull(raw.avoidTeam) ? { avoidTeam: text(raw.avoidTeam) } : {}),');
    const attach = read("server/instinct/claudeBookingActions.ts");
    // Never the team to switch to: a team name equal to the don't-send team is dropped from the card.
    expect(attach).toContain("const asked = p.teamName && p.avoidTeam && (sameTeam(p.teamName, p.avoidTeam) || (avoided?.team && sameTeam(p.teamName, avoided.team))) ? null : p.teamName;");
  });
  it("the team switch runs only for a teammate a person asked: nothing else sets teamChangeAskedByPerson", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path); } };
    walk(resolve(__dirname));
    const setters = files.filter((path) => readFileSync(path, "utf8").includes("teamChangeAskedByPerson: true")).map((path) => path.slice(path.indexOf("server/")));
    expect(setters).toEqual(["server/maya/tools.ts"]);
    const tools = read("server/maya/tools.ts");
    expect(tools).toContain('if ((input.bookingAction as Record<string, unknown>).type === "reassign_team" && message.authorRole === "office") {');
    const followThrough = read("server/maya/followThrough.ts");
    expect(followThrough).toContain("save it as their preferred team (preferred_team) or a don't-send team (dont_send_team). Switching the team on the schedule stays with a person.");
  });
});

describe("the new table (owner-approved schema change: one table)", () => {
  const id = "0094_create_booking_team_preferences";
  const manifest = JSON.parse(read("server/versioned-migrations/manifest.json")).migrations as any[];
  it("a new table only, re-runnable, recorded in the manifest with its checksum", () => {
    const file = read(`server/versioned-migrations/${id}.sql`);
    const body = file.replace(/--.*$/gm, "");
    expect(body).toMatch(/CREATE TABLE IF NOT EXISTS `?booking_team_preferences`?/);
    expect(body).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|INSERT|TRUNCATE|RENAME)\b/i);
    const entry = manifest.find((one) => one.id === id);
    expect(entry).toMatchObject({ mode: "create-table" });
    expect(entry.sha256).toBe(createHash("sha256").update(file).digest("hex"));
    expect(JSON.stringify(JSON.parse(read(`server/versioned-migrations/${id}.postconditions.json`)))).toContain("booking_team_preferences");
  });
  it("comes right after 0093", () => {
    const at = (one: string) => manifest.findIndex((entry) => entry.id === one);
    expect(at(id)).toBe(at("0093_create_group_text_recipients") + 1);
  });
  // 0094 is released (production ran it): it stays as released. The don't-send kind column (owner, 2026-12-25) is a new
  // migration that only adds that one column, re-runnable; existing rows read as 'prefer' (preferred team), unchanged.
  it("0095 adds only the kind column (default 'prefer'), re-runnable, right after 0094 (only 0096, emergency mode, comes after it)", () => {
    const kind = "0095_add_booking_team_preference_kind";
    const file = read(`server/versioned-migrations/${kind}.sql`);
    expect(file).toBe("ALTER TABLE `booking_team_preferences`\n  ADD COLUMN IF NOT EXISTS `kind` varchar(8) NOT NULL DEFAULT 'prefer';\n");
    const entry = manifest.find((one) => one.id === kind);
    expect(entry).toMatchObject({ mode: "additive-columns-existing-table", replayMode: "verified-idempotent" });
    expect(entry.sha256).toBe(createHash("sha256").update(file).digest("hex"));
    expect(JSON.parse(read(`server/versioned-migrations/${kind}.postconditions.json`))).toEqual({ format: 1, table: "booking_team_preferences",
      columns: [{ name: "kind", columnType: "varchar(8)", nullable: false, default: "prefer" }], indexes: [] });
    const at = (one: string) => manifest.findIndex((one2) => one2.id === one);
    expect(at(kind)).toBe(at(id) + 1);
    expect(manifest.slice(at(kind) + 1).map((one) => one.id)).toEqual(["0096_create_emergency_job_offers", "0097_create_invoice_schedules",
      "0098_create_invoice_schedule_runs", "0099_create_invoice_reminders"]);
  });
  it("0094 is unchanged from the release (its checksum is the one production recorded)", () => {
    expect(manifest.find((one) => one.id === id).sha256).toBe("7128aa4fb936f093a80812e8fcb06f9f70009f913e3c8273374e14f46d504942");
  });
  it("only the store and the migration name the table", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path); } };
    walk(resolve(__dirname)); walk(resolve(__dirname, "../client/src")); walk(resolve(__dirname, "../shared"));
    const users = files.filter((path) => readFileSync(path, "utf8").includes("booking_team_preferences")).map((path) => path.slice(path.lastIndexOf("/") + 1));
    expect(users).toEqual(["teamPreferences.ts"]);
  });
});
