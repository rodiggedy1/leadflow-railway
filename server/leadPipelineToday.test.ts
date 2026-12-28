/**
 * "Leads right now" card (owner-approved 2026-12-24). Invented names and numbers only. Nothing here touches a database,
 * sends a text or places a call.
 */
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import {
  samePersonName, bookingsOnLeadsByName, bookingVia, fullNameKey, customerTexts, leadActivity, otherBookingsToday, pipelineForMaya, pipelineRing, pipelineSource, pipelineStage, readLeadPipelineToday, summarize, todayRange, TEXTING_NOW_MS, priceCents, thumbtackLeadCosts,
  type PipelineLead,
} from "./leads/leadPipelineToday";
import { THUMBTACK_NOTICE_WAIT_MS, isThumbtackSource, thumbtackBoughtStatus } from "./leads/thumbtackBought";
import { clearLiveCallsForTests, liveCallPhones, markCallEnded, markCallLive } from "./leads/liveCalls";
import { LeadsColumnOpener } from "../client/src/baseboard/leadsColumn";
import { splitLeadPipelineReply } from "./maya/chat";
import { LeadPipelineOpener, LeadPipelineView, MAX_FACES, QUIET_AFTER_PRICE_MS, activityWords, ago, howLong, jobLine, leadPipelineFromMetadata, ledgerNote, needsYou, otherBookingFaces, stageFaces, type PipelineLeadView } from "../client/src/baseboard/LeadPipelineCard";
import { BoardBuilding } from "../client/src/baseboard/BoardBuilding";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const NOTICE = "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.";
const NOW = Date.parse("2026-12-24T17:00:00Z"); // 12:00 PM New York
const msg = (from: "customer" | "us", minutesAgo: number, text: string) => ({ from, atMs: NOW - minutesAgo * 60_000, text });

afterEach(() => clearLiveCallsForTests());

describe("sources (owner rules)", () => {
  it("every Thumbtack conversation is a Thumbtack lead; whether it counts is the bought rule", () => {
    expect(pipelineSource({ leadSource: "thumbtack" })).toBe("thumbtack");
    expect(pipelineSource({ leadSource: "thumbtack-sms" })).toBe("thumbtack");
    expect(isThumbtackSource("Thumbtack-SMS")).toBe(true);
    expect(isThumbtackSource("form")).toBe(false);
  });
  it("Website, Phone call, Google and Bark; Yelp, email and texted-in leads are left out", () => {
    expect(pipelineSource({ leadSource: "form" })).toBe("website");
    expect(pipelineSource({ leadSource: "widget-popup" })).toBe("website");
    expect(pipelineSource({ leadSource: "voice" })).toBe("phone");
    expect(pipelineSource({ leadSource: "ai_call" })).toBe("phone");
    expect(pipelineSource({ leadSource: "form", gclid: "abc123" })).toBe("google");
    expect(pipelineSource({ leadSource: "quoteform", utmSource: "Google" })).toBe("google");
    expect(pipelineSource({ leadSource: "bark-sms" })).toBe("bark");
    for (const leadSource of ["yelp", "email", "inbound-sms", null]) expect(pipelineSource({ leadSource })).toBeNull();
  });
});

describe("bought Thumbtack leads (owner 2026-12-24: the line is connected)", () => {
  it("bought: we texted, 1 minute passed, and no notice came back", () => {
    expect(THUMBTACK_NOTICE_WAIT_MS).toBe(60_000);
    expect(thumbtackBoughtStatus([msg("us", 2, "Hi Ava!")], NOW)).toBe("bought");
    expect(thumbtackBoughtStatus([msg("us", 1, "Hi Ava!")], NOW)).toBe("bought");
  });
  it("checking (no mark, not counted): not texted yet, or our text is under 1 minute old", () => {
    expect(thumbtackBoughtStatus([], NOW)).toBe("checking");
    expect(thumbtackBoughtStatus([msg("us", 0.5, "Hi Ava!")], NOW)).toBe("checking");
  });
  it("not bought: the notice answered our latest text and the customer has not written", () => {
    expect(thumbtackBoughtStatus([msg("us", 10, "Hi!"), msg("customer", 9.9, NOTICE)], NOW)).toBe("not_bought");
    expect(thumbtackBoughtStatus([msg("us", 10, "Hi!"), msg("customer", 9.9, NOTICE), msg("us", 9.9, "Hi again")], NOW)).toBe("not_bought"); // same moment
  });
  it("bought later: the customer's own text came through after the notice (the quoted lead that went missing)", () => {
    const maria = [msg("us", 90, "Hi Maria!"), msg("customer", 89, NOTICE), msg("customer", 30, "Hi, 3 bed 2 bath please"), msg("us", 29, "Your price is $189")];
    expect(thumbtackBoughtStatus(maria, NOW)).toBe("bought");
    expect(thumbtackBoughtStatus([msg("customer", 5, "Hello?")], NOW)).toBe("bought");
  });
  it("bought later: we texted again after the notice, 1 minute passed, and no new notice came back", () => {
    expect(thumbtackBoughtStatus([msg("us", 60, "Hi!"), msg("customer", 59, NOTICE), msg("us", 3, "Following up")], NOW)).toBe("bought");
    expect(thumbtackBoughtStatus([msg("us", 60, "Hi!"), msg("customer", 59, NOTICE), msg("us", 0.5, "Following up")], NOW)).toBe("checking");
  });
  it("a Thumbtack opportunity alert we never texted is not bought", () => {
    expect(thumbtackBoughtStatus([], NOW, "thumbtack-sms")).toBe("not_bought");
    expect(thumbtackBoughtStatus([msg("us", 5, "Hi!")], NOW, "thumbtack-sms")).toBe("bought");
  });
  it("Thumbtack's notice and empty records are never the customer writing", () => {
    expect(thumbtackBoughtStatus([msg("us", 10, "Hi!"), msg("customer", 9, "  "), msg("customer", 8, "we couldn’t connect you yet.  To contact this customer, accept the lead on Thumbtack.")], NOW)).toBe("not_bought");
  });
});

describe("stages and Talking (owner: the customer answered at least once, not Thumbtack's automatic notice)", () => {
  const base = { booked: false, lost: false, quoteStage: false, linkSent: false, messages: [] as ReturnType<typeof msg>[], phonedIn: false };
  it("New until the customer answers; Thumbtack's notice is not an answer", () => {
    expect(pipelineStage(base)).toBe("new");
    expect(pipelineStage({ ...base, messages: [msg("us", 30, "Hi Dana! This is Maids in Black."), msg("customer", 29, NOTICE)] })).toBe("new");
    expect(pipelineStage({ ...base, messages: [msg("customer", 29, "we couldn’t connect you yet.  To contact this customer, accept the lead on Thumbtack.")] })).toBe("new");
    expect(customerTexts([msg("customer", 2, NOTICE), msg("customer", 1, "  ")])).toEqual([]);
  });
  it("Talking once the customer writes back, or when they phoned in", () => {
    expect(pipelineStage({ ...base, messages: [msg("us", 30, "Hi!"), msg("customer", 20, "Yes, 2 bed 1 bath")] })).toBe("talking");
    expect(pipelineStage({ ...base, phonedIn: true })).toBe("talking");
  });
  it("Quoted when we sent a price or a booking link; Booked and Lost win over everything", () => {
    expect(pipelineStage({ ...base, messages: [msg("us", 10, "A standard cleaning is $189.")] })).toBe("quoted");
    expect(pipelineStage({ ...base, messages: [msg("us", 10, "Book here: https://quote.example/book/AbC123xy")] })).toBe("quoted");
    expect(pipelineStage({ ...base, linkSent: true })).toBe("quoted");
    expect(pipelineStage({ ...base, quoteStage: true })).toBe("quoted");
    expect(pipelineStage({ ...base, quoteStage: true, lost: true })).toBe("lost");
    expect(pipelineStage({ ...base, lost: true, booked: true })).toBe("booked");
  });
});

