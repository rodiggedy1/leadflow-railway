// Texts in the boards' top bar: arrival cards, people waiting, the 5-then-Show-all list (owner-approved 2026-12-31;
// first version option C, 2026-12-24). Invented people and 555 numbers only.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ArrivalCard, CARD_STAYS_MS, MAX_CARDS, NewTextsList, SHOWN_FIRST, arrivedTexts, isLate, newTextsLabel, newTextsList, waitingTexts,
} from "../client/src/baseboard/NewTextsButton";
import type { BoardTextConversation } from "../client/src/baseboard/boardTextsModel";
import type { CommandSearchTexts } from "../client/src/baseboard/BoardTexts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const NOW = Date.UTC(2026, 11, 24, 18, 0);
const text = (id: number, name: string, minutesAgo: number, words: string, partial: Partial<BoardTextConversation> = {}): BoardTextConversation => ({
  id, leadName: name, leadPhone: `+1215555${String(id).padStart(4, "0")}`, lastMessageText: words, lastMsgTs: NOW - minutesAgo * 60_000, lastMessageTs: null,
  hasUnanswered: true, aiSummary: null, personType: "customer", ...partial,
});
const conversations = [
  text(1, "Jordan Ellis", 60, "See you Tuesday at 9!", { hasUnanswered: false }),
  text(2, "Nora Fictional", 0, "Can you come Friday instead of Thursday?"),
  text(3, "Casey Lark", 2, "Is the fridge included?"),
  text(4, "Rita & Jo", 6, "Running about 15 min late", { personType: "team", teamName: "Rita & Jo" }),
  text(5, "Dana Reyes", 1, "Thanks so much, it looks amazing", { hasUnanswered: false }),
  text(6, "Robin Vale", 240, "Do you clean on Sundays?"),
  text(7, "Jo Park", 30, "We couldn't connect you yet", { hasUnanswered: false }),
];
const decode = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const texts = (opened: number[] = []): CommandSearchTexts => ({ conversations, onOpen: (c) => opened.push(c.id), portraitFor: () => "/avatars/test.png" });

describe("people waiting for a reply", () => {
  it("counts only texts nobody opened here whose last word is still the customer's (an Instinct or staff reply takes it off)", () => {
    // 1 and 5 were answered; 7's last message is an automated one; 3 was opened already.
    expect(waitingTexts(conversations, [1, 2, 4, 5, 6, 7]).map((c) => c.id)).toEqual([2, 4, 6]);
    expect(waitingTexts(conversations, [])).toEqual([]);
  });

  it("lists people waiting first, then everyone else, each newest first, with nothing left out", () => {
    const { rows, waiting } = newTextsList(conversations, [2, 4, 6, 5]);
    expect(rows.map((c) => c.id)).toEqual([2, 4, 6, 5, 3, 7, 1]);
    expect([...waiting]).toEqual([2, 4, 6]);
    const many = Array.from({ length: 40 }, (_, i) => text(100 + i, `Test ${i}`, i, "hi"));
    expect(newTextsList(many, []).rows).toHaveLength(40);
  });

  it("an arrival is a waiting text newer than the last look", () => {
    const seen = new Map([[2, NOW - 5 * 60_000], [4, NOW - 6 * 60_000], [6, NOW - 240 * 60_000]]);
    expect(arrivedTexts(seen, conversations, [2, 4, 6]).map((c) => c.id)).toEqual([2]);
    expect(arrivedTexts(new Map(), conversations, [3]).map((c) => c.id)).toEqual([3]);
    expect(arrivedTexts(seen, conversations, [5]).map((c) => c.id)).toEqual([]); // answered: no card
  });

  it("someone is late after 15 minutes; the label says waiting", () => {
    expect(isLate(conversations[3]!, NOW)).toBe(false);
    expect(isLate(conversations[5]!, NOW)).toBe(true);
    expect(newTextsLabel(0)).toBe("Texts");
    expect(newTextsLabel(1)).toBe("1 text waiting");
    expect(newTextsLabel(3)).toBe("3 texts waiting");
    expect(newTextsLabel(150)).toBe("99+ texts waiting");
  });
});

