import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  actNowRank, callDueAt, callPlanEndsAt, classifyBridgeCall, classifyQuoCall, easternToMs, easternWallTime, formatDue, isOfficeOpen,
  leadBoardState, nextOfficeTime, type LeadCallAttempt, type LeadFacts,
} from "./leadFollowUpRules";
import { quoCallAttempt, leadPhoneKey } from "./leadCallStore";
import { boardEntry } from "../leadBoardRouter";

// Fixed dates (Eastern time): Tue 2026-12-08 is a weekday, Sat 2026-12-12, Sun 2026-12-13.
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const MIN = 60_000, HOUR = 3_600_000;

function call(partial: Partial<LeadCallAttempt> & { startedAtMs: number }): LeadCallAttempt {
  return { callKey: `quo:${partial.startedAtMs}`, source: "quo", direction: "outgoing", durationSec: null, outcome: "no_answer", result: null, callbackAtMs: null, agentName: null, ...partial };
}
function facts(partial: Partial<LeadFacts> = {}): LeadFacts {
  return { receivedAtMs: et(8, 10), isBooked: false, isLost: false, optedOut: false, customerSpokeLast: false, lastCustomerMessageAtMs: null, attempts: [], ...partial };
}

describe("office hours (Mon–Sat 8 AM – 7 PM Eastern)", () => {
  it("converts Eastern wall time both ways, including summer time", () => {
    expect(easternWallTime(et(8, 10, 30))).toMatchObject({ year: 2026, month: 12, day: 8, hour: 10, minute: 30, weekday: 2 });
    const july = easternToMs(2026, 7, 15, 9, 0);
    expect(new Date(july).toISOString()).toBe("2026-07-15T13:00:00.000Z");
    expect(new Date(et(8, 9)).toISOString()).toBe("2026-12-08T14:00:00.000Z");
  });
  it("is open 8:00–18:59 Monday to Saturday and closed on Sunday", () => {
    expect(isOfficeOpen(et(8, 8))).toBe(true);
    expect(isOfficeOpen(et(8, 7, 59))).toBe(false);
    expect(isOfficeOpen(et(8, 18, 59))).toBe(true);
    expect(isOfficeOpen(et(8, 19))).toBe(false);
    expect(isOfficeOpen(et(12, 12))).toBe(true); // Saturday
    expect(isOfficeOpen(et(13, 12))).toBe(false); // Sunday
  });
  it("moves a time outside hours to the next opening", () => {
    expect(nextOfficeTime(et(8, 12))).toBe(et(8, 12));
    expect(nextOfficeTime(et(8, 6))).toBe(et(8, 8));
    expect(nextOfficeTime(et(8, 21))).toBe(et(9, 8));
    expect(nextOfficeTime(et(12, 20))).toBe(et(14, 8)); // Saturday night → Monday
    expect(nextOfficeTime(et(13, 11))).toBe(et(14, 8)); // Sunday → Monday
  });
});

describe("call plan: #1 now, #2 +3h, #3 next day 10 AM, #4 day 3, #5 day 7", () => {
  const received = et(8, 10); // Tuesday 10 AM
  it("schedules each call inside office hours", () => {
    expect(callDueAt(1, received, null)).toBe(received);
    expect(callDueAt(2, received, et(8, 10, 5))).toBe(et(8, 13, 5));
    expect(callDueAt(3, received, et(8, 13, 10))).toBe(et(9, 10));
    expect(callDueAt(4, received, et(9, 10))).toBe(et(11, 10));
    expect(callDueAt(5, received, et(11, 10))).toBe(et(15, 10)); // day 7 = Tuesday 15th
  });
  it("moves the 2nd call to the next morning when +3h is after 7 PM", () => {
    expect(callDueAt(2, et(8, 17), et(8, 17, 30))).toBe(et(9, 8));
  });
  it("lead arriving Saturday night is first due Monday 8 AM", () => {
    expect(callDueAt(1, et(12, 21), null)).toBe(et(14, 8));
  });
  it("a day-7 call that falls on Sunday moves to Monday 8 AM, and the plan ends that evening", () => {
    const sundayDay7 = et(6, 9); // Sunday Dec 6 +7 days = Sunday Dec 13
    expect(callDueAt(5, sundayDay7, et(9, 10))).toBe(et(14, 8));
    expect(callPlanEndsAt(sundayDay7)).toBe(et(14, 19));
  });
  it("never plans two calls within an hour", () => {
    expect(callDueAt(3, et(8, 18), et(9, 9, 45))).toBe(et(9, 10, 45));
  });
});

