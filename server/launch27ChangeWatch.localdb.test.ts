// Launch27 changes by migrated customers (owner-approved 2026-12-15), end to end on a REAL local throwaway TiDB
// (BOOKING_ACTIONS_TEST_DB on 127.0.0.1). Invented data. Launch27 is a FAKE reader (no network); nothing is sent. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq, like } from "drizzle-orm";
import { appSettings, bookings, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const L27_TEAM = { id: 880901, title: "Watch Team", share: 50, bgColor: "#888" };
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const easternDate = (value: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(value));
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const cards = async () => db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "launch27_change"));
const tasks = async () => (await db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "claude_customer_task"))).map((row: any) => ({ row, task: JSON.parse(row.metadata).task }));
const taskOf = async (card: any) => (await tasks()).find(entry => entry.row.id === JSON.parse(card.metadata).taskId);
// Since 2026-12-27 a card makes no task of its own (one card per event). Cards made before still have one; this makes such
// a card (the old code's task, linked the same way) so the tests can check the card's buttons still close it.
const legacyTask = async (card: any, kind: "change" | "new_booking" = "change") => {
  const meta = JSON.parse(card.metadata);
  const taskId = await (await import("./launch27ChangeWatch")).createChangeTask(db, card.id, `l27chg-task:legacy:${card.id}`, meta.customerName ?? "",
    kind === "new_booking" ? "+13025557999" : "+13025557001", card.body, Date.now(), kind);
  expect(taskId).toBeGreaterThan(0);
  await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify({ ...meta, taskId }), card.id]);
  return (await cards()).find((row: any) => row.id === card.id);
};
const pictureParts = async () => db.select().from(appSettings).where(like(appSettings.key, "launch27ChangeWatchPicture.%"));
const migrationApi = async () => (await import("./launch27MigrationRouter")).launch27MigrationRouter.createCaller(ctx);
const jobsApi = async () => (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
const bookingsApi = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);

/** What the fake Launch27 shows now (each test edits it), plus one stranger who was never migrated. */
let launch27: Launch27Booking[] = [];
let failNextRead = false;
const fakeReader = async () => ({
  kind: "launch27" as const,
  read: async (date: string) => failNextRead ? { bookings: [], error: "Launch27 timed out (fake)" } as any
    : { bookings: launch27.filter(booking => easternDate(booking.serviceDate) === date) } as any,
});
const deps = { reader: fakeReader, broadcast: () => {} };
/** "near" = the 30-minute check; "full" = the nightly check and Check now. */
const watch = async (scope: "near" | "full" = "near") => (await import("./launch27ChangeWatch")).runLaunch27ChangeWatchIfEnabled(db, "test", deps, scope);

const l27 = (id: number, date: string, time: string, patch: Partial<Launch27Booking> = {}): Launch27Booking => ({ id, phone: "+13025557001", firstName: "Marsha", lastName: "Mover",
  fullName: "Marsha Mover (fictional)", email: "marsha@example.invalid", serviceDate: iso(date, time), frequency: "Weekly", address: "7 Watch St, Testville, DE 19901", city: "", state: "", zip: "",
  totalRevenue: 180, baseRevenue: 180, bookingStatus: "assigned", completed: false, teams: [L27_TEAM], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
  customerNotes: "", staffNotes: "", requestedTeam: null, hasStripeCard: false, stripeCustomerId: null as never, paymentBrand: null as never, paymentLast4: null as never,
  chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...patch } as Launch27Booking);