describe("the list: 5 first, then Show all right there", () => {
  it("shows the 5 most recent (people waiting first) and a Show all button, never a link to the inbox", () => {
    const html = renderToStaticMarkup(React.createElement(NewTextsList, { texts: texts(), unreadIds: [2, 4, 6], onClose: () => undefined, nowMs: NOW }));
    const words = decode(html);
    expect(SHOWN_FIRST).toBe(5);
    expect((html.match(/class="bb-nt-row[ "]/g) ?? [])).toHaveLength(5);
    expect(words).toContain("3 waiting");
    expect(words).toContain("Show all 7 texts");
    expect(html).toContain('aria-expanded="false"');
    expect(words).toContain("Nora Fictional Can you come Friday instead of Thursday? now");
    expect(words).toContain("Rita & Jo · Team");
    expect(words).not.toContain("Jordan Ellis"); // 7th: only after Show all
    expect(html).toMatch(/<time class="is-late">4 h/);
    expect(html).not.toMatch(/<a |Send|Delete|Mark read|inbox/i);
    const labels = Array.from(html.matchAll(/<button[^>]*aria-label="([^"]+)"/g), (m) => m[1]);
    expect(labels.every((label) => /open texts$/.test(label) || label === "Close texts list")).toBe(true);
  });

  it("no Show all with 5 or fewer, no count when nobody is waiting, and says when there are no texts", () => {
    const few: CommandSearchTexts = { ...texts(), conversations: conversations.slice(0, 4) };
    const html = renderToStaticMarkup(React.createElement(NewTextsList, { texts: few, unreadIds: [], onClose: () => undefined, nowMs: NOW }));
    expect(decode(html)).not.toMatch(/Show all|\d+ waiting/);
    expect(html).not.toContain("is-new");
    expect(decode(renderToStaticMarkup(React.createElement(NewTextsList, { texts: { ...few, conversations: [] }, unreadIds: [], onClose: () => undefined, nowMs: NOW })))).toContain("No texts yet.");
  });

  it("Show all opens the whole list in place, with a scroll", () => {
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).toContain("const shown = all ? rows : rows.slice(0, SHOWN_FIRST);");
    expect(source).toContain('{all ? "Show fewer" : `Show all ${rows.length} texts`}');
    const css = read("client/src/baseboard/new-texts.css");
    expect(css).toContain(".bb-root .bb-nt-rows { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 6px; }");
  });
});

describe("arrival cards", () => {
  it("a card shows who and what they said, with Reply, Later and close only", () => {
    const html = renderToStaticMarkup(React.createElement(ArrivalCard, { texts: texts(), conversation: conversations[1]!, onGone: () => undefined, nowMs: NOW }));
    const words = decode(html);
    expect(words).toContain("Nora Fictional now Can you come Friday instead of Thursday?");
    expect(html.match(/<button/g)).toHaveLength(3);
    expect(words).toMatch(/Reply Later/);
    expect(html).toContain('aria-label="Close the card for Nora Fictional"');
    expect(html).not.toMatch(/Send|Delete|Mark read/);
  });

  it("no list opens by itself any more; a card slides in instead, up to 3, gone after 8 seconds unless the mouse is on it", () => {
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).not.toMatch(/setOpen\(true\)/);
    expect(CARD_STAYS_MS).toBe(8_000);
    expect(MAX_CARDS).toBe(3);
    expect(source).toContain('<InArrivalSlot slot="texts">');
    expect(source).toContain("if (held || leaving) return;");
    expect(source).toContain("onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}");
    expect(source).toContain("onClick={() => { texts.onOpen(conversation); onGone(); }}>Reply</button>");
    expect(source).not.toMatch(/trpc|useMutation|sendSms|fetch\(/);
  });

  it("the button comes alive: faces of people waiting, the count pops on a new text, red when someone is late", () => {
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).toContain('{count ? <i className="bb-nt-faces" aria-hidden="true">{waiting.slice(0, 3).map(');
    expect(source).toContain('<b key={info.arrivals} className={bumped ? "is-bump" : undefined}>');
    expect(source).toContain('${late ? " is-late" : ""}');
    const css = read("client/src/baseboard/new-texts.css");
    expect(css).toContain("@keyframes bb-nt-bump");
    expect(css).toContain(".bb-root .bb-utility-end .bb-nt-button.is-late > b { color: #c2321f; }");
    expect(css).toMatch(/prefers-reduced-motion[\s\S]*\.bb-ntc, \.bb-root \.bb-nt-button > b\.is-bump \{ animation: none; \}/);
  });
});