describe("call outcomes", () => {
  it("classifies Quo calls", () => {
    expect(classifyQuoCall({ status: "ringing", answeredAtMs: null, durationSec: null, completed: false })).toBe("pending");
    expect(classifyQuoCall({ status: "busy", answeredAtMs: null, durationSec: 0, completed: true })).toBe("busy");
    expect(classifyQuoCall({ status: "no-answer", answeredAtMs: null, durationSec: 0, completed: true })).toBe("no_answer");
    expect(classifyQuoCall({ status: "missed", answeredAtMs: null, durationSec: 0, completed: true })).toBe("no_answer");
    expect(classifyQuoCall({ status: "canceled", answeredAtMs: null, durationSec: 0, completed: true })).toBe("failed");
    expect(classifyQuoCall({ status: "completed", answeredAtMs: null, durationSec: 20, completed: true })).toBe("no_answer");
    expect(classifyQuoCall({ status: "completed", answeredAtMs: 1, durationSec: 30, completed: true })).toBe("short");
    expect(classifyQuoCall({ status: "completed", answeredAtMs: 1, durationSec: 45, completed: true })).toBe("answered");
  });
  it("classifies office-bridge calls; office-side misses are not calls to the lead", () => {
    const base = { customerCallStartedAtMs: null, completedAtMs: null, createdAtMs: et(8, 10) };
    const later = et(8, 12);
    expect(classifyBridgeCall({ ...base, state: "failed", failureCode: "office_no-answer" }, later).outcome).toBe("office_missed");
    expect(classifyBridgeCall({ ...base, state: "cancelled", failureCode: "office_hung_up_before_connection" }, later).outcome).toBe("office_missed");
    expect(classifyBridgeCall({ ...base, state: "failed", failureCode: "customer_no-answer" }, later).outcome).toBe("no_answer");
    expect(classifyBridgeCall({ ...base, state: "failed", failureCode: "customer_busy" }, later).outcome).toBe("busy");
    expect(classifyBridgeCall({ ...base, state: "completed", failureCode: null, customerCallStartedAtMs: et(8, 10), completedAtMs: et(8, 10) + 40_000 }, later)).toEqual({ outcome: "short", durationSec: 40 });
    expect(classifyBridgeCall({ ...base, state: "completed", failureCode: null, customerCallStartedAtMs: et(8, 10), completedAtMs: et(8, 10) + 5 * MIN }, later)).toEqual({ outcome: "answered", durationSec: 300 });
    expect(classifyBridgeCall({ ...base, state: "customer_ringing", failureCode: null }, et(8, 10, 2)).outcome).toBe("pending");
    expect(classifyBridgeCall({ ...base, state: "customer_ringing", failureCode: null, customerCallStartedAtMs: et(8, 10) }, later).outcome).toBe("no_answer");
  });
  it("reads the lead's number and direction from Quo webhook fields", () => {
    expect(quoCallAttempt({ id: "AC1", direction: "outgoing", to: ["+1 (215) 555-0101"], createdAt: "2026-12-08T15:00:00Z" }, "call.initiated"))
      .toMatchObject({ callKey: "quo:AC1", leadPhone: "2155550101", direction: "outgoing", outcome: "pending", startedAtMs: Date.parse("2026-12-08T15:00:00Z") });
    expect(quoCallAttempt({ id: "AC2", direction: "incoming", from: "+12155550101", status: "completed", answeredAt: "2026-12-08T15:00:05Z", duration: 120 }, "call.completed"))
      .toMatchObject({ direction: "incoming", outcome: "answered", durationSec: 120 });
    expect(quoCallAttempt({ id: "AC3", direction: "incoming", from: "+12028519290" }, "call.ringing")).toBeNull(); // our own automated line
    expect(quoCallAttempt({ direction: "outgoing", to: "+12155550101" }, "call.initiated")).toBeNull();
    expect(leadPhoneKey("+1 215-555-0101")).toBe("2155550101");
    expect(leadPhoneKey("555")).toBeNull();
  });
});

