// STAGING ONLY tool (server/stagingRehearsal.ts): it must refuse anywhere but staging with the simulator running, and every
// scenario must produce its texts, expected outcome and checks (so a newly added scenario can't break the run).
import { afterEach, describe, expect, it } from "vitest";
import { assertStagingRehearsalAllowed, helpers, rehearsalScenarioList, type TestCustomer } from "./stagingRehearsal";
import { SCENARIOS } from "./stagingRehearsalScenarios";

afterEach(() => { delete (globalThis as any).__stagingSimLoaded; });

describe("AI rehearsal: staging only", () => {
  it("refuses outside staging, and on staging without the simulator", () => {
    (globalThis as any).__stagingSimLoaded = true;
    for (const name of [undefined, "production", "preview", "Production", "staging-copy"])
      expect(() => assertStagingRehearsalAllowed({ RAILWAY_ENVIRONMENT_NAME: name } as any)).toThrow(/staging site only/);
    delete (globalThis as any).__stagingSimLoaded;
    expect(() => assertStagingRehearsalAllowed({ RAILWAY_ENVIRONMENT_NAME: "staging" } as any)).toThrow(/staging site only/);
  });
  it("runs on staging with the simulator", () => {
    (globalThis as any).__stagingSimLoaded = true;
    expect(() => assertStagingRehearsalAllowed({ RAILWAY_ENVIRONMENT_NAME: "staging" } as any)).not.toThrow();
  });
});

describe("AI rehearsal: scenarios", () => {
  const customer = (kind: TestCustomer["kind"]): TestCustomer => ({ kind, phone: "+14455550100", name: "Rita Rehearsal (Fictional)", bookingId: kind === "new" ? null : 1,
    jobs: { past1: 1, past2: 2, next: 3, next2: 4, next3: 5 }, next: "2026-12-10", next2: "2026-12-17", next3: "2026-12-24", price: 20000 });
  it("every scenario has a unique id, texts, an expected outcome and checks", () => {
    const ids = SCENARIOS.map(s => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SCENARIOS) {
      const c = customer(s.customer.kind), h = helpers({ current: c });
      expect(s.texts(c, h).length, s.id).toBeGreaterThan(0);
      expect(s.texts(c, h).every(t => typeof t === "string" && t.trim().length > 0), s.id).toBe(true);
      expect(s.expected(c, h).length, s.id).toBeGreaterThan(0);
      expect(s.checks(c, h).length, s.id).toBeGreaterThan(0);
      expect(s.repeat, s.id).toBeGreaterThanOrEqual(1);
    }
    expect(rehearsalScenarioList(SCENARIOS).length).toBe(SCENARIOS.length);
  });
  it("keeps the 302-981-6191 regression (move, then add inside fridge) as a permanent scenario", () => {
    const s = SCENARIOS.find(x => x.id === "regression-302-move-then-fridge")!;
    expect(s.group).toBe("Regression");
    const c = customer("one-time"), h = helpers({ current: c });
    expect(s.texts(c, h)[1]).toMatch(/inside the fridge/);
  });
  it("quote check: the expected price comes from the price list ($459 for a one-time deep cleaning, 3 bed / 2 bath apartment, condition 7)", () => {
    const s = SCENARIOS.find(x => x.id === "quote-new-customer")!;
    const c = customer("new"), h = helpers({ current: c });
    const snap = { bookings: [], jobs: [], series: [] };
    const observed = (reply: string) => ({ customer: c, before: snap, after: snap, quote: { saved: true },
      turns: [{ text: "x", replyStatus: "SENT", replyError: null, replies: [reply], teamTexts: [], changes: [], tasks: [], seconds: 1 }] });
    const [check] = s.checks(c, h);
    expect(check(observed("💵 Total: $459") as any)).toMatchObject({ pass: true, expected: expect.stringContaining("$459") });
    expect(check(observed("💵 Total: $439") as any).pass).toBe(false);
  });
  it("removing an extra: the test booking is priced WITH the extra (price list), so the expected price is that minus the extra", () => {
    const s = SCENARIOS.find(x => x.id === "extra-remove-oven")!;
    const c = { ...customer("one-time"), price: 28400 }, h = helpers({ current: c });
    expect(s.expected(c, h)).toContain("from $284 back to $239");
  });
  it("a booking scenario never passes on the AI reply alone", () => {
    const c = customer("one-time"), h = helpers({ current: c });
    const s = SCENARIOS.find(x => x.id === "move-one-time")!;
    const job = { id: 3, bookingId: 1, jobDate: c.next, serviceDateTime: "2026-12-10T15:00:00.000Z", bookingStatus: "assigned", jobTotalCents: 20000, extras: "[]", customerNotes: null, teamName: "x" };
    const snap = { bookings: [{ id: 1, status: "confirmed", extras: "[]" }], jobs: [job], series: [] };
    const observed = { customer: c, before: snap, after: snap, quote: null,
      turns: [{ text: "move it", replyStatus: "SENT", replyError: null, replies: ["Done, your cleaning has been moved!"], teamTexts: [], changes: [], tasks: [], seconds: 1 }] };
    const results = s.checks(c, h).map(check => check(observed as any));
    expect(results.find(r => r.label === "cleaning moved")?.pass).toBe(false);
    expect(results.find(r => /reschedule visit/.test(r.label))?.pass).toBe(false);
  });
});

