// Instinct books new cleanings by text (owner-approved 2026-12-03), through the REAL quote store, booking steps and payment
// link, on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1). Invented data; nothing is sent (the store
// never sends: Instinct's reply is sent by the existing SMS service, which is not run here; the office alerts are attempted
// offline with no keys and fail safely). Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookingFunnelRecords, bookingNotificationDeliveries, bookingPaymentProfiles, bookings, leadflowJobs, opsChatMessages } from "../../drizzle/schema";
import type { SmsBookingQuoteFields, SmsBookingQuoteUpdate } from "./smsBookingQuote";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, sessionSeq = 900, msgSeq = 0;
const LINE = "PN-synthetic-quote-booking", BUSINESS = "+12028885362";
const NAME = "Rosa Prueba";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const fields = (time: string): SmsBookingQuoteFields => ({
  pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [],
  recurrence: "one-time", customerName: NAME, address: "45 Invented Lane, Testville, DE 19901", requestedLocalDate: day(10), requestedLocalTime: time, extrasConfirmed: true,
});
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const funnelOf = async (bookingId: number) => (await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, bookingId)))[0];
const profileOf = async (bookingId: number) => (await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)))[0];

/** One customer conversation on one invented session; every text is a real inbound turn the quote must cite. */
function conversation(book: boolean) {
  const sessionId = ++sessionSeq, phone = `+1302557${String(sessionId).padStart(4, "0")}`;
  const turns: any[] = [];
  const storePromise = import("./smsBookingQuoteStore").then(m => m.createSmsBookingQuoteStore(db, book ? { bookNewCustomers: async () => true } : {}));
  async function say(text: string, patch: SmsBookingQuoteFields, action: SmsBookingQuoteUpdate["action"] = "link", restart = false) {
    const store = await storePromise;
    const providerMessageId = `synthetic-quote-booking-${++msgSeq}`;
    turns.push({ role: "user", content: text, opMsgId: providerMessageId, from: phone, receivingPhoneNumberId: LINE });
    const binding = { sessionId, fromPhone: phone, receivingPhoneNumberId: LINE, receivingPhoneNumber: BUSINESS, providerMessageId, inboundText: text,
      createdAt: Date.now(), receivedAt: Date.now(), customerName: null, historyHash: "synthetic" } as any;
    const previous = await store.read(binding);
    const update = { action, ...(restart ? { restart: true } : {}), intentEvidenceQuote: text,
      bookingIntent: { kind: "asked_to_book", customerTurnIndex: turns.length - 1 }, // Owner, 2026-12-08: a booking needs the customer's own request to book (here: the current text).
      fields: patch, evidence: Object.fromEntries(Object.keys(patch).map(key => [key, { turnIndex: turns.length - 1, quote: text }])) };
    const prepared = await db.transaction((tx: any) => store.prepare(tx, {
      binding, previous, update: update as any, originalConversation: structuredClone(turns), replyText: "Thanks Rosa!", quoteTextTemplate: null, nowMs: Date.now(),
    }));
    turns.push({ role: "assistant", content: prepared.planReplyText });
    return prepared;
  }
  return { say, turns };
}

