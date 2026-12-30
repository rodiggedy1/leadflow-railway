// Phase 2 / Phase A (owner-approved 2026-11-29): the smallest addition to the existing SMS instructions, Claude's proposal
// format, and the draft confirmation texts. Offline, no AI calls, invented data.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SMS_HISTORY_AND_RECORDS_INSTRUCTIONS } from "./smsBookingQuoteGeneration";
import { bookingActionRecordSchema, bookingActionRequestSchema, bookingConfirmationText, isAutomaticSkipConfirmation, modelBookingActionSchema } from "../../shared/claudeBookingActions";
import { attachProposedBookingAction } from "./claudeBookingActions";

const ADDED = "\nOTHER VISIT CHANGES (";
const quote = "skip next week's cleaning";
async function attach(raw: unknown, inbound = `Hi, can we ${quote}? Thanks`) {
  let saved: any = null;
  const tx = { insert: () => ({ values: async (row: any) => { saved = JSON.parse(row.metadata); } }) };
  const ok = await attachProposedBookingAction(tx as any, { id: 7, items: [{ id: "item-1", evidenceQuote: inbound }] }, raw, inbound);
  return { ok, saved };
}
const base = { visitDate: "2026-12-05", newDate: null, newTime: null, evidenceQuote: quote };

describe("SMS instructions: one added paragraph, the rest byte-identical", () => {
  it("the existing instructions are unchanged (same text as main) and the addition comes once, at the end", () => {
    const cut = SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.indexOf(ADDED);
    expect(cut).toBeGreaterThan(0);
    const existing = SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.slice(0, cut);
    // Instinct acts (owner, 2026-12-01): the booking-action paragraph says LeadFlow makes the change and covers recurring "cancel".
    // Stopping service (owner, 2026-12-06): one cleaning only when clearly meant; words that could mean stopping → ask.
    expect(createHash("sha256").update(existing).digest("hex")).toBe("5f40605cac94ecd24c5f790c16ee201e181eee66171b334878a56f32bba6784d");
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.split(ADDED)).toHaveLength(2);
    // Recurring reschedule (owner-approved 2026-11-30): exactly one more paragraph, after this one; everything before is unchanged.
    const RECURRING = "\nRECURRING RESCHEDULE (";
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.split(RECURRING)).toHaveLength(2);
    const recurring = SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.slice(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.indexOf(RECURRING));
    expect(recurring.length).toBeLessThan(1800);
    // Owner, 2026-12-01: no question that holds the change back (unclear scope = one appointment; a short gap is fine).
    for (const phrase of ['"scope":"future"', 'Use "visit" without asking when the customer names one appointment', 'If it is unclear whether they mean one appointment or their regular schedule, use "visit"',
      "never change the whole schedule for a one-appointment request", "A new date close to another scheduled cleaning is fine: propose it", "bookingContext.scheduledVisits"]) expect(recurring).toContain(phrase);
    for (const removed of ["ask which in replyText and omit bookingAction", "fewer than 4 (weekly)", '"shortGapConfirmed":true']) expect(recurring).not.toContain(removed);
    const added = SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.slice(cut, SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.indexOf(RECURRING));
    expect(added.length).toBeLessThan(2620); // + the kinds of notes the customer may give, + extras (owner, 2026-12-01); + no new date = take it off (owner, 2026-12-16); + preferred / don't-send team (owner, 2026-12-25); + recurring: skip at once and name the next cleaning (owner, 2026-12-28)
    expect(added).toContain('"extras":[{"name":"inside fridge","action":"add","quantity":1}] (action "remove" to take one off)'); // no "a"|"b" notation (owner, 2026-12-02)
    for (const phrase of ['{"type":"skip_visit"}', "never for stopping or cancelling all cleanings", '"type":"update_instructions"', '"type":"reassign_team"',
      'scope "future" (that visit and every later one) only when the customer clearly says so', "LeadFlow makes these automatically too, except a team change, which staff confirm.",
      "for ANY note the customer wants on their booking"]) expect(added).toContain(phrase);
    expect(added).not.toContain("The same staff-approval rule applies.");
    // Team notice (owner-approved 2026-11-29): exactly one sentence added, at the end of the paragraph.
    expect(added.endsWith(' LeadFlow makes these automatically too, except a team change, which staff confirm. With update_instructions also add "teamTranslations":{"es":"…","pt":"…"}: faithful Spanish and Portuguese translations of instructions for the cleaning team, meaning unchanged, nothing added. If the customer can\'t make an upcoming cleaning or wants to move it but gives no new date ("out of town", "away", "won\'t be home", "can\'t make it", "move it"), never ask for a date first: make the change now. A recurring cleaning: propose cancel_visit for it (only that one is skipped; the regular schedule continues), with no rebook task; in replyText say that cleaning is skipped and name their next scheduled cleaning after it from bookingContext.scheduledVisits (if none is listed, say their regular schedule continues), e.g. "No problem, your August 5 cleaning is skipped. Your next cleaning is Tuesday, August 19. If you\'d like one sooner, just text us a day." A one-time cleaning: propose cancel_visit for it, then a second task item without bookingAction: "Ask the customer for a new date and rebook"; in replyText say it\'s coming off the schedule and to text a new date when ready. With a new date but no time, propose it with newTime null (the visit keeps its current time).')).toBe(true);
    // No cancellation fees (owner-approved 2026-12-24): the late-cancellation fee clause was removed from the cancel sentence.
    // Do it first, then tell them (owner-approved 2026-12-28): a recurring cleaning is skipped at once and the next date named.
    // Autonomous booking actions (owner-approved 2026-11-29): one more sentence, asking for a missing new date; with a date but no
    // time the visit keeps its current time (owner, 2026-12-01).
  });
  it("no other prompt, model, transport or cache setting is touched by the booking-change code", () => {
    const source = readFileSync("server/instinct/claudeBookingActions.ts", "utf8") + readFileSync("server/bookingVisitChangeService.ts", "utf8");
    expect(source).not.toMatch(/runInitialLeadDraft|claudeAgentClient|cacheTtl|SESSION_MODEL_ID|sendSms|openphone/i);
  });
});

