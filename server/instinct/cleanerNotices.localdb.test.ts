// Cleaner texts: running late, days off / available, start times (owner-approved 2026-12-16), and the text-booking card check
// (option A), end to end on a REAL local throwaway TiDB with a FAKE text service (nothing is sent anywhere, no AI is called).
// Invented data only. Runs only when ETA_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const sent: Array<{ to: string; content: string }> = [];
let sendAnswer: () => { success: boolean; messageId?: string; error?: string } = () => ({ success: true, messageId: `MSG-${sent.length}` });
vi.mock("../db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__noticeTestDb }));
vi.mock("../openphone", () => ({ sleep: async () => {},
  sendSms: async (input: { to: string; content: string }) => { sent.push(input); return sendAnswer(); } }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: () => {} }));
vi.mock("../customerPortalService", () => ({ getOrCreateCustomerPortalMagicLink: async () => "https://example.test/home" }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
let seq = 0;
const NOW = Date.now();
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const TODAY = easternDate(NOW);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];
const insert = async (query: string, params: unknown[]) => Number(((await pool.query(query, params))[0] as any).insertId);

/** A text and Instinct's sent reply to it (as the reply pipeline saves them). */
async function textFrom(phone: string, inboundText: string, replyText: string, at = NOW - 60_000) {
  const n = ++seq, msgId = `IN-N-${NOW}-${n}`;
  const sessionId = await insert("INSERT INTO conversation_sessions (leadPhone, messageHistory) VALUES (?, '[]')", [phone]);
  const binding = { account: "openphone", sessionId, providerMessageId: msgId, fromPhone: phone, receivingPhoneNumberId: "PN-instinct",
    receivingPhoneNumber: "+13025559999", inboundText, createdAt: at, receivedAt: at, customerName: "Ana Example", historyHash: "a".repeat(64) };
  await pool.query(`INSERT INTO madison_sms_drafts (inboundOpenPhoneId, sessionId, fromPhone, status, capability, resolvedContext, originalMessage,
    generatedDraft, outboundOpenPhoneId, observations, suggestedActions, followUps, createdAt, updatedAt) VALUES (?, ?, ?, 'SENT', 'claude_customer_reply_v1', ?, ?, ?, ?, '[]', '[]', '[]', ?, ?)`,
    [msgId, sessionId, phone, JSON.stringify(binding), inboundText, replyText, `OUT-N-${n}`, new Date(at), new Date(at)]);
  return { sessionId, binding };
}
/** A cleaner whose team is on the schedule page, with one cleaning today (and its field-job row, as the team app has it). */
async function cleaner(opts: { fieldJob?: boolean; customerPhone?: string; scheduleTeam?: boolean } = {}) {
  const n = ++seq, l27Team = 9000 + n;
  const phone = `+1302556${String(1000 + n).padStart(4, "0")}`;
  const name = `Team Example ${n}`;
  const profileId = await insert("INSERT INTO cleaner_profiles (name, phone, launch27TeamId) VALUES (?, ?, ?)", [name, phone, l27Team]);
  const teamId = opts.scheduleTeam === false ? 0 : await insert("INSERT INTO scheduling_teams (name, launch27TeamId) VALUES (?, ?)", [name, l27Team]);
  const customerPhone = opts.customerPhone ?? `+1302556${String(5000 + n).padStart(4, "0")}`;
  const l27Booking = 70000 + n;
  const jobId = await insert(`INSERT INTO leadflow_jobs (origin, launch27BookingId, jobDate, teamId, serviceDateTime, customerName, customerPhone, jobAddress, bookingStatus)
    VALUES ('launch27_import', ?, ?, ?, ?, 'Fiona Fictional', ?, '12 Example Lane', 'assigned')`, [l27Booking, TODAY, l27Team, new Date(NOW + 30 * 60_000).toISOString(), customerPhone]);
  let fieldJobId: number | null = null;
  if (opts.fieldJob !== false) {
    fieldJobId = await insert(`INSERT INTO cleaner_jobs (completedJobId, bookingId, cleanerProfileId, cleanerName, jobDate, customerName, customerPhone)
      VALUES (0, ?, ?, ?, ?, 'Fiona Fictional', ?)`, [l27Booking, profileId, name, TODAY, customerPhone]);
  }
  const job = { jobKey: `leadflow:${jobId}`, time: "1:00 PM", customerName: "Fiona Fictional", status: "assigned" };
  return { phone, name, profileId, teamId, l27Team, jobId, job, fieldJobId, customerPhone };
}
/** A cleaning on the team's schedule: a LeadFlow visit (its schedule team on it) or a Launch27 import (its Launch27 team). */
const visit = (c: { teamId: number; l27Team: number }, jobDate: string, start: string, name = "Gina Invented", imported = false) => insert(`INSERT INTO leadflow_jobs
  (origin, bookingId, jobDate, teamId, serviceDateTime, customerName, customerPhone, bookingStatus) VALUES (?, ?, ?, ?, ?, ?, '+13025550111', 'assigned')`,
  [imported ? "launch27_import" : "native", imported ? null : 990000 + (++seq), jobDate, imported ? c.l27Team : c.teamId, new Date(`${jobDate}T${start}:00-05:00`).toISOString(), name]);
const tasksFor = async (sessionId: number) => (await rows("SELECT metadata, activeDedupKey FROM ops_chat_messages WHERE sessionId = ? AND quickAction = 'claude_customer_task'", [sessionId]))
  .map(row => ({ key: row.activeDedupKey, task: (typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata).task }));
const work = (binding: any, attached: any) => ({ binding, cleanerText: true, confirmAppointment: false, arrivedJobKey: null, staffTask: false, cleanerNotice: attached });
const notice = (c: Awaited<ReturnType<typeof cleaner>>, over: Record<string, unknown>) => ({ cleanerId: c.profileId, cleanerName: c.name, jobs: [c.job],
  notice: { runningLate: null, availability: [], evidenceQuote: "x", ...over } });

run("cleaner texts: running late and team availability (real local TiDB, fake texts)", { timeout: 30_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    (globalThis as any).__noticeTestDb = db;
    // Not in the exported schema (as in the other local tests that read the cleaner app's jobs).
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => {
    sent.length = 0; sendAnswer = () => ({ success: true, messageId: `MSG-${sent.length}` });
    if (!process.env.ETA_TEST_VERBOSE) { vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {}); }
  });

  it("running late → the team app's own running-late text to that customer (same wording), the field job updated, a green card; not sent twice", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const c = await cleaner();
    const t = await textFrom(c.phone, "Running 20 min late for Fiona", "Thanks for the heads up, we'll let Fiona know.");
    expect(await runInstinctHandledWork(db, work(t.binding, notice(c, { runningLate: { jobKey: c.job.jobKey, minutes: 20 }, evidenceQuote: "Running 20 min late" })) as any)).toBe("card");
    expect(sent).toEqual([{ to: c.customerPhone, content: "Hey Fiona — quick heads up, the team is running about 20 minutes behind.\n\nOpen My Home: https://example.test/home\n\n"
      + "Really appreciate your flexibility, and we do apologize for the delay. Look forward to seeing you soon. 🙏" }]);
    expect(await rows("SELECT jobStatus, delayMinutes FROM cleaner_jobs WHERE id = ?", [c.fieldJobId])).toEqual([{ jobStatus: "running_late", delayMinutes: 20 }]);
    const [card] = await tasksFor(t.sessionId);
    expect(card.task.title).toBe("Cleaner running late: customer texted");
    expect(card.task.items[0]).toMatchObject({ completedBy: { id: "leadflow-ai" }, title: expect.stringContaining("(the team app's usual running-late text, message ID MSG-1)") });
    // Another "running late" text 10 minutes later: the customer isn't texted again.
    const again = await textFrom(c.phone, "Still about 20 late", "Got it.");
    expect(await runInstinctHandledWork(db, work(again.binding, notice(c, { runningLate: { jobKey: c.job.jobKey, minutes: 20 } })) as any)).toBe("card");
    expect(sent).toHaveLength(1);
    expect((await tasksFor(again.sessionId))[0].task.items[0].title).toContain("already got the \"running late\" text");
  });

  it("running late but it can't be done (text fails, no field job, already arrived) → a staff task, or a card saying why nothing was sent", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const failing = await cleaner();
    sendAnswer = () => ({ success: false, error: "carrier rejected" });
    const t1 = await textFrom(failing.phone, "Running late 15", "Thanks!");
    expect(await runInstinctHandledWork(db, work(t1.binding, notice(failing, { runningLate: { jobKey: failing.job.jobKey, minutes: 15 } })) as any)).toBe("task");
    const [task] = await tasksFor(t1.sessionId);
    expect(task.task).toMatchObject({ title: "Cleaner running late: customer texted — needs staff", status: "unclaimed" });
    expect(task.task.items[0]).toMatchObject({ completedBy: null, title: expect.stringContaining("carrier rejected") });

    sendAnswer = () => ({ success: true, messageId: "MSG-OK" });
    const noField = await cleaner({ fieldJob: false });
    const t2 = await textFrom(noField.phone, "Running late 15", "Thanks!");
    expect(await runInstinctHandledWork(db, work(t2.binding, notice(noField, { runningLate: { jobKey: noField.job.jobKey, minutes: 15 } })) as any)).toBe("task");
    expect((await tasksFor(t2.sessionId))[0].task.items[0].title).toContain("isn't on today's field list. Text the customer that the team is running late.");

    const arrived = await cleaner();
    await pool.query("UPDATE cleaner_jobs SET jobStatus = 'arrived' WHERE id = ?", [arrived.fieldJobId]);
    const t3 = await textFrom(arrived.phone, "Running late 15", "Thanks!");
    expect(await runInstinctHandledWork(db, work(t3.binding, notice(arrived, { runningLate: { jobKey: arrived.job.jobKey, minutes: 15 } })) as any)).toBe("card");
    expect((await tasksFor(t3.sessionId))[0].task.items[0].title).toContain("already marked arrived");
    expect(sent.filter(message => message.to === noField.customerPhone || message.to === arrived.customerPhone)).toEqual([]);
  });

  it("days off with nothing booked → marked on the schedule (both marks), recorded and closed by LeadFlow AI, listed for the icon", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const { listTeamAvailabilityNotes } = await import("./cleanerNotices");
    const c = await cleaner();
    const fri = addDays(TODAY, 2), sat = addDays(TODAY, 3);
    const t = await textFrom(c.phone, "I'm off Friday and Saturday", "Thanks, got it — you're off those days.");
    expect(await runInstinctHandledWork(db, work(t.binding, notice(c, { evidenceQuote: "I'm off Friday and Saturday",
      availability: [{ kind: "off", from: fri, to: sat, startTime: null }] })) as any)).toBe("card");
    expect(await rows("SELECT date FROM team_day_unavailability WHERE teamId = ? ORDER BY date", [c.teamId])).toEqual([{ date: fri }, { date: sat }]);
    expect(await rows("SELECT date, isAvailable, note FROM team_day_override WHERE teamId = ? ORDER BY date", [c.teamId])).toEqual([
      { date: fri, isAvailable: 0, note: `Off — ${c.name} texted "I'm off Friday and Saturday"` }, { date: sat, isAvailable: 0, note: `Off — ${c.name} texted "I'm off Friday and Saturday"` }]);
    const [record] = await tasksFor(t.sessionId);
    expect(record.task).toMatchObject({ title: "Team availability from a cleaner's text", status: "done", owner: { id: "leadflow-ai" },
      completionNote: "Recorded by LeadFlow AI; nothing left for staff." });
    expect(record.task.items).toEqual([expect.objectContaining({ title: expect.stringMatching(new RegExp(`^Marked ${c.name} off on the schedule: `)), completedBy: expect.objectContaining({ id: "leadflow-ai" }) })]);
    const notes = await listTeamAvailabilityNotes(db, NOW);
    expect(notes.find(note => note.said === "I'm off Friday and Saturday")).toMatchObject({ needsStaff: false, items: [{ done: true }] });
    // Once per text.
    expect(await runInstinctHandledWork(db, work(t.binding, notice(c, { availability: [{ kind: "off", from: fri, to: sat, startTime: null }] })) as any)).toBe("card");
    expect(await tasksFor(t.sessionId)).toHaveLength(1);
    // "Available again" clears the day-off mark and notes it.
    const back = await textFrom(c.phone, "Actually I can work Saturday", "Great, you're back on for Saturday.");
    expect(await runInstinctHandledWork(db, work(back.binding, notice(c, { evidenceQuote: "I can work Saturday",
      availability: [{ kind: "available", from: sat, to: sat, startTime: null }] })) as any)).toBe("card");
    expect(await rows("SELECT date FROM team_day_unavailability WHERE teamId = ?", [c.teamId])).toEqual([{ date: fri }]);
    expect(await rows("SELECT isAvailable FROM team_day_override WHERE teamId = ? AND date = ?", [c.teamId, sat])).toEqual([{ isAvailable: 1 }]);
    expect(sent).toEqual([]);
  });

  it("days off with cleanings booked → still marked, and an open staff task lists the cleanings to move", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const { listTeamAvailabilityNotes } = await import("./cleanerNotices");
    const c = await cleaner();
    const day = addDays(TODAY, 4);
    await visit(c, day, "09:00", "Gina Invented");
    await visit(c, day, "13:00", "Hal Madeup", true);
    const t = await textFrom(c.phone, "Can't work next Sunday", "Thanks — I've let the office know.");
    expect(await runInstinctHandledWork(db, work(t.binding, notice(c, { evidenceQuote: "Can't work next Sunday",
      availability: [{ kind: "off", from: day, to: day, startTime: null }] })) as any)).toBe("task");
    const [task] = await tasksFor(t.sessionId);
    expect(task.task).toMatchObject({ title: "Team availability from a cleaner's text — needs staff", status: "unclaimed" });
    expect(task.task.items[1]).toMatchObject({ completedBy: null,
      title: expect.stringMatching(/already has 2 cleanings on that day: .*9:00 AM Gina Invented; .*1:00 PM Hal Madeup\. Move them to another team\./) });
    expect((await listTeamAvailabilityNotes(db, NOW)).find(note => note.said === "Can't work next Sunday")?.needsStaff).toBe(true);
    expect(await rows("SELECT COUNT(*) AS n FROM team_day_unavailability WHERE teamId = ? AND date = ?", [c.teamId, day])).toEqual([{ n: 1 }]);
  });

  it("start times: for some days (that day's limit) or from now on (the team's own earliest start); earlier cleanings are listed", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const c = await cleaner();
    const d1 = addDays(TODAY, 1), d2 = addDays(TODAY, 2);
    await visit(c, d2, "08:30", "Ivy Pretend", true);
    const t = await textFrom(c.phone, "Thu and Fri I can only start at 10", "Got it.");
    expect(await runInstinctHandledWork(db, work(t.binding, notice(c, { evidenceQuote: "I can only start at 10",
      availability: [{ kind: "start_time", from: d1, to: d2, startTime: "10:00" }] })) as any)).toBe("task");
    expect(await rows("SELECT date, earliestStartTime FROM team_day_config WHERE teamId = ? ORDER BY date", [c.teamId]))
      .toEqual([{ date: d1, earliestStartTime: "10:00" }, { date: d2, earliestStartTime: "10:00" }]);
    expect((await tasksFor(t.sessionId))[0].task.items[1].title).toMatch(/already has 1 cleaning before 10:00 AM: .*8:30 AM Ivy Pretend\. Move it or check with the team\./);

    const later = await textFrom(c.phone, "From now on I start at 9:30", "Got it.");
    expect(await runInstinctHandledWork(db, work(later.binding, notice(c, { evidenceQuote: "From now on I start at 9:30",
      availability: [{ kind: "start_time", from: TODAY, to: null, startTime: "09:30" }] })) as any)).toBe("task");
    expect(await rows("SELECT earliestStartTime FROM scheduling_teams WHERE id = ?", [c.teamId])).toEqual([{ earliestStartTime: "09:30" }]);
    expect((await tasksFor(later.sessionId))[0].task.items[1].title).toContain("before 9:30 AM in the next two weeks");
  });

  it("the cleaner's team isn't on the schedule page → nothing written, a staff task says what to record", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const c = await cleaner({ scheduleTeam: false });
    const day = addDays(TODAY, 2);
    const t = await textFrom(c.phone, "I'm off Friday", "Thanks!");
    expect(await runInstinctHandledWork(db, work(t.binding, notice(c, { evidenceQuote: "I'm off Friday", availability: [{ kind: "off", from: day, to: day, startTime: null }] })) as any)).toBe("task");
    expect((await tasksFor(t.sessionId))[0].task.items).toEqual([expect.objectContaining({ completedBy: null, title: expect.stringContaining("their team couldn't be found on the schedule") })]);
  });

  it("what Instinct sees: the cleaner's jobs plus what LeadFlow will do; a failed or empty read leaves it exactly as before", async () => {
    const { readCleanerTodayForInstinct, readCleanerTodayWithNotice } = await import("./instinctHandledWork");
    const { cleanerNoticeOf } = await import("./cleanerNotices");
    const c = await cleaner();
    const before = await readCleanerTodayForInstinct(db, c.phone);
    const read = vi.fn(async (input: any) => ({ runningLate: { jobKey: input.jobs[0].jobKey, minutes: 15 }, availability: [], evidenceQuote: "15 late" }));
    const seen = await readCleanerTodayWithNotice(db, c.phone, "15 late", { readNotice: read });
    expect(read.mock.calls[0][0]).toMatchObject({ inboundText: "15 late", cleanerName: c.name, jobs: [expect.objectContaining({ jobKey: c.job.jobKey, customerName: "Fiona Fictional" })] });
    expect(seen).toEqual({ ...before, leadflowWillDo: [expect.stringContaining("running about 15 minutes behind")] });
    expect(cleanerNoticeOf(seen)).toMatchObject({ cleanerId: c.profileId, notice: { runningLate: { minutes: 15 } } });
    for (const readNotice of [async () => null, async () => { throw new Error("AI down"); }]) {
      const plain = await readCleanerTodayWithNotice(db, c.phone, "hello", { readNotice });
      expect(plain).toEqual(before);
      expect(cleanerNoticeOf(plain)).toBeNull();
    }
    expect(await readCleanerTodayWithNotice(db, "+13025550000", "15 late", { readNotice: read })).toBeNull();
  });

  it("an ordinary cleaner question (no notice) is unchanged: the green 'Answered a cleaner's question' card", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const c = await cleaner();
    const t = await textFrom(c.phone, "What's the address?", "12 Example Lane.");
    expect(await runInstinctHandledWork(db, work(t.binding, null) as any)).toBe("card");
    expect((await tasksFor(t.sessionId))[0].task.title).toBe("Answered a cleaner's question");
  });
});

