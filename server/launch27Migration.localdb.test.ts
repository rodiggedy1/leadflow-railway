// Release 2: Launch27 → LeadFlow booking migration (owner-approved 2026-11-30).
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real functions, simulated Launch27 records
// (invented customers). Skipped otherwise. Nothing can be sent: texts, e-mails and network calls are replaced by recorders.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq, inArray } from "drizzle-orm";
import {
  appSettings, bookingAssignments, bookingFunnelRecords, bookingNotificationDeliveries, bookingPaymentProfiles, bookings, bookingSeries, cleanerPortalJobPhotos,
  cleanerPortalJobProgress, cleanerProfiles, leadflowJobs, opsChatMessages, schedulingTeams,
} from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], notifications: [] as unknown[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
vi.mock("./bookingCompletionNotifications", async importOriginal => ({ ...(await importOriginal<object>()),
  sendBookingCompletionNotifications: async (...args: unknown[]) => { sent.notifications.push(args); } }));
const fakeLaunch27 = vi.hoisted(() => ({ byDate: new Map<string, unknown[]>() }));
vi.mock("./launch27", async importOriginal => ({ ...(await importOriginal<object>()),
  getCompletedBookingsForDate: async (date: string) => { const rows = fakeLaunch27.byDate.get(date) ?? []; return { date, fetched: rows.length, bookings: rows }; } }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, M: typeof import("./launch27MigrationService"), today: string, window: any;
let teamMig = 0, teamTwo = 0, cleanerMig = 0, existingNative = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time = "10:00") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const actor = { agentId: 7, agentName: "Fictional Admin" };

let nextId = 9_100_000;
function l27(date: string, overrides: Partial<Launch27Booking> & { time?: string } = {}): Launch27Booking {
  const { time, ...rest } = overrides;
  return { id: nextId++, phone: "+1 302 555 7001", firstName: "Ann", lastName: "Weekly", fullName: "Ann Weekly (fictional)", email: "ann@example.invalid",
    serviceDate: iso(date, time ?? "09:00"), frequency: "Weekly (20%OFF)", address: "1 Fictional Way, Testville, DE 19901", city: "Testville", state: "DE", zip: "19901",
    totalRevenue: 150, baseRevenue: 150, bookingStatus: "assigned", completed: false, teams: [{ id: 880001, title: "L27 Team Mig", share: 50, bgColor: "#888" }],
    serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: ["clean_inside_oven"], customerNotes: "Use side door (fictional).", staffNotes: "Alarm 1234 (fictional)",
    requestedTeam: null, hasStripeCard: true, stripeCustomerId: "cus_FICTIONAL0001", paymentBrand: "visa", paymentLast4: "4242", chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...rest };
}
const series = (first: string, step: number, until: string, make: (date: string, index: number) => Launch27Booking) => {
  const rows: Launch27Booking[] = []; for (let date = first, i = 0; date <= until; date = addDays(date, step), i++) rows.push(make(date, i)); return rows;
};
const entriesOf = (rows: Launch27Booking[]) => rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const setSwitch = (on: boolean) => db.update(appSettings).set({ value: on ? "true" : "false" }).where(eq(appSettings.key, "nativeRecurrenceHorizon"));
async function importAsDayBoard(booking: Launch27Booking) {
  const { launch27BookingToLeadflowJob } = await import("./leadflowJobsService");
  const { staffNotes: _s, ...values } = launch27BookingToLeadflowJob(booking, entriesOf([booking])[0].date);
  await db.insert(leadflowJobs).values(values);
  const [row] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, booking.id));
  return row;
}

// The simulated Launch27 world: every frequency, discounts, extras, two teams, and the cases that need a person.
let A: Launch27Booking[], B: Launch27Booking[], C: Launch27Booking[], D: Launch27Booking[], E: Launch27Booking[], F: Launch27Booking[], G: Launch27Booking[], H: Launch27Booking[], I: Launch27Booking[];
let all: Launch27Booking[];
let importedA: any[] = [], progressJobId = 0;

