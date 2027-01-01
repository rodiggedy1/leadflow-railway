/**
 * Quiet cards (owner-approved 2027-01-01): checks land before the card's own appointment, the card says where it stands when
 * Maya comes back to it or is asked to help, and a card starts with the records that matter. Invented data only, no network.
 */
import { describe, expect, it } from "vitest";
import { beforeAppointment, customerCheckAt, latestUsefulCheck } from "./maya/cardDuty";
import { cardAppointment, changedVisit, messageJobIds, namedAppointment, readAppointmentInput, startMs, timeOf } from "./maya/cardAppointment";
import { cardStandsNote } from "./maya/cardStands";
import { briefRecords, cardBriefNote, LEFT_FOR_LATER, MESSAGES_BEFORE_LOOK, starterRecords } from "./maya/cardBrief";
import { nearlySame, sameWording, staffWording, matchOnCard, wordsOf } from "./maya/cardRepeats";
import { BOOKING_NOTES_TOOL } from "./maya/pageReaders";
import { LOOK_FIRST_READ } from "./maya/cardAdmin";
import { FINISH_CARD_TOOL } from "./maya/followThrough";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** New York time in January (EST, UTC-5). */
const ny = (text: string) => Date.parse(`${text}:00-05:00`);
const when = (ms: number) => new Date(ms).toISOString();

describe("A: checks land before the card's own appointment", () => {
  // The parking case, with invented people: Casey Lark's cleaning is Saturday Jan 2 at 10 AM; the card's phone was the cleaner's,
  // who has no cleanings of their own, so the check used to land three days later (Jan 4), after the cleaning.
  const now = ny("2026-12-30T14:00"), cleaning = ny("2027-01-02T10:00"), chosenJan4 = ny("2027-01-04T09:00");
  it("before: the cleaner's phone has no cleaning, so Maya's Jan 4 check stood (the bug)", () => {
    expect(customerCheckAt({ now, nextCleaning: null, chosen: chosenJan4, quiet: 0 })).toBe(chosenJan4);
  });
  it("now: the card's appointment counts, and the check lands by 5 PM the day before a morning cleaning", () => {
    const at = customerCheckAt({ now, nextCleaning: null, chosen: chosenJan4, quiet: 0, appointment: cleaning });
    expect(at).toBeLessThanOrEqual(ny("2027-01-01T17:00"));
    expect(at).toBeGreaterThan(now);
    expect(customerCheckAt({ now, nextCleaning: null, quiet: 5, appointment: cleaning })).toBeLessThanOrEqual(ny("2027-01-01T17:00"));
  });
  it("the latest useful check: three hours before, or 5 PM the day before when that is before 8 AM", () => {
    expect(latestUsefulCheck(ny("2027-01-02T14:00"))).toBe(ny("2027-01-02T11:00"));
    expect(latestUsefulCheck(ny("2027-01-02T11:00"))).toBe(ny("2027-01-02T08:00"));
    expect(latestUsefulCheck(ny("2027-01-02T10:00"))).toBe(ny("2027-01-01T17:00"));
    expect(latestUsefulCheck(ny("2027-01-04T09:00"))).toBe(ny("2027-01-03T17:00"));
  });
  it("too late for that: soon, still before the appointment; no appointment ahead: unchanged", () => {
    const late = ny("2027-01-01T18:00");
    const at = beforeAppointment(late + 5 * DAY, late, cleaning);
    expect(at).toBeGreaterThan(late);
    expect(at).toBeLessThan(cleaning);
    expect(beforeAppointment(late + DAY, late, null)).toBe(late + DAY);
    expect(beforeAppointment(late + DAY, late, late - HOUR)).toBe(late + DAY);
    // An earlier check is never pushed later.
    expect(beforeAppointment(now + HOUR, now, cleaning)).toBe(now + HOUR);
  });
  it("without a card appointment, the contact's next cleaning rule is as before", () => {
    const next = ny("2027-01-10T10:00");
    expect(customerCheckAt({ now, nextCleaning: next, quiet: 0, appointment: null })).toBe(customerCheckAt({ now, nextCleaning: next, quiet: 0 }));
    expect(customerCheckAt({ now, nextCleaning: next, quiet: 0, appointment: now - HOUR })).toBe(customerCheckAt({ now, nextCleaning: next, quiet: 0 }));
  });
});

