// Send it / Don't send on a card (owner, 2026-12-30): the rules, without a database.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { asksCustomer, cardSendBlocked, cardSendFrom, cardSendKeepsOpen, cardSendLabels, type CardSend, type CardSendItem } from "../shared/cardSends";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardSendView, cardSendsByCard, cardSendStatus } from "../client/src/baseboard/CardSends";
import { CARD_SEND_TOOLS, cardSendDefinitions, cardSendItem, withWaitForOk } from "./maya/cardSends";
import { ASK_FIRST_TOOLS, askFirstDefinitions, askFirstTools, cardPermissionNote } from "./maya/followThrough";

const item = (tool: string, more: Partial<CardSendItem> = {}): CardSendItem => ({ tool, input: {}, to: "Dana Reyes", text: "Hello.", contact: "3025550148", ...more });
const send = (more: Partial<CardSend> = {}): CardSend => ({ id: "s1", cardId: 1, state: "waiting", at: 1, only: true, closes: true, items: [item("text_customer")], ...more });

describe("the two buttons", () => {
  it("say what they do", () => {
    expect(cardSendLabels([item("text_customer")])).toEqual({ yes: "Send it", no: "Don't send" });
    expect(cardSendLabels([item("email_customer")])).toEqual({ yes: "Send it", no: "Don't send" });
    expect(cardSendLabels([item("call_person")])).toEqual({ yes: "Call", no: "Don't call" });
    expect(cardSendLabels([item("text_customer"), item("email_customer")])).toEqual({ yes: "Send them", no: "Don't send" });
    expect(cardSendLabels([item("email_customer", { sentAt: 5 }), item("text_customer")]).yes).toBe("Send it");
  });
  it("show only when nothing else on the card is left, and never over an undecided refund", () => {
    const refund = { title: "Decide the refund for Friday", done: false }, answer = { title: "Answer Dana", done: false };
    expect(cardSendBlocked(send(), [answer])).toBeNull();
    expect(cardSendBlocked(send(), [refund, answer])).toBe("First decide: Decide the refund for Friday");
    expect(cardSendBlocked(send({ items: [item("text_customer", { text: "We refunded you $40 today." })] }), [refund])).toBeNull();
    expect(cardSendBlocked(send(), [{ ...refund, done: true }])).toBeNull();
    // Something else still open (owner, 2026-12-30: "there is nothing to click to send the text"): the buttons show, and the click leaves the card open.
    expect(cardSendBlocked(send({ only: false }), [answer])).toBeNull();
    expect(cardSendKeepsOpen(send({ only: false }), [answer])).toBe(true);
    expect(cardSendKeepsOpen(send({ only: false }), [{ ...answer, done: true }])).toBe(false);
    expect(cardSendKeepsOpen(send(), [answer])).toBe(false);
    expect(cardSendKeepsOpen(send({ only: false, closes: false }), [answer])).toBe(false);
    // Asked for after the message was written: looked at first. Asked before: the message covers it.
    const added = (at: number) => ({ id: `added-0123456789-${at}-1`, title: "Send the receipt", done: false });
    expect(cardSendBlocked({ ...send(), at: 5000 }, [answer, added(6000)])).toBe("Something new came in: Send the receipt");
    expect(cardSendBlocked({ ...send(), at: 5000 }, [answer, added(4000)])).toBeNull();
    expect(cardSendBlocked({ ...send(), at: 5000 }, [{ ...added(6000), done: true }])).toBeNull();
    expect(cardSendBlocked(send({ only: false }), [{ ...answer, done: true }])).toBeNull();
    // A click that only sends, and closes nothing, buries nothing.
    expect(cardSendBlocked(send({ closes: false, only: false }), [refund, answer])).toBeNull();
  });
  it("say how it ended", () => {
    const now = Date.parse("2026-12-30T15:00:00-05:00");
    expect(cardSendStatus(send(), true, now)).toBeNull();
    expect(cardSendStatus(send(), false, now)!.text).toBe("Not sent: the card was closed");
    expect(cardSendStatus(send({ state: "sent", by: "Jo Park", answeredAt: now }), false, now)!.text).toBe("Jo Park sent it · 3:00 PM");
    expect(cardSendStatus(send({ state: "not_sent", by: "Jo Park", answeredAt: now, items: [item("call_person")] }), false, now)!.text).toBe("Jo Park chose not to call · 3:00 PM");
    expect(cardSendStatus(send({ state: "sending", answeredAt: now }), true, now)!.text).toBe("Sending…");
    expect(cardSendStatus(send({ state: "sending", answeredAt: now - 600_000 }), true, now)!.tone).toBe("bad");
  });
  it("are read from the teammates' messages; anything unreadable is no message", () => {
    const row = (id: number, metadata: unknown, role = "agent") => ({ id, threadParentId: 1, role, metadata: JSON.stringify(metadata) });
    const view = cardSendsByCard([row(2, { cardSend: send() }), row(3, { cardSend: send() }, "user"), row(4, { cardSend: { state: "odd", items: [] } }), { id: 9, threadParentId: null, role: "system", metadata: JSON.stringify({ boardCard: { doneBy: "Jo" } }) }]);
    expect(view.byCard.get(1)!.map((entry) => entry.messageId)).toEqual([2]);
    expect([...view.closed]).toEqual([9]);
    expect(cardSendFrom("{broken \"cardSend\"")).toBeNull();
  });
});

