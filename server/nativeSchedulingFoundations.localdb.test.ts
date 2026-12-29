// Release 1 of the Launch27 migration (owner-approved 2026-11-30): native scheduling foundations.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real functions, invented data. Skipped otherwise.
// Nothing here can send: the late-assignment text is replaced by a recorder, Launch27 by a fixed fake response.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { and, eq } from "drizzle-orm";
import { appSettings, bookingAssignments, bookings, bookingSeries, cleanerJobs, cleanerPortalJobProgress, completedJobs, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const lateAssignment = vi.hoisted(() => ({ calls: [] as Array<[number, string | null]> }));
vi.mock("./fieldMgmtEngine", async importOriginal => ({ ...(await importOriginal<object>()),
  maybeTriggerLateAssignmentSms: async (jobId: number, previous: string | null) => { lateAssignment.calls.push([jobId, previous]); return { triggered: false, reason: "test" }; } }));
const fakeLaunch27 = vi.hoisted(() => ({ bookings: [] as unknown[] }));
vi.mock("./launch27", async importOriginal => ({ ...(await importOriginal<object>()),
  getCompletedBookingsForDate: async (date: string) => ({ date, fetched: fakeLaunch27.bookings.length, bookings: fakeLaunch27.bookings }) }));

// Team portal refresh hint (owner, 2026-12-02): counted here instead of sent.
const portalHint = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./cleanerPortalUpdates", () => ({ broadcastCleanerPortalJobsChanged: () => { portalHint.calls++; } }));
const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, H: typeof import("./nativeRecurrenceHorizon"), today: string;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time = "10:00") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
let seq = 0, teamA = 0;