describe("Claude's proposals", () => {
  it("accepts the three new shapes and still accepts the existing shape unchanged", () => {
    expect(modelBookingActionSchema.safeParse({ type: "skip_visit", ...base }).success).toBe(true);
    expect(modelBookingActionSchema.safeParse({ type: "update_instructions", ...base, scope: "future", instructions: "Use the side door." }).success).toBe(true);
    expect(modelBookingActionSchema.safeParse({ type: "reassign_team", ...base, scope: "visit", teamName: null }).success).toBe(true);
    expect(modelBookingActionSchema.safeParse({ type: "cancel_visit", ...base }).success).toBe(true);
    expect(modelBookingActionSchema.safeParse({ type: "skip_visit", ...base, teamId: 3 }).success).toBe(false); // staff choose teams, never Claude
    expect(modelBookingActionSchema.safeParse({ type: "pause_series", ...base }).success).toBe(false); // later phases are not accepted
  });
  it("a skip becomes a proposed skip of that one visit", async () => {
    const { ok, saved } = await attach({ type: "skip_visit", ...base, scope: "future" });
    expect(ok).toBe(true);
    expect(saved.request).toEqual({ type: "skip_visit", ...base, jobId: null, scope: "visit", instructions: null, teamId: null, teamName: null });
    expect(saved.status).toBe("proposed"); expect(saved.source).toBe("claude");
  });
  it("instructions need the customer's instructions; a team request never carries a team id", async () => {
    expect((await attach({ type: "update_instructions", ...base, scope: "visit" })).ok).toBe(false);
    const instructions = await attach({ type: "update_instructions", ...base, scope: "future", instructions: "  Use the side door.  " });
    expect(instructions.saved.request).toMatchObject({ scope: "future", instructions: "Use the side door.", teamId: null });
    const team = await attach({ type: "reassign_team", ...base, teamName: "Team Blue" });
    expect(team.saved.request).toMatchObject({ scope: "visit", teamId: null, teamName: "Team Blue", instructions: null });
  });
  // Owner, 2026-12-01: a proposal is never dropped because its quote isn't word for word in the message.
  it("a quote that isn't word for word in the message no longer drops the proposal", async () => {
    expect((await attach({ type: "skip_visit", ...base, evidenceQuote: "skip all cleanings" })).ok).toBe(true);
  });
  it("existing reschedule/cancel proposals are stored exactly as before (no new fields)", async () => {
    const { saved } = await attach({ type: "cancel_visit", ...base });
    expect(Object.keys(saved.request).sort()).toEqual(["evidenceQuote", "jobId", "newDate", "newTime", "type", "visitDate"]);
  });
  it("every record saved before Phase A still reads exactly as stored", () => {
    const old = { version: 1, taskId: 4, source: "claude", itemId: "item-1", revision: 1, status: "closed",
      request: { type: "reschedule_visit", visitDate: "2026-11-30", jobId: 12, newDate: "2026-12-02", newTime: "14:00", evidenceQuote: "Friday" },
      execution: { by: { id: "1", name: "Ana" }, at: 1, bookingId: 3, jobId: 12, publicBookingNumber: "B-1", canonicalVisit: true,
        previous: { date: "2026-11-30", time: "10:00" }, expected: { date: "2026-12-02", time: "14:00", arrivalWindow: null, cancelled: false },
        availabilityConfirmed: true, lateRescheduleWarning: false },
      verification: null, confirmation: null, history: [] };
    expect(bookingActionRecordSchema.parse(old)).toEqual(old);
    expect(bookingActionRequestSchema.parse(old.request)).toEqual(old.request);
  });
});

