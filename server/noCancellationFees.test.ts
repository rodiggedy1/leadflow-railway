import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "./knowledgeBase";

// Owner-approved 2026-12-24: the AI stops mentioning cancellation fees.
const FEE = /(cancel\w*|reschedul\w*)[^\n]{0,40}\b(fees?|penalt\w*)\b|\b(fees?|penalt\w*)\b[^\n]{0,40}(cancel\w*|reschedul\w*)/i;
const SALES_KNOWLEDGE = ["server", "instinct", "salesAgent", "knowledge.ts"].join("/");

describe("the AI does not mention cancellation fees", () => {
  it("the shared knowledge base keeps the 24-hour notice, has no fee, and tells the AI not to mention fees", () => {
    expect(MAIDS_IN_BLACK_KNOWLEDGE_BASE).toContain("Cancel or reschedule **at least 24 hours in advance**.");
    expect(MAIDS_IN_BLACK_KNOWLEDGE_BASE).toContain("A: Cancel or reschedule at least 24 hours in advance.");
    expect(MAIDS_IN_BLACK_KNOWLEDGE_BASE).toContain("- Never mention cancellation or rescheduling fees.");
    const lines = MAIDS_IN_BLACK_KNOWLEDGE_BASE.split("\n").filter((line) => FEE.test(line));
    expect(lines).toEqual(["- Never mention cancellation or rescheduling fees."]);
  });

  it("the salesperson's knowledge says the same", () => {
    const text = readFileSync(SALES_KNOWLEDGE, "utf8");
    expect(text).toContain("- Cancel or reschedule at least 24 hours ahead. Never mention cancellation or rescheduling fees.");
    expect(text).not.toMatch(/late cancellations may/i);
  });

  it("Instinct's cancel instruction, the phone sales coach and the sales scripts don't mention fees", () => {
    const instinct = readFileSync("server/instinct/smsBookingQuoteGeneration.ts", "utf8");
    expect(instinct).not.toMatch(/late-cancellation fee/i);
    expect(instinct).toContain("in replyText say it's coming off the schedule and to text a new date when ready.");
    const routers = readFileSync("server/routers.ts", "utf8");
    expect(routers).toContain("- Cancel or reschedule with at least 24 hours notice\n- Never mention cancellation or rescheduling fees\n");
    expect(routers).not.toMatch(/Late cancellations may/i);
    for (const file of ["server/routers.ts", "server/opsChatRouter.ts"]) {
      const text = readFileSync(file, "utf8");
      expect(text).not.toContain("no penalty if life happens");
      expect(text).toContain("no stress if life happens. We just ask for 24 hours' notice");
    }
  });

  it("the Command Chat reply examples no longer say 'zero fees'", () => {
    for (const file of ["server/commandChatReply.ts", "server/csReplyStream.ts", "server/opsChatRouter.ts"]) {
      const text = readFileSync(file, "utf8");
      expect(text).not.toContain("zero fees");
      expect(text).toContain("Your clean is cancelled. Whenever you're ready to book again");
    }
  });
});