describe("rings", () => {
  it("green: the customer answered and a text went either way in the last 15 minutes, and the lead is still open", () => {
    const answered = [msg("customer", 40, "Hi, how much?"), msg("us", 5, "It's $189.")];
    expect(pipelineRing({ stage: "quoted", onCall: false, messages: answered, nowMs: NOW }).ring).toBe("texting");
    expect(pipelineRing({ stage: "quoted", onCall: false, messages: [msg("customer", 40, "Hi"), msg("us", 16, "Sure")], nowMs: NOW }).ring).toBeNull();
    expect(pipelineRing({ stage: "booked", onCall: false, messages: answered, nowMs: NOW }).ring).toBeNull();
    expect(pipelineRing({ stage: "lost", onCall: false, messages: answered, nowMs: NOW }).ring).toBeNull();
  });
  it("no green ring when only we (or Thumbtack's notice) texted", () => {
    expect(pipelineRing({ stage: "new", onCall: false, messages: [msg("us", 2, "Hi Dana!"), msg("customer", 1, NOTICE)], nowMs: NOW }).ring).toBeNull();
  });
  it("orange when Madison is on a call with them", () => {
    expect(pipelineRing({ stage: "new", onCall: true, messages: [], nowMs: NOW }).ring).toBe("call");
    expect(TEXTING_NOW_MS).toBe(15 * 60_000);
  });
});

describe("live calls (memory only)", () => {
  it("added when a call goes live, removed when it ends, forgotten after an hour", () => {
    markCallLive("call-1", "+1 (202) 555-0147", NOW);
    markCallLive("call-2", "2025550188", NOW);
    markCallLive("", "2025550199", NOW);
    markCallLive("call-3", "12", NOW);
    expect(Array.from(liveCallPhones(NOW)).sort()).toEqual(["2025550147", "2025550188"]);
    markCallEnded("call-1");
    expect(Array.from(liveCallPhones(NOW))).toEqual(["2025550188"]);
    expect(liveCallPhones(NOW + 61 * 60_000).size).toBe(0);
  });
  it("the webhook only records the call: the same replies, no new sends", () => {
    const hook = read("server/vapiWebhook.ts");
    expect(hook).toMatch(/markCallLive\(callObj\?\.id, callerPhone\);/);
    expect(hook).toMatch(/if \(status === "ended"\) markCallEnded/);
    expect(hook).toMatch(/if \(msgType === "end-of-call-report"\) \{\n\s+markCallEnded/);
    // Recorded after the outbound/internal-call guard, so system alert calls never show.
    expect(hook.indexOf("markCallLive(callObj?.id")).toBeGreaterThan(hook.indexOf("if (isOutboundAlertCall || isBusinessNumberCaller)"));
  });
});

const lead = (over: Partial<PipelineLead>): PipelineLead => ({
  key: over.key ?? "2025550100", sessionId: 1, name: "Dana Reyes", phone: "+12025550100", source: "website", stage: "new", ring: null,
  receivedAtMs: NOW - 3_600_000, lastTextAtMs: null, serviceType: "Standard", bedrooms: "2", bathrooms: "1", address: null, bookedCents: null, ...over,
});

describe("latest activity", () => {
  const base = { key: "k", ring: null as null | "call" | "texting", optedOut: false, receivedAtMs: NOW - 60 * 60_000, bookedAtMs: null as number | null, nowMs: NOW };
  it("new lead, price sent, latest text either way, booked, opted out, on a call", () => {
    const quoted = leadActivity({ ...base, stage: "quoted", messages: [msg("us", 50, "Hi!"), msg("customer", 40, "How much?"), msg("us", 30, "A standard cleaning is $189."), msg("customer", 2, "ok thinking")] });
    expect(quoted.map((a) => [a.kind, (NOW - a.atMs) / 60_000])).toEqual([["new", 60], ["quoted", 30], ["replied", 2]]);
    const booked = leadActivity({ ...base, stage: "booked", bookedAtMs: NOW - 5 * 60_000, messages: [msg("us", 8, "You're booked!")] });
    expect(booked.map((a) => a.kind)).toEqual(["new", "texted", "booked"]);
    expect(leadActivity({ ...base, stage: "lost", optedOut: true, messages: [msg("customer", 3, "STOP")] }).map((a) => a.kind)).toEqual(["new", "replied", "optout"]);
    expect(leadActivity({ ...base, stage: "talking", ring: "call", messages: [] }).map((a) => a.kind)).toEqual(["new", "call"]);
    // Thumbtack's notice is not the customer.
    expect(leadActivity({ ...base, stage: "new", messages: [msg("us", 10, "Hi!"), msg("customer", 9, NOTICE)] }).map((a) => a.kind)).toEqual(["new", "texted"]);
  });
  it("the card keeps the 10 newest, newest first, and leaves out leads it does not show", () => {
    const leads = Array.from({ length: 12 }, (_, i) => lead({ key: `k${i}`, source: i === 11 ? "bark" : "website", receivedAtMs: NOW - i * 60_000 }));
    const sum = summarize(leads, "2026-12-24", NOW, leads.map((l) => ({ leadKey: l.key, kind: "new" as const, atMs: l.receivedAtMs })));
    expect(sum.activity).toHaveLength(10);
    expect(sum.activity[0].leadKey).toBe("k0");
    expect(sum.activity.some((a) => a.leadKey === "k11")).toBe(false);
  });
});

describe("summary", () => {
  it("counts by source and stage; Bark is always 0 and has no faces", () => {
    const sum = summarize([lead({ key: "a", source: "thumbtack", stage: "talking" }), lead({ key: "b", source: "bark" }), lead({ key: "c", stage: "booked" })], "2026-12-24", NOW);
    expect(sum.sources.map((s) => [s.label, s.count])).toEqual([["Thumbtack", 1], ["Website", 1], ["Phone call", 0], ["Google", 0], ["Bark", 0], ["Follow-ups", 0], ["Past customers", 0]]);
    expect(sum.stages.map((s) => [s.label, s.count])).toEqual([["New", 0], ["Talking", 1], ["Quoted", 0], ["Booked", 1], ["Lost", 0]]);
    expect(sum.leads.map((l) => l.key)).toEqual(["a", "c"]);
  });
  it("adds up the dollars booked today (booked leads only)", () => {
    const sum = summarize([lead({ key: "a", stage: "booked", bookedCents: 18900 }), lead({ key: "b", stage: "booked", bookedCents: 25450 }),
      lead({ key: "c", stage: "booked", bookedCents: null }), lead({ key: "d", stage: "quoted", bookedCents: 9900 })], "2026-12-24", NOW);
    expect(sum.bookedCents).toBe(44350);
    expect(pipelineForMaya(sum).bookedToday).toBe("$444");
  });
  it("lead cost for the day and blended cost per lead = total lead cost / all leads (owner 2026-12-24)", () => {
    const sum = summarize([lead({ key: "a", source: "thumbtack", costCents: 2200 }), lead({ key: "b", source: "thumbtack", costCents: 4400 }),
      lead({ key: "c", source: "website", costCents: null }), lead({ key: "d", source: "phone" }), lead({ key: "e", source: "bark", costCents: 9900 })], "2026-12-24", NOW);
    expect(sum.costCents).toBe(6600); // Bark is left out, like its count
    expect(pipelineForMaya(sum)).toMatchObject({ leadCostToday: "$66", costPerLead: "$17" }); // $66 / 4 leads = $16.50
    expect(pipelineForMaya(summarize([], "2026-12-24", NOW))).toMatchObject({ leadCostToday: "$0", costPerLead: null });
    expect([priceCents("$22.00"), priceCents("$1,250.50"), priceCents("$0.00"), priceCents("free"), priceCents(null)]).toEqual([2200, 125050, 0, null, null]);
  });
  it("Thumbtack lead prices come from Thumbtack's new-lead events: by phone, each lead once, today only, one read-only query", async () => {
    const queries: string[] = [];
    const event = (id: string, phone: string, price: string, at: number) => ({ raw_payload: JSON.stringify({ data: { negotiationID: id, leadPrice: price, customer: { phone } } }), created_at: new Date(at) });
    const db = { execute: async (query: any) => { queries.push(JSON.stringify(query)); return [[
      event("n1", "+12025550101", "$22.00", NOW - 60_000), event("n1", "+12025550101", "$22.00", NOW - 50_000), // the same lead twice
      event("n2", "(202) 555-0102", "$31.50", NOW - 120_000), event("n3", "+12025550103", "$40.00", NOW - 3 * 86_400_000), // older: left out
      { raw_payload: "{bad", created_at: new Date(NOW) }, event("n4", "", "$10.00", NOW)]]; } };
    const costs = await thumbtackLeadCosts(db as any, NOW - 86_400_000);
    expect(Object.fromEntries(costs)).toEqual({ "2025550101": 2200, "2025550102": 3150 });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/SELECT raw_payload, created_at FROM webhook_events/);
    expect(queries[0]).not.toMatch(/INSERT|UPDATE|DELETE/i);
  });
  it("what Maya reads has first names only, no phone numbers", () => {
    const view = JSON.stringify(pipelineForMaya(summarize([lead({ ring: "texting", stage: "talking" })], "2026-12-24", NOW)));
    expect(view).toContain("Dana");
    expect(view).not.toContain("Reyes");
    expect(view).not.toContain("555");
  });
  it("Maya reads every lead of the day (owner, 2026-12-27: \"Remove the caps that hide data\"): 60 in, 60 out", () => {
    const many = Array.from({ length: 60 }, (_, i) => lead({ id: i + 1, phone: `20255501${String(i).padStart(2, "0")}` } as any));
    expect(pipelineForMaya(summarize(many, "2026-12-24", NOW)).leads).toHaveLength(60);
  });
  it("today is New York's day", () => {
    const range = todayRange(Date.parse("2026-12-25T03:30:00Z")); // 10:30 PM Dec 24 in New York
    expect(range.date).toBe("2026-12-24");
    expect(range.start).toBe(Date.parse("2026-12-24T05:00:00Z"));
    expect(range.end).toBe(Date.parse("2026-12-25T05:00:00Z"));
  });
});

