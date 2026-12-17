// Leads Phase B1: the automatic follow-up text rules (pure; nothing is sent) plus scope checks on the wiring.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { callPlanEndsAt, easternToMs, type LeadCallAttempt } from "./leadFollowUpRules";
import {
  decideFollowUpText, followUpTextBody, isOptOutText, leadFirstName, nextStep, offerVariant, parseMode, parseTestPhones,
  serviceWords, stepPlannedAt, stepWindowEndsAt, stopReason, type ConversationMessage, type FollowUpStep, type LeadTextFacts,
} from "./leadFollowUpTexts";
import { conversationMessages } from "./leadFollowUpTextJob";

// Fixed dates (Eastern): Tue 2026-12-08 … Sat 12, Sun 13, Mon 14, Tue 15.
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const MIN = 60_000, HOUR = 3_600_000;
const START = et(8, 10); // lead arrived Tue 10:00 AM
const DAY2_PHONE = "2155550102"; // last digit even → offer on day 2
const DAY5_PHONE = "2155550101";

function call(partial: Partial<LeadCallAttempt> & { startedAtMs: number }): LeadCallAttempt {
  return { callKey: `quo:${partial.startedAtMs}`, source: "quo", direction: "outgoing", durationSec: null, outcome: "no_answer", result: null, callbackAtMs: null, agentName: null, ...partial };
}
function facts(partial: Partial<LeadTextFacts> = {}): LeadTextFacts {
  return { phoneKey: DAY2_PHONE, planStartMs: START, doneSteps: new Set(), attempts: [], isBooked: false, isLost: false, optedOut: false, messages: [], lastAutoTextAtMs: null, ...partial };
}
const done = (...steps: FollowUpStep[]) => new Set<FollowUpStep>(steps);
const missedCall = call({ startedAtMs: et(8, 10, 20) });

