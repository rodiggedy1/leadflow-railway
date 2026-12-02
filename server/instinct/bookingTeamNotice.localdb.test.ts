// Team notice for approved cleaning instructions (owner-approved 2026-11-29) against a REAL local throwaway TiDB, with
// the real booking-change steps and a FAKE text service (nothing is sent anywhere). Invented data only.
// Runs only when BOOKING_ACTIONS_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, schedulingTeams } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { TEAM_TEXT_NOT_TODAY_NOTE, teamNoticeDraft } from "../../shared/claudeBookingActions";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "../leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import * as actions from "./claudeBookingActions";
import { sendTeamNotice, type TeamNoticeDeps } from "./bookingTeamNotice";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: actions.BookingActionDb;
const ana = { id: "11", name: "Ana" };
let seq = 0, teamEs = 0, teamEn = 0, teamNoPhone = 0, teamNoProfile = 0, phoneSeq = 700;
const newPhone = () => `+1302555${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const INSTRUCTIONS = "Please use the side door; the front lock is broken.";
const SPANISH = "Por favor usen la puerta lateral; la cerradura de la puerta principal está rota.";

/** A fake text service: records every text; answers as told. */
function fakeTexts(answer: () => Promise<{ success: boolean; messageId?: string; error?: string }>) {
  const sent: Array<{ to: string; content: string }> = [];
  const deps: TeamNoticeDeps = {
    sendSms: async input => { sent.push(input); return answer(); },
    cleanerJobLink: async (profileId, jobId) => `https://portal.example.invalid/cleaner?token=t${profileId}&job=leadflow%3A${jobId}`,
  };
  return { sent, deps };
}
/** A weekly series whose next appointment is `nextIn` days from today (default: today — team texts go out only for a
 * same-day cleaning, owner 2026-12-02). */
