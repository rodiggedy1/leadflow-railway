/**
 * Schedule risk check (owner-approved 2026-12-11, step 2 part A): a one-off report that tests the cancellation-risk
 * signals in shared/scheduleRiskSignals.ts against the past 12 months. Every two weeks it takes a "snapshot" of every
 * regular customer using only what was known on that day, then looks at the next 90 days to see who left.
 *
 * READS ONLY: nothing is saved, changed, sent, called or charged. Only admins can run it (leadflowScheduleRouter).
 */
import { sql } from "drizzle-orm";
import { bookingActionRecordSchema } from "../shared/claudeBookingActions";
import {
  DAY_MS, LEFT_WINDOW_DAYS, RISK_SIGNALS, dateOfDay, dayFromMs, dayNumber, isRegularOn, leftAfter, riskOn,
  type RiskHistory, type RiskSignalKey, type RiskTier,
} from "../shared/scheduleRiskSignals";
import { bookingChangeRecordSchema, BOOKING_CHANGE_ACTION } from "./bookingActivityService";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** Snapshots every 14 days, 27 of them (about 12 months), the newest 90 days ago so its outcome is fully known. */
export const SNAPSHOT_EVERY_DAYS = 14;
export const SNAPSHOT_COUNT = 27;
/** History loaded before the oldest snapshot (gaps, usual team, ratings need the months before it). */
const HISTORY_BEFORE_DAYS = 365;
/** More than this many appointments of one booking cancelled on the same day = a schedule change, not a skip. */
const BULK_CANCEL_SAME_DAY = 2;

const PHONE10 = (column: unknown) => sql`RIGHT(REGEXP_REPLACE(COALESCE(${column}, ''), '[^0-9]', ''), 10)`;
const digits10 = (phone: unknown) => String(phone ?? "").replace(/[^\d]/g, "").slice(-10);
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value);
const msOf = (value: unknown) => value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(String(value ?? ""));
const parseJson = (value: unknown): unknown => { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return null; } };

/** Where each kind of history comes from, and the first day it exists (signals are only tested from then on). */
export type RiskCoverageKey = "visits" | "visitDetails" | "complaints" | "singleCancels" | "moves" | "confirmationCalls" | "wholeCancels";
export type RiskCoverage = Record<RiskCoverageKey, { from: number | null; rows: number }>;
/** Cleanings per calendar month (one per customer per day), by where they were found, so gaps in a record are visible. */
export type RiskMonthlyVisits = Array<{ month: string; completedJobs: number; teamApp: number; schedule: number; combined: number }>;
export type RiskHistories = { histories: Map<string, RiskHistory>; coverage: RiskCoverage; historyStart: number; todayDay: number; monthly?: RiskMonthlyVisits };

const emptyHistory = (): RiskHistory => ({ visits: [], visitDetails: new Map(), complaints: [], singleCancels: [], moves: [], confirmationProblems: [], wholeCancels: [] });

