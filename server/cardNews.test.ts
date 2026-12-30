// What counts as news on a card, and the brakes on looking again (owner-approved 2026-12-30). Offline; invented data.
import { describe, expect, it } from "vitest";
import { addedStepNews, aiWindows, callIsMinor, calledWithoutNews, customerNews, lookIsDue, onlyFromAi, textIsMinor, type CardThreadRow } from "./maya/cardNews";
import type { ThreadMessage } from "./leads/conversationThread";

const MIN = 60_000, NOW = 1_000_000 * MIN;
const them = (text: string, atMs: number): ThreadMessage => ({ from: "customer", atMs, text, id: null });
const us = (text: string, atMs: number): ThreadMessage => ({ from: "us", atMs, text, id: null });
const aiRow = (over: Partial<CardThreadRow> & { meta?: Record<string, unknown> }): CardThreadRow => ({ id: 1, cardId: 9, authorName: "Maya", authorRole: "agent", body: "x", at: NOW, ...over, metadata: JSON.stringify(over.meta ?? {}) });

describe("the hard brakes", () => {
  const ai = (minutes: number) => ({ at: NOW - minutes * MIN, text: "", from: "ai" as const });
  it("only an AI's own work: twice in a row, then never until someone else does something", () => {
    expect(lookIsDue([ai(5)], NOW, { looks: [], chain: 0 })).toBe(true);
    expect(lookIsDue([ai(5)], NOW, { looks: [], chain: 1 })).toBe(true);
    expect(lookIsDue([ai(5)], NOW, { looks: [], chain: 2 })).toBe(false);
    expect(lookIsDue([ai(5)], NOW + 30 * 24 * 60 * MIN, { looks: [], chain: 2 })).toBe(false);
    expect(lookIsDue([ai(9), { at: NOW - 5 * MIN, text: "Yes" }], NOW, { looks: [], chain: 2 })).toBe(true);
    expect(onlyFromAi([ai(5), { at: NOW, text: "", minor: true }])).toBe(true);
  });
  it("five looks in a day: an hour apart after that, except when a coworker writes on the card", () => {
    const looks = [600, 400, 200, 60, 20].map((minutes) => NOW - minutes * MIN), text = { at: NOW - 5 * MIN, text: "" };
    expect(lookIsDue([text], NOW, { looks, chain: 0 })).toBe(false);
    expect(lookIsDue([text], NOW + 41 * MIN, { looks, chain: 0 })).toBe(true);
    expect(lookIsDue([{ ...text, from: "person" }], NOW, { looks, chain: 0 })).toBe(true);
    expect(lookIsDue([text], NOW, { looks: looks.slice(1), chain: 0 })).toBe(true);
  });
  it("what is minor never wakes anyone by itself", () => {
    expect(lookIsDue([{ at: NOW - 20 * MIN, text: "", minor: true }], NOW)).toBe(false);
  });
});

