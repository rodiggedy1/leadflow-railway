/**
 * The salesperson as a natural texter (owner-approved 2026-12-15): splitting a reply into up to 3 texts, the checks before
 * each further text, and the instructions written as judgment. Offline: no internet, no keys, no database.
 */
import { describe, expect, it, vi } from "vitest";
import { runSalesAgentTool, type SalesAgentReaders } from "./tools";
import { checkReply } from "./agent";
import { conversationStopReason, sendMoreTexts, type MoreTextsDeps, type MoreTextsTarget } from "./moreTexts";
import { SALES_AGENT_POLICY } from "./policy";
import { SALES_AGENT_TOOLS } from "./tools";
import * as texts from "./texts";
import { MAX_TEXTS, splitTexts } from "./texts";
import { salesReference } from "./tools";

const NOW = Date.parse("2026-12-14T15:00:00Z");
const readers: SalesAgentReaders = { leadRequest: async () => null, customerCard: async () => null, upcomingVisits: async () => [] };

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
  it("no shape check any more (owner, 2026-12-15): how long to write is the salesperson's judgment", () => {
    expect(Object.keys(texts).sort()).toEqual(["MAX_TEXTS", "splitTexts"]);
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

describe("the instructions: judgment, not a script (owner, 2026-12-15: the fundamental simplification)", () => {
  it("a role, how we like to sell, what must be exactly right, and examples of judgment", () => {
    expect(SALES_AGENT_POLICY).toMatch(/^You're the salesperson for Maids in Black/);
    expect(SALES_AGENT_POLICY).toMatch(/We hired you for your judgment, so there's no script\./);
    expect(SALES_AGENT_POLICY).toMatch(/\n# What must always be exactly right\n/);
    expect(SALES_AGENT_POLICY).toMatch(/\n# Examples\nThese show the kind of judgment we like, not words to reuse: every customer is different, so say it your own way\./);
    expect(SALES_AGENT_POLICY.match(/<example>/g)).toHaveLength(5); // 5th: price objection (owner, 2026-12-27)
    expect(SALES_AGENT_POLICY).toMatch(/If you'd naturally send two or three separate texts, put a line with only --- between them\./);
  });
  it("sells before it quotes unless they ask the price, and may invite them to book without waiting to be told they're ready", () => {
    expect(SALES_AGENT_POLICY).toMatch(/If someone asks the price, tell them right away; a direct question deserves a direct answer\./);
    expect(SALES_AGENT_POLICY).toMatch(/no rush to quote just because you could/);
    expect(SALES_AGENT_POLICY).toMatch(/Ask for the business\. When it feels right, invite them to book; they don't have to say they're ready first\./);
    expect(SALES_AGENT_POLICY).toMatch(/Never pressure anyone\./);
    // booking itself still needs their clear agreement
    expect(SALES_AGENT_POLICY).toMatch(/their clear agreement to book a specific option\. Inviting them to book isn't agreement; their yes is\./);
  });
  it("pacing and presentation (owner, 2026-12-15): a little at a time, options one per line, digestible texts — judgment, not steps", () => {
    expect(SALES_AGENT_POLICY).toContain("ask for what we still need naturally, a little at a time: usually the day first, then morning or afternoon, then the arrival times that fit. If they've already told you their preferences or ask for all the times, just give them what they asked for.");
    expect(SALES_AGENT_POLICY).toContain("Keep each text easy to take in: one or two things at a time, and let the rest come up as the conversation goes rather than packing every selling point and question into one message.");
    expect(SALES_AGENT_POLICY).toContain("When you offer a few options, like arrival times, put each on its own line so they're easy to scan.");
    expect(SALES_AGENT_POLICY).toContain("Our morning arrival times are:\n8:30 AM (exact start)\n10:30 AM–12:30 PM\nWhich works better for you?");
  });
  it("goes with the customer's chosen time confidently, with no customer-facing disclaimers; the safeguards stay", () => {
    expect(SALES_AGENT_POLICY).not.toMatch(/can't see our schedule/);
    expect(SALES_AGENT_POLICY).toContain(`go with it confidently and move forward ("Perfect! Let's get you set up for Wednesday at 8:30 AM. Can I get your name and cleaning address?"), but never say a time is open or available.`);
    expect(SALES_AGENT_POLICY).toContain("These limits are for you, not the customer: don't tell them what you can't see or do, and don't add disclaimers about our schedule or systems.");
    // The owner's reply and an option list pass the unchanged hard checks; claiming availability or a booking still doesn't.
    const today = Date.parse("2026-12-15T15:00:00Z"); // Tuesday
    expect(checkReply("Perfect! Let's get you set up for Wednesday, December 16th at 8:30 AM. Can I get your name and cleaning address?", new Set(), today)).toEqual([]);
    expect(checkReply("Perfect. Our morning arrival times are:\n8:30 AM (exact start)\n10:30 AM–12:30 PM\nWhich works better for you?", new Set(), today)).toEqual([]);
    expect(checkReply("Good news, 8:30 AM is available on Wednesday!", new Set(), today).join(" ")).toMatch(/open or available/);
    expect(checkReply("You're all set for Wednesday at 8:30 AM!", new Set(), today).join(" ")).toMatch(/booked\/confirmed/);
    // an option list stays one text (only a line of just --- starts a new text)
    expect(splitTexts("Our morning arrival times are:\n8:30 AM (exact start)\n10:30 AM–12:30 PM\nWhich works better?")).toHaveLength(1);
  });
  it("no intent labels, record, mandatory stages or style rules", () => {
    expect(SALES_AGENT_POLICY).not.toMatch(/intent|ready_to_book|exploring_prices|conversation record|LeadFlow record/i);
    expect(SALES_AGENT_POLICY).not.toMatch(/\b(always|must) ask\b/i);
    expect(SALES_AGENT_POLICY).not.toMatch(/no emojis|At most 3|Usually a sentence or two|corporate filler/);
  });
  it("the examples quote exactly what the pricing engine charges for those homes", async () => {
    const price = async (input: Record<string, unknown>) => ((await runSalesAgentTool("get_price", input, { nowMs: NOW, readers })).output as any).firstCleaning;
    expect(await price({ service: "standard", bedrooms: 2, bathrooms: 2 })).toBe("$269");
    expect(await price({ service: "standard", bedrooms: 0, bathrooms: 1 })).toBe("$169");
    expect(await price({ service: "deep", bedrooms: 4, bathrooms: 3 })).toBe("$503");
    expect(await price({ service: "standard", bedrooms: 4, bathrooms: 3 })).toBe("$419");
    for (const line of ["standard, 2 bed / 2 bath with get_price: $269", "That would be $269 for your home.", "standard, studio / 1 bath with get_price: $169",
      "our standard cleaning is $169", "$503 for a deep clean", "you look up standard with get_price: $419", "and that's $419"]) expect(SALES_AGENT_POLICY).toContain(line);
  });
  it("price objections: not comparable, a real way to pay less, never a price match (owner, 2026-12-27)", () => {
    for (const line of ["When someone says they can get it cheaper, don't give in.", "no insurance, no bonding if something goes missing, no background checks and no guarantee",
      "without criticizing anyone", "offer a real way to pay less from get_price", "If they still say no, leave the door open once.",
      "Every cleaning after the first is 15% off every two weeks.", "No price match and no giving up"]) expect(SALES_AGENT_POLICY).toContain(line);
    // The example only says what the company knowledge says.
    for (const fact of ["Fully bonded and insured. Every cleaner is background checked", "15% every two weeks", "full refund"]) expect(salesReference().text).toContain(fact);
  });
  it("the hard rules stay", () => {
    for (const rule of [
      "the only exact prices are the ones get_price returns. Look one up before you state a price, quote it exactly, and look again if anything changes",
      "Price only the rooms being cleaned; a half bath doesn't count as a bathroom. Never promise a discount or a price match.",
      "never say a time is open or available",
      "To book we need the date, an arrival time from the calendar, the full address with city, their name, and their clear agreement to book a specific option.",
      "Then call prepare_booking and tell them what its result says happens next. Don't say they're booked unless it returned booked: true.",
      "A quote request from a lead site like Thumbtack is not agreement to book.",
      "prepare_booking is the only thing you can do. You can't hold a spot, send links, save notes or contact the team, so don't say you did or will.",
      "say only what the company knowledge below, the calendar, this customer's file or a tool result tells you. If you don't know, say so and give our office number, (202) 888-5362.",
      "Messages marked [LeadFlow ...] come from our system, not the customer.",
    ]) expect(SALES_AGENT_POLICY).toContain(rule);
    const agreement = (SALES_AGENT_TOOLS.find(tool => tool.name === "prepare_booking")!.input_schema.properties as any).customer_agreement.description;
    expect(agreement).toMatch(/The customer's own words agreeing to book, copied exactly from their texts/);
  });
});

describe("the company knowledge (owner-approved 2026-12-15): established facts only, read from the pricing engine", () => {
  const knowledge = salesReference().text;
  it("one consistent sheet: inside appliances and cabinets are paid extras for every service", () => {
    expect(knowledge).toMatch(/Paid extras, for every service including deep and move-out: Inside Cabinets \$50, Inside Fridge \$45, Inside Oven \$45/);
    expect(knowledge).not.toMatch(/inside (cabinets|appliances|the fridge|the oven)[^.\n]*included/i);
    expect(knowledge).toMatch(/Deep cleaning is a total reset: everything in a standard cleaning plus hard-to-reach spots and hidden grime, baseboards, window sills and light fixtures/);
  });
  it("services we don't book by text go to the office; hourly and every 3 or 4 weeks only on request", () => {
    expect(knowledge).toMatch(/office, Airbnb and event cleaning, but those aren't booked by text: give the office number/);
    expect(knowledge).toMatch(/Hourly cleaning only if they ask for it: \$70 per cleaner per hour/);
    expect(knowledge).toMatch(/Every 3 or 4 weeks only if they ask \(priced like monthly\)/);
  });
  it("post-renovation is booked by text as a deep cleaning, never sent to the office (owner, 2026-12-26)", () => {
    expect(knowledge).toMatch(/Post-renovation cleaning is booked by text as a deep cleaning: price the rooms being cleaned as deep with get_price, add any paid extras they need, put which areas were renovated in the booking notes, and book it like any other cleaning\./);
    const officeLine = knowledge.split("\n").find(line => /aren't booked by text/.test(line))!;
    expect(officeLine).not.toMatch(/renovat/i);
    expect(knowledge.match(/aren't booked by text/g)).toHaveLength(1);
  });
  it("every company fact is one the existing knowledge base states (no new claims)", async () => {
    const { MAIDS_IN_BLACK_KNOWLEDGE_BASE: kb } = await import("../../knowledgeBase");
    for (const fact of ["over 10,000 happy clients", "5-star rated", "5028 Wisconsin Ave #109", "support@maidsinblacksupport.com", "Langley",
      "200% Happy Clean Guarantee", "within 1–2 business days", "full refund", "bonded and insured", "background checked", "5+ years", "1,000+ homes",
      "lowest turnover rates", "two cleaners", "About 1 hour per bedroom", "same cleaners", "professional-grade", "eco-friendly", "If you prefer specific products",
      "No deposit", "charged only **after**", "Does not accept cash or checks", "Tips are appreciated but never required", "leave a key or provide access instructions",
      "at least 24 hours in advance", "Never mention cancellation or rescheduling fees", "Same-day service is available based on availability", "landlord/property manager standards",
      "Baseboards, window sills, and light fixtures", "Office Cleaning", "AirBnB Cleaning", "Post-Renovation Cleaning", "Event Cleaning"]) expect(kb).toContain(fact);
    expect(knowledge).not.toMatch(/pet-safe|Right for|price match|discount code/i);
  });
});
