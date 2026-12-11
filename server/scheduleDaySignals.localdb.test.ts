// Smart schedule cards (owner-approved 2026-12-11): the day's facts behind each card's tags, on a REAL local throwaway
// TiDB with invented data. Reads only: nothing is written, sent or called. Skipped unless ETA_TEST_DB is local.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { bookingPaymentProfiles, bookings, cleanerJobs, completedJobs, confirmationCalls, conversationSessions, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";
import { cardSmarts } from "../shared/scheduleCardSignals";

vi.mock("./db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__etaTestDb }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const seed = Date.now() % 100000;
let n = 0;
const tag = String(seed).replace(/\d/g, d => "abcdefghij"[Number(d)]);   // team names are written in letters, like the real ones
const phone10 = () => `202556${String((seed + ++n) % 10000).padStart(4, "0")}`;
const DAY = 86_400_000;
const DATE = `2031-0${(seed % 9) + 1}-15`;                          // a day of its own, so other tests' jobs never mix in
const NOW = Date.parse(`${DATE}T15:00:00Z`);
const ago = (days: number) => NOW - days * DAY;
const dayBefore = (days: number) => new Date(Date.parse(`${DATE}T12:00:00Z`) - days * DAY).toISOString().slice(0, 10);
const TABLES = ["leadflow_jobs", "bookings", "booking_payment_profiles", "completed_jobs", "cleaner_jobs", "conversation_sessions", "confirmation_calls", "ops_chat_messages", "team_quality_incidents", "scheduling_teams", "app_settings"];

async function team(name: string, isArchived = 0) {
  const [row] = await db.insert(schedulingTeams).values({ name, isArchived } as any);
  return Number(row.insertId);
}
async function job(phone: string | null, extra: Record<string, unknown> = {}) {
  const [row] = await db.insert(leadflowJobs).values({ origin: "native", jobDate: DATE, customerName: "Fictional Customer", customerPhone: phone, bookingStatus: "assigned",
    serviceName: "Standard Cleaning", bedrooms: 2, bathrooms: 1, jobTotalCents: 20000, ...extra } as any);
  return Number(row.insertId);
}
async function booking(phone: string, extra: Record<string, unknown> = {}) {
  const now = new Date(NOW), k = ++n;
  const [row] = await db.insert(bookings).values({ publicBookingNumber: `B-SIG${seed}${k}`, idempotencyKey: `00000000-0000-4000-8000-${String(seed).padStart(6, "0")}${String(k).padStart(6, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: "Fictional Customer", customerPhone: `+1${phone}`, customerEmail: "fictional@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${k} Example St`, requestedLocalDate: DATE, requestedLocalTime: "10:00",
    requestedTimeZone: "America/New_York", requestedStartAt: NOW, recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000,
    futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: now, updatedAt: now, ...extra } as any);
  return Number(row.insertId);
}
async function complaint(phone: string, values: Record<string, unknown>) {
  const at = Number(values.reportedAtMs);
  await pool.query(`INSERT INTO team_quality_incidents (primaryId, sourceKey, channel, detector, reportedAtMs, weekStart, customerPhone, evidenceQuote, category, severity,
    teamId, attribution, status, recleanStatus, refundStatus, processingStatus, processingAttempts, createdAtMs, updatedAtMs)
    VALUES (?, ?, 'sms', 'claude_sms', ?, '2031-01-01', ?, ?, ?, 'medium', ?, ?, ?, 'none', 'none', 'ok', 0, ?, ?)`,
    [values.primaryId ?? null, `sig-${seed}-${++n}`, at, phone, values.quote ?? null, values.category ?? "cleaning_quality", values.teamId ?? null,
      values.teamId ? "auto" : "unattributed", values.status ?? "open", at, at]);
}
async function staffChange(bookingId: number, at: number, kind: "moved" | "cancel" | "price") {
  const record = { version: 1, kind: "booking_change", bookingId, source: kind === "cancel" ? "day_board_cancel" : "day_board", actor: { type: "staff", id: "1", name: "Jane Office (fictional)" },
    at, scope: "visit", jobId: null, appointment: null,
    changes: kind === "price" ? [{ field: "jobTotalCents", label: "Price", before: 1, after: 2 }] : [],
    visits: { moved: kind === "moved" ? [{ jobId: 1, from: { date: "2031-01-01", time: "10:00" }, to: { date: "2031-01-02", time: "10:00" } }] : [], added: [], removed: [] } };
  await db.insert(opsChatMessages).values({ channel: "booking_activity", quickAction: "booking_change", authorName: "Jane", body: "change", metadata: JSON.stringify(record) } as any);
}
async function officeNote(bookingId: number, text: string, at: number) {
  const record = { version: 1, kind: "office_note", bookingId, jobId: null, jobDate: null, text, by: { id: "1", name: "Jane Office (fictional)" }, at };
  await db.insert(opsChatMessages).values({ channel: "booking_notes", quickAction: "booking_note", authorName: "Jane", body: text, metadata: JSON.stringify(record) } as any);
}
async function tableCounts() {
  const counts: Record<string, number> = {};
  for (const table of TABLES) counts[table] = Number(((await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``)) as any)[0][0].n);
  return counts;
}