describe("lead list groups", () => {
  const received = et(8, 10);
  it("a new lead is Act now (not called yet) with a waiting timer", () => {
    const state = leadBoardState(facts(), et(8, 10, 4));
    expect(state).toMatchObject({ group: "act_now", actNowReason: "new_not_called", callCount: 0, waitingSinceMs: received, nextCall: { number: 1, dueAtMs: received } });
  });
  it("a lead that arrived at night waits in follow-up until 8 AM", () => {
    const state = leadBoardState(facts({ receivedAtMs: et(8, 22) }), et(8, 23));
    expect(state.group).toBe("follow_up");
    expect(state.label).toBe("1st call tomorrow 8:00 AM");
  });
  it("after one unanswered call the 2nd call is due 3 hours later", () => {
    const attempts = [call({ startedAtMs: et(8, 10, 5) })];
    expect(leadBoardState(facts({ attempts }), et(8, 12))).toMatchObject({ group: "follow_up", callCount: 1, label: "2nd call today 1:05 PM" });
    expect(leadBoardState(facts({ attempts }), et(8, 13, 10))).toMatchObject({ group: "act_now", actNowReason: "call_due", label: "2nd call due" });
  });
  it("office-side misses of the bridge do not count as calls", () => {
    const attempts = [call({ source: "bridge", startedAtMs: et(8, 10, 5), outcome: "office_missed" })];
    expect(leadBoardState(facts({ attempts }), et(8, 10, 10))).toMatchObject({ actNowReason: "new_not_called", callCount: 0 });
  });
  it("talked → done; voicemail result keeps the plan going", () => {
    expect(leadBoardState(facts({ attempts: [call({ startedAtMs: et(8, 10, 5), outcome: "answered", durationSec: 200 })] }), et(8, 11))).toMatchObject({ group: "done", doneReason: "talked", talked: true });
    expect(leadBoardState(facts({ attempts: [call({ startedAtMs: et(8, 10, 5), outcome: "answered", durationSec: 60, result: "voicemail" })] }), et(8, 11))).toMatchObject({ group: "follow_up", talked: false, callCount: 1 });
  });
  it("a short answered call (likely voicemail) is not talked", () => {
    expect(leadBoardState(facts({ attempts: [call({ startedAtMs: et(8, 10, 5), outcome: "short", durationSec: 20 })] }), et(8, 11))).toMatchObject({ group: "follow_up", talked: false });
  });
  it("callback result: follow-up until the time, then Act now", () => {
    const attempts = [call({ startedAtMs: et(8, 10, 5), outcome: "answered", durationSec: 90, result: "callback", callbackAtMs: et(9, 15) })];
    expect(leadBoardState(facts({ attempts }), et(8, 12))).toMatchObject({ group: "follow_up", label: "Callback tomorrow 3:00 PM" });
    expect(leadBoardState(facts({ attempts }), et(9, 15, 1))).toMatchObject({ group: "act_now", actNowReason: "callback_due", waitingSinceMs: et(9, 15) });
    const voicemailLater = [...attempts, call({ startedAtMs: et(9, 15, 2), outcome: "short", result: "voicemail" })];
    expect(leadBoardState(facts({ attempts: voicemailLater }), et(9, 15, 5))).toMatchObject({ actNowReason: "callback_due" });
    const talkedLater = [...attempts, call({ startedAtMs: et(9, 15, 2), outcome: "answered", durationSec: 300 })];
    expect(leadBoardState(facts({ attempts: talkedLater }), et(9, 15, 10))).toMatchObject({ group: "done", doneReason: "talked", callbackAtMs: null });
  });
  it("a customer text with no answer for 5 minutes is Act now, even after talking", () => {
    const attempts = [call({ startedAtMs: et(8, 10, 5), outcome: "answered", durationSec: 200 })];
    const replied = facts({ attempts, customerSpokeLast: true, lastCustomerMessageAtMs: et(8, 14) });
    expect(leadBoardState(replied, et(8, 14, 3)).group).toBe("done"); // Instinct still has a few minutes
    expect(leadBoardState(replied, et(8, 14, 6))).toMatchObject({ group: "act_now", actNowReason: "replied", waitingSinceMs: et(8, 14) });
  });
  it("a missed call from the lead is Act now until we call back", () => {
    const missed = call({ direction: "incoming", startedAtMs: et(8, 11), outcome: "no_answer" });
    expect(leadBoardState(facts({ attempts: [call({ startedAtMs: et(8, 10, 5) }), missed] }), et(8, 11, 30))).toMatchObject({ actNowReason: "missed_call" });
    expect(leadBoardState(facts({ attempts: [missed, call({ startedAtMs: et(8, 11, 20) })] }), et(8, 11, 30)).actNowReason).not.toBe("missed_call");
  });
  it("booked, lost, opted out and not-interested leads are done", () => {
    expect(leadBoardState(facts({ isBooked: true, customerSpokeLast: true, lastCustomerMessageAtMs: et(8, 9) }), et(8, 12)).doneReason).toBe("booked");
    expect(leadBoardState(facts({ isLost: true }), et(8, 12)).doneReason).toBe("lost");
    expect(leadBoardState(facts({ optedOut: true }), et(8, 12)).doneReason).toBe("opted_out");
    expect(leadBoardState(facts({ attempts: [call({ startedAtMs: et(8, 10, 5), outcome: "answered", result: "not_interested" })] }), et(8, 12)).doneReason).toBe("lost");
  });
  it("after 5 calls with no answer the lead is done", () => {
    const attempts = [et(8, 10, 5), et(8, 13, 10), et(9, 10), et(11, 10), et(15, 10)].map(t => call({ startedAtMs: t }));
    expect(leadBoardState(facts({ attempts }), et(15, 11))).toMatchObject({ group: "done", doneReason: "max_attempts", callCount: 5 });
  });
  it("the plan ends after day 7 even if calls were missed", () => {
    const attempts = [call({ startedAtMs: et(8, 10, 5) })];
    expect(leadBoardState(facts({ attempts }), et(15, 18))).toMatchObject({ group: "act_now", actNowReason: "call_due" });
    expect(leadBoardState(facts({ attempts }), et(15, 19, 1))).toMatchObject({ group: "done", doneReason: "expired" });
  });
  it("a call still ringing shows in progress; after 30 minutes it counts as no answer", () => {
    const attempts = [call({ startedAtMs: et(8, 10, 5), outcome: "pending" })];
    expect(leadBoardState(facts({ attempts }), et(8, 10, 6))).toMatchObject({ group: "follow_up", label: "Call in progress", callInProgress: true });
    expect(leadBoardState(facts({ attempts }), et(8, 11))).toMatchObject({ callInProgress: false, callCount: 1 });
  });
  it("ranks replies and missed calls above new leads", () => {
    const now = et(8, 12);
    const replied = leadBoardState(facts({ customerSpokeLast: true, lastCustomerMessageAtMs: et(8, 11) }), now);
    const fresh = leadBoardState(facts(), now);
    expect(actNowRank(replied)).toBeLessThan(actNowRank(fresh));
  });
  it("formats due times in Eastern time", () => {
    expect(formatDue(et(8, 15), et(8, 12))).toBe("today 3:00 PM");
    expect(formatDue(et(9, 10), et(8, 12))).toBe("tomorrow 10:00 AM");
    expect(formatDue(et(11, 10), et(8, 12))).toBe("Fri 10:00 AM");
    expect(formatDue(et(8, 11), et(8, 12))).toBe("now");
  });
});

