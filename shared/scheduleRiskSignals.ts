/**
 * Cancellation-risk signals (owner-approved 2026-12-11, step 2 part A). Pure rules, the same ones the Risk check report
 * tests against history and that part B will later put on the schedule cards. Every signal is computed only from what
 * was known ON the given day (nothing after it), so the history check cannot "cheat" by looking ahead.
 *
 * Days are whole-day numbers (days since 1970-01-01, see dayNumber); times in milliseconds are turned into days first.
 */
export const DAY_MS = 86_400_000;
export const dayNumber = (date: string) => Math.floor(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / DAY_MS);
/** The (New York) calendar day of a moment; a fixed 5-hour offset is close enough for whole-day rules. */
export const dayFromMs = (ms: number) => Math.floor((ms - 5 * 3_600_000) / DAY_MS);
export const dateOfDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** Everything the rules need about one customer (one phone number), oldest first. */
export type RiskHistory = {
  /** Days with a completed cleaning (one per day). */
  visits: number[];
  /** Team, rating and complaint note per cleaning day, where known. */
  visitDetails: Map<number, { team: string | null; rating: number | null; complaintNote: boolean }>;
  /** Complaint records (automatic quality records), by day reported. */
  complaints: number[];
  /** Single appointments cancelled or skipped (not the whole schedule), by day. */
  singleCancels: number[];
  /** Appointments moved (staff, Day Board, customer or AI), by day. */
  moves: number[];
  /** Confirmation-call problems, by day of the call. */
  confirmationProblems: number[];
  /** Whole schedule cancelled ("cancel all future cleanings"), by day; only cancellations still in place today. */
  wholeCancels: number[];
};

export type RiskSignalKey = "complaint" | "low_rating" | "overdue" | "less_often" | "team_change" | "new_customer" | "single_cancel" | "rescheduled" | "confirmation";
/**
 * Points set from the owner's real risk-check report (2026-12-11, part B): overdue regulars left 6.9× as often (red on
 * its own), new customers 4.9× (amber), complaints kept as amber on judgment until they have 3 months of history.
 * The other signs showed no effect (0.6×–0.8×), so they score 0 but are still measured by the report.
 */
export const RISK_SIGNALS: Array<{ key: RiskSignalKey; label: string; points: number }> = [
  { key: "complaint", label: "Complaint in the last 90 days", points: 2 },
  { key: "low_rating", label: "Rated a cleaning 3★ or less in the last 6 months", points: 0 },
  { key: "overdue", label: "Overdue: much longer than their usual gap since the last cleaning", points: 4 },
  { key: "less_often", label: "Booking less often than before", points: 0 },
  { key: "team_change", label: "Last cleaning by a different team from their usual one", points: 0 },
  { key: "new_customer", label: "New customer (first 4 cleanings)", points: 2 },
  { key: "single_cancel", label: "Cancelled or skipped a single cleaning in the last 60 days", points: 0 },
  { key: "rescheduled", label: "Moved a cleaning in the last 30 days", points: 0 },
  { key: "confirmation", label: "Confirmation-call problem in the last 30 days", points: 0 },
];
export const RED_POINTS = 4;
export const AMBER_POINTS = 2;
export type RiskTier = "red" | "amber" | "green";

export const REGULAR_LOOKBACK_DAYS = 120;
export const REGULAR_MIN_VISITS = 3;
export const REGULAR_MAX_DAYS_SINCE_VISIT = 60;
export const LEFT_WINDOW_DAYS = 90;
export const CHANGED_MIND_DAYS = 30;

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const within = (days: number[], from: number, to: number) => days.some(day => day > from && day <= to);
const countWithin = (days: number[], from: number, to: number) => days.filter(day => day > from && day <= to).length;

/** Visits on or before the day (the list is oldest first). */
function visitsUpTo(history: RiskHistory, day: number) {
  let end = history.visits.length;
  while (end > 0 && history.visits[end - 1] > day) end -= 1;
  return history.visits.slice(0, end);
}

/** Had the whole schedule been cancelled (and not followed by another cleaning) by this day? */
function cancelledBy(history: RiskHistory, day: number) {
  return history.wholeCancels.some(cancel => cancel <= day && !history.visits.some(visit => visit > cancel && visit <= day));
}

/** A regular customer on this day: 3+ cleanings in the last 120 days, the latest within 60 days, schedule not cancelled. */
export function isRegularOn(history: RiskHistory, day: number): boolean {
  const prior = visitsUpTo(history, day);
  const last = prior.at(-1);
  if (last == null || day - last > REGULAR_MAX_DAYS_SINCE_VISIT) return false;
  if (prior.filter(visit => visit > day - REGULAR_LOOKBACK_DAYS).length < REGULAR_MIN_VISITS) return false;
  return !cancelledBy(history, day);
}

export type RiskSnapshot = {
  signals: Record<RiskSignalKey, boolean>; points: number; tier: RiskTier; usualGapDays: number; daysSinceLast: number;
  /** Days past when the next cleaning was due (0 when not late). */
  daysPastDue: number;
  /** Cleanings on or before the day. */
  visitCount: number;
};

