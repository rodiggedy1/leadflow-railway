/**
 * Start driving / Running late helpers for the team portal (owner, 2026-12-26: "a lot of teams do not hit ETA").
 * The street address shows once the team starts driving; entry details and instructions once they arrive.
 */

/** Minutes a team can pick when they start driving. */
export const ETA_CHOICES = [10, 15, 20, 30, 45, 60] as const;
/** Minutes a team can add with Running late. */
export const LATE_CHOICES = [10, 15, 20, 30] as const;
/** Leave-by time = job time minus this many minutes. */
export const LEAVE_BY_MINUTES = 25;

/** Google Maps driving directions (Google's documented link format), or null when the job has no address. */
export function directionsUrl(address: string | null | undefined) {
  const value = String(address ?? "").trim();
  return value ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(value)}&travelmode=driving` : null;
}

/** The place line on a card: the town until the team starts driving, then the full address. */
export function placeLine(job: { address: string; area?: string; addressLocked?: boolean }) {
  if (job.addressLocked) return job.area || "Area not on file";
  return job.address || "Address pending";
}

function clock(ms: number) {
  return new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true });
}

/** The clock time `minutes` from now (shown under each ETA tile). */
export function clockIn(minutes: number, fromMs = Date.now()) {
  return clock(fromMs + minutes * 60_000);
}

/** The new arrival time after Running late: the time already given (or now, if it has passed) plus the minutes. */
export function lateClock(currentEta: number | null | undefined, addMinutes: number, nowMs = Date.now()) {
  return clock(Math.max(currentEta ?? 0, nowMs) + addMinutes * 60_000);
}

/** "10:00 AM" → "9:35 AM". Null when the job time can't be read. */
export function leaveBy(time: string | null | undefined) {
  const match = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(String(time ?? "").trim());
  if (!match) return null;
  let minutes = ((Number(match[1]) % 12) + (match[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + Number(match[2]) - LEAVE_BY_MINUTES;
  if (minutes < 0) minutes += 24 * 60;
  const hours = Math.floor(minutes / 60);
  return `${hours % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

/** Statuses where the team is at the home (entry details and instructions are open). */
export const AT_HOME_STATUSES = ["arrived", "in_progress", "finishing_up", "wrapping_up", "issue_at_property"];
/** Statuses where the team is driving to the home. */
export const DRIVING_STATUSES = ["on_the_way", "running_late"];
