// Sales check (owner-approved 2026-12-20): the report from the facts, offline. Invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSalesReport, SALES_CHECKS, type SalesFacts, type SalesLead } from "./maya/salesCheck";
import { easternToMs } from "./leads/leadFollowUpRules";
import type { ReviewLeadInput } from "./leads/leadReview";
import type { StoredAttempt } from "./leads/leadCallStore";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const MIN = 60_000, HOUR = 60 * MIN;
const NOW = easternToMs(2026, 12, 22, 7, 0); // Tuesday 7:00 AM New York, before the office opens
const MON = (hour: number, minute = 0) => easternToMs(2026, 12, 21, hour, minute);
let phoneSeq = 1000;

const lead = (over: Partial<ReviewLeadInput>): ReviewLeadInput => {
  const phoneKey = over.phoneKey ?? `555000${phoneSeq++}`;
  return { key: phoneKey, name: "Test Lead", source: "form", phoneKey, createdAtMs: MON(9), stage: null, isBooked: false, optedOut: false, lostReason: null,
    quotedPrice: "180", serviceType: "Standard Cleaning", bedrooms: "2", bathrooms: "1", returning: false, messages: [], calls: [], autoTexts: [],
    linkRecords: [], bookingAtMs: null, followUp: null, ...over };
};
const call = (over: Partial<StoredAttempt>): StoredAttempt => ({ callKey: `c${phoneSeq++}`, source: "quo", direction: "outgoing", startedAtMs: MON(10),
  durationSec: 0, outcome: "no_answer", result: null, callbackAtMs: null, agentName: "Tia", sessionId: null, leadPhone: "", resultNote: null, resultByName: null, ...over });
const us = (atMs: number, text = "Hi, this is Maids in Black!") => ({ from: "us" as const, atMs, text });
const them = (atMs: number, text = "Thanks") => ({ from: "customer" as const, atMs, text });

const ana = lead({ name: "Ana New", createdAtMs: NOW - 3 * HOUR, messages: [us(NOW - 3 * HOUR, "Your price is $180")] });
const ben = lead({ name: "Ben Wait", createdAtMs: MON(14), messages: [us(MON(14)), them(MON(18), "Can you come Friday?")] });
const cara = lead({ name: "Cara Missed", source: "thumbtack", createdAtMs: MON(10), messages: [us(MON(10))],
  calls: [call({ startedAtMs: MON(10, 5) }), call({ direction: "incoming", startedAtMs: MON(17) })] });
const dan = lead({ name: "Dan Callback", source: "bark", createdAtMs: MON(9),
  calls: [call({ startedAtMs: MON(9, 10), outcome: "answered", durationSec: 120, result: "callback", callbackAtMs: easternToMs(2026, 12, 22, 11, 0) })] });
const eve = lead({ name: "Eve FollowUp", createdAtMs: easternToMs(2026, 12, 15, 10, 0),
  messages: [us(easternToMs(2026, 12, 15, 10, 0)), them(easternToMs(2026, 12, 15, 10, 30), "Let me check with my husband"), us(easternToMs(2026, 12, 15, 10, 31), "Sure!")],
  followUp: { key: "f1", sessionId: null, leadPhone: "", dueAtMs: MON(10), setAtMs: easternToMs(2026, 12, 15, 10, 30), reason: "Checking with her husband", byName: "Instinct" } });
const finn = lead({ name: "Finn Call2", createdAtMs: MON(9), messages: [us(MON(9))], calls: [call({ startedAtMs: MON(9, 5) })] });
const gia = lead({ name: "Gia Plan", createdAtMs: easternToMs(2026, 12, 13, 9, 0), messages: [us(easternToMs(2026, 12, 13, 9, 0))],
  calls: [14, 15, 16, 17, 18].map((day) => call({ startedAtMs: easternToMs(2026, 12, day, 10, 0) })) });
const hal = lead({ name: "Hal Paying", createdAtMs: MON(13), messages: [us(MON(13)), them(MON(13, 30), "Book me"), us(MON(15), "Here you go: https://quote.example.com/book/abc12345")],
  linkRecords: [{ kind: "book", atMs: MON(15), stage: "payment_incomplete", totalCents: 18000 }] });
