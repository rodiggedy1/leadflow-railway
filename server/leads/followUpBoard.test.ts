// "Follow-ups right now" (step 1): the pure rules. Invented people and 555 numbers. The card must say the same thing the
// sending jobs would do, so each case is also checked against the jobs' own decision functions.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { easternToMs, type LeadCallAttempt } from "./leadFollowUpRules";
import { decideFollowUpText, followUpTextBody, type ConversationMessage, type FollowUpStep } from "./leadFollowUpTexts";
import { decideNudge, type NudgeRow } from "./conversationFollowUps";
import type { ThreadMessage } from "./conversationThread";
import type { LeadSessionFacts } from "./leadCallStore";
import { followUpColumn, followUpsForMaya, mergeFollowUps, nextNudgeFor, nextTextFor, rowWords, summarizeFollowUps, type FollowUpPerson } from "./followUpBoard";

// Tue 2026-12-08 … (Eastern)
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const MIN = 60_000, HOUR = 3_600_000;
const PHONE = "2155550102"; // even last digit: offer on day 2
const START = et(8, 10);

function lead(partial: Partial<LeadSessionFacts> = {}): LeadSessionFacts & { createdAtMs: number } {
  return { id: 41, leadPhone: `+1${PHONE}`, leadName: "Ivy Test", leadSource: "thumbtack", stage: "NEW", isBooked: false, optedOut: false, lostReason: null,
    customerSpokeLast: false, lastCustomerMessageAtMs: null, createdAtMs: START, serviceType: "Deep Cleaning", bedrooms: "3", bathrooms: "2", quotedPrice: null, address: null,
    ...partial } as LeadSessionFacts & { createdAtMs: number };
}
function call(startedAtMs: number, partial: Partial<LeadCallAttempt> = {}): LeadCallAttempt {
  return { callKey: `quo:${startedAtMs}`, source: "quo", direction: "outgoing", startedAtMs, durationSec: null, outcome: "no_answer", result: null, callbackAtMs: null, agentName: null, ...partial };
}
const noFacts = { isBooked: false, isLost: false, optedOut: false, messages: [] as ConversationMessage[] };
type Row = { step: FollowUpStep; status: string; at: number };
const textInput = (partial: { rows?: Row[]; attempts?: LeadCallAttempt[]; facts?: typeof noFacts; lastAutoTextAtMs?: number | null } = {}) => ({
  lead: lead(), key: PHONE, planStartMs: START, rows: partial.rows ?? [], attempts: partial.attempts ?? [], facts: partial.facts ?? noFacts, lastAutoTextAtMs: partial.lastAutoTextAtMs ?? null,
});
/** What the real job decides at a time (the card must agree). */
const jobDecides = (input: ReturnType<typeof textInput>, now: number) => decideFollowUpText({
  phoneKey: PHONE, planStartMs: START, doneSteps: new Set(input.rows.map(r => r.step)), attempts: input.attempts, isBooked: input.facts.isBooked, isLost: input.facts.isLost,
  optedOut: input.facts.optedOut, messages: input.facts.messages, lastAutoTextAtMs: input.lastAutoTextAtMs,
}, now);

describe("columns (New York days)", () => {
  const now = et(8, 13);
  it("next hour, later today, tomorrow, this week and later", () => {
    expect(followUpColumn(now, now)).toBe("hour");
    expect(followUpColumn(now + 59 * MIN, now)).toBe("hour");
    expect(followUpColumn(et(8, 18), now)).toBe("today");
    expect(followUpColumn(et(9, 10, 30), now)).toBe("tomorrow");
    expect(followUpColumn(et(11, 11), now)).toBe("later");
    expect(followUpColumn(null, now)).toBe("today"); // Text 1 waiting on an unanswered call
  });
  it("late at night, the next morning is tomorrow, not the next hour", () => {
    expect(followUpColumn(et(9, 8), et(8, 23))).toBe("tomorrow");
  });
});

