// AI cost change 6 (owner-approved 2026-12-29, "Build steps 6 and 7"): cards with a clear rule. Offline, invented data.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { cardRulesOn, etaAnswer, launch27Answer, ruleAnswer, sameOutcome, systemAnswer } from "./maya/ruleCards";

const NOW = Date.parse("2026-12-29T15:00:00-05:00");
/** A database double: every read gives the next prepared rows. */
const dbWith = (...results: unknown[][]) => {
  const chain = (rows: unknown[]): any => new Proxy(Promise.resolve(rows), { get: (target, key) => (key === "then" ? target.then.bind(target) : key === "catch" ? target.catch.bind(target) : () => chain(rows)) });
  return { select: vi.fn(() => chain(results.shift() ?? [])) };
};
const visit = (date: string, time: string, over: Record<string, unknown> = {}) => ({ id: 5, date, serviceDateTime: `${date}T${time}:00-05:00`, status: "assigned", launch27BookingId: 77, ...over });
const change = (over: Record<string, unknown>) => ({ kind: "moved", bookingId: 9, launch27Key: "77", customerName: "Dana Example", leadflowJobId: 5,
  from: { date: "2026-12-31", time: "09:00" }, to: { date: "2027-01-02", time: "13:00" }, ...over });

describe("system cards: what broke and what a person needs to do", () => {
  it("Gmail and sync alerts get one plain line", () => {
    expect(systemAnswer("gmail_reauth_required", {})).toMatchObject({ state: "needs_you", text: expect.stringContaining("Gmail is signed out") });
    expect(systemAnswer("cron_failure", { cronName: "gmail-watch-renew" })).toMatchObject({ state: "needs_you" });
    expect(systemAnswer("gmail_watch_expiring", { hoursRemaining: 40 })).toMatchObject({ state: "checked", text: expect.stringContaining("about 40 hours") });
    expect(systemAnswer("gmail_watch_expiring", { hoursRemaining: null })).toMatchObject({ state: "needs_you" });
    expect(systemAnswer("sync_mismatch", { date: "2026-12-30", missingJobs: [{ id: 1, name: "Dana Example" }, { id: 2, name: "" }] })!.text)
      .toBe("2 cleanings on Wed, Dec 30 are in Launch27 but not in LeadFlow: Dana Example, booking #2. Someone needs to run that day's sync again, and add them by hand if they're still missing.");
  });
  it("anything it doesn't know goes to the AI", () => {
    expect(systemAnswer("cron_error", { jobName: "x" })).toBeNull();
    expect(systemAnswer("cron_failure", { cronName: "another-job" })).toBeNull();
    expect(systemAnswer("gmail_watch_expiring", { hoursRemaining: 5 })).toBeNull(); // the next renewal may be too late
    expect(systemAnswer("sync_mismatch", { date: "2026-12-30", missingJobs: [] })).toBeNull();
    for (const kind of ["claude_customer_task", "missed_call", "low_rating", "lockout_case", "customer_portal_message", "new_application"]) expect(systemAnswer(kind, {})).toBeNull();
  });
});