describe("customer texts", () => {
  const auto = "Thanks for your message! I'm away and will answer on Monday.";
  it("the same automatic reply counts once; a real answer always counts", () => {
    const list = [us("Is Friday ok?", 0), them(auto, 5_000), us("Just checking about Friday?", 60 * MIN), them(auto, 60 * MIN + 5_000), us("Hello?", 90 * MIN), them("Yes", 90 * MIN + 10_000)];
    expect(customerNews(list).map((event) => Boolean(event.minor))).toEqual([false, true, false]);
    // The same words an hour after our text, or a short answer given before, are the customer's own.
    expect(textIsMinor(them(auto, 10 * 60 * MIN), list)).toBe(false);
    expect(textIsMinor(them("Yes", 200 * MIN + 10_000), [...list, us("Is 9 AM ok?", 200 * MIN)])).toBe(false);
  });
  it("a text we answered is marked, unless it may settle something", () => {
    const flags = (text: string) => customerNews([them(text, 0), us("Sure, the team arrives between 9 and 10.", 60_000)])[0]!.answered;
    expect(flags("What time does the team come on Friday?")).toBe(true);
    for (const text of ["Never mind", "I already got it, thanks!", "You can cancel that", "yes", "Where is my refund?", "Still waiting on this"]) expect(flags(text), text).toBeUndefined();
    expect(customerNews([us("Hi!", 0), them("What time does the team come?", 60_000)])[0]!.answered).toBeUndefined();
  });
  it("a double send counts once", () => {
    expect(textIsMinor(them("Please call me", 60_000), [them("Please call me", 0)])).toBe(true);
    expect(textIsMinor(them("Please call me", 30 * MIN), [them("Please call me", 0)])).toBe(false);
  });
  it("a Liked or a thank-you changes nothing, unless it answers something", () => {
    const before = [us("The team is booked for Friday.", 0)], asked = [us("Can we come at 9 instead?", 0)];
    expect(textIsMinor(them("Liked “The team is booked for Friday.”", 1), before)).toBe(true);
    expect(textIsMinor(them("Liked “Can we come at 9 instead?”", 1), asked)).toBe(false);
    expect(textIsMinor(them("Loved “We looked at your booking and …”", 1), before)).toBe(false);
    expect(textIsMinor(them("Disliked “The team is booked for Friday.”", 1), before)).toBe(false);
    expect(textIsMinor(them("Thank you so much! 🙏", 1), before)).toBe(true);
    expect(textIsMinor(them("Thank you!", 1), asked)).toBe(false);
    expect(textIsMinor(them("Thanks, but I still need the refund", 1), before)).toBe(false);
    for (const answer of ["Ok", "Ok thank you", "Yes", "👍", "No thanks", "Sounds good"]) expect(textIsMinor(them(answer, 1), before)).toBe(false);
  });
  it("a long odd text is read quickly", () => {
    const started = Date.now();
    textIsMinor(them(`${"!".repeat(4000)}x`, 1), [us("Booked.", 0)]);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("an AI's own work", () => {
  const pickup = aiRow({ at: NOW - 60 * MIN, meta: { agentFollowThrough: { state: "needs_you", at: NOW - 55 * MIN } } });
  const look = aiRow({ id: 2, at: NOW - 20 * MIN, meta: { agentFollowThrough: { state: "needs_you", at: NOW - 20 * MIN, look: { seen: 1, afterId: 1, from: NOW - 23 * MIN } } } });
  const step = (kind: string, minutes: number) => ({ id: `${kind}-0123456789-${NOW - minutes * MIN}-1`, title: "Call Dana" });
  it("a step they added while working the card is not news; the same kind from elsewhere is an AI's; anyone else's always counts", () => {
    const own = aiWindows([pickup, look]);
    expect(addedStepNews(step("maya", 57), own, [])).toBeNull();
    expect(addedStepNews(step("change", 22), own, [])).toBeNull();
    // Another AI's step or booking change never wakes a second one; an ETA nobody answered still does (owner, 2026-12-30).
    expect(addedStepNews(step("maya", 5), own, [])).toMatchObject({ from: "ai", minor: true });
    expect(addedStepNews(step("eta", 5), own, [])).toMatchObject({ from: "ai" }); expect(addedStepNews(step("eta", 5), own, [])).not.toHaveProperty("minor");
    expect(addedStepNews(step("change", 5), own, [[NOW - 6 * MIN, NOW]])).toMatchObject({ from: "ai" });
    expect(addedStepNews(step("change", 5), own, [])).not.toHaveProperty("from");
    expect(addedStepNews(step("review", 57), own, [])).not.toHaveProperty("from");
    expect(addedStepNews({ id: "item-1" }, own, [])).toBeNull();
  });
  it("nobody is called again until something happened since", () => {
    const call = aiRow({ id: 3, at: NOW - 30 * MIN, meta: { agentCall: { phone: "+13025550111", outcome: "no_answer" } } });
    expect(calledWithoutNews("(302) 555-0111", [pickup, call], [])).toMatchObject({ outcome: "no_answer" });
    expect(calledWithoutNews("+13025550111", [pickup, call], [{ at: NOW, text: "", from: "ai" }, { at: NOW, text: "", minor: true }])).not.toBeNull();
    expect(calledWithoutNews("+13025550111", [pickup, call], [{ at: NOW, text: "The customer texted" }])).toBeNull();
    expect(calledWithoutNews("+13025550111", [pickup, call, { ...call, id: 4, at: NOW, authorName: "Jo Park", metadata: null, body: "ok call again" }], [])).toBeNull();
    expect(calledWithoutNews("+13025550999", [pickup, call], [])).toBeNull();
  });
  it("our unanswered call is told later; an answered one, theirs, or one with a result is news", () => {
    expect(callIsMinor({ direction: "outgoing", outcome: "no_answer", result: null })).toBe(true);
    expect(callIsMinor({ direction: "outgoing", outcome: "no_answer", result: "callback" })).toBe(false);
    expect(callIsMinor({ direction: "outgoing", outcome: "answered" })).toBe(false);
    expect(callIsMinor({ direction: "incoming", outcome: "no_answer" })).toBe(false);
  });
});
