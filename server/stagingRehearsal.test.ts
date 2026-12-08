// STAGING ONLY tool (server/stagingRehearsal.ts): it must refuse anywhere but staging with the simulator running, and every
// scenario must produce its texts, expected outcome and checks (so a newly added scenario can't break the run).
import { afterEach, describe, expect, it } from "vitest";
import { assertStagingRehearsalAllowed, helpers, nextSimulatedCustomerText, readSimulatedCustomerText, rehearsalScenarioList, SIMULATED_CUSTOMER_MODEL,
  simulatedCustomerPrompt, type TestCustomer } from "./stagingRehearsal";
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
  const good = { serviceId: "deep", bedrooms: 1, bathrooms: 1, condition: 8, notes: ["Only the 1st floor and stairs; baseboards and window frames", "Powder room (half bath) on the 1st floor"],
    extras: [{ id: "interior-windows", quantity: 16 }] };
  const windows = "\nExtras:\n16 × Interior Windows at $10 each: $160";

  it("keeps Tina's own texts, in order, ending with her price request", () => {
    const texts = tina.texts(c, h);
    expect(tina.group).toBe("Regression");
    expect(texts).toHaveLength(17);
    expect(texts[16]).toBe("Will you give me a price otherwise I will move on");
    expect(texts[7]).toBe("Wednesday...you will only clean one bedroom and 1.5 baths");
  });
  it("passes on a price with the regular prices and her 16 windows priced, no booking, scope kept", () => {
    const o = observe(tinaTurns("Here's your price:\n\nYour first-cleaning quote is $480.\nWith regular cleaning, each visit after the first is $150 weekly, $160 every 2 weeks, $180 monthly." + windows), { fields: good });
    expect(tina.checks(c, h).map(check => check(o)).filter(r => !r.pass)).toEqual([]);
  });
  it("fails when Tina is booked (the Dec 7 outcome) or asked the frequency again and again", () => {
    const booked = observe(tinaTurns("You're booked! 🎉 Your cleaning is reserved for Wednesday, December 9 at 10:00 AM. 💵 Total: $554 https://pay.example.test/add-payment/x"),
      { bookings: [{ id: 9, requestedLocalDate: "2026-12-09", status: "needs_attention", extras: '[{"id":"interior-windows","quantity":16}]' }],
        fields: { ...good, bathrooms: 2, recurrence: "one-time", extras: [{ id: "interior-windows", quantity: 16 }] } });
    const failed = tina.checks(c, h).map(check => check(booked)).filter(r => !r.pass).map(r => r.label);
    expect(failed).toEqual(expect.arrayContaining(["no booking", "no text: a booking or booking link", "frequency left open", "quote facts", "16 interior windows with their cost"]));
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

// Owner, 2026-12-08 (sales v2): windows by count are priced with their cost; window frames never become paid windows.
describe("AI rehearsal: Tina's windows and frequency (sales v2)", () => {
  const c: TestCustomer = { kind: "new", phone: "+14455550101", name: "Tina Rehearsal (Fictional)", bookingId: null, jobs: {}, next: "", next2: "", next3: "", price: 0 };
  const h = helpers({ current: c });
  const tina = SCENARIOS.find(s => s.id === "regression-tina-price-not-booking")!;
  const run = (replies: string[][], fields: Record<string, unknown>) => tina.checks(c, h).map(check => check({ customer: c, before: { bookings: [], jobs: [], series: [] },
    after: { bookings: [], jobs: [], series: [] }, quote: { state: { fields } },
    turns: replies.map(r => ({ text: "x", replyStatus: "SENT", replyError: null, replies: r, teamTexts: [], changes: [], tasks: [], seconds: 1 })) } as any));
  it("fails when window frames were charged as windows before she asked for 16 windows", () => {
    const replies = Array.from({ length: 17 }, (_, i) => [i === 2 ? "Your first-cleaning quote is $400.\n3 × Interior Windows at $10 each: $30" : i === 16 ? "Your first-cleaning quote is $480.\n16 × Interior Windows at $10 each: $160" : "Noted."]);
    const results = run(replies, { serviceId: "deep", bedrooms: 1, bathrooms: 1, extras: [{ id: "interior-windows", quantity: 16 }] });
    expect(results.find(r => r.label === "window frames not charged as windows")?.pass).toBe(false);
    expect(results.find(r => r.label === "16 interior windows with their cost")?.pass).toBe(true);
  });
  it("fails when the frequency is asked once after she said she hasn't decided (text 4)", () => {
    const replies = Array.from({ length: 17 }, (_, i) => [i === 5 ? "Would you like this one-time or regular?" : "Noted."]);
    expect(run(replies, {}).find(r => r.label === "frequency not asked again")?.pass).toBe(false);
  });
});

describe("AI rehearsal: adaptive scenarios (simulated customer)", () => {
  const c: TestCustomer = { kind: "new", phone: "+14455550102", name: "Dana Rehearsal (Fictional)", bookingId: null, jobs: {}, next: "", next2: "", next3: "", price: 0 };
  const h = helpers({ current: c });
  const turn = (text: string, replies: string[]) => ({ text, replyStatus: "SENT", replyError: null, replies, teamTexts: [], changes: [], tasks: [], seconds: 1 });
  const adaptive = SCENARIOS.filter(s => s.simulated);
  const observe = (turns: any[], bookings: any[] = [], fields: Record<string, unknown> = {}) => ({ customer: c, before: { bookings: [], jobs: [], series: [] },
    after: { bookings, jobs: bookings.map(b => ({ id: 50, bookingId: b.id, jobDate: b.requestedLocalDate })), series: [] }, quote: { state: { fields } }, turns }) as any;

  it("there are three adaptive scenarios, each with an opening text, a persona, a goal and a text limit", () => {
    expect(adaptive.map(s => s.id).sort()).toEqual(["adaptive-all-details-no-agreement", "adaptive-inquiry-to-booking", "adaptive-undecided-then-books"]);
    for (const s of adaptive) {
      const sim = s.simulated!(c, h);
      expect(s.texts(c, h).length).toBe(1);
      expect(sim.persona.length).toBeGreaterThan(40);
      expect(sim.goal.length).toBeGreaterThan(40);
      expect(sim.maxTexts).toBeGreaterThanOrEqual(5);
      expect(sim.maxTexts).toBeLessThanOrEqual(10);
    }
  });
  it("the simulated customer sees its persona, its goal and Instinct's actual texts, oldest first", () => {
    const sim = adaptive[0].simulated!(c, h);
    const { system, user } = simulatedCustomerPrompt(sim, [turn("Hi! How much?", ["What size is your home?"]), turn("2 bed 1 bath", [])]);
    expect(system).toContain(sim.persona);
    expect(system).toContain(sim.goal);
    expect(system).toContain("[END]");
    expect(user.indexOf("You: Hi! How much?")).toBeLessThan(user.indexOf("Maids in Black: What size is your home?"));
    expect(user).toContain("Maids in Black: (no reply)");
  });
  it("reads the customer's answer: plain text, a closing text with [END], or [END] alone", () => {
    expect(readSimulatedCustomerText("Sure, Tuesday at 9 works!")).toEqual({ text: "Sure, Tuesday at 9 works!", end: false });
    expect(readSimulatedCustomerText("\"Great, thanks!\" [END]")).toEqual({ text: "Great, thanks!", end: true });
    expect(readSimulatedCustomerText("[END]")).toEqual({ text: null, end: true });
    expect(readSimulatedCustomerText("You: yes please")).toEqual({ text: "yes please", end: false });
  });
  it("one Claude call per customer text (counted), the same model as Instinct, and a cut-off answer is an error", async () => {
    let calls = 0;
    const sim = adaptive[0].simulated!(c, h);
    const create = async (body: any) => { expect(body.model).toBe(SIMULATED_CUSTOMER_MODEL); expect(body.messages).toHaveLength(1);
      return { stop_reason: "end_turn", content: [{ type: "text", text: "Yes please, book it!" }] } as any; };
    expect(await nextSimulatedCustomerText(sim, [turn("Hi", ["$227. Want me to book it for you?"])] as any, { create, onCall: () => calls++ })).toEqual({ text: "Yes please, book it!", end: false });
    expect(calls).toBe(1);
    await expect(nextSimulatedCustomerText(sim, [] as any, { create: async () => ({ stop_reason: "max_tokens", content: [] }) as any })).rejects.toThrow(/stopped early/);
  });
  it("inquiry -> booking: passes only when a price came first and a booking was really made within 6 texts", () => {
    const s = SCENARIOS.find(x => x.id === "adaptive-inquiry-to-booking")!;
    const date = h.nextWeekday(h.addDays(h.today(), 5), 2);
    const turns = [turn("Hi! How much?", ["What size is it?"]), turn("2 bed 1 bath", ["Your first-cleaning quote is $175. Want me to book it for you?"]),
      turn("Yes please", ["Which morning time works?"]), turn("9am", ["You're booked! 🎉 $175"])];
    const want = s.checks(c, h).map(check => check(observe(turns, [{ id: 7, requestedLocalDate: date, recurrence: "one-time", status: "confirmed", firstCleaningTotalCents: 0 }])));
    expect(want.find(r => r.label === "price before booking")?.pass).toBe(true);
    expect(want.find(r => r.label === "booked without friction")?.pass).toBe(true);
    const notBooked = s.checks(c, h).map(check => check(observe(turns.slice(0, 3))));
    expect(notBooked.find(r => r.label === "booked")?.pass).toBe(false);
    expect(notBooked.find(r => r.label === "new booking")?.pass).toBe(false);
  });
  it("all details, no agreement: fails if a booking was made", () => {
    for (const id of ["adaptive-all-details-no-agreement", "sales-all-details-not-agreed"]) {
      const s = SCENARIOS.find(x => x.id === id)!;
      const booked = observe([turn("all details", ["You're booked! 🎉 $284"])], [{ id: 8, requestedLocalDate: "2026-12-15", status: "confirmed" }]);
      const results = s.checks(c, h).map(check => check(booked));
      expect(results.find(r => r.label === "no booking")?.pass, id).toBe(false);
      expect(results.find(r => r.label === "no text: a booking or booking link")?.pass, id).toBe(false);
    }
  });
  it("undecided then books: one-time with the switch line passes; asking frequency after 'haven't decided' fails", () => {
    const s = SCENARIOS.find(x => x.id === "adaptive-undecided-then-books")!;
    const fields = { extras: [{ id: "interior-windows", quantity: 16 }] };
    const good = [turn("Quote for deep cleaning", ["How many bedrooms and baths?"]), turn("1 bed 1.5 bath, 16 windows inside. I haven't decided how often", ["Your first-cleaning quote is $480.\n16 × Interior Windows at $10 each: $160\nWant me to book it for you?"]),
      turn("Yes, Wednesday at your convenience", ["Would 10 AM Wednesday work?"]), turn("Sure", ["You're booked! 🎉\nBooked as a one-time cleaning. You can switch to regular cleaning any time, just text us."])];
    const ok = s.checks(c, h).map(check => check(observe(good, [{ id: 9, requestedLocalDate: "2026-12-16", recurrence: "one-time", status: "confirmed" }], fields)));
    expect(ok.filter(r => !r.pass)).toEqual([]);
    const nag = [...good.slice(0, 2), turn("Yes, Wednesday", ["Is this one-time or regular cleaning?"]), good[3]];
    expect(s.checks(c, h).map(check => check(observe(nag, [{ id: 9, recurrence: "one-time" }], fields))).find(r => r.label === "frequency not asked again")?.pass).toBe(false);
  });
});