describe("board entry from a conversation", () => {
  const session = {
    id: 7, leadPhone: "+12155550101", leadName: "Dana", leadSource: "form", stage: "QUOTE_SENT", isBooked: false, optedOut: false, lostReason: null,
    customerSpokeLast: false, lastCustomerMessageAtMs: null, createdAtMs: et(8, 10), serviceType: null, bedrooms: null, bathrooms: null, quotedPrice: null, address: null,
  };
  it("uses the conversation's booked, lost and reply state and lists newest calls first", () => {
    const calls = [1, 2].map(i => ({ ...call({ startedAtMs: et(8, 10, i) }), sessionId: 7, leadPhone: "2155550101", resultNote: null, resultByName: null }));
    const entry = boardEntry({ receivedAtMs: et(8, 10), isBooked: false, session, calls }, et(8, 11));
    expect(entry.callCount).toBe(2);
    expect(entry.calls.map(c => c.startedAtMs)).toEqual([et(8, 10, 2), et(8, 10, 1)]);
    expect(boardEntry({ receivedAtMs: et(8, 10), isBooked: false, session: { ...session, stage: "LOST" }, calls: [] }, et(8, 11)).doneReason).toBe("lost");
    expect(boardEntry({ receivedAtMs: et(8, 10), isBooked: false, session: { ...session, isBooked: true }, calls: [] }, et(8, 11)).doneReason).toBe("booked");
    expect(boardEntry({ receivedAtMs: et(8, 10), isBooked: false, session: null, calls: [] }, et(8, 11)).actNowReason).toBe("new_not_called");
  });
});