/** A database that answers each query in order and records the SQL (reads only). */
function fakeDb(answers: unknown[][]) {
  const seen: string[] = [];
  return {
    seen,
    async execute(query: any) {
      const chunks = query?.queryChunks ?? [];
      seen.push(chunks.map((c: any) => Array.isArray(c?.value) ? c.value.join("") : typeof c === "string" ? c : "?").join(""));
      return [answers.shift() ?? []];
    },
  };
}

describe("reading today's leads (invented rows)", () => {
  it("one lead per phone; Thumbtack only when bought (line connected); the inbox copy's texts count; reads only", async () => {
    const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);
    const history = (items: Array<[string, number, string]>) => JSON.stringify(items.map(([role, minutesAgo, content]) => ({ role, content, ts: NOW - minutesAgo * 60_000 })));
    const db = fakeDb([
      [ // today's lead conversations
        { id: 11, leadPhone: "+12025550101", leadName: "Ava Quinn", leadSource: "thumbtack", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(120), messageHistory: history([["assistant", 119, "Hi Ava!"]]) },
        { id: 18, leadPhone: "+12025550108", leadName: "Hana Kim", leadSource: "thumbtack", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(95), messageHistory: history([["assistant", 94, "Hi Hana!"], ["user", 93, NOTICE]]) },
        { id: 19, leadPhone: "+12025550109", leadName: "Maria Lopez", leadSource: "thumbtack", stage: "QUOTE_SENT", isBooked: 0, smsOptOut: 0, createdAt: at(92), messageHistory: history([["assistant", 91, "Hi Maria!"], ["user", 90, NOTICE], ["user", 30, "Hi, 3 bed 2 bath please"], ["assistant", 29, "Your price is $189"]]) },
        { id: 12, leadPhone: "+12025550102", leadName: "Ben Ortiz", leadSource: "thumbtack", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(100), messageHistory: "[]" },
        { id: 13, leadPhone: "thumbtack-sms-1766600000", leadName: "Cara", leadSource: "thumbtack-sms", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(90), messageHistory: "[]" },
        { id: 20, leadPhone: "+12025550110", leadName: "Ian Cole", leadSource: "thumbtack", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(85), messageHistory: history([["assistant", 84, "Hi Ian!"]]) },
        { id: 21, leadPhone: "+12025550111", leadName: "Jo Wu", leadSource: "thumbtack", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(1), messageHistory: history([["assistant", 0.5, "Hi Jo!"]]) },
        { id: 14, leadPhone: "+12025550104", leadName: "Dev Shah", leadSource: "form", gclid: "g-1", stage: "QUOTE_SENT", isBooked: 0, smsOptOut: 0, createdAt: at(80), messageHistory: "[]" },
        { id: 15, leadPhone: "+12025550105", leadName: "Eli Park", leadSource: "voice", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(60), messageHistory: "[]" },
        { id: 16, leadPhone: "+12025550105", leadName: "Eli Park", leadSource: "inbound-sms", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(50), messageHistory: "[]" },
        { id: 17, leadPhone: "+12025550107", leadName: "Fay Lee", leadSource: "yelp", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(40), messageHistory: "[]" },
      ],
      [], // every booking made today (read right after today's leads)
      [ // every conversation of these phones: Ava answered in the inbox copy 5 minutes ago
        { leadPhone: "+12025550101", smsOptOut: 0, messageHistory: history([["user", 5, "Yes please, Friday works"]]) },
      ],
      [{ customerPhone: "+12025550104", firstCleaningTotalCents: 18900 }], // bookings today: Dev booked $189
      [], // booking links today
    ]);
    markCallLive("call-9", "+12025550105", NOW);
    const result = await readLeadPipelineToday(db, NOW, liveCallPhones(NOW));
    // Bought: Ava (no notice, she answered), Maria (notice first, then her own texts: quoted), Ian (texted, no notice).
    // Not counted: Hana (notice, no reply), Ben (not texted yet), Cara (opportunity alert), Jo (texted 30 seconds ago).
    expect(result.leads.map((l) => [l.name, l.source, l.stage, l.ring])).toEqual([
      ["Ava Quinn", "thumbtack", "talking", "texting"],
      ["Maria Lopez", "thumbtack", "quoted", null],
      ["Ian Cole", "thumbtack", "new", null],
      ["Dev Shah", "google", "booked", null],
      ["Eli Park", "phone", "talking", "call"],
    ]);
    expect(result.bookedCents).toBe(18900);
    expect(result.sources.find((s) => s.source === "thumbtack")?.count).toBe(3);
    // Bought never depends on the lead price; Thumbtack's lead events are read last, only for the day's lead cost (owner 2026-12-24).
    const events = db.seen.filter((q) => /webhook_events/.test(q));
    expect(events).toHaveLength(1);
    expect(db.seen[db.seen.length - 1]).toBe(events[0]);
    expect(db.seen.every((q) => /^\s*SELECT/i.test(q))).toBe(true);
  });

  it("a lead that booked today counts even if it came in yesterday, under its own source (owner, 2026-12-26: \"Count them\")", async () => {
    const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);
    const { start } = todayRange(NOW);
    const yesterday = new Date(start - 3 * 3_600_000);
    const history = (items: Array<[string, number, string]>) => JSON.stringify(items.map(([role, atMs, content]) => ({ role, content, ts: atMs })));
    const db = fakeDb([
      [], // no lead came in today
      [ // every booking made today: Pat (whose lead came in yesterday), Gus (no lead at all), and Zed (cancelled later: still booked today)
        { id: 1, customerName: "Pat Rowe", customerPhone: "+12025550120", source: "sms", status: "booked", firstCleaningTotalCents: 45000, createdAt: at(30) },
        { id: 2, customerName: "Gus Hale", customerPhone: "+12025550121", source: "admin", status: "booked", firstCleaningTotalCents: 17000, createdAt: at(20) },
        { id: 3, customerName: "Zed Ray", customerPhone: "+12025550122", source: "sms", status: "cancelled", firstCleaningTotalCents: 9000, createdAt: at(10) },
      ],
      [ // their lead conversations from the last 30 days: Pat's website form came in yesterday evening
        { id: 31, leadPhone: "+12025550120", leadName: "Pat Rowe", leadSource: "form", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: yesterday,
          messageHistory: history([["assistant", start - 2 * 3_600_000, "Hi Pat!"], ["user", NOW - 60 * 60_000, "Monday works"]]) },
      ],
      [], // every conversation of these phones
      [{ customerPhone: "+12025550120", firstCleaningTotalCents: 45000, createdAt: at(30) }], // bookings of these phones
      [], // booking links
    ]);
    const result = await readLeadPipelineToday(db, NOW, new Set());
    expect(result.leads.map((l) => [l.name, l.source, l.stage, l.bookedCents])).toEqual([["Pat Rowe", "website", "booked", 45000]]);
    expect(result.sources.find((s) => s.source === "website")?.count).toBe(1);
    expect(result.otherBookings.map((b) => b.name)).toEqual(["Gus Hale", "Zed Ray"]);
    expect(result.bookedCents).toBe(45000 + 17000 + 9000);
    // Only today's activity is listed (not yesterday's "new lead"), and nothing but reads.
    expect(result.activity.every((item) => item.atMs >= start)).toBe(true);
    const lookBack = db.seen[2];
    expect(lookBack).toMatch(/FROM conversation_sessions WHERE leadPhone IN/);
    expect(db.seen.every((q) => /^\s*SELECT/i.test(q))).toBe(true);
  });

  it("no earlier lookup when nobody new booked today; a failed lookup keeps the card as before", async () => {
    const quiet = fakeDb([[], []]);
    const result = await readLeadPipelineToday(quiet, NOW, new Set());
    expect(result.leads).toEqual([]);
    expect(quiet.seen).toHaveLength(2);
    let calls = 0;
    const failing = { seen: [] as string[], async execute() {
      calls += 1;
      if (calls === 1) return [[]];
      if (calls === 2) return [[{ id: 5, customerName: "Pat Rowe", customerPhone: "+12025550120", source: "sms", status: "booked", firstCleaningTotalCents: 45000, createdAt: new Date(NOW) }]];
      throw new Error("lookup failed");
    } };
    const fallback = await readLeadPipelineToday(failing, NOW, new Set());
    expect(fallback.leads).toEqual([]);
    expect(fallback.otherBookings.map((b) => b.name)).toEqual(["Pat Rowe"]);
  });
});