async function series(phone: string, teamId: number, teamName: string, nextIn = 0) {
  const n = ++seq, first = addDays(today(), nextIn - 14), now = new Date();
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-TN${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "captured",
    customerName: "Fiona Fictional", customerPhone: phone, customerEmail: "fiona@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "1 Test St", companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: "10:00",
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId, teamName, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, "10:00"),
    customerName: "Fiona Fictional", customerPhone: phone, customerEmail: "fiona@example.invalid", jobAddress: "1 Test St", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName, teamId,
    customerNotes: "Gate code on file", jobTotalCents: 18000, ...extra } as any))[0] as any).insertId);
  await visit(first, { bookingStatus: "completed", nextOccurrenceCreatedAt: now });
  await visit(addDays(first, 7), { bookingStatus: "completed", nextOccurrenceCreatedAt: now });
  const next = await visit(addDays(today(), nextIn));
  return { b, next, nextDate: addDays(today(), nextIn) };
}
async function task(phone: string, proposal: unknown) {
  const persistence = createClaudeCustomerTaskPersistence(), inbound = `Hi! ${INSTRUCTIONS} Thanks`;
  const items = [{ title: "Instructions", evidenceQuote: inbound }];
  return db.transaction(async tx => {
    const n = ++seq;
    const id = await persistence.createTask(tx, { sessionId: 5100 + n, customerName: "Fiona Fictional", customerPhone: phone, sourceMessageId: `TN-${Date.now()}-${n}`,
      sourceText: inbound, receivedAt: Date.now(), receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll pass that on.", task: { title: "Instructions", items, bookingAction: proposal } }, `tn-task:${Date.now()}:${n}`);
    await actions.attachProposedBookingAction(tx, { id: id!, items: items.map((item, index) => ({ id: `item-${index + 1}`, evidenceQuote: item.evidenceQuote })) }, proposal, inbound);
    return id!;
  });
}
const proposal = (visitDate: string, translations: unknown = { es: SPANISH, pt: "Por favor usem a porta lateral; a fechadura da frente está quebrada." }) =>
  ({ type: "update_instructions", visitDate, newDate: null, newTime: null, evidenceQuote: INSTRUCTIONS, scope: "visit", instructions: INSTRUCTIONS, teamTranslations: translations });
/** What the card sends on Approve: the team and the exact message it shows (built from the saved change and LeadFlow's check). */
async function cardApproval(id: number) {
  const view = (await actions.getBookingActionView(db, id))!;
  const recipient = view.assessment!.teamRecipient, visit = view.assessment!.visit!;
  const notice = !recipient || recipient.problem ? { cleanerProfileId: null, text: null }
    : { cleanerProfileId: recipient.cleanerProfileId, text: teamNoticeDraft({ request: view.record.request, language: recipient.language, customerName: "Fiona Fictional", date: visit.date, time: visit.time }).text };
  return { view, notice, jobId: visit.jobId, revision: view.record.revision };
}
/** Approve → verify → text the team: the same steps, in the same order, as the router. */
async function approve(id: number, deps: TeamNoticeDeps, override?: { cleanerProfileId: number | null; text: string | null }) {
  const { notice, jobId, revision } = await cardApproval(id);
  await actions.executeBookingAction(db, id, { revision, jobId, availabilityConfirmed: true, teamNotice: override ?? notice }, ana);
  const verified = await actions.verifyBookingAction(db, id, ana, { env: { DATABASE_URL: url } });
  expect(verified.status).toBe("verified");
  return sendTeamNotice(db, id, "auto", ana, deps);
}
const record = async (id: number) => (await actions.getBookingActionView(db, id))!.record;
const customerMessages = async () => Number(((await pool.query("SELECT COUNT(*) AS n FROM leadflow_booking_messages")) as any)[0][0].n);

run("Team notice for approved instructions on a real local TiDB (fake text service)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    db = drizzle(pool) as unknown as actions.BookingActionDb;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "scheduling_teams", "cleaner_profiles",
      "leadflow_booking_messages", "cleaner_portal_job_progress"]) await pool.query(`DELETE FROM \`${table}\``);
    // Linked as in production: each scheduling team carries its Launch27 team ID; the team's cleaner profile is keyed by that ID.
    const team = async (name: string, launch27TeamId: number) => Number(((await db.insert(schedulingTeams).values({ name, launch27TeamId } as any))[0] as any).insertId);
    teamEs = await team("Equipo Uno (Fictional)", 880701); teamEn = await team("Team Two (Fictional)", 880702); teamNoPhone = await team("Team Three (Fictional)", 880703); teamNoProfile = await team("Team Four (Fictional)", 880704);
    await db.insert(cleanerProfiles).values([
      { name: "Equipo Uno (Fictional)", phone: "+13025550901", language: "es", isActive: 1, launch27TeamId: 880701 },
      { name: "Team Two (Fictional)", phone: "+13025550902", language: "en", isActive: 1, launch27TeamId: 880702 },
      { name: "Team Three (Fictional)", phone: null, language: "pt", isActive: 1, launch27TeamId: 880703 },
    ] as any);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("prepared from Claude's proposal in the team's language; on approval: saved, verified, texted once with the portal link; never to the customer", async () => {
    const phone = newPhone(), s = await series(phone, teamEs, "Equipo Uno (Fictional)");
    const id = await task(phone, proposal(s.nextDate));
    const { view, notice } = await cardApproval(id);
    expect(view.record.request.teamTranslations).toMatchObject({ source: INSTRUCTIONS, es: SPANISH });
    expect(view.assessment).toMatchObject({ executable: true, teamRecipient: { teamName: "Equipo Uno (Fictional)", language: "es", phoneLast4: "0901", problem: null } });
    expect(JSON.stringify(view)).not.toContain("+13025550901"); // only the last 4 digits leave the server
    expect(notice.text).toMatch(new RegExp(`^Maids in Black: nuevas instrucciones de Fiona para el \\S+ \\d+ \\S+ a las 10:00 AM: ${SPANISH.replace(/[.;]/g, "\\$&")}$`));
    const texts = fakeTexts(async () => ({ success: true, messageId: "MSG-1" }));
    const done = await approve(id, texts.deps);
    expect(done.teamNotice).toMatchObject({ status: "sent", messageId: "MSG-1", linkIncluded: true, attempts: 1, language: "es", phoneLast4: "0901" });
    expect(texts.sent).toEqual([{ to: "+13025550901", content: `${notice.text}\nDetalles: https://portal.example.invalid/cleaner?token=t${notice.cleanerProfileId}&job=leadflow%3A${s.next}` }]);
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, s.next)))[0].customerNotes).toBe(`Gate code on file\n${INSTRUCTIONS}`); // saved in English
    // A repeated automatic send, a retry and a refresh change nothing: one text.
    await sendTeamNotice(db, id, "auto", ana, texts.deps);
    await expect(sendTeamNotice(db, id, "retry", ana, texts.deps)).rejects.toThrow(/already sent/);
    expect(texts.sent).toHaveLength(1);
    expect(await customerMessages()).toBe(0); // never written to the customer-visible booking messages
    const persistence = createClaudeCustomerTaskPersistence();
    expect((await db.transaction(async tx => persistence.parseTask(await persistence.taskRow(tx, id)))).status).not.toBe("done"); // Mark done stays manual
  });

  it("the team and the exact message are checked again at approval: a changed team or message changes nothing", async () => {
    const phone = newPhone(), s = await series(phone, teamEs, "Equipo Uno (Fictional)");
    const id = await task(phone, proposal(s.nextDate));
    const { notice, jobId, revision } = await cardApproval(id);
    await expect(actions.executeBookingAction(db, id, { revision, jobId, availabilityConfirmed: true, teamNotice: { ...notice, text: `${notice.text} (old)` } }, ana)).rejects.toThrow(/team message changed/);
    await expect(actions.executeBookingAction(db, id, { revision, jobId, availabilityConfirmed: true }, ana)).rejects.toThrow(/team message is missing/);
    await db.update(leadflowJobs).set({ teamId: teamEn, teamName: "Team Two (Fictional)" }).where(eq(leadflowJobs.id, s.next)); // reassigned meanwhile
    await expect(actions.executeBookingAction(db, id, { revision, jobId, availabilityConfirmed: true, teamNotice: notice }, ana)).rejects.toThrow(/team or the team message changed/);
    expect((await record(id)).status).toBe("proposed");
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, s.next)))[0].customerNotes).toBe("Gate code on file"); // nothing executed
    const texts = fakeTexts(async () => ({ success: true, messageId: "MSG-2" }));
    const done = await approve(id, texts.deps); // fresh card: the new team, in its language (English)
    expect(done.teamNotice).toMatchObject({ status: "sent", teamName: "Team Two (Fictional)", language: "en" });
    expect(texts.sent[0].content).toMatch(/^Maids in Black: new instructions from Fiona for \w{3}, \w{3} \d+ at 10:00 AM: Please use the side door; the front lock is broken\.\nDetails: /);
  });

  it("edited instructions never send an outdated translation; a staff-edited message is sent as edited", async () => {
    const phone = newPhone(), s = await series(phone, teamEs, "Equipo Uno (Fictional)");
    const id = await task(phone, proposal(s.nextDate));
    const view = (await actions.getBookingActionView(db, id))!;
    const edited = await actions.editBookingAction(db, id, { revision: 1, request: { ...view.record.request, instructions: "Use the back door, please." } }, ana);
    const draft = teamNoticeDraft({ request: edited.request, language: "es", customerName: "Fiona Fictional", date: s.nextDate, time: "10:00" });
    expect(draft).toMatchObject({ translation: "outdated" });
    expect(draft.text).toContain(": Use the back door, please."); expect(draft.text).not.toContain(SPANISH);
    // The old translated text is refused by the server.
    const old = teamNoticeDraft({ request: view.record.request, language: "es", customerName: "Fiona Fictional", date: s.nextDate, time: "10:00" }).text;
    const { jobId } = await cardApproval(id);
    await expect(actions.executeBookingAction(db, id, { revision: 2, jobId, availabilityConfirmed: true, teamNotice: { cleanerProfileId: view.assessment!.teamRecipient!.cleanerProfileId, text: old } }, ana)).rejects.toThrow(/team message changed/);
    // Staff write the Spanish message themselves; it is saved with the change and sent exactly as written.
    const own = "Maids in Black: Fiona pide usar la puerta trasera.";
    await actions.editBookingAction(db, id, { revision: 2, request: { ...edited.request, teamMessage: { text: own, instructions: "Use the back door, please.", language: "es" } } }, ana);
    const texts = fakeTexts(async () => ({ success: true, messageId: "MSG-3" }));
    const done = await approve(id, texts.deps);
    expect(done.teamNotice).toMatchObject({ status: "sent", text: own });
    expect(texts.sent[0].content.startsWith(`${own}\nDetalles: `)).toBe(true);
  });

  it("a definite failure can be retried without executing the change again; an uncertain send is never retried blindly", async () => {
    const phone = newPhone(), s = await series(phone, teamEs, "Equipo Uno (Fictional)");
    const id = await task(phone, proposal(s.nextDate));
    let answer: () => Promise<{ success: boolean; messageId?: string; error?: string }> = async () => ({ success: false, error: "OpenPhone API returned 402: no credits" });
    const texts = fakeTexts(() => answer());
    const failed = await approve(id, texts.deps);
    expect(failed.status).toBe("verified");
    expect(failed.teamNotice).toMatchObject({ status: "failed", error: "OpenPhone API returned 402: no credits", attempts: 1 });
    // Lost connection: may have been sent.
    answer = async () => { throw new Error("socket hang up"); };
    const uncertain = await sendTeamNotice(db, id, "retry", ana, texts.deps);
    expect(uncertain.teamNotice).toMatchObject({ status: "uncertain", attempts: 2 });
    await expect(sendTeamNotice(db, id, "retry", ana, texts.deps)).rejects.toThrow(/can't be sent again now/);
    await sendTeamNotice(db, id, "auto", ana, texts.deps);
    expect(texts.sent).toHaveLength(2);
    // Staff check, then record what they found; only "not sent" allows sending again.
    const marked = await actions.markTeamNotice(db, id, "mark_not_sent", ana);
    expect(marked.teamNotice).toMatchObject({ status: "failed", error: "Marked not sent by staff after checking." });
    answer = async () => ({ success: true, messageId: "MSG-4" });
    const sent = await sendTeamNotice(db, id, "retry", ana, texts.deps);
    expect(sent.teamNotice).toMatchObject({ status: "sent", messageId: "MSG-4", attempts: 3 });
    expect(texts.sent).toHaveLength(3);
    expect(sent.history.filter(entry => entry.action === "executed")).toHaveLength(1); // the booking change ran exactly once
    expect(sent.history.map(entry => entry.action)).toEqual(expect.arrayContaining(["team_notice_failed", "team_notice_uncertain", "team_notice_sent"]));
    await expect(actions.markTeamNotice(db, id, "mark_sent", ana)).rejects.toThrow(/no uncertain team message/);
  });

  it("a retry re-checks the team: if the appointment's team changed after approval, nothing is sent", async () => {
    const phone = newPhone(), s = await series(phone, teamEs, "Equipo Uno (Fictional)");
    const id = await task(phone, proposal(s.nextDate));
    const texts = fakeTexts(async () => ({ success: false, error: "OpenPhone credentials not configured" }));
    expect((await approve(id, texts.deps)).teamNotice).toMatchObject({ status: "failed" });
    await db.update(leadflowJobs).set({ teamId: teamEn, teamName: "Team Two (Fictional)" }).where(eq(leadflowJobs.id, s.next));
    const again = await sendTeamNotice(db, id, "retry", ana, texts.deps);
    expect(again.teamNotice).toMatchObject({ status: "failed", error: expect.stringContaining("team changed after approval") });
    expect(texts.sent).toHaveLength(1);
  });

  it("no phone or no portal profile: the card says so, approval saves the instructions only, nothing is sent", async () => {
    for (const [teamId, name, reason] of [[teamNoPhone, "Team Three (Fictional)", "has no phone number on file"], [teamNoProfile, "Team Four (Fictional)", "has no cleaner portal profile"]] as const) {
      const phone = newPhone(), s = await series(phone, teamId, name);
      const id = await task(phone, proposal(s.nextDate));
      const { view } = await cardApproval(id);
      expect(view.assessment!.teamRecipient!.problem).toContain(reason);
      const texts = fakeTexts(async () => ({ success: true }));
      const done = await approve(id, texts.deps);
      expect(done.teamNotice).toMatchObject({ status: "not_sent", text: null, error: expect.stringContaining(reason) });
      expect(texts.sent).toHaveLength(0);
      expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, s.next)))[0].customerNotes).toContain(INSTRUCTIONS);
    }
  });

  it("Claude's unusable translations are dropped without losing the proposal; other actions never carry a team notice", async () => {
    const phone = newPhone(), s = await series(phone, teamEn, "Team Two (Fictional)");
    const id = await task(phone, proposal(s.nextDate, { es: 42, fr: "x" }));
    const view = (await actions.getBookingActionView(db, id))!;
    expect(view.record.request).toMatchObject({ type: "update_instructions", instructions: INSTRUCTIONS });
    expect(view.record.request.teamTranslations).toBeUndefined();
    const skipPhone = newPhone(), s2 = await series(skipPhone, teamEn, "Team Two (Fictional)");
    const skip = await task(skipPhone, { type: "skip_visit", visitDate: s2.nextDate, newDate: null, newTime: null, evidenceQuote: INSTRUCTIONS, teamTranslations: { es: "x" } });
    const skipView = (await actions.getBookingActionView(db, skip))!;
    expect(skipView.record.request.teamTranslations).toBeUndefined(); expect(skipView.assessment!.teamRecipient).toBeUndefined();
    await actions.executeBookingAction(db, skip, { revision: 1, jobId: skipView.assessment!.visit!.jobId, availabilityConfirmed: true }, ana);
    expect((await record(skip)).teamNotice).toBeUndefined();
  });
  it("a cleaning on another day (owner, 2026-12-02): instructions saved and verified, no team text, and the card says why", async () => {
    for (const nextIn of [1, 2]) { // tomorrow, and later: only a cleaning today is texted
      const phone = newPhone(), s = await series(phone, teamEs, "Equipo Uno (Fictional)", nextIn);
      const id = await task(phone, proposal(s.nextDate));
      const { view, notice } = await cardApproval(id);
      expect(view.assessment).toMatchObject({ executable: true });
      expect(view.assessment!.teamRecipient).toBeUndefined();
      expect(view.assessment!.warnings).toContain(TEAM_TEXT_NOT_TODAY_NOTE);
      expect(notice).toEqual({ cleanerProfileId: null, text: null });
      const texts = fakeTexts(async () => ({ success: true, messageId: "MSG-LATER" }));
      const done = await approve(id, texts.deps);
      expect(done.status).toBe("verified");
      expect(done.teamNotice ?? null).toBeNull();
      expect(texts.sent).toHaveLength(0);
      expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, s.next)))[0].customerNotes).toBe(`Gate code on file\n${INSTRUCTIONS}`);
    }
    // Shown as "not texted" before midnight, approved after midnight when that cleaning is today: no surprise text —
    // the card no longer matches, so staff review it again.
    const phone = newPhone(), s = await series(phone, teamEn, "Team Two (Fictional)", 1);
    const id = await task(phone, proposal(s.nextDate));
    const { revision, jobId } = await cardApproval(id);
    await expect(actions.executeBookingAction(db, id, { revision, jobId, availabilityConfirmed: true, teamNotice: { cleanerProfileId: null, text: null } }, ana,
      { now: new Date(Date.now() + 86_400_000) })).rejects.toThrow(/team message changed/);
    expect((await record(id)).status).toBe("proposed");
  });
});