describe("A: which appointment is the card's", () => {
  const meta = (value: unknown) => ({ metadata: JSON.stringify(value) });
  it("reads dates and times the way the teammate and the schedule write them", () => {
    expect(readAppointmentInput("2027-01-02")).toEqual({ date: "2027-01-02", time: null });
    expect(readAppointmentInput("2027-01-02 10:30")).toEqual({ date: "2027-01-02", time: "10:30" });
    expect(readAppointmentInput("2027-01-02 2:00 PM")).toEqual({ date: "2027-01-02", time: "14:00" });
    for (const bad of ["Saturday", "01/02/2027", "", null, 7]) expect(readAppointmentInput(bad)).toBeNull();
    expect(timeOf("2027-01-02 10:30:00")).toBe("10:30");
    expect(timeOf("12:15 AM")).toBe("00:15");
    expect(timeOf("no time")).toBeNull();
    expect(startMs("2027-01-02", null)).toBe(ny("2027-01-02T09:00"));
    expect(startMs("2027-01-02", "13:45")).toBe(ny("2027-01-02T13:45"));
  });
  it("the one the teammate named comes first, newest first", () => {
    const rows = [meta({ agentFollowThrough: { appointment: { at: 1, date: "2027-01-02", time: null, jobId: 5 } } }), meta({ agentFollowThrough: { appointment: { at: 2, date: "2027-01-03", time: "10:00", jobId: 6 } } }), { metadata: null }];
    expect(namedAppointment(rows)).toEqual({ at: 2, date: "2027-01-03", time: "10:00", jobId: 6, source: "named" });
    expect(namedAppointment([{ metadata: "not json" }])).toBeNull();
  });
  it("a booking change: where the visit is now when it was made; a cancelled visit doesn't count", () => {
    expect(changedVisit([{ request: { visitDate: "2027-01-02", jobId: 9 }, execution: { jobId: 9, expected: { date: "2027-01-05", time: "11:00", cancelled: false } } }]))
      .toMatchObject({ date: "2027-01-05", time: "11:00", jobId: 9, source: "change" });
    expect(changedVisit([{ request: { visitDate: "2027-01-02", jobId: 9 }, execution: null }])).toMatchObject({ date: "2027-01-02", time: null, source: "change" });
    expect(changedVisit([{ request: { visitDate: "2027-01-02", jobId: 9 }, execution: { jobId: 9, expected: { date: null, time: null, cancelled: true } } }])).toBeNull();
  });
  it("a message written for a visit names it; the named one wins over it", async () => {
    const rows = [meta({ cardSend: { items: [{ input: { record: "leadflow:job:41" } }] } }), meta({ cardSend: { items: [{ input: { record: "leadflow:job:42" } }, { input: { record: "other" } }] } })];
    expect(messageJobIds(rows)).toEqual([42, 41]);
    const db = { execute: async () => [[{ jobDate: "2027-01-02", serviceDateTime: "2027-01-02 10:00:00", bookingStatus: "scheduled" }]] };
    expect(await cardAppointment(db, { id: 1, quickAction: "agent_follow_up" }, rows)).toMatchObject({ date: "2027-01-02", time: "10:00", jobId: 42, source: "message" });
    const named = [...rows, meta({ agentFollowThrough: { appointment: { at: 3, date: "2027-01-09", time: null, jobId: null } } })];
    expect(await cardAppointment(db, { id: 1, quickAction: "agent_follow_up" }, named)).toMatchObject({ date: "2027-01-09", source: "named" });
    const cancelled = { execute: async () => [[{ jobDate: "2027-01-02", serviceDateTime: null, bookingStatus: "cancelled" }]] };
    expect(await cardAppointment(cancelled, { id: 1, quickAction: "agent_follow_up" }, rows)).toBeNull();
    // Never throws: a failed read is "none known" (the old rule then applies).
    expect(await cardAppointment({ execute: async () => { throw new Error("down"); } }, { id: 1 }, rows)).toBeNull();
  });
  it("finish_card takes the appointment, optional", () => {
    const schema = FINISH_CARD_TOOL.input_schema as { properties: Record<string, unknown>; required: string[] };
    expect(schema.properties.appointment).toBeTruthy();
    expect(schema.required).not.toContain("appointment");
  });
});

