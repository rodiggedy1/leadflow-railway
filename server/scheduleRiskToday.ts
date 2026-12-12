/**
 * Smart schedule cards, part B (owner-approved 2026-12-11): the "may leave" score for each appointment on a day, and the
 * list of regulars who are overdue. Same rules (shared/scheduleRiskSignals.ts) and the same three cleaning records as the
 * Schedule risk check report (server/scheduleRiskCheck.ts).
 *
 * READS ONLY: nothing is saved, changed, sent or called.
 */
import { sql } from "drizzle-orm";
import {
  dateOfDay, dayFromMs, dayNumber, isOverdueRegular, riskForAppointment, type RiskHistory,
} from "../shared/scheduleRiskSignals";
import type { ScheduleAppointmentRisk } from "../shared/scheduleCardSignals";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const PHONE10 = (column: unknown) => sql`RIGHT(REGEXP_REPLACE(COALESCE(${column}, ''), '[^0-9]', ''), 10)`;
/** A schedule appointment's phone: its own, else its booking's (older appointments may only have the booking). */
const JOB_PHONE10 = PHONE10(sql`COALESCE(NULLIF(j.customerPhone, ''), b.customerPhone)`);
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value);
const valid = (phone: unknown): phone is string => typeof phone === "string" && phone.length === 10;
const msOf = (value: unknown) => value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(String(value ?? ""));
/** Same appointments the schedule shows (leadflowScheduleRouter activeJobPredicate). */
const NOT_ON_SCHEDULE = sql`('cancelled', 'canceled', 'skipped', 'rescheduled', 'missing_from_launch27')`;
/** Cleanings loaded for one day's cards: two years, enough for their rhythm and to know whether they are really new. */
const DAY_HISTORY_DAYS = 730;
/** Cleanings loaded for the overdue list: a year (regulars seen in the last 120 days, rhythm from their last 6 gaps). */
const OVERDUE_HISTORY_DAYS = 365;
/** The overdue list shows at most this many customers (the most recently due first). */
export const OVERDUE_LIST_LIMIT = 200;

const emptyHistory = (): RiskHistory => ({ visits: [], visitDetails: new Map(), complaints: [], singleCancels: [], moves: [], confirmationProblems: [], wholeCancels: [] });

/**
 * Cleanings (three records, one per customer per day) on days from `fromDate` up to but not including `beforeDate`,
 * with team, rating and complaint note per cleaning, complaint records and whole-schedule cancellations.
 * `phones` limits it to those customers (null = everyone).
 */