async function booking(opts: { recurrence?: string; status?: string; firstInDays?: number; team?: boolean; seriesStatus?: string; phone?: string; address?: string; firstStatus?: string } = {}) {
  const n = ++seq, recurrence = opts.recurrence ?? "weekly", first = addDays(today, opts.firstInDays ?? -7), now = new Date();
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: recurrence === "triweekly" || recurrence === "fourweekly" ? "monthly" : recurrence } as any);
  const phone = opts.phone ?? `+1302555${String(6000 + n)}`, address = opts.address ?? `${n} Schedule St`;
  const [ins] = await db.insert(bookings).values({ publicBookingNumber: `B-NS${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: opts.status ?? "confirmed", availabilityStatus: "requested", assignmentStatus: opts.team === false ? "unassigned" : "assigned",
    paymentStatus: "not_started", customerName: `Fictional Schedule ${n}`, customerPhone: phone, customerEmail: `s${n}@example.invalid`, serviceId: "standard",
    serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address, companyNotes: "Gate code (test)",
    requestedLocalDate: first, requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "one-time" ? null : 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const id = Number(ins.insertId);
  if (recurrence !== "one-time") await db.insert(bookingSeries).values({ bookingId: id, status: opts.seriesStatus ?? "intent_pending", frequency: recurrence, anchorLocalDate: first,
    anchorLocalTime: "10:00", timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  if (opts.team !== false) await db.insert(bookingAssignments).values({ bookingId: id, teamId: teamA, teamName: "Fictional Team A", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const frequency = { weekly: "Weekly", biweekly: "Bi-weekly", triweekly: "Tri-weekly", fourweekly: "Four-weekly", monthly: "Monthly", "one-time": "One time" }[recurrence]!;
  const [visit] = await db.insert(leadflowJobs).values({ origin: "native_booking", bookingId: id, jobDate: first, serviceDateTime: iso(first), customerName: `Fictional Schedule ${n}`,
    customerPhone: phone, customerEmail: `s${n}@example.invalid`, jobAddress: address, serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: "[]", frequency,
    bookingStatus: opts.firstStatus ?? (opts.team === false ? "unassigned" : "assigned"), teamName: opts.team === false ? null : "Fictional Team A", teamId: opts.team === false ? null : teamA,
    customerNotes: "Gate code (test)", jobTotalCents: 20000 });
  return { id, first, firstVisitId: Number(visit.insertId), phone, address };
}
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const extend = (ids: number[], at = today) => H.extendNativeRecurrenceHorizon(db, { bookingIds: ids, today: at });
const setSwitch = (on: boolean) => db.update(appSettings).set({ value: on ? "true" : "false" }).where(eq(appSettings.key, "nativeRecurrenceHorizon"));
const tails = (rows: any[]) => rows.filter(row => row.nextOccurrenceCreatedAt === null && !["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(row.bookingStatus));

run("Release 1: native scheduling foundations", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "scheduling_teams", "cleaner_profiles", "cleaner_jobs", "completed_jobs",
      "completed_job_batches", "ops_chat_messages", "cleaner_portal_job_progress", "app_settings", "confirmation_calls", "schedule_assignments"]) await pool.query(`DELETE FROM \`${table}\``);
    teamA = Number((await db.insert(await import("../drizzle/schema").then(m => m.schedulingTeams)).values({ name: "Fictional Team A", launch27TeamId: 777 } as any))[0].insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'false', 'test', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 'test', 'text')");
    H = await import("./nativeRecurrenceHorizon");
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate();
  });
  afterAll(async () => { await pool?.end(); });

  it("fills a weekly booking exactly 90 days ahead, once, after a completed visit (booking status 'completed' between visits)", async () => {
    const b = await booking({ status: "completed", firstStatus: "completed" });
    const summary = await extend([b.id]);
    const rows = await visitsOf(b.id);
    const expected: string[] = []; for (let d = addDays(b.first, 7); d <= addDays(today, 90); d = addDays(d, 7)) expected.push(d);
    expect(rows.slice(1).map((r: any) => r.jobDate)).toEqual(expected);
    expect(summary.visitsCreated).toBe(expected.length);
    expect(rows[0]).toMatchObject({ bookingStatus: "completed", jobTotalCents: 20000 });                 // history untouched
    expect(rows.slice(1).every((r: any) => r.origin === "leadflow_recurrence" && r.teamId === teamA && r.customerNotes === "Gate code (test)"
      && r.jobTotalCents === 18000 && r.bookingStatus === "assigned" && r.frequency === "Weekly")).toBe(true);
    expect(rows.slice(1).every((r: any) => r.serviceDateTime === iso(r.jobDate))).toBe(true);           // same local time
    expect(tails(rows).map((r: any) => r.jobDate)).toEqual([expected.at(-1)]);                         // exactly one last visit
    expect((await extend([b.id])).visitsCreated).toBe(0);                                                // a second run adds nothing
    expect((await visitsOf(b.id)).length).toBe(rows.length);
  });

  it("never brings back a skipped, cancelled or moved visit on its original date", async () => {
    const b = await booking();
    await extend([b.id]);
    const before = await visitsOf(b.id);
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const skip = before[2], move = before[4];
    const skipped = await skipNativeVisit(db, { bookingId: b.id, jobId: skip.id, actorAgentId: 1 });
    expect(skipped.nextVisitDate).toBe(before[3].jobDate);                                               // the schedule continues
    await db.update(leadflowJobs).set({ jobDate: addDays(move.jobDate, 1), serviceDateTime: iso(addDays(move.jobDate, 1), "14:00") }).where(eq(leadflowJobs.id, move.id));
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, before[5].id)); // staff cancelled one visit
    for (const at of [today, addDays(today, 7), addDays(today, 30)]) await extend([b.id], at);
    const after = await visitsOf(b.id);
    expect(after.filter((r: any) => r.jobDate === skip.jobDate).map((r: any) => r.bookingStatus)).toEqual(["cancelled"]);
    expect(after.filter((r: any) => r.jobDate === move.jobDate)).toEqual([]);
    expect(after.filter((r: any) => r.jobDate === before[5].jobDate).map((r: any) => r.bookingStatus)).toEqual(["cancelled"]);
    expect(after.filter((r: any) => r.jobDate === addDays(move.jobDate, 1)).length).toBe(1);
    const dates = after.map((r: any) => r.jobDate);
    expect(new Set(dates).size).toBe(dates.length);                                                       // never two visits on one day
    expect(dates.at(-1)! > addDays(today, 30 + 83)).toBe(true);                                          // the horizon moved forward
    expect(tails(after).length).toBe(1);
  });

  it("stops for a cancelled booking, a one-time booking and an ended schedule; tri-weekly, monthly and unassigned follow their own rules", async () => {
    const cancelled = await booking({ status: "cancelled" }), once = await booking({ recurrence: "one-time" }), ended = await booking({ seriesStatus: "cancelled" });
    const tri = await booking({ recurrence: "triweekly", team: false }), monthly = await booking({ recurrence: "monthly", firstInDays: -10 });
    const summary = await extend([cancelled.id, once.id, ended.id, tri.id, monthly.id]);
    for (const b of [cancelled, once, ended]) expect((await visitsOf(b.id)).length).toBe(1);
    expect(summary.stopped.find(s => s.bookingId === ended.id)?.reason).toBe("recurring schedule was ended");
    const triRows = await visitsOf(tri.id);
    expect(triRows.slice(1).map((r: any) => r.jobDate)).toEqual([21, 42, 63, 84].map(d => addDays(tri.first, d)).filter(d => d <= addDays(today, 90)));
    expect(triRows.slice(1).every((r: any) => r.bookingStatus === "unassigned" && r.teamId === null && r.frequency === "Tri-weekly")).toBe(true);
    const { nextRecurringBusinessDate } = await import("./leadflowJobsService");
    expect((await visitsOf(monthly.id))[1].jobDate).toBe(nextRecurringBusinessDate(monthly.first, "Monthly"));
  });

  it("stops instead of creating a visit next to another booking's visit for the same customer and address", async () => {
    const a = await booking();
    const other = await booking({ phone: a.phone, address: a.address, firstInDays: 0 }); // same customer, same address, second booking
    await db.update(leadflowJobs).set({ customerEmail: `s${seq - 1}@example.invalid` }).where(eq(leadflowJobs.bookingId, other.id));
    const summary = await extend([a.id]);
    expect(summary.stopped.find(s => s.bookingId === a.id)?.reason).toMatch(/another visit for this customer and address already exists on/);
  });

  it("is off by default; switched on, a run is recorded with exactly the visits it created", async () => {
    const b = await booking();
    portalHint.calls = 0;
    expect(await H.runNativeRecurrenceIfEnabled(db, "test")).toBeNull();
    expect((await visitsOf(b.id)).length).toBe(1);
    expect(portalHint.calls).toBe(0); // switched off: nothing created, no portal refresh
    await setSwitch(true);
    const summary = (await H.runNativeRecurrenceIfEnabled(db, "test"))!;
    expect(summary.visitsCreated).toBeGreaterThan(0);
    expect(portalHint.calls).toBe(1); // the new visits reach open team portals at once
    const created = (await visitsOf(b.id)).slice(1).map((r: any) => r.id);
    expect(created.every((id: number) => summary.createdJobIds.includes(id))).toBe(true);
    const [record] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "native_recurrence"));
    expect(JSON.parse(record.metadata).createdJobIds).toEqual(summary.createdJobIds);
    await setSwitch(false);
  });

  it("frequency change (Ada): completed visit untouched, the next visit kept exactly, later visits every 3 weeks from it at the new price", async () => {
    await setSwitch(true);
    const b = await booking({ status: "completed", firstStatus: "completed" });               // like Ada: signed off 7 days ago
    await extend([b.id]);
    const before = await visitsOf(b.id);
    const [completed, next] = before;                                                          // next = today (first visit + 7)
    expect(next.jobDate).toBe(addDays(b.first, 7));
    const { updateCanonicalBookingDetails } = await import("./bookingsRouter");
    await db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: b.id, recurrence: "triweekly" } as any));
    const after = await visitsOf(b.id);
    expect(after[0]).toEqual(completed);                                                       // completed: exactly as it was
    const kept = after.find((r: any) => r.id === next.id);
    expect(kept).toMatchObject({ jobDate: next.jobDate, serviceDateTime: next.serviceDateTime, jobTotalCents: next.jobTotalCents, teamId: next.teamId,
      teamName: next.teamName, customerNotes: next.customerNotes, customerPhone: next.customerPhone, bookingStatus: "assigned" });
    const [saved] = await db.select().from(bookings).where(eq(bookings.id, b.id));
    const later = after.filter((r: any) => r.jobDate > next.jobDate);
    const expected: string[] = []; for (let d = addDays(next.jobDate, 21); d <= addDays(today, 90); d = addDays(d, 21)) expected.push(d);
    expect(later.map((r: any) => r.jobDate)).toEqual(expected);                                // every 21 days from the kept visit
    expect(later.every((r: any) => r.jobTotalCents === saved.futureVisitTotalCents && r.teamId === next.teamId && r.customerNotes === next.customerNotes
      && r.serviceDateTime === iso(r.jobDate) && r.frequency === "Tri-weekly")).toBe(true);     // the normal tri-weekly price, same team/notes/time
    expect(saved.futureVisitTotalCents).not.toBe(next.jobTotalCents);                         // the new frequency's discount applies to later visits
    expect(tails(after).map((r: any) => r.jobDate)).toEqual([expected.at(-1)]);
    expect((await extend([b.id])).visitsCreated).toBe(0);                                     // no extra run needed
    await setSwitch(false);
  });

  it("every 4 weeks (owner, 2026-11-30): every 28 days on the same weekday; monthly stays calendar-monthly; skip continues the schedule", async () => {
    const four = await booking({ recurrence: "fourweekly", firstInDays: -3 }), monthly = await booking({ recurrence: "monthly", firstInDays: -3 });
    await extend([four.id, monthly.id]);
    const fourRows = await visitsOf(four.id);
    const expected: string[] = []; for (let d = addDays(four.first, 28); d <= addDays(today, 90); d = addDays(d, 28)) expected.push(d);
    expect(fourRows.slice(1).map((r: any) => r.jobDate)).toEqual(expected);
    expect(fourRows.every((r: any) => new Date(`${r.jobDate}T12:00:00Z`).getUTCDay() === new Date(`${four.first}T12:00:00Z`).getUTCDay())).toBe(true); // same weekday
    expect(fourRows.slice(1).every((r: any) => r.frequency === "Four-weekly" && r.teamId === teamA && r.jobTotalCents === 18000 && r.serviceDateTime === iso(r.jobDate))).toBe(true);
    const { nextRecurringBusinessDate } = await import("./leadflowJobsService");
    expect((await visitsOf(monthly.id))[1].jobDate).toBe(nextRecurringBusinessDate(monthly.first, "Monthly"));                     // monthly unchanged
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const skipped = await skipNativeVisit(db, { bookingId: four.id, jobId: fourRows[1].id, actorAgentId: 1 });
    expect(skipped.nextVisitDate).toBe(fourRows[2].jobDate);
    await extend([four.id], addDays(today, 28));
    const after = await visitsOf(four.id);
    expect(after.find((r: any) => r.id === fourRows[1].id).bookingStatus).toBe("cancelled");
    expect(new Set(after.map((r: any) => r.jobDate)).size).toBe(after.length);                                                     // no duplicates
    expect(tails(after).length).toBe(1);
  });

  it("Monthly → Every 4 weeks in the CRM: the next visit is kept, later visits every 28 days at the 10% recurring price (same as monthly)", async () => {
    await setSwitch(true);
    const b = await booking({ recurrence: "monthly", status: "completed", firstStatus: "completed", firstInDays: -7 });
    await extend([b.id]);
    const before = await visitsOf(b.id);
    const [completed, next] = before;
    expect(before.length).toBeGreaterThan(2);                                                  // monthly visits already exist beyond the next one
    const { updateCanonicalBookingDetails } = await import("./bookingsRouter");
    await db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: b.id, recurrence: "fourweekly" } as any));
    const after = await visitsOf(b.id);
    const [saved] = await db.select().from(bookings).where(eq(bookings.id, b.id));
    expect(saved.recurrence).toBe("fourweekly");
    expect(after[0]).toEqual(completed);                                                       // the completed visit: exactly as it was
    expect(after.find((r: any) => r.id === next.id)).toMatchObject({ jobDate: next.jobDate, serviceDateTime: next.serviceDateTime, jobTotalCents: next.jobTotalCents,
      teamId: next.teamId, teamName: next.teamName, customerNotes: next.customerNotes, bookingStatus: "assigned" }); // the next appointment is kept as it was
    const later = after.filter((r: any) => r.jobDate > next.jobDate);
    const expected: string[] = []; for (let d = addDays(next.jobDate, 28); d <= addDays(today, 90); d = addDays(d, 28)) expected.push(d);
    expect(later.map((r: any) => r.jobDate)).toEqual(expected);                                // every 28 days from the kept visit
    expect(after.filter((r: any) => r.jobDate > next.jobDate && r.frequency === "Monthly")).toEqual([]);                     // no old monthly visit left over
    const weekday = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
    expect(later.every((r: any) => weekday(r.jobDate) === weekday(next.jobDate) && r.serviceDateTime === iso(r.jobDate))).toBe(true); // same weekday and time
    const { calculatePublicBookingPrice } = await import("../shared/publicBookingPricing");
    const monthlyPrice = calculatePublicBookingPrice({ ...(saved.priceSnapshot as any).input, recurrence: "monthly" }).futureVisitTotalCents;
    expect(saved.futureVisitTotalCents).toBe(monthlyPrice);
    expect(later.every((r: any) => r.jobTotalCents === monthlyPrice && r.frequency === "Four-weekly" && r.teamId === next.teamId)).toBe(true);
    const noDuplicates = (rows: any[]) => {
      const active = rows.filter((r: any) => r.bookingStatus !== "cancelled");
      expect(new Set(active.map((r: any) => r.jobDate)).size).toBe(active.length);           // never two visits on one day
      expect(tails(rows).length).toBe(1);                                                       // exactly one last visit
    };
    noDuplicates(after);
    // The nightly job afterwards: the same day adds nothing; a month later it continues every 28 days, still without duplicates.
    expect((await extend([b.id])).visitsCreated).toBe(0);
    await extend([b.id], addDays(today, 30));
    const month = await visitsOf(b.id);
    noDuplicates(month);
    const all28: string[] = []; for (let d = next.jobDate; d <= addDays(today, 120); d = addDays(d, 28)) all28.push(d);
    expect(month.filter((r: any) => r.jobDate >= next.jobDate).map((r: any) => r.jobDate)).toEqual(all28);
    await setSwitch(false);
  });

  it("frequency change keeps skipped visits, keeps fixed (migrated) prices, and is blocked by team activity on a later visit", async () => {
    await setSwitch(true);
    const b = await booking({ firstInDays: -14 });
    await db.update(bookings).set({ manualAmountOverrides: { version: 1, revision: 0, visits: [], seriesRules: [{ fromDate: addDays(today, -30), amountCents: 15555 }], history: [] } as any })
      .where(eq(bookings.id, b.id));
    await extend([b.id]);
    const rows = await visitsOf(b.id);
    const next = rows.find((r: any) => r.jobDate >= today)!;
    const skippedRow = rows.find((r: any) => r.jobDate > addDays(next.jobDate, 14))!;
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    await skipNativeVisit(db, { bookingId: b.id, jobId: skippedRow.id, actorAgentId: 1 });
    const { updateCanonicalBookingDetails } = await import("./bookingsRouter");
    await db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: b.id, recurrence: "biweekly" } as any));
    const after = await visitsOf(b.id);
    expect(after.filter((r: any) => r.jobDate < today).map((r: any) => r.id)).toEqual(rows.filter((r: any) => r.jobDate < today).map((r: any) => r.id));
    expect(after.find((r: any) => r.id === next.id)).toMatchObject({ jobDate: next.jobDate, jobTotalCents: next.jobTotalCents });
    expect(after.find((r: any) => r.id === skippedRow.id)).toMatchObject({ bookingStatus: "cancelled", jobDate: skippedRow.jobDate }); // skip kept
    const later = after.filter((r: any) => r.jobDate > next.jobDate && r.bookingStatus !== "cancelled");
    expect(later.every((r: any, i: number) => r.jobDate === addDays(next.jobDate, 14 * (i + 1)) || (r.jobDate === addDays(next.jobDate, 14 * (i + 2))))).toBe(true);
    expect(later.every((r: any) => r.jobTotalCents === 15555)).toBe(true);                     // fixed price stays fixed
    expect(after.filter((r: any) => r.jobDate === skippedRow.jobDate).length).toBe(1);        // the skipped date is never refilled
    // A later visit with team-portal activity blocks the next frequency change; nothing changes.
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: later[1].id, cleanerProfileId: 1, teamId: 1, jobStatus: "on_the_way", createdAt: new Date(), updatedAt: new Date() } as any);
    const snapshot = await visitsOf(b.id);
    await expect(db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: b.id, recurrence: "weekly" } as any))).rejects.toThrow(/already has activity/);
    expect(await visitsOf(b.id)).toEqual(snapshot);
    await setSwitch(false);
  });

  it("Skip this visit works on every appointment alike, the booking's own date included; refuses past visits and one-time bookings", async () => {
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const b = await booking({ firstInDays: 3 }), past = await booking(), once = await booking({ recurrence: "one-time", firstInDays: 2 });
    await extend([b.id]);
    const before = await visitsOf(b.id);
    const skipped = await skipNativeVisit(db, { bookingId: b.id, jobId: b.firstVisitId, actorAgentId: 1 });  // owner, 2026-12-07
    expect(skipped).toMatchObject({ skippedJobId: b.firstVisitId, nextVisitDate: before[1].jobDate });       // the schedule continues
    const after = await visitsOf(b.id);
    expect(after.find((r: any) => r.id === b.firstVisitId)?.bookingStatus).toBe("cancelled");
    expect(after.filter((r: any) => r.id !== b.firstVisitId).every((r: any) => r.bookingStatus !== "cancelled")).toBe(true);
    const dates = after.map((r: any) => r.jobDate);
    expect(new Set(dates).size).toBe(dates.length);
    await expect(skipNativeVisit(db, { bookingId: past.id, jobId: past.firstVisitId, actorAgentId: 1 })).rejects.toThrow(/in the past/);
    await expect(skipNativeVisit(db, { bookingId: once.id, jobId: once.firstVisitId, actorAgentId: 1 })).rejects.toThrow(/recurring booking/);
  });

  // Owner, 2026-12-17: a cancelled or skipped visit never blocks its day; a started visit can still be skipped.
  it("Reschedule moves a visit onto a day whose visit was cancelled or skipped; active and completed days still refuse; reinstate still refuses a taken day", async () => {
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const { rescheduleOperationalBooking } = await import("./bookingRescheduleService");
    const { reinstateByStaff } = await import("./bookingCancelReinstateService");
    const b = await booking({ firstInDays: 1 });
    await extend([b.id]);
    const v = await visitsOf(b.id);
    const move = (row: any, date: string) => db.transaction((tx: any) => rescheduleOperationalBooking(tx, { jobId: row.id, previousLocalDate: row.jobDate,
      requestedLocalDate: date, requestedLocalTime: "11:00", mode: "visit", today }));
    // Skipped day: v[2] skipped, then v[3] moved onto it.
    await skipNativeVisit(db, { bookingId: b.id, jobId: v[2].id, actorAgentId: 1 });
    await expect(move(v[3], v[2].jobDate)).resolves.toMatchObject({ movedCount: 1, selectedJobId: v[3].id });
    // Cancelled day (staff cancel of one visit): v[5] cancelled, then v[4] moved onto it.
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, v[5].id));
    await expect(move(v[4], v[5].jobDate)).resolves.toMatchObject({ movedCount: 1 });
    let after = await visitsOf(b.id);
    expect(after.filter((r: any) => r.jobDate === v[2].jobDate).map((r: any) => [r.id, r.bookingStatus]).sort())
      .toEqual([[v[2].id, "cancelled"], [v[3].id, "assigned"]].sort());                                  // the skipped visit stays as history
    expect(after.filter((r: any) => r.jobDate === v[5].jobDate).map((r: any) => r.bookingStatus).sort()).toEqual(["assigned", "cancelled"]);
    expect(after.find((r: any) => r.id === v[3].id)?.serviceDateTime).toBe(iso(v[2].jobDate, "11:00"));
    // A later move of this booking still works with the shared day (no "multiple visits" refusal), and back again.
    await expect(move(after.find((r: any) => r.id === v[3].id), addDays(v[2].jobDate, 1))).resolves.toMatchObject({ movedCount: 1 });
    await expect(move(await visitsOf(b.id).then(rows => rows.find((r: any) => r.id === v[3].id)), v[2].jobDate)).resolves.toMatchObject({ movedCount: 1 });
    // Still refused: a day with an active visit, and a day with a completed visit.
    await expect(move(v[6], v[7].jobDate)).rejects.toThrow(/already exists on a requested date/);
    await db.update(leadflowJobs).set({ bookingStatus: "completed" }).where(eq(leadflowJobs.id, v[9].id));
    await expect(move(v[8], v[9].jobDate)).rejects.toThrow(/already exists on a requested date/);
    // Reinstating the skipped visit on its own (now taken) day is still refused; on a free day it works.
    const actor = { id: "1", name: "Test staff" };
    await expect(db.transaction((tx: any) => reinstateByStaff(tx, { bookingId: b.id, mode: "appointment", jobIds: [v[2].id], date: v[2].jobDate, time: "10:00",
      team: null, reason: null, actor, today }))).rejects.toThrow(/already has an appointment/);
    const free = addDays(v[2].jobDate, 2);
    await db.transaction((tx: any) => reinstateByStaff(tx, { bookingId: b.id, mode: "appointment", jobIds: [v[2].id], date: free, time: "10:00", team: null, reason: null, actor, today }));
    expect((await visitsOf(b.id)).find((r: any) => r.id === v[2].id)).toMatchObject({ jobDate: free, bookingStatus: "assigned" });
    // The rolling schedule still never revives the cancelled date, and never puts two active visits on one day.
    for (const at of [today, addDays(today, 14)]) await extend([b.id], at);
    after = await visitsOf(b.id);
    const activeDates = after.filter((r: any) => !["cancelled", "canceled"].includes(r.bookingStatus)).map((r: any) => r.jobDate);
    expect(new Set(activeDates).size).toBe(activeDates.length);
    expect(after.filter((r: any) => r.jobDate === v[5].jobDate).length).toBe(2);
    expect(tails(after).length).toBe(1);
  });

  it("Skip this visit works on a visit the team already started; a visit completed in the team portal stays locked", async () => {
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const b = await booking({ firstInDays: 0 });
    await extend([b.id]);
    const v = await visitsOf(b.id);
    const now = new Date();
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: v[0].id, cleanerProfileId: 1, teamId: 1, jobStatus: "in_progress", startedAt: now, createdAt: now, updatedAt: now } as any);
    await expect(skipNativeVisit(db, { bookingId: b.id, jobId: v[0].id, actorAgentId: 1 })).resolves.toMatchObject({ skippedJobId: v[0].id, nextVisitDate: v[1].jobDate });
    expect((await visitsOf(b.id)).find((r: any) => r.id === v[0].id)?.bookingStatus).toBe("cancelled");
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: v[1].id, cleanerProfileId: 1, teamId: 1, jobStatus: "completed", startedAt: now, createdAt: now, updatedAt: now } as any);
    await expect(skipNativeVisit(db, { bookingId: b.id, jobId: v[1].id, actorAgentId: 1 })).rejects.toThrow();
    expect((await visitsOf(b.id)).find((r: any) => r.id === v[1].id)?.bookingStatus).not.toBe("cancelled");
  });

  it("Skipping the last visit uses the active next visit when a cancelled one shares its date", async () => {
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const b = await booking({ firstInDays: 1 });
    const [first] = await visitsOf(b.id);
    const next = addDays(first.jobDate, 7);
    const base = { origin: "leadflow_recurrence", bookingId: b.id, jobDate: next, serviceDateTime: iso(next), customerName: first.customerName, customerPhone: first.customerPhone,
      customerEmail: first.customerEmail, jobAddress: first.jobAddress, serviceName: first.serviceName, bedrooms: 2, bathrooms: 1, extras: "[]", frequency: "Weekly",
      teamName: "Fictional Team A", teamId: teamA, jobTotalCents: 18000 };
    await db.insert(leadflowJobs).values({ ...base, bookingStatus: "cancelled", nextOccurrenceCreatedAt: new Date() });
    const [activeNext] = await db.insert(leadflowJobs).values({ ...base, bookingStatus: "assigned" });
    const skipped = await skipNativeVisit(db, { bookingId: b.id, jobId: first.id, actorAgentId: 1 });
    expect(skipped).toMatchObject({ nextVisitDate: next, nextVisitJobId: Number(activeNext.insertId) });
    expect((await visitsOf(b.id)).length).toBe(3);                                                       // nothing extra created
  });

  // Owner, 2026-12-29: a skip failed with "Another visit for this customer and address already exists on 2027-01-13".
  /** Another booking of the same customer at the same home, with one visit on that date. */
  const secondSchedule = async (of: { firstVisitId: number; id: number }, date: string, bookingStatus: string) => {
    const [mine] = await visitsOf(of.id);
    const other = await booking({ phone: mine.customerPhone, address: mine.jobAddress, firstStatus: bookingStatus });
    await db.update(leadflowJobs).set({ customerEmail: mine.customerEmail, jobDate: date, serviceDateTime: iso(date) }).where(eq(leadflowJobs.id, other.firstVisitId));
    return other;
  };
  const row = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];

  it("Skip goes through when the customer has another booking's cleaning on the next date: no second one, staff are told, and reinstating carries the schedule on", async () => {
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const b = await booking({ firstInDays: 1 }), next = addDays(b.first, 7);
    const other = await secondSchedule(b, next, "assigned"), otherBefore = await row(other.firstVisitId);
    const skipped = await skipNativeVisit(db, { bookingId: b.id, jobId: b.firstVisitId, actorAgentId: 1 });
    expect(skipped).toMatchObject({ skippedJobId: b.firstVisitId, nextVisitDate: null, nextVisitJobId: null });
    expect(skipped.scheduleNotice).toMatch(/^This customer already has a cleaning on [A-Z][a-z]+ \d+, \d{4} from another booking, .+They may have two schedules\. .+this booking has no next appointment\.$/);
    expect((await visitsOf(b.id)).map((r: any) => r.bookingStatus)).toEqual(["cancelled"]);
    expect(await row(other.firstVisitId)).toEqual(otherBefore);
    // The nightly jobs never bring the skipped visit back or add a visit from it.
    expect((await extend([b.id])).stopped.find(s => s.bookingId === b.id)?.reason).toBe("no visit to continue the schedule from");
    expect((await visitsOf(b.id)).length).toBe(1);
    // The other cleaning is cancelled and this one reinstated: the regular schedule carries on from it.
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, other.firstVisitId));
    const { reinstateByStaff } = await import("./bookingCancelReinstateService");
    await db.transaction((tx: any) => reinstateByStaff(tx, { bookingId: b.id, mode: "appointment", jobIds: [b.firstVisitId], date: b.first, time: "10:00", team: null, reason: null,
      actor: { id: "1", name: "Test staff" }, today }));
    await extend([b.id]);
    expect((await visitsOf(b.id)).filter((r: any) => r.jobDate === next).map((r: any) => r.bookingStatus)).toEqual(["assigned"]);
  });

  it("Skip: a cancelled, skipped or removed cleaning of another booking on the next date never counts; the next visit is added as usual", async () => {
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    for (const status of ["cancelled", "rescheduled", "missing_from_launch27"]) {
      const b = await booking({ firstInDays: 1 }), next = addDays(b.first, 7);
      await secondSchedule(b, next, status);
      expect(await skipNativeVisit(db, { bookingId: b.id, jobId: b.firstVisitId, actorAgentId: 1 }), status).toMatchObject({ nextVisitDate: next, scheduleNotice: null });
      expect((await visitsOf(b.id)).map((r: any) => [r.jobDate, r.bookingStatus]), status).toEqual([[b.first, "cancelled"], [next, "assigned"]]);
    }
  });

  it("Skip: when this booking's own next dates were skipped, the schedule carries on at the regular date after them", async () => {
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const b = await booking({ firstInDays: 1 }), first = await row(b.firstVisitId);
    for (const days of [7, 14]) {
      const { id, ...copy } = first;
      await db.insert(leadflowJobs).values({ ...copy, jobDate: addDays(b.first, days), serviceDateTime: iso(addDays(b.first, days)), bookingStatus: "cancelled", nextOccurrenceCreatedAt: new Date() });
    }
    expect(await skipNativeVisit(db, { bookingId: b.id, jobId: b.firstVisitId, actorAgentId: 1 })).toMatchObject({ nextVisitDate: addDays(b.first, 21), scheduleNotice: null });
    const rows = await visitsOf(b.id);
    expect(rows.map((r: any) => r.bookingStatus)).toEqual(["cancelled", "cancelled", "cancelled", "assigned"]);
    expect(tails(rows).map((r: any) => r.jobDate)).toEqual([addDays(b.first, 21)]);
  });

  it("Skip: the last visit left after the later ones were cancelled goes through; nothing is added back", async () => {
    const { skipNativeVisit } = await import("./bookingSkipVisitService");
    const b = await booking({ firstInDays: 1 });
    await db.update(leadflowJobs).set({ nextOccurrenceCreatedAt: new Date() }).where(eq(leadflowJobs.id, b.firstVisitId));
    expect(await skipNativeVisit(db, { bookingId: b.id, jobId: b.firstVisitId, actorAgentId: 1 }))
      .toMatchObject({ nextVisitDate: null, scheduleNotice: "This booking has no next appointment on the schedule now." });
    expect((await visitsOf(b.id)).map((r: any) => r.bookingStatus)).toEqual(["cancelled"]);
  });

  it("Cancel this appointment only goes through the same way and returns the note for staff", async () => {
    const { cancelByStaff } = await import("./bookingCancelReinstateService");
    const b = await booking({ firstInDays: 1 });
    const other = await secondSchedule(b, addDays(b.first, 7), "assigned");
    const out = await db.transaction((tx: any) => cancelByStaff(tx, { bookingId: b.id, jobId: b.firstVisitId, scope: "visit", reason: null, actor: { id: "1", name: "Test staff" }, today }));
    expect(out).toMatchObject({ nextVisit: null, scheduleNotice: expect.stringContaining("They may have two schedules.") });
    expect((await visitsOf(b.id)).map((r: any) => r.bookingStatus)).toEqual(["cancelled"]);
    expect((await row(other.firstVisitId)).bookingStatus).toBe("assigned");
  });

  it("Launch27 day sync never overwrites a visit that belongs to a native booking", async () => {
    const b = await booking({ firstInDays: 2 });
    await db.update(leadflowJobs).set({ launch27BookingId: 880555 }).where(eq(leadflowJobs.id, b.firstVisitId));
    const before = (await visitsOf(b.id))[0];
    fakeLaunch27.bookings = [{ id: 880555, phone: "+1 302 555 0000", firstName: "Changed", lastName: "InLaunch27", fullName: "Changed In Launch27", email: "x@example.invalid",
      serviceDate: iso(addDays(today, 5), "15:00"), frequency: "Weekly", address: "Elsewhere", city: "", state: "", zip: "", totalRevenue: 99, baseRevenue: 99,
      bookingStatus: "assigned", completed: false, teams: [], serviceNames: ["Deep"], bedrooms: 5, bathrooms: 4, extras: [], customerNotes: "overwrite", staffNotes: "",
      requestedTeam: null, hasStripeCard: false, stripeCustomerId: null, paymentBrand: null, paymentLast4: null, chargesOnHoldCents: 0, chargesOutstandingCents: 0 }];
    const { importLaunch27JobsForDate } = await import("./leadflowJobsService");
    const day = await importLaunch27JobsForDate(before.jobDate, { markMissing: true, mergeExistingDuplicates: true });
    expect(day).toMatchObject({ protectedNative: 1, created: 0, updated: 0, sourceMissing: 0 });
    expect((await visitsOf(b.id))[0]).toEqual(before);
    fakeLaunch27.bookings = [];
  });

  it("operations: native visits feed the Field Management table without duplicates, and leave when skipped", async () => {
    const date = addDays(today, 200); // beyond every visit the earlier tests created
    const { syncNativeVisitsIntoCleanerJobs } = await import("./qualityRouter");
    const assigned = await booking({ firstInDays: 200 }), unassigned = await booking({ firstInDays: 200, team: false });
    const unlinkedTeam = Number((await db.insert((await import("../drizzle/schema")).schedulingTeams).values({ name: "Fictional Team No L27" } as any))[0].insertId);
    const unlinked = await booking({ firstInDays: 200 });
    await db.update(leadflowJobs).set({ teamId: unlinkedTeam, teamName: "Fictional Team No L27" }).where(eq(leadflowJobs.id, unlinked.firstVisitId));
    const both = await booking({ firstInDays: 200 });                                                     // also kept in Launch27 that day
    await db.insert(cleanerJobs).values({ bookingId: 990001, cleanerProfileId: 1, cleanerName: "L27 team", jobDate: date, customerName: "Same customer",
      customerPhone: `(302) 555-${both.phone.slice(-4)}`, completedJobId: 0, bookingStatus: "assigned" } as any);
    const audit = { runId: "test", implementation: "test", requestRouteOrRuntimeCaller: "test", authenticatedActorId: "1", targetDate: date } as any;
    lateAssignment.calls = [];
    const first = await syncNativeVisitsIntoCleanerJobs(db, date, audit);
    // Owner, 2026-12-05: every active LeadFlow visit is on the list (a team without a Launch27 link, and a customer who also
    // has a Launch27 row that day, included).
    expect(first).toMatchObject({ created: 4, updated: 0, removed: 0, sameCustomerInLaunch27: 0, teamNotLinked: 0, errors: [] });
    const fed = await db.select().from(cleanerJobs).where(eq(cleanerJobs.jobDate, date));
    const mine = fed.filter((r: any) => r.bookingId < 0).sort((a: any, b: any) => b.bookingId - a.bookingId);
    expect(mine.map((r: any) => r.bookingId).sort()).toEqual([-assigned.firstVisitId, -unassigned.firstVisitId, -unlinked.firstVisitId, -both.firstVisitId].sort());
    expect(mine.find((r: any) => r.bookingId === -unlinked.firstVisitId)).toMatchObject({ teamName: "Fictional Team No L27", teamId: null, bookingStatus: "assigned" });
    expect(mine.find((r: any) => r.bookingId === -assigned.firstVisitId)).toMatchObject({ teamName: "Fictional Team A", teamId: 777, bookingStatus: "assigned",
      payPercent: null, basePay: null, finalPay: null });
    expect(mine.find((r: any) => r.bookingId === -unassigned.firstVisitId)).toMatchObject({ teamName: "Unassigned", bookingStatus: "unassigned" });
    expect(fed.filter((r: any) => r.bookingId === 990001).length).toBe(1);                              // the Launch27 row is left as it is
    expect(lateAssignment.calls.length).toBe(3);
    const again = await syncNativeVisitsIntoCleanerJobs(db, date, audit);
    expect(again).toMatchObject({ created: 0, updated: 4, removed: 0 });
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, assigned.firstVisitId));
    expect(await syncNativeVisitsIntoCleanerJobs(db, date, audit)).toMatchObject({ removed: 1, updated: 3 });
    expect((await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -assigned.firstVisitId))).length).toBe(0);
  });

  it("operations: completed native visits reach completed_jobs once, never as a second review request", async () => {
    const date = addDays(today, -3);
    const { addNativeCompletedVisits } = await import("./nativeCompletedJobsFeed");
    const done = await booking({ firstInDays: -3, phone: "+13025557001" }), notDone = await booking({ firstInDays: -3, phone: "+13025557002" });
    const alsoL27 = await booking({ firstInDays: -3, phone: "+13025557003" });
    for (const b of [done, alsoL27]) await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: b.firstVisitId, cleanerProfileId: 1, teamId: 1, jobStatus: "completed", createdAt: new Date(), updatedAt: new Date() } as any);
    await db.insert(completedJobs).values({ batchId: 1, phone: "+13025557003", jobDate: date, status: "PENDING" } as any);
    const result = await addNativeCompletedVisits(db, date);
    expect(result).toEqual({ inserted: 1, skipped: 1 });
    const [row] = await db.select().from(completedJobs).where(and(eq(completedJobs.phone, "+13025557001"), eq(completedJobs.jobDate, date)));
    expect(row).toMatchObject({ status: "SENT", reviewSkipped: 1, launch27BookingId: null, lastBookingPrice: 200 });
    expect(row.smsSentAt).not.toBeNull();
    expect((await db.select().from(completedJobs).where(eq(completedJobs.phone, "+13025557002"))).length).toBe(0);
    expect(await addNativeCompletedVisits(db, date)).toEqual({ inserted: 0, skipped: 2 });
    expect(notDone).toBeTruthy();
  });
});