describe("B: the same message twice", () => {
  it("wording: case, punctuation, spacing and links don't count; a nearly same message counts", () => {
    expect(wordsOf("Hi Casey!  Where can the team PARK?")).toBe("hi casey where can the team park");
    expect(sameWording("Hi Casey, where can the team park?", "hi casey where can the team park")).toBe(true);
    expect(sameWording("Pay here: https://example.test/x", "Pay here: {link}")).toBe(true);
    expect(sameWording("", "")).toBe(false);
    // One word changed in a long message is still the same message.
    expect(nearlySame("Hi Casey, where can the team park on Saturday for your cleaning?", "Hi Casey, where can the team park on Saturday for the cleaning?")).toBe(true);
    expect(nearlySame("Hi Casey, quick question: where can the team park on Saturday for your cleaning please?", "Hi Casey, quick question: where can the team park on Saturday for your cleaning please")).toBe(true);
    // A real follow-up says something new: it is not the same.
    expect(nearlySame("Hi Casey, where can the team park on Saturday?", "Hi Casey, just checking again: is street parking OK, or is there a garage code?")).toBe(false);
    expect(nearlySame("ok", "ok!")).toBe(true);
    expect(nearlySame("ok thanks", "ok thank you")).toBe(false);
  });
  it("what a person texted: our text closest to their pause time, within five minutes, after the last look", () => {
    const at = ny("2027-01-01T10:00");
    const messages = [{ from: "customer", text: "Where do I park?", atMs: at - 60_000 }, { from: "us", text: "Older text", atMs: at - 20 * 60_000 }, { from: "us", text: "Street parking is fine", atMs: at + 30_000 }, { from: "us", text: "Another", atMs: at + 4 * 60_000 }];
    expect(staffWording(messages, at, at - HOUR)).toBe("Street parking is fine");
    expect(staffWording(messages, at, at + 60_000)).toBe("Another");
    expect(staffWording(messages, at + HOUR, 0)).toBeNull();
  });
  it("the card's message: waiting, or already sent; same phone and same words only", () => {
    const item = (text: string, sentAt?: number) => ({ tool: "send_sms", input: {}, to: "Casey Lark", contact: "+13025550101", text, ...(sentAt ? { sentAt } : {}) });
    const rows = [
      { id: 10, authorName: "Maya", send: { state: "sent", items: [item("Where can the team park?", 5)] } },
      { id: 11, authorName: "Maya", send: { state: "waiting", items: [item("Is street parking OK?")] } },
    ] as never;
    expect(matchOnCard(rows, "(302) 555-0101", "is street parking ok")).toEqual({ messageId: 11, index: 0, authorName: "Maya", waiting: true });
    expect(matchOnCard(rows, "3025550101", "Where can the team park")).toEqual({ messageId: 10, index: 0, authorName: "Maya", waiting: false });
    expect(matchOnCard(rows, "3025550199", "Is street parking OK?")).toBeNull();
    expect(matchOnCard(rows, "3025550101", "Is street parking OK? Thanks")).toBeNull();
  });
});

describe("C: where the card stands, on a look and on a hand-off", () => {
  const at = ny("2027-01-01T09:00");
  const row = (id: number, authorName: string, authorRole: string | null, metadata: unknown, offset = 0) =>
    ({ id, cardId: 1, authorName, authorRole, body: "x", at: at + offset, metadata: metadata === null ? null : JSON.stringify(metadata) });
  it("nothing done yet: no note", () => {
    expect(cardStandsNote({ objective: "Ask Casey Lark where to park", rows: [], steps: [{ id: "1", title: "Ask about parking", done: false }], when })).toBeNull();
  });
  it("the objective, findings, what was done and sent, what waits, the steps and what it waits for", () => {
    const rows = [
      row(2, "Maya", "agent", { agentFollowThrough: { state: "handled", summary: "Checked the booking notes: no parking info saved.", at: at + 1, waitingFor: { for: "customer", until: ny("2027-01-01T17:00") } },
        mayaActions: [{ tool: "booking_notes", ok: true, summary: "Read the booking notes" }, { tool: "finish_card", ok: true, summary: "finished" }] }),
      row(3, "Maya", "agent", { cardSend: { state: "sent", by: "Jo Park", items: [{ tool: "send_sms", to: "Casey Lark", contact: "+13025550101", text: "Hi Casey, where can the team park on Saturday?", sentAt: at + 2 }] } }, 2),
      row(4, "Maya", "agent", { cardSend: { state: "waiting", items: [{ tool: "send_sms", to: "Rita", contact: "+13025550199", text: "Parking info coming soon." }] } }, 3),
      row(5, "Jo Park", null, { mayaActions: [] }, 4),
    ];
    const note = cardStandsNote({ objective: "Ask Casey Lark where the team can park", rows, steps: [{ id: "1", title: "Ask about parking", done: true }, { id: "2", title: "Tell the team", done: false }], appointment: { date: "2027-01-02", time: "10:00" }, when })!;
    expect(note).toContain("WHERE THIS CARD STANDS");
    expect(note).toContain("What the card is for: Ask Casey Lark where the team can park");
    expect(note).toContain("The appointment it is about: 2027-01-02 10:00");
    expect(note).toContain("Checked the booking notes: no parking info saved.");
    expect(note).toContain("Read the booking notes");
    expect(note).not.toContain("finished");
    expect(note).toContain("Jo Park sent a text to Casey Lark: \"Hi Casey, where can the team park on Saturday?\"");
    expect(note).toContain("Waiting on the card for a click:");
    expect(note).toContain("Parking info coming soon.");
    expect(note).toContain('Steps done: 1 "Ask about parking"');
    expect(note).toContain('Steps still open: 2 "Tell the team"');
    expect(note).toContain("Waiting for: the customer's answer");
    expect(note).toContain("read again only what the new question needs");
  });
});

