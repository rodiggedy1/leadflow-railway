// A customer's preferred team (owner-approved 2026-12-25, "Approve team plan") against a REAL local throwaway TiDB, with the
// real booking-change steps and FAKE settings and text service (nothing is sent anywhere). Invented data only.
// Runs only when BOOKING_ACTIONS_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, schedulingTeams, teamDayUnavailability } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "../leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import * as actions from "./claudeBookingActions";
import { runBookingAutopilot, type AutopilotDeps } from "./bookingAutopilot";
import * as prefs from "../teams/teamPreferences";

vi.mock("../_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jo Park", agentEmail: "jo@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: actions.BookingActionDb;
let seq = 0, phoneSeq = 300, goGreen = 0, blue = 0, retired = 0;
const newPhone = () => `+1302555${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const ALL_ON: Record<string, string> = { autoBookingActions: "true", autoBookingReschedule: "true", autoBookingCancel: "true", autoBookingSkip: "true", autoBookingInstructions: "true" };
const GO_GREEN = () => ({ id: goGreen, name: "Team Go Green (Fictional)" });
const BLUE = () => ({ id: blue, name: "Team Blue (Fictional)" });

function fakes(settings: Record<string, string> = ALL_ON) {
  const texts: Array<{ to: string; content: string }> = [];
  const deps: AutopilotDeps = {
    readSetting: async key => settings[key] ?? "false",
    sendSms: async input => { texts.push(input); return { success: true, messageId: `MSG-${++seq}` }; },
    cleanerJobLink: async (profileId, jobId) => `https://portal.example.invalid/c?t=${profileId}&job=leadflow%3A${jobId}`,
  };
  return { texts, deps };
}
/** A weekly customer: one finished cleaning a week ago (Team Blue), then two upcoming ones (Team Blue). */
async function customer() {
  const n = ++seq, phone = newPhone(), now = new Date(), time = "10:00", first = addDays(today(), -7);
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-TP${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: "Nova Test", customerPhone: phone, customerEmail: "nova@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "9 Test St", companyNotes: null, requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now } as any);
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now } as any);
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: blue, teamName: BLUE().name, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now } as any);
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: "Nova Test", customerPhone: phone, customerEmail: "nova@example.invalid", jobAddress: "9 Test St", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: BLUE().name, teamId: blue,
    customerNotes: null, jobTotalCents: 18000, ...extra } as any))[0] as any).insertId);
  const past = await visit(first, { bookingStatus: "completed", nextOccurrenceCreatedAt: now });
  const next = await visit(addDays(first, 10), { nextOccurrenceCreatedAt: now });
  const later = await visit(addDays(first, 17));
  return { phone, b, past, next, later, nextDate: addDays(first, 10) };
}
/** A text (or a staff message for a teammate) with its proposed booking change, stored the way the SMS pipeline does. */
async function request(c: { phone: string }, inbound: string, proposal: Record<string, unknown>, options?: Parameters<typeof actions.attachProposedBookingAction>[4]) {
  const n = ++seq, messageId = `TP-msg-${Date.now()}-${n}`, now = Date.now();
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)",
    [c.phone, "Nova Test", JSON.stringify([{ role: "user", content: inbound, ts: now, opMsgId: messageId }])]) as any;
  const persistence = createClaudeCustomerTaskPersistence();
  const items = [{ title: "Booking change", evidenceQuote: inbound }];
  return db.transaction(async tx => {
    const id = await persistence.createTask(tx, { sessionId: Number(session.insertId), customerName: "Nova Test", customerPhone: c.phone, sourceMessageId: messageId, sourceText: inbound,
      receivedAt: now, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll take care of it.", task: { title: "Booking change", items, bookingAction: proposal } }, `tp-task:${now}:${n}`);
    const attached = await actions.attachProposedBookingAction(tx, { id: id!, items: [{ id: "item-1", evidenceQuote: inbound }] }, proposal, inbound, options);
    return { id: id!, attached };
  });
}
const view = async (id: number) => (await actions.getBookingActionView(db, id))!;
const jobOf = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const current = async (b: number) => (await prefs.readTeamPreferences(db, [b])).get(b) ?? null;
const avoided = async (b: number) => ((await prefs.readAvoidedTeams(db, [b])).get(b) ?? []).map(one => one.teamId);

run("A customer's preferred team on a real local TiDB (fake settings and text service)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    db = drizzle(pool) as unknown as actions.BookingActionDb;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions",
      "leadflow_booking_messages", "cleaner_portal_job_progress", "team_day_unavailability", "team_day_override", "team_day_config", "team_availability_checkins",
      "payment_authorizations", "booking_payment_profiles", "booking_cash_app_payments", "booking_team_preferences", "agents"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jo Park', 'jo@example.invalid', 'x', 1, 1)");
    goGreen = Number(((await db.insert(schedulingTeams).values({ name: GO_GREEN().name, launch27TeamId: 990801 } as any))[0] as any).insertId);
    blue = Number(((await db.insert(schedulingTeams).values({ name: BLUE().name, launch27TeamId: 990802 } as any))[0] as any).insertId);
    retired = Number(((await db.insert(schedulingTeams).values({ name: "Team Retired (Fictional)", launch27TeamId: 990803, isArchived: 1 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values([{ name: GO_GREEN().name, phone: "+13025550931", language: "en", isActive: 1, launch27TeamId: 990801 },
      { name: BLUE().name, phone: "+13025550932", language: "en", isActive: 1, launch27TeamId: 990802 }] as any);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("the migration made the table, with its booking index", async () => {
    const [rows] = await pool.query("SHOW CREATE TABLE booking_team_preferences") as any;
    const create = String(rows[0]["Create Table"]);
    for (const column of ["`bookingId` int", "`kind` varchar(8)", "`teamId` int", "`teamName` varchar(255)", "`source` varchar(16)", "`setBy` varchar(255)", "`quote` varchar(500)", "`createdAtMs` bigint"])
      expect(create).toContain(column);
    expect(create).toMatch(/KEY `ix_btp_booking` \(`bookingId`,`id`\)/);
  });

  it("the store: newest row wins, the same team again changes nothing, clearing hides it, history newest first", async () => {
    const c = await customer();
    expect(await current(c.b)).toBeNull();
    expect(await prefs.saveTeamPreference(db, { bookingIds: [c.b], team: GO_GREEN(), source: "staff", setBy: "Jo Park", nowMs: 1000 })).toEqual({ changed: [c.b] });
    expect(await prefs.saveTeamPreference(db, { bookingIds: [c.b], team: GO_GREEN(), source: "staff", setBy: "Jo Park", nowMs: 2000 })).toEqual({ changed: [] });
    await prefs.saveTeamPreference(db, { bookingIds: [c.b], team: BLUE(), source: "agent", setBy: "Grant", quote: "make Blue her team", nowMs: 3000 });
    expect(await current(c.b)).toMatchObject({ teamId: blue, teamName: BLUE().name, source: "agent", setBy: "Grant", quote: "make Blue her team", createdAtMs: 3000 });
    await prefs.saveTeamPreference(db, { bookingIds: [c.b], team: null, source: "staff", setBy: "Jo Park", nowMs: 4000 });
    expect(await current(c.b)).toBeNull();
    expect((await prefs.readTeamPreferenceHistory(db, c.b)).map(p => p.teamId)).toEqual([null, blue, goGreen]);
    // Nothing on the schedule moved.
    for (const id of [c.past, c.next, c.later]) expect((await jobOf(id)).teamId).toBe(blue);
  });

  it("by phone: a team name, or the team on their last cleaning; plain errors otherwise", async () => {
    const c = await customer(), at = { source: "agent" as const, setBy: "Grant", nowMs: Date.now(), today: today() };
    expect(await prefs.setPreferredTeamForPhone(db, { ...at, phone: c.phone, team: "go green" })).toMatchObject({ saved: true, team: GO_GREEN(), bookingIds: [c.b] });
    expect(await prefs.setPreferredTeamForPhone(db, { ...at, phone: c.phone, team: "last" })).toMatchObject({ saved: true, team: BLUE() });
    expect(await current(c.b)).toMatchObject({ teamId: blue });
    expect(await prefs.setPreferredTeamForPhone(db, { ...at, phone: c.phone, team: "Purple" })).toEqual({ saved: false, error: 'No active team is called "Purple".' });
    expect(await prefs.setPreferredTeamForPhone(db, { ...at, phone: c.phone, team: "Retired" })).toMatchObject({ saved: false });
    expect(await prefs.setPreferredTeamForPhone(db, { ...at, phone: "+13025559999", team: "Blue" })).toMatchObject({ saved: false, error: expect.stringContaining("no open LeadFlow booking") });
    expect(retired).toBeGreaterThan(0);
  });

  it("marked off: a day off, or an override saying not available; an override saying available clears a day off", async () => {
    const day = addDays(today(), 20), other = addDays(today(), 21), third = addDays(today(), 22);
    expect(await prefs.teamMarkedOff(db, goGreen, day)).toBeNull();
    await db.insert(teamDayUnavailability).values({ teamId: goGreen, date: day } as any);
    expect(await prefs.teamMarkedOff(db, goGreen, day)).toBe("");
    await pool.query("INSERT INTO team_day_override (teamId, date, isAvailable, note) VALUES (?, ?, 0, 'sick')", [goGreen, other]);
    expect(await prefs.teamMarkedOff(db, goGreen, other)).toBe("sick");
    await db.insert(teamDayUnavailability).values({ teamId: goGreen, date: third } as any);
    await pool.query("INSERT INTO team_day_override (teamId, date, isAvailable, note) VALUES (?, ?, 1, NULL)", [goGreen, third]);
    expect(await prefs.teamMarkedOff(db, goGreen, third)).toBeNull();
  });

  it("Instinct: \"make my last team my preferred team\" saves it from the customer's words; the switch itself stays with staff", async () => {
    const c = await customer(), quote = "please make my last team my preferred team";
    const { id, attached } = await request(c, quote, { type: "reassign_team", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: quote,
      scope: "future", teamName: "last", preferredTeam: true });
    expect(attached).toBe(true);
    expect(await current(c.b)).toMatchObject({ teamId: blue, source: "customer_text", setBy: "Instinct (customer's text)", quote });
    const record = (await view(id)).record;
    expect(record.request).toMatchObject({ type: "reassign_team", teamName: BLUE().name });
    expect(record.history.map(h => h.note)).toContain(`Preferred team saved: ${BLUE().name}`);
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("off");
    expect(f.texts).toHaveLength(0);
    for (const job of [c.next, c.later]) expect((await jobOf(job)).teamId).toBe(blue);
  });

  it("Instinct: a team it can't find is noted on the card, nothing is saved, the card still goes to staff", async () => {
    const c = await customer(), quote = "make team purple my regular team";
    const { id, attached } = await request(c, quote, { type: "reassign_team", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: quote,
      scope: "future", teamName: "Purple", preferredTeam: true });
    expect(attached).toBe(true);
    expect(await current(c.b)).toBeNull();
    expect((await view(id)).record.history.map(h => h.note)).toContain('Preferred team not saved: No active team is called "Purple".');
  });

  it("a teammate a person asked: switches every upcoming cleaning to the team, saves the preference as the teammate, texts only the team", async () => {
    const c = await customer(), quote = "Jo in Command Chat: @Grant put Nova Test on Go Green from now on";
    const { id } = await request(c, quote, { type: "reassign_team", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: quote,
      scope: "future", teamName: "go green", preferredTeam: true }, { team: GO_GREEN(), preferenceBy: { source: "agent", setBy: "Grant" } });
    expect((await view(id)).record.request).toMatchObject({ type: "reassign_team", teamId: goGreen, teamName: GO_GREEN().name, scope: "future" });
    expect(await current(c.b)).toMatchObject({ teamId: goGreen, source: "agent", setBy: "Grant" });
    // Without the person's ask, nothing runs (a customer's text, a card, another teammate).
    const off = fakes({ ...ALL_ON });
    expect(await runBookingAutopilot(db, id, off.deps)).toBe("off");
    const f = fakes({ ...ALL_ON });
    const outcome = await runBookingAutopilot(db, id, { ...f.deps, readSetting: async () => "true", textCustomer: false, senderName: "Grant",
      closer: { id: "grant-ai", name: "Grant" }, teamChangeAskedByPerson: true });
    expect(outcome).not.toBe("off");
    expect((await jobOf(c.next)).teamId).toBe(goGreen);
    expect((await jobOf(c.later)).teamId).toBe(goGreen);
    expect((await jobOf(c.past)).teamId).toBe(blue); // a finished cleaning keeps its team
    expect(f.texts.every(t => t.to !== c.phone)).toBe(true); // the customer isn't texted unless asked
  });

  it("the drawer's router: reads the preference with its history; staff set and clear it in their own name", async () => {
    const c = await customer();
    const { teamPreferencesRouter } = await import("../teams/teamPreferencesRouter");
    const api = teamPreferencesRouter.createCaller({ req: { headers: {}, originalUrl: "/test" }, res: {} } as any);
    expect(await api.forBooking({ bookingId: c.b })).toEqual({ preference: null, avoided: [], history: [] });
    expect(await api.setForBooking({ bookingId: c.b, teamId: goGreen })).toEqual({ changed: true });
    expect(await api.forBooking({ bookingId: c.b })).toMatchObject({ preference: { teamId: goGreen, source: "staff", setBy: "Jo Park" } });
    await expect(api.setForBooking({ bookingId: c.b, teamId: retired })).rejects.toThrow();
    expect(await api.setForBooking({ bookingId: c.b, teamId: null })).toEqual({ changed: true });
    expect((await api.forBooking({ bookingId: c.b })).history).toHaveLength(2);
  });

  it("the schedule cards read the saved preference first (Prefers tag), before any notes", async () => {
    const c = await customer();
    await prefs.saveTeamPreference(db, { bookingIds: [c.b], team: GO_GREEN(), source: "staff", setBy: "Jo Park", nowMs: Date.now() });
    const { readScheduleDaySignals } = await import("../scheduleDaySignals");
    const signals = (await readScheduleDaySignals(db, c.nextDate)).find(one => one.jobId === c.next);
    expect(signals?.teamRequest).toMatchObject({ kind: "want", teamId: goGreen, teamName: GO_GREEN().name, source: "preferred" });
  });

  // Don't-send teams (owner, 2026-12-25: "don't send that team again"; "if staff asks a teammate the teammate should add the don't send tag in booking crm").
  it("don't send: several teams per booking, the same team again changes nothing, taking one off hides it; nothing on the schedule moves", async () => {
    const c = await customer(), at = { source: "staff" as const, setBy: "Jo Park" };
    expect(await prefs.saveTeamAvoid(db, { ...at, bookingIds: [c.b], team: BLUE(), avoid: true, nowMs: 1000 })).toEqual({ changed: [c.b] });
    expect(await prefs.saveTeamAvoid(db, { ...at, bookingIds: [c.b], team: BLUE(), avoid: true, nowMs: 2000 })).toEqual({ changed: [] });
    await prefs.saveTeamAvoid(db, { ...at, bookingIds: [c.b], team: GO_GREEN(), avoid: true, nowMs: 3000 });
    expect(await avoided(c.b)).toEqual([goGreen, blue]);
    expect(await prefs.saveTeamAvoid(db, { ...at, bookingIds: [c.b], team: GO_GREEN(), avoid: false, nowMs: 4000 })).toEqual({ changed: [c.b] });
    expect(await prefs.saveTeamAvoid(db, { ...at, bookingIds: [c.b], team: GO_GREEN(), avoid: false, nowMs: 5000 })).toEqual({ changed: [] });
    expect(await avoided(c.b)).toEqual([blue]);
    expect(await current(c.b)).toBeNull(); // a don't-send row is never read as the preferred team
    for (const id of [c.past, c.next, c.later]) expect((await jobOf(id)).teamId).toBe(blue);
  });

  it("don't send the preferred team clears the preference; preferring a don't-send team takes it off the list", async () => {
    const c = await customer(), at = { source: "staff" as const, setBy: "Jo Park" };
    await prefs.saveTeamPreference(db, { ...at, bookingIds: [c.b], team: BLUE(), nowMs: 1000 });
    await prefs.saveTeamAvoid(db, { ...at, bookingIds: [c.b], team: BLUE(), avoid: true, nowMs: 2000 });
    expect(await current(c.b)).toBeNull();
    expect(await avoided(c.b)).toEqual([blue]);
    await prefs.saveTeamPreference(db, { ...at, bookingIds: [c.b], team: BLUE(), nowMs: 3000 });
    expect(await current(c.b)).toMatchObject({ teamId: blue });
    expect(await avoided(c.b)).toEqual([]);
  });

  it("by phone: \"that team\" is the team on their most recent cleaning, today's once it's finished; taking off reads their own list", async () => {
    const c = await customer(), at = { source: "agent" as const, setBy: "Grant", nowMs: Date.now(), today: today() };
    expect(await prefs.setAvoidTeamForPhone(db, { ...at, phone: c.phone, team: "that team", avoid: true })).toMatchObject({ saved: true, team: BLUE() });
    expect(await avoided(c.b)).toEqual([blue]);
    // Go Green cleaned today and finished: "that team" is now Go Green.
    await db.update(leadflowJobs).set({ jobDate: today(), serviceDateTime: iso(today(), "08:00"), teamId: goGreen, teamName: GO_GREEN().name, bookingStatus: "completed" } as any).where(eq(leadflowJobs.id, c.next));
    expect(await prefs.setAvoidTeamForPhone(db, { ...at, phone: c.phone, team: "that", avoid: true })).toMatchObject({ saved: true, team: GO_GREEN() });
    expect(await prefs.setAvoidTeamForPhone(db, { ...at, phone: c.phone, team: "blue", avoid: false })).toMatchObject({ saved: true, team: BLUE() });
    expect(await avoided(c.b)).toEqual([goGreen]);
    expect(await prefs.setAvoidTeamForPhone(db, { ...at, phone: c.phone, team: "Purple", avoid: false })).toEqual({ saved: false, error: 'Their don\'t-send list has no team called "Purple".' });
    expect(await prefs.setAvoidTeamForPhone(db, { ...at, phone: "+13025559998", team: "Blue", avoid: true })).toMatchObject({ saved: false, error: expect.stringContaining("no open LeadFlow booking") });
  });

  it("Instinct: \"don't send that team again\" saves the tag from the customer's words, never as the team to switch to; the card goes to staff", async () => {
    const c = await customer(), quote = "please don't send that team again";
    const { id, attached } = await request(c, quote, { type: "reassign_team", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: quote,
      scope: "future", teamName: "last", avoidTeam: "last" });
    expect(attached).toBe(true);
    expect(await avoided(c.b)).toEqual([blue]);
    expect(((await prefs.readAvoidedTeams(db, [c.b])).get(c.b) ?? [])[0]).toMatchObject({ source: "customer_text", setBy: "Instinct (customer's text)", quote });
    const record = (await view(id)).record;
    expect(record.request).not.toMatchObject({ teamName: BLUE().name });
    expect(record.history.map(h => h.note)).toContain(`Don't-send team saved: ${BLUE().name}`);
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("off");
    expect(f.texts).toHaveLength(0);
    for (const job of [c.next, c.later]) expect((await jobOf(job)).teamId).toBe(blue);
  });

  it("the drawer's router: staff add and take off a don't-send team in their own name; it is read back with the preference", async () => {
    const c = await customer();
    const { teamPreferencesRouter } = await import("../teams/teamPreferencesRouter");
    const api = teamPreferencesRouter.createCaller({ req: { headers: {}, originalUrl: "/test" }, res: {} } as any);
    expect(await api.setAvoidForBooking({ bookingId: c.b, teamId: blue, avoid: true })).toEqual({ changed: true });
    expect((await api.forBooking({ bookingId: c.b })).avoided).toMatchObject([{ kind: "avoid", teamId: blue, source: "staff", setBy: "Jo Park" }]);
    await expect(api.setAvoidForBooking({ bookingId: c.b, teamId: retired, avoid: true })).rejects.toThrow();
    expect(await api.setAvoidForBooking({ bookingId: c.b, teamId: blue, avoid: false })).toEqual({ changed: true });
    expect((await api.forBooking({ bookingId: c.b })).avoided).toEqual([]);
  });

  it("the schedule card: a booked don't-send team comes first (red Asked not to send tag), before a preferred team", async () => {
    const c = await customer(), at = { source: "staff" as const, setBy: "Jo Park", nowMs: Date.now() };
    await prefs.saveTeamPreference(db, { ...at, bookingIds: [c.b], team: GO_GREEN() });
    await prefs.saveTeamAvoid(db, { ...at, bookingIds: [c.b], team: BLUE(), avoid: true, quote: "not Blue again" });
    const { readScheduleDaySignals } = await import("../scheduleDaySignals");
    const signals = (await readScheduleDaySignals(db, c.nextDate)).find(one => one.jobId === c.next);
    expect(signals?.teamRequest).toMatchObject({ kind: "avoid", teamId: blue, teamName: BLUE().name, quote: "not Blue again", source: "preferred" });
  });

  it("the morning check lists an upcoming cleaning booked with a don't-send team", async () => {
    const c = await customer();
    await prefs.saveTeamAvoid(db, { bookingIds: [c.b], team: BLUE(), avoid: true, source: "customer_text", setBy: "Instinct (customer's text)", quote: "never Blue again", nowMs: Date.now() });
    const { qualityCheck } = await import("../maya/qualityCheck");
    const report = await qualityCheck(db, Date.now(), ["avoided_team"]) as any;
    const listed = JSON.stringify(report.avoided_team);
    expect(listed).toContain(`"day":"${c.nextDate}"`);
    expect(listed).toContain(`"teamThatDay":"${BLUE().name}","notes":"never Blue again"`);
    expect(report.avoided_team.covers).toContain("saved don't-send teams through");
  });

  it("the morning check lists an upcoming cleaning whose preferred team isn't the team booked", async () => {
    const c = await customer();
    await prefs.saveTeamPreference(db, { bookingIds: [c.b], team: GO_GREEN(), source: "customer_text", setBy: "Instinct (customer's text)", quote: "Go Green every time please", nowMs: Date.now() });
    const { qualityCheck } = await import("../maya/qualityCheck");
    const report = await qualityCheck(db, Date.now(), ["requested_team"]) as any;
    const listed = JSON.stringify(report.requested_team);
    expect(listed).toContain('"asked":"Team Go Green (Fictional)","notes":"Go Green every time please"');
    expect(listed).toContain(`"day":"${c.nextDate}"`);
  });
});
