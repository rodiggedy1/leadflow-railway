// Texts in the boards' top bar: arrival cards, people waiting, the latest 10 as cards (owner-approved 2026-12-31, "Build the
// card look"; first version option C, 2026-12-24). Invented people and 555 numbers only.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ArrivalCard, TextCard, MAX_CARDS, textCardWords, NewTextsList, SHOWN_FIRST, SHOWN_MORE, arrivalCards, closeTextCard, loadTextCardsStore, TEXT_CARDS_STORAGE_KEY, isLate, isThumbtackNotice, newTextsLabel, newTextsList, waitingTexts,
} from "../client/src/baseboard/NewTextsButton";
import type { BoardTextConversation } from "../client/src/baseboard/boardTextsModel";
import { lastExchange } from "../client/src/baseboard/textCardHistory";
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
/** A customer text at that time (the list says when the customer last texted, even if a reply came after). */
const incoming = (c: BoardTextConversation): BoardTextConversation => ({ ...c, lastCustomerMessageTs: c.lastMsgTs });
const fresh = (since = NOW - 24 * 60 * 60_000) => loadTextCardsStore(JSON.stringify({ since, closed: {} }), NOW);
const texts = (opened: number[] = []): CommandSearchTexts => ({ conversations, onOpen: (c) => opened.push(c.id), portraitFor: () => "/avatars/test.png" });