const view = (over: Partial<PipelineLeadView>): PipelineLeadView => ({
  key: over.key ?? "k", sessionId: 7, name: "Dana Reyes", phone: "+12025550100", source: "website", stage: "new", ring: null,
  receivedAtMs: NOW, lastTextAtMs: null, serviceType: null, bedrooms: null, bathrooms: null, address: null, ...over,
});

describe("the card", () => {
  it("shows when Maya's reply carries it", () => {
    expect(leadPipelineFromMetadata(JSON.stringify({ leadPipeline: { date: "2026-12-24" } }))).toBe(true);
    expect(leadPipelineFromMetadata(JSON.stringify({ cleaningPhotos: {} }))).toBe(false);
    expect(leadPipelineFromMetadata("{bad")).toBe(false);
    expect(leadPipelineFromMetadata(null)).toBe(false);
  });
  it("lists up to 10 people per stage (owner 2026-12-24), then +N more, live conversations first", () => {
    const leads = Array.from({ length: 13 }, (_, i) => view({ key: `k${i}`, stage: "talking", ring: i === 12 ? "texting" : null, receivedAtMs: NOW - i }));
    const packed = stageFaces(leads, "talking");
    expect(MAX_FACES).toBe(10);
    expect(packed.faces).toHaveLength(10);
    expect(packed.more).toBe(3);
    expect(packed.faces[0].key).toBe("k12");
    expect(stageFaces(leads, "booked")).toEqual({ faces: [], more: 0 });
  });
  it("activity in plain words (owner: \"just texted Maria 2 mins ago\")", () => {
    const maria = view({ key: "m", name: "Maria Lopez", source: "thumbtack", bookedCents: 21400 });
    const say = (kind: Parameters<typeof activityWords>[0]["kind"], minutesAgo = 2) => { const w = activityWords({ leadKey: "m", kind, atMs: NOW - minutesAgo * 60_000 }, maria, NOW); return w.before + w.name + w.after; };
    expect(say("texted")).toBe("Just texted Maria Lopez"); // full names (owner 2026-12-26)
    expect(say("texted", 40)).toBe("Texted Maria Lopez");
    expect(say("replied")).toBe("Maria Lopez replied");
    expect(say("new")).toBe("New Thumbtack lead: Maria Lopez");
    expect(say("quoted")).toBe("Sent a price to Maria Lopez");
    expect(say("booked")).toBe("Maria Lopez booked · $214");
    expect(say("optout")).toBe("Maria Lopez opted out");
    expect(say("call")).toBe("On a call with Maria Lopez");
    expect([ago(NOW - 20_000, NOW), ago(NOW - 2 * 60_000, NOW), ago(NOW - 75 * 60_000, NOW)]).toEqual(["now", "2 min ago", "1 hr ago"]);
  });
  it("lead cost and cost per lead in the full view (owner 2026-12-24: blended = total lead cost / total leads)", () => {
    const data = { date: "2026-12-24", generatedAtMs: NOW, bookedCents: 0, costCents: 6600, sources: [],
      leads: ["a", "b", "c", "d", "e", "f"].map((key) => view({ key, stage: "quoted", source: "thumbtack" })) };
    const text = words(renderToStaticMarkup(React.createElement(LeadPipelineView, { data, startOpen: true })));
    expect(text).toContain("0 of 6 leads booked");
    expect(text).toContain("Lead cost $66 $11 per lead");
    const none = words(renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { ...data, costCents: 0, leads: [view({ key: "x" })] }, startOpen: true })));
    expect(none).toContain("$0 per lead");
  });
  it("starts small (owner 2026-12-26): booked of leads, a few numbers, five stages with up to 3 faces, sources, Expand and Open Leads; the full board only after Expand", () => {
    const data = { date: "2026-12-24", generatedAtMs: NOW, bookedCents: 21400, sources: [{ source: "thumbtack" as const, count: 6 }, { source: "phone" as const, count: 1 }, { source: "bark" as const, count: 5 }],
      leads: [view({ key: "a", stage: "talking", ring: "texting", name: "Dana Reyes", source: "phone" }), view({ key: "b", stage: "new", ring: "call", name: "Eli Park", phone: "+12025550105", source: "thumbtack" }),
        view({ key: "c", stage: "booked", name: "Ava Ford", source: "thumbtack", bookedCents: 21400 }), view({ key: "d", stage: "lost", name: "Gus Hill", source: "thumbtack" }),
        ...Array.from({ length: 11 }, (_, i) => `q${i + 1}`).map((key, i) => view({ key, stage: "quoted", name: `Quinn ${key}`, source: "thumbtack", receivedAtMs: NOW - i }))] };
    const html = renderToStaticMarkup(React.createElement(LeadPipelineOpener.Provider, { value: () => undefined }, React.createElement(LeadPipelineView, { data })));
    const text = words(html);
    expect(text).toContain("Leads right now");
    expect(text).toContain("1 of 15 leads booked · $214");
    // "D · Pipeline strip" (owner, 2026-12-26): five stage counts (tap one), the chosen stage's leads as a list, sources in the top line.
    expect(text).toMatch(/1 New 1 Talking 11 Quoted 1 Booked 1 Lost/);
    for (const label of ['aria-label="1 new"', 'aria-label="1 talking"', 'aria-label="11 quoted"', 'aria-label="1 booked"', 'aria-label="1 lost"']) expect(html).toContain(label);
    expect(html).toContain('aria-pressed="true" aria-label="1 booked"'); // bookings first when there are any
    expect(text).toMatch(/Ava Ford Thumbtack · \d+:\d\d [AP]M \$214/);
    expect(text).not.toContain("Quinn"); // other stages wait for a tap
    expect(text).toContain("Tap a stage to see its leads");
    const noBookings = words(renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { ...data, bookedCents: 0, leads: data.leads.filter((lead) => lead.stage !== "booked") } })));
    expect(noBookings).toMatch(/Eli Park Thumbtack · .* On a call/); // otherwise the first stage with someone in it
    // Paper look (owner 2026-12-26: "add the client photos"): each row shows the lead's photo.
    expect(html).toContain('<span class="bb-lp-face" style="width:28px;height:28px">');
    expect(html).toMatch(/\/avatars\/\d{2}\.png/);
    expect(text).toMatch(/Thumbtack 6 .*Phone call 1 .*Google 0 .*Bark 0/); // Bark always 0
    expect(html).toContain('href="/admin/leads-board">Open Leads</a>');
    expect(text).toContain("Expand");
    expect(html).toContain("Open calls and texts"); // a tap opens the lead side panel; it has Open texts
    expect(html).not.toContain("tj-full"); // small by default
    expect(html).not.toContain("bb-lp-kanban");
    // The full board (Expand): tiles, Needs you, Talking right now, every lead as a card, +N more after 10.
    const full = renderToStaticMarkup(React.createElement(LeadPipelineView, { data, startOpen: true }));
    const fullText = words(full);
    expect(full).toContain('role="dialog"');
    for (const tile of ["Booked today $214", "Talking now 2", "Need you"]) expect(fullText).toContain(tile);
    expect(fullText).toContain("Talking right now");
    expect(fullText).toContain("On a call with Madison");
    expect(fullText).toContain("Texting now");
    expect(fullText).toContain("Green ring: texting in the last 15 minutes. Orange: on a call with Madison.");
    expect(full).toContain("bb-lp-kanban");
    expect(full).toContain('href="/admin/leads-board">+1 more</a>'); // outside the board shell: the Leads page, as before
    const inShell = renderToStaticMarkup(React.createElement(LeadsColumnOpener.Provider, { value: () => undefined }, React.createElement(LeadPipelineView, { data, startOpen: true })));
    expect(inShell).toContain('<button type="button" class="bb-lp-more">+1 more</button>'); // on the board: opens the right lead column
    for (const filter of ["All leads", "Needs you", "Talking now"]) expect(fullText).toContain(filter);
  });
  it("needs you: a price went out and no reply for 2 hours (⚠️ my rule, owner can change), quietest first", () => {
    const quiet = view({ key: "q", stage: "quoted", name: "Priya Shah", lastTextAtMs: NOW - (2 * 60 + 40) * 60_000 });
    const quieter = view({ key: "r", stage: "quoted", name: "Ron Lee", lastTextAtMs: NOW - 5 * 60 * 60_000 });
    const fresh = view({ key: "f", stage: "quoted", lastTextAtMs: NOW - 30 * 60_000 });
    const texting = view({ key: "t", stage: "quoted", ring: "texting", lastTextAtMs: NOW - 3 * 60 * 60_000 });
    const talking = view({ key: "k", stage: "talking", lastTextAtMs: NOW - 3 * 60 * 60_000 });
    expect(QUIET_AFTER_PRICE_MS).toBe(2 * 60 * 60_000);
    expect(needsYou([quiet, quieter, fresh, texting, talking], NOW).map((n) => [n.lead.key, n.line])).toEqual([["r", "No reply for 5 hr"], ["q", "No reply for 2 hr 40 min"]]);
    const html = renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { date: "2026-12-24", generatedAtMs: NOW, sources: [], leads: [quiet, fresh] } }));
    expect(words(html)).toContain("1 need you");
    expect(words(html)).toContain("Priya Shah · no reply for 2 hr 40 min");
    expect(words(renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { date: "2026-12-24", generatedAtMs: NOW, sources: [], leads: [fresh] } })))).toContain("All on track");
  });
  it("the job line on a lead's card", () => {
    expect(jobLine(view({ serviceType: "deep", bedrooms: "3", bathrooms: "2" }))).toBe("Deep · 3 bed, 2 bath");
    expect(jobLine(view({ serviceType: "Move-out", bedrooms: "Studio" }))).toBe("Move-out · Studio");
    expect(jobLine(view({}))).toBe("");
    expect(howLong(35 * 60_000)).toBe("35 min");
    expect(howLong(120 * 60_000)).toBe("2 hr");
  });
  it("a lead's note under the name", () => {
    expect(ledgerNote(view({ ring: "call" }), NOW)).toBe("On a call with Madison");
    expect(ledgerNote(view({ ring: "texting" }), NOW)).toBe("Texting now");
    expect(ledgerNote(view({ stage: "booked", bookedCents: 18900, source: "thumbtack" }), NOW)).toBe("$189 · Thumbtack");
    expect(ledgerNote(view({ stage: "quoted", source: "website", lastTextAtMs: NOW - 25 * 60_000 }), NOW)).toBe("Website · 25 min ago");
  });
  it("no leads yet, loading and failure", () => {
    const empty = renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { date: "2026-12-24", generatedAtMs: NOW, sources: [], leads: [] } }));
    expect(empty).toContain("No leads yet today.");
    expect(empty).not.toContain("bb-lp-cols");
    expect(empty).not.toContain("Expand");
    expect(renderToStaticMarkup(React.createElement(LeadPipelineView, { data: null, loading: true }))).toContain("Loading today&#x27;s leads");
    expect(renderToStaticMarkup(React.createElement(LeadPipelineView, { data: null, failed: true }))).toContain("couldn&#x27;t be loaded");
  });
  it("until the data arrives the agent is building the board (owner 2026-12-26), so the reply never sits there alone", () => {
    const html = renderToStaticMarkup(React.createElement(BoardBuilding, { agent: "Maya", title: "Leads right now", icon: null, what: "today's leads" }));
    expect(words(html)).toContain("Maya is building the board · today&#x27;s leads");
    expect(html).toContain('aria-busy="true"');
    expect(words(renderToStaticMarkup(React.createElement(BoardBuilding, { agent: null, title: "Leads right now", icon: null, what: "x" })))).toContain("Maya is building the board");
    const card = read("client/src/baseboard/LeadPipelineCard.tsx");
    expect(card).toContain('{building\n      ? <BoardBuilding agent={agent} title="Leads right now"');
    expect(card).toContain("const building = !query.data && !failed;");
    expect(card).toMatch(/<div ref=\{ref\} className="bb-lp">/); // the frame is on screen from the start, so the data is asked for at once
    expect(read("client/src/baseboard/todays-jobs.css")).toContain("@media (prefers-reduced-motion: reduce) {\n  .tj-dots i, .tj-skel-line, .tj-skel-box { animation: none; }");
  });
  it("owner bugs 2026-12-26: readable title, same height on every stage, stays in view when it first loads", () => {
    // 1. The board paints every paragraph in a message dark grey, so the title line is not a paragraph.
    const data = { date: "2026-12-24", generatedAtMs: NOW, sources: [],
      leads: [view({ key: "c", stage: "booked", name: "Ava Ford", bookedCents: 21400 }), ...Array.from({ length: 6 }, (_, i) => view({ key: `q${i}`, stage: "quoted", name: `Quinn ${i}` }))] };
    const html = renderToStaticMarkup(React.createElement(LeadPipelineView, { data }));
    expect(html).toMatch(/<div class="bb-lp-kicker"><i class="tj-live"><\/i>Leads right now · /);
    expect(html).not.toMatch(/<p[ >]/);
    const css = read("client/src/baseboard/lead-pipeline.css");
    expect(css).toContain(".bb-lp-top-text .bb-lp-kicker{margin:0;font-size:12.5px;color:#5f5f5a;");
    // 2. Booked has 1 lead, Quoted 6: Booked shows 1 row + 5 blank rows, the same height as Quoted (6 rows).
    expect(html.match(/class="bb-lp-row"/g)).toHaveLength(1);
    expect(html.match(/class="bb-lp-row bb-lp-blank" aria-hidden="true"/g)).toHaveLength(5);
    expect(html).not.toContain("bb-lp-more");
    // Up to 10 rows, then "+N more" (owner, 2026-12-26: "it should be 10 rows then a way to click to see all").
    const booked = (n: number) => renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { ...data,
      leads: Array.from({ length: n }, (_, i) => view({ key: `b${i}`, stage: "booked", name: `Bea ${i}`, bookedCents: 10000 })) } }));
    expect(booked(5).match(/class="bb-lp-row"/g)).toHaveLength(5);
    expect(booked(5)).not.toContain("more</button>");
    expect(booked(10).match(/class="bb-lp-row"/g)).toHaveLength(10);
    expect(booked(10)).not.toContain("more</button>");
    expect(booked(12).match(/class="bb-lp-row"/g)).toHaveLength(10);
    expect(booked(12)).toContain('<button type="button" class="bb-lp-more">+2 more</button>');
    const cardSrc = read("client/src/baseboard/LeadPipelineCard.tsx"); // the link shows every one, right in the card
    expect(cardSrc).toContain('onClick={() => setAllRows(true)}>+{pickedCount - pickedRows.length} more</button>');
    expect(cardSrc).toContain("const pickedRows = allRows ? pickedAll : pickedAll.slice(0, CARD_ROWS);");
    // The link is readable on the board (the new-lead popup's white "more" style hid it).
    expect(read("client/src/baseboard/lead-pipeline.css")).toContain(".bb-root :is(.bb-lp-card,.bb-lp-full) .bb-lp-more{background:none;color:#55554f;padding:2px 2px;border-radius:0;font-size:12px}");
    expect(css).toContain(".tj-card.bb-lp-strip .bb-lp-row{font:inherit;background:none;border:0;border-bottom:1px solid #e8e8e4;padding:0;height:42px;box-sizing:border-box;");
    expect(css).toContain(".bb-lp-strip .bb-lp-none{margin:0;height:42px;");
    expect(css).toContain(".tj-card.bb-lp-strip .bb-lp-blank{visibility:hidden;border:0;pointer-events:none}");
    const small = renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { ...data, leads: data.leads.slice(0, 2) } }));
    expect(small).not.toContain("bb-lp-blank"); // 1 booked, 1 quoted: nothing to fill
    // 3. When it finishes loading in view, it shows its top first and the board holds still.
    const card = read("client/src/baseboard/LeadPipelineCard.tsx");
    expect(card).toContain("if (card.top < view.top || card.top >= view.bottom) return;");
    expect(card).toContain("const down = Math.min(card.bottom - view.bottom + 12, card.top - view.top - 12);");
    expect(card).toContain("holdBoardScroll();");
    const scroll = read("client/src/baseboard/boardScroll.ts");
    expect(scroll.indexOf("if (boardScrollHeld()) { nearBottomRef.current = isNearBottom(stream); return; }")).toBeLessThan(scroll.indexOf("if (settling.current && target.current) { place.current(); return; }"));
  });
  it("without the page's opener a face still opens the side panel (its button then links to the lead)", () => {
    const html = renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { date: "2026-12-24", generatedAtMs: NOW, sources: [], leads: [view({ sessionId: 42 })] } }));
    expect(html).toContain('<button type="button" class="bb-lp-row"');
    expect(read("client/src/baseboard/LeadHistoryPanel.tsx")).toContain('href={`/admin/leads?leadId=${lead.sessionId}`}');
  });
  it("Command Chat shows the card under agent replies (with who built it) and opens the existing text drawer", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("{agent && leadPipelineFromMetadata(metadata) && <LeadPipelineCard agent={from} />}");
    expect(page.match(/<MessageCards id=\{(message|entry)\.id\}/g)).toHaveLength(2); // the feed and threads
    expect(page).toMatch(/openSmsDrawerFromLead\(pipelineLeadToCommandLead\(lead\)\)/);
    // Both layouts can open a lead: the full page wraps itself, the board passes it to the board layout.
    expect(page).toContain("<LeadPipelineOpener.Provider value={openPipelineLead}>");
    expect(page).toContain("openPipelineLead={openPipelineLead}");
    expect(read("client/src/baseboard/CommandBoardLayout.tsx")).toContain("<LeadPipelineOpener.Provider value={props.openPipelineLead ?? null}>");
    const card = read("client/src/baseboard/LeadPipelineCard.tsx");
    expect(card).toMatch(/refetchInterval: onScreen \? REFRESH_MS : false/);
    expect(card).not.toMatch(/useMutation|\.mutate\(/); // display only
  });
  it("Maya's tool is read-only and puts the card on her reply", () => {
    const tools = read("server/maya/tools.ts");
    expect(tools).toMatch(/const READ_ONLY = \[[^\]]*"show_lead_pipeline"/);
    expect(read("server/maya/chat.ts")).toMatch(/if \(options\.leadPipeline\) metadata\.leadPipeline = options\.leadPipeline;/);
  });
  it("a reply with the card: first paragraph with the card, the rest as a second message (owner 2026-12-24)", () => {
    const reply = "@Jo Park, here's today so far:\n\n🔥 3 leads are waiting on a reply: Ava Quinn and Eli Park.\n\nWant me to draft replies?";
    expect(splitLeadPipelineReply(reply)).toEqual({ intro: "@Jo Park, here's today so far:", rest: "🔥 3 leads are waiting on a reply: Ava Quinn and Eli Park.\n\nWant me to draft replies?" });
    // One paragraph: nothing to split (one message, as before).
    expect(splitLeadPipelineReply("4 leads so far today.")).toEqual({ intro: "4 leads so far today.", rest: "" });
    expect(splitLeadPipelineReply("  Here you go:\n  \n  Ava is texting.  ")).toEqual({ intro: "Here you go:", rest: "Ava is texting." });
    expect(splitLeadPipelineReply("Line one\nline two")).toEqual({ intro: "Line one\nline two", rest: "" });
    const chat = read("server/maya/chat.ts");
    // The card stays on the first message; the second is a plain message (no card, no quote) from the same teammate.
    expect(chat).toContain("const id = await postMayaMessage(db, message, intro, deps, metadata, teammate, options);");
    expect(chat).toContain("await postMayaMessage(db, message, rest, deps, null, teammate, { quote: false });");
    // Only card replies split; plans and every other reply post as before.
    // Money Desk on request (owner, 2026-12-25: "Add post on request") splits the same way.
    expect(chat).toContain("if (!proposal && (options.leadPipeline || options.followUps || options.moneyDesk || options.todaysJobs)) {");
    expect(read("server/maya/tools.ts")).toMatch(/start your reply with one short intro line and no numbers/);
  });
});

