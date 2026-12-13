// Team portal corrections (owner, 2026-12-13): a team marked the wrong customer's job completed and added that job's photos to
// it, then the appointment was rescheduled and carried the Completed status and photos along. Now:
//  1. Reopen job and 2. Remove photo in the Booking CRM (recorded on Activity, nothing sent),
//  3. a portal-completed appointment can't be rescheduled until it is reopened,
//  4. the portal refuses sign-off / completion for a job dated after today.
// Real local throwaway TiDB (127.0.0.1 only), real routers; every text is a recorder and the network is forbidden. Invented data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { bookings, cleanerJobs, cleanerPortalJobPhotos, cleanerPortalJobProgress, cleanerPortalJobSignoffs, cleanerProfiles, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const sent = vi.hoisted(() => ({ sms: [] as Array<{ to: string; content: string }>, network: [] as unknown[], cleanerId: 0 }));
vi.mock("./openphone", () => ({ sleep: async () => {}, buildQuoteSmsMessage: () => "", estimatePrice: () => 0, fetchCallRecordings: async () => [],
  sendSms: async (input: { to: string; content: string }) => { sent.sms.push({ to: input.to, content: input.content }); return { success: true, messageId: `msg-${sent.sms.length}` }; } }));
vi.mock("./_core/cleanerAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getCleanerFromRequest: async () => ({ cleanerId: sent.cleanerId, cleanerName: "Team Alba (fictional)", cleanerPhone: "+13025557801" }) }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, today: string, team = 0, seq = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time = "15:00") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const settle = () => new Promise(resolve => setTimeout(resolve, 400));
const staff = async () => (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
const bookingsApi = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
async function teamApp() {
  const { cleanerPortalSignoffRouter } = await import("./cleanerPortalSignoffRouter");
  return cleanerPortalSignoffRouter.createCaller(ctx);
}

/** A one-time LeadFlow booking with one appointment (like the real case), on the given day, assigned to Team Alba. */
async function oneTime(date: string) {
  const n = ++seq, now = new Date(), phone = `+1302558${String(100 + n).padStart(4, "0")}`;
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-PJC${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "card_on_file",
    customerName: `Fictional Hill ${n}`, customerPhone: phone, customerEmail: "hill@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Fictional Ave`, companyNotes: null, requestedLocalDate: date, requestedLocalTime: "15:00",
    requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(date, "15:00", "America/New_York"), recurrence: "one-time",
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 28400, futureVisitTotalCents: null, priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const b = Number((inserted as any).insertId);
  const job = Number(((await db.insert(leadflowJobs).values({ origin: "native_booking", bookingId: b, jobDate: date, serviceDateTime: iso(date), customerName: `Fictional Hill ${n}`,
    customerPhone: phone, customerEmail: "hill@example.invalid", jobAddress: `${n} Fictional Ave`, serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: "[]",
    frequency: "One time", bookingStatus: "assigned", teamName: "Team Alba (fictional)", teamId: team, jobTotalCents: 28400 } as any))[0] as any).insertId);
  return { b, job, phone };
}
const photo = async (jobId: number, photoType = "after") => Number(((await db.insert(cleanerPortalJobPhotos).values({ leadflowJobId: jobId, cleanerProfileId: sent.cleanerId,
  photoUrl: `https://example.invalid/p/${jobId}-${++seq}.jpg`, photoKey: `p/${jobId}-${seq}.jpg`, thumbnailUrl: null, thumbnailKey: null, filename: `photo-${seq}.jpg`,
  photoType, createdAt: new Date() } as any))[0] as any).insertId);
const progressOf = async (jobId: number) => (await db.select().from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, jobId)))[0];
const signoffOf = async (jobId: number) => (await db.select().from(cleanerPortalJobSignoffs).where(eq(cleanerPortalJobSignoffs.leadflowJobId, jobId)))[0];
const jobOf = async (jobId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, jobId)))[0];
const fieldJob = async (jobId: number) => (await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -jobId)))[0];
const portalRecords = async () => (await db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "portal_job_change")));
/** The team marks the job completed in the portal, the real way (not-home sign-off, then Complete). */
async function teamCompletes(jobId: number) {
  const app = await teamApp();
  await app.saveNotHome({ portalJobKey: `leadflow:${jobId}` });
  await app.completeAfterSignoff({ portalJobKey: `leadflow:${jobId}` });
  await settle();
}