describe("scope (owner-approved Phase A)", () => {
  it("rules and store send no texts and place no calls", () => {
    for (const file of ["server/leads/leadFollowUpRules.ts", "server/leads/leadCallStore.ts"]) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toMatch(/sendSms|sendOpenPhone|startTwilioLeadBridge|calls\.create|messages\.create|stripe/i);
    }
    // Phase B1 added admin-only automatic-text procedures at the end of the router; the board and results part sends nothing.
    const router = readFileSync("server/leadBoardRouter.ts", "utf8");
    const boardPart = router.slice(0, router.indexOf("followUpTexts: adminAgentProcedure"));
    expect(boardPart.length).toBeGreaterThan(1000);
    expect(boardPart).not.toMatch(/sendSms|sendOpenPhone|startTwilioLeadBridge|calls\.create|messages\.create|stripe/i);
  });
  it("the Quo webhooks record calls best-effort without awaiting", () => {
    const webhooks = readFileSync("server/webhooks.ts", "utf8");
    expect(webhooks.match(/^  recordQuoCallEventSafely\(db, call, event\?\.type\);$/gm)).toHaveLength(2);
    expect(webhooks).not.toMatch(/await recordQuoCallEvent/);
  });
  it("automatic lead outreach stays switched off", () => {
    expect(readFileSync("server/followUpCron.ts", "utf8")).toMatch(/AUTOMATIC_LEAD_OUTREACH_ENABLED = false/);
    expect(readFileSync("server/nurtureCron.ts", "utf8")).toMatch(/AUTOMATIC_LEAD_OUTREACH_ENABLED = false/);
  });
  it("migration 0086 is appended after 0085 with the exact hash and creates one table only", async () => {
    const { createHash } = await import("node:crypto");
    const manifest = JSON.parse(readFileSync("server/versioned-migrations/manifest.json", "utf8"));
    const ids = manifest.migrations.map((m: { id: string }) => m.id);
    const index = ids.indexOf("0086_create_lead_call_attempts");
    expect(index).toBeGreaterThan(0);
    expect(ids[index - 1]).toBe("0085_create_instinct_conversation_pauses");
    const entry = manifest.migrations[index];
    const sqlText = readFileSync(`server/versioned-migrations/${entry.sqlFile}`, "utf8");
    expect(entry).toMatchObject({ mode: "create-table", replayMode: "verified-idempotent", sha256: createHash("sha256").update(sqlText).digest("hex") });
    const post = JSON.parse(readFileSync(`server/versioned-migrations/${entry.postconditionsFile}`, "utf8"));
    expect(post.table).toBe("lead_call_attempts");
    expect(sqlText).toMatch(/CREATE TABLE IF NOT EXISTS `lead_call_attempts`/);
    const body = sqlText.split("\n").filter(line => !line.startsWith("--")).join("\n");
    expect(body).not.toMatch(/\b(ALTER|DROP|INSERT|UPDATE|DELETE)\b/i);
    expect(body).not.toMatch(/\b(TEXT|JSON|recording|transcript)\b/i);
    const columns = Array.from(body.matchAll(/^\s+(\w+) (?:BIGINT|INT|VARCHAR)/gm)).map(m => m[1]);
    expect(columns).toEqual(post.columns.map((c: { name: string }) => c.name));
  });
});

