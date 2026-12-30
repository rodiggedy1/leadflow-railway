// Who a card waits for, when the teammate checks back, and what "I handled it" may settle (owner-approved 2026-12-30).
// Pure rules. Invented data only.
import { describe, expect, it } from "vitest";
import { answersPlainly, checkGap, customerCheckAt, customerCheckNote, isMoneyStep, isMoneyText, quietChecks, saysMoneyDecision, unansweredTexts } from "./maya/cardDuty";
import { stepsHandled } from "./maya/handledByPerson";
import { easternToMs } from "./leads/leadFollowUpRules";
import { followThroughByCard, followThroughText } from "../client/src/baseboard/followThroughLine";

const HOUR = 3_600_000, DAY = 24 * HOUR;
// Wednesday, March 4, 2026, 11 AM in New York.
const now = easternToMs(2026, 3, 4, 11, 0);

describe("money is never settled by a general \"I handled it\"", () => {
  it("knows a money step", () => {
    for (const title of ["Possible $90 late cancellation fee", "Refund the oven clean", "Answer the $69 charge question", "Oven hood damage claim", "Send the invoice again"]) expect(isMoneyStep(title), title).toBe(true);
    for (const title of ["Move Friday to Monday", "Add her new credit card on file", "Send the payment link", "Call about the gate code"]) expect(isMoneyStep(title), title).toBe(false);
    expect(isMoneyText("Dana asks for a refund")).toBe(true);
    expect(isMoneyText("New rating: 2 stars. Standard cleaning, $180")).toBe(false);
  });
  it("a decision is one said out loud", () => {
    for (const text of ["I refunded her", "no fee this time", "Handled. We waived it.", "charge her the late fee", "yes, refund it", "the refund was sent", "she already paid", "don't charge him", "gave her a $20 credit", "Nothing owed"]) expect(saysMoneyDecision(text), text).toBe(true);
    for (const text of ["I handled it", "handled", "all done", "taken care of, close it", "did you refund her?", "I'll refund her tomorrow", "she wants a refund", "she was charged twice", "he hasn't paid", "we should credit her", "not refunded yet", "refund?"]) expect(saysMoneyDecision(text), text).toBe(false);
  });
  it("a plain answer to the money question counts, a plan or a question doesn't", () => {
    expect(answersPlainly("yes that's settled")).toBe(true);
    for (const text of ["what do you mean?", "I'll look tomorrow", " "]) expect(answersPlainly(text)).toBe(false);
  });
});

describe("only what the person covered", () => {
  const open = [{ id: "item-1", title: "Move Friday" }, { id: "item-2", title: "Refund the oven clean" }, { id: "item-3", title: "Add the gate code" }];
  const handled = (input: Partial<Parameters<typeof stepsHandled>[1]>, steps = open) => stepsHandled(steps, { items: [], wholeCard: false, person: "Jo Park", settled: false, ...input });
  const ids = (value: ReturnType<typeof stepsHandled>) => (typeof value === "string" ? value : { tick: value.tick.map((step) => step.id), held: value.held.map((step) => step.id), left: value.left.map((step) => step.id) });
  it("several steps and no word on which: nothing is ticked", () => {
    expect(handled({})).toContain("ask them one short question");
    expect(handled({ items: ["item-9"] })).toContain("Not an open step");
  });
  it("the named steps are ticked, the rest stays", () => {
    expect(ids(handled({ items: ["item-1"] }))).toEqual({ tick: ["item-1"], held: [], left: ["item-2", "item-3"] });
  });
  it("the whole card, without a word about the money: the money stays open", () => {
    expect(ids(handled({ wholeCard: true }))).toEqual({ tick: ["item-1", "item-3"], held: ["item-2"], left: [] });
    expect(ids(handled({ wholeCard: true, settled: true }))).toEqual({ tick: ["item-1", "item-2", "item-3"], held: [], left: [] });
  });
  it("one ordinary step: \"I handled it\" is enough", () => {
    expect(ids(handled({}, [open[0]!]))).toEqual({ tick: ["item-1"], held: [], left: [] });
    expect(ids(handled({}, [open[1]!]))).toEqual({ tick: [], held: ["item-2"], left: [] });
  });
});

