// Pure helpers for the Baseboard Metrics "today" section. No data fetching here: every number comes from an
// existing read-only endpoint (leadflowJobs.dashboardOverview, bookings.todayStats, metrics.getOverview,
// leads.getUnansweredCsCount). Kept separate so the maths can be tested offline.

export const BB_TIME_ZONE = "America/New_York";

/** Today's date in Eastern time as YYYY-MM-DD (same day the Operations Dashboard uses). */
export function easternIsoDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: BB_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** "Thursday, December 17" in Eastern time. */
export function easternLongDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: BB_TIME_ZONE, weekday: "long", month: "long", day: "numeric" }).format(now);
}

export function greetingFor(now: Date = new Date()): "Good morning" | "Good afternoon" | "Good evening" {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: BB_TIME_ZONE, hour: "numeric", hourCycle: "h23" }).format(now));
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

export function firstName(name: string | null | undefined): string {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first || "";
}

export function formatDollars(amount: number): string {
  return amount.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export function formatCents(cents: number): string {
  return formatDollars(Math.round(cents / 100));
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Field statuses that mean a team is working on the visit right now (same list the Operations Dashboard uses). */
export const IN_PROGRESS_STATUSES = ["on_the_way", "arrived", "in_progress", "running_late", "wrapping_up", "issue_at_property"] as const;

export type TodayJob = { jobStatus: string | null | undefined };

export type OperationsSplit = {
  total: number;
  completed: number;
  inProgress: number;
  upcoming: number;
  completedPct: number;
  inProgressPct: number;
};

/** Splits today's (already filtered, non-cancelled) visits into completed / in progress / upcoming. */
export function splitOperations(jobs: TodayJob[]): OperationsSplit {
  const total = jobs.length;
  let completed = 0;
  let inProgress = 0;
  for (const job of jobs) {
    const status = job.jobStatus ?? "";
    if (status === "completed") completed += 1;
    else if ((IN_PROGRESS_STATUSES as readonly string[]).includes(status)) inProgress += 1;
  }
  const upcoming = Math.max(0, total - completed - inProgress);
  const pct = (part: number) => (total > 0 ? Math.round((part / total) * 10000) / 100 : 0);
  return { total, completed, inProgress, upcoming, completedPct: pct(completed), inProgressPct: pct(inProgress) };
}

export type SourceRow = { source: string; leads: number; booked: number };

/** Lead sources for today, busiest first, without empty rows. */
export function todaySources(rows: SourceRow[], limit = 4): SourceRow[] {
  return rows
    .filter((row) => Number(row.leads) > 0)
    .sort((a, b) => b.leads - a.leads || a.source.localeCompare(b.source))
    .slice(0, limit);
}

/** "9:24 AM" in Eastern time. */
export function easternTime(value: string | number | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: BB_TIME_ZONE, hour: "numeric", minute: "2-digit" }).format(date);
}

/** "booking_confirmed" → "Booking confirmed". */
export function eventLabel(eventType: string | null | undefined): string {
  const words = (eventType ?? "").replace(/[_-]+/g, " ").trim();
  if (!words) return "Activity";
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/**
 * Figures the prototype shows that LeadFlow has no data source for yet. The owner asked (2026-12-17) to keep the
 * prototype's sample numbers for these until real sources exist; the page labels them as samples.
 */
export const BASEBOARD_SAMPLE_FIGURES = {
  aiActions: 47,
  aiHandledAutonomously: 42,
  tasksAwaitingReview: 12,
  pendingApprovals: 3,
  taskBadge: 13,
  aiWorkforceRows: [
    { label: "Customer replies", value: 23 },
    { label: "Bookings", value: 8 },
    { label: "Scheduling changes", value: 6 },
    { label: "Other actions", value: 10 },
  ],
} as const;