/** Loads ~27 months of history for every customer, keyed by the last 10 digits of the phone number. Reads only. */
export async function readRiskHistories(db: Db, nowMs = Date.now()): Promise<RiskHistories> {
  const todayDay = dayFromMs(nowMs);
  const historyStart = todayDay - LEFT_WINDOW_DAYS - SNAPSHOT_EVERY_DAYS * (SNAPSHOT_COUNT - 1) - HISTORY_BEFORE_DAYS;
  const fromDate = dateOfDay(historyStart), fromMs = historyStart * DAY_MS, today = dateOfDay(todayDay);
  const optional = (query: Promise<unknown>) => query.then(rowsOf).catch(() => [] as Array<Record<string, any>>);

  const [visitRows, detailRows, complaintRows, jobCancelRows, bookingRows, activityRows, aiRows, callRows, scheduleRows] = await Promise.all([
    db.execute(sql`SELECT ${PHONE10(sql`phone`)} AS phone10, LEFT(jobDate, 10) AS jobDate FROM completed_jobs
      WHERE jobDate >= ${fromDate} AND jobDate <= ${today}`).then(rowsOf),
    db.execute(sql`SELECT ${PHONE10(sql`customerPhone`)} AS phone10, LEFT(jobDate, 10) AS jobDate, teamName, customerRating, bookingStatus,
        (customerComplaint IS NOT NULL AND TRIM(customerComplaint) <> '') AS complaintNote
      FROM cleaner_jobs WHERE jobDate >= ${fromDate} AND jobDate <= ${today}`).then(rowsOf),
    // Complaints (automatic quality records), same rules as the schedule cards. The table may be missing on old copies.
    optional(db.execute(sql`SELECT ${PHONE10(sql`customerPhone`)} AS phone10, reportedAtMs FROM team_quality_incidents
      WHERE primaryId IS NULL AND status <> 'dismissed' AND category <> 'unclassified' AND reportedAtMs >= ${fromMs}`)),
    db.execute(sql`SELECT id, bookingId, ${PHONE10(sql`customerPhone`)} AS phone10, jobDate, updatedAt FROM leadflow_jobs
      WHERE LOWER(bookingStatus) IN ('cancelled', 'canceled', 'skipped') AND jobDate >= ${fromDate}`).then(rowsOf),
    db.execute(sql`SELECT id, ${PHONE10(sql`customerPhone`)} AS phone10, status, updatedAt FROM bookings`).then(rowsOf),
    optional(db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE channel = 'booking_activity' AND quickAction = ${BOOKING_CHANGE_ACTION}
      AND createdAt >= ${new Date(fromMs)} ORDER BY id LIMIT 300000`)),
    optional(db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE channel = 'instinct_booking_action' AND quickAction = 'claude_booking_action'
      AND createdAt >= ${new Date(fromMs)} ORDER BY id LIMIT 100000`)),
    optional(db.execute(sql`SELECT ${PHONE10(sql`calledPhone`)} AS phone10, jobDate, firedAt, status, aiOutcome, manualOutcome FROM confirmation_calls
      WHERE jobDate >= ${fromDate}`)),
    // Appointments on the LeadFlow schedule on past days that were not cancelled, skipped or moved: they took place.
    db.execute(sql`SELECT bookingId, ${PHONE10(sql`customerPhone`)} AS phone10, jobDate FROM leadflow_jobs
      WHERE jobDate >= ${fromDate} AND jobDate < ${today}
        AND LOWER(bookingStatus) NOT IN ('cancelled', 'canceled', 'skipped', 'rescheduled', 'missing_from_launch27')`).then(rowsOf),
  ]);

  const histories = new Map<string, RiskHistory>();
  const historyOf = (phone: string) => {
    let history = histories.get(phone);
    if (!history) histories.set(phone, history = emptyHistory());
    return history;
  };
  const coverage: RiskCoverage = {
    visits: { from: null, rows: 0 }, visitDetails: { from: null, rows: 0 }, complaints: { from: null, rows: 0 }, singleCancels: { from: null, rows: 0 },
    moves: { from: null, rows: 0 }, confirmationCalls: { from: null, rows: 0 }, wholeCancels: { from: null, rows: 0 },
  };
  const seen = (key: RiskCoverageKey, day: number) => {
    coverage[key].rows += 1;
    if (coverage[key].from == null || day < coverage[key].from!) coverage[key].from = day;
  };
  const valid = (phone: unknown) => typeof phone === "string" && phone.length === 10;

  // Cleanings, from three records (one per customer per day): the Completed Jobs list, the team app's job records, and
  // past LeadFlow schedule appointments. Each one alone has gaps (nightly sync misses, cleanings moved to LeadFlow).
  const bookingPhone = new Map<number, string>();
  for (const row of bookingRows) if (valid(row.phone10)) bookingPhone.set(Number(row.id), row.phone10);
  const found = { completedJobs: new Set<string>(), teamApp: new Set<string>(), schedule: new Set<string>() };
  const addVisit = (source: keyof typeof found, phone: unknown, date: unknown) => {
    if (!valid(phone) || !isDate(date) || date.slice(0, 10) > today) return;
    found[source].add(`${phone}|${date.slice(0, 10)}`);
  };
  for (const row of visitRows) addVisit("completedJobs", row.phone10, row.jobDate);
  for (const row of detailRows) if (!/^cancel/i.test(String(row.bookingStatus ?? ""))) addVisit("teamApp", row.phone10, row.jobDate);
  for (const row of scheduleRows) addVisit("schedule", valid(row.phone10) ? row.phone10 : row.bookingId != null ? bookingPhone.get(Number(row.bookingId)) : undefined, row.jobDate);
  const combined = new Set([...Array.from(found.completedJobs), ...Array.from(found.teamApp), ...Array.from(found.schedule)]);
  const monthCounts = new Map<string, { completedJobs: number; teamApp: number; schedule: number; combined: number }>();
  const countMonth = (key: string, field: "completedJobs" | "teamApp" | "schedule" | "combined") => {
    const month = key.slice(11, 18);
    const counts = monthCounts.get(month) ?? { completedJobs: 0, teamApp: 0, schedule: 0, combined: 0 };
    counts[field] += 1;
    monthCounts.set(month, counts);
  };
  (["completedJobs", "teamApp", "schedule"] as const).forEach(source => found[source].forEach(key => countMonth(key, source)));
  combined.forEach(key => {
    countMonth(key, "combined");
    const [phone, date] = key.split("|"), day = dayNumber(date);
    historyOf(phone).visits.push(day);
    seen("visits", day);
  });
  const monthly: RiskMonthlyVisits = Array.from(monthCounts.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([month, counts]) => ({ month, ...counts }));
  // Team, rating and complaint note per cleaning (several cleaners per job are merged).
  for (const row of detailRows) {
    if (!valid(row.phone10) || !isDate(row.jobDate)) continue;
    const day = dayNumber(row.jobDate), history = historyOf(row.phone10);
    const was = history.visitDetails.get(day);
    const rating = row.customerRating == null ? null : Number(row.customerRating);
    history.visitDetails.set(day, {
      team: was?.team ?? (row.teamName ? String(row.teamName) : null),
      rating: rating == null || !Number.isFinite(rating) || rating <= 0 ? was?.rating ?? null : Math.min(rating, was?.rating ?? rating),
      complaintNote: Boolean(was?.complaintNote) || Number(row.complaintNote) === 1,
    });
    seen("visitDetails", day);
  }
  for (const row of complaintRows) {
    if (!valid(row.phone10) || !Number.isFinite(Number(row.reportedAtMs))) continue;
    const day = dayFromMs(Number(row.reportedAtMs));
    historyOf(row.phone10).complaints.push(day);
    seen("complaints", day);
  }

  // Whole schedule cancelled: bookings still cancelled today. The day comes from the booking's "cancel booking" activity
  // record, else from when the booking was last changed.
  const cancelledBookings = new Map<number, number>();
  for (const row of bookingRows) {
    if (String(row.status).toLowerCase() === "cancelled" && Number.isFinite(msOf(row.updatedAt))) cancelledBookings.set(Number(row.id), dayFromMs(msOf(row.updatedAt)));
  }
  const cancelRecordDay = new Map<number, number>();
  for (const row of activityRows) {
    const parsed = bookingChangeRecordSchema.safeParse(parseJson(row.metadata));
    if (!parsed.success) continue;
    const record = parsed.data, phone = bookingPhone.get(record.bookingId);
    if (record.source === "booking_crm_cancel" && record.scope === "booking") { cancelRecordDay.set(record.bookingId, dayFromMs(record.at)); continue; }
    if (record.source === "day_board_cancel" || record.source === "booking_crm_cancel" || !phone) continue;
    // A move: same rule as the booking's Activity tab title "Appointment rescheduled".
    const fields = new Set(record.changes.map(change => change.field));
    if (record.visits.moved.length > 0 || fields.has("requestedLocalDate") || fields.has("requestedLocalTime")) {
      const day = dayFromMs(record.at);
      historyOf(phone).moves.push(day);
      seen("moves", day);
    }
  }
  const wholeCancelDay = new Map<number, number>();
  cancelledBookings.forEach((updatedDay, bookingId) => {
    const phone = bookingPhone.get(bookingId);
    const day = cancelRecordDay.get(bookingId) ?? updatedDay;
    if (!phone || day < historyStart || day > todayDay) return;
    wholeCancelDay.set(bookingId, day);
    historyOf(phone).wholeCancels.push(day);
    seen("wholeCancels", day);
  });

  // Single appointments cancelled or skipped. Appointments cancelled because the whole booking was cancelled, or in
  // bulk (a schedule change), are left out.
  const cancelGroups = new Map<string, Array<{ phone: string; day: number }>>();
  for (const row of jobCancelRows) {
    const phone = valid(row.phone10) ? row.phone10 : row.bookingId != null ? bookingPhone.get(Number(row.bookingId)) : undefined;
    if (!phone || !isDate(row.jobDate)) continue;
    const updated = msOf(row.updatedAt);
    const day = Math.min(dayNumber(row.jobDate), Number.isFinite(updated) ? dayFromMs(updated) : Infinity);
    const bookingId = row.bookingId == null ? null : Number(row.bookingId);
    const wholeDay = bookingId == null ? undefined : wholeCancelDay.get(bookingId);
    if (wholeDay != null && Math.abs(day - wholeDay) <= 1) continue;
    const key = `${bookingId ?? `p${phone}`}:${day}`;
    cancelGroups.set(key, [...(cancelGroups.get(key) ?? []), { phone, day }]);
  }
  const aiCancels: Array<{ phone: string; day: number }> = [];
  for (const row of aiRows) {
    const parsed = bookingActionRecordSchema.safeParse(parseJson(row.metadata));
    if (!parsed.success || !parsed.data.execution) continue;
    const record = parsed.data, execution = record.execution!, phone = bookingPhone.get(execution.bookingId);
    if (!phone) continue;
    const day = dayFromMs(execution.at);
    if (record.request.type === "reschedule_visit") { historyOf(phone).moves.push(day); seen("moves", day); }
    if (record.request.type === "cancel_visit" || record.request.type === "skip_visit") aiCancels.push({ phone, day });
  }
  const singleCancelSeen = new Set<string>();
  const addSingleCancel = ({ phone, day }: { phone: string; day: number }) => {
    if (singleCancelSeen.has(`${phone}:${day}`)) return;
    singleCancelSeen.add(`${phone}:${day}`);
    historyOf(phone).singleCancels.push(day);
    seen("singleCancels", day);
  };
  cancelGroups.forEach(group => { if (group.length <= BULK_CANCEL_SAME_DAY) group.forEach(addSingleCancel); });
  aiCancels.forEach(addSingleCancel);

  // Confirmation calls: any call counts toward coverage; problems (cancel, reschedule, no answer) count as a signal.
  for (const row of callRows) {
    if (!valid(row.phone10)) continue;
    const fired = Number(row.firedAt);
    const day = Number.isFinite(fired) && fired > 0 ? dayFromMs(fired) : isDate(row.jobDate) ? dayNumber(row.jobDate) - 1 : null;
    if (day == null) continue;
    seen("confirmationCalls", day);
    const outcome = String(row.manualOutcome ?? row.aiOutcome ?? "").toLowerCase();
    const problem = outcome === "cancel" || outcome === "reschedule" || (outcome !== "confirmed" && (outcome === "no_answer" || outcome === "voicemail" || row.status === "no_answer"));
    if (problem) historyOf(row.phone10).confirmationProblems.push(day);
  }

  histories.forEach(history => {
    history.visits = Array.from(new Set(history.visits)).sort((a, b) => a - b);
    for (const list of [history.complaints, history.singleCancels, history.moves, history.confirmationProblems, history.wholeCancels]) list.sort((a, b) => a - b);
  });
  return { histories, coverage, historyStart, todayDay, monthly };
}