const ivy = lead({ name: "Ivy Link", createdAtMs: MON(13), messages: [us(MON(13)), them(MON(13, 30), "Book me"), us(MON(15), "Here you go: https://quote.example.com/book/xyz98765")],
  linkRecords: [{ kind: "book", atMs: MON(15), stage: "lead", totalCents: 18000 }] });
const jon = lead({ name: "Jon Price", createdAtMs: easternToMs(2026, 12, 20, 12, 0),
  messages: [us(easternToMs(2026, 12, 20, 12, 0)), them(easternToMs(2026, 12, 20, 12, 10), "How much?"), us(easternToMs(2026, 12, 20, 12, 11), "It's $200 for your home")] });
const kim = lead({ name: "Kim Lost", createdAtMs: MON(11), stage: "LOST", lostReason: "price" });
const leo = lead({ name: "Leo Booked", createdAtMs: MON(12), isBooked: true });
const old = lead({ name: "Old Ola", createdAtMs: NOW - 20 * 24 * HOUR, messages: [them(NOW - 20 * 24 * HOUR, "Hello?")] });

const all: SalesLead[] = [ana, ben, cara, dan, eve, finn, gia, hal, ivy, jon, kim, leo, old].map((item) => ({ lead: item, claimedBy: item === dan ? "Tia" : null }));
const facts: SalesFacts = {
  leads: all,
  quoteOnly: [{ phone10: "5550009999", name: "Quinn Quote", service: "Deep Cleaning", size: "3 / 2", createdAtMs: MON(13) }],
  bookedYesterday: [{ name: "Leo Booked", source: "form", amount: "$180" }],
};
const run = (checks?: typeof SALES_CHECKS[number][]) => buildSalesReport({ nowMs: NOW, facts, checks }) as any;
const names = (section: any) => section.items.map((item: any) => item.customer).sort();

