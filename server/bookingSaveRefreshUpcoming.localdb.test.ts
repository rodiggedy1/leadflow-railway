// Owner, 2026-12-11 ("when i assign a team it takes really long"): after a Booking CRM save, the cleaners' field jobs lists
// are refreshed for today and later days only, in the background: the save answers at once. Past appointments are locked, so a past day's list is left exactly as it is
// (re-checking every past day, every customer, made each save slow). Today's list still gets the new team at once and the
// usual new-assignment text still triggers. Other callers (Day Board, AI booking changes, migration) are unchanged.
// Runs only against a REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1); skipped otherwise. Invented data;
// every send is a recorder and the network is forbidden.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq, inArray } from "drizzle-orm";
import { bookings, cleanerJobs, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], assignmentTexts: [] as number[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
vi.mock("./fieldMgmtEngine", async importOriginal => ({ ...(await importOriginal<object>()),
  maybeTriggerLateAssignmentSms: async (id: number) => { sent.assignmentTexts.push(id); return { triggered: false, reason: "test" }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Fictional Admin", agentEmail: "admin@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, today: string, team = 0, seq = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const TEAM = "Team Rapid (fictional)";

async function visit(o: { bookingId: number; date: string; status: string; teamId?: number | null; phone?: string }) {
  const n = ++seq;
  return Number((await db.insert(leadflowJobs).values({ origin: "native", bookingId: o.bookingId, jobDate: o.date, serviceDateTime: `${o.date}T15:00:00.000Z`,
    customerName: `Customer ${n} (fictional)`, customerPhone: o.phone ?? `+1302557${String(1000 + n)}`, jobAddress: `${n} Invented Way`, frequency: "weekly",
    bookingStatus: o.status, teamId: o.teamId ?? null, teamName: o.teamId ? TEAM : null, jobTotalCents: 18000 }))[0].insertId);
}

async function weeklyBooking(date: string) {
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const n = ++seq, now = new Date();
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-U${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "unassigned",
    paymentStatus: "not_started", customerName: "Fictional Target", customerPhone: "+13025569999", customerEmail: "target@example.invalid",
    serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "1 Target Way",
    requestedLocalDate: date, requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: Date.parse(`${date}T15:00:00Z`), recurrence: "weekly",
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  return Number(inserted.insertId);
}

const rowFor = async (visitId: number) => (await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -visitId)))[0];

run("Booking CRM saves refresh today's and later field jobs lists only (owner, 2026-12-11)", { timeout: 180_000 }, () => {
  let pastDay = "", pastTarget = 0, pastOther = 0, todayTarget = 0, todayOther = 0, bookingId = 0;
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    for (const table of ["bookings", "booking_assignments", "leadflow_jobs", "scheduling_teams", "cleaner_profiles", "cleaner_jobs", "confirmation_calls", "schedule_assignments", "agents"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Fictional Admin', 'admin@example.invalid', 'x', 1, 1)");
    team = Number((await db.insert(schedulingTeams).values({ name: TEAM, launch27TeamId: 880101 } as any))[0].insertId);
    await db.insert(cleanerProfiles).values({ name: TEAM, launch27TeamId: 880101, phone: "+13025558811", isActive: 1 } as any);
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate(); pastDay = addDays(today, -7);
    // A weekly customer: last week's cleaning done (on last week's list), today's cleaning waiting for a team, one next week.
    bookingId = await weeklyBooking(today);
    pastTarget = await visit({ bookingId, date: pastDay, status: "completed", teamId: team, phone: "+13025569999" });
    todayTarget = await visit({ bookingId, date: today, status: "unassigned", phone: "+13025569999" });
    await visit({ bookingId, date: addDays(today, 7), status: "unassigned", phone: "+13025569999" });
    // Other customers on the same days.
    pastOther = await visit({ bookingId: 990001, date: pastDay, status: "completed", teamId: team });
    todayOther = await visit({ bookingId: 990002, date: today, status: "assigned", teamId: team });
    const { reconcileNativeFieldJobs } = await import("./nativeOperationsRefresh");
    await reconcileNativeFieldJobs([pastDay, today], "test setup");
    expect(await rowFor(pastTarget)).toBeTruthy(); expect(await rowFor(pastOther)).toBeTruthy(); expect(await rowFor(todayTarget)).toBeTruthy();
    // Marks on last week's list: a refresh of that day would overwrite them (they show the day was re-checked).
    await db.update(cleanerJobs).set({ customerNotes: "PAST DAY MARK" }).where(inArray(cleanerJobs.bookingId, [-pastTarget, -pastOther]));
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });
  beforeEach(() => { sent.sms = []; sent.assignmentTexts = []; });

  it("Assign team: today's list gets the team and the usual new-assignment text; last week's list is left exactly as it was", async () => {
    const { bookingsRouter, settleBookingRefreshesForTests } = await import("./bookingsRouter");
    const api = bookingsRouter.createCaller(ctx);
    const before = await rowFor(todayTarget);
    await api.assignTeam({ bookingId, teamId: team });
    // The save answers at once (owner, 2026-12-11): today's list is not refreshed yet when the answer comes back...
    const atAnswer = await rowFor(todayTarget);
    expect(atAnswer.id).toBe(before.id);
    expect(atAnswer.bookingStatus).toBe("unassigned");
    expect(sent.assignmentTexts).toEqual([]);
    // ...and follows a moment later in the background, exactly as before.
    await settleBookingRefreshesForTests();

    const todayRow = await rowFor(todayTarget);
    expect(todayRow.teamName).toBe(TEAM);
    expect(todayRow.bookingStatus).toBe("assigned");
    expect(sent.assignmentTexts).toEqual([todayRow.id]); // the same text as before, for today's appointment only
    expect((await rowFor(todayOther)).teamName).toBe(TEAM); // the other customer today still on the list
    expect((await rowFor(pastTarget)).customerNotes).toBe("PAST DAY MARK");
    expect((await rowFor(pastOther)).customerNotes).toBe("PAST DAY MARK");
    expect((await rowFor(pastTarget)).bookingStatus).toBe("completed");
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("the Booking CRM refresh names only today and later days", async () => {
    const { refreshNativeOperations } = await import("./nativeOperationsRefresh");
    expect((await refreshNativeOperations({ bookingIds: [bookingId] }, "booking change", { upcomingOnly: true })).dates).toEqual([today]);
    expect((await rowFor(pastOther)).customerNotes).toBe("PAST DAY MARK");
  });

  it("other callers (Day Board, AI booking changes, migration) are unchanged: they still refresh past days too", async () => {
    const { refreshNativeOperations } = await import("./nativeOperationsRefresh");
    const result = await refreshNativeOperations({ bookingIds: [bookingId] }, "Day Board change");
    expect(result.dates).toEqual([pastDay, today]);
    expect((await rowFor(pastOther)).customerNotes).not.toBe("PAST DAY MARK");
    // Completed rows keep their status when re-checked, as before.
    expect((await rowFor(pastTarget)).bookingStatus).toBe("completed");
    expect(sent.sms).toEqual([]);
  });

  it("the source: every Booking CRM save goes through the one refresh step, which asks for today and later only", async () => {
    const { readFileSync } = await import("node:fs");
    const router = readFileSync(new URL("./bookingsRouter.ts", import.meta.url), "utf8");
    const step = router.slice(router.indexOf("async function publishNativeBookingRefresh"), router.indexOf("export async function settleBookingRefreshesForTests"));
    expect(step).toContain(`refreshNativeOperations({ bookingIds: [bookingId] }, "booking change", { upcomingOnly: true })`);
    expect(step).not.toMatch(/await refreshNativeOperations/); // the save never waits for the lists (owner, 2026-12-11)
    expect(router.match(/refreshNativeOperations\(/g)).toHaveLength(1);
    expect(router).toContain("await publishNativeBookingRefresh(input.bookingId);\n      return assignment;");
    const others = ["leadflowJobsRouter.ts", "launch27MigrationRouter.ts", "instinct/claudeBookingActions.ts"].map(file => readFileSync(new URL(`./${file}`, import.meta.url), "utf8"));
    for (const source of others) expect(source).not.toContain("upcomingOnly");
  });
});