/** Which history each signal needs; a signal is only tested on snapshots after that history begins. */
const SIGNAL_SOURCE: Record<RiskSignalKey, RiskCoverageKey | null> = {
  complaint: "visitDetails", low_rating: "visitDetails", overdue: null, less_often: null, team_change: "visitDetails",
  new_customer: null, single_cancel: "singleCancels", rescheduled: "moves", confirmation: "confirmationCalls",
};

export type RiskSignalResult = {
  key: RiskSignalKey; label: string; points: number; testedFrom: string | null;
  withCount: number; withLeft: number; withRate: number | null;
  withoutCount: number; withoutLeft: number; withoutRate: number | null;
  /** How many times as often customers with the signal left (null = not enough data, or nobody without it left). */
  ratio: number | null;
  /** Enough data, and only customers WITH the signal left. */
  onlyWithSign: boolean;
};
export type RiskReport = {
  today: string;
  snapshots: { first: string; last: string; count: number };
  customers: number;
  pairs: number;
  left: number;
  baseRate: number | null;
  signals: RiskSignalResult[];
  tiers: Array<{ tier: RiskTier; count: number; left: number; rate: number | null }>;
  caught: { customersWhoLeft: number; noSnapshotBefore: number; flagged: number; red: number; medianDaysAhead: number | null; redThatLeft: number; redTotal: number };
  coverage: Array<{ key: RiskCoverageKey; label: string; from: string | null; rows: number }>;
  monthly: RiskMonthlyVisits;
  notes: string[];
  text: string;
};

