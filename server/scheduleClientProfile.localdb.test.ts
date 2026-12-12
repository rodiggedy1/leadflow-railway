// New schedule's customer drawer: history, calls and messages (the old schedule's customer panel), on a REAL local
// throwaway TiDB with invented data. Reads only: nothing is written, sent or called. Skipped unless ETA_TEST_DB is local.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { cleanerJobs, completedJobs, confirmationCalls, conversationSessions, fieldMgmtCalls, leadflowJobs, openphoneCallRecordings } from "../drizzle/schema";

vi.mock("./db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__etaTestDb }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const seed = Date.now() % 100000;
const phone10 = (n: number) => `202555${String((seed + n) % 10000).padStart(4, "0")}`;
const HOUR = 3_600_000, DAY = 24 * HOUR;
const TABLES = ["leadflow_jobs", "completed_jobs", "cleaner_jobs", "conversation_sessions", "openphone_call_recordings", "field_mgmt_calls", "confirmation_calls"];

async function job(phone: string | null, jobDate = "2026-12-12") {
  const [row] = await db.insert(leadflowJobs).values({ origin: "native", jobDate, customerName: "Ana Fictional", customerPhone: phone, bookingStatus: "confirmed",
    serviceName: "Standard Cleaning", bedrooms: 2, bathrooms: 3, jobTotalCents: 26910 } as any);
  return Number(row.insertId);
}
async function tableCounts() {
  const counts: Record<string, number> = {};
  for (const table of TABLES) counts[table] = Number(((await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``)) as any)[0][0].n);
  return counts;
}

