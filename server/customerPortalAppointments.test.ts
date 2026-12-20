// The customer portal shows each LeadFlow booking through its own visits: the same records Booking CRM, the team app
// and payroll read, so the date, time and team are the real ones (owner, 2026-12-20). Invented data only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { portalBookingsWithoutVisits } from "../shared/customerPortalBookings";
import { formatCustomerPortalServiceTime } from "../client/src/lib/customerPortalTime";

const PHONE = "+15555550142";
const tables: Record<string, unknown[]> = {};
const visitQueries: Array<{ fields: string[]; limit: number }> = [];

vi.mock("./db", () => ({
  getDb: async () => ({
    select: (fields?: Record<string, unknown>) => ({
      from: (table: any) => {
        const name = getTableName(table);
        const query = {
          where: () => query,
          orderBy: () => query,
          limit: async (limit: number) => {
            if (name === "leadflow_jobs") visitQueries.push({ fields: Object.keys(fields ?? {}), limit });
            return tables[name] ?? [];
          },
        };
        return query;
      },
    }),
  }),
  getOrCreateCleanerMagicLink: vi.fn(),
}));
vi.mock("./_core/customerPortalAuth", () => ({
  getCustomerPortalSessionFromRequest: async () => ({ accountId: 1, customerPhone: PHONE }),
  signCustomerPortalSession: vi.fn(),
}));
vi.mock("./customerPortalPaymentService", () => ({ getCustomerPortalSavedCard: async () => null }));
vi.mock("./openphone", () => ({ sendSms: vi.fn(async () => { throw new Error("no texts in tests"); }) }));

const booking = (id: number, requestedLocalDate: string) => ({ id, customerPhone: PHONE, requestedLocalDate, requestedLocalTime: "09:00",
  status: "confirmed", serviceName: "Standard Cleaning", publicBookingNumber: `B-${id}` });
const visit = (id: number, bookingId: number | null, jobDate: string, serviceDateTime: string, teamName: string | null, bookingStatus = "assigned") =>
  ({ id, bookingId, launch27BookingId: bookingId == null ? 9000 + id : null, jobDate, serviceDateTime, serviceName: "Standard Cleaning", bookingStatus, teamName });

async function me() {
  const { customerPortalRouter } = await import("./customerPortalRouter");
  return customerPortalRouter.createCaller({ req: {}, res: { set: () => undefined } } as any).me();
}

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key];
  visitQueries.length = 0;
  tables.customer_portal_accounts = [{ id: 1, customerPhone: PHONE, customerName: "Dana Example", customerEmail: "dana@example.com" }];
});

describe("customer portal: real visit dates, times and teams", () => {
  it("a rescheduled LeadFlow booking shows its visit's new date, time and team, not the date first asked for", async () => {
    tables.bookings = [booking(7, "2026-12-22")];
    tables.leadflow_jobs = [visit(70, 7, "2026-12-24", "2026-12-24T15:00:00.000Z", "Rosa Team (fictional)")];
    const result = await me();
    expect(result.cleanings).toEqual([]); // no second card with Dec 22 and "we will confirm the team"
    expect(result.leadflowJobs).toEqual([expect.objectContaining({ id: 70, bookingId: 7, jobDate: "2026-12-24", teamName: "Rosa Team (fictional)" })]);
    expect(formatCustomerPortalServiceTime(result.leadflowJobs[0].serviceDateTime)).toBe("10:00 AM");
  });

  it("a booking with no visit yet still shows its preferred-appointment card", async () => {
    tables.bookings = [booking(8, "2026-12-29"), booking(7, "2026-12-22")];
    tables.leadflow_jobs = [visit(70, 7, "2026-12-24", "2026-12-24T15:00:00.000Z", null, "unassigned")];
    const result = await me();
    expect(result.cleanings.map(row => row.id)).toEqual([8]);
    expect(result.leadflowJobs[0]).toMatchObject({ bookingId: 7, teamName: null });
  });

  it("asks for the newest 100 visits with each visit's booking, and changes nothing", async () => {
    tables.leadflow_jobs = [];
    await me();
    expect(visitQueries).toEqual([expect.objectContaining({ limit: 100 })]);
    expect(visitQueries[0].fields).toEqual(expect.arrayContaining(["id", "bookingId", "jobDate", "serviceDateTime", "teamName", "bookingStatus"]));
    const router = readFileSync(path.resolve(process.cwd(), "server/customerPortalRouter.ts"), "utf8");
    const meSource = router.slice(router.indexOf("  me: publicProcedure"), router.indexOf("  todayJobStatus: publicProcedure"));
    expect(meSource).toContain(".orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.serviceDateTime), desc(leadflowJobs.id)).limit(100)");
    expect(meSource).not.toMatch(/db\.(insert|update|delete)\(/);
  });
});

describe("which booking cards stay", () => {
  it("hides a booking only when one of its visits is in the portal, whatever that visit's state", () => {
    const bookings = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const visits = [{ bookingId: 1 }, { bookingId: null }, { bookingId: 3 }];
    expect(portalBookingsWithoutVisits(bookings, visits)).toEqual([{ id: 2 }]);
    expect(portalBookingsWithoutVisits(bookings, [])).toEqual(bookings);
    expect(portalBookingsWithoutVisits(bookings, [{ bookingId: null }])).toEqual(bookings); // Launch27 visits have no booking
  });
});

describe("portal times are Eastern Time", () => {
  it("formats in Eastern Time even when the device is somewhere else", () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = "America/Los_Angeles";
      expect(formatCustomerPortalServiceTime("2026-12-24T15:00:00.000Z")).toBe("10:00 AM");
      expect(formatCustomerPortalServiceTime("2026-07-01T13:30:00.000Z")).toBe("9:30 AM");
    } finally {
      process.env.TZ = before;
    }
  });

  it("every portal card that shows a visit time uses the Eastern Time formatter", () => {
    const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), "utf8");
    for (const file of ["client/src/pages/CustomerPortal.tsx", "client/src/components/PortalTodayStatus.tsx", "client/src/pages/CustomerPortalReview.tsx", "client/src/pages/CustomerPortalHome.tsx"]) {
      const source = read(file);
      expect(source, file).toContain("formatCustomerPortalServiceTime(");
      expect(source, file).not.toMatch(/DateTimeFormat\((undefined|"en-US"), \{ hour:/);
    }
    expect(read("client/src/pages/CustomerPortal.tsx")).toContain("formatCustomerPortalServiceTime(job.serviceDateTime)");
  });
});
