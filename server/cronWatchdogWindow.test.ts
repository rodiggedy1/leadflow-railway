import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { isWatchdogMorningWarmup } from "./cronWatchdogWindow";

// Winter (EST, UTC-5): 6:00 AM ET = 11:00 UTC. Summer (EDT, UTC-4): 6:00 AM ET = 10:00 UTC.
describe("watchdog skips the first two morning checks", () => {
  it("skips 6:00 and 6:05 AM ET (winter)", () => {
    expect(isWatchdogMorningWarmup(new Date("2026-12-19T11:00:00Z"))).toBe(true);
    expect(isWatchdogMorningWarmup(new Date("2026-12-19T11:05:00Z"))).toBe(true);
    expect(isWatchdogMorningWarmup(new Date("2026-12-19T11:09:59Z"))).toBe(true);
  });

  it("skips 6:00 and 6:05 AM ET (summer)", () => {
    expect(isWatchdogMorningWarmup(new Date("2026-07-01T10:00:00Z"))).toBe(true);
    expect(isWatchdogMorningWarmup(new Date("2026-07-01T10:05:00Z"))).toBe(true);
  });

  it("checks as before from 6:10 AM ET and the rest of the day", () => {
    expect(isWatchdogMorningWarmup(new Date("2026-12-19T11:10:00Z"))).toBe(false); // 6:10 AM
    expect(isWatchdogMorningWarmup(new Date("2026-07-01T10:10:00Z"))).toBe(false); // 6:10 AM summer
    expect(isWatchdogMorningWarmup(new Date("2026-12-19T17:00:00Z"))).toBe(false); // noon
    expect(isWatchdogMorningWarmup(new Date("2026-12-20T03:55:00Z"))).toBe(false); // 10:55 PM
    expect(isWatchdogMorningWarmup(new Date("2026-12-19T10:55:00Z"))).toBe(false); // 5:55 AM
    expect(isWatchdogMorningWarmup(new Date("2026-12-19T23:05:00Z"))).toBe(false); // 6:05 PM
  });

  it("only the watchdog uses the skip; field management itself still runs at 6:00 AM", () => {
    const src = readFileSync(resolve(__dirname, "internalCron.ts"), "utf8");
    const calls = src.match(/isWatchdogMorningWarmup\(\)/g) ?? [];
    expect(calls.length).toBe(1);
    const skipAt = src.indexOf("if (isWatchdogMorningWarmup()) return;");
    const watchdogAt = src.indexOf('await checkCronWatchdog(db, "field-mgmt"');
    expect(skipAt).toBeGreaterThan(0);
    expect(watchdogAt).toBeGreaterThan(skipAt);
    // Nothing else sits between the skip and the watchdog checks.
    expect(src.slice(skipAt, watchdogAt)).not.toContain("cron.schedule(");
    // Same schedule, same thresholds, same cards as before.
    expect(src).toContain('await checkCronWatchdog(db, "field-mgmt", 10 * 60 * 1000, "field_mgmt_watchdog", "Field Management cron");');
    expect(src).toContain('await checkCronWatchdog(db, "eta-call-trigger", 6 * 60 * 1000, "eta_trigger_watchdog", "ETA Call Trigger");');
  });
});