describe("Launch27 changes: exactly what is different", () => {
  it("LeadFlow already shows the move", async () => {
    expect(await launch27Answer(dbWith([visit("2027-01-02", "13:00")]), change({}), NOW)).toMatchObject({ state: "handled", summary: "LeadFlow and Launch27 already match." });
  });
  it("LeadFlow still has the old day, both days, or another time", async () => {
    expect((await launch27Answer(dbWith([visit("2026-12-31", "09:00")]), change({}), NOW))!).toMatchObject({ state: "needs_you",
      summary: "Dana Example moved a cleaning in Launch27: Thu, Dec 31 at 9:00 AM → Sat, Jan 2 at 1:00 PM. LeadFlow still has Thu, Dec 31 at 9:00 AM." });
    expect((await launch27Answer(dbWith([visit("2026-12-31", "09:00"), visit("2027-01-02", "13:00", { id: 6 })]), change({}), NOW))!.summary).toContain("LeadFlow has a cleaning on both days.");
    expect((await launch27Answer(dbWith([visit("2027-01-02", "10:00")]), change({}), NOW))!.summary).toBe("Dana Example's cleaning on Sat, Jan 2 is at 1:00 PM in Launch27 and at 10:00 AM in LeadFlow.");
  });
  it("added and cancelled", async () => {
    const added = change({ kind: "added", from: null }), cancelled = change({ kind: "cancelled", to: null });
    expect(await launch27Answer(dbWith([visit("2027-01-02", "09:00")]), added, NOW)).toMatchObject({ state: "handled" });
    expect(await launch27Answer(dbWith([]), added, NOW)).toMatchObject({ state: "needs_you", summary: expect.stringContaining("LeadFlow has no cleaning for them that day.") });
    expect(await launch27Answer(dbWith([visit("2026-12-31", "09:00")]), cancelled, NOW)).toMatchObject({ state: "needs_you", summary: expect.stringContaining("LeadFlow still has it.") });
    expect(await launch27Answer(dbWith([visit("2026-12-31", "09:00", { status: "cancelled" })]), cancelled, NOW)).toMatchObject({ state: "handled" });
  });
  it("needs judgment, so the AI works it: today, a new booking, an answered card, a visit that can't be found", async () => {
    expect(await launch27Answer(dbWith([visit("2026-12-29", "16:00")]), change({ from: { date: "2026-12-29", time: "16:00" } }), NOW)).toBeNull();
    expect(await launch27Answer(dbWith([]), change({ kind: "new_booking", bookingId: 0, from: null }), NOW)).toBeNull();
    expect(await launch27Answer(dbWith([]), change({ resolution: { outcome: "matched" } }), NOW)).toBeNull();
    expect(await launch27Answer(dbWith([visit("2026-12-31", "09:00", { status: "completed" })]), change({ kind: "cancelled", to: null }), NOW)).toBeNull();
  });
});

describe("same-day cards", () => {
  const told = { resultType: "success", clientNotified: true, etaTimeStr: "10:15 AM", etaStatus: "on_time", cleanerName: "Team Rosa", customerName: "Dana Example" };
  it("on time and the customer was told: nothing left", () => {
    expect(etaAnswer(told)).toMatchObject({ state: "handled", text: "Team Rosa will be there at 10:15 AM for Dana Example, and the customer has been told. Nothing else to do." });
  });
  it.each([{ etaStatus: "late" }, { etaStatus: null }, { clientNotified: false }, { resultType: "no_answer" }, { resultType: "unclear" }, { etaTimeStr: null }])("%o goes to the AI", (over) => {
    expect(etaAnswer({ ...told, ...over })).toBeNull();
  });
});

describe("safe by default", () => {
  it("off unless someone turned it on, and off when it can't be read", async () => {
    expect(await cardRulesOn(dbWith([]))).toBe(false);
    expect(await cardRulesOn(dbWith([{ value: "false" }]))).toBe(false);
    expect(await cardRulesOn(dbWith([{ value: "true" }]))).toBe(true);
    expect(await cardRulesOn({ select: () => { throw new Error("down"); } })).toBe(false);
  });
  it("a problem while reading leaves the card to the AI", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const card = { id: 1, quickAction: "launch27_change", metadata: JSON.stringify(change({})), createdAt: new Date(NOW), cleanerJobId: null, threadParentId: null };
    expect(await ruleAnswer({ select: () => { throw new Error("down"); } }, card as never, NOW)).toBeNull();
    vi.restoreAllMocks();
  });
  it("only reads: nothing is sent, called, charged, closed or changed", () => {
    const source = readFileSync("server/maya/ruleCards.ts", "utf8");
    expect(source).not.toMatch(/sendSms|sendEmail|startCall|closeBoardCard|completeTask|\.update\(|\.delete\(|runMayaTurn|messages\.create/);
    expect(source.match(/\.insert\(/g)).toHaveLength(1); // the switch itself
  });
  it("same outcome only when both leave it to a person or neither does, and the AI did nothing more", () => {
    expect(sameOutcome("handled", "checked", [])).toBe(true);
    expect(sameOutcome("needs_you", "needs_you", [])).toBe(true);
    expect(sameOutcome("needs_you", "handled", [])).toBe(false);
    expect(sameOutcome("handled", "handled", ["Texted Team Rosa"])).toBe(false);
    expect(sameOutcome("handled", "failed", [])).toBe(false);
  });
});
