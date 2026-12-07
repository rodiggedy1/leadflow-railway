/**
 * Apple Pay's "billed on" date for the booking payment link page (owner report 2026-12-03: a cleaning earlier today crashed
 * the page, because Apple Pay only accepts a future date). Noon on the cleaning day when that is at least an hour away;
 * otherwise (a cleaning earlier today or already past, or no upcoming cleaning) 24 hours from now. No import, so it can be
 * tested offline.
 */
export function walletBillingDate(cleaningDate: string | null | undefined, now: number = Date.now()): Date {
  if (cleaningDate && /^\d{4}-\d{2}-\d{2}$/.test(cleaningDate)) {
    const date = new Date(`${cleaningDate}T12:00:00`);
    if (Number.isFinite(date.getTime()) && date.getTime() > now + 60 * 60 * 1000) return date;
  }
  return new Date(now + 24 * 60 * 60 * 1000);
}
