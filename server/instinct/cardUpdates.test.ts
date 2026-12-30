// More work on an open card (owner, 2026-12-30): the board message's wording and its one-per-text key, and the earlier
// "tell the customer" step answered by a later confirmation on the same cleaning. Offline, invented data.
import { describe, expect, it } from "vitest";
import { cardNewsKey, cardNewsText } from "./cardUpdates";
import { answerToldLater } from "./changeParts";

const card = (more: Record<string, unknown> = {}) => ({ id: 41, customerName: "dana fictional", owner: null, items: [] as any[], activity: [] as any[], ...more }) as any;
const record = (taskId: number, jobId: number, madeAt: number, confirmation: Record<string, unknown> | null) =>
  ({ taskId, status: "verified", execution: { jobId, at: madeAt }, confirmation, autopilot: { outcome: "resolved", done: [], remaining: [] }, request: { type: "reschedule_visit" } }) as any;
const MAYA = { id: "maya-ai", name: "Maya" };

describe("the board message about more work on an open card", () => {
  it("says who came back and what they asked, in the card's teammate's voice", () => {
    expect(cardNewsText(card(), "Actually make it 1:30 instead")).toBe("Dana came back with another request: “Actually make it 1:30 instead”. I've added it to their card.");
    expect(cardNewsText(card({ customerName: null }), "And a receipt please")).toBe("The customer came back with another request: “And a receipt please”. I've added it to their card.");
    expect(cardNewsText(card({ owner: { id: "11", name: "Ana Example" } }), "x")).toBe("Dana came back with another request: “x”. I've added it to their card (Ana has it).");
    expect(cardNewsText(card(), "a".repeat(300))).toMatch(/^Dana came back with another request: “a{197}\.\.\.”\./);
  });

  it("one message per later text: its second change shares it; another card or text gets its own", () => {
    expect(cardNewsKey(41, "later:abc")).toBe(cardNewsKey(41, "later:abc:change-2"));
    expect(cardNewsKey(41, "later:abc")).not.toBe(cardNewsKey(41, "later:abd"));
    expect(cardNewsKey(41, "later:abc")).not.toBe(cardNewsKey(42, "later:abc"));
    expect(cardNewsKey(41, "later:abc").length).toBeLessThanOrEqual(128);
  });
});

describe("a later confirmation on the same cleaning answers the earlier \"tell the customer\" step", () => {
  const withStep = () => card({ items: [{ id: "flag-untold-7", title: "Tell the customer about this change (LeadFlow didn't text them): …", completedBy: null, completedAt: null }] });

  it("ticks it in the closer's name and says when the customer was told", () => {
    const c = withStep();
    expect(answerToldLater(c, [{ record: record(7, 900, 1_000, null) }, { record: record(8, 900, 2_000, { status: "sent", at: 2_100 }) }], MAYA, 5_000)).toBe(2_100);
    expect(c.items[0]).toMatchObject({ title: "The customer knows about this change", completedBy: MAYA, completedAt: 5_000 });
    expect(c.activity).toEqual([{ action: "item_completed", actor: MAYA, at: 5_000, note: "flag-untold-7" }]);
  });

  it("not for another cleaning, a text sent before the change, or one that didn't go out", () => {
    for (const later of [record(8, 901, 2_000, { status: "sent", at: 2_100 }), record(8, 900, 500, { status: "sent", at: 900 }), record(8, 900, 2_000, { status: "uncertain", at: 2_100 })]) {
      const c = withStep();
      expect(answerToldLater(c, [{ record: record(7, 900, 1_000, null) }, { record: later }], MAYA, 5_000)).toBe(0);
      expect(c.items[0].completedBy).toBeNull();
    }
  });

  it("an earlier change whose own text didn't go out is answered too (no step to tick)", () => {
    const earlier = { ...record(7, 900, 1_000, { status: "sending", at: 1_100 }), autopilot: { outcome: "open", done: [], remaining: ["The customer confirmation may have been sent: check the conversation, then record it on the card."] } };
    expect(answerToldLater(card(), [{ record: earlier }, { record: record(8, 900, 2_000, { status: "sent", at: 2_100 }) }], MAYA, 5_000)).toBe(2_100);
    // Something else left on it (not only the text) keeps it as it is.
    const more = { ...earlier, autopilot: { ...earlier.autopilot, remaining: [...earlier.autopilot.remaining, "The text to the team may have been sent: check with the team."] } };
    expect(answerToldLater(card(), [{ record: more }, { record: record(8, 900, 2_000, { status: "sent", at: 2_100 }) }], MAYA, 5_000)).toBe(0);
  });
});
