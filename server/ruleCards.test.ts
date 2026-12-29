// AI cost change 6, corrected 2026-12-29 (owner: "preserve that behavior. If ordinary code cannot safely reproduce the complete
// behavior, send the card to the AI as before"). Offline, invented data.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FOLLOW_THROUGH_AGENTS, FOLLOW_THROUGH_PLAYBOOK } from "./maya/followThrough";
import { ruleAnswer, systemAnswer } from "./maya/ruleCards";

const card = (quickAction: string, metadata: Record<string, unknown> = {}, threadParentId: number | null = null) => ({ id: 1, quickAction, metadata: JSON.stringify(metadata), threadParentId });

describe("Gmail notices: what broke and what a person needs to do", () => {
  it("each gets one plain line", () => {
    expect(ruleAnswer(card("gmail_reauth_required"))).toMatchObject({ state: "needs_you", text: expect.stringContaining("Gmail is signed out") });
    expect(ruleAnswer(card("cron_failure", { cronName: "gmail-watch-renew" }))).toMatchObject({ state: "needs_you" });
    expect(ruleAnswer(card("gmail_watch_expiring", { hoursRemaining: "40.2" }))).toMatchObject({ state: "checked", text: expect.stringContaining("about 40 hours") });
    expect(ruleAnswer(card("gmail_watch_expiring", { hoursRemaining: "N/A" }))).toMatchObject({ state: "needs_you" });
  });
  it("the AI's own instructions for these are only to say it, so nothing it did is lost", () => {
    expect(FOLLOW_THROUGH_PLAYBOOK).toContain("39. Gmail sign-in expired, sync error, job error: you can't fix these. Write one plain line on what broke and what a person needs to do, once.");
  });
  it("the inbox alerts end before the next renewal, or another job failed: the AI", () => {
    expect(systemAnswer("gmail_watch_expiring", { hoursRemaining: 5 })).toBeNull();
    expect(systemAnswer("cron_failure", { cronName: "another-job" })).toBeNull();
    expect(systemAnswer("cron_error", { jobName: "x" })).toBeNull();
  });
});

describe("every card where a teammate can do something goes to the AI", () => {
  const GMAIL = ["gmail_reauth_required", "gmail_watch_expiring"];
  const others = Object.keys(FOLLOW_THROUGH_AGENTS).filter((kind) => !GMAIL.includes(kind));
  // What the first version answered without the AI: a team on its way or arrived, a second card for the same cleaning, an ETA
  // the customer was told, a Launch27 change (matching or not), a sync alert.
  const meta = { cleanerJobId: 7, resultType: "success", clientNotified: true, etaTimeStr: "10:15 AM", etaStatus: "on_time", cleanerName: "Team Rosa", customerName: "Dana Example",
    kind: "moved", bookingId: 9, launch27Key: "77", leadflowJobId: 5, from: { date: "2026-12-31", time: "09:00" }, to: { date: "2027-01-02", time: "13:00" },
    date: "2026-12-30", missingJobs: [{ id: 1, name: "Dana Example" }] };
  it("covers the same-day, schedule, customer, rating and hiring cards", () => {
    expect(others).toEqual(expect.arrayContaining(["possible_noshow", "noshow_alert", "stale_eta", "post_start_overdue", "eta_call_result", "lockout_case", "launch27_change", "sync_mismatch",
      "claude_customer_task", "customer_portal_message", "missed_call", "sms_undelivered", "low_rating", "new_application"]));
  });
  it.each(others)("%s", (kind) => {
    expect(ruleAnswer(card(kind, meta))).toBeNull();
    expect(ruleAnswer(card(kind))).toBeNull();
  });
  it("a message in a thread, or a card that can't be read, too", () => {
    expect(ruleAnswer(card("gmail_reauth_required", {}, 5))).toBeNull();
    expect(ruleAnswer({ id: 1, quickAction: "cron_failure", metadata: "not json", threadParentId: null })).toBeNull();
  });
});

describe("safe by default", () => {
  it("no switch to find: it works once released (owner, 2026-12-29)", () => {
    for (const file of ["server/maya/ruleCards.ts", "server/maya/followThrough.ts", "server/settingsRouter.ts", "client/src/pages/SettingsExactLive.tsx"])
      expect(readFileSync(file, "utf8")).not.toMatch(/cardRulesOn|setCardRules|CardRulesLive|cardRulesWithoutAi/);
  });
  it("only reads the card: nothing is sent, called, charged, closed or changed", () => {
    const source = readFileSync("server/maya/ruleCards.ts", "utf8");
    expect(source).not.toMatch(/sendSms|sendEmail|startCall|closeBoardCard|completeTask|\.insert\(|\.update\(|\.delete\(|runMayaTurn|messages\.create/);
  });
});
