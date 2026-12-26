// New texts in the boards' top bar (owner-approved 2026-12-24, option C). Invented people and 555 numbers only.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EARLIER_LIMIT, NewTextsList, newTextsLabel, newTextsList } from "../client/src/baseboard/NewTextsButton";
import type { BoardTextConversation } from "../client/src/baseboard/boardTextsModel";
import type { CommandSearchTexts } from "../client/src/baseboard/BoardTexts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const NOW = Date.UTC(2026, 11, 24, 18, 0);
const text = (id: number, name: string, minutesAgo: number, words: string, partial: Partial<BoardTextConversation> = {}): BoardTextConversation => ({
  id, leadName: name, leadPhone: `+1215555${String(id).padStart(4, "0")}`, lastMessageText: words, lastMsgTs: NOW - minutesAgo * 60_000, lastMessageTs: null,
  hasUnanswered: true, aiSummary: null, personType: "customer", ...partial,
});
const conversations = [
  text(1, "Jordan Sample", 60, "See you Tuesday at 9!", { hasUnanswered: false }),
  text(2, "Nova Test", 0, "Can you come Friday instead of Thursday?"),
  text(3, "Pat Sample", 2, "Is the fridge included?"),
  text(4, "Riley Demo", 6, "Running about 15 min late", { personType: "team", teamName: "Riley Demo" }),
  text(5, "Sam Example", 1, "Thanks, see you then", { hasUnanswered: false }),
  text(6, "Lee Example", 240, "Do you clean on Sundays?"),
];
const decode = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("new texts list", () => {
  it("is one list with the newest text at the top, new and opened mixed by time (owner, 2026-12-25)", () => {
    const { rows, newCount } = newTextsList(conversations, [4, 3, 2, 6]);
    expect(rows.map((c) => c.id)).toEqual([2, 5, 3, 4, 1, 6]);
    expect(newCount).toBe(4);
    const many = Array.from({ length: 20 }, (_, i) => text(100 + i, `Test ${i}`, i, "hi"));
    expect(newTextsList(many, []).rows).toHaveLength(EARLIER_LIMIT);
    expect(newTextsList(many, many.map((c) => c.id)).rows).toHaveLength(20);
  });

  it("labels the button", () => {
    expect(newTextsLabel(0)).toBe("Texts");
    expect(newTextsLabel(1)).toBe("1 new text");
    expect(newTextsLabel(3)).toBe("3 new texts");
    expect(newTextsLabel(150)).toBe("99+ new texts");
  });

  it("shows each person, their words, how long ago, and only open/close buttons", () => {
    const opened: number[] = [];
    const texts: CommandSearchTexts = { conversations, onOpen: (c) => opened.push(c.id), portraitFor: () => "/avatars/test.png" };
    const html = renderToStaticMarkup(React.createElement(NewTextsList, { texts, unreadIds: [2, 3, 4, 6], onClose: () => undefined, nowMs: NOW }));
    const words = decode(html);
    expect(words).toContain("4 new");
    expect(words).toContain("Nova Test Can you come Friday instead of Thursday? now");
    expect(words).toContain("Pat Sample Is the fridge included? 2 min");
    expect(words).toContain("Riley Demo · Team");
    expect(words).not.toContain("Earlier");
    const order = ["Nova Test", "Sam Example", "Pat Sample", "Riley Demo", "Jordan Sample", "Lee Example"].map((name) => words.indexOf(name));
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!))).toBe(true);
    expect((html.match(/class="bb-nt-row is-new"/g) ?? [])).toHaveLength(4);
    const labels = Array.from(html.matchAll(/<button[^>]*aria-label="([^"]+)"/g), (m) => m[1]);
    expect(labels.every((label) => /open texts$/.test(label) || label === "Close texts list")).toBe(true);
    expect(html).not.toMatch(/Send|Delete|Mark read/);
  });

  it("shows no count and no dots when nothing is new, and says when there are no texts", () => {
    const texts: CommandSearchTexts = { conversations, onOpen: () => undefined, portraitFor: () => "" };
    const html = renderToStaticMarkup(React.createElement(NewTextsList, { texts, unreadIds: [], onClose: () => undefined, nowMs: NOW }));
    expect(decode(html)).not.toMatch(/\d+ new/);
    expect(html).not.toContain("is-new");
    expect(decode(renderToStaticMarkup(React.createElement(NewTextsList, { texts: { ...texts, conversations: [] }, unreadIds: [], onClose: () => undefined, nowMs: NOW })))).toContain("No texts yet.");
  });
});