describe("one arrival column: leads, mentions, texts never pile on each other", () => {
  it("the shell draws one column; leads on top, mentions, then texts", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("<ArrivalStack>");
    expect(shell).toMatch(/<ArrivalStack>[\s\S]*<NewTextsButton[\s\S]*<BoardLeadsRuntime[\s\S]*<MentionAlertLayer \/> : null}\n\s*<\/ArrivalStack>/);
    const stack = read("client/src/baseboard/arrivalStack.tsx");
    expect(stack).toMatch(/bb-arrivals-leads[\s\S]*bb-arrivals-mentions[\s\S]*bb-arrivals-texts/);
    const css = read("client/src/baseboard/arrivals.css");
    expect(css).toContain("max-height: calc(100vh - 60px)");
    expect(css).toContain("overflow-y: auto");
    expect(css).toContain(".bb-root .bb-arrivals .ma-stack { position: static;");
    expect(css).toContain(".bb-root .bb-arrivals .bb-lp-alert { position: static;");
  });

  it("the new-lead card stays until claimed or hidden (no timer), and mentions use the same column", () => {
    const runtime = read("client/src/baseboard/BoardLeadsRuntime.tsx");
    expect(runtime).toContain('<InArrivalSlot slot="leads"><NewLeadAlert ');
    expect(runtime).toContain('Hide for me');
    const alert = runtime.slice(runtime.indexOf("function NewLeadAlert("), runtime.indexOf("export type LeadsSummary"));
    expect(alert).not.toMatch(/setTimeout|setInterval/);
    expect(read("client/src/components/MentionAlerts.tsx")).toContain('<InArrivalSlot slot="mentions">');
  });

  it("several text cards stack as one with the others peeking behind (never a tall tower)", () => {
    const css = read("client/src/baseboard/new-texts.css");
    expect(css).toContain(".bb-root .bb-ntc:nth-child(n+2) > * { display: none; }");
    expect(css).not.toContain(".bb-ntc-stack:hover");
  });

  it("every card in the column has the same look: white, 14px corners, one soft shadow, small buttons", () => {
    const css = read("client/src/baseboard/arrivals.css");
    expect(css).toContain(".bb-root .bb-arrivals .bb-lp-acard, .bb-root .bb-arrivals .ma-card, .bb-root .bb-arrivals .ma-row, .bb-root .bb-arrivals .bb-ntc { border: 0; border-radius: 14px;");
    expect(css).toContain(".bb-root .bb-arrivals .bb-lp-atop { gap: 8px; padding: 10px 12px 0 14px; background: transparent;");
  });

  it("the Leads counter shows how long the oldest unclaimed lead has waited", () => {
    const utility = read("client/src/baseboard/BbUtility.tsx");
    expect(utility).toContain("{waitingSince !== null ? <LeadWaitClock since={waitingSince} /> : null}");
    expect(utility).toContain("className={`bb-leadsbtn-clock is-${clockTone(waited)}`}");
    const runtime = read("client/src/baseboard/BoardLeadsRuntime.tsx");
    expect(runtime).toContain("const waitingSince = ringingLeads.length ? Math.min(...ringingLeads.map(leadReceivedAt)) : null;");
  });
});

describe("wiring kept from before", () => {
  it("is in the boards' top bar and counts arrivals from the existing new-text alert", () => {
    expect(read("client/src/baseboard/BbShell.tsx")).toMatch(/signedIn && searchTexts \? <NewTextsButton texts=\{searchTexts\} \/>/);
    const css = read("client/src/baseboard/baseboard-utility.css");
    expect(css).toMatch(/\.bb-utility-end \.bb-tasksbtn > span, \.bb-root \.bb-utility-end \.bb-nt-button > span \{ display: none; \}/);
    expect(css).toContain(".bb-root .bb-utility-end .bb-utility-group { display: inline-flex; align-items: center; padding: 2px; border-radius: 9px; background: #f1f1ef; }");
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toMatch(/<span className="bb-utility-group">\s*\{signedIn && searchTexts \? <NewTextsButton[\s\S]*?<UtilityLeadsButton[\s\S]*?<UtilityTasksLink[^\n]*\n\s*<\/span>/);
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toMatch(/const smsUnreadIds = useMemo\(\(\) => unreadSmsIds\(smsSeen, smsInbox\)/);
    expect(page).toMatch(/if \(arrived\.some\(\(conversation\) => !\(watching && conversation\.id === openSmsId\)\)\) setSmsArrivals\(\(count\) => count \+ 1\);/);
    expect(page).toMatch(/newTexts: \{ unreadIds: smsUnreadIds, arrivals: smsArrivals \}/);
    // The sound for a new text is unchanged.
    expect(page).toMatch(/if \(isNotifLeader && !notifMuted && arrived\.some\(\(conversation\) => !\(watching && conversation\.id === openSmsId\)\)\) playSound\(\);/);
  });

  it("the list sits under the texts drawer so an open drawer covers it", () => {
    const z = Number(/\.bb-root \.bb-nt \{[^}]*z-index: (\d+)/.exec(read("client/src/baseboard/new-texts.css"))?.[1]);
    const drawer = Number(/\.ccc-live-sms-backdrop\{[^}]*z-index:(\d+)/.exec(read("client/src/pages/command-chat-exact-live.css"))?.[1]);
    expect(z).toBeGreaterThan(0);
    expect(z).toBeLessThan(drawer);
  });
});