async function readVisitHistories(db: Db, phones: string[] | null, fromDate: string, beforeDate: string): Promise<Map<string, RiskHistory>> {
  const histories = new Map<string, RiskHistory>();
  if (phones && !phones.length) return histories;
  const only = (phone10: unknown) => phones ? sql`AND ${phone10} IN (${sql.join(phones.map(phone => sql`${phone}`), sql`, `)})` : sql``;
  const optional = (query: Promise<unknown>) => query.then(rowsOf).catch(() => [] as Array<Record<string, any>>);
  const [completed, team, schedule, complaints, cancelled] = await Promise.all([
    db.execute(sql`SELECT ${PHONE10(sql`phone`)} AS phone10, LEFT(jobDate, 10) AS jobDate FROM completed_jobs
      WHERE jobDate >= ${fromDate} AND jobDate < ${beforeDate} ${only(PHONE10(sql`phone`))}`).then(rowsOf),
    db.execute(sql`SELECT ${PHONE10(sql`customerPhone`)} AS phone10, LEFT(jobDate, 10) AS jobDate, teamName, customerRating, bookingStatus,
        (customerComplaint IS NOT NULL AND TRIM(customerComplaint) <> '') AS complaintNote
      FROM cleaner_jobs WHERE jobDate >= ${fromDate} AND jobDate < ${beforeDate} ${only(PHONE10(sql`customerPhone`))}`).then(rowsOf),
    db.execute(sql`SELECT ${JOB_PHONE10} AS phone10, j.jobDate AS jobDate FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
      WHERE j.jobDate >= ${fromDate} AND j.jobDate < ${beforeDate} AND LOWER(j.bookingStatus) NOT IN ${NOT_ON_SCHEDULE} ${only(JOB_PHONE10)}`).then(rowsOf),
    // Complaints (automatic quality records), same rules as the cards and the report. The table may be missing on old copies.
    optional(db.execute(sql`SELECT ${PHONE10(sql`customerPhone`)} AS phone10, reportedAtMs FROM team_quality_incidents
      WHERE primaryId IS NULL AND status <> 'dismissed' AND category <> 'unclassified' AND reportedAtMs >= ${dayNumber(fromDate) * 86_400_000}
        ${only(PHONE10(sql`customerPhone`))}`)),
    // Whole schedule cancelled and still cancelled: they told us they stopped, so they are not "overdue".
    db.execute(sql`SELECT ${PHONE10(sql`customerPhone`)} AS phone10, updatedAt FROM bookings
      WHERE LOWER(status) = 'cancelled' ${only(PHONE10(sql`customerPhone`))}`).then(rowsOf),
  ]);
  const historyOf = (phone: string) => {
    let history = histories.get(phone);
    if (!history) histories.set(phone, history = emptyHistory());
    return history;
  };
  const days = new Map<string, Set<number>>();
  const addVisit = (phone: unknown, date: unknown) => {
    if (!valid(phone) || !isDate(date) || date.slice(0, 10) >= beforeDate) return;
    if (!days.has(phone)) days.set(phone, new Set());
    days.get(phone)!.add(dayNumber(date));
  };
  completed.forEach(row => addVisit(row.phone10, row.jobDate));
  schedule.forEach(row => addVisit(row.phone10, row.jobDate));
  for (const row of team) {
    if (/^cancel/i.test(String(row.bookingStatus ?? ""))) continue;
    addVisit(row.phone10, row.jobDate);
    if (!valid(row.phone10) || !isDate(row.jobDate)) continue;
    const history = historyOf(row.phone10), day = dayNumber(row.jobDate), was = history.visitDetails.get(day);
    const rating = row.customerRating == null ? null : Number(row.customerRating);
    history.visitDetails.set(day, {
      team: was?.team ?? (row.teamName ? String(row.teamName) : null),
      rating: rating == null || !Number.isFinite(rating) || rating <= 0 ? was?.rating ?? null : Math.min(rating, was?.rating ?? rating),
      complaintNote: Boolean(was?.complaintNote) || Number(row.complaintNote) === 1,
    });
  }
  days.forEach((set, phone) => { historyOf(phone).visits = Array.from(set).sort((a, b) => a - b); });
  for (const row of complaints) {
    if (valid(row.phone10) && Number.isFinite(Number(row.reportedAtMs))) historyOf(row.phone10).complaints.push(dayFromMs(Number(row.reportedAtMs)));
  }
  for (const row of cancelled) {
    const ms = msOf(row.updatedAt);
    if (valid(row.phone10) && Number.isFinite(ms)) historyOf(row.phone10).wholeCancels.push(dayFromMs(ms));
  }
  histories.forEach(history => { history.complaints.sort((a, b) => a - b); history.wholeCancels.sort((a, b) => a - b); });
  return histories;
}

/** One appointment's score (the shape the schedule page reads). */
export type AppointmentRisk = ScheduleAppointmentRisk;

/** The "may leave" score for every appointment on the schedule on `date`, from the cleanings before that day. */
export async function readScheduleDayRisk(db: Db, date: string): Promise<AppointmentRisk[]> {
  const jobs = rowsOf(await db.execute(sql`SELECT j.id AS id, ${JOB_PHONE10} AS phone10 FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
    WHERE j.jobDate = ${date} AND LOWER(j.bookingStatus) NOT IN ${NOT_ON_SCHEDULE}`));
  if (!jobs.length) return [];
  const day = dayNumber(date), historyStart = day - DAY_HISTORY_DAYS;
  const phones = Array.from(new Set(jobs.map(job => String(job.phone10 ?? "")).filter(valid)));
  const histories = await readVisitHistories(db, phones, dateOfDay(historyStart), date);
  return jobs.map(job => {
    const phone = String(job.phone10 ?? "");
    // No phone number: their history cannot be found, so no score (rather than looking like a new customer).
    if (!valid(phone)) return { jobId: Number(job.id), tier: "green" as const, overdueWeeks: null, daysSinceLast: null, usualGapDays: null, newCleaningNumber: null, complaint: false };
    const risk = riskForAppointment(histories.get(phone) ?? emptyHistory(), day, historyStart);
    return {
      jobId: Number(job.id),
      tier: risk.tier,
      overdueWeeks: risk.signals.overdue ? Math.max(1, Math.round(risk.daysPastDue / 7)) : null,
      daysSinceLast: risk.visitCount > 0 ? risk.daysSinceLast : null,
      usualGapDays: risk.usualGapDays > 0 ? Math.round(risk.usualGapDays) : null,
      newCleaningNumber: risk.signals.new_customer ? risk.visitCount + 1 : null,
      complaint: risk.signals.complaint,
    };
  });
}

