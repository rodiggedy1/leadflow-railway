// Lead side panel (client) with invented people: what it shows for calls and texts, the day groups, the empty, loading
// and failure lines, and that it has no buttons that change anything.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import { easternToMs } from "./leads/leadFollowUpRules";
import {
  LeadHistoryPanelView, callOutcome, callTitle, dayWords, durationWords, historyDays, phoneWords, timeWords,
  type LeadHistoryCallView, type LeadHistoryData, type LeadHistoryItemView,
} from "../client/src/baseboard/LeadHistoryPanel";
import type { PipelineLeadView } from "../client/src/baseboard/LeadPipelineCard";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const NOW = et(9, 13); // Wed Dec 9, 1 PM
const decode = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const lead: PipelineLeadView = {
  key: "s7", sessionId: 7, name: "Nova Test", phone: "+12155550401", source: "thumbtack", stage: "quoted", ring: null, receivedAtMs: et(8, 15),
  lastTextAtMs: et(9, 12), serviceType: "Deep Cleaning", bedrooms: "3", bathrooms: "2", address: null,
};
const callItem = (partial: Partial<LeadHistoryCallView> = {}): LeadHistoryCallView => ({
  kind: "call", id: "c:1", atMs: et(9, 11), direction: "outgoing", by: "Pat Staff", via: "quo", outcome: "answered", durationSec: 185,
  result: "talked", note: "Wants Friday", summary: null, ...partial,
});
const items: LeadHistoryItemView[] = [
  { kind: "text", id: "t:3", atMs: et(9, 12, 5), from: "us", sender: "Madison", body: "Following up on your quote!", media: 0 },
  callItem(),
  { kind: "text", id: "t:2", atMs: et(8, 16, 30), from: "them", sender: null, body: "How much for a deep clean?", media: 1 },
  callItem({ id: "v:3", atMs: et(8, 16), direction: "incoming", by: "Madison", via: "madison", outcome: "quote_given", durationSec: 240, result: null, note: null, summary: "Caller asked about a deep clean." }),
  callItem({ id: "c:2", atMs: et(1, 10), outcome: "no_answer", durationSec: null, result: null, note: null, by: null }),
];
const data: LeadHistoryData = { name: "Nova Test", phone: "+12155550401", items, counts: { texts: 2, calls: 3 }, more: 0, generatedAtMs: NOW };
const render = (props: Partial<React.ComponentProps<typeof LeadHistoryPanelView>> = {}) =>
  renderToStaticMarkup(React.createElement(LeadHistoryPanelView, { lead, data, nowMs: NOW, openTexts: () => undefined, onClose: () => undefined, ...props }));