const COVERAGE_LABEL: Record<RiskCoverageKey, string> = {
  visits: "Cleanings (Completed Jobs, team app and past schedule appointments combined)", visitDetails: "Team, rating and complaint notes per cleaning", complaints: "Complaint records",
  singleCancels: "Single cancelled or skipped appointments", moves: "Moved appointments", confirmationCalls: "Confirmation calls",
  wholeCancels: "Whole schedules cancelled",
};
const rate = (left: number, count: number) => count ? left / count : null;
const pct = (value: number | null) => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
/** Fewer pairs than this with a signal = too little data to give a ratio. */
const MIN_PAIRS_FOR_RATIO = 20;

/** The report itself (pure: no database). */
export function computeRiskReport({ histories, coverage, historyStart, todayDay, monthly = [] }: RiskHistories): RiskReport {
  const newest = todayDay - LEFT_WINDOW_DAYS;
  const snapshotDays = Array.from({ length: SNAPSHOT_COUNT }, (_, index) => newest - SNAPSHOT_EVERY_DAYS * index).reverse();
  const counts = RISK_SIGNALS.map(() => ({ withCount: 0, withLeft: 0, withoutCount: 0, withoutLeft: 0 }));
  const signalFrom = RISK_SIGNALS.map(signal => { const source = SIGNAL_SOURCE[signal.key]; return source ? coverage[source].from : historyStart; });
  const tierCounts: Record<RiskTier, { count: number; left: number }> = { red: { count: 0, left: 0 }, amber: { count: 0, left: 0 }, green: { count: 0, left: 0 } };
  let pairs = 0, left = 0;
  const customers = new Set<string>();
  const caught = { customersWhoLeft: 0, noSnapshotBefore: 0, flagged: 0, red: 0 };
  const daysAhead: number[] = [];

  histories.forEach((history, phone) => {
    // Per customer: every snapshot (to see whether they were flagged in the 90 days before they left) and the days they left.
    const seenSnapshots: Array<{ day: number; tier: RiskTier }> = [];
    const leaveDays = new Set<number>();
    for (const day of snapshotDays) {
      if (!isRegularOn(history, day)) continue;
      const snapshot = riskOn(history, day, historyStart);
      const leaveDay = leftAfter(history, day);
      const didLeave = leaveDay != null;
      pairs += 1; customers.add(phone);
      if (didLeave) left += 1;
      tierCounts[snapshot.tier].count += 1;
      if (didLeave) tierCounts[snapshot.tier].left += 1;
      RISK_SIGNALS.forEach((signal, index) => {
        const from = signalFrom[index];
        if (from == null || day < from) return;
        const bucket = counts[index];
        if (snapshot.signals[signal.key]) { bucket.withCount += 1; if (didLeave) bucket.withLeft += 1; }
        else { bucket.withoutCount += 1; if (didLeave) bucket.withoutLeft += 1; }
      });
      seenSnapshots.push({ day, tier: snapshot.tier });
      if (didLeave) leaveDays.add(leaveDay!);
    }
    leaveDays.forEach(leaveDay => {
      caught.customersWhoLeft += 1;
      const snapshots = seenSnapshots.filter(snapshot => snapshot.day <= leaveDay && snapshot.day >= leaveDay - LEFT_WINDOW_DAYS);
      const last = snapshots[snapshots.length - 1];
      if (!last) { caught.noSnapshotBefore += 1; return; }
      if (last.tier !== "green") caught.flagged += 1;
      if (last.tier === "red") caught.red += 1;
      const firstFlag = snapshots.find(snapshot => snapshot.tier !== "green");
      if (firstFlag) daysAhead.push(Math.max(0, leaveDay - firstFlag.day));
    });
  });

  const signals: RiskSignalResult[] = RISK_SIGNALS.map((signal, index) => {
    const bucket = counts[index];
    const withRate = rate(bucket.withLeft, bucket.withCount), withoutRate = rate(bucket.withoutLeft, bucket.withoutCount);
    const enough = bucket.withCount >= MIN_PAIRS_FOR_RATIO && withRate != null && withoutRate != null;
    const ratio = enough && withoutRate ? withRate! / withoutRate : null;
    const onlyWithSign = enough && withoutRate === 0 && withRate! > 0;
    return { key: signal.key, label: signal.label, points: signal.points, testedFrom: signalFrom[index] == null ? null : dateOfDay(Math.max(signalFrom[index]!, snapshotDays[0])), ...bucket, withRate, withoutRate, ratio, onlyWithSign };
  });
  const tiers = (["red", "amber", "green"] as const).map(tier => ({ tier, ...tierCounts[tier], rate: rate(tierCounts[tier].left, tierCounts[tier].count) }));
  const report: Omit<RiskReport, "text"> = {
    today: dateOfDay(todayDay),
    snapshots: { first: dateOfDay(snapshotDays[0]), last: dateOfDay(snapshotDays[snapshotDays.length - 1]), count: snapshotDays.length },
    customers: customers.size, pairs, left, baseRate: rate(left, pairs), signals, tiers,
    caught: { ...caught, medianDaysAhead: median(daysAhead), redThatLeft: tierCounts.red.left, redTotal: tierCounts.red.count },
    coverage: (Object.keys(coverage) as RiskCoverageKey[]).map(key => ({ key, label: COVERAGE_LABEL[key], from: coverage[key].from == null ? null : dateOfDay(coverage[key].from!), rows: coverage[key].rows })),
    monthly,
    notes: [
      `A cleaning counts if it is on the Completed Jobs list, in the team app's job records (not cancelled), or a LeadFlow schedule appointment on a past day that was not cancelled, skipped or moved.`,
      `"Left" = the whole schedule was cancelled (and not rebooked within 30 days), or no cleaning at all in the 90 days after the snapshot. Cancelling or skipping one cleaning is not "left".`,
      `A regular customer on a snapshot day = 3+ cleanings in the 120 days before, the latest within 60 days, schedule not cancelled. The same customer is counted once per snapshot.`,
      `Each signal is only tested on snapshots after its history begins (see "Tested from"). Ratios need at least ${MIN_PAIRS_FOR_RATIO} snapshots with the signal.`,
      `"No card on file" is not tested: past card status can't be reconstructed.`,
      `"Overdue" partly overlaps with "left" (a customer who is already overdue often has stopped), so its ratio is expected to be high; it still marks customers worth calling.`,
      `"Left" for a customer who stopped coming is dated to when their next cleaning was due.`,
      `Points (set from the 2026-12-11 report): overdue 4 = red; new customer 2 and complaint 2 = amber; the other signs score 0 because they showed no effect, but are still measured here.`,
    ],
  };
  return { ...report, text: formatRiskReport(report) };
}

