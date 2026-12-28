// Follow-ups in conversations: how the feature is wired in (owner-approved 2026-12-13).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("follow-ups in conversations: wiring", () => {
  it("admin-only switch, log and Run now in the lead router; Run now is refused while Off", () => {
    const router = read("server/leadBoardRouter.ts");
    expect(router).toContain("conversationFollowUps: adminAgentProcedure.query(");
    expect(router).toContain("setConversationFollowUps: adminAgentProcedure.input(");
    expect(router).toContain("runConversationFollowUpsNow: adminAgentProcedure.mutation(");
    // Owner-approved 2026-12-27: refused only while both switches (leads and existing customers) are Off.
    expect(router).toMatch(/if \(settings\.mode === "off" && settings\.customerMode === "off"\) throw new TRPCError\(\{ code: "BAD_REQUEST", message: "Follow-ups in conversations are off/);
  });

  it("the 5-minute job reads the switch first and does nothing while Off", () => {
    const cron = read("server/internalCron.ts");
    const block = cron.slice(cron.indexOf("// ── Follow-ups in conversations"), cron.indexOf("ConversationFollowUps: scheduled"));
    // Owner-approved 2026-12-27: does nothing while both switches (leads and existing customers) are Off.
    expect(block).toContain('if (nudgeSettings.mode === "off" && nudgeSettings.customerMode === "off") return;');
    expect(block).toContain("runConversationFollowUps(db, await productionNudgeDeps(db))");
  });

  it("the Settings box sits right after the automatic lead texts box", () => {
    expect(read("client/src/pages/SettingsExactLive.tsx")).toContain("<LeadFollowUpTextsLive /><ConversationFollowUpsSection /><LeadReviewSection />");
  });

  it("the rules and the writer never write to the database or send anything; the price check is the existing calculator", () => {
    for (const file of ["server/leads/conversationFollowUps.ts", "server/leads/conversationFollowUpWriter.ts", "server/leads/conversationThread.ts"]) {
      const source = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(source).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP)\b/);
      expect(source).not.toMatch(/\bsendSms\b|\/openphone["']|twilio|stripe|db\.execute/i);
    }
    const writer = read("server/leads/conversationFollowUpWriter.ts");
    expect(writer).toContain('import { previewCallBookingQuote, upcomingCallDays } from "../instinct/callBookingQuote";');
    expect(writer).not.toMatch(/createPublicBookingPriceSnapshot|unitPrice\s*\*/);
  });

  it("sending only happens in the job, after the claim, the opt-out check and the pause check", () => {
    const job = read("server/leads/conversationFollowUpJob.ts");
    const claim = job.indexOf('status: "sending", reason: null');
    const optOut = job.indexOf("if (await optedOutNow(db, key))");
    const pause = job.indexOf("if (await deps.isPaused(`+1${key}`)) {");
    const send = job.indexOf("await deps.sendSms(");
    expect(claim).toBeGreaterThan(0);
    expect(optOut).toBeGreaterThan(claim);
    expect(pause).toBeGreaterThan(optOut);
    expect(send).toBeGreaterThan(pause);
    expect(job.match(/deps\.sendSms\(/g)).toHaveLength(1);
  });

  it("no new table or column: the existing follow-up texts and app settings tables only", () => {
    const job = read("server/leads/conversationFollowUpJob.ts");
    expect(job).not.toMatch(/CREATE TABLE|ALTER TABLE/i);
    expect(Array.from(job.matchAll(/INSERT (?:IGNORE )?INTO (\w+)/g), m => m[1]).sort()).toEqual(["app_settings", "lead_followup_texts"]);
  });
});