describe("when to look for the customer's answer", () => {
  const at = (nextCleaning: number | null, extra: Partial<Parameters<typeof customerCheckAt>[0]> = {}) => customerCheckAt({ now, nextCleaning, quiet: 0, ...extra });
  it("sooner when their cleaning is sooner", () => {
    expect(at(now + 2 * HOUR)).toBe(now + HOUR);
    expect(at(now + 22 * HOUR)).toBe(now + 3 * HOUR);
    expect(at(now + 2 * DAY)).toBe(easternToMs(2026, 3, 5, 9, 0));
    expect(at(now + 6 * DAY)).toBe(now + 2 * DAY);
    expect(at(null)).toBe(now + 3 * DAY);
  });
  it("in the day, but never after the cleaning because of that", () => {
    const evening = easternToMs(2026, 3, 4, 19, 0);
    expect(at(easternToMs(2026, 3, 5, 14, 0), { now: evening })).toBe(easternToMs(2026, 3, 5, 9, 0));
    expect(at(easternToMs(2026, 3, 5, 8, 0), { now: evening })).toBeLessThan(easternToMs(2026, 3, 5, 8, 0));
  });
  it("the teammate's own choice wins", () => expect(at(null, { chosen: now + 5 * HOUR })).toBe(now + 5 * HOUR));
  it("checks that find nothing come further apart, and never stop", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map(checkGap)).toEqual([0, 0, 0, 2 * HOUR, DAY, 3 * DAY, 7 * DAY, 7 * DAY]);
    expect(at(null, { quiet: 50, chosen: now + HOUR })).toBe(now + 7 * DAY);
  });
  it("counts the checks since a person or the customer did something", () => {
    const check = (id: number, at: number) => ({ id, cardId: 1, authorName: "Maya", authorRole: "agent", body: "No answer.", at, metadata: JSON.stringify({ agentFollowThrough: { state: "needs_you", look: { reminder: true } } }) });
    const rows = [check(1, 10), check(2, 20), { id: 3, cardId: 1, authorName: "Jo Park", authorRole: "office", body: "thanks", at: 30, metadata: null }, check(4, 40)];
    expect(quietChecks(rows, { looks: [], chain: 0 })).toBe(1);
    expect(quietChecks(rows, { looks: [], chain: 0, newsAt: 50 })).toBe(0);
    expect(quietChecks(rows.filter((row) => row.id !== 3), { looks: [], chain: 0 })).toBe(3);
  });
  it("doesn't write to a customer again and again", () => {
    const message = (from: "customer" | "us", atMs: number) => ({ from, atMs, text: "x" }) as never;
    expect(unansweredTexts([message("us", 1), message("customer", 2), message("us", 3), message("us", 4)])).toEqual({ count: 2, lastAt: 4 });
    expect(unansweredTexts([message("us", 1), message("customer", 2)]).count).toBe(0);
    expect(customerCheckNote({ count: 1, when: "Mon" })).toContain("one short, friendly follow-up");
    expect(customerCheckNote({ count: 2, when: "Mon" })).toContain("Don't propose another text");
  });
});

describe("the card says who it waits for", () => {
  const line = (waitingFor: unknown) => followThroughText(followThroughByCard([{ threadParentId: 5, role: "agent", from: "Maya", ts: now, metadata: JSON.stringify({ agentFollowThrough: { cardId: 5, state: "needs_you", summary: "s", at: now, ...(waitingFor ? { waitingFor } : {}) } }) }], now).get(5)!, now);
  it("in plain words", () => {
    expect(line({ for: "customer", until: easternToMs(2026, 3, 6, 9, 0) })).toEqual({ label: "Maya: waiting for the customer, checks Fri, Mar 6, 9:00 AM", tone: "wait" });
    expect(line({ for: "customer" })).toEqual({ label: "Maya: waiting for the customer", tone: "wait" });
    expect(line({ for: "approval" }).label).toBe("Maya: needs your OK");
    for (const other of [null, { for: "staff" }, { for: "someone" }]) expect(line(other)).toEqual({ label: "Maya: needs you", tone: "warn" });
  });
});