run("Instinct books new cleanings by text (real local TiDB)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries", "ops_chat_messages", "app_settings"])
      await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("books the quote as a booked cleaning waiting for a card, and the reply is the confirmation with the payment link", async () => {
    const c = conversation(true);
    const out = await c.say("Deep clean, 3 bed 2 bath house, Rosa Prueba, 45 Invented Lane Testville DE 19901, at 9am please, no extras", fields("09:00"));
    expect(out.linkIncluded).toBe(true);
    expect(out.booking).toMatchObject({ created: true, replacedBookingIds: [] });
    const b = await bookingOf(out.booking!.bookingId);
    expect(b).toMatchObject({ status: "needs_attention", paymentMethod: "card", bookedByAgentName: "Instinct · AI SMS", assignmentStatus: "unassigned", customerName: NAME });
    expect((await funnelOf(b.id))).toMatchObject({ stage: "booked", source: "customer-booking-link" });
    const profile = await profileOf(b.id);
    expect(profile.stripePaymentMethodId).toBeNull();
    expect(profile.authorizedAt ?? null).toBeNull();
    // The customer's text: confirmation + payment link; never the /book quote link, never a price from the model.
    expect(out.planReplyText).toMatch(/^You're booked! 🎉 Your cleaning is reserved for .+ at 9:00 AM\. Here are the details:/);
    expect(out.planReplyText).toContain("Last step to finalize your booking: add your card, Apple Pay or Google Pay here to secure it (no charge today): 👇\n🔗 https://");
    expect(out.planReplyText.endsWith(out.booking!.paymentUrl)).toBe(true);
    expect(out.planReplyText).not.toContain("/book/");
    // The payment link opens for THIS booking and accepts a card.
    const L = await import("../bookingPaymentLink");
    const token = out.booking!.paymentUrl.split("/add-payment/")[1];
    expect(L.decodeLinkToken(token)?.bookingId).toBe(b.id);
    expect(await L.paymentLinkState(db, b.id)).toMatchObject({ eligible: true, reason: "no_card" });
    // After the reply is saved: on the schedule as Unassigned (the step the SMS application runs after commit).
    expect(await (await import("../bookingSchedulePlacement")).placeBookedBookingOnSchedule(b.id)).toBe(true);
    const visits = await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b.id));
    expect(visits).toHaveLength(1);
    expect(await L.getPaymentLink(db, token)).toMatchObject({ status: "open", reason: "no_card", nextCleaningDate: day(10) });
  });

  it("office alerts go out as usual, but NOT the usual customer confirmation (Instinct's reply already is it)", async () => {
    const c = conversation(true);
    const out = await c.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 8am, no extras", fields("08:00"));
    const N = await import("../bookingCompletionNotifications");
    await N.sendBookingCompletionNotifications(out.booking!.bookingId, { customerAlreadyTexted: true });
    const channels = (await db.select().from(bookingNotificationDeliveries).where(eq(bookingNotificationDeliveries.bookingId, out.booking!.bookingId))).map((row: any) => row.channel).sort();
    expect(channels).toEqual(["command_chat", "cs_sms", "owner_sms"]);
    const customerPhone = (await bookingOf(out.booking!.bookingId)).customerPhone;
    // The customer confirmation text exists only as the purchaser_sms delivery: none was even attempted.
    // (Run offline with no keys: the office texts are attempted and fail safely; nothing can leave.)
    // Without the option (every other caller): unchanged, the customer confirmation is included.
    const other = conversation(true);
    const second = await other.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 8:30am, no extras", fields("08:30"));
    await N.sendBookingCompletionNotifications(second.booking!.bookingId);
    const all = (await db.select().from(bookingNotificationDeliveries).where(eq(bookingNotificationDeliveries.bookingId, second.booking!.bookingId))).map((row: any) => row.channel).sort();
    expect(all).toEqual(["command_chat", "cs_sms", "owner_sms", "purchaser_sms"]);
  });

  it("the same details again: the same booking and the same payment link (nothing duplicated)", async () => {
    const c = conversation(true);
    const first = await c.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 10am, no extras", fields("10:00"));
    const again = await c.say("Yes that's right, book it", {});
    expect(again.booking).toMatchObject({ bookingId: first.booking!.bookingId, created: false, paymentUrl: first.booking!.paymentUrl });
  });

  it("a change by text replaces the untouched earlier booking (cancelled quietly); changing back books again on a fresh link", async () => {
    const c = conversation(true);
    const a = await c.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 11am, no extras", fields("11:00"));
    const b = await c.say("Actually can we do 1pm instead", { requestedLocalTime: "13:00" });
    expect(b.booking!.bookingId).not.toBe(a.booking!.bookingId);
    expect(b.booking!.replacedBookingIds).toEqual([a.booking!.bookingId]);
    expect((await bookingOf(a.booking!.bookingId)).status).toBe("cancelled");
    expect((await bookingOf(b.booking!.bookingId)).status).toBe("needs_attention");
    expect(b.planReplyText).toContain("at 1:00 PM");
    const back = await c.say("Sorry, 11am after all", { requestedLocalTime: "11:00" });
    expect([a.booking!.bookingId, b.booking!.bookingId]).not.toContain(back.booking!.bookingId);
    expect(back.booking!.replacedBookingIds).toEqual([b.booking!.bookingId]);
    expect(back.linkCreated).toBe(true);
    expect((await bookingOf(b.booking!.bookingId)).status).toBe("cancelled");
    expect((await bookingOf(back.booking!.bookingId)).status).toBe("needs_attention");
    expect((await bookingOf(a.booking!.bookingId)).status).toBe("cancelled");
  });

  it("once the customer has saved a card, a change is NOT applied: the quote is refused (staff handle it) and nothing changes", async () => {
    const c = conversation(true);
    const a = await c.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 2pm, no extras", fields("14:00"));
    await db.update(bookingPaymentProfiles).set({ stripePaymentMethodId: "pm_fictional_saved", paymentStatus: "card_saved" } as any).where(eq(bookingPaymentProfiles.bookingId, a.booking!.bookingId));
    const before = (await db.select().from(bookings)).length;
    await expect(c.say("Can we move it to 3pm", { requestedLocalTime: "15:00" })).rejects.toThrow("SMS_QUOTE_BOOKING_IN_USE");
    expect((await db.select().from(bookings)).length).toBe(before);
    expect((await bookingOf(a.booking!.bookingId)).status).toBe("needs_attention");
  });

  it("a separate NEW booking in the same thread (restart) books alongside; it never cancels or blocks the earlier booking", async () => {
    const c = conversation(true);
    const a = await c.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 5pm, no extras", fields("17:00"));
    await db.update(bookingPaymentProfiles).set({ stripePaymentMethodId: "pm_fictional_saved_2", paymentStatus: "card_saved" } as any).where(eq(bookingPaymentProfiles.bookingId, a.booking!.bookingId));
    const second = await c.say("I'd also like a separate new cleaning for my office, same details but 6pm", fields("18:00"), "link", true);
    expect(second.booking!.bookingId).not.toBe(a.booking!.bookingId);
    expect(second.booking!.replacedBookingIds).toEqual([]);
    expect((await bookingOf(a.booking!.bookingId)).status).toBe("needs_attention");
  });

  // Owner, 2026-12-10 (item 9): a team on the earlier booking does not stop the customer's change; the new booking keeps it.
  it("a change by text replaces the earlier booking with or without a team; the new booking and its visit keep the team", async () => {
    const TEAM = { teamId: 4343, teamName: "Text Team (fictional)" };
    for (const team of [true, false]) {
      const c = conversation(true);
      const a = await c.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 7am, no extras", fields("07:00"));
      const placement = await import("../bookingSchedulePlacement");
      await placement.placeBookedBookingOnSchedule(a.booking!.bookingId);
      if (team) {
        const now = new Date();
        await db.insert(bookingAssignments).values({ bookingId: a.booking!.bookingId, ...TEAM, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
        await db.update(bookings).set({ assignmentStatus: "assigned" }).where(eq(bookings.id, a.booking!.bookingId));
        await db.update(leadflowJobs).set({ ...TEAM, bookingStatus: "assigned" }).where(eq(leadflowJobs.bookingId, a.booking!.bookingId));
      }
      const b = await c.say("Actually 7:30am please", { requestedLocalTime: "07:30" });
      expect(b.booking!.replacedBookingIds, `team ${team}`).toEqual([a.booking!.bookingId]);
      expect((await bookingOf(a.booking!.bookingId)).status).toBe("cancelled");
      expect(await bookingOf(b.booking!.bookingId), `team ${team}`).toMatchObject({ status: "needs_attention", assignmentStatus: team ? "assigned" : "unassigned" });
      const assignments = await db.select().from(bookingAssignments).where(eq(bookingAssignments.bookingId, b.booking!.bookingId));
      expect(assignments, `team ${team}`).toEqual(team ? [expect.objectContaining({ ...TEAM, status: "assigned" })] : []);
      await placement.placeBookedBookingOnSchedule(b.booking!.bookingId);
      expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b.booking!.bookingId)), `team ${team}`)
        .toEqual([expect.objectContaining({ bookingStatus: team ? "assigned" : "unassigned", teamId: team ? TEAM.teamId : null })]);
      expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, a.booking!.bookingId)))[0].bookingStatus).toBe("cancelled");
      const notes = (await db.select().from(opsChatMessages)).map((row: any) => JSON.stringify(row.metadata ?? "") + (row.body ?? "")).join("\n");
      if (team) expect(notes).toContain("The team (Text Team (fictional)) is on the new booking.");
    }
  });

  // Owner, 2026-12-10 (item 5): a team does not stop the customer updating a booking-link booking before paying.
  it("the customer can update a booking-link booking before paying, with or without a team; the team stays on it", async () => {
    const { persistCanonicalBooking } = await import("../canonicalBookingPersistence");
    const { buildPreparedCanonicalBooking } = await import("../bookingsService");
    const { createPublicBookingPriceSnapshot, isPublicBookingPriceSnapshot, PUBLIC_BOOKING_PRICING_VERSION } = await import("../../shared/publicBookingPricing");
    for (const team of [true, false]) {
      const c = conversation(true);
      const a = await c.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 12pm, no extras", fields("12:00"));
      const id = a.booking!.bookingId;
      // A booking-link booking still waiting at the payment step.
      await db.update(bookings).set({ status: "pending_payment", ...(team ? { assignmentStatus: "assigned" } : {}) }).where(eq(bookings.id, id));
      await db.update(bookingFunnelRecords).set({ stage: "payment_incomplete" }).where(eq(bookingFunnelRecords.bookingId, id));
      if (team) { const now = new Date(); await db.insert(bookingAssignments).values({ bookingId: id, teamId: 4444, teamName: "Link Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now }); }
      const funnel = await funnelOf(id);
      await persistCanonicalBooking(db, undefined, {
        funnelRecordId: funnel.id, syncFunnelDetails: true, expectedFunnelIdentity: funnel,
        prepareLockedFunnelDetails: (current: any) => {
          if (!isPublicBookingPriceSnapshot(current.priceSnapshot)) throw new Error("no snapshot");
          const pricing = current.priceSnapshot.input;
          const built = buildPreparedCanonicalBooking({ idempotencyKey: current.idempotencyKey, surface: "full_page",
            customer: { fullName: NAME, phone: current.customerPhone, email: current.customerEmail ?? "" },
            service: { serviceId: pricing.serviceId, bedrooms: pricing.bedrooms, bathrooms: pricing.bathrooms, extras: [...pricing.extras], specialRequestNotes: current.specialRequestNotes ?? [] },
            address: current.address, requestedSchedule: { localDate: current.requestedLocalDate, localTime: "12:30" }, recurrence: pricing.recurrence,
            acceptedPricing: { version: PUBLIC_BOOKING_PRICING_VERSION, totalCents: createPublicBookingPriceSnapshot(pricing).breakdown.firstCleaningTotalCents }, pricing,
          }, { nowMs: Date.now(), timeZone: "America/New_York" });
          if (built.type !== "ready") throw new Error(built.type);
          return built.prepared;
        },
        funnelSource: "customer-booking-link", bookingSource: "full_page", funnelStage: "payment_incomplete", initialBookingStatus: "pending_payment",
      } as any);
      expect(await bookingOf(id), `team ${team}`).toMatchObject({ requestedLocalTime: "12:30", assignmentStatus: team ? "assigned" : "unassigned", status: "pending_payment" });
      expect((await db.select().from(bookingAssignments).where(eq(bookingAssignments.bookingId, id))).length).toBe(team ? 1 : 0);
    }
  });

  it("switch off: today's behaviour exactly (the /book link, no booking)", async () => {
    const c = conversation(false);
    const out = await c.say("Rosa Prueba, deep clean 3 bed 2 bath, 45 Invented Lane Testville DE 19901, 4pm, no extras", fields("16:00"));
    expect(out.booking).toBeNull();
    expect(out.planReplyText).toMatch(/^Your cleaning is ready to schedule\./);
    expect(out.planReplyText).toMatch(/\/book\/mib-[a-z0-9-]+$/);
    const token = out.state.link!.token;
    const [funnel] = await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.publicFunnelNumber, token));
    expect(funnel.bookingId).toBeNull();
    expect(funnel.stage).not.toBe("booked");
  });
});
