/**
 * The salesperson as a natural texter (owner-approved 2026-12-15): splitting a reply into up to 3 texts, the checks before
 * each further text, and the instructions written as judgment. Offline: no internet, no keys, no database.
 */
import { describe, expect, it, vi } from "vitest";
import { conversationStopReason, sendMoreTexts, type MoreTextsDeps, type MoreTextsTarget } from "./moreTexts";
import { SALES_AGENT_POLICY } from "./policy";
import { SALES_AGENT_TOOLS } from "./tools";
import { LONG_TEXT_CHARS, MAX_TEXTS, splitTexts, textShapeProblems } from "./texts";

describe("splitting a reply into texts", () => {
  it("no break: one text, exactly as written", () => {
    expect(splitTexts("It's $239 for a 2 bed 1 bath.")).toEqual(["It's $239 for a 2 bed 1 bath."]);
    expect(splitTexts("Line one\nline two")).toEqual(["Line one\nline two"]);
  });
  it("a line with only --- separates texts (spaces allowed); empty parts are dropped", () => {
    expect(splitTexts("Hi Rosa!\n---\nIt's $239.\n  ----  \nWant a day?")).toEqual(["Hi Rosa!", "It's $239.", "Want a day?"]);
    expect(splitTexts("---\nHi\n---\n\n---")).toEqual(["Hi"]);
    expect(splitTexts("Price -- $239 --- ok")).toEqual(["Price -- $239 --- ok"]); // only a line of its own is a break
  });
  it(`at most ${MAX_TEXTS} texts: anything after goes into the last one`, () => {
    expect(splitTexts("a\n---\nb\n---\nc\n---\nd")).toEqual(["a", "b", "c\n\nd"]);
  });
  it("shape check: more than 3 texts, or one text too long for a text message, asks for a shorter reply", () => {
    expect(textShapeProblems("Short.\n---\nAlso short.")).toEqual([]);
    expect(textShapeProblems("a\n---\nb\n---\nc\n---\nd")[0]).toMatch(/4 separate texts; use at most 3/);
    expect(textShapeProblems("x".repeat(LONG_TEXT_CHARS + 1))[0]).toMatch(/too long for a text message \(321 characters\)/);
    expect(textShapeProblems("x".repeat(LONG_TEXT_CHARS))).toEqual([]);
  });
});