/** The signals on a given day, from what was known by the end of that day. `historyStart` is the first day data exists for. */
export function riskOn(history: RiskHistory, day: number, historyStart: number): RiskSnapshot {
  const prior = visitsUpTo(history, day);
  const gaps = prior.slice(1).map((visit, index) => visit - prior[index]).filter(gap => gap > 0);
  const recentGaps = gaps.slice(-6);
  const usualGapDays = median(recentGaps);
  const last = prior.at(-1) ?? day;
  const daysSinceLast = day - last;

  const lastThree = gaps.slice(-3), before = gaps.slice(-9, -3);
  const lessOften = lastThree.length === 3 && before.length >= 3 && median(lastThree) >= 1.5 * median(before) && median(lastThree) - median(before) >= 7;

  const details = (from: number) => prior.filter(visit => visit > from).map(visit => history.visitDetails.get(visit)).filter(Boolean) as Array<{ team: string | null; rating: number | null; complaintNote: boolean }>;
  const lastDetail = history.visitDetails.get(last);
  const earlierTeams = prior.slice(-11, -1).map(visit => history.visitDetails.get(visit)?.team).filter((team): team is string => Boolean(team));
  const teamCounts = new Map<string, number>();
  earlierTeams.forEach(team => teamCounts.set(team, (teamCounts.get(team) ?? 0) + 1));
  const usualTeam = earlierTeams.length >= 3 ? Array.from(teamCounts.entries()).sort((a, b) => b[1] - a[1])[0][0] : null;

  const signals: Record<RiskSignalKey, boolean> = {
    complaint: within(history.complaints, day - 90, day) || details(day - 90).some(detail => detail.complaintNote),
    low_rating: details(day - 180).some(detail => detail.rating != null && detail.rating <= 3),
    overdue: usualGapDays > 0 && daysSinceLast > Math.max(1.5 * usualGapDays, usualGapDays + 7),
    less_often: lessOften,
    team_change: Boolean(usualTeam && lastDetail?.team && lastDetail.team.trim().toLowerCase() !== usualTeam.trim().toLowerCase()),
    new_customer: prior.length <= 4 && (prior[0] ?? day) - historyStart >= 60,
    single_cancel: within(history.singleCancels, day - 60, day),
    rescheduled: countWithin(history.moves, day - 30, day) >= 1,
    confirmation: within(history.confirmationProblems, day - 30, day),
  };
  const points = RISK_SIGNALS.reduce((sum, signal) => sum + (signals[signal.key] ? signal.points : 0), 0);
  return { signals, points, tier: points >= RED_POINTS ? "red" : points >= AMBER_POINTS ? "amber" : "green", usualGapDays, daysSinceLast,
    daysPastDue: usualGapDays > 0 ? Math.max(0, Math.round(daysSinceLast - usualGapDays)) : 0, visitCount: prior.length };
}

/**
 * Did the customer leave in the 90 days after this day? Left = the whole schedule was cancelled (and they didn't book
 * again within 30 days), or no cleaning at all in those 90 days. Returns the day they left, or null.
 */
export function leftAfter(history: RiskHistory, day: number): number | null {
  const end = day + LEFT_WINDOW_DAYS;
  const cancel = history.wholeCancels.find(cancel => cancel > day && cancel <= end && !history.visits.some(visit => visit > cancel && visit <= cancel + CHANGED_MIND_DAYS));
  if (cancel != null) return cancel;
  if (history.visits.some(visit => visit > day && visit <= end)) return null;
  // Stopped coming: they "left" when their next cleaning was due (the same day whichever snapshot looks at them; it can
  // be before the snapshot day when they were already overdue on it).
  const prior = visitsUpTo(history, day);
  const gaps = prior.slice(1).map((visit, index) => visit - prior[index]).filter(gap => gap > 0);
  return (prior.at(-1) ?? day) + Math.round(median(gaps.slice(-6)) || 14);
}

/** The same rules for one appointment: what was known before its day, measured on its day (its own cleaning not counted). */
export function riskForAppointment(history: RiskHistory, day: number, historyStart: number): RiskSnapshot {
  return riskOn({ ...history, visits: history.visits.filter(visit => visit < day) }, day, historyStart);
}

/** A regular who has lapsed: 3+ cleanings in the 120 days before their last one, the last within 120 days, overdue
 *  today, and the schedule not cancelled since. These are the customers worth a call. */
export function isOverdueRegular(history: RiskHistory, day: number, historyStart: number): RiskSnapshot | null {
  const prior = visitsUpTo(history, day);
  const last = prior.at(-1);
  if (last == null || day - last > REGULAR_LOOKBACK_DAYS) return null;
  if (prior.filter(visit => visit > last - REGULAR_LOOKBACK_DAYS).length < REGULAR_MIN_VISITS) return null;
  if (cancelledBy(history, day)) return null;
  const snapshot = riskOn(history, day, historyStart);
  return snapshot.signals.overdue ? snapshot : null;
}