describe("Paper look (owner 2026-12-26: \"apply the styling to the existing leads card (keeping all lead card elements in place)\", then \"add a little background texture and add the client photos\")", () => {
  it("keeps every element, shows each lead's photo in the rows, and uses the jobs card's Paper colours", () => {
    const data = { date: "2026-12-24", generatedAtMs: NOW, bookedCents: 21400, sources: [{ source: "thumbtack" as const, count: 2 }],
      leads: [view({ key: "c", stage: "booked", name: "Ava Ford", phone: "+12025550103", source: "thumbtack", bookedCents: 21400 }),
        view({ key: "t", stage: "talking", ring: "texting", name: "Dana Reyes", phone: "+12025550104", source: "thumbtack" })] };
    const html = renderToStaticMarkup(React.createElement(LeadPipelineView, { data }));
    const text = words(html);
    for (const piece of ["Leads right now", "1 of 2 leads booked · $214", "Thumbtack 2", "Tap a stage to see its leads", "Expand", "Open Leads"]) expect(text).toContain(piece);
    for (const cls of ["bb-lp-top", "bb-lp-flag", "bb-lp-stages", "bb-lp-rows", "bb-lp-bottom"]) expect(html).toContain(`class="${cls}`);
    // the photo sits before the name in each row
    expect(html).toMatch(/<span class="bb-lp-row-who"><span class="bb-lp-face" style="width:28px;height:28px"><img src="\/avatars\/\d\d\.png" alt=""\/>.*?<\/span><b>Ava Ford<\/b>/);
    const css = read("client/src/baseboard/lead-pipeline.css");
    expect(css).toContain(".tj-card.bb-lp-strip{padding:0;gap:0;border:1px solid #e2e2de;border-radius:8px;");
    expect(css).toContain(".bb-lp-top{background:#fff repeating-linear-gradient(135deg,rgba(0,0,0,.022) 0 6px,transparent 6px 12px);");
    expect(css).toContain(".bb-lp-flag{justify-self:end;white-space:nowrap;font-size:12px;font-weight:500;padding:5px 11px;border:1px solid #cfe0d4;border-radius:999px;color:#2f6b45;");
    expect(css).toContain(".bb-lp-flag.is-warn{border-color:#ecd9b8;color:#8a5a1e}");
    expect(css).toContain(".tj-card.bb-lp-strip .bb-lp-stage.is-on{background:#fafaf8;box-shadow:inset 0 -2px 0 #2b2b2b}");
    expect(css).toContain(".tj-card.bb-lp-strip .tj-btn{border-radius:6px;border-color:#d6d6d2;font-size:13px;font-weight:500;");
    expect(css).toContain(".tj-card.bb-lp-strip .tj-btn.tj-main{background:#2b2b2b;border-color:#2b2b2b;color:#fff}");
    expect(css).not.toContain("#141414");
  });
});