export type OverdueRegular = {
  phone: string;
  name: string | null;
  lastCleaning: string;
  lastTeam: string | null;
  usualGapDays: number;
  daysSinceLast: number;
  weeksOverdue: number;
  /** Next appointment on the LeadFlow schedule (customers still booked only in Launch27 may show none). */
  nextAppointment: string | null;
};

/** Regulars who are overdue today (see isOverdueRegular), the most recently due first: the ones most worth a call. */
export async function readOverdueRegulars(db: Db, nowMs = Date.now()): Promise<{ today: string; total: number; customers: OverdueRegular[] }> {
  const todayDay = dayFromMs(nowMs), today = dateOfDay(todayDay), historyStart = todayDay - OVERDUE_HISTORY_DAYS;
  // Cleanings up to and including today (someone on today's schedule is not lapsed).
  const histories = await readVisitHistories(db, null, dateOfDay(historyStart), dateOfDay(todayDay + 1));
  const found: Array<{ phone: string; last: number; daysPastDue: number; usualGapDays: number; daysSinceLast: number }> = [];
  histories.forEach((history, phone) => {
    const snapshot = isOverdueRegular(history, todayDay, historyStart);
    if (snapshot) found.push({ phone, last: history.visits.at(-1)!, daysPastDue: snapshot.daysPastDue, usualGapDays: snapshot.usualGapDays, daysSinceLast: snapshot.daysSinceLast });
  });
  found.sort((a, b) => a.daysPastDue - b.daysPastDue || a.phone.localeCompare(b.phone));
  const shown = found.slice(0, OVERDUE_LIST_LIMIT), phones = shown.map(row => row.phone);
  const names = new Map<string, string>(), next = new Map<string, string>();
  if (phones.length) {
    const inPhones = (phone10: unknown) => sql`${phone10} IN (${sql.join(phones.map(phone => sql`${phone}`), sql`, `)})`;
    const [upcoming, scheduleNames, completedNames] = await Promise.all([
      db.execute(sql`SELECT ${JOB_PHONE10} AS phone10, MIN(j.jobDate) AS nextDate FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
        WHERE j.jobDate > ${today} AND LOWER(j.bookingStatus) NOT IN ${NOT_ON_SCHEDULE} AND ${inPhones(JOB_PHONE10)} GROUP BY phone10`).then(rowsOf),
      db.execute(sql`SELECT ${JOB_PHONE10} AS phone10, j.customerName AS name FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
        WHERE j.customerName <> '' AND ${inPhones(JOB_PHONE10)} ORDER BY j.jobDate, j.id`).then(rowsOf),
      db.execute(sql`SELECT ${PHONE10(sql`phone`)} AS phone10, name FROM completed_jobs
        WHERE name IS NOT NULL AND name <> '' AND ${inPhones(PHONE10(sql`phone`))} ORDER BY jobDate, id`).then(rowsOf),
    ]);
    upcoming.forEach(row => { if (valid(row.phone10) && isDate(row.nextDate)) next.set(row.phone10, row.nextDate.slice(0, 10)); });
    // The latest name wins; the schedule's name over the Completed Jobs one.
    completedNames.forEach(row => { if (valid(row.phone10)) names.set(row.phone10, String(row.name)); });
    scheduleNames.forEach(row => { if (valid(row.phone10)) names.set(row.phone10, String(row.name)); });
  }
  return {
    today,
    total: found.length,
    customers: shown.map(row => ({
      phone: row.phone,
      name: names.get(row.phone) ?? null,
      lastCleaning: dateOfDay(row.last),
      lastTeam: histories.get(row.phone)?.visitDetails.get(row.last)?.team ?? null,
      usualGapDays: Math.round(row.usualGapDays),
      daysSinceLast: row.daysSinceLast,
      weeksOverdue: Math.max(1, Math.round(row.daysPastDue / 7)),
      nextAppointment: next.get(row.phone) ?? null,
    })),
  };
}
