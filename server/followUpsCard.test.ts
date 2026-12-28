// "Follow-ups right now" card (client) with invented people: what it says, which column each person lands in, the switch
// notice, and that Command Chat shows it under Maya's replies (main chat and threads).
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import { easternToMs } from "./leads/leadFollowUpRules";
import {
  FOLLOW_UP_FACES, FollowUpPanel, FollowUpsView, columnPeople, followUpNote, followUpsFromMetadata, modeLine, rowTime, whenWords, whyWords,
  type FollowUpBoardView, type FollowUpPersonView,
} from "../client/src/baseboard/FollowUpsCard";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const NOW = et(9, 13); // Wed Dec 9, 1 PM
let n = 0;
function person(partial: Partial<FollowUpPersonView> = {}): FollowUpPersonView {
  n += 1;
  return { key: `k${n}`, sessionId: n, name: `Test Person${n}`, phone: `21555503${String(n).padStart(2, "0")}`, source: "website", plan: "never", column: "today",
    nextLabel: "Text 2 of 4", nextAtMs: et(9, 15), hold: null, nextBody: null, steps: [], detail: { receivedAtMs: et(8, 10) },
    serviceType: null, bedrooms: null, bathrooms: null, address: null, ...partial };
}
const board = (people: FollowUpPersonView[], modes: FollowUpBoardView["modes"] = { texts: "on", conversations: "on" }): FollowUpBoardView => ({
  generatedAtMs: NOW, modes, people,
  counts: { inFollowUps: people.filter(p => p.column !== "back").length, dueToday: people.filter(p => p.column === "hour" || p.column === "today").length, cameBack: people.filter(p => p.column === "back").length },
});
const decode = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const text = (element: React.ReactElement) => decode(renderToStaticMarkup(element));

describe("Follow-ups card: words", () => {
  it("when words, in New York time", () => {
    expect(whenWords(NOW - 5 * 60_000, NOW)).toBe("due now");
    expect(whenWords(NOW + 25 * 60_000, NOW)).toBe("in 25 min");
    expect(whenWords(et(9, 15, 40), NOW)).toBe("3:40 PM");
    expect(whenWords(et(10, 10, 30), NOW)).toBe("tomorrow 10:30 AM");
    expect(whenWords(et(11, 11), NOW)).toBe("Fri 11:00 AM");
    expect(whenWords(null, NOW)).toBe("after an unanswered call");
  });
  it("why they're here, and the note under each name", () => {
    expect(whyWords(person({ plan: "never", detail: { receivedAtMs: et(8, 10), unansweredCalls: 2 } }))).toBe("Hasn't replied yet. Came in Tue, Dec 8, 10:00 AM · 2 unanswered calls.");
    expect(whyWords(person({ plan: "quiet", detail: { receivedAtMs: et(8, 10), quietSinceMs: et(9, 9), quietStage: "after_price" } }))).toBe("Went quiet after we sent a price. Our last text: Wed, Dec 9, 9:00 AM.");
    expect(whyWords(person({ plan: "date", detail: { receivedAtMs: null, setBy: "Sam", reason: "Call back after the move" } }))).toBe("Sam saved a follow-up: “Call back after the move”.");
    expect(followUpNote(person({ nextLabel: "Text 2 of 4", nextAtMs: et(10, 10, 30) }), NOW)).toBe("Text 2 of 4 · tomorrow 10:30 AM");
    expect(followUpNote(person({ column: "back", nextLabel: "Replied", nextAtMs: NOW - 12 * 60_000 }), NOW)).toBe("Replied · 12 min ago");
  });
  it("the switch notice: none when both are on; says nothing is sent otherwise", () => {
    expect(modeLine({ texts: "on", conversations: "on" })).toBeNull();
    expect(modeLine({ texts: "off", conversations: "off" })).toBe("Follow-up texts are off · this is who would be texted. Nothing is sent.");
    expect(modeLine({ texts: "on", conversations: "preview" })).toContain("Never-replied texts: On · Went-quiet follow-ups: Preview.");
  });
  it("a long column shows 10 people and '+N more'", () => {
    const many = Array.from({ length: FOLLOW_UP_FACES + 3 }, () => person({ column: "tomorrow" }));
    expect(columnPeople(many, "tomorrow", false)).toMatchObject({ more: 3 });
    expect(columnPeople(many, "tomorrow", true).shown).toHaveLength(FOLLOW_UP_FACES + 3);
  });
  it("only messages carrying the card show it", () => {
    expect(followUpsFromMetadata(JSON.stringify({ followUps: { atMs: NOW } }))).toBe(true);
    expect(followUpsFromMetadata(JSON.stringify({ leadPipeline: { date: "2026-12-09" } }))).toBe(false);
    expect(followUpsFromMetadata(null)).toBe(false);
    expect(followUpsFromMetadata("{bad")).toBe(false);
  });
});

