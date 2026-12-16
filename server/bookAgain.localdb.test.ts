// Book again (owner-approved 2026-12-01): a local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented customers.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookingFunnelRecords, bookingPaymentProfiles, bookings, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";
import { createCanonicalBookingInput, createCanonicalPricingInput, type CanonicalBookingDraft } from "../shared/canonicalBooking";
import { calculatePublicBookingPrice, PUBLIC_BOOKING_PRICING_VERSION } from "../shared/publicBookingPricing";
import { createBookingArrivalPreference } from "../shared/bookingArrival";
import { buildPreparedCanonicalBooking } from "./bookingsService";
import { persistCanonicalBooking } from "./canonicalBookingPersistence";
import { bookAgain, bookAgainDraft, type BookAgainInput } from "./bookAgainService";
import { placeNativeBookingOnSchedule, syncNativeBookingOperationalProjection } from "./bookingLifecycleService";
import { effectiveNativeVisitAmount } from "../shared/nativeBookingManualAmounts";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, team = 0, seq = 0;
const ana = { agentId: 11, agentName: "Ana" };
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const uuid = () => `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(++seq).padStart(4, "0")}`;

async function original(overrides: Partial<CanonicalBookingDraft> = {}, card = true) {
  const n = ++seq, phone = `+1302556${String(n).padStart(4, "0")}`;
  const draft: CanonicalBookingDraft = { serviceId: "deep", pricingMode: "home", bedrooms: 3, bathrooms: 2, homeType: "Townhome", maidCount: 1, hourCount: 1, condition: 6,
    frequency: "biweekly", extras: { "inside-fridge": 1, "inside-oven": 1 }, customerName: `Fictional Again ${n}`, customerPhone: phone, customerEmail: `again${n}@example.invalid`,
    address: `${n} Repeat Rd, Columbia, MD`, requestedLocalDate: day(5), requestedLocalTime: "10:30", specialRequestNotes: ["Gate code 1234 (test)"],
    arrivalPreference: createBookingArrivalPreference("exact", undefined, "10:30"), ...overrides };
  const pricing = createCanonicalPricingInput(draft);
  const key = uuid();
  const { idempotencyKey: _k, ...canonical } = createCanonicalBookingInput(draft, { idempotencyKey: key, surface: "popup", acceptedPricingVersion: PUBLIC_BOOKING_PRICING_VERSION,
    acceptedTotalCents: calculatePublicBookingPrice(pricing).firstCleaningTotalCents });
  const built = buildPreparedCanonicalBooking({ ...canonical, idempotencyKey: key, pricing: { ...pricing, extras: [...pricing.extras], arrivalPreference: draft.arrivalPreference } } as never,
    { nowMs: Date.now(), timeZone: "America/New_York" });
  if (built.type !== "ready") throw new Error("not ready");
  const { bookingId } = await persistCanonicalBooking(db, built.prepared, { paymentMethod: "card", funnelSource: "internal", bookingSource: "popup", funnelStage: "booked",
    initialBookingStatus: "needs_attention", bookedByAgentId: 1, bookedByAgentName: "Owner", companyNotes: "Alarm 9876 (test)" });
  await db.update(bookings).set({ homeType: draft.homeType }).where(eq(bookings.id, bookingId));
  if (card) await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: `cus_test${n}`, stripePaymentMethodId: `pm_test${n}`, stripeSetupIntentId: `seti_test${n}`,
    cardBrand: "visa", cardLast4: "4242", cardExpMonth: 12, cardExpYear: 2030, consentVersion: "v-test", consentText: "I authorize (test)", consentAcceptedAt: 1_700_000_000_000 })
    .where(eq(bookingPaymentProfiles.bookingId, bookingId));
  await db.insert(bookingAssignments).values({ bookingId, teamId: team, teamName: "Fictional Team Again", status: "assigned", assignedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
  return { bookingId, draft, n };
}
const request = (bookingId: number, draft: Awaited<ReturnType<typeof bookAgainDraft>>, change: Partial<BookAgainInput> = {}, details: Partial<BookAgainInput["details"]> = {}): BookAgainInput => {
  const merged = { ...draft.details, ...details };
  const input: BookAgainInput = { sourceBookingId: bookingId, idempotencyKey: uuid(), requestedLocalDate: day(12), details: merged, priceCents: null, expectedTotalCents: 0, ...change };
  const standard = calculatePublicBookingPrice(createCanonicalPricingInput({ ...merged, arrivalPreference: merged.arrivalPreference ?? undefined } as never)).firstCleaningTotalCents;
  const custom = input.priceCents !== null && input.priceCents !== standard ? input.priceCents : null;
  return { ...input, priceCents: custom, expectedTotalCents: change.expectedTotalCents ?? calculatePublicBookingPrice(createCanonicalPricingInput({ ...merged, arrivalPreference: merged.arrivalPreference ?? undefined, ...(custom !== null ? { customPriceCents: custom } : {}) } as never)).firstCleaningTotalCents };
};
const office = async (bookingId: number) => (await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "booking_notes")))
  .map((row: any) => typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata).filter((note: any) => note.bookingId === bookingId && note.kind === "office_note").map((note: any) => note.text);