run("Launch27 change watch: real local TiDB", { timeout: 300_000 }, () => {
  let bookingId = 0;
  const ID = { a: 9_910_001, b: 9_910_002, c: 9_910_003 };

  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "app_settings", "leadflow_launch27_visit_notes", "agents", "cleaner_jobs", "conversation_sessions"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    await db.insert(schedulingTeams).values({ name: "Watch Team (fictional)", launch27TeamId: L27_TEAM.id } as any);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
    vi.spyOn(console, "log").mockImplementation(() => {});
    // Marsha has a LeadFlow text conversation (tasks belong to one).
    await pool.query("INSERT INTO conversation_sessions (id, leadPhone, leadName, messageHistory) VALUES (99101, '+13025557001', 'Marsha (fictional)', '[]')");

    // Marsha is migrated through the real migration: weekly visits at +2, +9 and +16 days, 10:00.
    launch27 = [l27(ID.a, addDays(today(), 2), "10:00"), l27(ID.b, addDays(today(), 9), "10:00"), l27(ID.c, addDays(today(), 16), "10:00")];
    const M = await import("./launch27MigrationService");
    const window = M.migrationWindow({ days: 60 }, today());
    const entries = launch27.map(booking => ({ date: easternDate(booking.serviceDate), booking }));
    const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
    const out = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor: { agentId: 7, agentName: "Jane Office (fictional)" },
      scheduleKeys: [preview.schedules[0].key], confirmDuplicates: [] });
    expect(out.outcomes[0].result).toBe("migrated");
    bookingId = out.outcomes[0].bookingId!;
    // A customer who was never migrated: Launch27 changes to their cleanings are never watched.
    launch27.push(l27(9_910_100, addDays(today(), 3), "09:00", { id: 9_910_100, phone: "+13025557999", address: "99 Stranger Rd, Testville, DE", fullName: "Stan Stranger (fictional)" }));
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; failNextRead = false; });

  it("is off by default: nothing is read, nothing is stored, Check now refuses", async () => {
    expect(await watch()).toBeNull();
    expect(await pictureParts()).toHaveLength(0);
    await expect((await migrationApi()).runChangeWatchNow()).rejects.toThrow(/switched off/);
    expect((await (await migrationApi()).changeWatch()).enabled).toBe(false);
  });

  it("the first check after switching on only takes the picture of all 90 days (no cards)", async () => {
    await (await migrationApi()).setChangeWatch({ enabled: true });
    const first = await watch("near");
    expect(first).toMatchObject({ scope: "full", start: today(), end: addDays(today(), 89), firstPicture: true, visitsWatched: 3, customersWatched: 1, cardsCreated: 0, error: null });
    expect(await pictureParts()).not.toHaveLength(0);
    expect(await cards()).toHaveLength(0);
  });

  it("a change made only in LeadFlow raises nothing (Launch27 didn't change)", async () => {
    const [visitA] = await visitsOf(bookingId);
    await (await jobsApi()).update({ jobId: visitA.id, jobDate: addDays(today(), 3), jobTime: "10:00", rescheduleMode: "visit", source: "booking_crm" } as any);
    const out = await watch();
    expect(out).toMatchObject({ scope: "near", firstPicture: false, changesSeen: 0, cardsCreated: 0 });
    expect(await cards()).toHaveLength(0);
  });

  it("a Launch27 change LeadFlow already shows raises nothing", async () => {
    // The customer cancels the +2 cleaning in Launch27; LeadFlow already moved it off that day.
    launch27 = launch27.map(booking => booking.id === ID.a ? { ...booking, bookingStatus: "cancelled" } : booking);
    // Something changed in the next 14 days, so the check read all 90 days before deciding.
    expect(await watch()).toMatchObject({ scope: "full", changesSeen: 1, alreadyInLeadFlow: 1, cardsCreated: 0 });
    expect(await cards()).toHaveLength(0);
  });

  it("the customer moves a cleaning in Launch27 → one card; the same change never makes a second card", async () => {
    const { loadPicture, savePicture } = await import("./launch27ChangeWatch");
    const before = await loadPicture(db);
    launch27 = launch27.map(booking => booking.id === ID.b ? { ...booking, serviceDate: iso(addDays(today(), 8), "08:30") } : booking);
    expect(await watch()).toMatchObject({ changesSeen: 1, cardsCreated: 1 });
    const [card] = await cards();
    expect(card).toMatchObject({ channel: "command", authorRole: "system", cardStatus: "active" });
    expect(card.body).toContain("Marsha Mover (fictional) moved a cleaning in Launch27");
    const meta = JSON.parse(card.metadata);
    const visitB = (await visitsOf(bookingId)).find((row: any) => row.launch27BookingId === ID.b);
    expect(meta).toMatchObject({ kind: "moved", bookingId, from: { date: addDays(today(), 9), time: "10:00" }, to: { date: addDays(today(), 8), time: "08:30" }, leadflowJobId: visitB.id });
    // The card is the only card: no task card with it (owner, 2026-12-27: one card per event); nothing was sent.
    expect(meta.taskId).toBeUndefined();
    expect(await tasks()).toHaveLength(0);

    expect(await watch()).toMatchObject({ changesSeen: 0, cardsCreated: 0 });
    await savePicture(db, before!); // even if the same change is seen again, it is not raised twice
    expect(await watch()).toMatchObject({ changesSeen: 1, cardsCreated: 0 });
    expect(await cards()).toHaveLength(1);
    expect(await tasks()).toHaveLength(0);
  });

  it("a card made before 2026-12-27 keeps its task, which Instinct never sees", async () => {
    const card = await legacyTask((await cards())[0]);
    const { row, task } = (await taskOf(card))!;
    expect(row).toMatchObject({ channel: "command", cardStatus: "active", sessionId: 99101 });
    expect(task).toMatchObject({ title: "Changed in Launch27: Marsha Mover (fictional)", status: "unclaimed", owner: null, sessionId: 99101, customerPhone: "+13025557001",
      sourceMessageId: `launch27-change:${card.id}`, sourceText: card.body, reply: { status: "suppressed", text: "Nothing was sent to the customer: this change was made in Launch27." } });
    const { openStaffTasksFromRows } = await import("./instinct/smsCustomerRecords");
    expect(openStaffTasksFromRows([row])).toEqual([]);
  });

  it("Move LeadFlow visit (the existing Booking CRM action) moves only that visit and sends nothing", async () => {
    const [card] = await cards();
    const meta = JSON.parse(card.metadata);
    await (await jobsApi()).update({ jobId: meta.leadflowJobId, jobDate: meta.to.date, jobTime: meta.to.time, rescheduleMode: "visit", source: "booking_crm" } as any);
    await (await migrationApi()).resolveChangeCard({ messageId: card.id, outcome: "moved" });
    const moved = (await visitsOf(bookingId)).find((row: any) => row.id === meta.leadflowJobId);
    expect(moved.jobDate).toBe(addDays(today(), 8));
    const [after] = await cards();
    expect(after).toMatchObject({ cardStatus: "resolved", activeDedupKey: null });
    expect(JSON.parse(after.metadata).resolution).toMatchObject({ outcome: "moved", by: "Jane Office (fictional)" });
    // The card button closed the task: done by Jane, with what she did.
    const { task } = (await taskOf(after))!;
    expect(task).toMatchObject({ status: "done", owner: { id: "7", name: "Jane Office (fictional)" }, completedBy: { id: "7", name: "Jane Office (fictional)" },
      completionNote: "LeadFlow visit moved by Jane Office (fictional) (Changed in Launch27 card)." });
    expect(task.items.every((item: any) => item.completedBy?.id === "7")).toBe(true);
    expect(task.activity.map((entry: any) => entry.action)).toEqual(["created", "claimed", "item_completed", "completed"]);
    expect(await watch()).toMatchObject({ changesSeen: 0, cardsCreated: 0 });
    expect(network.calls).toEqual([]);
  });

  it("the customer removes a cleaning from Launch27 → card; Cancel LeadFlow visit cancels only that visit and sends nothing", async () => {
    launch27 = launch27.filter(booking => booking.id !== ID.b);
    expect(await watch()).toMatchObject({ changesSeen: 1, cardsCreated: 1 });
    const card = (await cards()).find((row: any) => row.cardStatus === "active");
    const meta = JSON.parse(card.metadata);
    expect(meta).toMatchObject({ kind: "cancelled", from: { date: addDays(today(), 8), time: "08:30" } });
    await (await bookingsApi()).cancelByStaff({ bookingId, jobId: meta.leadflowJobId, scope: "visit", reason: "Cancelled in Launch27 by the customer" });
    await (await migrationApi()).resolveChangeCard({ messageId: card.id, outcome: "cancelled" });
    const visits = await visitsOf(bookingId);
    expect(visits.find((row: any) => row.id === meta.leadflowJobId).bookingStatus).toBe("cancelled");
    expect(visits.filter((row: any) => row.bookingStatus === "assigned" || row.bookingStatus === "unassigned").length).toBeGreaterThan(0);
    expect(await taskOf(card)).toBeUndefined(); // no task card with it (2026-12-27)
    expect(network.calls).toEqual([]);
  });

  it("changes to a customer who was never migrated are never watched", async () => {
    launch27 = launch27.map(booking => booking.id === 9_910_100 ? { ...booking, serviceDate: iso(addDays(today(), 5), "09:00") } : booking);
    expect(await watch()).toMatchObject({ changesSeen: 0, cardsCreated: 0 });
  });

  // New bookings in Launch27 by customers not in LeadFlow (owner, 2026-12-16).
  const newCards = async () => (await cards()).filter((row: any) => JSON.parse(row.metadata).kind === "new_booking");
  const nina = (id: number, date: string) => l27(id, date, "10:30", { phone: "+13025558001", firstName: "Nina", lastName: "New", fullName: "Nina New (fictional)",
    address: "1 New Ln, Testville, DE 19901", frequency: "One time" });

  it("a NEW customer books in Launch27 → a 'New booking in Launch27' card marked New customer; never a second card; nothing sent", async () => {
    const migratedBefore = (await cards()).length - (await newCards()).length;
    launch27.push(nina(9_920_001, addDays(today(), 1)));
    expect(await watch()).toMatchObject({ changesSeen: 0, newBookingsSeen: 1, newBookingCards: 1, cardsCreated: 1 });
    const [card] = await newCards();
    expect(card).toMatchObject({ channel: "command", authorRole: "system", cardStatus: "active", quickAction: "launch27_change" });
    expect(card.body).toMatch(/^New customer: Nina New \(fictional\) booked a cleaning in Launch27 for .+ at 10:30 AM · 2 bedrooms · One time · 1 New Ln, Testville, DE 19901 · \$180\.00\. Launch27 booking #9920001\.$/);
    expect(JSON.parse(card.metadata)).toMatchObject({ kind: "new_booking", bookingId: 0, customerName: "Nina New (fictional)", newCustomer: true, launch27Key: "9920001",
      launch27BookingIds: [9_920_001], to: { date: addDays(today(), 1), time: "10:30" }, leadflowJobId: null });
    expect(JSON.parse(card.metadata).taskId).toBeUndefined(); // no LeadFlow text conversation → the card only
    expect(await watch()).toMatchObject({ newBookingCards: 0, cardsCreated: 0 });
    expect(await watch("full")).toMatchObject({ newBookingCards: 0, cardsCreated: 0 });
    expect(await newCards()).toHaveLength(1);
    expect((await cards()).length - 1).toBe(migratedBefore); // migrated customers' alerts are unchanged
    await (await migrationApi()).resolveChangeCard({ messageId: card.id, outcome: "seen" });
    expect(JSON.parse((await newCards())[0].metadata).resolution).toMatchObject({ outcome: "seen", by: "Jane Office (fictional)" });
    expect(network.calls).toEqual([]);
  });

  it("a customer already in Launch27 books another cleaning → card (not 'New customer'), no task card with it; Got it closes a task made before", async () => {
    await pool.query("INSERT INTO conversation_sessions (id, leadPhone, leadName, messageHistory) VALUES (99102, '+13025557999', 'Stan (fictional)', '[]')");
    launch27.push(l27(9_920_002, addDays(today(), 4), "13:00", { phone: "+13025557999", address: "99 Stranger Rd, Testville, DE", fullName: "Stan Stranger (fictional)", frequency: "One time" }));
    const tasksBefore = (await tasks()).length;
    expect(await watch()).toMatchObject({ newBookingCards: 1, cardsCreated: 1 });
    let card = (await newCards()).find((row: any) => row.cardStatus === "active");
    expect(card.body.startsWith("Stan Stranger (fictional) booked a cleaning in Launch27 for")).toBe(true);
    expect(JSON.parse(card.metadata)).toMatchObject({ newCustomer: false, launch27BookingIds: [9_920_002] });
    expect(JSON.parse(card.metadata).taskId).toBeUndefined();
    expect(await tasks()).toHaveLength(tasksBefore);
    card = await legacyTask(card, "new_booking"); // a card made before 2026-12-27
    const { row, task } = (await taskOf(card))!;
    expect(row).toMatchObject({ sessionId: 99102, cardStatus: "active" });
    expect(task).toMatchObject({ title: "New booking in Launch27: Stan Stranger (fictional)", status: "unclaimed", sourceMessageId: `launch27-change:${card.id}`,
      reply: { status: "suppressed" } });
    expect(task.items).toEqual([expect.objectContaining({ title: `${card.body} See the New booking in Launch27 card in Command Chat.` })]);
    const { openStaffTasksFromRows } = await import("./instinct/smsCustomerRecords");
    expect(openStaffTasksFromRows([row])).toEqual([]); // Instinct never sees it
    await (await migrationApi()).resolveChangeCard({ messageId: card.id, outcome: "seen" });
    expect((await taskOf(card))!.task).toMatchObject({ status: "done", completionNote: "Seen by Jane Office (fictional) (New booking in Launch27 card)." });
    expect(network.calls).toEqual([]);
  });

  it("Launch27's own recurring visits and reschedules raise no new-booking card", async () => {
    // A forecast visit (no ID yet) becomes a real Launch27 booking on the same day → nothing.
    launch27.push(l27(undefined as never, addDays(today(), 6), "13:00", { phone: "+13025557999", address: "99 Stranger Rd, Testville, DE", fullName: "Stan Stranger (fictional)" }));
    expect(await watch()).toMatchObject({ newBookingCards: 0, cardsCreated: 0 });
    launch27 = launch27.map(booking => booking.id === undefined ? { ...booking, id: 9_920_003 } : booking);
    expect(await watch()).toMatchObject({ newBookingCards: 0, cardsCreated: 0 });
    // Stan reschedules in Launch27 and the visit gets a new ID → a move, not a new booking.
    launch27 = launch27.map(booking => booking.id === 9_920_003 ? { ...booking, id: 9_920_004, serviceDate: iso(addDays(today(), 7), "13:00") } : booking);
    expect(await watch()).toMatchObject({ newBookingCards: 0, cardsCreated: 0 });
  });

  it("bookings already in Launch27 when new-booking watching starts raise no cards (first look only remembers them)", async () => {
    await pool.query("DELETE FROM app_settings WHERE `key` LIKE 'launch27ChangeWatchOthers.%'");
    launch27.push(nina(9_920_005, addDays(today(), 3)));
    expect(await watch()).toMatchObject({ othersFirstPicture: true, newBookingCards: 0, cardsCreated: 0 });
    expect(await watch()).toMatchObject({ newBookingCards: 0, cardsCreated: 0 });
    expect((await newCards()).filter((row: any) => row.cardStatus === "active")).toHaveLength(0);
    // Nina already booked through Launch27 before (card above), so a later booking isn't marked "New customer".
    launch27.push(nina(9_920_006, addDays(today(), 10)));
    expect(await watch()).toMatchObject({ newBookingCards: 1 });
    const card = (await newCards()).find((row: any) => row.cardStatus === "active");
    expect(JSON.parse(card.metadata)).toMatchObject({ newCustomer: false, launch27BookingIds: [9_920_006] });
    await (await migrationApi()).resolveChangeCard({ messageId: card.id, outcome: "seen" });
    expect(network.calls).toEqual([]);
  });

  it("a change more than two weeks out is caught by the nightly check (the 30-minute check doesn't read that far)", async () => {
    launch27 = launch27.map(booking => booking.id === ID.c ? { ...booking, serviceDate: iso(addDays(today(), 20), "10:00") } : booking);
    expect(await watch("near")).toMatchObject({ scope: "near", changesSeen: 0, cardsCreated: 0 });
    expect(await watch("full")).toMatchObject({ scope: "full", changesSeen: 1, cardsCreated: 1 });
    const card = (await cards()).find((row: any) => row.cardStatus === "active");
    expect(JSON.parse(card.metadata)).toMatchObject({ kind: "moved", from: { date: addDays(today(), 16), time: "10:00" }, to: { date: addDays(today(), 20), time: "10:00" } });
    await (await migrationApi()).resolveChangeCard({ messageId: card.id, outcome: "kept" });
    expect(await taskOf(card)).toBeUndefined(); // no task card with it (2026-12-27)
    expect(await watch("full")).toMatchObject({ changesSeen: 0, cardsCreated: 0 });
  });

  it("a cleaning moved from beyond 14 days into the next 14 days (with a new Launch27 ID) is one move, not a cancel plus an add", async () => {
    launch27 = launch27.filter(booking => booking.id !== ID.c);
    launch27.push(l27(9_910_005, addDays(today(), 5), "11:00"));
    expect(await watch("near")).toMatchObject({ scope: "full", changesSeen: 1, cardsCreated: 1 });
    const active = (await cards()).filter((row: any) => row.cardStatus === "active");
    expect(active).toHaveLength(1);
    expect(JSON.parse(active[0].metadata)).toMatchObject({ kind: "moved", from: { date: addDays(today(), 20) }, to: { date: addDays(today(), 5), time: "11:00" } });
    // A card made before 2026-12-27 with its task: someone else claimed the task first; Jane uses the card button, so she takes it over and closes it.
    active[0] = await legacyTask(active[0]);
    const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
    const persistence = createClaudeCustomerTaskPersistence();
    const taskId = JSON.parse(active[0].metadata).taskId;
    await db.transaction(async (tx: any) => {
      const task = persistence.parseTask(await persistence.taskRow(tx, taskId));
      await persistence.saveTask(tx, { ...task, status: "claimed", owner: { id: "12", name: "Sam Desk (fictional)" }, claimedAt: Date.now(),
        activity: [...task.activity, { action: "claimed", actor: { id: "12", name: "Sam Desk (fictional)" }, at: Date.now(), note: null }] });
    });
    await (await migrationApi()).resolveChangeCard({ messageId: active[0].id, outcome: "kept" });
    const { task } = (await taskOf(active[0]))!;
    expect(task).toMatchObject({ status: "done", owner: { id: "7" }, completedBy: { id: "7" } });
    expect(task.activity).toContainEqual(expect.objectContaining({ action: "claimed", actor: { id: "7", name: "Jane Office (fictional)" }, note: "Took over from Sam Desk (fictional) (12)." }));
  });

  it("if Launch27 can't be read, nothing is raised and the previous picture is kept", async () => {
    const { loadPicture } = await import("./launch27ChangeWatch");
    const before = await loadPicture(db);
    failNextRead = true;
    const out = await watch();
    expect(out?.error).toMatch(/could not be read/);
    expect(await loadPicture(db)).toEqual(before);
    expect((await (await migrationApi()).changeWatch()).lastRun?.error).toMatch(/could not be read/);
  });

  it("the customer's whole schedule disappears from Launch27 → the cards still name the customer and booking (owner, 2026-12-16); no task card with them (2026-12-27)", async () => {
    // Before this fix such cards said "A migrated customer" and had no task: only bookings still in Launch27 were looked up.
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    const name = String(booking.customerName);
    expect(name.length).toBeGreaterThan(0);
    // Launch27 shows a cleaning on a day LeadFlow also has one (so nothing is raised), then the whole schedule disappears.
    const open = (await visitsOf(bookingId)).filter((row: any) => (row.bookingStatus === "assigned" || row.bookingStatus === "unassigned") && row.jobDate > addDays(today(), 1));
    expect(open.length).toBeGreaterThan(0);
    launch27.push(l27(9_910_005, open[0].jobDate, "10:00"));
    expect(await watch("full")).toMatchObject({ cardsCreated: 0 });
    const earlier = new Set((await cards()).map((row: any) => row.id));
    const tasksBefore = (await tasks()).length;
    launch27 = launch27.filter(booking => booking.phone !== "+13025557001");
    const run = await watch("full");
    expect(run!.cardsCreated).toBeGreaterThan(0);
    const fresh = (await cards()).filter((row: any) => !earlier.has(row.id));
    expect(fresh.length).toBe(run!.cardsCreated);
    for (const card of fresh) {
      const meta = JSON.parse(card.metadata);
      expect(card.body).not.toContain("A migrated customer");
      expect(card.body.startsWith(name)).toBe(true);
      expect(meta).toMatchObject({ kind: "cancelled", bookingId, customerName: name, publicBookingNumber: booking.publicBookingNumber });
      expect(meta.taskId).toBeUndefined();
    }
    expect((await tasks()).length).toBe(tasksBefore);
    // The card's name lookup (used for cards saved before this fix) reads the same booking. Read only.
    expect(await (await migrationApi()).changeCardBookings({ bookingIds: [bookingId] }))
      .toEqual([{ bookingId, customerName: name, publicBookingNumber: booking.publicBookingNumber }]);
    for (const card of fresh) await (await migrationApi()).resolveChangeCard({ messageId: card.id, outcome: "kept" });
    expect(network.calls).toEqual([]);
  });

  it("a customer with no LeadFlow text conversation gets the card only (no task); switching off forgets the picture", async () => {
    await pool.query("DELETE FROM conversation_sessions");
    const before = (await tasks()).length;
    launch27.push(l27(9_910_004, addDays(today(), 6), "10:00"));
    expect(await watch()).toMatchObject({ cardsCreated: 1 });
    const card = (await cards()).find((row: any) => row.cardStatus === "active");
    expect(JSON.parse(card.metadata)).toMatchObject({ kind: "added", to: { date: addDays(today(), 6) } });
    expect(JSON.parse(card.metadata).taskId).toBeUndefined();
    expect(await tasks()).toHaveLength(before);
    await (await migrationApi()).setChangeWatch({ enabled: false });
    expect(await pictureParts()).toHaveLength(0);
    expect(await watch()).toBeNull();
    expect(network.calls).toEqual([]);
  });
});
