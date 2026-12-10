// Past visits are locked (owner, 2026-12-10): "make sure past jobs can no longer be changed even if not marked completed".
// Offline: fake databases only. Nothing is sent.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { easternToday, isPastVisitDate, PAST_VISIT_MESSAGE } from "./pastVisitLock";
import { cancelCanonicalBookingInTransaction } from "./bookingCancellationService";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
afterEach(() => vi.useRealTimers());

describe("today in New York", () => {
  it("uses New York's date, not the server's", () => {
    expect(easternToday(new Date("2026-12-10T03:30:00Z"))).toBe("2026-12-09");   // 10:30 PM Dec 9 in New York
    expect(easternToday(new Date("2026-12-10T05:30:00Z"))).toBe("2026-12-10");
  });
  it("a visit before today is past; today and later are not; completed or not does not matter", () => {
    expect(isPastVisitDate("2026-12-09", "2026-12-10")).toBe(true);
    expect(isPastVisitDate("2026-12-10", "2026-12-10")).toBe(false);
    expect(isPastVisitDate("2026-12-11", "2026-12-10")).toBe(false);
    expect(isPastVisitDate(null, "2026-12-10")).toBe(false);
    expect(PAST_VISIT_MESSAGE).toBe("This visit is in the past and can't be changed.");
  });
});

describe("cancelling a whole booking leaves past visits as they are", () => {
  it("only visits dated today or later are cancelled", async () => {
    const dialect = new MySqlDialect();
    const updates: Array<{ table: string; where: string; params: unknown[] }> = [];
    const tx: any = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: 7 }] }) }) }),
      update: (table: any) => ({ set: () => ({ where: async (condition: any) => {
        const query = dialect.sqlToQuery(condition);
        updates.push({ table: table[Symbol.for("drizzle:Name")], where: query.sql, params: query.params });
      } }) }),
    };
    await cancelCanonicalBookingInTransaction(tx, 7, new Date("2026-12-10T15:00:00Z"));
    const visits = updates.find(update => update.table === "leadflow_jobs")!;
    expect(visits.where).toContain("`jobDate` >= ?");
    expect(visits.params).toEqual([7, "2026-12-10"]);
  });
});

describe("every staff, AI and customer change path refuses a past visit", () => {
  it("Cancel with confirmation and Reinstate (Booking CRM)", () => {
    const text = source("./bookingCancelReinstateService.ts");
    expect(text).toContain('if (job && job.jobDate < input.today) fail("BAD_REQUEST", PAST_VISIT_MESSAGE);');
    expect(text).toContain('if (booking.requestedLocalDate < input.today) fail("BAD_REQUEST", PAST_VISIT_MESSAGE);');
    expect(text).toContain("jobs.filter(row => takesPlace(row) && row.jobDate >= from && row.jobDate >= input.today)");
    expect(text).toContain("jobs.filter(row => takesPlace(row) && row.jobDate >= input.today)");
    expect(text).toContain("for (const row of chosen) if (row.jobDate < input.today) fail(\"BAD_REQUEST\"");
    expect(text).not.toContain("row.id === job?.id))");       // the old one-past-appointment exception is gone
  });
  it("Day Board: cancel and frequency change", () => {
    const text = source("./leadflowJobsRouter.ts");
    expect(text).toContain("if (isPastVisitDate(job.jobDate)) throw new TRPCError({ code: \"BAD_REQUEST\", message: PAST_VISIT_MESSAGE });");
    expect(text).toContain("if (input.frequency && input.frequency !== job.frequency && isPastVisitDate(job.jobDate))");
  });
  it("Edit price, added services and the customer portal note", () => {
    expect(source("./nativeBookingManualAmountService.ts")).toContain("if (selected.date < (options.today ?? easternToday())) throw new TRPCError({ code: \"BAD_REQUEST\", message: PAST_VISIT_MESSAGE });");
    const upsells = source("./bookingUpsellEngine.ts");
    expect(upsells).toContain("if (current && current.jobDate >= today) await");
    expect(upsells).toContain("gte(leadflowJobs.jobDate, today)");
    expect(source("./customerPortalRouter.ts")).toContain("if (isPastVisitDate(rows[0].jobDate)) throw new Error(PAST_VISIT_MESSAGE);");
  });
  it("what stays allowed on past visits is not touched: team app completion, payments, payroll, reviews", () => {
    for (const path of ["./cleanerPortalSignoffRouter.ts", "./teamPayRouter.ts", "./teamAppFieldJobStatus.ts", "./nativeCompletedJobsFeed.ts"])
      expect(source(path), path).not.toContain("pastVisitLock");
  });
});

describe("the one-time Ava Ford correction runs at startup and sends nothing", () => {
  it("is started once after boot, outside Preview mode", () => {
    const index = source("./_core/index.ts");
    const start = index.indexOf('import("../avaFordVisitCorrection").then(m => m.runAvaFordVisitCorrectionAtStartup())');
    expect(start).toBeGreaterThan(index.indexOf("if (ENV.isPreviewMode) {"));
    expect(start).toBeGreaterThan(index.indexOf("} else {", index.indexOf("if (ENV.isPreviewMode) {")));
    expect(start).toBeLessThan(index.indexOf("startInternalCron();"));
  });
  it("uses only helpers that send nothing (no review text, no new-assignment text)", () => {
    const text = source("./avaFordVisitCorrection.ts");
    expect(text).toContain("reconcileNativeFieldJobs(dates, by)");
    expect(text).toContain('mirrorTeamAppStatus(visit, "completed")');
    expect(text).toContain("addNativeCompletedVisits(database, date)");
    for (const forbidden of ["sendSms", "sendLeadflowCompletionReviewSms", "refreshNativeOperations", "completeAfterSignoff", "openphone", "twilio"])
      expect(text, forbidden).not.toContain(forbidden);
  });
});