describe("Refined Paper + lead cost (owner 2026-12-26: \"include lead cost for the day and cost per lead\", refined look approved from the demo)", () => {
  const base = { date: "2026-12-24", generatedAtMs: NOW, bookedCents: 21400, sources: [{ source: "thumbtack" as const, count: 2 }] };
  const leads = [view({ key: "c", stage: "booked", name: "Ava Ford", phone: "+12025550103", source: "thumbtack", bookedCents: 21400 }),
    view({ key: "t", stage: "talking", ring: "texting", name: "Dana Reyes", phone: "+12025550104", source: "thumbtack" })];

  it("shows today's lead cost and the cost per lead under the headline", () => {
    const html = renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { ...base, costCents: 14000, leads } }));
    expect(words(html)).toContain("Lead cost $140 Per lead $70");
    expect(html).toMatch(/1 of 2 leads booked.*?<\/b><span class="bb-lp-cost">/);
    // every element from before is still there
    for (const piece of ["Leads right now", "Thumbtack 2", "Tap a stage to see its leads", "Expand", "Open Leads"]) expect(words(html)).toContain(piece);
  });

  it("adds up each lead's cost when the day total is missing, and shows no cost line with no leads", () => {
    const priced = [{ ...leads[0], costCents: 3000 }, { ...leads[1], costCents: 1000 }];
    expect(words(renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { ...base, leads: priced } })))).toContain("Lead cost $40 Per lead $20");
    expect(renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { ...base, bookedCents: 0, sources: [], leads: [] } }))).not.toContain("bb-lp-cost");
  });

  it("refined styles stay on the small card and fix the stretched photo badge", () => {
    const css = read("client/src/baseboard/lead-pipeline.css");
    const refined = css.slice(css.indexOf("/* Refined Paper + lead cost"));
    expect(refined.length).toBeGreaterThan(100);
    expect(refined).toContain(".bb-lp-cost{display:flex;flex-wrap:wrap;");
    expect(refined).toContain(".tj-card.bb-lp-strip .bb-lp-stage.is-on{background:transparent;box-shadow:inset 0 -2px 0 #111}");
    expect(refined).toContain(".tj-card.bb-lp-strip .bb-lp-stage:focus:not(:focus-visible){outline:none}");
    expect(refined).toContain(".bb-lp-strip .bb-lp-face .bb-lp-src{padding:0;border-radius:50%;width:10px;height:10px;");
    // nothing in the refined block styles the full view's faces or rows
    expect(refined).not.toMatch(/(^|\n)\.bb-lp-face/);
    expect(refined).not.toMatch(/bb-lp-full|bb-lp-kanban|bb-lp-lead\b/);
  });
});