describe("Madison's 4 texts (never replied): the card agrees with the job", () => {
  it("Text 1 waits for an unanswered call, then is due 5 minutes after it, word for word", () => {
    const waiting = nextTextFor(textInput(), et(8, 10, 1))!;
    expect(waiting).toMatchObject({ plan: "never", nextLabel: "Text 1 of 4", nextAtMs: null, hold: "after an unanswered call", column: "today" });
    expect(jobDecides(textInput(), et(8, 10, 1))).toMatchObject({ action: "wait", reason: "waiting_for_first_call" });

    const input = textInput({ attempts: [call(et(8, 10, 2))] });
    const planned = nextTextFor(input, et(8, 10, 3))!;
    expect(planned.nextAtMs).toBe(et(8, 10, 7));
    expect(planned.column).toBe("hour");
    expect(planned.nextBody).toBe(followUpTextBody("t1", { firstName: "Ivy", service: "deep cleaning" }));
    expect(jobDecides(input, et(8, 10, 3))).toMatchObject({ action: "wait", reason: "not_due" });
    // At the time the card shows, the job sends it.
    expect(jobDecides(input, planned.nextAtMs!)).toMatchObject({ action: "send", step: "t1" });
    expect(nextTextFor(input, et(8, 10, 8))).toMatchObject({ nextAtMs: et(8, 10, 8), column: "hour" }); // due now
  });
  it("after Text 1, Text 2 is the next morning at 10:30, and the job sends it then", () => {
    const input = textInput({ attempts: [call(et(8, 10, 2))], rows: [{ step: "t1", status: "sent", at: et(8, 10, 7) }], lastAutoTextAtMs: et(8, 10, 7) });
    const next = nextTextFor(input, et(8, 15))!;
    expect(next).toMatchObject({ nextLabel: "Text 2 of 4", nextAtMs: et(9, 10, 30), column: "tomorrow" });
    expect(next.steps.map(s => [s.label, s.state, s.note])).toEqual([
      ["Text 1 · just tried calling", "done", "Sent"], ["Text 2 · check-in", "next", null], ["Offer text · $20 off", "later", null], ["Last text", "later", null],
    ]);
    expect(jobDecides(input, et(9, 10, 30))).toMatchObject({ action: "send", step: "t2" });
  });
  it("Text 1 that never had its call is skipped: the card shows Text 2 instead", () => {
    const next = nextTextFor(textInput(), et(9, 10, 31))!;
    expect(next.nextLabel).toBe("Text 2 of 4");
    expect(next.steps[0]).toMatchObject({ state: "skipped", note: "Skipped · no unanswered call" });
    expect(jobDecides(textInput(), et(9, 10, 31))).toMatchObject({ action: "skip", step: "t1" });
  });
  it("one text a day: a step due today after an automatic text moves to tomorrow morning", () => {
    const input = textInput({ attempts: [call(et(8, 10, 2))], rows: [{ step: "t1", status: "sent", at: et(9, 10) }, { step: "t2", status: "skipped", at: et(10, 11) }], lastAutoTextAtMs: et(10, 9) });
    // Offer is planned Thu 10 at 11:00 (day 2); an automatic text already went out today.
    const next = nextTextFor(input, et(10, 11, 5))!;
    expect(jobDecides(input, et(10, 11, 5))).toMatchObject({ action: "wait", reason: "one_per_day" });
    expect(next).toMatchObject({ nextLabel: "Offer text · 3 of 4", hold: "one text a day", nextAtMs: et(11, 8), column: "tomorrow" });
  });
  it("nobody who the rules stopped is shown", () => {
    const replied = { ...noFacts, messages: [{ from: "us" as const, atMs: et(8, 10, 1), text: "Hi" }, { from: "customer" as const, atMs: et(8, 10, 30), text: "yes please" }] };
    expect(nextTextFor(textInput({ facts: replied }), et(8, 11))).toBeNull();
    expect(nextTextFor(textInput({ facts: { ...noFacts, isBooked: true } }), et(8, 11))).toBeNull();
    expect(nextTextFor(textInput({ facts: { ...noFacts, optedOut: true } }), et(8, 11))).toBeNull();
    expect(nextTextFor(textInput({ facts: { ...noFacts, isLost: true } }), et(8, 11))).toBeNull();
    expect(nextTextFor(textInput({ attempts: [call(et(8, 10, 2), { outcome: "answered", durationSec: 240 })] }), et(8, 11))).toBeNull();
  });
  it("the plan is over after the last text", () => {
    const all: Row[] = (["t1", "t2", "offer", "last"] as const).map(step => ({ step, status: "sent", at: START }));
    expect(nextTextFor(textInput({ rows: all }), et(15, 12))).toBeNull();
  });
});

