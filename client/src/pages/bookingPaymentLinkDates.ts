/**
 * Apple Pay's "billed on" date for the booking payment link page (owner report 2026-12-03: a cleaning earlier today crashed
 * the page, because Apple Pay only accepts a future date). Returns noon on the cleaning day when that is at least an hour
 * away; otherwise null, and the page leaves the optional billing date out. No import, so it can be tested offline.
 */
export function applePayBillingDate(cleaningDate: string | null | undefined, now: number = Date.now()): Date | null {
  if (!cleaningDate || !/^\d{4}-\d{2}-\d{2}$/.test(cleaningDate)) return null;
  const date = new Date(`${cleaningDate}T12:00:00`);
  return Number.isFinite(date.getTime()) && date.getTime() > now + 60 * 60 * 1000 ? date : null;
}
