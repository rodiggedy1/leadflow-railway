/**
 * Field management and the ETA call check stop overnight (10:55 PM – 6:00 AM ET) by design.
 * At 6:00 and 6:05 AM the watchdog would still see last night's 10:55 PM run and post a false
 * "has not run in 425 minutes" card, so it skips those two checks and starts at 6:10 AM ET
 * (owner, 2026-12-19).
 */
export function isWatchdogMorningWarmup(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  return hour === 6 && minute < 10;
}
