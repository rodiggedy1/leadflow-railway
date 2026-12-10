/**
 * Past visits are locked (owner, 2026-12-10): "make sure past jobs can no longer be changed even if not marked completed".
 * A past visit is one dated before today in New York, completed or not. Today's visits stay editable.
 * Still allowed on past visits: team app progress/completion/photos, payments, payroll, reviews and automatic jobs.
 */
export const PAST_VISIT_MESSAGE = "This visit is in the past and can't be changed.";

/** Today's date (YYYY-MM-DD) in New York. */
export function easternToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** True when the visit's date is before today in New York. */
export function isPastVisitDate(jobDate: string | null | undefined, today: string = easternToday()): boolean {
  return typeof jobDate === "string" && jobDate.length > 0 && jobDate < today;
}