describe("Sales board lead cards show up at the bottom, when they appear (owner, 2026-12-19)", () => {
  it("texted back: the card's time is when Instinct's few minutes ran out, not the customer's text", () => {
    const state = leadBoardState(facts({ customerSpokeLast: true, lastCustomerMessageAtMs: et(8, 14) }), et(8, 14, 6));
    expect(state).toMatchObject({ actNowReason: "replied", waitingSinceMs: et(8, 14), cardAtMs: et(8, 14, 5) });
  });
  it("follow-up picked up after its due time shows when it was picked up; one set ahead shows when due", () => {
    const late = leadBoardState(facts({ followUp: { dueAtMs: et(8, 12), setAtMs: et(8, 15), reason: "check with husband", byName: null } }), et(8, 15, 1));
    expect(late).toMatchObject({ actNowReason: "follow_up_due", waitingSinceMs: et(8, 12), cardAtMs: et(8, 15) });
    const ahead = leadBoardState(facts({ followUp: { dueAtMs: et(9, 12), setAtMs: et(8, 15), reason: null, byName: "Staff" } }), et(9, 12, 1));
    expect(ahead).toMatchObject({ actNowReason: "follow_up_due", cardAtMs: et(9, 12) });
  });
  it("a callback promised for a time already passed shows when it was promised", () => {
    const attempts = [call({ startedAtMs: et(8, 16), outcome: "answered", durationSec: 90, result: "callback", callbackAtMs: et(8, 15) })];
    expect(leadBoardState(facts({ attempts }), et(8, 16, 5))).toMatchObject({ actNowReason: "callback_due", waitingSinceMs: et(8, 15), cardAtMs: et(8, 16) });
  });
  it("missed call and not-Act-now states", () => {
    const missed = leadBoardState(facts({ attempts: [call({ startedAtMs: et(8, 11), direction: "incoming", outcome: "no_answer" })] }), et(8, 11, 2));
    expect(missed).toMatchObject({ actNowReason: "missed_call", cardAtMs: et(8, 11) });
    expect(leadBoardState(facts({ isBooked: true }), et(8, 11)).cardAtMs).toBeNull();
  });
  it("the board places the card at that time (older answers without it fall back to the waiting time)", () => {
    const live = readFileSync(new URL("../../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
    expect(live).toContain("ts: entry.cardAtMs ?? entry.waitingSinceMs,");
  });
});