run("Book again on a local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "booking_funnel_records", "booking_payment_profiles", "booking_series", "booking_assignments", "ops_chat_messages", "stripe_customers", "scheduling_teams", "leadflow_jobs"])
      await pool.query(`DELETE FROM \`${table}\``);
    team = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team Again" } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });

  it("the popup starts from the original: same details, notes, price, team and the card that will be attached", async () => {
    const o = await original();
    const draft = await bookAgainDraft(db, o.bookingId, day(0));
    expect(draft.details).toMatchObject({ serviceId: "deep", pricingMode: "home", bedrooms: 3, bathrooms: 2, homeType: "Townhome", condition: 6, frequency: "biweekly",
      extras: { "inside-fridge": 1, "inside-oven": 1 }, arrivalPreference: { mode: "exact", startLocalTime: "10:30" }, requestedLocalTime: "10:30",
      address: o.draft.address, specialRequestNotes: ["Gate code 1234 (test)"] });
    const [row] = await db.select().from(bookings).where(eq(bookings.id, o.bookingId));
    expect(draft.priceCents).toBe(row.firstCleaningTotalCents);
    expect(draft.team).toEqual({ id: team, name: "Fictional Team Again" });
    expect(draft.card).toEqual({ brand: "visa", last4: "4242", expMonth: 12, expYear: 2030, from: "booking" });
  });

  it("unchanged: exactly the same booking on the new date, with the saved card attached (nothing charged), once", async () => {
    const o = await original();
    const draft = await bookAgainDraft(db, o.bookingId, day(0));
    const input = request(o.bookingId, draft);
    const result = await bookAgain(db, input, ana);
    expect(result.created).toBe(true);
    const [copy] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId));
    const [source] = await db.select().from(bookings).where(eq(bookings.id, o.bookingId));
    for (const field of ["customerName", "customerPhone", "customerEmail", "address", "serviceId", "serviceName", "bedrooms", "bathrooms", "homeType", "recurrence",
      "firstCleaningTotalCents", "futureVisitTotalCents", "requestedLocalTime", "companyNotes"] as const) expect(copy[field], field).toEqual(source[field]);
    expect(copy.extras).toEqual(source.extras);
    expect(copy.specialRequestNotes).toEqual(source.specialRequestNotes);
    expect(copy).toMatchObject({ requestedLocalDate: day(12), status: "needs_attention", paymentStatus: "card_on_file", paymentMethod: "card", bookedByAgentName: "Ana" });
    expect(copy.publicBookingNumber).not.toBe(source.publicBookingNumber);
    // The card: everything the existing pre-authorize step needs (card on file, customer and card ids), no new setup.
    const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, result.bookingId));
    expect(profile).toMatchObject({ paymentStatus: "card_on_file", stripeCustomerId: `cus_test${o.n}`, stripePaymentMethodId: `pm_test${o.n}`, stripeSetupIntentId: null,
      stripePaymentIntentId: null, cardBrand: "visa", cardLast4: "4242", consentVersion: "v-test", consentText: "I authorize (test)", consentAcceptedAt: 1_700_000_000_000 });
    const [funnel] = await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, result.bookingId));
    expect(funnel).toMatchObject({ stage: "booked", stripePaymentMethodId: `pm_test${o.n}`, paymentLast4: "4242" });
    expect(await office(result.bookingId)).toEqual([`Booked again from ${source.publicBookingNumber}.`]);
    expect(copy.source).toBe("popup");
    expect(await office(o.bookingId)).toEqual([`Booked again as ${copy.publicBookingNumber} for ${day(12)}.`]);
    // The same request again (a double click): the same booking, nothing new.
    const again = await bookAgain(db, input, ana);
    expect(again).toMatchObject({ bookingId: result.bookingId, created: false });
    expect((await db.select().from(bookings).where(eq(bookings.customerPhone, source.customerPhone))).length).toBe(2);
    // The original is untouched (apart from its note).
    const [sourceAfter] = await db.select().from(bookings).where(eq(bookings.id, o.bookingId));
    expect({ ...sourceAfter, updatedAt: null }).toEqual({ ...source, updatedAt: null });
  });

  it("changed: an extra added and a bathroom more are priced with today's prices; the kept price can be edited", async () => {
    const o = await original();
    const draft = await bookAgainDraft(db, o.bookingId, day(0));
    const changed = request(o.bookingId, draft, {}, { bathrooms: 3, extras: { ...draft.details.extras, "inside-cabinets": 1 } });
    const result = await bookAgain(db, changed, ana);
    const [copy] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId));
    expect(copy.bathrooms).toBe(3);
    expect(copy.extras.map((extra: any) => extra.id).sort()).toEqual(["inside-cabinets", "inside-fridge", "inside-oven"]);
    expect(copy.firstCleaningTotalCents).toBe(changed.expectedTotalCents);
    const edited = await bookAgain(db, request(o.bookingId, draft, { priceCents: 17500 }), ana);
    expect((await db.select().from(bookings).where(eq(bookings.id, edited.bookingId)))[0].firstCleaningTotalCents).toBe(17500);
  });

  it("a hand-edited original price is kept by default", async () => {
    const o = await original({ customPriceCents: 15900 });
    const draft = await bookAgainDraft(db, o.bookingId, day(0));
    expect(draft.priceCents).toBe(15900);
    const result = await bookAgain(db, request(o.bookingId, draft, { priceCents: draft.priceCents }), ana);
    expect((await db.select().from(bookings).where(eq(bookings.id, result.bookingId)))[0].firstCleaningTotalCents).toBe(15900);
  });

  it("no saved card anywhere: booked without a card; a changed price since the popup opened is refused, nothing booked", async () => {
    const o = await original({}, false);
    const draft = await bookAgainDraft(db, o.bookingId, day(0));
    expect(draft.card).toBeNull();
    const result = await bookAgain(db, request(o.bookingId, draft), ana);
    const [copy] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId));
    expect(copy).toMatchObject({ paymentStatus: "not_started", paymentMethod: "invoice", status: "needs_attention" });
    const before = (await db.select().from(bookings)).length;
    await expect(bookAgain(db, request(o.bookingId, draft, { expectedTotalCents: 1 }), ana)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db.select().from(bookings)).length).toBe(before);
  });

  // Reclean (owner, 2026-12-16): Book again as a one-time cleaning, the last cleaning's team, $0 (editable).
  const visit = (bookingId: number, jobDate: string, bookingStatus: string, teamId: number, teamName: string) => db.insert(leadflowJobs).values({
    origin: "native_booking", bookingId, jobDate, serviceDateTime: `${jobDate}T14:00:00.000Z`, customerName: "Fictional Again", customerPhone: "+13025560000",
    jobAddress: "1 Repeat Rd", serviceName: "Deep cleaning", bedrooms: 3, bathrooms: 2, extras: "[]", frequency: "biweekly", bookingStatus, teamName, teamId, jobTotalCents: 20000 } as any);
  it("RECLEAN: the team of the last cleaning (not a cancelled one, not a future one); the booking's team when there is no past cleaning", async () => {
    const o = await original();
    expect((await bookAgainDraft(db, o.bookingId, day(0))).lastTeam).toBeNull();
    const last = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team Last" } as any))[0] as any).insertId);
    await visit(o.bookingId, day(-20), "completed", team, "Fictional Team Again");
    await visit(o.bookingId, day(-6), "completed", last, "Fictional Team Last");
    await visit(o.bookingId, day(-3), "cancelled", team, "Fictional Team Again");
    await visit(o.bookingId, day(8), "assigned", team, "Fictional Team Again");
    const draft = await bookAgainDraft(db, o.bookingId, day(0));
    expect(draft.lastTeam).toEqual({ id: last, name: "Fictional Team Last" });
    expect(draft.team).toEqual({ id: team, name: "Fictional Team Again" }); // Book again itself is unchanged
  });

  it("RECLEAN at $0 from a regular (every 2 weeks) booking: one-time, booked as usual then priced $0 with Edit price; on the schedule at $0; notes say Reclean", async () => {
    const o = await original();
    const draft = await bookAgainDraft(db, o.bookingId, day(0));
    const asked = request(o.bookingId, draft, {}, { frequency: "one-time" });
    const result = await bookAgain(db, { ...asked, reclean: { priceCents: 0 } }, ana);
    const [copy] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId));
    const [source] = await db.select().from(bookings).where(eq(bookings.id, o.bookingId));
    expect(copy).toMatchObject({ recurrence: "one-time", futureVisitTotalCents: null, address: source.address, serviceId: "deep", bedrooms: 3, bathrooms: 2,
      paymentStatus: "card_on_file", requestedLocalDate: day(12) });
    expect(effectiveNativeVisitAmount(copy, copy.requestedLocalDate, { firstVisit: true })).toBe(0);
    expect(await office(result.bookingId)).toEqual([`Reclean from ${source.publicBookingNumber}.`]);
    // Marked as a reclean (shown as "Reclean" in the list and the booking); Book again stays a normal booking.
    expect(copy.source).toBe("reclean");
    expect(source.source).not.toBe("reclean");
    expect(await office(o.bookingId)).toEqual([`Reclean as ${copy.publicBookingNumber} for ${day(12)}.`]);
    // On the schedule (the step that runs right after booking): the appointment is $0.
    await db.transaction((tx: any) => placeNativeBookingOnSchedule(tx, result.bookingId));
    const jobs = await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, result.bookingId));
    expect(jobs.map((job: any) => [job.jobDate, job.jobTotalCents])).toEqual([[day(12), 0]]);
    // The popup then assigns the last cleaning's team (the existing step): the appointment stays $0.
    const [booked] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId));
    await db.transaction((tx: any) => syncNativeBookingOperationalProjection(tx, booked, { teamId: team, teamName: "Fictional Team Again" }));
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, result.bookingId))).map((job: any) => [job.jobTotalCents, job.teamId])).toEqual([[0, team]]);
    // The price can be edited: a $50 reclean.
    const paid = await bookAgain(db, { ...request(o.bookingId, draft, {}, { frequency: "one-time" }), reclean: { priceCents: 5000 } }, ana);
    const [paidRow] = await db.select().from(bookings).where(eq(bookings.id, paid.bookingId));
    expect(paidRow.recurrence).toBe("one-time");
    expect(effectiveNativeVisitAmount(paidRow, paidRow.requestedLocalDate, { firstVisit: true })).toBe(5000);
  });
});