describe("sales check report", () => {
  it("lists every lead (owner, 2026-12-27: \"Remove the caps that hide data\"): 60 in, 60 out; a capped read says so", () => {
    const many: SalesLead[] = Array.from({ length: 60 }, (_, i) => ({ lead: lead({ name: `New ${i}`, createdAtMs: NOW - 3 * HOUR - i * MIN }), claimedBy: null }));
    const booked = Array.from({ length: 60 }, (_, i) => ({ name: `Booked ${i}`, source: "form", amount: null }));
    const report = buildSalesReport({ nowMs: NOW, facts: { leads: many, quoteOnly: [], bookedYesterday: booked }, checks: ["unclaimed", "yesterday_results"] }) as any;
    expect(report.unclaimed.total).toBe(60);
    expect(report.unclaimed.items).toHaveLength(60);
    expect(report.unclaimed.note).toBeUndefined();
    expect(report.yesterday_results.leadBookingsMadeYesterday.items).toHaveLength(60);
    expect(report.more).toBeUndefined();
    expect((buildSalesReport({ nowMs: NOW, facts: { ...facts, leadsInWindowCapped: 2400 }, checks: ["unclaimed"] }) as any).more)
      .toBe("Only the newest 2000 of 2400 lead conversations were read; the oldest leads of the period may be missing.");
  });

  it("runs all twelve checks when none are named, and only the named ones otherwise", () => {
    const report = run();
    for (const check of SALES_CHECKS) expect(report[check], check).toBeDefined();
    const one = run(["lost_leads"]);
    expect(Object.keys(one).filter((key) => (SALES_CHECKS as readonly string[]).includes(key))).toEqual(["lost_leads"]);
    expect(report.today).toBe("2026-12-22");
    expect(report.yesterday).toBe("2026-12-21");
    expect(report.note).toContain("Read-only");
  });

  it("new leads not called yet: also before the office opens, with whether we texted them, plus website quotes with no conversation", () => {
    const section = run().new_not_called;
    expect(names(section)).toEqual(["Ana New", "Hal Paying", "Ivy Link", "Jon Price", "Quinn Quote"]);
    const anaItem = section.items.find((item: any) => item.customer === "Ana New");
    expect(anaItem).toMatchObject({ source: "Website quote", textedByUs: true, calls: 0, claimedBy: "nobody" });
    expect(anaItem.firstCallDue).toContain("8:00");
    expect(section.items.find((item: any) => item.customer === "Quinn Quote")).toMatchObject({ phone: "(555) 000-9999", note: expect.stringContaining("no conversation") });
  });

  it("waiting on us, missed calls and unclaimed", () => {
    const report = run();
    expect(names(report.waiting_on_us)).toEqual(["Ben Wait"]);
    expect(report.waiting_on_us.items[0].waiting).toBe("13 hours");
    expect(names(report.missed_calls)).toEqual(["Cara Missed"]);
    expect(report.missed_calls.items[0].source).toBe("Thumbtack");
    // Open leads nobody claimed (Dan is claimed; Gia, Kim and Leo are finished, booked or lost; Ola is too old).
    expect(names(report.unclaimed)).toEqual(["Ana New", "Ben Wait", "Cara Missed", "Eve FollowUp", "Finn Call2", "Hal Paying", "Ivy Link", "Jon Price"]);
  });

  it("follow-ups and callbacks due today or overdue, and calls 2 to 5 due today", () => {
    const report = run();
    const followUps = report.follow_ups_due.items;
    expect(followUps.map((item: any) => item.customer)).toEqual(["Eve FollowUp", "Dan Callback"]);
    expect(followUps[0]).toMatchObject({ kind: "follow-up", overdue: true, why: "Checking with her husband", setBy: "Instinct" });
    expect(followUps[1]).toMatchObject({ kind: "callback", overdue: false, claimedBy: "Tia" });
    expect(names(report.calls_due)).toEqual(["Finn Call2"]);
    expect(report.calls_due.items[0].call).toBe("call 2 of 5");
  });

  it("call plan finished without ever reaching the lead", () => {
    const section = run().call_plan_finished;
    expect(names(section)).toEqual(["Gia Plan"]);
    expect(section.items[0]).toMatchObject({ why: "5 calls, no answer", calls: 5 });
  });

  it("started paying, quiet after the booking link, quiet after the price", () => {
    const report = run();
    expect(names(report.started_paying)).toEqual(["Hal Paying"]);
    expect(names(report.quiet_after_link)).toEqual(["Ivy Link"]);
    expect(names(report.quiet_after_price)).toEqual(["Jon Price"]);
  });

  it("yesterday's results by source and the lost leads with their reasons", () => {
    const report = run();
    const results = report.yesterday_results;
    // Monday's leads: Ben, Cara, Dan, Finn, Hal, Ivy, Kim, Leo, and Quinn's website quote.
    expect(results).toMatchObject({ date: "2026-12-21", newLeads: 9, bookedSoFar: 1, lostSoFar: 1, bookingRate: "11%" });
    expect(results.bySource).toEqual([
      { source: "Website quote", new: 7, booked: 1, lost: 1 },
      { source: "Thumbtack", new: 1, booked: 0, lost: 0 },
      { source: "Bark", new: 1, booked: 0, lost: 0 },
    ]);
    expect(results.leadBookingsMadeYesterday).toEqual({ total: 1, items: [{ customer: "Leo Booked", source: "Website quote", amount: "$180" }] });
    expect(names(report.lost_leads)).toEqual(["Kim Lost"]);
    expect(report.lost_leads.items[0].reason).toBe("Price");
  });

  it("a call marked not interested yesterday shows in the lost leads with its note", () => {
    const nia = lead({ name: "Nia NotNow", createdAtMs: MON(9), calls: [call({ startedAtMs: MON(16), outcome: "answered", durationSec: 90, result: "not_interested", resultNote: "Found someone cheaper" })] });
    const report = buildSalesReport({ nowMs: NOW, facts: { ...facts, leads: [{ lead: nia, claimedBy: null }] }, checks: ["lost_leads"] }) as any;
    expect(report.lost_leads.items[0]).toMatchObject({ customer: "Nia NotNow", reason: "Said not interested on a call", callNote: "Found someone cheaper", markedYesterday: true });
  });

  it("is read-only and wired as a lookup for chat and the morning check", () => {
    const source = read("server/maya/salesCheck.ts");
    expect(source).not.toMatch(/\bdb\.(insert|update|delete)\(|\b(INSERT|UPDATE|DELETE|REPLACE)\s/);
    const tools = read("server/maya/tools.ts");
    expect(tools).toContain('case "sales_check": {');
    expect(tools).toMatch(/const READ_ONLY = \[[^\]]*"sales_check"/);
    expect(read("server/maya/morning.ts")).toMatch(/MORNING_LOOKUPS = \[[^\]]*"sales_check"/);
  });
});
