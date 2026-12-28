// Follow-ups for existing customers who asked to book + the Waiting on customer card (owner-approved 2026-12-27): wiring.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { systemIntro } from "../../client/src/baseboard/systemIntro";
import { SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS } from "../instinct/smsStaffOfferInstructions";

const read = (path: string) => readFileSync(path, "utf8");
const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

describe("existing customers: follow-ups wiring", () => {
  it("their own switch, Off by default, with its own start time (no old conversations)", () => {
    const job = read("server/leads/conversationFollowUpJob.ts");
    expect(job).toContain('export const CUSTOMER_MODE_SETTING = "customerFollowUpsMode";');
    expect(job).toContain("customerMode: parseMode(value(CUSTOMER_MODE_SETTING))");
    expect(job).toContain('if (input.customerMode !== "off") await writeSetting(db, CUSTOMER_SINCE_SETTING, String(now)');
    expect(job).toContain("if (customersOn) await customerPass(");
    expect(job).toContain('const customersOn = settings.customerMode !== "off" && settings.customerSinceMs !== null;');
  });

  it("only main-line customer conversations (not cleaners), and a phone that is a new lead stays a lead", () => {
    const job = read("server/leads/conversationFollowUpJob.ts");
    expect(job).toContain('WHERE leadSource = ${"cs-inbound"} AND (csQueue IS NULL OR csQueue <> ${"Teams"})');
    expect(job).toContain("leadKeys.has(key)");
  });

  it("booked after they asked stops it; the same send steps as leads (one send, after claim, opt-out and pause checks)", () => {
    const job = read("server/leads/conversationFollowUpJob.ts");
    expect(job).toContain("const booked = await readBookedSince(db, new Map(candidates.map(c => [c.key, c.requestAtMs]");
    expect(job.match(/deps\.sendSms\(/g)).toHaveLength(1);
    expect(job.match(/await followUpOne\(/g)).toHaveLength(2);
  });

  it("the card is claimed once per silence before it is posted, and only when live", () => {
    const job = read("server/leads/conversationFollowUpJob.ts");
    const claim = job.indexOf("step: WAITING_CARD_STEP };\n  if (!(await claimRow(");
    const post = job.indexOf("await deps.postWaitingCard(");
    expect(claim).toBeGreaterThan(0);
    expect(post).toBeGreaterThan(claim);
    expect(job).toContain('status: "preview_card"');
  });

  it("the card module only posts a board card: no texts, calls or other writes", () => {
    const card = code("server/leads/customerWaitingCard.ts");
    expect(card).toContain("db.insert(opsChatMessages)");
    expect(card).not.toMatch(/sendSms|openphone|twilio|stripe|vapi|UPDATE|DELETE|db\.execute/i);
    expect(card).toContain("customerPhone: `+1${input.phone}`");
  });

  it("the rules never touch the database or send anything", () => {
    const rules = code("server/leads/customerBookingFollowUps.ts");
    expect(rules).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP)\b/);
    expect(rules).not.toMatch(/\bsendSms\b|openphone|db\.execute|import\(/i);
  });

  it("Settings box: an Existing customers row with Off / Preview / On; Run now works when either is on", () => {
    const box = read("client/src/components/ConversationFollowUpsSection.tsx");
    expect(box).toContain("<b>Existing customers</b>");
    expect(box).toContain('save.mutate({ mode, testPhones: phones, customerMode: next });');
    expect(box).toContain('disabled={(mode === "off" && customerMode === "off") || run.isPending}');
    expect(read("server/leadBoardRouter.ts")).toContain('customerMode: z.enum(["off", "preview", "on"]).optional(),');
  });

  it("the board card is introduced by Maya and keeps its text", () => {
    const body = "⏳ Waiting on customer — Jamie Rivera\nAsked to book on Sun 12/27.\nNo reply to 3 follow-ups. Please call or text them, or mark this done.";
    expect(systemIntro({ quickAction: "customer_waiting", body, from: "Maya", metadata: JSON.stringify({ customerName: "Jamie Rivera" }) }))
      .toEqual({ persona: "maya", line: "Jamie asked to book but hasn't answered my follow-ups. Can someone give them a call?", keepBody: true });
    expect(systemIntro({ quickAction: "customer_waiting", body, from: "Maya", metadata: JSON.stringify({ customerName: "Jamie Rivera", staffReason: "Price check" }) })?.line)
      .toBe("Jamie asked to book and needs a person to answer. Can someone take this?");
  });
});

describe("Instinct: earlier staff texts and which property (existing customers only)", () => {
  it("is given only to existing customers, right after the access-info sentence", () => {
    const generation = read("server/instinct/smsBookingQuoteGeneration.ts");
    expect(generation).toContain("${SMS_ACCESS_INFO_INSTRUCTION}\\n\\n${isExistingCustomer(records) ? `${SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS}\\n\\n` : \"\"}");
  });

  it("says staff offers are real, hands bookings of them to staff, and asks for a new property's address", () => {
    expect(SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS).toContain("is our company's real offer to them");
    expect(SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS).toContain("never quote a different price for the same thing");
    expect(SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS).toContain("add a task for staff with the details");
    expect(SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS).toContain("Never say it is booked.");
    expect(SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS).toContain("never assume their usual address");
  });
});