describe("new texts wiring", () => {
  it("opens by itself on a new text, stays open after picking a person, closes only with the button or ✕", () => {
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).toMatch(/if \(info\.arrivals > seenArrivals\.current\) setOpen\(true\)/);
    expect(source).toMatch(/onClick=\{\(\) => texts\.onOpen\(conversation\)\}/);
    expect(source.match(/setOpen\(false\)/g) ?? []).toHaveLength(1);
    expect(source).not.toMatch(/keydown|mousedown|pointerdown|blur/i);
    expect(source).not.toMatch(/trpc|useMutation|sendSms|fetch\(/);
  });

  it("is in the boards' top bar and counts arrivals from the existing new-text alert", () => {
    expect(read("client/src/baseboard/BbShell.tsx")).toMatch(/signedIn && searchTexts \? <NewTextsButton texts=\{searchTexts\} \/>/);
    // Quiet top bar (owner, 2026-12-26): always the icon, the count beside it, a blue dot only while there are new texts.
    const button = read("client/src/baseboard/NewTextsButton.tsx");
    expect(button).toContain('<MessageSquareText aria-hidden="true" />{count ? <i className="bb-nt-dot" aria-hidden="true" /> : null}');
    expect(button).toContain('{count ? <b>{count > 99 ? "99+" : count}</b> : null}');
    const css = read("client/src/baseboard/baseboard-utility.css");
    expect(css).toContain("@media (min-width: 721px)");
    expect(css).toMatch(/\.bb-utility-end \.bb-tasksbtn > span, \.bb-root \.bb-utility-end \.bb-nt-button > span \{ display: none; \}/);
    // Idea D (owner, 2026-12-26): Texts, Leads and Tasks in one soft grouped control.
    expect(css).toContain(".bb-root .bb-utility-end .bb-utility-group { display: inline-flex; align-items: center; padding: 2px; border-radius: 9px; background: #f1f1ef; }");
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toMatch(/<span className="bb-utility-group">\s*\{signedIn && searchTexts \? <NewTextsButton[\s\S]*?<UtilityLeadsButton[\s\S]*?<UtilityTasksLink[^\n]*\n\s*<\/span>/);
    expect(css).toMatch(/border: 0; border-radius: 8px; background: transparent; box-shadow: none;/);
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toMatch(/const smsUnreadIds = useMemo\(\(\) => unreadSmsIds\(smsSeen, smsInbox\)/);
    expect(page).toMatch(/if \(arrived\.some\(\(conversation\) => !\(watching && conversation\.id === openSmsId\)\)\) setSmsArrivals\(\(count\) => count \+ 1\);/);
    expect(page).toMatch(/newTexts: \{ unreadIds: smsUnreadIds, arrivals: smsArrivals \}/);
    // The sound for a new text is unchanged.
    expect(page).toMatch(/if \(isNotifLeader && !notifMuted && arrived\.some\(\(conversation\) => !\(watching && conversation\.id === openSmsId\)\)\) playSound\(\);/);
  });

  it("sits under the texts drawer so an open drawer covers it", () => {
    const z = Number(/\.bb-root \.bb-nt \{[^}]*z-index: (\d+)/.exec(read("client/src/baseboard/new-texts.css"))?.[1]);
    const drawer = Number(/\.ccc-live-sms-backdrop\{[^}]*z-index:(\d+)/.exec(read("client/src/pages/command-chat-exact-live.css"))?.[1]);
    expect(z).toBeGreaterThan(0);
    expect(z).toBeLessThan(drawer);
  });
});
