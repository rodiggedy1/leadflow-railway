// Tool-based sales agent: BOOKING EXECUTION (owner-approved 2026-12-15) through the REAL existing booking steps (booking link
// record, bookSmsQuote, payment link, office notes, the switch) on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on
// 127.0.0.1). Invented data; nothing is sent (the booker never sends; the after-booking steps are replaced by a spy). Skipped
// otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingFunnelRecords, bookingPaymentProfiles, bookings } from "../../../drizzle/schema";

// The payment link step can be made to fail (to prove a booking never stands without its link).
const linkFailure = vi.hoisted(() => ({ on: false }));
vi.mock("../../bookingPaymentLink", async importOriginal => {
  const actual = await importOriginal<typeof import("../../bookingPaymentLink")>();
  return { ...actual, createPaymentLink: (...args: Parameters<typeof actual.createPaymentLink>) => {
    if (linkFailure.on) throw new Error("PAYMENT_LINK_TEST_FAILURE");
    return actual.createPaymentLink(...args);
  } };
});

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, phoneSeq = 0;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const request = (patch: Record<string, unknown> = {}) => ({ service: "standard", bedrooms: 2, bathrooms: 1, frequency: "one-time", date: day(10), time: "10:30",
  address: "45 Invented Lane, Testville, DE 19901", name: "Rosa Prueba", customer_agreement: "yes book it", ...patch });
const nextPhone = () => `+1302558${String(++phoneSeq).padStart(4, "0")}`;
const bookingsOf = async (phone: string) => db.select().from(bookings).where(eq(bookings.customerPhone, phone));
const funnelsOf = async (phone: string) => db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.customerPhone, phone));

run("the new salesperson books through the existing booking steps (real local TiDB)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries", "ops_chat_messages", "app_settings"])
      await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { process.env.DATABASE_URL = url; linkFailure.on = false; await pool.query("DELETE FROM app_settings"); });

  it("books a booked cleaning waiting for a card, makes its payment link, and returns the approved confirmation", async () => {
    const { createSalesAgentBooker } = await import("./booking");
    const phone = nextPhone(), after = vi.fn();
    const outcome = await createSalesAgentBooker(db, phone, { after })(request(), []);
    if (!outcome.booked) throw new Error(outcome.reason);
    const made = outcome.booking;
    expect(made).toMatchObject({ created: true, replacedBookingIds: [], followUp: null });
    const [b] = await bookingsOf(phone);
    expect(b).toMatchObject({ id: made.bookingId, status: "needs_attention", paymentMethod: "card", bookedByAgentName: "Instinct · AI SMS",
      assignmentStatus: "unassigned", customerName: "Rosa Prueba", recurrence: "one-time" });
    expect((await funnelsOf(phone))).toEqual([expect.objectContaining({ bookingId: b.id, stage: "booked", source: "customer-booking-link", publicFunnelNumber: made.token })]);
    const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, b.id));
    expect(profile.stripePaymentMethodId).toBeNull();
    // The customer's text: the approved confirmation with THIS booking's payment link, never the /book link.
    expect(made.confirmationText).toMatch(/^You're booked! 🎉 Your cleaning is reserved for .+ at 10:30 AM\. Here are the details:/);
    expect(made.confirmationText.endsWith(made.paymentUrl)).toBe(true);
    expect(made.confirmationText).not.toContain("/book/");
    const L = await import("../../bookingPaymentLink");
    expect(L.decodeLinkToken(made.paymentUrl.split("/add-payment/")[1])?.bookingId).toBe(b.id);
    expect(await L.paymentLinkState(db, b.id)).toMatchObject({ eligible: true, reason: "no_card" });
    // The existing after-booking steps run once, after the commit.
    expect(after).toHaveBeenCalledTimes(1);
    expect(after.mock.calls[0][0]).toMatchObject({ bookingId: b.id });
  });

  it("deep first, then every two weeks: the deep cleaning is booked one-time with an office note for staff", async () => {
    const { createSalesAgentBooker } = await import("./booking");
    const { bookingNoteRecords } = await import("../../bookingNotesService");
    const phone = nextPhone();
    const outcome = await createSalesAgentBooker(db, phone, { after: () => {} })(request({ service: "deep", frequency: "biweekly", condition: 7 }), []);
    if (!outcome.booked) throw new Error(outcome.reason);
    const [b] = await bookingsOf(phone);
    expect(b).toMatchObject({ serviceId: "deep", recurrence: "one-time", status: "needs_attention" });
    const notes = (await bookingNoteRecords(db, [b.id])).filter(n => n.kind === "office_note").map(n => n.text);
    expect(notes).toContain("The customer wants regular Standard cleanings every two weeks after this first Deep cleaning. This first cleaning is booked as one-time: please set up the regular Standard visits.");
    expect(outcome.booking.followUp).toMatch(/one-time first cleaning/);
    expect(outcome.booking.confirmationText).not.toContain("Booked as a one-time cleaning. You can switch");
  });

  it("a changed detail replaces the untouched earlier booking: one active booking, never two", async () => {
    const { createSalesAgentBooker } = await import("./booking");
    const phone = nextPhone(), book = createSalesAgentBooker(db, phone, { after: () => {} });
    const first = await book(request(), []);
    if (!first.booked) throw new Error(first.reason);
    const second = await book(request({ time: "12:30" }), [first.booking.token]);
    if (!second.booked) throw new Error(second.reason);
    expect(second.booking.replacedBookingIds).toEqual([first.booking.bookingId]);
    const rows = await bookingsOf(phone);
    expect(rows.map((r: any) => [r.id, r.status])).toEqual(expect.arrayContaining([[first.booking.bookingId, "cancelled"], [second.booking.bookingId, "needs_attention"]]));
    expect(rows.filter((r: any) => r.status !== "cancelled")).toHaveLength(1);
  });

  it("the payment link fails: nothing is booked (no booking, no booking link), and no after-booking steps", async () => {
    const { createSalesAgentBooker } = await import("./booking");
    const phone = nextPhone(), after = vi.fn();
    linkFailure.on = true;
    const outcome = await createSalesAgentBooker(db, phone, { after })(request(), []);
    expect(outcome).toMatchObject({ booked: false, reason: expect.stringMatching(/PAYMENT_LINK_TEST_FAILURE.*nothing was booked/) });
    expect(await bookingsOf(phone)).toEqual([]);
    expect(await funnelsOf(phone)).toEqual([]);
    expect(after).not.toHaveBeenCalled();
    // A later attempt (link working again) makes exactly one booking.
    linkFailure.on = false;
    const retry = await createSalesAgentBooker(db, phone, { after })(request(), []);
    expect(retry.booked).toBe(true);
    expect(await bookingsOf(phone)).toHaveLength(1);
  });

  it("the existing switch 'Instinct books new customers' off: nothing is booked", async () => {
    const { createSalesAgentBooker } = await import("./booking");
    const { INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING } = await import("../smsQuoteBooking");
    await pool.query("INSERT INTO app_settings (`key`, `value`, `label`) VALUES (?, 'false', 'Instinct books new customers')", [INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING]);
    const phone = nextPhone(), after = vi.fn();
    const outcome = await createSalesAgentBooker(db, phone, { after })(request(), []);
    expect(outcome).toMatchObject({ booked: false, reason: expect.stringMatching(/switched off or paused/) });
    expect(await bookingsOf(phone)).toEqual([]);
    expect(await funnelsOf(phone)).toEqual([]);
    expect(after).not.toHaveBeenCalled();
  });
});