run("team portal corrections: Reopen job, Remove photo, reschedule refusal, no completing future jobs", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    for (const table of ["bookings", "booking_assignments", "leadflow_jobs", "scheduling_teams", "cleaner_profiles", "cleaner_jobs", "cleaner_portal_job_progress",
      "cleaner_portal_job_signoffs", "cleaner_portal_job_photos", "ops_chat_messages", "completed_jobs", "completed_job_batches", "agents", "app_settings"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number((await db.insert(schedulingTeams).values({ name: "Team Alba (fictional)", launch27TeamId: 770801 } as any))[0].insertId);
    sent.cleanerId = Number((await db.insert(cleanerProfiles).values({ name: "Team Alba (fictional)", launch27TeamId: 770801, phone: "+13025557801", isActive: 1 } as any))[0].insertId);
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate();
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });
  beforeEach(() => { sent.sms = []; });

  it("the real case: completed by mistake → reschedule refused → Remove photo + Reopen job (recorded, nothing sent) → reschedule works → no completing tomorrow's job", async () => {
    const s = await oneTime(today);
    await (await import("./nativeOperationsRefresh")).reconcileNativeFieldJobs([today], "test check");
    const wrongPhoto = await photo(s.job, "after"), keptPhoto = await photo(s.job, "before");
    await teamCompletes(s.job);
    expect((await progressOf(s.job)).jobStatus).toBe("completed");
    expect((await fieldJob(s.job))).toMatchObject({ jobStatus: "completed", bookingStatus: "completed" });
    expect((await db.select().from(bookings).where(eq(bookings.id, s.b)))[0].status).toBe("completed");
    expect(sent.sms.some(m => m.to === s.phone && m.content.includes("just finished your clean"))).toBe(true); // the review text the mistake caused (recorder)
    const api = await staff();

    // 3. Rescheduling now refuses and says why; nothing moves.
    await expect(api.update({ jobId: s.job, jobDate: addDays(today, 1), jobTime: "15:00", source: "booking_crm" }))
      .rejects.toThrow("This appointment is marked completed in the portal by Team Alba (fictional) — reopen it first (Booking CRM → Reopen job), or keep it as done.");
    expect((await jobOf(s.job)).jobDate).toBe(today);

    // The Booking CRM shows the portal status of the appointment.
    const state = await api.staffPortalState({ bookingKey: `booking:${s.b}` });
    expect(state).toMatchObject({ leadflowJobId: s.job, jobDate: today, completed: true, portalTeam: "Team Alba (fictional)", canReopen: true, past: false });

    sent.sms = [];
    // 2. Remove photo: only that photo goes; a photo of another appointment can't be removed through this booking.
    const other = await oneTime(addDays(today, 2));
    const otherPhoto = await photo(other.job);
    await expect(api.staffRemovePortalPhoto({ bookingKey: `booking:${s.b}`, photoId: otherPhoto })).rejects.toThrow(/not on this appointment/);
    await expect(api.staffRemovePortalPhoto({ bookingKey: `booking:${s.b}`, photoId: wrongPhoto })).resolves.toMatchObject({ removedPhotoId: wrongPhoto, remaining: 1 });
    expect((await api.staffPhotos({ bookingKey: `booking:${s.b}` })).map((p: any) => p.id)).toEqual([keptPhoto]);
    expect((await api.staffPhotos({ bookingKey: `booking:${other.b}` })).map((p: any) => p.id)).toEqual([otherPhoto]);
    await expect(api.staffRemovePortalPhoto({ bookingKey: `booking:${s.b}`, photoId: wrongPhoto })).rejects.toThrow(/not on this appointment/);

    // 1. Reopen job: the screen's appointment must still match; then the Completed status and sign-off are gone.
    await expect(api.staffReopenPortalJob({ bookingKey: `booking:${s.b}`, leadflowJobId: other.job })).rejects.toThrow(/changed. Refresh/);
    const reopened = await api.staffReopenPortalJob({ bookingKey: `booking:${s.b}`, leadflowJobId: s.job });
    expect(reopened.previous).toMatchObject({ jobStatus: "completed", portalTeam: "Team Alba (fictional)", customerNotHome: true, bookingStatus: "completed" });
    expect(await progressOf(s.job)).toBeUndefined();
    expect(await signoffOf(s.job)).toBeUndefined();
    expect(await fieldJob(s.job)).toMatchObject({ jobStatus: null, completedAt: null, bookingStatus: "assigned" });
    expect((await db.select().from(bookings).where(eq(bookings.id, s.b)))[0].status).toBe("confirmed");
    expect((await jobOf(s.job))).toMatchObject({ jobDate: today, bookingStatus: "assigned", teamName: "Team Alba (fictional)" });
    expect(await api.staffPortalState({ bookingKey: `booking:${s.b}` })).toMatchObject({ completed: false, jobStatus: null, signedOffAt: null, canReopen: false });
    await expect(api.staffReopenPortalJob({ bookingKey: `booking:${s.b}`, leadflowJobId: s.job })).rejects.toThrow(/isn't marked completed/);
    // Nothing was sent by Remove photo or Reopen job, and a later field check doesn't put "completed" back.
    await (await import("./nativeOperationsRefresh")).reconcileNativeFieldJobs([today], "test check");
    expect(await fieldJob(s.job)).toMatchObject({ jobStatus: null, bookingStatus: "assigned" });
    await settle();
    expect(sent.sms).toEqual([]);
    expect(sent.network).toEqual([]);

    // Both corrections are on the booking's Activity tab, with who and what was there before.
    const records = await portalRecords();
    expect(records.map((r: any) => JSON.parse(r.metadata).action).sort()).toEqual(["remove_photo", "reopen"]);
    const activity = await (await bookingsApi()).activity({ bookingId: s.b });
    const reopenEntry = activity!.entries.find((e: any) => e.title === "Team portal job reopened");
    const photoEntry = activity!.entries.find((e: any) => e.title === "Team portal photo removed");
    expect(reopenEntry).toMatchObject({ actor: "Jane Office (fictional)", actorType: "staff", scope: "This appointment only", source: "Booking CRM", appointment: { date: today, time: "15:00" } });
    expect(reopenEntry!.lines[0]).toMatch(/^Was: Completed by Team Alba \(fictional\)/);
    expect(reopenEntry!.lines).toEqual(expect.arrayContaining([expect.stringMatching(/^Customer not home removed/), "Field job no longer completed",
      "Booking status: completed → confirmed", "Nothing was sent to the customer or the team"]));
    expect(photoEntry!.lines[0]).toMatch(/^After photo added by Team Alba \(fictional\)/);
    expect((await (await bookingsApi()).activity({ bookingId: other.b }))!.entries.some((e: any) => /Team portal/.test(e.title))).toBe(false);

    // Now the appointment moves (with its remaining photo only), as asked.
    await api.update({ jobId: s.job, jobDate: addDays(today, 1), jobTime: "15:00", source: "booking_crm" });
    expect((await jobOf(s.job)).jobDate).toBe(addDays(today, 1));

    // 4. The team can't sign off or complete a job dated after today (they can still see it).
    const app = await teamApp();
    const FUTURE = "This job is scheduled for a later day. You can sign off and complete it on the day of the cleaning.";
    await expect(app.saveNotHome({ portalJobKey: `leadflow:${s.job}` })).rejects.toThrow(FUTURE);
    await expect(app.saveSignature({ portalJobKey: `leadflow:${s.job}`, signatureBase64: Buffer.from("sig").toString("base64"), customerResponse: "great" })).rejects.toThrow(FUTURE);
    await expect(app.completeAfterSignoff({ portalJobKey: `leadflow:${s.job}` })).rejects.toThrow(FUTURE);
    await expect(app.getForJob({ portalJobKey: `leadflow:${s.job}` })).resolves.toBeNull();
    expect(await progressOf(s.job)).toBeUndefined();
    expect(sent.sms).toEqual([]);
  });

  it("today's job still completes as before (sign-off, Complete, review text) after a reopen", async () => {
    const s = await oneTime(today);
    await teamCompletes(s.job);
    await (await staff()).staffReopenPortalJob({ bookingKey: `booking:${s.b}`, leadflowJobId: s.job });
    sent.sms = [];
    await teamCompletes(s.job);
    expect((await progressOf(s.job)).jobStatus).toBe("completed");
    expect(sent.sms.filter(m => m.to === s.phone && m.content.includes("just finished your clean"))).toHaveLength(1);
  });

  it("past appointments are locked: no Reopen job, no Remove photo", async () => {
    const s = await oneTime(addDays(today, -1));
    const p = await photo(s.job);
    const now = new Date();
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: s.job, cleanerProfileId: sent.cleanerId, teamId: 770801, jobStatus: "completed", createdAt: now, updatedAt: now } as any);
    const api = await staff();
    expect(await api.staffPortalState({ bookingKey: `booking:${s.b}` })).toMatchObject({ completed: true, past: true, canReopen: false });
    await expect(api.staffReopenPortalJob({ bookingKey: `booking:${s.b}`, leadflowJobId: s.job })).rejects.toThrow("This appointment is in the past and can't be reopened.");
    await expect(api.staffRemovePortalPhoto({ bookingKey: `booking:${s.b}`, photoId: p })).rejects.toThrow("This appointment is in the past and its photos can't be removed.");
    expect((await progressOf(s.job)).jobStatus).toBe("completed");
    expect((await api.staffPhotos({ bookingKey: `booking:${s.b}` })).map((x: any) => x.id)).toEqual([p]);
  });

  it("a Launch27-imported appointment (no LeadFlow booking) reopens too, its field job included", async () => {
    const now = new Date();
    const job = Number(((await db.insert(leadflowJobs).values({ origin: "launch27_import", bookingId: null, launch27BookingId: 4400991, jobDate: today, serviceDateTime: iso(today, "11:00"),
      customerName: "Fictional Import", customerPhone: "+13025559911", jobAddress: "9 Import Rd", serviceName: "Standard cleaning", bookingStatus: "assigned",
      teamName: "Team Alba (fictional)", teamId: team, jobTotalCents: 15000 } as any))[0] as any).insertId);
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: job, cleanerProfileId: sent.cleanerId, teamId: 770801, jobStatus: "completed", createdAt: now, updatedAt: now } as any);
    await db.insert(cleanerPortalJobSignoffs).values({ leadflowJobId: job, cleanerProfileId: sent.cleanerId, teamId: 770801, customerNotHome: true, signedOffAt: now, createdAt: now, updatedAt: now } as any);
    await db.insert(cleanerJobs).values({ bookingId: 4400991, cleanerProfileId: sent.cleanerId, cleanerName: "Team Alba (fictional)", jobDate: today, customerName: "Fictional Import",
      bookingStatus: "completed", jobStatus: "completed", completedAt: now, completedJobId: 0, photoSubmitted: 0, flagged: 0, trackerToken: `tok${Date.now()}` } as any);
    const api = await staff();
    await expect(api.staffReopenPortalJob({ bookingKey: `leadflow:${job}`, leadflowJobId: job })).resolves.toMatchObject({ bookingId: null });
    expect(await progressOf(job)).toBeUndefined();
    expect(await signoffOf(job)).toBeUndefined();
    expect((await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, 4400991)))[0]).toMatchObject({ jobStatus: null, bookingStatus: "assigned", completedAt: null });
    expect(sent.sms).toEqual([]);
  });

  it("a recurring booking moving 'this and later' refuses when a moving appointment is portal-completed (AI and Day Board use the same check)", async () => {
    const s = await oneTime(today);
    await db.update(leadflowJobs).set({ frequency: "Weekly" }).where(eq(leadflowJobs.id, s.job));
    await db.update(bookings).set({ recurrence: "weekly" }).where(eq(bookings.id, s.b));
    const now = new Date();
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: s.job, cleanerProfileId: sent.cleanerId, teamId: 770801, jobStatus: "completed", createdAt: now, updatedAt: now } as any);
    const { rescheduleOperationalBooking } = await import("./bookingRescheduleService");
    await expect(db.transaction((tx: any) => rescheduleOperationalBooking(tx, { jobId: s.job, previousLocalDate: today, requestedLocalDate: addDays(today, 1),
      requestedLocalTime: "15:00", mode: "subsequent" }))).rejects.toThrow(/marked completed in the portal by Team Alba/);
    // A visit that is only "on the way" (not completed) still moves.
    await db.update(cleanerPortalJobProgress).set({ jobStatus: "on_the_way" }).where(eq(cleanerPortalJobProgress.leadflowJobId, s.job));
    await db.transaction((tx: any) => rescheduleOperationalBooking(tx, { jobId: s.job, previousLocalDate: today, requestedLocalDate: addDays(today, 1), requestedLocalTime: "15:00", mode: "visit" }));
    expect((await jobOf(s.job)).jobDate).toBe(addDays(today, 1));
  });
});