describe("AI follow-ups (went quiet): the card agrees with the job", () => {
  const msg = (from: "us" | "customer", atMs: number, text: string): ThreadMessage => ({ from, atMs, text, id: null });
  const quietAfterPrice = [msg("us", et(8, 10, 1), "Hi! Thanks for reaching out"), msg("customer", et(8, 10, 10), "3 bed 2 bath please"), msg("us", et(8, 10, 20), "Your price is $189")];
  const nudgeInput = (partial: { rows?: NudgeRow[]; openFollowUp?: boolean; messages?: ThreadMessage[] } = {}) => ({
    lead: lead(), messages: partial.messages ?? quietAfterPrice, isBooked: false, isLost: false, optedOut: false, openFollowUp: partial.openFollowUp ?? false,
    rows: partial.rows ?? [], sinceMs: et(1, 0),
  });
  it("follow-up 1 is two hours after the price, and the job writes it then", () => {
    const next = nextNudgeFor(nudgeInput(), et(8, 11))!;
    expect(next).toMatchObject({ plan: "quiet", nextLabel: "Follow-up 1 of 3", nextAtMs: et(8, 12, 20), nextBody: null, column: "today" });
    expect(nextNudgeFor(nudgeInput(), et(8, 11, 30))!.column).toBe("hour");
    expect(next.detail).toMatchObject({ quietSinceMs: et(8, 10, 20), quietStage: "after_price" });
    expect(decideNudge({ ...nudgeInput(), paused: false }, et(8, 12, 20))).toMatchObject({ action: "write", step: "c1" });
  });
  it("quiet hours: due at night means 9 AM the next day", () => {
    const late = [msg("us", et(8, 19, 1), "Hi"), msg("customer", et(8, 19, 10), "how much"), msg("us", et(8, 19, 30), "It's $189")];
    const next = nextNudgeFor(nudgeInput({ messages: late }), et(8, 21, 45))!;
    expect(decideNudge({ ...nudgeInput({ messages: late }), paused: false }, et(8, 21, 45))).toMatchObject({ action: "wait", reason: "not_due" });
    // Follow-up 1's window closes 6 hours after the price (1:30 AM), so the job skips it and follow-up 2 goes out at 10 AM.
    expect(decideNudge({ ...nudgeInput({ messages: late }), paused: false }, et(9, 9))).toMatchObject({ action: "skip", step: "c1", reason: "too_late" });
    expect(decideNudge({ ...nudgeInput({ messages: late, rows: [{ planStartMs: et(8, 19, 30), step: "c1", status: "skipped", reason: "too_late", at: et(9, 9) }] }), paused: false }, et(9, 10)))
      .toMatchObject({ action: "write", step: "c2" });
    expect(next).toMatchObject({ nextLabel: "Follow-up 2 of 3", nextAtMs: et(9, 10), column: "tomorrow" });
    expect(next.steps[0]).toMatchObject({ state: "skipped", note: "Skipped · too late" });
  });
  it("a saved follow-up date takes over (no AI follow-up shown)", () => {
    expect(nextNudgeFor(nudgeInput({ openFollowUp: true }), et(8, 12, 30))).toBeNull();
  });
  it("a customer still waiting on us is not a silence", () => {
    expect(nextNudgeFor(nudgeInput({ messages: quietAfterPrice.slice(0, 2) }), et(8, 12))).toBeNull();
  });
  it("after follow-up 1, follow-up 2 is next morning at 10", () => {
    const next = nextNudgeFor(nudgeInput({ rows: [{ planStartMs: et(8, 10, 20), step: "c1", status: "sent", reason: null, at: et(8, 12, 20) }] }), et(8, 15))!;
    expect(next).toMatchObject({ nextLabel: "Follow-up 2 of 3", nextAtMs: et(9, 10), column: "tomorrow" });
    expect(next.steps[0]).toMatchObject({ state: "done", note: "Sent" });
  });
});