describe("draft confirmation texts (staff review and can edit before sending)", () => {
  const common = { customerName: "Maya Lane", date: "2026-12-05", time: "10:00", arrivalWindow: null };
  it("skip names the next visit", () => {
    expect(bookingConfirmationText({ ...common, type: "skip_visit", next: { date: "2026-12-12", time: "10:00", arrivalWindow: null } }))
      .toBe("Hi Maya, your cleaning on Saturday, December 5 has been skipped. Your next cleaning is Saturday, December 12 at 10:00 AM. – Maids in Black");
    expect(bookingConfirmationText({ ...common, type: "skip_visit", next: { date: "2026-12-12", time: "08:00", arrivalWindow: { start: "08:00", end: "12:00" } } }))
      .toContain("Your next cleaning is Saturday, December 12, with your arrival window of 8:00 AM–12:00 PM.");
  });
  it("a skip text is still automatic whichever next cleaning it names; a person's edit is not (owner, 2026-12-30)", () => {
    const who = { customerName: "Maya Lane", date: "2026-12-05" };
    for (const next of [null, { date: "2026-12-08", time: "10:00", arrivalWindow: null }, { date: "2026-12-19", time: "08:00", arrivalWindow: { start: "08:00", end: "12:00" } }])
      expect(isAutomaticSkipConfirmation(bookingConfirmationText({ ...common, type: "skip_visit", next }), who)).toBe(true);
    expect(isAutomaticSkipConfirmation("Hi Maya, your cleaning on Saturday, December 5 has been skipped. Your next cleaning is Tuesday, December 8 at 10:00 AM, see you then! – Maids in Black", who)).toBe(false);
    expect(isAutomaticSkipConfirmation("Hi Maya, your cleaning on Saturday, December 5 has been skipped. Your next cleaning is Saturday, December 12 at 10:00 AM. – Maids in Black", { ...who, date: "2026-12-06" })).toBe(false);
    expect(isAutomaticSkipConfirmation("Hi Maya, no cleaning this Saturday. – Maids in Black", who)).toBe(false);
  });
  it("instructions and team say which visits", () => {
    expect(bookingConfirmationText({ ...common, type: "update_instructions", scope: "visit" }))
      .toBe("Hi Maya, thank you! We've added your instructions for your cleaning on Saturday, December 5. – Maids in Black");
    expect(bookingConfirmationText({ ...common, type: "update_instructions", scope: "future" }))
      .toBe("Hi Maya, thank you! We've added your instructions for your cleaning on Saturday, December 5 and your future cleanings. – Maids in Black");
    expect(bookingConfirmationText({ ...common, type: "reassign_team", scope: "future" }))
      .toBe("Hi Maya, we've updated the cleaning team for your cleaning on Saturday, December 5 and your future cleanings. – Maids in Black");
  });
  it("the owner-approved reschedule and cancel wording is unchanged", () => {
    expect(bookingConfirmationText({ ...common, type: "cancel_visit" })).toBe("Hi Maya, your cleaning on Saturday, December 5 has been cancelled. If you'd like to book again, just reply here. – Maids in Black");
    expect(bookingConfirmationText({ ...common, type: "reschedule_visit" })).toBe("Hi Maya, you're all set! Your cleaning has been moved to Saturday, December 5 at 10:00 AM. – Maids in Black");
  });
});