describe("Follow-ups card: picture", () => {
  it("big numbers, chips, five columns and people in the right one", () => {
    const html = text(React.createElement(FollowUpsView, { data: board([
      person({ name: "Ivy Test", column: "hour", nextLabel: "Text 1 of 4", nextAtMs: NOW + 20 * 60_000 }),
      person({ name: "Kai Test", plan: "quiet", column: "tomorrow", nextLabel: "Follow-up 2 of 3", nextAtMs: et(10, 10) }),
      person({ name: "Lu Test", plan: "date", column: "later", nextLabel: "Follow-up date", nextAtMs: et(14, 9) }),
      person({ name: "Mo Test", column: "back", nextLabel: "Replied", nextAtMs: NOW - 30 * 60_000 }),
    ]) }));
    expect(html).toContain("3 in follow-ups");
    expect(html).toContain("1 due today");
    expect(html).toContain("1 came back (24 hr)");
    for (const label of ["Next hour", "Later today", "Tomorrow", "This week & later", "Came back", "Never replied", "Went quiet", "Follow-up date"]) expect(html).toContain(label);
    // One line per person (owner, 2026-12-25): name and a short time; the full words stay in the tooltip.
    expect(html).toContain("Ivy Test 20 min");
    expect(html).toContain("Next: Ivy · Text 1 of 4 in 20 min");
    expect(html).toContain("Mo Test 30 min ago");
    expect(html).not.toContain("Ivy Test Text 1 of 4");
    expect(html).not.toContain("Nothing is sent"); // both switches on
  });
  it("one-line rows: the full words in the tooltip, the plan's dots, late in red, empty columns narrow and say Nobody", () => {
    const raw = renderToStaticMarkup(React.createElement(FollowUpsView, { data: board([
      person({ name: "Ivy Test", column: "hour", plan: "quiet", nextLabel: "Follow-up 2 of 3", nextAtMs: NOW - 3 * 86_400_000, steps: [
        { label: "Follow-up 1", state: "done", atMs: null, note: "Sent" }, { label: "Follow-up 2", state: "next", atMs: null, note: null }, { label: "Follow-up 3", state: "later", atMs: null, note: null }] }),
      person({ name: "Kai Test", column: "tomorrow", nextLabel: "Text 2 of 4", nextAtMs: et(10, 10, 30) }),
    ]) }));
    expect(raw).toContain('title="Ivy Test · Follow-up 2 of 3 · overdue since');
    expect(raw).toMatch(/<span class="bb-fu-pips" aria-hidden="true"><i class="is-done"><\/i><i class="is-next"><\/i><i class="is-later"><\/i><\/span><span class="bb-fu-when is-late">late<\/span>/);
    expect(decode(raw)).toContain("Kai Test 10:30 AM");
    expect(raw).toContain("--bb-fu-cols:minmax(0,1fr) minmax(0,.4fr) minmax(0,1fr) minmax(0,.4fr) minmax(0,.4fr)");
    expect(decode(raw)).toContain("0 Came back Nobody yet");
    expect(decode(raw)).toContain("late = should have gone already");
  });
  it("row times", () => {
    const at = (nextAtMs: number | null, column: FollowUpPersonView["column"] = "today") => rowTime(person({ nextAtMs, column }), NOW).words;
    expect(rowTime(person({ nextAtMs: NOW - 2 * 3_600_000 }), NOW)).toEqual({ words: "late", late: true });
    expect(at(NOW - 10 * 60_000)).toBe("now");
    expect(at(NOW + 25 * 60_000)).toBe("25 min");
    expect(at(et(9, 15, 40))).toBe("3:40 PM");
    expect(at(et(10, 10, 30))).toBe("10:30 AM");
    expect(at(et(11, 11))).toBe("Fri");
    expect(at(null)).toBe("after a call");
    expect(at(NOW - 12 * 60_000, "back")).toBe("12 min ago");
  });
  it("with the switches off it says nothing is sent; with nobody it says so", () => {
    expect(text(React.createElement(FollowUpsView, { data: board([person()], { texts: "off", conversations: "off" }) }))).toContain("this is who would be texted. Nothing is sent.");
    expect(text(React.createElement(FollowUpsView, { data: board([]) }))).toContain("Nobody is in follow-ups right now.");
  });
  it("the side panel: why, the plan, Madison's exact next text, and no buttons that change anything", () => {
    const body = "Morning Ivy! Madison again. We still have a few openings this week for your deep cleaning.";
    const html = renderToStaticMarkup(React.createElement(FollowUpPanel, { person: person({ name: "Ivy Test", nextBody: body, steps: [
      { label: "Text 1 · just tried calling", state: "done", atMs: et(8, 10, 7), note: "Sent" },
      { label: "Text 2 · check-in", state: "next", atMs: et(10, 10, 30), note: null },
      { label: "Offer text · $20 off", state: "later", atMs: et(10, 11), note: null },
    ] }), nowMs: NOW, live: false, onClose: () => undefined }));
    const words = decode(html);
    expect(words).toContain("Why they're here");
    expect(words).toContain("Madison sends this, word for word: " + body);
    expect(words).toContain("tomorrow 10:30 AM");
    expect(words).toContain("The never-replied texts switch isn't on, so nothing will be sent.");
    expect(html).toContain('href="/admin/leads?leadId=');
    expect(words).not.toMatch(/Send now|Skip|Pause|Remove/);
  });
  it("went quiet: Maya writes it when it's due (no draft)", () => {
    const words = text(React.createElement(FollowUpPanel, { person: person({ plan: "quiet", steps: [{ label: "Follow-up 1", state: "next", atMs: NOW + 3_600_000, note: null }] }), nowMs: NOW, live: true, onClose: () => undefined }));
    expect(words).toContain("Maya writes this from the conversation when it's due.");
  });
});

describe("Follow-ups card: where it shows", () => {
  it("Command Chat shows it under Maya's replies, in the main chat and in threads", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("{agent && followUpsFromMetadata(metadata) && <FollowUpsCard />}");
    expect(page.match(/<MessageCards id=\{(message|entry)\.id\}/g)).toHaveLength(2); // the feed and threads
    expect(read("client/src/baseboard/FollowUpsCard.tsx")).toMatch(/refetchInterval: onScreen \? FOLLOW_UPS_REFRESH_MS : false/);
  });
  it("Maya's reply carries the card, and splits like the leads card", () => {
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain("if (options.followUps) metadata.followUps = options.followUps;");
    expect(chat.match(/followUps: tools\.followUps\?\.\(\) \?\? null/g)).toHaveLength(2);
    expect(read("server/maya/pageAccess.ts")).toContain('show_follow_ups: "leads",');
  });
});
