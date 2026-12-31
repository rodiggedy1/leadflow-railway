// Schedule = Booking CRM (owner, 2026-12-30): "the same jobs on booking crm should be on schedule". Offline: fake database,
// invented data, nothing sent or written anywhere.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const placeNative = vi.fn();
const transaction = vi.fn();
vi.mock("./db", () => ({ getDb: async () => ({ transaction }) }));
vi.mock("./bookingLifecycleService", () => ({
  placeNativeBookingOnSchedule: (...args: unknown[]) => placeNative(...args),
  placeableWithoutTeam: (row: { status: string; source: string; requestedLocalDate: string; bookedByAgentId: number | null }, today: string) =>
    row.source !== "launch27_migration" && row.requestedLocalDate >= today
    && ["needs_attention", "confirmed", "pending_payment"].includes(row.status),
}));
vi.mock("./cleanerPortalUpdates", () => ({ broadcastCleanerPortalJobsChanged: vi.fn() }));
vi.mock("./nativeOperationsRefresh", () => ({ refreshNativeOperations: vi.fn(async () => undefined) }));
vi.mock("./leadflowJobsService", () => ({ getEasternBusinessDate: () => "2026-12-30" }));

import { placeBookedBookingOnSchedule, PLACEMENT_RETRY_WAITS_MS } from "./bookingSchedulePlacement";
import { readBookingsWithoutVisit, countedByBookingCrm } from "./scheduleBookingsWithoutVisit";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("putting a booked booking on the schedule tries again after a failure", () => {
  beforeEach(() => { transaction.mockReset(); placeNative.mockReset(); });

  it("a booking whose first try fails still lands on the schedule", async () => {
    transaction.mockRejectedValueOnce(new Error("write conflict")).mockImplementation(async (fn: (tx: unknown) => unknown) => fn("tx"));
    placeNative.mockResolvedValue(true);
    const waits: number[] = [];
    expect(await placeBookedBookingOnSchedule(41, { sleep: async ms => { waits.push(ms); } })).toBe(true);
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([PLACEMENT_RETRY_WAITS_MS[0]]);
  });

  it("tries 3 times in all, then reports the failure as before", async () => {
    transaction.mockRejectedValue(new Error("database down"));
    const waits: number[] = [];
    await expect(placeBookedBookingOnSchedule(42, { sleep: async ms => { waits.push(ms); } })).rejects.toThrow("database down");
    expect(transaction).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([...PLACEMENT_RETRY_WAITS_MS]);
  });

  it("a booking that should not be placed (no error) is not retried and gets no appointment", async () => {
    transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn("tx"));
    placeNative.mockResolvedValue(false);
    expect(await placeBookedBookingOnSchedule(43, { sleep: async () => { throw new Error("must not wait"); } })).toBe(false);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});

describe("every booking is real, paid or not (owner, 2026-12-31)", () => {
  it("the rule: an unpaid booking is placed like any other, with or without a staff booked-by", () => {
    const lifecycle = read("./bookingLifecycleService.ts");
    expect(lifecycle).toContain('const BOOKED_STATUSES = new Set(["needs_attention", "confirmed", "pending_payment"]);');
    expect(lifecycle).toContain("return BOOKED_STATUSES.has(booking.status);");
    expect(read("./unscheduledBookingsService.ts")).toContain('inArray(bookings.status, ["needs_attention", "confirmed", "pending_payment"]),');
  });
  it("website and booking-link bookings are put on the schedule when made, and their visit follows the customer's edits", () => {
    expect(read("./bookingPaymentTargetService.ts")).toContain('(await import("./bookingSchedulePlacement")).placeOnScheduleWhenBooked(persisted.bookingId);');
    const funnel = read("./bookingFunnelRouter.ts");
    expect(funnel).toContain('if (funnel.stage !== "booked") (await import("./bookingSchedulePlacement")).followCustomerLinkEditWhenSaved(persisted.bookingId);');
    expect(funnel.split("followCustomerLinkEditWhenSaved(persisted.bookingId)")).toHaveLength(3);
  });
});

describe("the Schedule reads Booking CRM's bookings that have no appointment", () => {
  const row = (id: number, status: string, extra: Partial<Record<string, unknown>> = {}) => ({ id, publicBookingNumber: `MIB-${id}`, customerName: "Casey Lark",
    address: "1 Invented Way", serviceName: "Standard Cleaning", requestedLocalDate: "2026-12-31", requestedLocalTime: "09:00", status,
    source: "popup", bookedByAgentId: null, ...extra });
  function fakeDb(rows: unknown[]) {
    const calls: string[] = [];
    const chain: Record<string, (...args: unknown[]) => unknown> = {};
    for (const name of ["select", "from", "where", "orderBy"]) chain[name] = () => { calls.push(name); return chain; };
    chain.limit = (count: unknown) => { calls.push(`limit:${count}`); return Promise.resolve(rows); };
    return { db: chain as never, calls };
  }

  it("counts the same bookings Booking CRM counts, and says which can be put on the schedule", async () => {
    const { db, calls } = fakeDb([row(1, "needs_attention"), row(2, "confirmed"), row(3, "pending_payment"), row(4, "pending_payment", { bookedByAgentId: 7 }),
      row(5, "cancelled"), row(6, "canceled"), row(7, "skipped"), row(8, "rescheduled"), row(9, "missing_from_launch27"), row(10, "completed")]);
    const result = await readBookingsWithoutVisit(db, "2026-12-31");
    expect(result.map(item => [item.bookingId, item.placeable])).toEqual([[1, true], [2, true], [3, true], [4, true], [10, false]]);
    expect(result[0]).toMatchObject({ customerName: "Casey Lark", time: "09:00", publicBookingNumber: "MIB-1", serviceName: "Standard Cleaning" });
    expect(calls).toContain("limit:200");
  });

  it("uses Booking CRM's own list of states it does not count", () => {
    const crm = read("../client/src/components/NativeBookingsWorkspace.tsx");
    expect(crm).toContain('["cancelled", "canceled", "skipped", "rescheduled", "missing_from_launch27"].includes(');
    for (const status of ["cancelled", "Canceled ", "skipped", "rescheduled", "missing_from_launch27"]) expect(countedByBookingCrm(status)).toBe(false);
    for (const status of ["needs_attention", "confirmed", "pending_payment", "completed"]) expect(countedByBookingCrm(status)).toBe(true);
  });

  it("only bookings with no appointment at all, on that day (reads only)", () => {
    const source = read("./scheduleBookingsWithoutVisit.ts");
    expect(source).toContain("eq(bookings.requestedLocalDate, date)");
    expect(source).toContain("NOT EXISTS (SELECT 1 FROM leadflow_jobs WHERE leadflow_jobs.bookingId = ${bookings.id})");
    expect(source).not.toMatch(/\.(insert|update|delete)\(/);
  });
});

describe("the Schedule page shows every job Booking CRM shows", () => {
  const router = read("./leadflowScheduleRouter.ts");
  const page = read("../client/src/pages/BaseboardSchedule.tsx");

  it("the Schedule asks for the day's bookings without an appointment (a separate read; the day's schedule itself unchanged)", () => {
    expect(router).toContain("bookingsWithoutVisit: agentProcedure");
    expect(router).toContain(".readBookingsWithoutVisit(await requireDb(), input.date)");
    expect(page).toContain("trpc.leadflowSchedule.bookingsWithoutVisit.useQuery({ date })");
    expect(page).toContain("trpc.leadflowSchedule.getSchedule.useQuery({ date }, { staleTime: 30_000, refetchOnWindowFocus: false });");
  });

  it("they are counted, shown in Unassigned, and can be put on the schedule with the existing step", () => {
    expect(page).toContain("{activeJobs.length + bookingsWithoutVisit.length} jobs");
    expect(page).toContain("all: activeJobs.length + bookingsWithoutVisit.length");
    expect(page).toContain("Unassigned ({unassigned.length + shownWithoutVisit.length})");
    expect(page).toContain("trpc.settings.placeUnscheduledBookings.useMutation");
    expect(page).toContain("placeBooking.mutate({ bookingIds: [booking.bookingId] })");
    expect(page).toContain("Not on the schedule yet");
  });

  it("a job whose team is gone goes to Unassigned instead of disappearing", () => {
    expect(page).toContain("(result.get(job.assignment?.teamId ?? null) ?? result.get(null))?.push(job)");
    expect(page).not.toContain("filteredJobs.forEach(job => result.get(job.assignment?.teamId ?? null)?.push(job));");
  });

  it("the Schedule tab reads the day again on its own every 30 seconds", () => {
    expect(page).toContain("window.setInterval(() => { void utils.leadflowSchedule.getSchedule.invalidate({ date }); void utils.leadflowSchedule.bookingsWithoutVisit.invalidate({ date }); }, 30_000)");
    expect(page).toContain("return () => window.clearInterval(timer); }, [date, utils]);");
  });

  it("the cleaner portal is not touched", () => {
    expect(page).not.toContain("cleanerPortal");
    expect(read("./scheduleBookingsWithoutVisit.ts")).not.toContain("cleanerPortal");
  });
});
