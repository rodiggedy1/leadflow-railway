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