describe("every booking made today counts (owner 2026-12-25: \"you should count every booking\")", () => {
  const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);
  const booking = (over: Record<string, unknown>) => ({ id: 1, customerName: "Nova Test", customerPhone: "+12025550150", source: "full_page", status: "needs_attention",
    firstCleaningTotalCents: 21400, bookedByAgentName: null, createdAt: at(30), funnelSource: "book-page", ...over });

  it("how it was booked, in plain words", () => {
    expect(bookingVia({ funnelSource: "book-page" })).toBe("Website");
    expect(bookingVia({ funnelSource: "widget-popup", bookedByAgentName: "Rosa Prueba" })).toBe("Website");
    expect(bookingVia({ funnelSource: "internal", bookedByAgentName: "Rosa Prueba" })).toBe("Rosa");
    expect(bookingVia({ funnelSource: "internal" })).toBe("Staff");
    expect(bookingVia({ funnelSource: "customer-booking-link" })).toBe("Booking link");
    expect(bookingVia({})).toBe("Booking");
  });

  it("counts every booking made today, whatever its status or how it was made (owner, 2026-12-26: \"IF SOMEONE BOOKS THEY ... BOOKED\"); today's leads' bookings stay on their lead", () => {
    const rows = [
      booking({ id: 1 }), // website checkout, finished
      booking({ id: 1, funnelSource: "book-page" }), // the same booking twice (two checkout records): once
      booking({ id: 2, customerName: "Rosa Prueba", customerPhone: "2025550151", funnelSource: "internal", bookedByAgentName: "Lena Staff", firstCleaningTotalCents: 18900, createdAt: at(20) }),
      booking({ id: 3, customerPhone: "+12025550152", status: "pending_payment" }),
      booking({ id: 4, customerPhone: "+12025550153", status: "cancelled" }),
      booking({ id: 5, customerPhone: "+12025550154", source: "launch27_migration" }),
      booking({ id: 6, customerPhone: "+12025550155", source: "reclean" }),
      booking({ id: 7, customerPhone: "+12025550104" }), // one of today's leads: already on their lead
      booking({ id: 8, customerPhone: "+12025550151", firstCleaningTotalCents: 5000, createdAt: at(10) }), // Rosa's second booking: one face
      booking({ id: 9, customerName: "Kit Noone", customerPhone: null, firstCleaningTotalCents: null, funnelSource: "customer-booking-link", createdAt: at(5) }),
    ];
    const others = otherBookingsToday(rows, new Set(["2025550104"]));
    expect(others.map((b) => [b.bookingId, b.name, b.via, b.bookedCents])).toEqual([
      [1, "Nova Test", "Website", 21400],
      [3, "Nova Test", "Website", 21400], // waiting for the card: booked
      [4, "Nova Test", "Website", 21400], // cancelled later: booked today
      [5, "Nova Test", "Website", 21400], // moved from Launch27 today
      [6, "Nova Test", "Website", 21400], // re-clean
      [2, "Rosa Prueba", "Lena", 23900], [9, "Kit Noone", "Booking link", null],
    ]);
    const sum = summarize([], "2026-12-24", NOW, [], others);
    expect(sum.bookedCents).toBe(21400 * 5 + 23900);
    expect(sum.leads).toEqual([]); // not leads: no lead count, source count or lead cost
    expect(sum.sources.every((s) => s.count === 0)).toBe(true);
    expect(pipelineForMaya(sum).otherBookingsToday).toEqual([
      ...Array.from({ length: 5 }, () => ({ name: "Nova", via: "Website", amount: "$214" })),
      { name: "Rosa", via: "Lena", amount: "$239" }, { name: "Kit", via: "Booking link", amount: null },
    ]);
  });

  it("a booking by someone who isn't one of today's leads shows on the card (reads only)", async () => {
    const db = fakeDb([
      [{ id: 14, leadPhone: "+12025550104", leadName: "Dev Shah", leadSource: "form", stage: "QUOTE_SENT", isBooked: 0, smsOptOut: 0, createdAt: at(80), messageHistory: "[]" }],
      [booking({ id: 2, createdAt: at(40) }), booking({ id: 3, customerPhone: "+12025550104", firstCleaningTotalCents: 18900 })], // every booking today
      [], // Nova had no lead in the last 30 days
      [], // their other conversations
      [{ customerPhone: "+12025550104", firstCleaningTotalCents: 18900, createdAt: at(40) }], // Dev booked
      [], // booking links
    ]);
    const result = await readLeadPipelineToday(db, NOW, new Set());
    expect(result.leads.map((l) => [l.name, l.stage])).toEqual([["Dev Shah", "booked"]]);
    expect(result.otherBookings.map((b) => b.name)).toEqual(["Nova Test"]); // Dev isn't counted twice
    expect(result.bookedCents).toBe(18900 + 21400);
    expect(db.seen.every((q) => /^\s*SELECT/i.test(q))).toBe(true);
    // With no leads today at all, the bookings still show.
    const empty = await readLeadPipelineToday(fakeDb([[], [booking({ id: 2 })], []]), NOW, new Set());
    expect(empty.otherBookings.map((b) => b.name)).toEqual(["Nova Test"]);
    expect(empty.bookedCents).toBe(21400);
  });

  it("a booking with a different phone goes on the lead with the same full name (owner 2026-12-26: Dee showed twice)", async () => {
    const db = fakeDb([
      [{ id: 15, leadPhone: "+12025550115", leadName: "Dee Mars", leadSource: "form", stage: "QUOTE_SENT", isBooked: 0, smsOptOut: 0, createdAt: at(80), messageHistory: "[]" }],
      [booking({ id: 4, customerName: "dee  MARS", customerPhone: "+12025550199", firstCleaningTotalCents: 25600 }), booking({ id: 2 })], // every booking today
      [], // earlier leads of today's bookings
      [], // their other conversations
      [], // bookings by phone: none (the phones differ)
      [], // booking links
    ]);
    const result = await readLeadPipelineToday(db, NOW, new Set());
    expect(result.leads.map((l) => [l.name, l.stage, l.bookedCents])).toEqual([["Dee Mars", "booked", 25600]]);
    expect(result.otherBookings.map((b) => b.name)).toEqual(["Nova Test"]); // Dee is not listed a second time
    expect(result.bookedCents).toBe(25600 + 21400);
    expect(result.activity.some((item) => item.kind === "booked" && item.leadKey === result.leads[0].key)).toBe(true);
    expect(db.seen.every((q) => /^\s*SELECT/i.test(q))).toBe(true);
  });

  it("the name match: same first name and last name as far as both give it, one lead with it, and that lead not booked yet", () => {
    const lead = (over: Partial<PipelineLead>): PipelineLead => ({ key: "k", sessionId: 1, name: "Dee Mars", phone: "+12025550115", source: "website", stage: "quoted", ring: null,
      receivedAtMs: NOW, lastTextAtMs: null, serviceType: null, bedrooms: null, bathrooms: null, address: null, bookedCents: null, costCents: null, ...over });
    const row = booking({ id: 9, customerName: "Dee Mars", customerPhone: "+12025550199", firstCleaningTotalCents: 10000 });
    expect(fullNameKey("Dee")).toBeNull();
    expect(fullNameKey(" Dee   O'Neil ")).toBe("dee o'neil");
    expect(bookingsOnLeadsByName([lead({})], [row], new Set()).onLeadIds).toEqual(new Set([9]));
    // owner 2026-12-26: Natalie showed as Quoted and also as a booking. A first name alone, or a last initial, still matches.
    expect(bookingsOnLeadsByName([lead({ name: "Dee" })], [booking({ id: 9, customerName: "Dee" })], new Set()).onLeadIds).toEqual(new Set([9]));
    expect(bookingsOnLeadsByName([lead({ name: "Dee" })], [row], new Set()).onLeadIds).toEqual(new Set([9]));
    expect(bookingsOnLeadsByName([lead({})], [booking({ id: 9, customerName: "dee" })], new Set()).onLeadIds).toEqual(new Set([9]));
    expect(bookingsOnLeadsByName([lead({ name: "Dee M." })], [row], new Set()).onLeadIds).toEqual(new Set([9]));
    expect(bookingsOnLeadsByName([lead({ name: "Dee Lane" })], [row], new Set()).onLeadIds.size).toBe(0); // another last name: another person
    expect(bookingsOnLeadsByName([lead({ name: "Deb Mars" })], [row], new Set()).onLeadIds.size).toBe(0); // another first name
    expect(samePersonName("Natalie", "Natalie Rivera")).toBe(true);
    expect(samePersonName("Natalie R.", "Natalie Rivera")).toBe(true);
    expect(samePersonName("Natalie Rivera", "Natalie Ross")).toBe(false);
    expect(bookingsOnLeadsByName([lead({}), lead({ key: "k2" })], [row], new Set()).onLeadIds.size).toBe(0); // two leads named Dee Mars
    const booked = bookingsOnLeadsByName([lead({ stage: "booked", bookedCents: 5000 })], [row], new Set());
    expect(booked.onLeadIds.size).toBe(0); // already booked: the booking stays its own
    expect(booked.leads[0].bookedCents).toBe(5000);
    expect(bookingsOnLeadsByName([lead({})], [{ ...row, status: "pending_payment" }], new Set()).onLeadIds).toEqual(new Set([9])); // every status counts
    expect(bookingsOnLeadsByName([lead({})], [row], new Set(["2025550199"])).onLeadIds.size).toBe(0); // its phone is another lead's
  });

  it("the card puts them in the Booked column with how they booked; leads today, sources and cost per lead don't change", () => {
    const otherBookings = [{ key: "booking:2025550150", bookingId: 2, name: "Nova Test", phone: "+12025550150", bookedAtMs: NOW - 60_000, bookedCents: 21400, via: "Website" }];
    const data = { date: "2026-12-24", generatedAtMs: NOW, bookedCents: 21400 + 18900, costCents: 2200, sources: [{ source: "thumbtack" as const, count: 1 }],
      leads: [view({ key: "a", stage: "booked", name: "Ava Ford", source: "thumbtack", bookedCents: 18900 })], otherBookings };
    const html = renderToStaticMarkup(React.createElement(LeadPipelineView, { data, startOpen: true }));
    const text = words(html);
    expect(text).toContain("1 of 1 lead booked · $403"); // only today's leads in "of"; every booking in the money
    expect(text).toContain("Booked today $403 2 bookings");
    expect(text).toContain("$22 per lead");
    expect(html).toContain('aria-label="2 booked"');
    expect(text).toContain("Nova Test");
    expect(text).toContain("$214 · Website");
    expect(ledgerNote(otherBookingFaces(otherBookings)[0], NOW)).toBe("$214 · Website");
    // No leads today, one booking: the columns still show.
    const onlyBooking = renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { ...data, leads: [], costCents: 0, bookedCents: 21400 } }));
    expect(onlyBooking).not.toContain("No leads yet today.");
    expect(onlyBooking).toContain('aria-label="1 booked"');
  });

});