describe("owner-approved wording (exact)", () => {
  const input = { firstName: "Sarah", service: "deep cleaning" };
  it("text 1, text 2, offer and last text read exactly as approved", () => {
    expect(followUpTextBody("t1", input)).toBe("Hi Sarah! 👋 Madison from Maids in Black. Just tried calling about your deep cleaning quote. Is there a good time to chat, or should I text you times and pricing here? Reply STOP to opt out.");
    expect(followUpTextBody("t2", input)).toBe("Morning Sarah! Madison again. We still have a few openings this week for your deep cleaning. Our whole team is background checked and insured. Want me to grab one for you?");
    expect(followUpTextBody("offer", input)).toBe("Hi Sarah, quick one: book your first cleaning this week and I'll take $20 off. If you go weekly or every 2 weeks, it's $30 off. Want me to check times?");
    expect(followUpTextBody("last", input)).toBe("Hi Sarah, I'll stop following up so I don't crowd your phone. If you still want help with the cleaning, just reply here anytime and I'll check the schedule for you 😊");
  });
  it("without a usable first name the greeting stays natural", () => {
    const noName = { firstName: null, service: "cleaning" };
    expect(followUpTextBody("t1", noName)).toMatch(/^Hi! 👋 Madison from Maids in Black\. Just tried calling about your cleaning quote\./);
    expect(followUpTextBody("t2", noName)).toMatch(/^Morning! Madison again\./);
    expect(followUpTextBody("offer", noName)).toMatch(/^Hi there, quick one:/);
    expect(followUpTextBody("last", noName)).toMatch(/^Hi there, I'll stop following up/);
  });
  it("first names and services are cleaned up; odd values fall back", () => {
    expect(leadFirstName("sarah j.")).toBe("Sarah");
    expect(leadFirstName("  MARY-ANN Smith")).toBe("Mary-ann");
    for (const bad of [null, "", "Unknown", "Thumbtack Lead", "+1 215 555 0101", "J", "Customer"]) expect(leadFirstName(bad)).toBeNull();
    expect(serviceWords("Deep Cleaning")).toBe("deep cleaning");
    expect(serviceWords("Move-out")).toBe("move-out cleaning");
    expect(serviceWords(null)).toBe("cleaning");
    expect(serviceWords("x".repeat(60))).toBe("cleaning");
  });
  it("every text fits one database row (640 characters) even with the longest name and service", () => {
    for (const step of ["t1", "t2", "offer", "last"] as const) expect(followUpTextBody(step, { firstName: "A".repeat(20), service: "b".repeat(40) }).length).toBeLessThan(400);
  });
});

describe("STOP words (the whole message only)", () => {
  it("recognises opt-outs", () => {
    for (const text of ["STOP", " stop ", "Stop.", "stop!", "STOP ALL", "Unsubscribe", "opt out", "Opt-out", "remove me", "stop texting me", "End texts"]) expect(isOptOutText(text)).toBe(true);
  });
  it("does not treat normal messages (or cancel) as an opt-out", () => {
    for (const text of ["please stop by tomorrow", "cancel", "Cancel my cleaning", "can you stop at 3?", "", "STOPPED", null, 42]) expect(isOptOutText(text)).toBe(false);
  });
});

describe("timing (Mon–Sat 8 AM – 7 PM Eastern)", () => {
  it("splits the offer day by the phone's last digit", () => {
    expect(offerVariant(DAY2_PHONE)).toBe("day2");
    expect(offerVariant(DAY5_PHONE)).toBe("day5");
  });
  it("plans each step as approved; Sunday moves to Monday 8 AM", () => {
    expect(stepPlannedAt("t1", START, "day2", null)).toBeNull();
    expect(stepPlannedAt("t1", START, "day2", et(8, 10, 20))).toBe(et(8, 10, 25));
    expect(stepPlannedAt("t1", START, "day2", et(8, 18, 58))).toBe(et(9, 8)); // 7:03 PM is closed → next morning
    expect(stepPlannedAt("t2", START, "day2", null)).toBe(et(9, 10, 30));
    expect(stepPlannedAt("offer", START, "day2", null)).toBe(et(10, 11));
    expect(stepPlannedAt("offer", START, "day5", null)).toBe(et(14, 8)); // day 5 is Sunday → Monday 8 AM
    expect(stepPlannedAt("last", START, "day2", null)).toBe(et(15, 10, 30));
  });
  it("each step's window closes when the next one is due; the last closes with the 7-day plan", () => {
    expect(stepWindowEndsAt("t1", START, "day2")).toBe(et(9, 10, 30));
    expect(stepWindowEndsAt("t2", START, "day2")).toBe(et(10, 11));
    expect(stepWindowEndsAt("offer", START, "day2")).toBe(et(15, 10, 30));
    expect(stepWindowEndsAt("last", START, "day2")).toBe(callPlanEndsAt(START));
  });
  it("goes through the steps in order", () => {
    expect(nextStep(done())).toBe("t1");
    expect(nextStep(done("t1"))).toBe("t2");
    expect(nextStep(done("t1", "t2", "offer"))).toBe("last");
    expect(nextStep(done("t1", "t2", "offer", "last"))).toBeNull();
  });
});

describe("the decision for one lead", () => {
  it("text 1 waits for an unanswered call, then goes 5 minutes after it", () => {
    expect(decideFollowUpText(facts(), et(8, 11))).toEqual({ step: "t1", action: "wait", reason: "waiting_for_first_call" });
    expect(decideFollowUpText(facts({ attempts: [missedCall] }), et(8, 10, 22))).toEqual({ step: "t1", action: "wait", reason: "not_due" });
    expect(decideFollowUpText(facts({ attempts: [missedCall] }), et(8, 10, 30))).toEqual({ step: "t1", action: "send", dueAtMs: et(8, 10, 25) });
  });
  it("a ringing call, an office-side miss or a call before the lead arrived does not count as unanswered", () => {
    for (const attempt of [call({ startedAtMs: et(8, 10, 20), outcome: "pending" }), call({ startedAtMs: et(8, 10, 20), outcome: "office_missed" }), call({ startedAtMs: et(7, 15) })]) {
      expect(decideFollowUpText(facts({ attempts: [attempt] }), et(8, 12)).action).toBe("wait");
    }
  });
  it("text 1 is skipped when no call went unanswered before text 2 is due", () => {
    expect(decideFollowUpText(facts(), et(9, 10, 30))).toEqual({ step: "t1", action: "skip", reason: "no_unanswered_call", dueAtMs: null });
  });
  it("text 2 goes day 1 at 10:30, waits after noon and after hours, and is skipped once the offer is due", () => {
    const f = facts({ doneSteps: done("t1") });
    expect(decideFollowUpText(f, et(9, 10, 29)).action).toBe("wait");
    expect(decideFollowUpText(f, et(9, 10, 35))).toEqual({ step: "t2", action: "send", dueAtMs: et(9, 10, 30) });
    expect(decideFollowUpText(f, et(9, 13))).toEqual({ step: "t2", action: "wait", reason: "after_noon" });
    expect(decideFollowUpText(f, et(9, 19, 30))).toEqual({ step: "t2", action: "wait", reason: "office_closed" });
    expect(decideFollowUpText(f, et(10, 10, 55)).action).toBe("send"); // next morning, still before the offer
    expect(decideFollowUpText(f, et(10, 11))).toEqual({ step: "t2", action: "skip", reason: "too_late", dueAtMs: et(9, 10, 30) });
  });
  it("the offer goes on day 2 or day 5; the last text on day 7; then the plan is finished", () => {
    expect(decideFollowUpText(facts({ doneSteps: done("t1", "t2") }), et(10, 11, 5)).action).toBe("send");
    expect(decideFollowUpText(facts({ phoneKey: DAY5_PHONE, doneSteps: done("t1", "t2") }), et(10, 11, 5))).toEqual({ step: "offer", action: "wait", reason: "not_due" });
    expect(decideFollowUpText(facts({ phoneKey: DAY5_PHONE, doneSteps: done("t1", "t2") }), et(14, 8, 5)).action).toBe("send");
    expect(decideFollowUpText(facts({ doneSteps: done("t1", "t2", "offer") }), et(15, 10, 35)).action).toBe("send");
    expect(decideFollowUpText(facts({ doneSteps: done("t1", "t2", "offer") }), et(15, 19, 0)).action).toBe("skip");
    expect(decideFollowUpText(facts({ doneSteps: done("t1", "t2", "offer", "last") }), et(15, 10, 35))).toEqual({ step: null, action: "wait", reason: "finished" });
  });
  it("never within 3 hours of any text we sent, and at most one automatic text a day", () => {
    const f = facts({ doneSteps: done("t1") });
    const ours: ConversationMessage = { from: "us", atMs: et(9, 8), text: "Hi from staff" };
    expect(decideFollowUpText({ ...f, messages: [ours] }, et(9, 10, 35))).toEqual({ step: "t2", action: "wait", reason: "recent_text" });
    expect(decideFollowUpText({ ...f, lastAutoTextAtMs: et(9, 8, 30) }, et(9, 10, 35))).toEqual({ step: "t2", action: "wait", reason: "one_per_day" });
    expect(decideFollowUpText({ ...f, lastAutoTextAtMs: et(8, 10, 25) }, et(9, 10, 35)).action).toBe("send"); // yesterday's text 1 is fine
  });
  it("stops the whole plan: booked, opted out, not interested, talked, callback, replied, called us", () => {
    const now = et(9, 10, 35);
    const base = facts({ doneSteps: done("t1"), attempts: [missedCall] });
    const cases: Array<[Partial<LeadTextFacts>, string]> = [
      [{ isBooked: true }, "booked"],
      [{ optedOut: true }, "opted_out"],
      [{ messages: [{ from: "customer", atMs: et(8, 9), text: "STOP" }] }, "opted_out"],
      [{ isLost: true }, "not_interested"],
      [{ attempts: [call({ startedAtMs: et(8, 10, 20), result: "not_interested" })] }, "not_interested"],
      [{ attempts: [call({ startedAtMs: et(8, 10, 20), outcome: "answered", durationSec: 120 })] }, "talked"],
      [{ attempts: [missedCall, call({ startedAtMs: et(8, 15), result: "voicemail", callbackAtMs: et(9, 15) })] }, "callback_set"],
      [{ messages: [{ from: "customer", atMs: et(8, 12), text: "Can you do Friday?" }] }, "replied"],
      [{ attempts: [missedCall, call({ startedAtMs: et(8, 14), direction: "incoming", outcome: "no_answer" })] }, "called_us"],
    ];
    for (const [partial, reason] of cases) {
      expect(stopReason({ ...base, ...partial }, now)).toBe(reason);
      expect(decideFollowUpText({ ...base, ...partial }, now)).toMatchObject({ step: "t2", action: "skip", reason });
    }
  });
  it("the customer's own first message (before we reached out) is not a reply", () => {
    const f = facts({ doneSteps: done("t1"), attempts: [missedCall], messages: [{ from: "customer", atMs: et(8, 9, 59), text: "I need a quote for a 3 bed" }] });
    expect(stopReason(f, et(9, 10, 35))).toBeNull();
    expect(decideFollowUpText(f, et(9, 10, 35)).action).toBe("send");
  });
});

describe("settings and conversation reading", () => {
  it("test numbers and mode are normalized", () => {
    expect(parseTestPhones("(215) 555-0101, +1 215 555 0102; 123\n2155550101")).toEqual(["2155550101", "2155550102"]);
    expect(parseTestPhones(null)).toEqual([]);
    expect(parseMode("on")).toBe("on");
    expect(parseMode("preview")).toBe("preview");
    for (const value of ["ON", "", null, "yes"]) expect(parseMode(value)).toBe("off");
  });
  it("reads customer and our messages from the stored history", () => {
    const history = JSON.stringify([
      { role: "user", content: "Hi", ts: 1000 },
      { role: "assistant", content: "Hello", ts: 2000 },
      { role: "admin", content: "Staff text", timestamp: new Date(3000).toISOString() },
      { role: "system", content: "note", ts: 4000 },
      { role: "customer", content: "STOP" },
    ]);
    expect(conversationMessages(history)).toEqual([{ from: "customer", atMs: 1000, text: "Hi" }, { from: "us", atMs: 2000, text: "Hello" }, { from: "us", atMs: 3000, text: "Staff text" }]);
    expect(conversationMessages("not json")).toEqual([]);
  });
});

describe("scope (owner-approved Phase B1)", () => {
  it("the rules file sends nothing and reads no database", () => {
    const source = readFileSync("server/leads/leadFollowUpTexts.ts", "utf8");
    expect(source).not.toMatch(/sendSms|openphone|twilio|fetch\(|drizzle|execute\(/i);
  });
  it("the job sends only through the function it is given, from the default line", () => {
    const job = readFileSync("server/leads/leadFollowUpTextJob.ts", "utf8");
    expect(job).not.toMatch(/from "\.\.\/openphone"|from "\.\/openphone"|twilio|stripe/i);
    expect(job.match(/deps\.sendSms\(/g)).toHaveLength(1);
    expect(job).toMatch(/deps\.sendSms\(\{ to: `\+1\$\{key\}`, content: body \}\)/);
  });
  it("STOP to a main line is recorded once, best-effort, never for Thumbtack relays", () => {
    const webhooks = readFileSync("server/webhooks.ts", "utf8");
    expect(webhooks.match(/recordInboundOptOutSafely\(/g)).toHaveLength(1);
    expect(webhooks).toMatch(/^  if \(!ttRelayMatch\) recordInboundOptOutSafely\(db, fromPhone, rawInboundTextCs\);$/m);
    expect(webhooks).not.toMatch(/await recordInboundOptOut/);
  });
  it("the job runs every 5 minutes inside the existing scheduler; the old automatic outreach stays off", () => {
    const cron = readFileSync("server/internalCron.ts", "utf8");
    const block = cron.slice(cron.indexOf("leadFollowUpTextJob") - 400, cron.indexOf("LeadFollowUpTexts: scheduled"));
    expect(block).toMatch(/cron\.schedule\("0 \*\/5 \* \* \* \*"/);
    expect(cron.match(/runLeadFollowUpTexts\(/g)).toHaveLength(1);
    expect(readFileSync("server/followUpCron.ts", "utf8")).toMatch(/AUTOMATIC_LEAD_OUTREACH_ENABLED = false/);
    expect(readFileSync("server/nurtureCron.ts", "utf8")).toMatch(/AUTOMATIC_LEAD_OUTREACH_ENABLED = false/);
  });
  it("the admin controls are admin-only and Run now refuses when switched off", () => {
    const router = readFileSync("server/leadBoardRouter.ts", "utf8");
    for (const name of ["followUpTexts", "setFollowUpTexts", "runFollowUpTextsNow"]) expect(router).toMatch(new RegExp(`${name}: adminAgentProcedure`));
    expect(router.slice(router.indexOf("runFollowUpTextsNow:"))).toMatch(/mode === "off"/);
  });
  it("migration 0087 is the last one, has the exact hash and creates one table only", () => {
    const manifest = JSON.parse(readFileSync("server/versioned-migrations/manifest.json", "utf8"));
    const ids = manifest.migrations.map((m: { id: string }) => m.id);
    // Found by id (later migrations, e.g. 0088/0089 Instinct memory, come after it).
    expect(ids.indexOf("0087_create_lead_followup_texts")).toBe(ids.indexOf("0086_create_lead_call_attempts") + 1);
    const entry = manifest.migrations.find((m: { id: string }) => m.id === "0087_create_lead_followup_texts");
    const sqlText = readFileSync(`server/versioned-migrations/${entry.sqlFile}`, "utf8");
    expect(entry).toMatchObject({ mode: "create-table", replayMode: "verified-idempotent", sha256: createHash("sha256").update(sqlText).digest("hex") });
    const post = JSON.parse(readFileSync(`server/versioned-migrations/${entry.postconditionsFile}`, "utf8"));
    expect(post.table).toBe("lead_followup_texts");
    expect(sqlText).toMatch(/CREATE TABLE IF NOT EXISTS `lead_followup_texts`/);
    expect(sqlText).toMatch(/UNIQUE KEY uq_lft_phone_plan_step \(leadPhone, planStartMs, step\)/);
    const body = sqlText.split("\n").filter(line => !line.startsWith("--")).join("\n");
    expect(body).not.toMatch(/\b(ALTER|DROP|INSERT|UPDATE|DELETE)\b/i);
    const columns = Array.from(body.matchAll(/^\s+`?(\w+)`? (?:BIGINT|INT|VARCHAR)/gm)).map(m => m[1]);
    expect(columns).toEqual(post.columns.map((c: { name: string }) => c.name));
  });
});