describe("C: a card starts with the records that matter; the rest is one read away", () => {
  const records = {
    currentLocalDate: "2027-01-01", currentLocalTime: "09:00", contact: { displayName: "Casey Lark" },
    bookingContext: { customerFound: true, upcomingBooking: { date: "2027-01-02", team: "Rita & Jo" }, scheduledVisits: [{ date: "2027-01-02" }], todayArrival: null,
      customerCard: { price: 180, cardOnFile: "visa" }, mostRecentPastBooking: { date: "2026-12-19" } },
    openStaffTasks: [], smsBookingQuote: { total: 200 }, salesAgentMemory: { facts: ["likes mornings"] }, returningCustomer: true,
  };
  it("kept: the clock, contact, upcoming visits, today's status and tasks; left: card, last booking, quote, memory", () => {
    const { records: starter, left } = starterRecords(records);
    expect(Object.keys(starter)).toEqual(["currentLocalDate", "currentLocalTime", "contact", "bookingContext", "openStaffTasks", "returningCustomer"]);
    expect(starter.bookingContext).toEqual({ customerFound: true, upcomingBooking: records.bookingContext.upcomingBooking, scheduledVisits: records.bookingContext.scheduledVisits, todayArrival: null });
    expect(left.sort()).toEqual(Object.values(LEFT_FOR_LATER).sort());
    // Nothing there to leave out: nothing said.
    expect(starterRecords({ contact: {}, bookingContext: { customerCard: null } }).left).toEqual([]);
  });
  it("a door-code card starts without the customer's whole file, and the note says where the rest is", () => {
    const note = cardBriefNote({ phone: "+13025550101", readCustomer: { customerName: "Casey Lark", records }, openTasks: { tasks: [] }, cardOpenedMs: null });
    expect(note).toContain("Rita & Jo");
    for (const hidden of ["likes mornings", "cardOnFile", "2026-12-19", "\"total\":200"]) expect(note).not.toContain(hidden);
    expect(note).toContain("Not shown here, one read away:");
    expect(note).toContain('read_customer (section "records") gives them in full');
    expect(BOOKING_NOTES_TOOL.description).toContain("door code");
    expect((BOOKING_NOTES_TOOL.input_schema.properties as Record<string, unknown>).current_only).toBeTruthy();
    expect(LOOK_FIRST_READ).toContain("nothing in the customer's file is off limits");
  });
  it("a look starts from the news: fewer messages before it", () => {
    const turns = Array.from({ length: 40 }, (_, i) => ({ turnIndex: i, role: "user", content: `Invented message ${i}`, ts: new Date(at(i)).toISOString() }));
    function at(i: number) { return ny("2027-01-01T08:00") + i * 60_000; }
    const answer = { records: { ...records, originalConversation: turns } };
    const onLook = briefRecords(answer, at(35), MESSAGES_BEFORE_LOOK).answer as { records: { originalConversation: Array<{ turnIndex: number }> } };
    expect(onLook.records.originalConversation.map((turn) => turn.turnIndex)).toEqual([0, 32, 33, 34, 35, 36, 37, 38, 39]);
    const note = cardBriefNote({ phone: "+13025550101", readCustomer: answer, openTasks: { tasks: [] }, cardOpenedMs: at(35), look: true });
    expect(note).toContain("since you last looked at this card");
    expect(note).toContain('read_customer with section "conversation"');
  });
});
