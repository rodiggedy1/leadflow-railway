// Cleaning proposals (owner-approved 2026-12-25): "Accept and book" goes through the REAL booking link steps on a real local
// throwaway TiDB (PROPOSALS_TEST_DB on 127.0.0.1). The agreed regular price the owner gave must land on the booking the
// customer makes from the link. Invented data; nothing is sent or stored outside the test database. Skipped otherwise.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { bookingFunnelRecords, bookings } from "../drizzle/schema";

const url = process.env.PROPOSALS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

run("a proposal's Accept and book link books at the agreed price (real local TiDB)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries"])
      await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });

  const proposalLink = async (phone: string, prices: { firstCleaningPrice?: number; regularPrice?: number }) => {
    const { makeProposal } = await import("./proposals/makeProposal");
    const stored: string[] = [];
    const made = await makeProposal(db, {
      name: "Nora Ensayo", phone, service: "standard", bedrooms: 3, bathrooms: 2, frequency: "biweekly",
      date: day(12), time: "10:00", checklist: [{ area: "Kitchen", items: ["Counters"] }], ...prices,
    }, { today: day(0), origin: "https://example.test", store: async key => { stored.push(key); return { url: `https://files.example.test/${key}` }; } });
    if (!made.ok) throw new Error(made.problem);
    expect(stored).toEqual([`proposals/${made.code}/Maids-in-Black-proposal.pdf`]);
    return made;
  };
  const submit = async (made: Awaited<ReturnType<typeof proposalLink>>, phone: string, recurrence = "biweekly") => {
    const { bookingFunnelRouter } = await import("./bookingFunnelRouter");
    const [funnel] = await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.publicFunnelNumber, made.token));
    const caller = bookingFunnelRouter.createCaller({ req: { headers: {} }, res: {}, user: null } as any);
    return caller.submitCustomerLink({
      token: made.token, idempotencyKey: randomUUID(), customerName: "Nora Ensayo", customerPhone: phone,
      customerEmail: "nora@example.test", address: "12 Invented Way, Testville, DE 19901",
      requestedLocalDate: funnel.requestedLocalDate ?? day(12), requestedLocalTime: funnel.requestedLocalTime ?? "10:00",
      recurrence: recurrence as any, pricing: (funnel.priceSnapshot as any).input, additionalServices: [],
    });
  };

  it("books the first cleaning and every regular cleaning at the prices the owner gave", async () => {
    const phone = "+13025559101";
    const made = await proposalLink(phone, { firstCleaningPrice: 260, regularPrice: 150 });
    expect(made.plan.firstCleaning.totalCents).toBe(26000);
    expect(made.plan.regular?.eachCents).toBe(15000);
    // The link exists with no address or email yet; the customer gives them on the page.
    const [funnel] = await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.publicFunnelNumber, made.token));
    expect(funnel).toMatchObject({ source: "customer-booking-link", stage: "lead" });
    expect(made.bookUrl).toBe(`https://example.test/book/${made.token}`);
    const result = await submit(made, phone);
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId));
    expect(booking).toMatchObject({ recurrence: "biweekly", firstCleaningTotalCents: 26000, futureVisitTotalCents: 15000,
      address: "12 Invented Way, Testville, DE 19901", customerEmail: "nora@example.test" });
  });

  it("with no prices given, books at the calculated prices, same as any booking link", async () => {
    const phone = "+13025559102";
    const made = await proposalLink(phone, {});
    const result = await submit(made, phone);
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId));
    expect(booking.firstCleaningTotalCents).toBe(made.plan.firstCleaning.calculatedCents);
    expect(booking.futureVisitTotalCents).toBe(made.plan.regular?.calculatedCents);
  });

  it("if the customer picks a different frequency on the page, the agreed regular price does not carry over", async () => {
    const phone = "+13025559103";
    const made = await proposalLink(phone, { regularPrice: 150 });
    const result = await submit(made, phone, "monthly");
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId));
    expect(booking.recurrence).toBe("monthly");
    expect(booking.futureVisitTotalCents).not.toBe(15000);
    expect(booking.futureVisitTotalCents).toBeGreaterThan(0);
  });
});