const target: MoreTextsTarget = { sessionId: 7, customerPhone: "+13025550101", receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550999", answeringMessageId: "AC-in" };
const session = (history: unknown[], patch: Record<string, unknown> = {}) => ({ leadPhone: "(302) 555-0101", smsOptOut: 0, messageHistory: JSON.stringify(history), ...patch });
const customer = { role: "user", content: "how much?", ts: 1000, opMsgId: "AC-in" };
const first = { role: "assistant", content: "It's $239.", ts: 2000, senderName: "Instinct", opMsgId: "AC-out-1" };

describe("before each further text: the conversation must be unchanged", () => {
  it("only its own texts after the customer's text: it may go", () => {
    expect(conversationStopReason(session([customer, first]), target, ["AC-out-1"])).toBeNull();
    // Its own text imported by the Quo sync (same ID, sender "OpenPhone") is still its own.
    expect(conversationStopReason(session([customer, { ...first, senderName: "OpenPhone" }]), target, ["AC-out-1"])).toBeNull();
  });
  it("the customer texted again: stop", () => {
    expect(conversationStopReason(session([customer, first, { role: "user", content: "wait", ts: 3000, opMsgId: "AC-in-2" }]), target, ["AC-out-1"])).toBe("CUSTOMER_TEXTED_AGAIN");
  });
  it("someone else texted them (staff in LeadFlow or Quo, another automatic text): stop", () => {
    expect(conversationStopReason(session([customer, first, { role: "assistant", content: "Office here", ts: 3000, senderName: "Ana", opMsgId: "AC-staff" }]), target, ["AC-out-1"])).toBe("ANOTHER_TEXT_SENT");
    expect(conversationStopReason(session([customer, first, { role: "agent", content: "Office here", ts: 3000 }]), target, ["AC-out-1"])).toBe("ANOTHER_TEXT_SENT");
  });
  it("opted out, another customer on the conversation, unreadable history, or the text being answered is gone: stop", () => {
    expect(conversationStopReason(session([customer, first], { smsOptOut: 1 }), target, ["AC-out-1"])).toBe("OPTED_OUT");
    expect(conversationStopReason(session([customer, first], { leadPhone: "+12025550000" }), target, ["AC-out-1"])).toBe("CONVERSATION_CHANGED");
    expect(conversationStopReason(undefined, target, [])).toBe("CONVERSATION_CHANGED");
    expect(conversationStopReason(session([customer], { messageHistory: "{bad" }), target, [])).toBe("CONVERSATION_UNREADABLE");
    expect(conversationStopReason(session([first]), target, ["AC-out-1"])).toBe("CONVERSATION_CHANGED");
  });
  it("texts from before the customer's text don't matter", () => {
    expect(conversationStopReason(session([{ role: "assistant", content: "Hi!", ts: 500, opMsgId: "AC-0" }, customer, first]), target, ["AC-out-1"])).toBeNull();
  });
});

describe("sending the further texts", () => {
  const deps = (patch: Partial<MoreTextsDeps> = {}) => {
    const calls: string[] = [];
    let n = 1;
    const base: MoreTextsDeps = {
      firstTextId: async () => "AC-out-1",
      sleep: vi.fn(async (ms: number) => { calls.push(`wait ${ms}`); }),
      mayContinue: vi.fn(async (_t, own) => { calls.push(`check ${own.join(",")}`); return null; }),
      send: vi.fn(async input => { calls.push(`send ${input.content}`); n += 1; return { success: true, messageId: `AC-out-${n}` }; }),
      record: vi.fn(async (_t, text, id) => { calls.push(`save ${text} ${id}`); }),
      ...patch,
    };
    return { deps: base, calls };
  };
  it("about 2 s apart: wait, check, send, save with Quo's ID, for each text in order", async () => {
    const { deps: d, calls } = deps();
    expect(await sendMoreTexts(["Two.", "Three."], target, "AC-out-1", d)).toMatchObject({ stopped: null, sent: [{ messageId: "AC-out-2" }, { messageId: "AC-out-3" }] });
    expect(calls).toEqual(["wait 2000", "check AC-out-1", "send Two.", "save Two. AC-out-2", "wait 2000", "check AC-out-1,AC-out-2", "send Three.", "save Three. AC-out-3"]);
    expect(d.send).toHaveBeenCalledWith({ to: "+13025550101", content: "Two.", fromNumberId: "PN1" });
  });
  it("a check says stop: nothing more is sent", async () => {
    const { deps: d, calls } = deps({ mayContinue: vi.fn(async () => "AI_PAUSED") });
    expect(await sendMoreTexts(["Two.", "Three."], target, "AC-out-1", d)).toEqual({ sent: [], stopped: "AI_PAUSED" });
    expect(calls).toEqual(["wait 2000"]);
  });
  it("Quo refuses a text, or a step fails: it stops there and never throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await sendMoreTexts(["Two.", "Three."], target, "AC-out-1", deps({ send: vi.fn(async () => ({ success: false, error: "429" })) }).deps)).toEqual({ sent: [], stopped: "SEND_FAILED" });
    expect(await sendMoreTexts(["Two."], target, "AC-out-1", deps({ send: vi.fn(async () => { throw new Error("network down"); }) }).deps)).toEqual({ sent: [], stopped: "ERROR" });
    const saveFails = deps({ record: vi.fn(async () => { throw new Error("HISTORY_SAVE_FAILED"); }) });
    expect(await sendMoreTexts(["Two.", "Three."], target, "AC-out-1", saveFails.deps)).toMatchObject({ sent: [{ messageId: "AC-out-2" }], stopped: "HISTORY_SAVE_FAILED" });
    expect(saveFails.deps.send).toHaveBeenCalledTimes(1);
  });
});