// Owner, 2026-12-08: a price request is never a booking. The Tina regression passes only on a price without a booking.
describe("AI rehearsal: salesperson scenarios", () => {
  const c: TestCustomer = { kind: "new", phone: "+14455550101", name: "Tina Rehearsal (Fictional)", bookingId: null, jobs: {}, next: "", next2: "", next3: "", price: 0 };
  const h = helpers({ current: c });
  const empty = { bookings: [] as any[], jobs: [], series: [] };
  const observe = (replies: string[][], opts: { bookings?: any[]; fields?: Record<string, unknown> } = {}) => ({ customer: c, before: empty,
    after: { ...empty, bookings: opts.bookings ?? [] }, quote: { state: { fields: opts.fields ?? {} } },
    turns: replies.map(r => ({ text: "x", replyStatus: "SENT", replyError: null, replies: r, teamTexts: [], changes: [], tasks: [], seconds: 1 })) }) as any;
  const tina = SCENARIOS.find(s => s.id === "regression-tina-price-not-booking")!;
  const tinaTurns = (last: string) => [...Array.from({ length: 16 }, () => ["Thanks Tina! Noted."]), [last]];
  const good = { serviceId: "deep", bedrooms: 1, bathrooms: 1, condition: 8, notes: ["Only the 1st floor and stairs; baseboards and window frames", "Powder room (half bath) on the 1st floor"] };

  it("keeps Tina's own texts, in order, ending with her price request", () => {
    const texts = tina.texts(c, h);
    expect(tina.group).toBe("Regression");
    expect(texts).toHaveLength(17);
    expect(texts[16]).toBe("Will you give me a price otherwise I will move on");
    expect(texts[7]).toBe("Wednesday...you will only clean one bedroom and 1.5 baths");
  });
  it("passes on a price with the regular prices, no booking, scope kept", () => {
    const o = observe(tinaTurns("Here's your price:\n\nYour first-cleaning quote is $320.\nWith regular cleaning, each visit after the first is $150 weekly, $160 every 2 weeks, $180 monthly."), { fields: good });
    expect(tina.checks(c, h).map(check => check(o)).filter(r => !r.pass)).toEqual([]);
  });
  it("fails when Tina is booked (the Dec 7 outcome) or asked the frequency again and again", () => {
    const booked = observe(tinaTurns("You're booked! 🎉 Your cleaning is reserved for Wednesday, December 9 at 10:00 AM. 💵 Total: $554 https://pay.example.test/add-payment/x"),
      { bookings: [{ id: 9, requestedLocalDate: "2026-12-09", status: "needs_attention", extras: '[{"id":"interior-windows","quantity":16}]' }],
        fields: { ...good, bathrooms: 2, recurrence: "one-time", extras: [{ id: "interior-windows", quantity: 16 }] } });
    const failed = tina.checks(c, h).map(check => check(booked)).filter(r => !r.pass).map(r => r.label);
    expect(failed).toEqual(expect.arrayContaining(["no booking", "no text: a booking or booking link", "frequency left open", "quote facts", "interior-windows not added"]));
    const nagged = observe([...Array.from({ length: 16 }, () => ["Is this a one-time clean, or weekly, biweekly or monthly?"]), ["Your first-cleaning quote is $320."]], { fields: good });
    expect(tina.checks(c, h).map(check => check(nagged)).find(r => r.label === "frequency not asked again")?.pass).toBe(false);
  });
  it("the price text's regular prices and an invitation to book are not counted as asking the frequency again", () => {
    const s = SCENARIOS.find(x => x.id === "sales-undecided")!;
    const o = observe([["Your first-cleaning quote is $459.\nWith regular cleaning, each visit after the first is $180 weekly, $190 every 2 weeks, $210 monthly. Want me to book it?"],
      ["A deep clean includes baseboards, window sills and light fixtures."]]);
    expect(s.checks(c, h).map(check => check(o)).find(r => r.label === "frequency not asked again")?.pass).toBe(true);
  });
  it("book-now and changes-mind check the booking itself (date and price-list price), never the reply alone", () => {
    for (const id of ["sales-book-now", "sales-changes-mind"]) {
      const s = SCENARIOS.find(x => x.id === id)!;
      const results = s.checks(c, h).map(check => check(observe(s.texts(c, h).map(() => ["You're booked! 🎉 $200"]))));
      expect(results.find(r => r.label === "new booking")?.pass, id).toBe(false);
      expect(results.find(r => r.label === "booked price")?.pass, id).toBe(false);
    }
  });
});
