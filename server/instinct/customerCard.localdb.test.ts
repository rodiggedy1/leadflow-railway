// Step 2 (owner-approved 2026-12-01): the customer card Instinct reads with each text. A REAL local throwaway TiDB
// (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented customers and fictional card details. Read-only; nothing is sent.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { bookingPaymentProfiles, bookings, leadflowJobs } from "../../drizzle/schema";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { readCustomerCard, paymentWords } from "./customerCard";
import { createSmsCustomerRecordsReader } from "./smsCustomerRecords";
import { readVoiceCustomerBookingContext } from "./voiceCustomerBookingLookup";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();

async function booking(phone: string, o: { status?: string; recurrence?: string; first?: number; future?: number | null; payment?: string; method?: string;
  card?: { status: string; brand: string; last4: string } | null; extras?: Array<{ id: string; label: string; quantity: number }>; visits?: Array<{ in: number; status: string; price: number; team?: string }> } = {}) {
  const n = ++seq, now = new Date(), date = addDays(today(), 5);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `MIB-CARD${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "d".repeat(64), source: "popup", status: o.status ?? "needs_attention", availabilityStatus: "requested", assignmentStatus: "assigned",
    paymentStatus: o.payment ?? "card_on_file", paymentMethod: o.method ?? "card", customerName: "Card Fictional", customerPhone: phone, customerEmail: "card@example.invalid",
    serviceId: "deep", serviceName: "Deep Cleaning", bedrooms: 3, bathrooms: 2,
    extras: (o.extras ?? [{ id: "inside-fridge", label: "Inside Fridge", quantity: 1 }]).map(extra => ({ ...extra, unitPriceCents: 3500, totalCents: 3500 * extra.quantity })),
    specialRequestNotes: [], address: `${n} Card Test Ln, Columbia, MD`, requestedLocalDate: date, requestedLocalTime: "08:30", requestedTimeZone: "America/New_York",
    requestedStartAt: businessLocalDateTimeToUtcMs(date, "08:30", "America/New_York"), recurrence: o.recurrence ?? "biweekly", pricingVersion: "public-book-v2",
    firstCleaningTotalCents: o.first ?? 24000, futureVisitTotalCents: o.future === undefined ? 18000 : o.future, priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const bookingId = Number((inserted as any).insertId);
  if (o.card !== null) await db.insert(bookingPaymentProfiles).values({ bookingId, funnelRecordId: 900000 + n, paymentStatus: o.card?.status ?? "card_on_file", version: 1,
    cardBrand: o.card?.brand ?? "visa", cardLast4: o.card?.last4 ?? "4242", stripeCustomerId: `cus_fake${n}`, stripePaymentMethodId: `pm_fake${n}`, createdAt: now, updatedAt: now } as any);
  for (const visit of o.visits ?? []) await db.insert(leadflowJobs).values({ origin: "native_booking", bookingId, jobDate: addDays(today(), visit.in),
    serviceDateTime: new Date(businessLocalDateTimeToUtcMs(addDays(today(), visit.in), "08:30", "America/New_York")).toISOString(), customerName: "Card Fictional", customerPhone: phone,
    jobAddress: "x", serviceName: "Deep Cleaning", bookingStatus: visit.status, teamName: visit.team ?? "Fictional Team Card", jobTotalCents: visit.price } as any);
  return bookingId;
}

run("Step 2: the customer card (local TiDB, read-only)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "booking_payment_profiles", "leadflow_jobs"]) await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });

  it("a regular customer: service, home, extras, address, how often, first/regular/next prices, card on file (brand + last 4 only), last cleaning", async () => {
    const phone = "+13025561001";
    await booking(phone, { visits: [{ in: -14, status: "completed", price: 24000, team: "Team Lark" }, { in: 0 - 0 + 3, status: "assigned", price: 17500 }] });
    const card = await readCustomerCard(db, phone);
    expect(card).toEqual({
      name: "Card Fictional", // the name on their booking (owner, 2026-12-01)
      bookings: [{ booking: expect.stringMatching(/^MIB-CARD/), status: "active", service: "Deep Cleaning", home: "3 bed / 2 bath", extras: ["Inside Fridge"],
        address: expect.stringContaining("Card Test Ln"), howOften: "every 2 weeks", firstCleaningPrice: "$240.00", regularCleaningPrice: "$180.00",
        nextCleaning: { date: addDays(today(), 3), price: "$175.00" }, payment: "Visa ending 4242 on file (charged after the cleaning)" }],
      lastCleaning: { date: addDays(today(), -14), price: "$240.00", team: "Team Lark" },
    });
    expect(JSON.stringify(card)).not.toMatch(/pm_fake|cus_fake/); // never a payment-system id or more than the last 4 digits
  });

  it("payments in plain words: pre-authorized, paid, failed, Cash App, invoice, no card", async () => {
    const card = (status: string) => ({ paymentStatus: status, cardBrand: "mastercard", cardLast4: "5555" });
    expect(paymentWords({ paymentStatus: "authorized", paymentMethod: "card" }, card("authorized"))).toBe("Mastercard ending 5555, pre-authorized for the cleaning (charged after it's done)");
    expect(paymentWords({ paymentStatus: "captured", paymentMethod: "card" }, card("captured"))).toBe("paid (Mastercard ending 5555)");
    expect(paymentWords({ paymentStatus: "failed", paymentMethod: "card" }, card("failed"))).toBe("Mastercard ending 5555 was declined. If the customer says their bank has cleared it, don't send the card link again: thank them, say we'll try the card again, and make a task for staff to retry it");
    expect(paymentWords({ paymentStatus: "captured", paymentMethod: "cashapp" }, null)).toBe("paid with Cash App");
    expect(paymentWords({ paymentStatus: "not_started", paymentMethod: "invoice" }, null)).toBe("pays by invoice (no card on file)");
    expect(paymentWords({ paymentStatus: "not_started", paymentMethod: "card" }, { paymentStatus: "not_started", cardBrand: null, cardLast4: null })).toBe("no card on file yet");
  });

  it("a finished one-time cleaning that was paid; a website booking still at the payment step is left out", async () => {
    const phone = "+13025561002";
    await booking(phone, { status: "completed", recurrence: "one-time", future: null, payment: "captured", card: { status: "captured", brand: "amex", last4: "0005" },
      visits: [{ in: -30, status: "completed", price: 31000 }] });
    await booking(phone, { status: "pending_payment", card: null });
    const card = await readCustomerCard(db, phone);
    expect(card!.bookings).toEqual([expect.objectContaining({ status: "finished", howOften: "one-time", firstCleaningPrice: "$240.00", payment: "paid (Amex ending 0005)" })]);
    expect(card!.bookings[0]).not.toHaveProperty("regularCleaningPrice");
    expect(card!.bookings[0]).not.toHaveProperty("nextCleaning");
    expect(card!.lastCleaning).toMatchObject({ price: "$310.00" });
  });

  it("only THIS number's bookings; a new lead (no bookings) has no card", async () => {
    await booking("+13025561003", {});
    expect(await readCustomerCard(db, "+13025561999")).toBeNull();
    expect((await readCustomerCard(db, "+13025561003"))!.bookings.every(row => String(row.address).includes("Card Test Ln"))).toBe(true);
    expect(await readCustomerCard(db, "not a phone")).toBeNull();
  });

  it("goes to the AI inside its booking information (and a failed card read never blocks the reply)", async () => {
    process.env.DATABASE_URL = url;
    const records = await createSmsCustomerRecordsReader(db, readVoiceCustomerBookingContext)({ sessionId: 1, fromPhone: "+13025561001" } as any);
    expect((records.bookingContext as any).customerCard.bookings[0]).toMatchObject({ payment: "Visa ending 4242 on file (charged after the cleaning)" });
    const failed = await createSmsCustomerRecordsReader(db, readVoiceCustomerBookingContext, undefined, undefined, vi.fn(async () => { throw new Error("down"); }))({ sessionId: 1, fromPhone: "+13025561001" } as any);
    expect(failed.bookingContext).not.toHaveProperty("customerCard");
    expect(failed.unavailableRecords).toEqual([]);
  });
});
