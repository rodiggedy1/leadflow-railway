/**
 * Smart schedule cards (owner-approved 2026-12-11, step 1): the facts behind each job card's tags, looked up ONCE for the
 * whole day (not per card). Reads only: nothing is written, sent, called or charged. The tag rules themselves are in
 * shared/scheduleCardSignals.ts.
 */
import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { bookingPaymentProfiles, bookings, cleanerJobs, completedJobs, confirmationCalls, conversationSessions, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import type { ScheduleJobSignals } from "../shared/scheduleCardSignals";
import { TEAM_QUALITY_CATEGORIES } from "../shared/teamQualityIncidents";
import { findTeamRequest } from "../shared/scheduleTeamRequest";
import { bookingChangeRecordSchema, BOOKING_CHANGE_ACTION } from "./bookingActivityService";
import { bookingChangeRecords } from "./bookingAppointmentsService";
import { bookingNoteRecords, currentNoteRecords } from "./bookingNotesService";
import { launch27BillingSwitch } from "./launch27CardMigration";
import { LAUNCH27_MIGRATION_SOURCE } from "./launch27MigrationRegistry";
import { isVipCustomer } from "./scheduleClientProfile";
import { readAvoidedTeams, readTeamPreferences, type TeamPreference } from "./teams/teamPreferences";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY_MS = 86_400_000;
/** Same jobs as the schedule itself shows (leadflowScheduleRouter activeJobPredicate). */
const NOT_ON_SCHEDULE = ["cancelled", "rescheduled", "missing_from_launch27"];
/** A saved card, as the booking's payment screen counts it (visitPaymentService CARD_SHOWN). */
const CARD_SAVED = new Set(["card_on_file", "authorized", "captured", "failed"]);
const PHONE10 = (column: unknown) => sql`RIGHT(REGEXP_REPLACE(COALESCE(${column}, ''), '[^0-9]', ''), 10)`;
const digits10 = (phone: string | null | undefined) => (phone ?? "").replace(/[^\d]/g, "").slice(-10);
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const clip = (text: string | null | undefined, max = 140) => !text ? null : text.length > max ? `${text.slice(0, max - 1)}…` : text;

export async function readScheduleDaySignals(db: Db, date: string, nowMs = Date.now()): Promise<ScheduleJobSignals[]> {
  const jobs = await db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, customerPhone: leadflowJobs.customerPhone, customerNotes: leadflowJobs.customerNotes, teamId: leadflowJobs.teamId })
    .from(leadflowJobs).where(and(eq(leadflowJobs.jobDate, date), notInArray(leadflowJobs.bookingStatus, NOT_ON_SCHEDULE)));
  if (!jobs.length) return [];
  const jobIds = jobs.map(job => job.id);
  const bookingIds = Array.from(new Set(jobs.flatMap(job => job.bookingId == null ? [] : [job.bookingId])));
  const phones = Array.from(new Set(jobs.map(job => digits10(job.customerPhone)).filter(phone => phone.length === 10)));
  const e164 = phones.map(phone => `+1${phone}`);
  const since90 = nowMs - 90 * DAY_MS, since30 = nowMs - 30 * DAY_MS;
  const none = <T,>(): Promise<T[]> => Promise.resolve([]);

  const [teams, history, visits, sessions, complaints, calls, bookingRows, profiles, notes, aiChanges, staffChanges, billing] = await Promise.all([
    db.select({ id: schedulingTeams.id, name: schedulingTeams.name }).from(schedulingTeams).where(eq(schedulingTeams.isArchived, 0)),
    // Cleanings and lifetime value per customer (the drawer's VIP rule).
    e164.length ? db.select({ phone: completedJobs.phone, n: sql<number>`COUNT(*)`, total: sql<number>`COALESCE(SUM(${completedJobs.lastBookingPrice}), 0)` })
      .from(completedJobs).where(inArray(completedJobs.phone, e164)).groupBy(completedJobs.phone) : none<{ phone: string | null; n: number; total: number }>(),
    // Past visits in the last year: last visit, last rating, usual team.
    phones.length ? db.select({ phone10: sql<string>`${PHONE10(cleanerJobs.customerPhone)}`, jobDate: cleanerJobs.jobDate, teamName: cleanerJobs.teamName, rating: cleanerJobs.customerRating })
      .from(cleanerJobs).where(sql`${cleanerJobs.jobDate} < ${date} AND ${cleanerJobs.jobDate} >= ${addDays(date, -365)} AND ${PHONE10(cleanerJobs.customerPhone)} IN (${sql.join(phones.map(phone => sql`${phone}`), sql`, `)})`)
      .orderBy(desc(cleanerJobs.jobDate)).limit(5000) : none<{ phone10: string; jobDate: string; teamName: string | null; rating: number | null }>(),
    // AI memory from the customer's text conversations.
    e164.length ? db.select({ leadPhone: conversationSessions.leadPhone, csMemoryCache: conversationSessions.csMemoryCache })
      .from(conversationSessions).where(and(inArray(conversationSessions.leadPhone, e164), sql`${conversationSessions.csMemoryCache} IS NOT NULL`))
      .orderBy(desc(conversationSessions.updatedAt)).limit(500) : none<{ leadPhone: string; csMemoryCache: string | null }>(),
    // Complaints (automatic quality records): one row per complaint, never dismissed ones or bare supporting signals.
    phones.length ? db.execute(sql`SELECT t.id, t.reportedAtMs, t.teamId, s.name AS teamName, t.category, t.evidenceQuote, ${PHONE10(sql`t.customerPhone`)} AS phone10
      FROM team_quality_incidents t LEFT JOIN scheduling_teams s ON s.id = t.teamId
      WHERE t.primaryId IS NULL AND t.status <> 'dismissed' AND t.category <> 'unclassified' AND t.reportedAtMs >= ${since90}
        AND ${PHONE10(sql`t.customerPhone`)} IN (${sql.join(phones.map(phone => sql`${phone}`), sql`, `)})
      ORDER BY t.reportedAtMs DESC LIMIT 1000`).then(rowsOf) : none<Record<string, any>>(),
    db.select({ leadflowJobId: confirmationCalls.leadflowJobId, status: confirmationCalls.status, aiOutcome: confirmationCalls.aiOutcome, manualOutcome: confirmationCalls.manualOutcome })
      .from(confirmationCalls).where(inArray(confirmationCalls.leadflowJobId, jobIds)).orderBy(desc(confirmationCalls.id)),
    bookingIds.length ? db.select({ id: bookings.id, paymentMethod: bookings.paymentMethod, source: bookings.source, companyNotes: bookings.companyNotes, specialRequestNotes: bookings.specialRequestNotes })
      .from(bookings).where(inArray(bookings.id, bookingIds)) : none<{ id: number; paymentMethod: string; source: string | null; companyNotes: string | null; specialRequestNotes: unknown }>(),
    bookingIds.length ? db.select({ bookingId: bookingPaymentProfiles.bookingId, paymentStatus: bookingPaymentProfiles.paymentStatus, method: bookingPaymentProfiles.stripePaymentMethodId, last4: bookingPaymentProfiles.cardLast4 })
      .from(bookingPaymentProfiles).where(inArray(bookingPaymentProfiles.bookingId, bookingIds)) : none<{ bookingId: number; paymentStatus: string; method: string | null; last4: string | null }>(),
    // As they stand now: edited notes with their new text, deleted ones left out (owner, 2026-12-12).
    bookingNoteRecords(db, bookingIds).then(currentNoteRecords),
    bookingChangeRecords(db, bookingIds),
    bookingIds.length ? db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE channel = 'booking_activity' AND quickAction = ${BOOKING_CHANGE_ACTION}
      AND (${sql.join(bookingIds.map(id => sql`metadata LIKE ${`%"bookingId":${id},%`}`), sql` OR `)}) ORDER BY id DESC LIMIT 2000`).then(rowsOf) : none<Record<string, any>>(),
    launch27BillingSwitch(db),
  ]);
  // The booking's saved preferred team (owner-approved 2026-12-25). Unreadable: the notes are used, as before.
  const preferred = await readTeamPreferences(db, bookingIds).catch(() => new Map<number, TeamPreference>());
  // Don't-send teams (owner, 2026-12-25): a booked don't-send team comes first.
  const avoided = await readAvoidedTeams(db, bookingIds).catch(() => new Map<number, TeamPreference[]>());

  // Per customer (phone).
  const historyByPhone = new Map(history.map(row => [digits10(row.phone), { totalBookings: Number(row.n), lifetimeValue: Number(row.total) }]));
  const visitsByPhone = new Map<string, typeof visits>();
  for (const visit of visits) visitsByPhone.set(visit.phone10, [...(visitsByPhone.get(visit.phone10) ?? []), visit]);
  const memoryByPhone = new Map<string, string[]>();
  for (const session of sessions) {
    const phone = digits10(session.leadPhone);
    if (memoryByPhone.has(phone) || !session.csMemoryCache) continue;
    try { const parsed = JSON.parse(session.csMemoryCache); if (Array.isArray(parsed)) memoryByPhone.set(phone, parsed.filter((item: unknown): item is string => typeof item === "string").slice(0, 3)); } catch { /* unreadable: skipped */ }
  }
  const complaintsByPhone = new Map<string, Array<Record<string, any>>>();
  for (const row of complaints) complaintsByPhone.set(String(row.phone10), [...(complaintsByPhone.get(String(row.phone10)) ?? []), row]);

  // Per booking.
  const bookingById = new Map(bookingRows.map(row => [row.id, row]));
  const profileByBooking = new Map(profiles.map(row => [row.bookingId, row]));
  const moves = new Map<number, number>();
  const moved = (bookingId: number, at: number) => { if (at >= since30) moves.set(bookingId, (moves.get(bookingId) ?? 0) + 1); };
  for (const record of aiChanges) if (record.request.type === "reschedule_visit" && record.execution) moved(record.execution.bookingId, record.execution.at);
  const wanted = new Set(bookingIds);
  for (const row of staffChanges) {
    let value: unknown;
    try { value = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; } catch { continue; }
    const parsed = bookingChangeRecordSchema.safeParse(value);
    if (!parsed.success || !wanted.has(parsed.data.bookingId)) continue;
    const record = parsed.data, fields = new Set(record.changes.map(change => change.field));
    const cancelled = record.source === "booking_crm_cancel" || record.source === "day_board_cancel";
    // Same rule as the booking's Activity tab title "Appointment rescheduled".
    if (!cancelled && (record.visits.moved.length > 0 || fields.has("requestedLocalDate") || fields.has("requestedLocalTime"))) moved(record.bookingId, record.at);
  }
  const confirmationByJob = new Map<number, (typeof calls)[number]>();
  for (const call of calls) if (call.leadflowJobId != null && !confirmationByJob.has(call.leadflowJobId)) confirmationByJob.set(call.leadflowJobId, call);

  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  return jobs.map(job => {
    const phone = digits10(job.customerPhone);
    const known = phone.length === 10;
    const pastVisits = known ? visitsByPhone.get(phone) ?? [] : [];
    const counts = new Map<string, number>();
    for (const visit of pastVisits.slice(0, 10)) if (visit.teamName) counts.set(visit.teamName, (counts.get(visit.teamName) ?? 0) + 1);
    const usualTeam = counts.size ? Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0] : null;
    const last = pastVisits[0];
    const rated = pastVisits.find(visit => visit.rating != null && visit.jobDate >= addDays(date, -180));
    const customerComplaints = known ? complaintsByPhone.get(phone) ?? [] : [];
    const latest = customerComplaints[0];
    const call = confirmationByJob.get(job.id);
    const outcome = String(call?.manualOutcome ?? call?.aiOutcome ?? "").toLowerCase();
    const confirmationProblem = !call ? null : outcome === "cancel" ? "cancel" as const : outcome === "reschedule" ? "reschedule" as const
      : outcome === "confirmed" ? null : outcome === "no_answer" || outcome === "voicemail" || call.status === "no_answer" ? "no_answer" as const : null;
    const booking = job.bookingId != null ? bookingById.get(job.bookingId) : undefined;
    const profile = job.bookingId != null ? profileByBooking.get(job.bookingId) : undefined;
    const billedByLaunch27 = booking?.source === LAUNCH27_MIGRATION_SOURCE && !billing.on;
    const cardSaved = Boolean(profile && CARD_SAVED.has(profile.paymentStatus) && profile.method && profile.last4);
    const cardMissing = Boolean(booking && booking.paymentMethod === "card" && !billedByLaunch27 && !cardSaved);
    // Team requests: this appointment's own instructions first, then office notes (newest first), then general instructions.
    const bookingNotes = job.bookingId != null ? notes.filter(note => note.bookingId === job.bookingId) : [];
    const appointmentNote = bookingNotes.filter(note => note.kind === "appointment_instructions" && note.jobId === job.id).at(-1)?.text ?? null;
    const officeNotes = bookingNotes.filter(note => note.kind === "office_note").sort((a, b) => b.at - a.at).map(note => ({ source: "office" as const, text: note.text }));
    const special = Array.isArray(booking?.specialRequestNotes) ? (booking!.specialRequestNotes as unknown[]).filter((item): item is string => typeof item === "string").join("\n") : null;
    const saved = job.bookingId != null ? preferred.get(job.bookingId) : undefined;
    const notSent = job.bookingId != null ? (avoided.get(job.bookingId) ?? []).find(one => one.teamId != null && one.teamId === job.teamId) : undefined;
    const teamRequest = notSent && notSent.teamId != null
      ? { kind: "avoid" as const, teamId: notSent.teamId, teamName: teams.find(team => team.id === notSent.teamId)?.name ?? notSent.teamName ?? `Team ${notSent.teamId}`, quote: notSent.quote ?? "Don't send", source: "preferred" as const }
      : saved && saved.teamId != null
      ? { kind: "want" as const, teamId: saved.teamId, teamName: teams.find(team => team.id === saved.teamId)?.name ?? saved.teamName ?? `Team ${saved.teamId}`, quote: saved.quote ?? "Preferred team", source: "preferred" as const }
      : findTeamRequest([
      { source: "appointment", text: [job.customerNotes, appointmentNote].filter(Boolean).join("\n") },
      ...officeNotes,
      { source: "general", text: booking?.companyNotes ?? null },
      { source: "booking", text: special },
    ], teams);
    return {
      jobId: job.id,
      isVip: isVipCustomer(known ? historyByPhone.get(phone) ?? null : null),
      usualTeam,
      memory: known ? memoryByPhone.get(phone) ?? [] : [],
      lastVisit: last ? { date: last.jobDate, teamName: last.teamName ?? null, rating: last.rating ?? null } : null,
      lastRated: rated ? { date: rated.jobDate, teamName: rated.teamName ?? null, rating: Number(rated.rating) } : null,
      complaint: latest ? {
        daysAgo: Math.max(0, Math.floor((nowMs - Number(latest.reportedAtMs)) / DAY_MS)),
        teamId: latest.teamId == null ? null : Number(latest.teamId),
        teamName: latest.teamName ?? (latest.teamId == null ? null : teamNames.get(Number(latest.teamId)) ?? null),
        teamAttributable: (TEAM_QUALITY_CATEGORIES as readonly string[]).includes(String(latest.category)),
        category: String(latest.category),
        quote: clip(latest.evidenceQuote as string | null),
      } : null,
      complaintsIn90Days: customerComplaints.length,
      reschedulesIn30Days: job.bookingId != null ? moves.get(job.bookingId) ?? 0 : 0,
      confirmationProblem,
      cardMissing,
      teamRequest,
    };
  });
}