describe("lead side panel: clock", () => {
  it("shows times on the same clock as the texts drawer (this computer's own time zone)", () => {
    for (const ms of [et(9, 7, 16), et(9, 10, 25), et(9, 23, 59), et(1, 0, 5)]) {
      // The texts drawer's formatTime (client/src/pages/CommandChatExactLive.tsx).
      expect(timeWords(ms)).toBe(new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
    }
    expect(read("client/src/baseboard/LeadHistoryPanel.tsx")).not.toMatch(/America\//);
  });
});

describe("lead side panel: words", () => {
  it("days, durations, phone and call lines", () => {
    expect(dayWords(et(9, 8), NOW)).toBe("Today");
    expect(dayWords(et(8, 23), NOW)).toBe("Yesterday");
    expect(dayWords(et(1, 10), NOW)).toBe("Tue, Dec 1");
    expect(dayWords(easternToMs(2025, 11, 30, 10, 0), NOW)).toBe("Sun, Nov 30, 2025");
    expect(durationWords(45)).toBe("45 sec");
    expect(durationWords(185)).toBe("3 min");
    expect(durationWords(3900)).toBe("1 hr 5 min");
    expect(durationWords(0)).toBeNull();
    expect(phoneWords("+12155550401")).toBe("(215) 555-0401");
    expect(phoneWords("12")).toBeNull();
    expect(callTitle(callItem())).toBe("We called · Pat Staff");
    expect(callTitle(callItem({ direction: "incoming", by: null }))).toBe("They called");
    expect(callTitle(callItem({ via: "office", by: null }))).toBe("We called (office line)");
    expect(callTitle(callItem({ via: "madison" }))).toBe("They called · Madison answered");
    expect(callOutcome(callItem())).toBe("Answered · 3 min");
    expect(callOutcome(callItem({ outcome: "no_answer", durationSec: null }))).toBe("No answer");
    expect(callOutcome(callItem({ outcome: "callback_requested", durationSec: 30 }))).toBe("Asked for a callback · 30 sec");
  });
  it("groups the list by New York day, newest day first", () => {
    expect(historyDays(items, NOW).map(day => [day.label, day.items.length])).toEqual([["Today", 2], ["Yesterday", 2], ["Tue, Dec 1", 1]]);
  });
});

describe("lead side panel: picture", () => {
  it("shows who the lead is and every call and text", () => {
    const html = render();
    const text = decode(html);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-label="Nova Test: calls and texts"');
    expect(text).toContain("Nova Test");
    expect(text).toMatch(/Quoted Thumbtack \(215\) 555-0401/);
    expect(text).toContain("Deep Cleaning · 3 bed · 2 bath");
    expect(text).toContain("3 calls · 2 texts");
    expect(text).toMatch(/Today .*Madison 12:05 PM Following up on your quote!.*We called · Pat Staff 11:00 AM Answered · 3 min Talked Wants Friday/);
    expect(text).toMatch(/Yesterday .*Them 4:30 PM How much for a deep clean\? 1 photo.*They called · Madison answered 4:00 PM Gave a price · 4 min Madison's summary Caller asked about a deep clean\./);
    expect(text).toMatch(/Tue, Dec 1 .*We called 10:00 AM No answer/);
    expect(html).toContain('class="bb-lh-text is-us"');
    expect(html).toContain('class="bb-lh-text is-them"');
    expect(html).toContain('class="bb-lh-call is-missed"');
    expect(text).toContain("Open Nova's texts");
  });
  it("without the page's texts drawer the button links to the lead", () => {
    const html = render({ openTexts: null });
    expect(html).toContain('href="/admin/leads?leadId=7"');
    expect(decode(html)).toContain("Open Nova's lead");
  });
  it("empty, loading, failure and older items", () => {
    expect(decode(render({ data: { ...data, items: [], counts: { texts: 0, calls: 0 } } }))).toContain("No calls or texts with Nova yet.");
    expect(decode(render({ data: null, loading: true }))).toContain("Loading calls and texts…");
    expect(decode(render({ data: null, failed: true }))).toContain("couldn't be loaded");
    expect(decode(render({ data: { ...data, more: 4 } }))).toContain("4 older items are in their texts.");
  });
  it("only shows: no buttons that send, call or change anything", () => {
    const source = read("client/src/baseboard/LeadHistoryPanel.tsx");
    expect(source).not.toMatch(/useMutation|\.mutate\(/);
    const buttons = Array.from(render().matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)).map(match => decode(match[1]).trim());
    expect(buttons).toEqual(["", "", "Open Nova's texts"]); // the backdrop and ✕ (both close), and Open texts
  });
});

describe("lead side panel: where it opens", () => {
  it("the Leads card opens it for the tapped person and passes the texts drawer through", () => {
    const card = read("client/src/baseboard/LeadPipelineCard.tsx");
    expect(card).toContain("onClick={() => setPanelKey(lead.key)}");
    expect(card).toContain("<LeadHistoryPanel lead={panelLead} nowMs={nowMs} openTexts={open} onClose={closePanel} />");
    expect(card).not.toContain("onClick={() => open(lead)}");
  });
  it("the server query is read only and for signed-in staff", () => {
    const router = read("server/leadBoardRouter.ts");
    expect(router).toMatch(/history: agentProcedure\.input\(z\.object\(\{\s*sessionId: z\.number\(\)\.int\(\)\.positive\(\)\.nullable\(\), phone: z\.string\(\)\.max\(40\)\.nullable\(\),\s*\}\)\)\.query\(/);
    expect(read("server/leads/leadHistory.ts")).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE)\b|sendSms|startCall/);
  });
});