describe("the card in its thread", () => {
  beforeEach(() => { vi.stubGlobal("React", React); });
  const view = (one: CardSend, steps: Array<{ title: string; done: boolean }> = []) => renderToStaticMarkup(createElement(CardSendView,
    { send: one, open: true, steps, busy: false, error: null, onAnswer: () => {} }));
  it("shows who it goes to on one line, the words, and both buttons", () => {
    const html = view(send({ items: [item("text_customer", { to: "Dana Reyes, +13025550148", text: "See you Friday." })] }));
    expect(html).toContain("Text to <b>Dana Reyes</b><span>(302) 555-0148</span>");
    expect(html).toContain("See you Friday.");
    expect(html).toContain(">Don&#x27;t send</button>");
    expect(html).toContain(">Send it</button>");
    expect(html).toContain("Needs your OK");
  });
  it("keeps the buttons when something else on the card is still open, and says the card stays open", () => {
    const html = view(send({ only: false }), [{ title: "Answer Dana", done: false }]);
    expect(html).toContain(">Send it</button>");
    expect(html).toContain("The card stays open: something else on it is still waiting.");
  });
  it("after the click: who sent it, no buttons", () => {
    const html = view(send({ state: "sent", by: "Jo Park", answeredAt: Date.now() }));
    expect(html).toContain("Jo Park sent it");
    expect(html).not.toContain("<button");
  });
  it("a refund still to decide: no buttons, and why", () => {
    const html = view(send(), [{ title: "Decide the refund for Friday", done: false }]);
    expect(html).toContain("First decide: Decide the refund for Friday");
    expect(html).not.toContain("<button");
  });
});

describe("a question to the customer", () => {
  it("is one they should answer, not a courtesy or a link", () => {
    for (const text of ["Does Thursday work?", "Hi Dana! Would 2 PM be better? Thanks!", "Which door should they use?\nMaids in Black"]) expect(asksCustomer(text)).toBe(true);
    for (const text of ["See you Friday.", "All set. Any questions?", "Anything else?", "Add your card here: https://pay.test/a?b=1 Thanks!"]) expect(asksCustomer(text)).toBe(false);
  });
});

describe("what waits, and what doesn't", () => {
  it("covers every way a card reaches a customer or calls someone; the team is still texted by itself", () => {
    expect([...ASK_FIRST_TOOLS].filter((name) => !CARD_SEND_TOOLS.has(name)).sort()).toEqual(["call_staff", "team_emergency"]);
    for (const name of ["text_team", "get_eta", "change_booking", "group_text"]) expect(CARD_SEND_TOOLS.has(name)).toBe(false);
  });
  it("only an open card's work gets the tools: a reminder on a finished card still can't send or call", async () => {
    const tools = ["text_customer", "call_person", "text_team"].map((name) => withWaitForOk({ name, description: `${name}.`, input_schema: { type: "object" as const, properties: {} } }));
    expect(askFirstDefinitions(tools).map((tool) => tool.name)).toEqual(["text_team"]);
    expect(((await askFirstTools({ definitions: tools, run: async () => ({ output: { sent: true } }) } as never, "low_rating").run("text_customer", {})).output as { error?: string }).error).toMatch(/OK first/);
    const shown = cardSendDefinitions(askFirstDefinitions(tools, null, true));
    expect(shown.map((tool) => tool.name)).toEqual(["text_customer", "call_person", "text_team"]);
    expect(shown[2]).toBe(tools[2]);
    expect(cardPermissionNote(null, ["Jo"], true)).toContain("Send it / Don't send");
    expect(cardPermissionNote(null, ["Jo"])).not.toContain("Send it / Don't send");
  });
  it("refuses what could never go out, before it's on the card", async () => {
    const card = { metadata: "{}" };
    expect(await cardSendItem(null, card, "text_customer", { phone: "12", text: "Hi" }, [])).toBe("That isn't a US phone number.");
    expect(await cardSendItem(null, card, "text_customer", { phone: "3025550148", text: " " }, [])).toBe("The text is empty.");
    expect(await cardSendItem(null, card, "email_customer", { email: "nope", text: "Hi" }, [])).toBe("That isn't an email address.");
    expect(await cardSendItem(null, card, "reply_by_email", { text: "Hi" }, [])).toBe("This card has no email thread.");
    expect(await cardSendItem(null, card, "call_person", { phone: "3025550148", personName: "Dana", about: "x", instructions: "short" }, [])).toMatch(/what to tell them/);
    expect(await cardSendItem(null, card, "text_customer", { phone: "302-555-0148", text: "Hi", wait_for_ok: true }, [])).toMatchObject({ input: { phone: "302-555-0148", text: "Hi" }, contact: "3025550148" });
  });
  it("a click runs no AI", () => {
    for (const file of ["./maya/cardSendsLive.ts", "./cardSendRouter.ts"]) expect(readFileSync(new URL(file, import.meta.url), "utf8")).not.toMatch(/runMayaTurn|client\.create|createSalesAgentClient/);
  });
});
