// Recurring reschedule (owner-approved 2026-11-30): the AI's booking information also lists the customer's next scheduled
// appointments (date, time, frequency), read-only. A failed lookup is simply left out. Offline, no database.
import { describe, expect, it } from "vitest";
import { createSmsCustomerRecordsReader, scheduledVisitsFor } from "./smsCustomerRecords";

const db: any = { execute: async () => [[]] };
const context: any = { found: true, currentLocalDate: "2026-12-01", upcomingBooking: null, previousBooking: null, hasUpcomingBooking: false, message: "" };
const binding: any = { sessionId: 1, fromPhone: "+13025550101" };
const visits = Array.from({ length: 8 }, (_, i) => ({ date: `2026-12-${String(3 + 7 * (i % 4)).padStart(2, "0")}`, time: i === 1 ? null : "10:00", recurrence: "weekly" }));

describe("scheduledVisits in the AI's booking information", () => {
  it("lists up to 6 upcoming appointments, plain", () => {
    expect(scheduledVisitsFor(visits)).toHaveLength(6);
    // Step 1 (owner, 2026-12-01): each appointment also says its team ("not assigned yet" when there is none).
    expect(scheduledVisitsFor(visits)[0]).toEqual({ date: "2026-12-03", time: "10:00", frequency: "weekly", team: "not assigned yet" });
    expect(scheduledVisitsFor(visits)[1]).toEqual({ date: "2026-12-10", frequency: "weekly", team: "not assigned yet" });
  });
  it("is added to bookingContext when available; left out when empty or when the lookup fails (nothing else changes)", async () => {
    const withVisits = await createSmsCustomerRecordsReader(db, async () => context, async () => visits.slice(0, 2))(binding);
    expect(withVisits.bookingContext).toMatchObject({ customerFound: true, scheduledVisits: [{ date: "2026-12-03", time: "10:00", frequency: "weekly", team: "not assigned yet" }, { date: "2026-12-10", frequency: "weekly", team: "not assigned yet" }] });
    expect(withVisits.unavailableRecords).toEqual([]);
    for (const readVisits of [async () => [], async () => { throw new Error("lookup failed"); }]) {
      const records = await createSmsCustomerRecordsReader(db, async () => context, readVisits as any)(binding);
      expect(records.bookingContext).not.toHaveProperty("scheduledVisits");
      expect(records.unavailableRecords).toEqual([]);
    }
  });
});