/** The plain-text version for the Copy report button. */
export function formatRiskReport(report: Omit<RiskReport, "text">): string {
  const lines = [
    `SCHEDULE RISK CHECK — ${report.today}`,
    `Snapshots: ${report.snapshots.count}, every ${SNAPSHOT_EVERY_DAYS} days from ${report.snapshots.first} to ${report.snapshots.last}; outcome measured over the next ${LEFT_WINDOW_DAYS} days.`,
    `Regular customers checked: ${report.customers} (${report.pairs} customer-snapshots). Snapshots followed by leaving within 90 days: ${report.left} (${pct(report.baseRate)} — the normal leave rate).`,
    ``,
    `SIGNALS (leave rate with vs without the signal)`,
    ...report.signals.map(signal => `- ${signal.label} [${signal.points} pt${signal.points === 1 ? "" : "s"}]: with ${pct(signal.withRate)} (${signal.withLeft}/${signal.withCount}), without ${pct(signal.withoutRate)} (${signal.withoutLeft}/${signal.withoutCount}) → ${signal.onlyWithSign ? "only customers with it left" : signal.ratio == null ? "not enough data" : `${signal.ratio.toFixed(1)}× as often`}; tested from ${signal.testedFrom ?? "no data"}`),
    ``,
    `COMBINED SCORE (red = overdue; amber = new customer or complaint)`,
    ...report.tiers.map(tier => `- ${tier.tier}: ${tier.count} customer-snapshots, ${tier.left} left (${pct(tier.rate)})`),
    `- ${report.caught.customersWhoLeft} times a regular customer left. Of the ${report.caught.customersWhoLeft - report.caught.noSnapshotBefore} with a snapshot in the 90 days before: ${report.caught.flagged} (${pct(rate(report.caught.flagged, report.caught.customersWhoLeft - report.caught.noSnapshotBefore))}) were red or amber at the last one, ${report.caught.red} (${pct(rate(report.caught.red, report.caught.customersWhoLeft - report.caught.noSnapshotBefore))}) red.`,
    `- First flagged a median of ${report.caught.medianDaysAhead == null ? "—" : `${Math.round(report.caught.medianDaysAhead)} days (${(report.caught.medianDaysAhead / 7).toFixed(1)} weeks)`} before leaving.`,
    `- Of red customer-snapshots, ${report.caught.redThatLeft} of ${report.caught.redTotal} (${pct(rate(report.caught.redThatLeft, report.caught.redTotal))}) really left.`,
    ``,
    `HISTORY AVAILABLE`,
    ...report.coverage.map(item => `- ${item.label}: ${item.rows} records${item.from ? `, from ${item.from}` : ", none"}`),
    ``,
    `CLEANINGS PER MONTH (one per customer per day: Completed Jobs / team app / schedule → combined)`,
    ...report.monthly.map(row => `- ${row.month}: ${row.completedJobs} / ${row.teamApp} / ${row.schedule} → ${row.combined}`),
    ``,
    `NOTES`,
    ...report.notes.map(note => `- ${note}`),
  ];
  return lines.join("\n");
}

export async function runScheduleRiskCheck(db: Db, nowMs = Date.now()) {
  const started = Date.now();
  const report = computeRiskReport(await readRiskHistories(db, nowMs));
  return { ...report, tookMs: Date.now() - started };
}