describe("people waiting for a reply", () => {
  it("counts only texts nobody opened here whose last word is still the customer's (an Instinct or staff reply takes it off)", () => {
    // 1 and 5 were answered; 7's last message is an automated one; 3 was opened already.
    expect(waitingTexts(conversations, [1, 2, 4, 5, 6, 7]).map((c) => c.id)).toEqual([2, 4, 6]);
    expect(waitingTexts(conversations, [])).toEqual([]);
  });

  it("Thumbtack's automatic notice is not someone waiting (no count, no face, no card) and is left out of the texts box", () => {
    const notice = text(20, "Casey Lark", 3, "We couldn’t connect you yet. To contact this customer, accept the lead on Thumbtack.");
    const real = text(21, "Dana Reyes", 4, "We couldn't connect you yet. Also can you come Friday?");
    expect(isThumbtackNotice("  we couldn't connect you yet.\nTo contact this customer,  accept the lead on Thumbtack.  ")).toBe(true);
    expect(isThumbtackNotice("We couldn't connect you yet.")).toBe(false);
    expect(waitingTexts([notice, real], [20, 21]).map((c) => c.id)).toEqual([21]);
    expect(arrivalCards([incoming(notice)], [20], fresh())).toEqual([]);
    // Owner, 2027-01-01: "just most recent excluding the thumbtack" notice.
    expect(newTextsList([notice, real], [20, 21]).rows.map((c) => c.id)).toEqual([21]);
    // Same sentence as the server's rule.
    expect(read("server/leads/conversationThread.ts")).toContain(`=== "we couldn't connect you yet. to contact this customer, accept the lead on thumbtack.";`);
  });

  it("lists the most recent texts, newest first (no waiting-first order), with nothing left out", () => {
    const { rows, waiting } = newTextsList(conversations, [2, 4, 6, 5]);
    expect(rows.map((c) => c.id)).toEqual([2, 5, 3, 4, 7, 1, 6]);
    expect([...waiting]).toEqual([2, 4, 6]);
    const many = Array.from({ length: 40 }, (_, i) => text(100 + i, `Test ${i}`, i, "hi"));
    expect(newTextsList(many, []).rows).toHaveLength(40);
  });

  it("a card is a text not opened on this computer, newest first, the 3 newest (owner-approved 2027-01-01, \"Every page\")", () => {
    const all = conversations.map(incoming);
    // 7's last message is Thumbtack-like but not the exact notice, so it counts; opened ones (not in the list) never do.
    expect(arrivalCards(all, [2, 3, 4, 6], fresh()).map((c) => c.id)).toEqual([2, 3, 4]);
    expect(arrivalCards(all, [6], fresh()).map((c) => c.id)).toEqual([6]);
    expect(arrivalCards(all, [], fresh())).toEqual([]); // already opened here: no card
    expect(MAX_CARDS).toBe(3);
  });

  it("the cards are worked out from the texts, so a page change or a refresh shows the same cards", () => {
    const all = conversations.map(incoming);
    const store = fresh();
    const before = arrivalCards(all, [2, 3, 4, 6], store).map((c) => c.id);
    // What a new page (or a refreshed browser) reads back from this browser's storage.
    const reloaded = loadTextCardsStore(JSON.stringify(store), NOW + 60 * 60_000);
    expect(arrivalCards(all, [2, 3, 4, 6], reloaded).map((c) => c.id)).toEqual(before);
    // Nothing from before this computer's first look pops up.
    expect(arrivalCards(all, [2, 3, 4, 6], loadTextCardsStore(null, NOW - 60_000)).map((c) => c.id)).toEqual([2]);
    expect(loadTextCardsStore("not json", NOW)).toEqual({ since: NOW, closed: {} });
  });

  it("the X keeps a card closed until the same person texts again; closing one lets the next unopened text in", () => {
    const all = conversations.map(incoming);
    const closed = closeTextCard(fresh(), all[1]!); // Nora
    expect(arrivalCards(all, [2, 3, 4, 6], closed).map((c) => c.id)).toEqual([3, 4, 6]);
    expect(closeTextCard(closed, all[1]!)).toBe(closed); // closing twice changes nothing
    const again = all.map((c) => c.id === 2 ? { ...c, lastMsgTs: NOW + 60_000, lastCustomerMessageTs: NOW + 60_000 } : c);
    expect(arrivalCards(again, [2, 3, 4, 6], closed).map((c) => c.id)).toEqual([2, 3, 4]);
    // A reply (Instinct or staff) after the customer's text doesn't bring a closed card back: only the customer's time counts.
    const replied = all.map((c) => c.id === 2 ? { ...c, lastMsgTs: NOW + 60_000, hasUnanswered: false } : c);
    expect(arrivalCards(replied, [2, 3, 4, 6], closed).map((c) => c.id)).toEqual([3, 4, 6]);
  });

  it("a text Instinct answered before the list refreshed still pops up as a card (regression, 2027-01-01)", () => {
    // Dana texted, Instinct replied within seconds, so her conversation is no longer waiting when the page looks.
    expect(waitingTexts(conversations, [5])).toEqual([]);
    const all = conversations.map(incoming);
    expect(arrivalCards(all, [5], fresh()).map((c) => c.id)).toEqual([5]);
    // Newest first, answered or not.
    expect(arrivalCards(all, [2, 3, 5], fresh()).map((c) => c.id)).toEqual([2, 5, 3]);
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

describe("the Texts button opens the texts box again (owner, 2027-01-01: \"bring back the sms box\")", () => {
  const list = (props: Partial<React.ComponentProps<typeof NewTextsList>> = {}) =>
    renderToStaticMarkup(React.createElement(NewTextsList, { texts: texts(), unreadIds: [2, 4, 6], onClose: () => undefined, nowMs: NOW, ...props }));

  it("shows the 5 most recent texts as rows, newest first, with no waiting heading", () => {
    const html = list();
    const words = decode(html);
    expect(SHOWN_FIRST).toBe(5);
    expect(SHOWN_MORE).toBe(10);
    expect((html.match(/class="bb-nt-row"/g) ?? [])).toHaveLength(5);
    expect(words).toMatch(/Nora Fictional[\s\S]*Dana Reyes[\s\S]*Casey Lark[\s\S]*Rita & Jo · Team[\s\S]*Jo Park/);
    expect(words).toContain("Nora Fictional Can you come Friday instead of Thursday? now");
    expect(words).toContain("Show more");
    expect(words).not.toMatch(/Waiting for a reply|waiting|Latest/);
    expect(html).not.toMatch(/bb-acard|<a |Send|Delete|Mark read/);
  });

  it("leaves out Thumbtack's automatic notice", () => {
    const notice = text(30, "Casey Lark", 1, "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.");
    const html = list({ texts: { ...texts(), conversations: [notice, conversations[1]!] }, unreadIds: [30, 2] });
    expect((html.match(/class="bb-nt-row"/g) ?? [])).toHaveLength(1);
    expect(decode(html)).not.toContain("Thumbtack");
  });

  it("the time is red when someone has waited over 15 minutes", () => {
    const html = list({ texts: { ...texts(), conversations: [conversations[5]!, conversations[0]!] }, unreadIds: [6] });
    expect(html).toMatch(/<time class="is-late">4 h/);
    expect((html.match(/is-late/g) ?? [])).toHaveLength(1);
  });

  it("says when there are no texts", () => {
    expect(decode(list({ texts: { ...texts(), conversations: [] } }))).toContain("No texts yet.");
  });

  it("opens only on a click (the cards already pop up), and picking a person opens the reply drawer and closes the box", () => {
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).toContain("{open ? <NewTextsList texts={texts} unreadIds={info.unreadIds} onClose={onClose} nowMs={nowMs} /> : null}");
    expect(source).toContain("onClick={() => { texts.onOpen(conversation); onClose(); }}");
    expect(source).not.toMatch(/onToggle\(\)|setOpen\(true\)/);
    const css = read("client/src/baseboard/new-texts.css");
    expect(css).toContain(".bb-root .bb-nt.is-open { z-index: 91; }");
    expect(css).toContain(".bb-root .bb-nt-list { position: absolute; top: 38px; right: 0;");
  });
});

describe("arrival cards", () => {
  const card = (conversation: BoardTextConversation, opened: number[] = [], gone: string[] = []) =>
    renderToStaticMarkup(React.createElement(ArrivalCard, { texts: texts(opened), conversation, onGone: () => gone.push("gone"), nowMs: NOW }));

  it("looks like a text message: green messages line with the time, the person, their words and a waiting dot (owner, 2027-01-01)", () => {
    const html = card(conversations[1]!);
    const words = decode(html);
    expect(words).toContain("Text message now Nora Fictional Can you come Friday instead of Thursday?");
    expect(html).toContain('class="bb-sms-ic"');
    expect(html).toContain('class="bb-sms-dot" title="Waiting for a reply"');
    expect(html).toContain('<img class="bb-sms-face" src="/avatars/test.png" alt=""/>');
    // Team texts say so on the top line.
    expect(decode(card(conversations[3]!))).toContain("Team text 6 min Rita & Jo Running about 15 min late");
  });

  it("no Reply or Open buttons: the whole card opens the reply drawer, plus the close X", () => {
    const html = card(conversations[1]!);
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Open the texts with Nora Fictional, waiting for a reply"');
    expect(html).toContain('aria-label="Close the card for Nora Fictional"');
    expect(decode(html)).not.toMatch(/Reply|Open |Less|Send|Delete|Mark read/);
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).toContain("const open = () => { texts.onOpen(conversation); onOpened?.(); };");
    expect(source).toContain('onClick={(event) => { if (!(event.target as Element).closest("button, a")) open(); }}>');
    expect(source).toContain("onOpened: onGone, onClose: leave };");
  });

  it("once someone replied: no waiting dot, what it is about (if there is a summary) and the reply under it", () => {
    const answered = text(40, "Dana Reyes", 1, "We'll be there at 9!", { hasUnanswered: false, aiSummary: "Asked to move Friday's cleaning" });
    expect(textCardWords(answered)).toEqual({ message: "Asked to move Friday's cleaning", reply: "We'll be there at 9!", replier: null });
    const html = card(answered);
    expect(html).not.toContain("bb-sms-dot");
    expect(decode(html)).toContain("Dana Reyes Asked to move Friday's cleaning Replied · We'll be there at 9!");
    // No summary: just the reply. Nothing at all: the usual preview text.
    expect(textCardWords({ ...answered, aiSummary: null })).toEqual({ message: null, reply: "We'll be there at 9!", replier: null });
    expect(textCardWords({ ...answered, aiSummary: null, lastMessageText: null })).toEqual({ message: null, reply: "No message preview available.", replier: null });
    expect(textCardWords(conversations[1]!)).toEqual({ message: "Can you come Friday instead of Thursday?", reply: null, replier: null });
  });

  it("once someone replied: the customer's last text, then the reply and who sent it in smaller text (owner, 2027-01-01)", () => {
    const history = JSON.stringify([
      { role: "user", content: "Hi, are you open Saturday?", ts: 1 },
      { role: "assistant", content: "Yes we are!", ts: 2, senderName: "Instinct" },
      { role: "user", content: "Do I need to leave out any supplies for Friday, or does the team bring everything?", ts: 3 },
      { role: "note", content: "Staff note, not a reply", ts: 4, senderName: "Jo" },
      { role: "assistant", content: "The team brings everything, nothing needed on your end.", ts: 5, senderName: "Instinct" },
    ]);
    const exchange = lastExchange(history);
    expect(exchange).toEqual({
      customer: "Do I need to leave out any supplies for Friday, or does the team bring everything?",
      reply: "The team brings everything, nothing needed on your end.", replier: "Instinct",
    });
    const answered = text(41, "Nora Fictional", 1, "The team brings everything, nothing needed on your end.", { hasUnanswered: false, aiSummary: "Asked about supplies" });
    expect(textCardWords(answered, exchange)).toEqual({ message: exchange!.customer, reply: exchange!.reply, replier: "Instinct" });
    const html = renderToStaticMarkup(React.createElement(TextCard, { texts: texts([]), conversation: answered, nowMs: NOW, exchange }));
    expect(decode(html)).toContain("Nora Fictional Do I need to leave out any supplies for Friday, or does the team bring everything? Instinct replied · The team brings everything, nothing needed on your end.");
    expect(html).toContain('class="bb-sms-rep is-exchange"');
    // A person who replied is named; a reply with no sender is Instinct's.
    expect(lastExchange(JSON.stringify([{ role: "user", content: "Thanks!" }, { role: "assistant", content: "Anytime", senderName: "Jo" }]))!.replier).toBe("Jo");
    expect(lastExchange([{ role: "user", content: "Thanks!" }, { role: "assistant", content: "Anytime" }])!.replier).toBe("Instinct");
    // No reply after their last text, no customer text, or unreadable history: the card shows what it did before.
    expect(lastExchange(JSON.stringify([{ role: "assistant", content: "Hi" }, { role: "user", content: "Still there?" }]))).toEqual({ customer: "Still there?", reply: null, replier: null });
    expect(textCardWords(answered, { customer: "Still there?", reply: null, replier: null })).toEqual({ message: "Asked about supplies", reply: answered.lastMessageText, replier: null });
    expect(lastExchange(JSON.stringify([{ role: "assistant", content: "Hi" }]))).toBeNull();
    expect(lastExchange("not json")).toBeNull();
    expect(textCardWords(answered, null).replier).toBeNull();
    // A waiting text keeps its own words and never needs the history.
    expect(textCardWords(conversations[1]!, exchange)).toEqual({ message: "Can you come Friday instead of Thursday?", reply: null, replier: null });
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).toContain("const withHistory = Boolean(useContext(QueryClientContext)) && !conversation.hasUnanswered;");
    expect(read("client/src/baseboard/textCardHistory.ts")).toContain("trpc.leads.getCsConversation.useQuery({ sessionId }");
  });

  it("keeps the other cards' slide-in and the tuck into the button; the X and arrow show on hover", () => {
    const html = card(conversations[1]!);
    expect(html).toMatch(/<article class="bb-acard is-text bb-sms" style="--bb-i:0"/);
    const cards = read("client/src/baseboard/cards.css");
    expect(cards).toContain("animation: bb-acard-in .34s cubic-bezier(.2, .9, .3, 1.15) both;");
    const css = read("client/src/baseboard/new-texts.css");
    expect(css).toContain(".bb-root .bb-ntc-stack > .bb-acard.is-leaving { pointer-events: none; animation: bb-ntc-out");
    expect(css).not.toMatch(/\.bb-sms[^{]*\{[^}]*animation/);
    expect(css).toContain(".bb-root .bb-sms:hover .bb-sms-x, .bb-root .bb-sms-x:focus-visible { opacity: 1; }");
    expect(css).toContain("@media (hover: none) { .bb-root .bb-sms-x, .bb-root .bb-sms-go { opacity: 1; transform: none; } }");
    expect(css).toContain(".bb-root .bb-sms-msg { display: -webkit-box;");
    expect(css).toContain("-webkit-line-clamp: 3; }");
  });

  it("no list opens by itself any more; a card slides in instead, and the 3 newest stay until closed or opened (no timer)", () => {
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).not.toMatch(/setOpen\(true\)/);
    expect(MAX_CARDS).toBe(3);
    expect(source).toContain('<InArrivalSlot slot="texts">');
    // Owner, 2027-01-01: "don't disappear the sms keep at least 3": no tuck-away timer on the arrival card.
    const arrival = source.slice(source.indexOf("export function ArrivalCard("), source.indexOf("export function NewTextsList("));
    expect(arrival).not.toMatch(/setTimeout\(leave|CARD_STAYS_MS/);
    expect(source).not.toContain("CARD_STAYS_MS");
    expect(source).toContain(".slice(0, MAX_CARDS);");
    // No card list kept in memory any more (it was lost on a page change or refresh).
    expect(source).not.toMatch(/useState<Card\[\]>|setCards|arrivedTexts/);
    expect(source).not.toMatch(/trpc|useMutation|sendSms|fetch\(/);
    const card = read("client/src/baseboard/cardLook.tsx");
    expect(card).toContain("onMouseEnter={onHold ? () => onHold(true) : undefined} onMouseLeave={onHold ? () => onHold(false) : undefined}");
  });

  it("the button comes alive: faces of people waiting, the count pops on a new text, red when someone is late", () => {
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).toContain('{count ? <i className="bb-nt-faces" aria-hidden="true">{waiting.slice(0, 3).map(');
    expect(source).toContain('<b key={info.arrivals} className={bumped ? "is-bump" : undefined}>');
    expect(source).toContain('${late ? " is-late" : ""}');
    const css = read("client/src/baseboard/new-texts.css");
    expect(css).toContain("@keyframes bb-nt-bump");
    expect(css).toContain(".bb-root .bb-utility-end .bb-nt-button.is-late > b { color: #c2321f; }");
    expect(css).toMatch(/prefers-reduced-motion[\s\S]*\.bb-nt-button > b\.is-bump \{ animation: none; \}/);
  });
});

describe("one arrival column: leads, mentions, texts never pile on each other", () => {
  it("the shell draws one column; leads on top, mentions, then texts", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("<ArrivalStack>");
    expect(shell).toMatch(/<ArrivalStack>[\s\S]*<NewTextsButton[\s\S]*<BoardLeadsRuntime[\s\S]*<MentionAlertLayer \/> : null}\n\s*<\/ArrivalStack>/);
    const stack = read("client/src/baseboard/arrivalStack.tsx");
    expect(stack).toMatch(/bb-arrivals-leads[\s\S]*bb-arrivals-mentions[\s\S]*bb-arrivals-texts[\s\S]*bb-arrivals-list/);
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

  it("the 3 newest text cards show in full, one under another (none hidden behind the first)", () => {
    const css = read("client/src/baseboard/new-texts.css");
    expect(css).toContain(".bb-root .bb-ntc-stack { display: grid; gap: 10px; }");
    expect(css).not.toMatch(/bb-ntc-stack > \.bb-acard:nth-child\(n\+2\) > \* \{ visibility: hidden/);
    expect(css).not.toContain("grid-area: 1 / 1");
  });

  it("every card in the column has the same look: white, 14px corners, one soft shadow, small buttons", () => {
    const css = read("client/src/baseboard/arrivals.css");
    expect(css).toContain(".bb-root .bb-arrivals .bb-lp-acard, .bb-root .bb-arrivals .ma-card, .bb-root .bb-arrivals .ma-row { border: 0; border-radius: 14px;");
    // Text and lead cards use the one card look (owner-approved 2026-12-31, "Build the card look").
    const cards = read("client/src/baseboard/cards.css");
    expect(cards).toContain(".bb-root .bb-acard { position: relative; display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: 14px; padding: 16px 18px 16px 16px; border-radius: 20px;");
    expect(cards).toContain(".bb-root .bb-acard.is-lead { box-shadow: 0 8px 24px rgba(20, 28, 40, .10), 0 0 0 2px #3f8f4a; }");
    expect(cards).toContain(".bb-root .bb-acard-btns button.is-primary { background: #2d5be3; color: #ffffff; }");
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
    expect(read("client/src/baseboard/BbShell.tsx")).toContain('signedIn && searchTexts ? <NewTextsButton texts={searchTexts} listOpen={cardList === "texts"} onToggleList={() => toggleCardList("texts")} onCloseList={closeCardList} />');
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
    // The latest-10 list is in the arrival column, also under the drawer.
    const column = Number(/\.bb-root \.bb-arrivals \{[^}]*z-index: (\d+)/.exec(read("client/src/baseboard/arrivals.css"))?.[1]);
    expect(column).toBeGreaterThan(0);
    expect(column).toBeLessThan(drawer);
  });
});

describe("text cards on every page (owner-approved 2027-01-01, \"Every page\")", () => {
  it("the shell draws the cards on every page: from the board's list on a board, from the same list loaded elsewhere", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("{signedIn && searchTexts?.newTexts ? <TextArrivalCards texts={searchTexts} unreadIds={searchTexts.newTexts.unreadIds} />");
    expect(shell).toContain(": signedIn && queryClient ? <PageTextCards /> : null}");
    // The button no longer keeps its own cards.
    const button = read("client/src/baseboard/NewTextsButton.tsx");
    const inner = button.slice(button.indexOf("function NewTexts("), button.indexOf("/** The text part of the card"));
    expect(inner).not.toContain("ArrivalCard");
  });

  it("off the boards: same text list and refresh as the boards, the boards' opened mark read only, a click opens the text on the Command board", () => {
    const page = read("client/src/baseboard/PageTextCards.tsx");
    expect(page).toContain("trpc.commandCenter.listCommandChatInbox.useQuery(undefined, { ...QUIET, staleTime: 30_000, refetchInterval: 15_000 })");
    expect(page).toContain("unreadSmsIds(seen, rows)");
    expect(page).toContain("onOpen: (conversation) => navigate(openTextHref(conversation)),");
    expect(page).not.toMatch(/setItem|useMutation|sendSms|fetch\(/);
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toMatch(/trpc\.commandCenter\.listCommandChatInbox\.useQuery\(\s*undefined,\s*\{ enabled: isAuthenticated, staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 15_000/);
  });

  it("closed cards are kept in this browser and followed across open tabs; opening a card closes it too", () => {
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(TEXT_CARDS_STORAGE_KEY).toBe("leadflow.baseboard.textCards.v1");
    expect(source).toContain("window.localStorage.setItem(TEXT_CARDS_STORAGE_KEY, JSON.stringify(store));");
    expect(source).toContain('if (event.key === TEXT_CARDS_STORAGE_KEY) setStore(loadTextCardsStore(event.newValue, Date.now()));');
    expect(source).toContain("onGone={() => close(conversation)}");
    expect(source).toContain("onOpened: onGone, onClose: leave };");
  });

  it("a card already shown does not slide in again when the page changes", () => {
    const conversation = incoming(conversations[1]!);
    const html = renderToStaticMarkup(React.createElement(ArrivalCard, { texts: texts(), conversation, onGone: () => undefined, nowMs: NOW, cardKey: "2-1" }));
    expect(html).toMatch(/<article class="bb-acard is-text bb-sms" /); // first time: the usual slide-in
    const source = read("client/src/baseboard/NewTextsButton.tsx");
    expect(source).toContain("const [settled] = useState(() => cardKey !== undefined && shownCards.has(cardKey));");
    expect(source).toContain("useEffect(() => { if (cardKey !== undefined) shownCards.add(cardKey); }, [cardKey]);");
    expect(read("client/src/baseboard/new-texts.css")).toContain(".bb-root .bb-ntc-stack > .bb-acard.is-settled:not(.is-leaving) { animation: none; }");
  });
});