run("smart schedule cards: the day's facts on a real local TiDB", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, multipleStatements: true });
    db = drizzle(pool);
    (globalThis as any).__etaTestDb = db;
    await pool.query(readFileSync(new URL("./versioned-migrations/0083_create_team_quality_incidents.sql", import.meta.url), "utf8"));
  });
  afterAll(async () => { await pool?.end(); });

  it("finds each tag's facts for the right customer only, never counts dismissed or old complaints, and writes nothing", async () => {
    const { readScheduleDaySignals } = await import("./scheduleDaySignals");
    const rosa = await team(`Team Rosa${tag}`), ivy = await team(`Team Ivy${tag}`);
    await team(`Team Zelda${tag}`, 1);                                              // archived: never a team request
    const [a, b, c, d, e, f, g, p, i, other] = Array.from({ length: 10 }, phone10);

    // A: complaint 12 days ago about Team Rosa; a follow-up message, a dismissed one, a bare signal and a 120-day-old one don't count.
    const jobA = await job(`(${a.slice(0, 3)}) ${a.slice(3, 6)}-${a.slice(6)}`);
    await complaint(`+1${a}`, { reportedAtMs: ago(12), teamId: rosa, quote: "Baseboards were skipped" });
    await complaint(`+1${a}`, { reportedAtMs: ago(11), teamId: rosa, primaryId: 1 });
    await complaint(`+1${a}`, { reportedAtMs: ago(5), status: "dismissed" });
    await complaint(`+1${a}`, { reportedAtMs: ago(3), category: "unclassified" });
    await complaint(`+1${a}`, { reportedAtMs: ago(120) });
    await complaint(`+1${other}`, { reportedAtMs: ago(1), quote: "someone else's complaint" });

    // B: VIP (11 cleanings), last visit 5 days ago, last rated visit 2★ by Team Ivy, AI memory.
    const jobB = await job(`+1${b}`);
    for (let k = 0; k < 11; k++) await db.insert(completedJobs).values({ batchId: 1, phone: `+1${b}`, jobDate: dayBefore(30 + k), lastBookingPrice: 150 } as any);
    for (const [days, teamName, rating] of [[5, `Team Ivy${tag}`, null], [20, `Team Ivy${tag}`, 2], [40, `Team Ivy${tag}`, 5], [400, `Team Rosa${tag}`, 1]] as const)
      await db.insert(cleanerJobs).values({ completedJobId: 1, cleanerProfileId: 1, cleanerName: "x", jobDate: dayBefore(days), teamName, customerRating: rating, customerPhone: b } as any);
    await db.insert(cleanerJobs).values({ completedJobId: 1, cleanerProfileId: 1, cleanerName: "x", jobDate: dayBefore(2), teamName: "Stranger", customerRating: 1, customerPhone: other } as any);
    await db.insert(conversationSessions).values({ leadPhone: `+1${b}`, messageHistory: "[]", csMemoryCache: JSON.stringify(["Two dogs", "Prefers unscented", "Works from home", "4th bullet"]) } as any);

    // C: LeadFlow booking paying by card, no card saved; 3 moves in 30 days (+1 old move, a cancel and a price change that don't count);
    //    the office note asks for Team Ivy.
    const bookingC = await booking(c);
    const jobC = await job(`+1${c}`, { bookingId: bookingC });
    for (const days of [2, 9, 20]) await staffChange(bookingC, ago(days), "moved");
    await staffChange(bookingC, ago(45), "moved");
    await staffChange(bookingC, ago(3), "cancel");
    await staffChange(bookingC, ago(3), "price");
    await officeNote(bookingC, "Gate code 4411", ago(30));
    await officeNote(bookingC, `Customer called: wants Team Ivy${tag} from now on`, ago(4));

    // D: still billed through Launch27 → no "No card". P: card saved → no tag. I: pays by check → no tag.
    const jobD = await job(`+1${d}`, { bookingId: await booking(d, { source: "launch27_migration" }) });
    const bookingP = await booking(p);
    const now = new Date(NOW);
    await db.insert(bookingPaymentProfiles).values({ bookingId: bookingP, funnelRecordId: 1, paymentStatus: "card_on_file", stripePaymentMethodId: "pm_fictional", cardLast4: "4242", createdAt: now, updatedAt: now } as any);
    const jobP = await job(`+1${p}`, { bookingId: bookingP });
    const jobI = await job(`+1${i}`, { bookingId: await booking(i, { paymentMethod: "invoice", companyNotes: `Please don't send Team Rosa${tag} again` }) });

    // Confirmation calls: E no answer; F confirmed by AI but staff set "cancel"; G confirmed.
    const jobE = await job(`+1${e}`), jobF = await job(`+1${f}`), jobG = await job(`+1${g}`);
    const call = (leadflowJobId: number, values: Record<string, unknown>) => db.insert(confirmationCalls).values({ leadflowJobId, jobDate: DATE, calledPhone: "+10000000000", status: "completed", ...values } as any);
    await call(jobE, { status: "no_answer", aiOutcome: "no_answer" });
    await call(jobF, { aiOutcome: "confirmed", manualOutcome: "cancel" });
    await call(jobG, { aiOutcome: "confirmed" });

    // Not on the schedule and no phone.
    const cancelled = await job(`+1${a}`, { bookingStatus: "cancelled" });
    const noPhone = await job(null, { customerNotes: `Please send Team Rosa${tag}` });

    const before = await tableCounts();
    const started = Date.now();
    const signals = await readScheduleDaySignals(db, DATE, NOW);
    const elapsed = Date.now() - started;
    expect(await tableCounts()).toEqual(before);                                     // reads only
    const by = new Map(signals.map(row => [row.jobId, row]));
    expect(by.has(cancelled)).toBe(false);

    expect(by.get(jobA)).toMatchObject({ complaintsIn90Days: 1, complaint: { daysAgo: 12, teamId: rosa, teamName: `Team Rosa${tag}`, teamAttributable: true, category: "cleaning_quality", quote: "Baseboards were skipped" }, isVip: false });
    expect(by.get(jobB)).toMatchObject({ isVip: true, usualTeam: `Team Ivy${tag}`, memory: ["Two dogs", "Prefers unscented", "Works from home"],
      lastVisit: { date: dayBefore(5), teamName: `Team Ivy${tag}`, rating: null }, lastRated: { date: dayBefore(20), rating: 2 }, complaint: null });
    expect(by.get(jobC)).toMatchObject({ reschedulesIn30Days: 3, cardMissing: true, teamRequest: { kind: "want", teamId: ivy, source: "office" } });
    expect(by.get(jobD)!.cardMissing).toBe(false);
    expect(by.get(jobP)!.cardMissing).toBe(false);
    expect(by.get(jobI)).toMatchObject({ cardMissing: false, teamRequest: { kind: "avoid", teamId: rosa, source: "general" } });
    expect(by.get(jobE)!.confirmationProblem).toBe("no_answer");
    expect(by.get(jobF)!.confirmationProblem).toBe("cancel");
    expect(by.get(jobG)!.confirmationProblem).toBeNull();
    expect(by.get(noPhone)).toMatchObject({ complaint: null, isVip: false, memory: [], lastVisit: null, teamRequest: { kind: "want", teamId: rosa, source: "appointment" } });
    // Nothing from the other customer leaks into anyone's card.
    expect(JSON.stringify(signals)).not.toContain("someone else");
    expect(signals.some(row => row.lastVisit?.teamName === "Stranger")).toBe(false);

    // The page's rules turn those facts into tags.
    const smartA = cardSmarts({ assignedTeamId: rosa, assignedTeamName: `Team Rosa${tag}`, driveTimeSecs: 600, isNewClient: false }, by.get(jobA));
    expect(smartA.health).toBe("red");
    expect(smartA.tags.map(tag => tag.label)).toEqual(["Complaint · 12d ago", "Same team as complaint"]);
    const smartC = cardSmarts({ assignedTeamId: rosa, assignedTeamName: `Team Rosa${tag}`, driveTimeSecs: 2400, isNewClient: false }, by.get(jobC));
    expect(smartC.tags.map(tag => tag.label)).toEqual(["Rescheduled 3× in 30d", `Asked for Team Ivy${tag}`, "No card", "40 min drive"]);
    if (process.env.ETA_TEST_VERBOSE) console.log(`day lookup for ${signals.length} jobs: ${elapsed} ms`);
  });

  it("an empty day returns nothing without other lookups", async () => {
    const { readScheduleDaySignals } = await import("./scheduleDaySignals");
    expect(await readScheduleDaySignals(db, "2039-02-03", NOW)).toEqual([]);
  });

  it("stays quick with a full day: 160 jobs with history", async () => {
    const { readScheduleDaySignals } = await import("./scheduleDaySignals");
    const day = `2032-0${(seed % 9) + 1}-20`;
    for (let k = 0; k < 160; k++) {
      const phone = phone10();
      const bookingId = k % 2 ? await booking(phone) : null;
      await db.insert(leadflowJobs).values({ origin: "native", jobDate: day, customerName: `Busy ${k}`, customerPhone: `+1${phone}`, bookingStatus: "assigned", bookingId } as any);
      for (let v = 0; v < 6; v++) await db.insert(cleanerJobs).values({ completedJobId: 1, cleanerProfileId: 1, cleanerName: "x", jobDate: dayBefore(14 * (v + 1)), teamName: "Team Busy", customerRating: 5, customerPhone: phone } as any);
      if (bookingId) await staffChange(bookingId, NOW - 3 * DAY, "moved");
    }
    const started = Date.now();
    const signals = await readScheduleDaySignals(db, day, NOW);
    const elapsed = Date.now() - started;
    console.log(`full-day lookup: ${signals.length} jobs in ${elapsed} ms`);
    expect(signals).toHaveLength(160);
    expect(signals.filter(row => row.reschedulesIn30Days === 1)).toHaveLength(80);
    expect(elapsed).toBeLessThan(5_000);
  });
});