run("Release 2: Launch27 booking migration", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "scheduling_teams", "cleaner_profiles", "ops_chat_messages", "cleaner_portal_job_progress", "cleaner_portal_job_photos", "app_settings", "leadflow_launch27_visit_notes"]) await pool.query(`DELETE FROM \`${table}\``);
    teamMig = Number((await db.insert(schedulingTeams).values({ name: "Team Mig (fictional)", launch27TeamId: 880001 } as any))[0].insertId);
    teamTwo = Number((await db.insert(schedulingTeams).values({ name: "Team Two (fictional)", launch27TeamId: 880002 } as any))[0].insertId);
    cleanerMig = Number((await db.insert(cleanerProfiles).values({ name: "Fictional Cleaner", launch27TeamId: 880001, isActive: 1, payPercent: "50" } as any))[0].insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 'test', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 'test', 'text')");
    M = await import("./launch27MigrationService");
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate();
    window = M.migrationWindow({ days: 45 }, today);
    const start = window.startDate, end = window.endDate;
    A = series(addDays(start, 2), 7, end, (date, i) => l27(date, { totalRevenue: i === 0 ? 160 : i === 3 ? 155 : 150 }));
    B = series(addDays(start, 1), 14, end, date => l27(date, { phone: "+1 302 555 7002", fullName: "Bo Biweekly (fictional)", email: "bo@example.invalid", address: "2 Fictional Way, Testville, DE 19901",
      frequency: "Every 2 Weeks (15%OFF)", totalRevenue: 170, teams: [{ id: 880002, title: "L27 Team Two", share: 50, bgColor: "#888" }], extras: [], staffNotes: "" }));
    C = series(addDays(start, 3), 21, end, date => l27(date, { phone: "+1 302 555 7003", fullName: "Cy Triweekly (fictional)", email: "cy@example.invalid", address: "3 Fictional Way, Testville, DE 19901",
      frequency: "Every 3 Weeks", totalRevenue: 190, teams: [], time: "13:30" }));
    D = [l27(addDays(start, 4), { phone: "+1 302 555 7004", fullName: "Di Monthly (fictional)", email: "di@example.invalid", address: "4 Fictional Way, Testville, DE 19901", frequency: "Monthly (10%OFF)", totalRevenue: 200 }),
      l27(addDays(start, 4 + 31), { phone: "+1 302 555 7004", fullName: "Di Monthly (fictional)", email: "di@example.invalid", address: "4 Fictional Way, Testville, DE 19901", frequency: "Monthly (10%OFF)", totalRevenue: 200 })];
    D[1].serviceDate = iso((() => { const d = new Date(Date.parse(`${addDays(start, 4)}T12:00:00Z`)); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); })(), "09:00");
    E = [l27(addDays(start, 5), { phone: "+1 302 555 7005", fullName: "Eve Onetime (fictional)", email: "eve@example.invalid", address: "5 Fictional Way, Testville, DE 19901", frequency: "One Time", totalRevenue: 240 })];
    F = series(addDays(start, 1), 28, end, date => l27(date, { phone: "+1 302 555 7006", fullName: "Fay Fourweekly (fictional)", email: "fay@example.invalid", address: "6 Fictional Way", frequency: "Every 4 Weeks" }));
    G = series(addDays(start, 2), 7, end, date => l27(date, { phone: "+1 302 555 7007", fullName: "Gus Unlinked (fictional)", email: "gus@example.invalid", address: "7 Fictional Way",
      teams: [{ id: 889999, title: "L27 Team Unlinked", share: 50, bgColor: "#888" }] }));
    H = series(addDays(start, 2), 14, end, date => l27(date, { phone: "+1 302 555 7008", fullName: "Hal Hasnative (fictional)", email: "hal@example.invalid", address: "8 Fictional Way", frequency: "Bi-Weekly" }));
    I = series(addDays(start, 2), 7, end, date => l27(date, { phone: "+1 302 555 7009", fullName: "Ida Nosize (fictional)", email: "ida@example.invalid", address: "9 Fictional Way", serviceNames: ["Standard cleaning"], bedrooms: null }));
    all = [...A, ...B, ...C, ...D, ...E, ...F, ...G, ...H, ...I];
    // The Day Board already imported A's visits of the next 30 days; one of them has earlier team-portal activity.
    for (const booking of A.filter(row => entriesOf([row])[0].date <= addDays(today, 30))) importedA.push(await importAsDayBoard(booking));
    progressJobId = importedA[1].id;
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: progressJobId, cleanerProfileId: cleanerMig, teamId: 880001, jobStatus: "on_the_way", createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(Date.now() - 86_400_000) } as any);
    // Hal already has a native LeadFlow booking: a possible duplicate, for a person to confirm.
    const now = new Date();
    existingNative = Number((await db.insert(bookings).values({ publicBookingNumber: "B-R2-NATIVE", idempotencyKey: "00000000-0000-4000-8000-000000000r2n".replace("r2n", "123"), commandHash: "a".repeat(64),
      source: "popup", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "unassigned", paymentStatus: "not_started", customerName: "Hal Hasnative (fictional)",
      customerPhone: "+13025557008", customerEmail: "hal@example.invalid", serviceId: "deep", serviceName: "Deep cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [],
      address: "8 Fictional Way", requestedLocalDate: addDays(start, 9), requestedLocalTime: "10:00", requestedTimeZone: "America/New_York",
      requestedStartAt: businessLocalDateTimeToUtcMs(addDays(start, 9), "10:00", "America/New_York"), recurrence: "one-time", pricingVersion: "booking-widget-v1",
      firstCleaningTotalCents: 30000, futureVisitTotalCents: null, priceSnapshot: {}, createdAt: now, updatedAt: now } as any))[0].insertId);
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });

  it("preview groups Launch27 visits into schedules, keeps exact prices, and flags what needs a person; it writes nothing", async () => {
    const before = await pool.query("SELECT COUNT(*) AS n FROM bookings").then(([rows]: any) => rows[0].n);
    const preview = await M.previewLaunch27Migration(db, entriesOf(all), window, "simulated");
    const by = (name: string) => preview.schedules.find(row => row.customerName.startsWith(name))!;
    expect(preview.schedules).toHaveLength(9);
    expect(by("Ann")).toMatchObject({ status: "ready", recurrence: "weekly", discountLabel: "20% off", firstVisit: { date: entriesOf(A)[0].date, localTime: "09:00", amountCents: 16000 },
      laterVisitAmountCents: 15000, leadflowTeam: { id: teamMig }, stripeCustomerId: "cus_FICTIONAL0001", extras: ["Clean inside oven"], instructions: "Use side door (fictional).",
      staffNotes: "Alarm 1234 (fictional)" });
    expect(by("Ann").visits.map(visit => visit.amountCents)).toEqual(A.map(row => Math.round(row.totalRevenue * 100)));
    expect(by("Ann").visits.filter(visit => visit.state === "imported").map(visit => visit.existingJobId)).toEqual(importedA.map(row => row.id));
    expect(by("Ann").flags.map(flag => flag.code)).toContain("price_varies");
    expect(by("Bo")).toMatchObject({ status: "ready", recurrence: "biweekly", discountLabel: "15% off", leadflowTeam: { id: teamTwo } });
    expect(by("Cy")).toMatchObject({ status: "ready", recurrence: "triweekly", leadflowTeam: null, firstVisit: { localTime: "13:30" } });
    expect(by("Cy").flags.map(flag => flag.code)).toContain("unassigned");
    expect(by("Di")).toMatchObject({ status: "ready", recurrence: "monthly", discountLabel: "10% off" });
    expect(by("Eve")).toMatchObject({ status: "ready", recurrence: "one-time", laterVisitAmountCents: null });
    expect(by("Fay")).toMatchObject({ status: "ready", recurrence: "fourweekly" });                     // LeadFlow's own every-4-weeks (owner, 2026-11-30)
    expect(by("Gus").flags.map(flag => flag.code)).toEqual(["team_not_linked"]);
    expect(by("Gus")).toMatchObject({ status: "needs_confirmation" });                                  // migrated without a team, once confirmed
    expect(by("Hal")).toMatchObject({ status: "needs_confirmation", existingBookings: [{ id: existingNative, publicBookingNumber: "B-R2-NATIVE" }] });
    expect(by("Ida")).toMatchObject({ status: "blocked" });
    expect(by("Ida").flags.map(flag => flag.code)).toEqual(["home_size_unknown"]);
    expect(await pool.query("SELECT COUNT(*) AS n FROM bookings").then(([rows]: any) => rows[0].n)).toBe(before);
  });

  it("refuses to migrate while Recurring visits is switched off", async () => {
    await setSwitch(false);
    const preview = await M.previewLaunch27Migration(db, entriesOf(all), window, "simulated");
    await expect(M.migrateLaunch27Schedules(db, { entries: entriesOf(all), window, source: "simulated", scheduleKeys: [preview.schedules[0].key], confirmDuplicates: [], actor }))
      .rejects.toThrow(/Turn on Recurring visits/);
    expect((await db.select().from(bookings)).length).toBe(1);
    await setSwitch(true);
  });

  it("migrates selected schedules exactly: visits converted in place, prices fixed, team assigned, later visits added, nothing sent, no payment", async () => {
    const preview = await M.previewLaunch27Migration(db, entriesOf(all), window, "simulated");
    const keyOf = (name: string) => preview.schedules.find(row => row.customerName.startsWith(name))!.key;
    const result = await M.migrateLaunch27Schedules(db, { entries: entriesOf(all), window, source: "simulated", actor,
      scheduleKeys: ["Ann", "Bo", "Cy", "Di", "Eve", "Fay", "Gus", "Hal", "Ida"].map(keyOf), confirmDuplicates: [] });
    const outcome = (name: string) => result.outcomes.find(row => row.customerName.startsWith(name))!;
    for (const name of ["Ann", "Bo", "Cy", "Di", "Eve"]) expect(outcome(name).result).toBe("migrated");
    expect(outcome("Fay").result).toBe("migrated");
    for (const name of ["Gus", "Ida"]) expect(outcome(name).result).toBe("skipped");
    expect(outcome("Hal")).toMatchObject({ result: "skipped", reason: "Possible duplicate: confirm it first." });

    // Ann: one native booking, billed through Launch27, exact prices as fixed amounts.
    const [ann] = await db.select().from(bookings).where(eq(bookings.id, outcome("Ann").bookingId!));
    expect(ann).toMatchObject({ source: "launch27_migration", pricingVersion: "launch27-migration-v1", recurrence: "weekly", status: "needs_attention", assignmentStatus: "assigned",
      paymentStatus: "not_started", firstCleaningTotalCents: 16000, futureVisitTotalCents: 15000, requestedLocalDate: entriesOf(A)[0].date, requestedLocalTime: "09:00",
      customerPhone: "+13025557001", specialRequestNotes: ["Use side door (fictional)."], companyNotes: null });
    expect(ann.priceSnapshot.launch27Migration).toMatchObject({ billedThrough: "launch27", stripeCustomerId: "cus_FICTIONAL0001", launch27BookingIds: A.map(row => row.id),
      launch27TeamId: 880001, staffNotes: "Alarm 1234 (fictional)", discountLabel: "20% off" });
    const visits = await visitsOf(ann.id);
    const launch27Visits = visits.filter((row: any) => row.launch27BookingId !== null);
    expect(launch27Visits.map((row: any) => row.launch27BookingId)).toEqual(A.map(row => row.id));                 // every Launch27 reference kept
    expect(launch27Visits.map((row: any) => row.jobTotalCents)).toEqual(A.map(row => Math.round(row.totalRevenue * 100))); // exact prices
    expect(launch27Visits.map((row: any) => row.serviceDateTime)).toEqual(A.map(row => row.serviceDate));            // exact times
    expect(importedA.every(row => launch27Visits.some((visit: any) => visit.id === row.id))).toBe(true);            // converted in place: same IDs
    expect(launch27Visits[0]).toMatchObject({ origin: "native_booking", teamId: teamMig, teamName: "Team Mig (fictional)", bookingStatus: "assigned", customerNotes: "Use side door (fictional).",
      frequency: "Weekly", extras: '["clean_inside_oven"]' });
    expect(launch27Visits.slice(1).every((row: any) => row.origin === "leadflow_recurrence")).toBe(true);
    expect((await db.select().from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, progressJobId))).length).toBe(1); // portal activity kept
    const later = visits.filter((row: any) => row.launch27BookingId === null);
    const expectedLater: string[] = []; for (let d = addDays(entriesOf(A).at(-1)!.date, 7); d <= addDays(today, 90); d = addDays(d, 7)) expectedLater.push(d);
    expect(later.map((row: any) => row.jobDate)).toEqual(expectedLater);                                             // Release 1 job continues weekly
    expect(later.every((row: any) => row.jobTotalCents === 15000 && row.teamId === teamMig && row.serviceDateTime === iso(row.jobDate, "09:00"))).toBe(true);
    expect(visits.filter((row: any) => row.nextOccurrenceCreatedAt === null).length).toBe(1);                      // exactly one visit continues the schedule
    const [assignment] = await db.select().from(bookingAssignments).where(eq(bookingAssignments.bookingId, ann.id));
    expect(assignment).toMatchObject({ teamId: teamMig, status: "assigned" });
    const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, ann.id));
    expect(profile).toMatchObject({ paymentStatus: "not_started", stripeCustomerId: null, stripePaymentMethodId: null });
    expect((await db.select().from(bookingSeries).where(eq(bookingSeries.bookingId, ann.id)))[0]).toMatchObject({ frequency: "weekly", firstCleaningTotalCents: 16000, futureVisitTotalCents: 15000 });

    // Cy (tri-weekly, no team), Di (monthly), Eve (one time).
    const cy = await visitsOf(outcome("Cy").bookingId!);
    expect(cy.every((row: any) => row.teamId === null && row.bookingStatus === "unassigned" && row.frequency === "Tri-weekly")).toBe(true);
    expect(cy.filter((row: any) => row.launch27BookingId === null).every((row: any, i: number, rows: any[]) => i === 0 || row.jobDate === addDays(rows[i - 1].jobDate, 21))).toBe(true);
    const eve = await visitsOf(outcome("Eve").bookingId!);
    expect(eve).toHaveLength(1);
    expect(eve[0]).toMatchObject({ jobTotalCents: 24000, frequency: "One time", nextOccurrenceCreatedAt: null });
    expect((await db.select().from(bookingSeries).where(eq(bookingSeries.bookingId, outcome("Eve").bookingId!))).length).toBe(0);

    // Nothing sent, nothing contacted, a migration record for each booking.
    expect(sent.sms).toEqual([]); expect(sent.notifications).toEqual([]); expect(sent.network).toEqual([]);
    expect(await db.select().from(bookingNotificationDeliveries)).toEqual([]);
    const records = await M.listMigrationRecords(db);
    expect(records.map(row => row.record.customerName).sort()).toEqual(["Ann Weekly (fictional)", "Bo Biweekly (fictional)", "Cy Triweekly (fictional)", "Di Monthly (fictional)", "Eve Onetime (fictional)", "Fay Fourweekly (fictional)"]);
    expect(records.find(row => row.record.bookingId === ann.id)!.record).toMatchObject({ stripeCustomerId: "cus_FICTIONAL0001", launch27BookingIds: A.map(row => row.id) });
  });

  it("running the same migration again creates nothing (duplicates prevented); a confirmed possible duplicate migrates", async () => {
    const before = (await db.select().from(bookings)).length;
    const preview = await M.previewLaunch27Migration(db, entriesOf(all), window, "simulated");
    const ann = preview.schedules.find(row => row.customerName.startsWith("Ann"))!;
    expect(ann.status).toBe("migrated");
    const again = await M.migrateLaunch27Schedules(db, { entries: entriesOf(all), window, source: "simulated", actor, scheduleKeys: [ann.key], confirmDuplicates: [] });
    expect(again.outcomes[0].result).toBe("skipped");
    // Even a later Launch27 read with a new visit ID for Ann (a later date) is recognised as already migrated.
    const shifted = M.migrationWindow({ startDate: addDays(window.startDate, 7), days: 45 }, today);
    const moreA = [...A.slice(1), l27(addDays(entriesOf(A).at(-1)!.date, 7))];
    const preview2 = await M.previewLaunch27Migration(db, entriesOf(moreA), shifted, "simulated");
    expect(preview2.schedules[0]).toMatchObject({ status: "migrated", customerName: "Ann Weekly (fictional)" });
    expect((await db.select().from(bookings)).length).toBe(before);
    const hal = preview.schedules.find(row => row.customerName.startsWith("Hal"))!;
    const confirmed = await M.migrateLaunch27Schedules(db, { entries: entriesOf(all), window, source: "simulated", actor, scheduleKeys: [hal.key], confirmDuplicates: [hal.key] });
    expect(confirmed.outcomes[0].result).toBe("migrated");
    expect((await db.select().from(bookings).where(eq(bookings.id, existingNative)))[0].status).toBe("needs_attention"); // the existing booking is untouched
  });

  it("Launch27 syncs never overwrite migrated visits or add a second copy; one-time Launch27 bookings still import", async () => {
    const { importLaunch27JobsForDate } = await import("./leadflowJobsService");
    const date = entriesOf(A)[2].date;
    const converted = A[2];
    const newLaunch27Visit = l27(date, { id: nextId++ } as any);                      // a Launch27 visit ID LeadFlow has not seen (Launch27 keeps billing it)
    const extraOneTime = l27(date, { frequency: "One Time", totalRevenue: 300, serviceNames: ["Deep clean"] });
    fakeLaunch27.byDate.set(date, [{ ...converted, totalRevenue: 999, customerNotes: "changed in Launch27" }, newLaunch27Visit, extraOneTime]);
    const before = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, converted.id));
    const day = await importLaunch27JobsForDate(date, { markMissing: true });
    expect(day).toMatchObject({ protectedNative: 1, managedInLeadFlow: 1, created: 1, error: null });
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, converted.id))).toEqual(before);
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, newLaunch27Visit.id))).toEqual([]);
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, extraOneTime.id)))[0]).toMatchObject({ origin: "launch27_import", bookingId: null });
    // The Live Text Monitor date refresh: migrated visits are managed in LeadFlow, so the date is complete, with no conflict.
    const { persistLiveTextSyncDate } = await import("./liveTextMonitorSyncRepository");
    const live = await persistLiveTextSyncDate(date, [converted, newLaunch27Visit], db);
    expect(live).toMatchObject({ created: 0, updated: 0, protectedRecords: 0, complete: true });
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, newLaunch27Visit.id))).toEqual([]);
    // Eve's migrated one-time booking: its Launch27 visit (kept there for billing) is LeadFlow's, not a conflict either.
    const eveDate = entriesOf(E)[0].date;
    const eveBefore = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, E[0].id));
    expect(await persistLiveTextSyncDate(eveDate, [{ ...E[0], totalRevenue: 1 }], db)).toMatchObject({ created: 0, updated: 0, protectedRecords: 0, complete: true });
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, E[0].id))).toEqual(eveBefore);
    await db.delete(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, extraOneTime.id));
  });

  it("migrated visits work in the team portal, show Launch27 staff notes, and take the existing booking actions with fixed prices", async () => {
    const [ann] = await db.select().from(bookings).where(eq(bookings.customerName, "Ann Weekly (fictional)"));
    const { listOwnedLeadflowJobs } = await import("./cleanerPortalJobResolver");
    const first = (await visitsOf(ann.id))[0];
    const owned = await listOwnedLeadflowJobs(cleanerMig, first.jobDate, first.jobDate, "unavailable");
    expect(owned.jobs.map(row => row.job.id)).toContain(first.id);
    // AI booking actions: the migrated customer's visits are LeadFlow visits (not "Launch27 and LeadFlow"), so the AI and
    // Autopilot handle them like any native booking.
    const actions = await import("./instinct/claudeBookingActions");
    const aiVisits = await actions.upcomingVisits(db, "+13025557001", today, { includeContinuations: true });
    expect(aiVisits.length).toBeGreaterThan(5);
    expect(aiVisits.every(visit => (visit as any).bookingId === ann.id)).toBe(true);
    const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
    const inbound = "Can you move my next cleaning?";
    const taskId = await db.transaction(async (tx: any) => createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: 990, customerName: "Ann Weekly (fictional)",
      customerPhone: "+13025557001", sourceMessageId: `AC-msg-r2-${Date.now()}`, sourceText: inbound, receivedAt: Date.now(), receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll take care of it.", task: { title: "Booking request", items: [{ title: "Move the cleaning", evidenceQuote: inbound }], bookingAction: null } }, `test-task:r2:${Date.now()}`));
    expect(await actions.taskBookingSource(db, taskId!)).toEqual({ source: "native", launch27BookingIds: [] });
    const { withLaunch27StaffNotes } = await import("./leadflowLaunch27VisitNotes");
    const visits = await visitsOf(ann.id);
    expect((await withLaunch27StaffNotes(db, visits)).every(row => row.staffNotes === "Alarm 1234 (fictional)")).toBe(true);
    // Skip one visit (staff/AI booking action), then a frequency change: fixed prices stay fixed, the skip stays.
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const skipped = visits[3];
    await skipNativeVisit(db, { bookingId: ann.id, jobId: skipped.id, actorAgentId: 1 });
    // Owner, 2026-12-17: the skipped day is free again; the next visit can be moved onto it (and moved back).
    const { rescheduleOperationalBooking } = await import("./bookingRescheduleService");
    const moveTo = (row: any, date: string) => db.transaction((tx: any) => rescheduleOperationalBooking(tx, { jobId: row.id, previousLocalDate: row.jobDate,
      requestedLocalDate: date, requestedLocalTime: "09:00", mode: "visit", today }));
    await expect(moveTo(visits[4], skipped.jobDate)).resolves.toMatchObject({ movedCount: 1 });
    expect((await visitsOf(ann.id)).filter((row: any) => row.jobDate === skipped.jobDate).map((row: any) => row.bookingStatus).sort()).toEqual(["assigned", "cancelled"]);
    await expect(moveTo((await visitsOf(ann.id)).find((row: any) => row.id === visits[4].id), visits[4].jobDate)).resolves.toMatchObject({ movedCount: 1 });
    const { updateCanonicalBookingDetails } = await import("./bookingsRouter");
    // Ann's converted visit kept its earlier team-portal activity, so the Release 1 rule refuses a frequency change; nothing moves.
    const beforeChange = await visitsOf(ann.id);
    await expect(db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: ann.id, recurrence: "biweekly" } as any))).rejects.toThrow(/already has activity/);
    expect(await visitsOf(ann.id)).toEqual(beforeChange);
    expect(beforeChange.find((row: any) => row.id === skipped.id)).toMatchObject({ bookingStatus: "cancelled", jobDate: skipped.jobDate });
    // Hal (bi-weekly, no activity) → weekly: the next visit is kept exactly, later visits follow weekly at the fixed Launch27 price.
    const [hal] = (await db.select().from(bookings).where(eq(bookings.customerName, "Hal Hasnative (fictional)"))).filter((row: any) => row.source === "launch27_migration");
    const halBefore = await visitsOf(hal.id);
    await db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: hal.id, recurrence: "weekly" } as any));
    const halAfter = await visitsOf(hal.id);
    expect(halAfter[0]).toMatchObject({ id: halBefore[0].id, jobDate: halBefore[0].jobDate, jobTotalCents: 15000 });
    const halLater = halAfter.filter((row: any) => row.jobDate > halBefore[0].jobDate);
    expect(halLater.every((row: any, i: number) => row.jobDate === addDays(halBefore[0].jobDate, 7 * (i + 1)) && row.jobTotalCents === 15000)).toBe(true);
    expect(halLater.length).toBeGreaterThan(halBefore.length);
  });

  it("undo restores Day Board visits exactly and removes the booking, only while nothing has happened; activity blocks it", async () => {
    const records = await M.listMigrationRecords(db);
    const recordOf = (name: string) => records.find(row => row.record.customerName.startsWith(name))!.record;
    // Ann was changed (skip, frequency change): refused, nothing changed.
    const annBefore = await visitsOf(recordOf("Ann").bookingId);
    const blocked = await M.undoLaunch27Migration(db, { bookingIds: [recordOf("Ann").bookingId] }, actor);
    expect(blocked[0].result).toBe("blocked");
    expect(blocked[0].reasons.join(" ")).toMatch(/changed/);
    expect(await visitsOf(recordOf("Ann").bookingId)).toEqual(annBefore);
    // Bo: new team-portal photo after migration blocks the undo.
    const boVisit = (await visitsOf(recordOf("Bo").bookingId))[0];
    await db.insert(cleanerPortalJobPhotos).values({ leadflowJobId: boVisit.id, cleanerProfileId: cleanerMig, teamId: 880002, photoUrl: "https://example.invalid/p.jpg", storageKey: "k", createdAt: new Date() } as any)
      .catch(async () => db.insert(cleanerPortalJobProgress).values({ leadflowJobId: boVisit.id, cleanerProfileId: cleanerMig, teamId: 880002, jobStatus: "on_the_way", createdAt: new Date(), updatedAt: new Date() } as any));
    expect((await M.undoLaunch27Migration(db, { bookingIds: [recordOf("Bo").bookingId] }, actor))[0]).toMatchObject({ result: "blocked" });
    // Cy and Di: nothing happened → undone. Their Launch27 visits were not imported before, so they are removed (the importer adds them back).
    const cy = recordOf("Cy");
    const out = await M.undoLaunch27Migration(db, { bookingIds: [cy.bookingId, recordOf("Di").bookingId] }, actor);
    expect(out.map(row => row.result)).toEqual(["undone", "undone"]);
    expect(await db.select().from(bookings).where(inArray(bookings.id, [cy.bookingId, recordOf("Di").bookingId]))).toEqual([]);
    expect(await db.select().from(leadflowJobs).where(inArray(leadflowJobs.bookingId, [cy.bookingId, recordOf("Di").bookingId]))).toEqual([]);
    expect(await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, cy.bookingId))).toEqual([]);
    expect((await M.listMigrationRecords(db, { bookingIds: [cy.bookingId] }))[0].record.undoneAt).toBeTruthy();
    expect((await M.undoLaunch27Migration(db, { bookingIds: [cy.bookingId] }, actor))[0].result).toBe("already_undone");
    // Cy can be migrated again after the undo.
    const preview = await M.previewLaunch27Migration(db, entriesOf(all), window, "simulated");
    const cyKey = preview.schedules.find(row => row.customerName.startsWith("Cy"))!;
    expect(cyKey.status).toBe("ready");
    expect((await M.migrateLaunch27Schedules(db, { entries: entriesOf(all), window, source: "simulated", actor, scheduleKeys: [cyKey.key], confirmDuplicates: [] })).outcomes[0].result).toBe("migrated");
  });

  it("undo of converted Day Board visits puts every field back exactly (same IDs, earlier portal activity kept)", async () => {
    // A fresh customer whose visits the Day Board had imported, migrated and then undone straight away.
    const start = window.startDate;
    const J = series(addDays(start, 6), 7, window.endDate, date => l27(date, { phone: "+1 302 555 7010", fullName: "Jo Undo (fictional)", email: "jo@example.invalid", address: "10 Fictional Way" }));
    const imported = [] as any[];
    for (const booking of J.slice(0, 3)) imported.push(await importAsDayBoard(booking));
    const earlier = { leadflowJobId: imported[0].id, cleanerProfileId: cleanerMig, teamId: 880001, jobStatus: "on_the_way", createdAt: new Date(Date.now() - 3_600_000), updatedAt: new Date(Date.now() - 3_600_000) };
    await db.insert(cleanerPortalJobProgress).values(earlier as any);
    const preview = await M.previewLaunch27Migration(db, entriesOf(J), window, "simulated");
    const migrated = await M.migrateLaunch27Schedules(db, { entries: entriesOf(J), window, source: "simulated", actor, scheduleKeys: [preview.schedules[0].key], confirmDuplicates: [] });
    expect(migrated.outcomes[0]).toMatchObject({ result: "migrated", visitsConverted: 3 });
    const undone = await M.undoLaunch27Migration(db, { bookingIds: [migrated.outcomes[0].bookingId!] }, actor);
    expect(undone[0]).toMatchObject({ result: "undone" });
    const restored = await db.select().from(leadflowJobs).where(inArray(leadflowJobs.id, imported.map(row => row.id)));
    const strip = (row: any) => { const { updatedAt: _u, ...rest } = row; return rest; };
    expect(restored.map(strip).sort((a: any, b: any) => a.id - b.id)).toEqual(imported.map(strip).sort((a: any, b: any) => a.id - b.id));
    expect((await db.select().from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, imported[0].id))).length).toBe(1);
    expect(await db.select().from(leadflowJobs).where(inArray(leadflowJobs.launch27BookingId, J.slice(3).map(row => row.id)))).toEqual([]);
  });

  it("the simulated Launch27 source is used only where Launch27 is not connected", async () => {
    await db.insert(appSettings).values({ key: "launch27MigrationSimulatedSource", value: JSON.stringify(E), label: "test", fieldType: "textarea" } as any);
    const reader = await M.launch27MigrationReader(db);
    expect(reader?.kind).toBe("simulated");
    const entries = await M.readLaunch27MigrationWindow(reader!, window.dates);
    expect(entries.map(row => row.booking.id)).toEqual(E.map(row => row.id));
    const { ENV } = await import("./_core/env");
    const saved = ENV.launch27BearerToken;
    (ENV as any).launch27BearerToken = "test-placeholder-not-a-key";
    try { expect((await M.launch27MigrationReader(db))?.kind).toBe("launch27"); } finally { (ENV as any).launch27BearerToken = saved; }
    expect(sent.network).toEqual([]);
  });
});