run("text bookings: no card 3 hours after booking (real local TiDB)", { timeout: 30_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    (globalThis as any).__noticeTestDb = db;
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { if (!process.env.ETA_TEST_VERBOSE) vi.spyOn(console, "log").mockImplementation(() => {}); });

  async function booking(opts: { agoMs: number; daysAhead: number; paymentStatus?: string; status?: string; agent?: string; receipt?: boolean }) {
    const n = ++seq, phone = `+1302557${String(1000 + n).padStart(4, "0")}`;
    const created = NOW - opts.agoMs;
    const date = easternDate(created + opts.daysAhead * 86_400_000);
    const id = await insert(`INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, status, paymentStatus, bookedByAgentName, customerName,
      customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime,
      requestedTimeZone, requestedStartAt, pricingVersion, firstCleaningTotalCents, priceSnapshot, createdAt, updatedAt)
      VALUES (?, ?, ?, 'internal', ?, ?, ?, 'Jo Invented', ?, '', 'standard', 'Standard Cleaning', 2, 1, '[]', '[]', '1 Example St', ?, '10:00', 'America/New_York', 0, 'v1', 15000, '{}', ?, ?)`,
      [`MB-T${n}`, `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`, "c".repeat(64), opts.status ?? "needs_attention", opts.paymentStatus ?? "link_sent",
        opts.agent ?? "Instinct · AI SMS", phone, date, new Date(created), new Date(created)]);
    const t = opts.receipt === false ? null : await textFrom(phone, "Yes book me", "You're booked! Add your card here: https://example.test/pay", created - 60_000);
    return { id, number: `MB-T${n}`, date, sessionId: t?.sessionId ?? null };
  }

  it("one task per later text booking still without a card after 3 hours; none for today/tomorrow, paid, cancelled, too new, too old, call bookings", async () => {
    const { runTextBookingCardChecks, TEXT_BOOKING_NO_CARD_TITLE } = await import("./textBookingCardCheck");
    const due = await booking({ agoMs: 4 * 3_600_000, daysAhead: 5 });
    const skipped = [
      await booking({ agoMs: 4 * 3_600_000, daysAhead: 1 }), // tomorrow: got its task when booked
      await booking({ agoMs: 4 * 3_600_000, daysAhead: 5, paymentStatus: "card_on_file" }),
      await booking({ agoMs: 4 * 3_600_000, daysAhead: 5, status: "cancelled" }),
      await booking({ agoMs: 2 * 3_600_000, daysAhead: 5 }), // not 3 hours yet
      await booking({ agoMs: 30 * 3_600_000, daysAhead: 5 }), // over a day old: left alone
      await booking({ agoMs: 4 * 3_600_000, daysAhead: 5, agent: "Jane (office)" }),
    ];
    const noText = await booking({ agoMs: 4 * 3_600_000, daysAhead: 5, receipt: false });
    const result = await runTextBookingCardChecks(db, NOW);
    expect(result.tasks).toBeGreaterThanOrEqual(1);
    const [task] = await tasksFor(due.sessionId!);
    expect(task.key).toBe(`text-booking-card:v1:booking:${due.id}`);
    expect(task.task).toMatchObject({ title: TEXT_BOOKING_NO_CARD_TITLE, status: "unclaimed", sourceText: "Yes book me" });
    expect(task.task.items[0].title).toMatch(new RegExp(`^Booked by text for .+, booking ${due.number}, but no card was added 3 hours later\\. Check with the customer\\.$`));
    for (const other of skipped) expect(await tasksFor(other.sessionId!)).toEqual([]);
    expect(await rows("SELECT id FROM ops_chat_messages WHERE activeDedupKey = ?", [`text-booking-card:v1:booking:${noText.id}`])).toEqual([]);
    // The next 2-minute check doesn't add it again.
    await runTextBookingCardChecks(db, NOW + 120_000);
    expect(await tasksFor(due.sessionId!)).toHaveLength(1);
  });
});
