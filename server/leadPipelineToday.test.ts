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
  boughtPrice, customerTexts, gotThumbtackNotice, leadActivity, pipelineForMaya, pipelineRing, pipelineSource, pipelineStage, readLeadPipelineToday, summarize, todayRange, TEXTING_NOW_MS,
  type PipelineLead,
} from "./leads/leadPipelineToday";
import { clearLiveCallsForTests, liveCallPhones, markCallEnded, markCallLive } from "./leads/liveCalls";
import { LeadPipelineOpener, LeadPipelineView, MAX_FACES, activityWords, ago, edgeCounts, leadPipelineFromMetadata, packFaces, type PipelineLeadView } from "../client/src/baseboard/LeadPipelineCard";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const NOTICE = "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.";
const NOW = Date.parse("2026-12-24T17:00:00Z"); // 12:00 PM New York
const msg = (from: "customer" | "us", minutesAgo: number, text: string) => ({ from, atMs: NOW - minutesAgo * 60_000, text });

afterEach(() => clearLiveCallsForTests());

describe("sources (owner rules)", () => {
  it("counts a Thumbtack lead only when we bought it; opportunity alerts never count", () => {
    expect(pipelineSource({ leadSource: "thumbtack" }, true)).toBe("thumbtack");
    expect(pipelineSource({ leadSource: "thumbtack" }, false)).toBeNull();
    expect(pipelineSource({ leadSource: "thumbtack-sms" }, true)).toBeNull();
  });
  it("Website, Phone call, Google and Bark; Yelp, email and texted-in leads are left out", () => {
    expect(pipelineSource({ leadSource: "form" }, false)).toBe("website");
    expect(pipelineSource({ leadSource: "widget-popup" }, false)).toBe("website");
    expect(pipelineSource({ leadSource: "voice" }, false)).toBe("phone");
    expect(pipelineSource({ leadSource: "ai_call" }, false)).toBe("phone");
    expect(pipelineSource({ leadSource: "form", gclid: "abc123" }, false)).toBe("google");
    expect(pipelineSource({ leadSource: "quoteform", utmSource: "Google" }, false)).toBe("google");
    expect(pipelineSource({ leadSource: "bark-sms" }, false)).toBe("bark");
    for (const leadSource of ["yelp", "email", "inbound-sms", null]) expect(pipelineSource({ leadSource }, true)).toBeNull();
  });
  it("a Thumbtack lead with Thumbtack's \"accept the lead\" notice is one we never connected with (owner 2026-12-24)", () => {
    expect(gotThumbtackNotice([msg("us", 10, "Hi!"), msg("customer", 9, NOTICE)])).toBe(true);
    expect(gotThumbtackNotice([msg("us", 10, "Hi!"), msg("customer", 9, "Yes Friday works")])).toBe(false);
  });
  it("a lead price above $0 means bought", () => {
    expect(boughtPrice("$24.50")).toBe(true);
    expect(boughtPrice(18)).toBe(true);
    for (const value of ["$0.00", "0", null, undefined, "", "free"]) expect(boughtPrice(value)).toBe(false);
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
  receivedAtMs: NOW - 3_600_000, lastTextAtMs: null, serviceType: "Standard", bedrooms: "2", bathrooms: "1", address: null, bookedCents: null, lastTextFrom: null, ...over,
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
  it("what Maya reads has first names only, no phone numbers", () => {
    const view = JSON.stringify(pipelineForMaya(summarize([lead({ ring: "texting", stage: "talking" })], "2026-12-24", NOW)));
    expect(view).toContain("Dana");
    expect(view).not.toContain("Reyes");
    expect(view).not.toContain("555");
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
  it("one lead per phone; Thumbtack only when bought; the inbox copy's texts count; reads only", async () => {
    const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);
    const history = (items: Array<[string, number, string]>) => JSON.stringify(items.map(([role, minutesAgo, content]) => ({ role, content, ts: NOW - minutesAgo * 60_000 })));
    const db = fakeDb([
      [ // today's lead conversations
        { id: 11, leadPhone: "+12025550101", leadName: "Ava Quinn", leadSource: "thumbtack", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(120), messageHistory: history([["assistant", 119, "Hi Ava!"]]), barkQA: "Thumbtack ID: neg-1" },
        { id: 18, leadPhone: "+12025550108", leadName: "Hana Kim", leadSource: "thumbtack", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(95), messageHistory: history([["assistant", 94, "Hi Hana!"], ["user", 93, NOTICE]]) },
        { id: 12, leadPhone: "+12025550102", leadName: "Ben Ortiz", leadSource: "thumbtack", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(100), messageHistory: "[]" },
        { id: 13, leadPhone: "thumbtack-sms-1766600000", leadName: "Cara", leadSource: "thumbtack-sms", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(90), messageHistory: "[]" },
        { id: 14, leadPhone: "+12025550104", leadName: "Dev Shah", leadSource: "form", gclid: "g-1", stage: "QUOTE_SENT", isBooked: 0, smsOptOut: 0, createdAt: at(80), messageHistory: "[]" },
        { id: 15, leadPhone: "+12025550105", leadName: "Eli Park", leadSource: "voice", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(60), messageHistory: "[]" },
        { id: 16, leadPhone: "+12025550105", leadName: "Eli Park", leadSource: "inbound-sms", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(50), messageHistory: "[]" },
        { id: 17, leadPhone: "+12025550107", leadName: "Fay Lee", leadSource: "yelp", stage: "AVAILABILITY", isBooked: 0, smsOptOut: 0, createdAt: at(40), messageHistory: "[]" },
      ],
      [ // Thumbtack lead records: Ava and Hana bought ($22), Ben not bought ($0); Hana got Thumbtack's notice, so she is not counted
        { raw_payload: JSON.stringify({ data: { negotiationID: "neg-1", leadPrice: "$22.00", customer: { phone: "+1 202 555 0101" } } }) },
        { raw_payload: JSON.stringify({ data: { negotiationID: "neg-2", leadPrice: "$0.00", customer: { phone: "+1 202 555 0102" } } }) },
        { raw_payload: JSON.stringify({ data: { negotiationID: "neg-8", leadPrice: "$22.00", customer: { phone: "+1 202 555 0108" } } }) },
      ],
      [ // every conversation of these phones: Ava answered in the inbox copy 5 minutes ago
        { leadPhone: "+12025550101", smsOptOut: 0, messageHistory: history([["user", 5, "Yes please, Friday works"]]) },
      ],
      [{ customerPhone: "+12025550104", firstCleaningTotalCents: 18900 }], // bookings today: Dev booked $189
      [], // booking links today
    ]);
    markCallLive("call-9", "+12025550105", NOW);
    const result = await readLeadPipelineToday(db, NOW, liveCallPhones(NOW));
    expect(result.leads.map((l) => [l.name, l.source, l.stage, l.ring])).toEqual([
      ["Ava Quinn", "thumbtack", "talking", "texting"],
      ["Dev Shah", "google", "booked", null],
      ["Eli Park", "phone", "talking", "call"],
    ]);
    expect(result.bookedCents).toBe(18900);
    expect(result.sources.find((s) => s.source === "thumbtack")?.count).toBe(1);
    expect(db.seen.every((q) => /^\s*SELECT/i.test(q))).toBe(true);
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
  it("packs up to 7 faces per stage, then +N, live conversations first", () => {
    const leads = Array.from({ length: 10 }, (_, i) => view({ key: `k${i}`, stage: "talking", ring: i === 9 ? "texting" : null, receivedAtMs: NOW - i }));
    const packed = packFaces(leads, "talking");
    expect(packed.faces).toHaveLength(MAX_FACES);
    expect(packed.more).toBe(3);
    expect(packed.faces[0].lead.key).toBe("k9");
  });
  it("line thickness follows the leads", () => {
    const counts = edgeCounts([view({ key: "a", source: "thumbtack", stage: "booked" }), view({ key: "b", stage: "lost" })]);
    expect(counts["thumbtack>new"]).toBe(1);
    expect(counts["quoted>booked"]).toBe(1);
    expect(counts["talking>lost"]).toBe(1);
    expect(counts["bark>new"]).toBe(0);
  });
  it("activity in plain words (owner: \"just texted Maria 2 mins ago\")", () => {
    const maria = view({ key: "m", name: "Maria Lopez", source: "thumbtack", bookedCents: 21400 });
    const say = (kind: Parameters<typeof activityWords>[0]["kind"], minutesAgo = 2) => { const w = activityWords({ leadKey: "m", kind, atMs: NOW - minutesAgo * 60_000 }, maria, NOW); return w.before + w.name + w.after; };
    expect(say("texted")).toBe("Just texted Maria");
    expect(say("texted", 40)).toBe("Texted Maria");
    expect(say("replied")).toBe("Maria replied");
    expect(say("new")).toBe("New Thumbtack lead: Maria");
    expect(say("quoted")).toBe("Sent a price to Maria");
    expect(say("booked")).toBe("Maria booked · $214");
    expect(say("optout")).toBe("Maria opted out");
    expect(say("call")).toBe("On a call with Maria");
    expect([ago(NOW - 20_000, NOW), ago(NOW - 2 * 60_000, NOW), ago(NOW - 75 * 60_000, NOW)]).toEqual(["now", "2 min ago", "1 hr ago"]);
  });
  it("draws faces with the client photos, rings, talking-now chips, the activity line, a minimize button, and Bark, Follow-ups and Past customers at 0", () => {
    const data = { date: "2026-12-24", generatedAtMs: NOW, bookedCents: 124000, sources: [{ source: "website" as const, count: 2 }, { source: "bark" as const, count: 5 }],
      leads: [view({ key: "a", stage: "talking", ring: "texting", name: "Dana Reyes" }), view({ key: "b", stage: "new", ring: "call", name: "Eli Park", phone: "+12025550105" })],
      activity: [{ leadKey: "b", kind: "call" as const, atMs: NOW }, { leadKey: "a", kind: "texted" as const, atMs: NOW - 2 * 60_000 }] };
    const html = renderToStaticMarkup(React.createElement(LeadPipelineOpener.Provider, { value: () => undefined }, React.createElement(LeadPipelineView, { data })));
    expect(html).toContain("Leads right now");
    expect(html).toMatch(/\/avatars\/\d{2}\.png/);
    // Faces first: who we're talking with now, then the moving line of the latest activity with a "Last 2" button.
    expect(html).toContain("bb-pipeline-talking");
    expect(html).toMatch(/On a call with Eli/);
    expect(html).toContain('aria-label="Latest activity"');
    expect(html).toMatch(/Just texted <b>Dana<\/b> <em>· 2 min ago<\/em>/);
    expect(html).toMatch(/On a call with <b>Eli<\/b>/);
    expect(html).toContain(">Last 2</button>");
    expect(html).toContain('aria-label="Minimize the leads card"');
    expect(html).not.toContain("bb-pipeline-tag"); // no name banner left on screen after a tap
    for (const name of ["Bark", "Follow-ups", "Past customers"]) expect(html).toContain(`${name}</span><small class="is-zero">0</small>`);
    expect(html).toContain("Open texts");
    expect(html).toMatch(/bb-pipeline-money[^>]*><strong>\$1,240<\/strong><span>booked today/);
  });
  it("without the page's opener a face links to the lead", () => {
    const html = renderToStaticMarkup(React.createElement(LeadPipelineView, { data: { date: "2026-12-24", generatedAtMs: NOW, sources: [], leads: [view({ sessionId: 42 })] } }));
    expect(html).toContain('href="/admin/leads?leadId=42"');
  });
  it("Command Chat shows the card under agent replies and opens the existing text drawer", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page.match(/leadPipelineFromMetadata\((message|entry)\.metadata\) && <LeadPipelineCard \/>/g)).toHaveLength(2);
    expect(page).toMatch(/openSmsDrawerFromLead\(pipelineLeadToCommandLead\(lead\)\)/);
    // Both layouts can open a lead: the full page wraps itself, the board passes it to the board layout.
    expect(page).toContain("<LeadPipelineOpener.Provider value={openPipelineLead}>");
    expect(page).toContain("openPipelineLead={openPipelineLead}");
    expect(read("client/src/baseboard/CommandBoardLayout.tsx")).toContain("<LeadPipelineOpener.Provider value={props.openPipelineLead ?? null}>");
    const card = read("client/src/baseboard/LeadPipelineCard.tsx");
    expect(card).toMatch(/refetchInterval: onScreen \? REFRESH_MS : false/);
  });
  it("Maya's tool is read-only and puts the card on her reply", () => {
    const tools = read("server/maya/tools.ts");
    expect(tools).toMatch(/const READ_ONLY = \[[^\]]*"show_lead_pipeline"/);
    expect(read("server/maya/chat.ts")).toMatch(/if \(options\.leadPipeline\) metadata\.leadPipeline = options\.leadPipeline;/);
  });
});