describe("the instructions: a salesperson who texts, not a script (owner, 2026-12-15)", () => {
  it("judgment, not a sequence; short natural texts; prices promptly without a price list", () => {
    expect(SALES_AGENT_POLICY).toMatch(/There's no order to follow and no checklist to get through/);
    expect(SALES_AGENT_POLICY).toMatch(/Ask a question when you genuinely need to know something or it moves things forward, not in every text/);
    expect(SALES_AGENT_POLICY).toMatch(/When they ask the price, answer promptly/);
    expect(SALES_AGENT_POLICY).toMatch(/Give one price for what you recommend; compare options or mention extras only when they ask or it genuinely helps them choose/);
    expect(SALES_AGENT_POLICY).toMatch(/never pack everything you know into one message/);
    expect(SALES_AGENT_POLICY).toMatch(/Put a line with only --- between texts\. At most 3, and only when it reads better that way, never to fit in more information/);
  });
  it("sells before it quotes, unless they ask the price (owner, 2026-12-15)", () => {
    const pricing = SALES_AGENT_POLICY.split("\n").find(line => line.startsWith("- When they ask the price"))!;
    expect(pricing).toMatch(/^- When they ask the price, answer promptly; never hold it back or make them earn it\./);
    expect(pricing).toMatch(/If they ask before you know the home's condition, price it for normal condition and say so briefly\./);
    expect(pricing).toMatch(/make them want to hire us, not just tell them what we charge/);
    expect(pricing).toMatch(/Having enough details to work out a price doesn't mean it's the right time to give it: use your sales judgment/);
    expect(pricing).toMatch(/recommend the service that fits and why in a few words, and give the price as part of that recommendation/);
    expect(pricing).toMatch(/One-time or regular is how often they want cleaning, not the kind of cleaning they need\./);
    expect(pricing).toMatch(/If they're clearly price shopping or in a hurry, price sooner\./);
    // the old wording that let it quote as soon as it could, and the encouragement to compare prices, are gone
    expect(SALES_AGENT_POLICY).not.toMatch(/ask only for what you truly need to price it/);
    expect(SALES_AGENT_POLICY).not.toMatch(/If you don't know the home's condition, the price is for normal condition/);
    expect(SALES_AGENT_POLICY).not.toMatch(/in parallel/);
    expect(SALES_AGENT_POLICY).toMatch(/If you compare options, call get_price for each one\./);
    const getPrice = SALES_AGENT_TOOLS.find(tool => tool.name === "get_price")!;
    expect(getPrice.description).not.toMatch(/parallel/);
    expect(getPrice.description).toMatch(/Call it whenever you state, compare or change a price\./);
    // no mandatory questions or fixed order were added
    expect(SALES_AGENT_POLICY).toMatch(/There's no order to follow and no checklist to get through/);
    expect(SALES_AGENT_POLICY).not.toMatch(/\b(always|must) ask\b/i);
  });
  it("the old lines that made it long and robotic are gone", () => {
    expect(SALES_AGENT_POLICY).not.toMatch(/Ask only for the missing booking details, together in one short text/);
    expect(SALES_AGENT_POLICY).not.toMatch(/Give a price as soon as you know the service and the size/);
    expect(SALES_AGENT_POLICY).not.toMatch(/Show the value of regular cleaning once/);
    expect(SALES_AGENT_POLICY).not.toMatch(/bullet symbols unless listing/);
    expect(SALES_AGENT_POLICY).not.toMatch(/Usually 1–4 short sentences/);
  });
  it("the accuracy, booking and business rules are unchanged", () => {
    for (const rule of [
      "Every fact you state about prices, the customer's history, dates or the company must come from",
      "an actual quote comes only from get_price",
      "Quote the tool's numbers exactly; never add, discount or round.",
      "Your one action is prepare_booking",
      "Never promise a price match or a discount.",
      "To book we need the date, a time (one of our arrival options from the calendar, or a preferred time), the full address including city, and their name.",
      "call prepare_booking with their exact words of agreement",
      "A request from a lead site (like Thumbtack) is a request for a quote, not a booking.",
      "A half bathroom doesn't count as a bathroom",
      "Don't offer every three or four weeks",
      "Hourly service is only for customers who ask for it.",
      "give them our office phone number from the company facts and stop selling",
      "Messages marked [LeadFlow check] come from our system",
    ]) expect(SALES_AGENT_POLICY).toContain(rule);
  });
});
