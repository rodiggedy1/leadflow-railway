// Release 1 of the Launch27 migration (owner-approved 2026-11-30): the safety rules that must stay in the code.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("Release 1 safety rules", () => {
  it("the nightly recurring-visit run does nothing unless the owner switched it on (off by default)", () => {
    const cron = read("./internalCron.ts"), horizon = read("./nativeRecurrenceHorizon.ts"), settings = read("./settingsRouter.ts");
    expect(cron).toContain('const summary = await runNativeRecurrenceIfEnabled(db, "nightly");');
    expect(horizon).toContain("if (!await nativeRecurrenceEnabled(db)) return null;");
    expect(settings).toMatch(/key: "nativeRecurrenceHorizon",\s+value: "false",/);
    expect(settings).toContain('if (!summary) throw new Error("Recurring visits are switched off. Turn them on first.");');
    // The old end-of-day worker stays unscheduled.
    expect(cron).not.toContain("runLeadflowJobRecurrenceCron");
  });

  it("the run never fills a date that already has a visit of the booking, and continues past skipped dates", () => {
    const horizon = read("./nativeRecurrenceHorizon.ts");
    expect(horizon).toContain("const sameDay = rows.filter(row => row.jobDate === next);");
    expect(horizon).toMatch(/if \(sameDay\.length\) \{[\s\S]*?cursor = next;\s+continue;\s+\}/);
  });

  it("classic payroll stays Launch27-only, and the Launch27 stale cleanup never deletes rows fed from native visits", () => {
    const payroll = read("./legacyPayrollProcedures.ts"), quality = read("./qualityRouter.ts");
    expect(payroll.match(/\$\{cleanerJobs\.bookingId\} IS NULL OR \$\{cleanerJobs\.bookingId\} > 0/g)?.length).toBe(2);
    expect(quality).toContain("notInArray(cleanerJobs.bookingId, freshBookingIds), sql`${cleanerJobs.bookingId} > 0`)");
    expect(quality).toContain("sql`(${cleanerJobs.bookingId} IS NULL OR ${cleanerJobs.bookingId} > 0)`)");
  });

  it("the public /book frequencies are unchanged; tri-weekly exists only for native booking edits", () => {
    expect(read("../shared/booking.ts")).not.toContain("triweekly");
    expect(read("../shared/publicBookingPricing.ts")).not.toContain("triweekly");
    expect(read("./bookingsRouter.ts")).toContain('"triweekly", // native bookings only');
    // Every 4 weeks (owner, 2026-11-30): native bookings only; the public form, the internal booking form and checkout are unchanged.
    expect(read("./bookingsRouter.ts")).toContain('"fourweekly", // every 28 days, same weekday: native bookings only');
    for (const file of ["../shared/booking.ts", "../shared/publicBookingPricing.ts", "./bookingPaymentTargetService.ts", "./bookingCashAppRouter.ts",
      "../client/src/pages/Book.tsx", "../client/src/components/internal-booking/InternalPublicBook.tsx"]) expect(read(file)).not.toMatch(/fourweekly|four-weekly/i);
  });

  it("whole-booking edits only touch visits from today on that are still active", () => {
    const lifecycle = read("./bookingLifecycleService.ts");
    expect(lifecycle).toContain('const OPEN_VISIT_STATUSES = ["assigned", "unassigned"];');
    expect(lifecycle).toContain("const open = concerned.filter(row => isOpenVisit(row, today));");
    expect(lifecycle).toContain("for (const row of open) await tx.update(leadflowJobs).set(values).where(eq(leadflowJobs.id, row.id));");
    expect(lifecycle).not.toMatch(/\.where\(eq\(leadflowJobs\.bookingId, booking\.id\)\);\s+return;/);
  });
});