describe("one line per person", () => {
  const person = (partial: Partial<FollowUpPerson>): FollowUpPerson => ({
    key: "k", sessionId: 1, name: "Test Person", phone: PHONE, source: null, plan: "never", column: "today", nextLabel: "Text 1 of 4", nextAtMs: et(8, 15), hold: null,
    nextBody: null, steps: [], detail: { receivedAtMs: START }, serviceType: null, bedrooms: null, bathrooms: null, address: null, ...partial,
  });
  it("came back beats a follow-up date, which beats automatic texts; otherwise the soonest", () => {
    const now = et(8, 13);
    expect(mergeFollowUps([person({ plan: "quiet", nextAtMs: et(8, 14) }), person({ plan: "never", nextAtMs: et(8, 16) })], now)[0].plan).toBe("quiet");
    expect(mergeFollowUps([person({ plan: "never", nextAtMs: et(8, 13, 5) }), person({ plan: "date", nextAtMs: et(9, 10) })], now)).toHaveLength(1);
    expect(mergeFollowUps([person({ plan: "never", nextAtMs: et(8, 13, 5) }), person({ plan: "date", nextAtMs: et(9, 10) })], now)[0].plan).toBe("date");
    expect(mergeFollowUps([person({ plan: "date" }), person({ column: "back", nextLabel: "Replied" })], now)[0].column).toBe("back");
    expect(mergeFollowUps([person({ phone: "2155550111", nextAtMs: et(8, 18) }), person({ phone: "2155550112", nextAtMs: et(8, 14) })], now).map(p => p.phone)).toEqual(["2155550112", "2155550111"]);
  });
  it("counts: in follow-ups, due today and came back", () => {
    const now = et(8, 13);
    const board = summarizeFollowUps([person({ column: "hour" }), person({ column: "tomorrow" }), person({ column: "back" })], { texts: "off", conversations: "preview" }, now);
    expect(board.counts).toEqual({ inFollowUps: 2, dueToday: 1, cameBack: 1 });
    const maya = followUpsForMaya(board);
    expect(maya.switches).toEqual({ "Never replied texts": "off (nothing is sent)", "Went-quiet follow-ups": "preview (nothing is sent)" });
    expect(maya.next).toHaveLength(2);
    // Owner, 2026-12-27: "Remove the caps that hide data": everyone coming up, 60 in, 60 out.
    const many = summarizeFollowUps(Array.from({ length: 60 }, (_, i) => person({ column: "tomorrow", phone: `21555${String(i).padStart(5, "0")}` })), { texts: "off", conversations: "off" }, now);
    expect(followUpsForMaya(many).next).toHaveLength(60);
  });
  it("row words", () => {
    expect(rowWords("preview", "preview_mode")).toEqual({ state: "done", note: "Preview only · not sent" });
    expect(rowWords("skipped", "too_late")).toEqual({ state: "skipped", note: "Skipped · too late" });
    expect(rowWords("failed", "send_failed")).toEqual({ state: "skipped", note: "Didn't go out" });
  });
});

describe("read-only (scope checks)", () => {
  const source = readFileSync("server/leads/followUpBoard.ts", "utf8");
  it("the reader never writes, sends or calls", () => {
    expect(source).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE)\b/);
    expect(source).not.toMatch(/sendSms|appendToConversation|setLeadFollowUp|finishLeadFollowUp|claimStep|claimRow|writeNudge|startCall|openphone/);
  });
  it("Maya's tool is read-only and only reads the board", () => {
    const tools = readFileSync("server/maya/tools.ts", "utf8");
    expect(tools).toMatch(/"show_lead_pipeline", "show_follow_ups", /); // in the READ_ONLY list
    const branch = tools.slice(tools.indexOf('case "show_follow_ups"'), tools.indexOf('case "attach_photos"'));
    expect(branch).toContain("readFollowUpBoard");
    expect(branch).not.toMatch(/send|insert|update|delete/i);
  });
  it("the card has no buttons that change anything (step 2 is separate)", () => {
    const card = readFileSync("client/src/baseboard/FollowUpsCard.tsx", "utf8");
    expect(card).not.toMatch(/useMutation|>\s*(Send now|Skip|Pause|Remove)\s*</);
    expect(card).toContain("trpc.leadBoard.followUps.useQuery");
  });
  it("the sending jobs only gained exports (their rules are untouched)", () => {
    const job = readFileSync("server/leads/leadFollowUpTextJob.ts", "utf8");
    expect(job).toContain("export async function readPhoneFacts(db: Executor, phoneKeys: string[], sinceMs: number, starts?: Map<string, number>)");
    expect(job).toContain("export async function readTextRows(db: Executor, phoneKeys: string[])");
  });
});