run("schedule customer drawer profile: real local TiDB", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    (globalThis as any).__etaTestDb = db;
  });
  afterAll(async () => { await pool?.end(); });

  it("shows the old panel's information for this customer only: stats, VIP, usual team, last 3 jobs, AI memory, calls with grade and transcript, last messages", async () => {
    const { readScheduleClientProfile } = await import("./scheduleClientProfile");
    const ana = phone10(1), other = phone10(2);
    const jobId = await job(`(${ana.slice(0, 3)}) ${ana.slice(3, 6)}-${ana.slice(6)}`);
    // 11 completed cleanings, $2,673 lifetime → VIP.
    for (let i = 0; i < 11; i++) await db.insert(completedJobs).values({ batchId: 1, phone: `+1${ana}`, jobDate: `2026-11-${String(i + 1).padStart(2, "0")}`, lastBookingPrice: 243 } as any);
    await db.insert(completedJobs).values({ batchId: 1, phone: `+1${other}`, jobDate: "2026-11-01", lastBookingPrice: 9999 } as any);
    // Past jobs with teams; one on the job's own date and one in the future don't count as "last jobs".
    const past = [["2026-10-05", "Team Jessi (fictional)", "242.00", 5], ["2026-11-06", "Team Jessi (fictional)", "269.10", 4], ["2026-11-09", "Team Other (fictional)", "242.00", null], ["2026-09-01", "Team Jessi (fictional)", "200", null]] as const;
    for (const [jobDate, teamName, jobRevenue, customerRating] of past)
      await db.insert(cleanerJobs).values({ completedJobId: 1, cleanerProfileId: 1, cleanerName: "x", jobDate, teamName, jobRevenue, customerRating, customerPhone: `+1${ana}`, serviceType: "2 bedroom" } as any);
    await db.insert(cleanerJobs).values({ completedJobId: 1, cleanerProfileId: 1, cleanerName: "x", jobDate: "2026-12-12", teamName: "Today Team", customerPhone: ana } as any);
    await db.insert(cleanerJobs).values({ completedJobId: 1, cleanerProfileId: 1, cleanerName: "x", jobDate: "2026-11-30", teamName: "Stranger Team", customerPhone: `+1${other}` } as any);
    // Texts and AI memory.
    const now = Date.now();
    await db.insert(conversationSessions).values({ leadPhone: `+1${ana}`, csMemoryCache: JSON.stringify(["One-time customer", "Positive sentiment"]),
      messageHistory: JSON.stringify([{ role: "user", content: "12:30 is fine.", ts: now - 34 * DAY }, { role: "assistant", content: "Great!" }, { role: "user", content: "I am trying to reach a team member", ts: now - 31 * DAY }, { role: "user", content: "Try 7302", ts: now - 2 * DAY }, { role: "user", content: "never shown (4th)", ts: now - 40 * DAY }].sort((a: any, b: any) => (a.ts ?? 0) - (b.ts ?? 0))) } as any);
    await db.insert(conversationSessions).values({ leadPhone: `+1${other}`, messageHistory: JSON.stringify([{ role: "user", content: "someone else's text" }]) } as any);
    // Calls: OpenPhone (graded, JSON transcript), an AI confirmation call, a field call, and calls of another customer.
    await db.insert(openphoneCallRecordings).values({ sessionId: 1, openphoneCallId: `op-${seed}-1`, callerPhone: `+1${ana}`, recordingUrl: "x", direction: "outgoing",
      callStartedAt: new Date(now - 13 * HOUR), callDebrief: JSON.stringify({ grade: "D" }), transcript: JSON.stringify([{ content: "Hello? Hi, what is the code to access the place?" }, { content: "It should be 7302." }]) } as any);
    await db.insert(openphoneCallRecordings).values({ sessionId: 1, openphoneCallId: `op-${seed}-2`, callerPhone: `+1${ana}`, recordingUrl: "x", direction: "incoming", callStartedAt: new Date(now - DAY) } as any);
    await db.insert(openphoneCallRecordings).values({ sessionId: 1, openphoneCallId: `op-${seed}-3`, callerPhone: `+1${other}`, recordingUrl: "x", direction: "incoming", callStartedAt: new Date(now) } as any);
    await db.insert(confirmationCalls).values({ jobDate: "2026-12-12", calledPhone: `+1${ana}`, status: "completed", aiOutcome: "confirmed", transcript: "Yes, see you then.", firedAt: now - 3 * HOUR } as any);
    await db.insert(confirmationCalls).values({ jobDate: "2026-12-12", calledPhone: `+1${ana}`, status: "no_answer", firedAt: now - 4 * HOUR } as any); // nothing said: not shown
    await db.insert(fieldMgmtCalls).values({ cleanerJobId: 1, step: "exception_call", calledPhone: ana, outcome: "voicemail", summary: "Left a voicemail.", createdAt: new Date(now - 5 * HOUR) } as any);
    await db.insert(fieldMgmtCalls).values({ cleanerJobId: 1, step: "exception_call", calledPhone: `+1${other}`, outcome: "answered", summary: "someone else's call" } as any);

    const before = await tableCounts();
    const profile = await readScheduleClientProfile(db, jobId);
    expect(await tableCounts()).toEqual(before); // reads only

    expect(profile).toMatchObject({ jobId, isVip: true, history: { totalBookings: 11, lifetimeValue: 2673, avgPrice: 243, usualTeam: "Team Jessi (fictional)", aiMemoryBullets: ["One-time customer", "Positive sentiment"] } });
    expect(profile!.history!.lastJobs).toEqual([
      { jobDate: "2026-11-09", serviceType: "2 bedroom", price: 242, rating: null, teamName: "Team Other (fictional)" },
      { jobDate: "2026-11-06", serviceType: "2 bedroom", price: 269, rating: 4, teamName: "Team Jessi (fictional)" },
      { jobDate: "2026-10-05", serviceType: "2 bedroom", price: 242, rating: 5, teamName: "Team Jessi (fictional)" },
    ]);
    expect(profile!.history!.lastMessages.map(message => message.content)).toEqual(["Try 7302", "I am trying to reach a team member", "12:30 is fine."]);
    expect(profile!.openPhoneCalls).toMatchObject([
      { direction: "outgoing", grade: "D", transcript: "Hello? Hi, what is the code to access the place? It should be 7302." },
      { direction: "incoming", grade: null, transcript: null },
    ]);
    expect(profile!.recentCalls.map(call => [call.step, call.outcome, call.transcript ?? call.summary])).toEqual([
      ["confirmation_call", "confirmed", "Yes, see you then."],
      ["exception_call", "voicemail", "Left a voicemail."],
    ]);
    expect(JSON.stringify(profile)).not.toMatch(/someone else|Stranger Team|9999|Today Team/);
  });

  it("a new customer with no history, a job without a phone, and a job that doesn't exist", async () => {
    const { readScheduleClientProfile } = await import("./scheduleClientProfile");
    const fresh = await job(`+1${phone10(3)}`);
    expect(await readScheduleClientProfile(db, fresh)).toEqual({ jobId: fresh, isVip: false, history: null, recentCalls: [], openPhoneCalls: [] });
    const noPhone = await job(null);
    expect(await readScheduleClientProfile(db, noPhone)).toEqual({ jobId: noPhone, isVip: false, history: null, recentCalls: [], openPhoneCalls: [] });
    expect(await readScheduleClientProfile(db, 987654321)).toBeNull();
  });

  it("VIP follows the old panel's rule: 10+ cleanings or $2,000+ lifetime", async () => {
    const { isVipCustomer } = await import("./scheduleClientProfile");
    expect(isVipCustomer(null)).toBe(false);
    expect(isVipCustomer({ totalBookings: 9, lifetimeValue: 1999 })).toBe(false);
    expect(isVipCustomer({ totalBookings: 10, lifetimeValue: 0 })).toBe(true);
    expect(isVipCustomer({ totalBookings: 1, lifetimeValue: 2000 })).toBe(true);
  });
});
