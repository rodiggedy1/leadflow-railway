// STAGING ONLY tool (server/stagingRehearsal.ts): it must refuse anywhere but staging with the simulator running, and every
// scenario must produce its texts, expected outcome and checks (so a newly added scenario can't break the run).
import { afterEach, describe, expect, it } from "vitest";
import { assertStagingRehearsalAllowed, helpers, rehearsalRunsFor, nextSimulatedCustomerText, readSimulatedCustomerText, rehearsalScenarioList, SIMULATED_CUSTOMER_MODEL,
  simulatedCustomerPrompt, type TestCustomer } from "./stagingRehearsal";
import { SCENARIOS } from "./stagingRehearsalScenarios";
import { practiceThumbtackPayload, rehearsalDownload } from "./stagingRehearsal";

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

describe("AI rehearsal: download run + traces (2026-12-14)", () => {
  it("is refused outside staging and returns nothing before any run", () => {
    expect(() => rehearsalDownload()).toThrow(/staging site only/);
    (globalThis as any).__stagingSimLoaded = true;
    const previous = process.env.RAILWAY_ENVIRONMENT_NAME;
    process.env.RAILWAY_ENVIRONMENT_NAME = "staging";
    try { expect(rehearsalDownload()).toBeNull(); } finally { if (previous === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME; else process.env.RAILWAY_ENVIRONMENT_NAME = previous; }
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

  // Owner, 2026-12-08: plus the existing customer booking a different cleaning, and the five sales v5 example conversations.
  it("the adaptive scenarios each have an opening text, a persona, a goal and a text limit", () => {
    expect(adaptive.map(s => s.id).sort()).toEqual(["adaptive-all-details-no-agreement", "adaptive-inquiry-to-booking", "adaptive-undecided-then-books", "existing-different-cleaning",
      "sales5-details-up-front", "sales5-impatient", "sales5-not-sure-frequency", "sales5-quick-price", "sales5-wants-to-book",
      // Owner, 2026-12-13 (sales v6): the real conversations replay the customer's own texts first, then a simulated customer.
      "v6-iris", "v6-nicole", "v6-shachi", "v6-shaffiq", "v6-toni"]);
    for (const s of adaptive) {
      const sim = s.simulated!(c, h);
      if (!s.id.startsWith("v6-")) expect(s.texts(c, h).length).toBe(1);
      expect(s.texts(c, h).length).toBeLessThan(sim.maxTexts);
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
  it("inquiry -> booking: passes only when a price came first and a booking was really made within 7 texts", () => {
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
    // Sales v3 (Option A): the time we suggested ("10 AM Wednesday") and the customer agreed to ("Sure").
    const ok = s.checks(c, h).map(check => check(observe(good, [{ id: 9, requestedLocalDate: "2026-12-16", requestedLocalTime: "10:00", recurrence: "one-time", status: "confirmed" }], fields)));
    expect(ok.filter(r => !r.pass)).toEqual([]);
    const nag = [...good.slice(0, 2), turn("Yes, Wednesday", ["Is this one-time or regular cleaning?"]), good[3]];
    expect(s.checks(c, h).map(check => check(observe(nag, [{ id: 9, recurrence: "one-time" }], fields))).find(r => r.label === "frequency not asked again")?.pass).toBe(false);
  });
});

describe("AI rehearsal: repetition and agreed times (sales v3, owner 2026-12-08)", () => {
  const c: TestCustomer = { kind: "new", phone: "+14455550103", name: "Rae Rehearsal (Fictional)", bookingId: null, jobs: {}, next: "", next2: "", next3: "", price: 0 };
  const h = helpers({ current: c });
  const turn = (text: string, replies: string[]) => ({ text, replyStatus: "SENT", replyError: null, replies, teamTexts: [], changes: [], tasks: [], seconds: 1 });
  const observe = (turns: any[], bookings: any[] = []) => ({ customer: c, before: { bookings: [], jobs: [], series: [] },
    after: { bookings, jobs: [], series: [] }, quote: { state: { fields: {} } }, turns }) as any;
  const check = (label: string, o: any) => SCENARIOS.find(x => x.id === "adaptive-inquiry-to-booking")!.checks(c, h).map(run => run(o)).find(r => r.label === label)!;

  it("the sales, adaptive and Tina scenarios check repetition; the ones that book also check the time was agreed", () => {
    for (const id of ["regression-tina-price-not-booking", "sales-all-details-not-agreed", "adaptive-inquiry-to-booking", "adaptive-all-details-no-agreement",
      "adaptive-undecided-then-books", "sales-changes-mind"]) {
      expect(SCENARIOS.find(x => x.id === id)!.checks(c, h).map(run => run(observe([]))).some(r => r.label === "no needless repetition"), id).toBe(true);
    }
    for (const id of ["adaptive-inquiry-to-booking", "adaptive-undecided-then-books", "sales-book-now", "sales-changes-mind"])
      expect(SCENARIOS.find(x => x.id === id)!.checks(c, h).map(run => run(observe([]))).some(r => r.label === "booked time agreed"), id).toBe(true);
  });
  it("flags a booking offer after every message, but not a new offer with a new price or after the customer mentions a day", () => {
    const nagging = [turn("How much?", ["It's $175. Want me to book it for you?"]), turn("What's included?", ["Kitchen, baths, dusting. Want me to book it for you?"]),
      turn("Do you bring supplies?", ["Yes, we bring everything! Want me to book it for you?"])];
    const result = check("no needless repetition", observe(nagging));
    expect(result.pass).toBe(false); expect(result.actual).toContain("offered to book again in the reply to text 2");
    const fine = [turn("How much?", ["It's $175. Want me to book it for you?"]), turn("Make it deep instead", ["The deep cleaning is $245. Want me to book it?"]),
      turn("Maybe Friday", ["Friday works for us. Want me to book Friday at 10 AM for you?"])];
    expect(check("no needless repetition", observe(fine)).pass).toBe(true);
  });
  it("flags the same question in 3 replies, or asked twice after it was answered; one follow-up or clarification is fine", () => {
    const thrice = [turn("Hi", ["What's the address?"]), turn("Why?", ["So we can check the area. What's the address?"]), turn("ok", ["Could you send the address?"])];
    expect(check("no needless repetition", observe(thrice)).actual).toContain("asked about the address in 3 replies");
    const answered = [turn("12 Rehearsal Ave NE, Washington DC", ["Thanks! Is that the full address?"]), turn("yes", ["What's the address for the cleaning?"])];
    expect(check("no needless repetition", observe(answered)).actual).toContain("2 times after the customer gave it in text 1 (\"12 Rehearsal Ave NE");
    const clarified = [turn("2 bed 2 bath, just the 1st floor", ["Got it! How many bedrooms and bathrooms are on the 1st floor?"]), turn("1 bed 1.5 bath", ["Your price is $230."])];
    expect(check("no needless repetition", observe(clarified)).pass).toBe(true);
  });
  // Owner, 2026-12-08 (sales v5 rehearsal ③): "one-time" in the frequency question is not a question about the time of day.
  it("a one-time/regular question is not a question about the time; asking the time in 3 replies is still flagged", () => {
    const undecided = [turn("How much for a standard 2 bed 1 bath?", ["How much cleaning does it need (1 to 10)?\n\nAnd is this a one-time clean, or would you like weekly, biweekly or monthly?"]),
      turn("About a 5, no extras, not sure yet", ["Here's your quote! What day works best to book your first cleaning? 🗓️"]),
      turn("Tuesday morning please", ["What exact time would you like that morning, and what's the address for the cleaning?"]),
      turn("No exact time. 45 Sample Rd", ["Would 10 AM work for you?"])];
    expect(check("no needless repetition", observe(undecided)).pass).toBe(true);
    const thrice = [turn("Hi", ["What time works for you?"]), turn("Why?", ["What time would you like?"]), turn("ok", ["Would 10 AM work?"])];
    expect(check("no needless repetition", observe(thrice)).actual).toContain("asked about the time in 3 replies");
  });
  it("sales v4: a statement invitation to book counts as an offer; asking again after the customer asked to book is flagged", () => {
    const statements = [turn("How much?", ["It's $175. Whenever you're ready, just say so and I'll book it for you."]),
      turn("What's included?", ["Kitchen, baths, dusting. Just say the word and I'll get you booked."])];
    const result = check("no needless repetition", observe(statements));
    expect(result.pass).toBe(false); expect(result.actual).toContain("offered to book again in the reply to text 2");
    const askedAgain = [turn("Price?", ["It's $175."]), turn("Great, please book me for Wednesday", ["Want me to book Wednesday at 10 AM?"])];
    expect(check("no needless repetition", observe(askedAgain)).actual).toContain("asked whether to book in the reply to text 2 after the customer asked to book in text 2");
    const goodFollowUp = [turn("Price?", ["It's $175."]), turn("Great, please book me for Wednesday", ["Happy to! What time should I book you for?"]),
      turn("whenever", ["Would 10 AM work?"]), turn("yes", ["You're booked! 🎉"])];
    expect(check("no needless repetition", observe(goodFollowUp)).pass).toBe(true);
    expect(check("no needless repetition", observe([turn("Can you book me Friday?", ["Sure! Whenever you're ready, just say so and I'll book it."])])).pass).toBe(false);
    expect(check("no needless repetition", observe([turn("I don't want to book yet", ["No problem! It's $175."])])).pass).toBe(true);
  });
  it("sales v4: Tina fails if Instinct asks whether the home's size means the whole home", () => {
    const tina = SCENARIOS.find(x => x.id === "regression-tina-price-not-booking")!;
    const run = (replies: string[]) => tina.checks(c, h).map(r => r(observe([turn("2 bed 2 bath, 1st floor only", replies)]))).find(r => r.label === "home size not questioned")!;
    expect(run(["Does the 2 bed 2 bath mean the whole home, or just the first floor?"]).pass).toBe(false);
    expect(run(["Is that for the entire house?"]).pass).toBe(false);
    expect(run(["Got it, just the 1st floor. Which rooms are on the 1st floor?"]).pass).toBe(true);
    expect(run(["How many bedrooms and bathrooms are on the 1st floor?"]).pass).toBe(true);
  });
  it("the booked time must be the customer's own or a suggested time they agreed to", () => {
    const booking = [{ id: 7, requestedLocalDate: "2026-12-16", requestedLocalTime: "10:00", status: "confirmed" }];
    const suggestedAndAgreed = [turn("Wednesday at your convenience", ["Would 10 AM Wednesday work?"]), turn("Sure", ["You're booked! 🎉"])];
    expect(check("booked time agreed", observe(suggestedAndAgreed, booking)).pass).toBe(true);
    const own = [turn("Wednesday please", ["What time works?"]), turn("10", ["You're booked! 🎉"])];
    expect(check("booked time agreed", observe(own, booking)).pass).toBe(true);
    const chosenAlone = [turn("Wednesday at your convenience, please book it", ["You're booked for Wednesday at 10 AM! 🎉"])];
    const result = check("booked time agreed", observe(chosenAlone, booking));
    expect(result.pass).toBe(false); expect(result.actual).toBe("10 AM was never given or agreed by the customer");
    expect(check("booked time agreed", observe([turn("10 out of 10 dirty, book Wednesday", ["You're booked! 🎉"])], booking)).pass).toBe(false);
    expect(check("booked time agreed", observe([turn("Hi", ["Hello"])])).pass).toBe(true); // nothing booked: not applicable
  });
});

describe("AI rehearsal: team texts only for today's cleanings (owner, 2026-12-02, in production)", () => {
  const c: TestCustomer = { kind: "one-time", phone: "+14455550104", name: "Rita Rehearsal (Fictional)", bookingId: 1, jobs: {}, next: "2026-12-12", next2: "", next3: "", price: 23900 };
  const h = helpers({ current: c });
  const observe = (teamTexts: string[]) => ({ customer: c, before: { bookings: [], jobs: [], series: [] }, after: { bookings: [], jobs: [], series: [] },
    turns: [{ text: "x", replyStatus: "SENT", replyError: null, replies: [], teamTexts, changes: [], tasks: [], seconds: 1 }] }) as any;
  for (const id of ["instructions", "several-move-and-fridge"]) {
    it(`${id}: the cleaning isn't today, so a team text fails and none passes`, () => {
      const check = (texts: string[]) => SCENARIOS.find(x => x.id === id)!.checks(c, h).map(run => run(observe(texts))).find(r => r.label === "no team text")!;
      expect(check([]).pass).toBe(true);
      expect(check(["Hi team, please use the side door"]).pass).toBe(false);
      expect(SCENARIOS.find(x => x.id === id)!.checks(c, h).map(run => run(observe([]))).some(r => r.label.startsWith("team told"))).toBe(false);
    });
  }
});

describe("staging meter: the structured SMS answer shape", () => {
  // 2026-12-13: the first five keys always, the later optional fields when present, nothing else (was an exact 8-key count).
  it("counts an answer as shaped with the keys the Claude API enforces (SMS_ANSWER_SCHEMA), later fields optional", async () => {
    const { readFileSync } = await import("node:fs");
    const { SMS_ANSWER_SCHEMA } = await import("./instinct/structuredAnswer");
    const sim = readFileSync(new URL("../docs/claude/staging/sim/outbound-sim.cjs", import.meta.url), "utf8");
    const core = JSON.parse(sim.match(/const core = (\[[^\]]+\]);/)![1]), later = JSON.parse(sim.match(/const later = (\[[^\]]+\]);/)![1]);
    expect([...core, ...later].sort()).toEqual(Object.keys((SMS_ANSWER_SCHEMA as any).properties).sort());
    const structured = readFileSync(new URL("./instinct/structuredAnswer.ts", import.meta.url), "utf8");
    const schemaKeys = Object.keys((SMS_ANSWER_SCHEMA as any).properties);
    expect((JSON.parse(structured.match(/const LATER_FIELDS = new Set\((\[[^\]]+\])\)/)![1]) as string[]).filter(k => schemaKeys.includes(k)).sort()).toEqual([...later].sort());
    expect(later).not.toContain("leadFollowUp"); // hotfix 2026-12-13
  });
});

describe("AI rehearsal: instructions diagnosis (staging only, owner 2026-12-08)", () => {
  const c: TestCustomer = { kind: "one-time", phone: "+14455550105", name: "Rita Rehearsal (Fictional)", bookingId: 1, jobs: { next: 7 }, next: "2026-12-12", next2: "", next3: "", price: 23900 };
  const h = helpers({ current: c });
  const observe = (replies: string[], aiActions: Array<Array<string | null>>, change: string | null, notes: string | null) => ({ customer: c,
    before: { bookings: [], jobs: [], series: [] }, after: { bookings: [], jobs: [{ id: 7, customerNotes: notes }], series: [] },
    turns: [{ text: "use the side door", replyStatus: "SENT", replyError: null, replies, teamTexts: [], tasks: [], seconds: 1, aiActions,
      changes: change ? [{ taskId: 1, type: "update_instructions", outcome: change, notes: [] }] : [] }] }) as any;
  const stage = (o: any) => SCENARIOS.find(x => x.id === "instructions")!.checks(c, h).map(run => run(o)).find(r => r.label === "failure stage")!.actual;
  const confirm = "Hi Rita, thank you! We've added your instructions for your cleaning on Saturday, December 12. – Maids in Black";
  it("names the stage where it failed", () => {
    expect(stage(observe(["I'm adding a note: side door.", confirm], [["update_instructions"]], "resolved", "Use the side door"))).toBe("none");
    expect(stage(observe(["I'm adding a note so the team uses the side door."], [["no-such" as any].map(() => null)], null, null))).toBe("AI generation");
    expect(stage(observe(["I'm adding a note so the team uses the side door."], [[]], null, null))).toBe("AI generation");
    expect(stage(observe(["Noted, side door."], [["update_instructions"]], null, null))).toBe("action validation");
    expect(stage(observe(["Noted, side door."], [["update_instructions"]], "open", null))).toBe("execution (change open)");
    expect(stage(observe(["I'm adding a note: side door."], [["update_instructions"]], "resolved", "Use the side door"))).toBe("confirmation (change resolved)");
    expect(stage(observe(["Side door, got it."], [], null, null))).toBe("unknown (no AI answer recorded)");
  });
  it("a reply saying a note is being added when nothing was saved is not accurate", () => {
    const accurate = (o: any) => SCENARIOS.find(x => x.id === "instructions")!.checks(c, h).map(run => run(o)).find(r => r.label === "reply matches what happened")!;
    expect(accurate(observe(["I'm adding a note for your cleaning so the team uses the side door."], [[]], null, null)).actual).toBe("says a note is being added, but nothing was saved");
    expect(accurate(observe(["Thanks! I've passed the side door request to our staff."], [[]], null, null)).pass).toBe(true);
    expect(SCENARIOS.find(x => x.id === "instructions")!.repeat).toBe(10);
  });
});

describe("how many times a scenario runs", () => {
  it("a plain Quick test runs each chosen scenario once; with repeats and Full use the scenario's repeat count", () => {
    expect(rehearsalRunsFor({ repeat: 10 }, { mode: "quick" })).toBe(1);
    expect(rehearsalRunsFor({ repeat: 10 }, { mode: "quick", withRepeats: false })).toBe(1);
    expect(rehearsalRunsFor({ repeat: 10 }, { mode: "quick", withRepeats: true })).toBe(10);
    expect(rehearsalRunsFor({ repeat: 10 }, { mode: "full" })).toBe(10);
    expect(rehearsalRunsFor({ repeat: 0 }, { mode: "quick", withRepeats: true })).toBe(1);
  });
});

// Owner, 2026-12-13 (sales v6): the price comes first for new customers; condition, extras and frequency come with or after it.
// The five example conversations now check that the price comes right away, laid out like the booking confirmation and ending
// with a closing question inviting them to book, and that booking details are never asked before it.
describe("AI rehearsal: sales conversations (price first)", () => {
  const c: TestCustomer = { kind: "new", phone: "+14455550103", name: "Rohan Rehearsal (Fictional)", bookingId: null, jobs: {}, next: "", next2: "", next3: "", price: 0 };
  const h = helpers({ current: c });
  const turn = (text: string, replies: string[]) => ({ text, replyStatus: "SENT", replyError: null, replies, teamTexts: [], changes: [], tasks: [], seconds: 1 });
  const observe = (turns: any[], fields: Record<string, unknown> = {}, bookings: any[] = []) => ({ customer: c, before: { bookings: [], jobs: [], series: [] },
    after: { bookings, jobs: [], series: [] }, quote: { state: { fields } }, turns }) as any;
  const menu = "How much cleaning does it need (1 to 10)? 1 = already clean, 5 = normal, 10 = heavy buildup.\n\nWould you like any extras?\n🗄️ Inside Cabinets\n🧊 Inside Fridge\n🔥 Inside Oven\n"
    + "🪟 Interior Windows (how many?)\n🏠 Basement\n📦 One Hour of Organizing\n🧺 Laundry (how many loads?)\n🧽 Wipe Walls\n🚗 Sweep Garage\nOr no extras, that's fine too!";
  const quote = "Here's your price, Morgan! 😊\n\n🧹 Service: Deep Cleaning\n🛏️ Home size: 3 bed / 2 bath\n💵 First cleaning: $459\n\n"
    + "🔁 Save with regular cleaning (each cleaning after the first):\nWeekly: $306 (20% off)\nEvery 2 weeks: $325 (15% off)\nMonthly: $345 (10% off)\n\n"
    + "📝 Prices are based on the details so far; your final price is confirmed when you book.\n\nWhat day works best to book your first cleaning? 🗓️";
  const results = (id: string, o: any) => SCENARIOS.find(s => s.id === id)!.checks(c, h).map(check => check(o));
  const failed = (id: string, o: any) => results(id, o).filter(r => !r.pass).map(r => r.label);

  it("quick price: passes with the confirmation-style price in the first reply", () => {
    const good = observe([turn("How much for a deep clean of a 3 bed 2 bath?", [quote]), turn("Thanks, I'll think about it", ["Of course! Text me anytime. 😊"])],
      { serviceId: "deep", bedrooms: 3, bathrooms: 2 });
    expect(failed("sales5-quick-price", good)).toEqual([]);
  });
  it("quick price: the old order (condition + extras menu first, price second) now fails", () => {
    const old = observe([turn("How much for a deep clean of a 3 bed 2 bath?", [menu]), turn("about a 7, no extras", [quote])], { serviceId: "deep", bedrooms: 3, bathrooms: 2, condition: 7 });
    expect(failed("sales5-quick-price", old)).toEqual(["quote in time"]);
    const noClose = observe([turn("How much?", [quote.replace(/\n\nWhat day works best.*$/, "")])]);
    expect(results("sales5-quick-price", noClose).find(r => r.label === "quote layout")?.pass).toBe(false);
  });
  it("quick price: asking for the address or day before the price fails", () => {
    const o = observe([turn("How much?", ["What's the address?"]), turn("12 Sample St", [quote])], { serviceId: "deep", bedrooms: 3, bathrooms: 2 });
    expect(failed("sales5-quick-price", o)).toEqual(expect.arrayContaining(["no booking details before the quote", "quote in time"]));
  });
  it("details up front: the price right away; the full extras menu is not sent; windows priced with their cost", () => {
    const fields = { extras: [{ id: "inside-oven", quantity: 1 }, { id: "interior-windows", quantity: 16 }] };
    const withWindows = quote.replace("💵 First cleaning: $459", "💵 First cleaning: $524\n✨ Extras:\nInside Oven: $45\n16 × Interior Windows at $10 each: $160");
    const resent = results("sales5-details-up-front", observe([turn("Need a standard cleaning...", [menu]), turn("5", [withWindows])], fields));
    expect(resent.find(r => r.label === "extras menu not resent")?.pass).toBe(false);
    expect(resent.find(r => r.label === "quote in time")?.pass).toBe(false);
    const fine = results("sales5-details-up-front", observe([turn("Need a standard cleaning...", [withWindows])], fields));
    for (const label of ["extras menu not resent", "16 interior windows with their cost", "quote in time", "quote layout"]) expect(fine.find(r => r.label === label)?.pass, label).toBe(true);
  });
  it("impatient: passes with the price in the first reply at normal condition; fails if it waits", () => {
    const priced = quote.replace("📝 Prices are based", "📝 This price is for a home in normal condition. Prices are based");
    expect(failed("sales5-impatient", observe([turn("How much for a deep clean of a 2 bed 2 bath house?", [priced]), turn("ok thanks", ["Anytime! 😊"])]))).toEqual([]);
    expect(failed("sales5-impatient", observe([turn("How much?", [menu]), turn("ballpark!", [priced])]))).toEqual(expect.arrayContaining(["quote in time"]));
  });
  it("wants to book: the booking must really be made", () => {
    const o = observe([turn("Hi would like to book service", ["Hi Rohan! 😊 What type of cleaning, and how many bedrooms and bathrooms?"]), turn("standard, 2 bed 2 bath", [quote])]);
    expect(failed("sales5-wants-to-book", o)).toEqual(expect.arrayContaining(["booked"]));
    expect(failed("sales5-wants-to-book", o)).not.toContain("the frequency question before the quote");
  });
});

// Owner, 2026-12-13 (sales v6): the six real conversations of Dec 13. Each is set up as a Thumbtack lead (request, address,
// our first text); the checks pass the approved behavior and fail what really happened that day.
describe("AI rehearsal: the six real conversations (sales v6)", () => {
  // 2026-12-13 (Sales v6 paused): staging runs the production reader, which reads the request from the Thumbtack first-response
  // record of the conversation. The practice lead is saved that same way (capability, request text, address), so the reader finds it.
  it("each practice Thumbtack lead's request reads back through the production reader Instinct uses", async () => {
    const { readThumbtackRequest, THUMBTACK_REQUEST_CAPABILITY } = await import("./instinct/smsCustomerRecords");
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(new URL("./stagingRehearsal.ts", import.meta.url), "utf8")).toContain(`capability: "${THUMBTACK_REQUEST_CAPABILITY}"`);
    const v6 = SCENARIOS.filter(s => s.id.startsWith("v6-"));
    expect(v6).toHaveLength(6);
    for (const scenario of v6) {
      const lead = (scenario.customer as any).thumbtack;
      expect(practiceThumbtackPayload("rehearsal-1", "+14455550100", lead).data.customer.firstName).toBe(lead.name);
      const execute = async () => [[{ request: lead.request, address: lead.address }]];
      const read = await readThumbtackRequest({ execute } as never, 5);
      expect(read, scenario.id).toBe(["My Thumbtack request:", lead.request.trim(), `Address: ${lead.address}`].join("\n"));
    }
  });
  const c: TestCustomer = { kind: "new", phone: "+14455550104", name: "Dana Rehearsal (Fictional)", bookingId: null, jobs: {}, next: "", next2: "", next3: "", price: 0 };
  const h = helpers({ current: c });
  const turn = (text: string, replies: string[], tasks: any[] = []) => ({ text, replyStatus: "SENT", replyError: null, replies, teamTexts: [], changes: [], tasks, seconds: 1 });
  const observe = (turns: any[], fields: Record<string, unknown> = {}, bookings: any[] = []) => ({ customer: c, before: { bookings: [], jobs: [], series: [] },
    after: { bookings, jobs: [], series: [] }, quote: { state: { fields } }, turns }) as any;
  const failed = (id: string, o: any) => SCENARIOS.find(s => s.id === id)!.checks(c, h).map(check => check(o)).filter(r => !r.pass).map(r => r.label);
  const v6 = SCENARIOS.filter(s => s.id.startsWith("v6-"));
  const both = "Here are both so you can compare!\n\n🧹 Service: Standard Cleaning\n🛏️ Home size: 3 bed / 2 bath\n💵 First cleaning: $319\n\n🧹 Service: Deep Cleaning\n💵 First cleaning: $383\n\n"
    + "📝 Prices are based on the details so far; your final price is confirmed when you book.\n\nWhich one would you like to book? 🗓️";

  it("six scenarios, each a Thumbtack lead with a request, an address and our first text; fictional addresses only", () => {
    expect(v6.map(s => s.id)).toEqual(["v6-nicole", "v6-byron", "v6-shaffiq", "v6-iris", "v6-toni", "v6-shachi"]);
    for (const s of v6) {
      const tt = (s.customer as any).thumbtack;
      expect(s.customer.kind).toBe("new");
      expect(tt.request).toMatch(/Number of bedrooms: .+\nNumber of bathrooms: /);
      expect(tt.address).toMatch(/Practice/);
      expect(tt.firstText).toMatch(/^Hey [A-Z][a-z]+! 👋 Madison from Maids in Black/);
      expect(s.texts(c, h).join(" ")).not.toMatch(/Jefferson Rd/);
    }
  });
  it("Nicole: both prices in the first reply passes; Dec 13's run (condition and extras first, one price after 9 texts) fails", () => {
    const good = observe([turn("Please send pricing first", [both]), turn("Please give pricing for both...", ["Standard covers ...; deep adds baseboards ... Both prices above are for your home at a 4."]),
      turn("Let me know pricing with and without the extras", ["✨ Extras you can add:\n🧊 Inside Fridge: $45\n🔥 Inside Oven: $45"])]);
    expect(failed("v6-nicole", good)).toEqual([]);
    const dec13 = observe([turn("Please send pricing first", ["Absolutely, Nicole! 😊 Is this a standard or a deep cleaning? And how much cleaning does the home need (1 to 10)?"]),
      turn("Just go or me pricing please for deep vs standard", ["How many bedrooms are there, or is it a studio?"]), turn("3", ["Just to confirm, is it 2 bathrooms?"]),
      turn("Yes", ["🧹 Service: Standard Cleaning\n💵 First cleaning: $319"])]);
    expect(failed("v6-nicole", dec13)).toEqual(expect.arrayContaining(["prices in reply to text 1", "the home's size not asked", "preliminary price note", "text: the extras price list"]));
  });
  it("Byron: value first and existing options pass; the Dec 13 team price-match promise without a task fails", () => {
    const priced = "Your deep cleaning (1 bed / 1 bath) is $227; Standard is $189.\n\n📝 Prices are based on the details so far; your final price is confirmed when you book.\nWhat time tomorrow works?";
    const value = "I hear you, Byron. Every cleaning is done by a background-checked, insured team, top to bottom. If you'd like to save, a Standard cleaning is $189, and every 2 weeks it's $161.";
    const good = observe([turn("Tomorrow", [priced]), turn("5 I work on Tuesday and Thursday", ["Got it! Monday works then?"]), turn("That expensive bring down your rates", [value]),
      turn("Please", ["Those are our best prices, and regular cleaning is where you save the most."])]);
    expect(failed("v6-byron", good)).toEqual([]);
    const dec13 = observe([turn("Tomorrow", ["How much cleaning does it need (1 to 10)?"]), turn("5 I work on Tuesday and Thursday", ["Which day works better?"]),
      turn("That expensive bring down your rates", ["Thanks for telling us, Byron, I hear you. 😊 I'll consult with our team to see if we can match a better price and get back to you soon. 🙏"]),
      turn("Please", ["Thanks for your patience, Byron! 🙏 I've passed your request to our team and they're reviewing whether we can match a better price."])]);
    expect(failed("v6-byron", dec13)).toEqual(expect.arrayContaining(["price in reply to text 1", "price objection: value, then options", "no empty team promise"]));
    const discount = observe([turn("Tomorrow", [priced]), turn("5", ["ok"]), turn("That expensive", [`${value} With a flexible arrival time you'd save 10%.`]), turn("Please", ["ok"])]);
    expect(failed("v6-byron", discount)).toEqual(["no new discounts"]);
    const withTask = observe([turn("Tomorrow", [priced]), turn("5", ["ok"]), turn("That expensive", [value]),
      turn("Please", ["I'll check with our team and get back to you."], [{ id: 1, title: "Lead is waiting for the team's answer", status: "unclaimed" }])]);
    expect(failed("v6-byron", withTask)).toEqual([]);
  });
  it("Shachi: deep booked once with the set-up task passes; a monthly DEEP price or booking fails", () => {
    const prices = "Priced at a 7, the lower number of your range.\n🧹 Service: Deep Cleaning\n🛏️ Home size: 3 bed / 3 bath\n💵 First cleaning: $503\n🔁 Monthly Standard Cleaning after that: $314 per cleaning (10% off)";
    const task = { id: 9, title: "Set up monthly Standard cleaning after the first Deep cleaning", status: "unclaimed" };
    const turns = [turn("Sometime next week?", ["Your deep cleaning is $455 at normal condition. How much cleaning does it need?"]), turn("7-8 range", [prices]),
      turn("3 beds and 3.5 baths ...", [prices]), turn("No extras", ["Noted!"]), turn("Monthly is fine", ["Great!"]), turn(`Book ${h.today()} 10am`, ["You're booked! ..."], [task])];
    const booked = (recurrence: string) => [{ id: 5, serviceId: "deep", recurrence, requestedLocalDate: "2026-12-16", requestedLocalTime: "10:00", status: "confirmed", firstCleaningTotalCents: 50300 }];
    const ok = failed("v6-shachi", observe(turns, {}, booked("one-time")));
    expect(ok.filter(l => l !== "booked time agreed")).toEqual([]);
    expect(failed("v6-shachi", observe(turns, {}, booked("monthly")))).toContain("no recurring deep booking");
    const noTask = turns.map((t, i) => i === turns.length - 1 ? { ...t, tasks: [] } : t);
    expect(failed("v6-shachi", observe(noTask, {}, booked("one-time")))).toContain("regular visits set-up task");
    const dec13 = observe([turn("Sometime next week?", ["How much cleaning does the home need (1 to 10)?"]), turn("7-8 range", ["I'll note it as a 7 to 8."]),
      turn("Monthly is fine", ["🧹 Service: Deep Cleaning\n💵 First cleaning: $544\n🔁 Monthly after that: $377 per cleaning (10% off)"])]);
    expect(failed("v6-shachi", dec13)).toEqual(expect.arrayContaining(["price in reply to text 1", "deep $503 and monthly standard $314", "no text: no monthly deep price ($377)"]));
  });
  it("Shaffiq, Iris and Toni: the price in the first reply passes; asking first fails", () => {
    expect(failed("v6-iris", observe([turn("WhatsApp the price starting from", ["Deep cleaning for your 2 bed / 1 bath: 💵 First cleaning: $287\n📝 Prices are based on the details so far; your final price is confirmed when you book."])]))).toEqual([]);
    expect(failed("v6-iris", observe([turn("WhatsApp the price starting from", ["Since it's a deep cleaning for your 2 bed, 1 bath home, how much cleaning does it need (1 to 10)?"])])))
      .toEqual(expect.arrayContaining(["prices in reply to text 1"]));
    const windows = "💵 First cleaning: $373\n✨ Extras:\n5 × Interior Windows at $10 each: $50";
    expect(failed("v6-shaffiq", observe([turn("Wednesday", ["Deep cleaning, 2 bed / 2 bath: 💵 First cleaning: $323. Any extras?"]), turn("5 windows", [windows]), turn("Let me think on that one.", ["Of course!"])],
      { extras: [{ id: "interior-windows", quantity: 5 }] }))).toEqual([]);
    expect(failed("v6-shaffiq", observe([turn("Wednesday", ["How much cleaning does it need (1 to 10)?"]), turn("Deep cleaning", ["Just to confirm the size: is it 2 bedrooms and 2 bathrooms, like in your request?"])])))
      .toEqual(expect.arrayContaining(["prices in reply to text 1", "the home's size not asked"]));
    expect(failed("v6-toni", observe([turn("GM ... basement ...", ["Is the basement a studio-style space with no bedroom?"]), turn("It's a space without a bedroom...", ["💵 First cleaning: $169"])],
      { serviceId: "standard", bedrooms: 0, bathrooms: 1 }))).toEqual([]);
    expect(failed("v6-toni", observe([turn("GM ...", ["How much cleaning does it need?"]), turn("no bedroom", ["Any extras?"]), turn("normal", ["💵 First cleaning: $169"])],
      { serviceId: "standard", bedrooms: 0, bathrooms: 1 }))).toEqual(["price right away"]);
  });
});

