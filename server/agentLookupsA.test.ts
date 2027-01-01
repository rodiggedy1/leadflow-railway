/**
 * Phase 2, Batch A lookups (owner-approved 2026-12-21): booking_notes and schedule_week. Offline, invented data, fakes
 * only: no database, no AI, nothing sent. Also checks that reading stays separate from acting (the action list is
 * unchanged), that Instinct (the AI that texts customers) never gets these readers, and which pages still need one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const fakes = vi.hoisted(() => ({ notes: vi.fn(), records: vi.fn(), availability: vi.fn(), callOuts: vi.fn() }));
vi.mock("./bookingNotesService", () => ({ bookingNotes: fakes.notes, bookingNoteRecords: fakes.records }));
vi.mock("./leadflowScheduleRouter", () => ({ loadAvailability: fakes.availability }));
vi.mock("./instinct/cleanerNotices", () => ({ listTeamAvailabilityNotes: fakes.callOuts }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { createMayaTools } from "./maya/tools";
// Recipient check (owner-approved 2027-01-01): a person on the team gave these invented numbers in the chat.
vi.mock("./maya/recipientCheck", async () => (await import("./maya/recipientCheckTestStaff")).staffGaveNumbers(["2025550101", "2025550199"]));
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";
import { PAGES, READ_TOOL_PAGES } from "./maya/pageAccess";
import { bookingNotesFor, scheduleWeek, startTime } from "./maya/pageReaders";

const NOW = Date.parse("2026-12-21T17:00:00Z"); // Mon Dec 21, 12:00 PM New York
const TODAY = "2026-12-21";
const at = (iso: string) => Date.parse(iso);
const message = { id: 500, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "hi",
  quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
const noWrites = { insert: () => { throw new Error("no writes"); }, update: () => { throw new Error("no writes"); }, delete: () => { throw new Error("no writes"); },
  execute: () => { throw new Error("no raw SQL in this test"); } };
/** A database that answers each select with the next queued result, whatever the chain (from/where/orderBy/limit). */
const queuedDb = (results: unknown[][]) => {
  const queue = [...results];
  const chain = (): any => {
    const result = queue.shift() ?? [];
    const step: any = new Proxy(() => step, { get: (_target, key) => key === "then" ? (resolve: (value: unknown) => void) => resolve(result) : () => step });
    return step;
  };
  return { ...noWrites, select: () => chain(), selects: () => results.length - queue.length };
};
const toolsFor = (channel: string, db: unknown) => createMayaTools(db, { ...message, channel }, { nowMs: () => NOW,
  teammate: channel === "command" ? { name: "Maya", channel, place: "Command Chat" } : { name: BOARD_TEAM_ROSTER[channel]!.team[0]!.name, channel, place: "a board" } });

beforeEach(() => { vi.clearAllMocks(); });

describe("reading stays separate from acting", () => {
  // The actions every teammate had before Phase 2. Reading more must never add or remove one.
  // preferred_team: a customer's preferred team (owner-approved 2026-12-25, "Approve team plan"): saved on the booking, moves nothing.
  // dont_send_team: a team the customer doesn't want sent again (owner, 2026-12-25): saved on the booking, moves nothing.
  const ACTIONS = ["text_customer", "email_customer", "change_booking", "preferred_team", "dont_send_team",
    // team_emergency: a team can't work today (owner-approved 2026-12-25): emergency mode offers its jobs to the other teams.
    "team_emergency", "book_cleaning", "send_payment_link", "get_eta", "create_task", "claim_task", "complete_task_item",
    "complete_task", "add_note", "call_person", "set_reminder", "text_team", "group_text", "plan_steps", "tick_step", "my_duties", "attach_document",
    // Photos under the reply (owner-approved 2026-12-23): like attach_document, it only adds to the teammate's own post.
    "attach_photos", "post_on_board",
    // Invoices (owner-approved 2026-12-25): drafting a set-up (a person presses Confirm), pause/stop, reminders on/off.
    "invoice_setup", "change_invoice_setup", "invoice_reminders",
    // Cleaning proposals (owner-approved 2026-12-25): makes a booking link and the PDF; texts no one.
    "make_proposal"];
  const READS = ["find_customer", "read_customer", "upcoming_visits", "schedule_for_day", "get_price", "open_tasks", "find_team_member", "team_availability",
    "payments_check", "quality_check", "sales_check", "hr_check", "ratings", "find_team", "bookings_report", "metrics_report", "board_history", "booking_notes", "schedule_week",
    // Batch B (owner-approved 2026-12-21), also read-only; see agentLookupsB.test.ts.
    "inbox_list", "calls_list", "emails_list", "invoices_list", "payroll_report",
    // A day's customers' texts and complaints (owner-approved 2026-12-21), also read-only; see agentDayTexts.test.ts.
    "day_texts",
    // A cleaning's before/after photos (owner-approved 2026-12-23), also read-only; see cleaningPhotos.test.ts.
    "cleaning_photos",
    // Today's leads with the live "Leads right now" card (owner-approved 2026-12-24), also read-only.
    "show_lead_pipeline",
    // Who's in lead follow-ups with the live "Follow-ups right now" card (owner-approved 2026-12-24), also read-only.
    "show_follow_ups",
    // The Money Desk lists with their cards (owner, 2026-12-25: "Add post on request"), also read-only.
    "show_money_desk",
    // Today's jobs with the live "Today's jobs" card (owner, 2026-12-26), also read-only.
    "show_todays_jobs",
    // One person's invoices and an invoice's PDF (owner-approved 2026-12-25), read-only, on boards that read the Invoices page.
    "invoice_status", "invoice_pdf"];
  it("every board has the two new lookups, and nothing else changed: the same actions as before", async () => {
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) {
      const names = (await toolsFor(channel, queuedDb([]))).definitions.map((tool) => tool.name);
      expect(names, channel).toEqual(expect.arrayContaining(["booking_notes", "schedule_week"]));
      expect(names.filter((name) => !READS.includes(name)), channel).toEqual(ACTIONS);
    }
  });
  it("the new lookups are read-only (no action recorded) and never write", async () => {
    fakes.availability.mockResolvedValue(new Map()); fakes.callOuts.mockResolvedValue([]);
    const { run } = await toolsFor("sales", queuedDb([[], [], []]));
    const week = await run("schedule_week", {});
    expect(week.action).toBeUndefined();
    const notes = await run("booking_notes", { phone: "(202) 555-0101" });
    expect(notes.action).toBeUndefined();
    expect(read("server/maya/tools.ts")).toMatch(/const READ_ONLY = \[[^\]]*"booking_notes", "schedule_week"[,\]]/);
  });
});

describe("Instinct (the AI that texts customers) never gets these readers", () => {
  it("no Instinct file uses the staff readers or the Notes tab reader", () => {
    const files = walk("server/instinct").concat(["server/boardAgentContext.ts"]).filter((file) => file.endsWith(".ts") && !file.includes(".test."));
    for (const file of files) {
      const source = read(file);
      expect(source, file).not.toMatch(/pageReaders|bookingNotesFor|scheduleWeek|\bbookingNotes\(/);
    }
  });
});

describe("booking_notes: the Booking CRM Notes tab", () => {
  const booking = (id: number) => ({ id, customerName: "Dana Reyes", customerPhone: "+12025550101", status: "confirmed", serviceName: "Standard Cleaning",
    firstDate: "2026-11-02", recurrence: "biweekly" });
  const tab = {
    general: { text: "Gate code 4411. Shoes off.", updatedBy: "Jo Park", updatedAt: at("2026-12-10T15:30:00Z") },
    customerNotes: ["Please use unscented products"], customerNotesDeletable: true, launch27StaffNotes: "Cat in the back room", launch27Edited: null,
    appointments: [
      { jobId: 9, jobDate: "2026-12-23", jobTime: "10:00", text: "Bring the ladder", by: "Rafael", at: at("2026-12-20T14:00:00Z"), source: "ai", edited: null, changeable: true },
      { jobId: 9, jobDate: "2026-12-23", jobTime: "10:00", text: "Side door", by: "Jo Park", at: at("2026-12-19T14:00:00Z"), source: "staff", edited: { by: "Ana Cruz", at: at("2026-12-19T16:00:00Z") }, changeable: true },
    ],
    upcoming: [],
    office: [{ text: "Disputed a charge in March; be careful", by: "Ana Cruz", at: at("2026-12-01T19:00:00Z"), edited: null }],
  };
  const history = [
    { version: 1, kind: "general_instructions", bookingId: 7, jobId: null, jobDate: null, text: "Gate code 4411.", by: { id: "1", name: "Jo Park" }, at: at("2026-12-01T15:00:00Z") },
    { version: 1, kind: "general_instructions", bookingId: 7, jobId: null, jobDate: null, text: "Gate code 4411. Shoes off.", previousText: "Gate code 4411.", by: { id: "1", name: "Jo Park" }, at: at("2026-12-10T15:30:00Z") },
    { version: 1, kind: "note_edit", bookingId: 7, jobId: 9, jobDate: "2026-12-23", text: "Side door", previousText: "Front door", target: { type: "appointment", jobId: 9, source: "staff", at: 1 },
      by: { id: "2", name: "Ana Cruz" }, at: at("2026-12-19T16:00:00Z") },
    { version: 1, kind: "office_note", bookingId: 8, jobId: null, jobDate: null, text: "Other booking", by: { id: "2", name: "Ana Cruz" }, at: at("2026-12-02T15:00:00Z") },
  ];
  it("returns every kind of note with who and when in New York time, and the history newest first", async () => {
    fakes.records.mockResolvedValue(history); fakes.notes.mockResolvedValue(tab);
    const db = queuedDb([[booking(7)]]);
    const result = await bookingNotesFor(db, { phone: "+12025550101" }, TODAY) as any;
    expect(fakes.notes).toHaveBeenCalledWith(db, 7, TODAY);
    const one = result.bookings[0];
    expect(one).toMatchObject({ bookingId: 7, customerName: "Dana Reyes", generalInstructions: "Gate code 4411. Shoes off.",
      generalInstructionsLastChanged: { by: "Jo Park", at: "Thu, Dec 10, 10:30 AM" }, customerNotes: ["Please use unscented products"], launch27Note: "Cat in the back room" });
    expect(one.officeNotes).toEqual([{ text: "Disputed a charge in March; be careful", by: "Ana Cruz", at: "Tue, Dec 1, 2:00 PM", edited: null }]);
    expect(one.appointmentInstructions).toEqual([
      { appointment: "2026-12-23", time: "10:00", text: "Bring the ladder", addedBy: "Rafael (AI booking change)", at: "Sun, Dec 20, 9:00 AM", edited: null },
      { appointment: "2026-12-23", time: "10:00", text: "Side door", addedBy: "Jo Park", at: "Sat, Dec 19, 9:00 AM", edited: { by: "Ana Cruz", at: "Sat, Dec 19, 11:00 AM" } },
    ]);
    expect(one.history).toEqual([
      { what: "note edited: appointment instructions", appointment: "2026-12-23", text: "Side door", previousText: "Front door", by: "Ana Cruz", at: "Sat, Dec 19, 11:00 AM" },
      { what: "general instructions saved", appointment: null, text: "Gate code 4411. Shoes off.", previousText: "Gate code 4411.", by: "Jo Park", at: "Thu, Dec 10, 10:30 AM" },
      { what: "general instructions saved", appointment: null, text: "Gate code 4411.", by: "Jo Park", at: "Tue, Dec 1, 10:00 AM" },
    ]);
    expect(result.note).toBeUndefined();
  });
  it("shows every booking, newest first (owner, 2026-12-27: \"Remove the caps that hide data\"); no booking or no input is answered plainly", async () => {
    fakes.records.mockResolvedValue([]); fakes.notes.mockResolvedValue(tab);
    const many = await bookingNotesFor(queuedDb([[12, 11, 10, 9, 8, 7].map(booking)]), { phone: "+12025550101" }, TODAY) as any;
    expect(many.bookings.map((one: any) => one.bookingId)).toEqual([12, 11, 10, 9, 8, 7]);
    expect(many.note).toBeUndefined();
    // 60 appointment notes and 60 history entries in, 60 of each out.
    fakes.notes.mockResolvedValue({ ...tab, appointments: Array.from({ length: 60 }, (_, i) => ({ ...tab.appointments[0], text: `Note ${i}` })) });
    fakes.records.mockResolvedValue(Array.from({ length: 60 }, (_, i) => ({ ...history[0], bookingId: 7, text: `Entry ${i}` })));
    const full = (await bookingNotesFor(queuedDb([[booking(7)]]), { phone: "+12025550101" }, TODAY) as any).bookings[0];
    expect(full.appointmentInstructions).toHaveLength(60);
    expect(full.history).toHaveLength(60);
    expect(await bookingNotesFor(queuedDb([[]]), { phone: "+12025550199" }, TODAY)).toEqual({ bookings: [],
      note: "No LeadFlow booking for this phone. If the customer is only in Launch27, their notes are in read_customer." });
    expect(await bookingNotesFor(queuedDb([[]]), { bookingId: 404 }, TODAY)).toEqual({ bookings: [], note: "There's no LeadFlow booking with that number." });
    expect(await bookingNotesFor(queuedDb([]), {}, TODAY)).toEqual({ error: "Give the customer's phone or a booking number." });
  });
  it("the tool takes a phone or a booking number, and refuses a bad phone", async () => {
    fakes.records.mockResolvedValue([]); fakes.notes.mockResolvedValue(tab);
    const { run } = await toolsFor("schedule", queuedDb([[booking(7)], [booking(7)]]));
    expect(((await run("booking_notes", { phone: "(202) 555-0101" })).output as any).bookings[0].bookingId).toBe(7);
    expect(((await run("booking_notes", { bookingId: 7 })).output as any).bookings[0].bookingId).toBe(7);
    expect((await run("booking_notes", { phone: "12" })).output).toEqual({ error: "That isn't a US phone number." });
  });
});

describe("schedule_week: the schedule and team availability for several days", () => {
  const job = (over: Record<string, unknown>) => ({ jobId: 1, jobDate: "2026-12-21", serviceDateTime: "2026-12-21T09:00:00", customerName: "Dana Reyes",
    teamName: "Team Rosa", serviceName: "Standard Cleaning", status: "assigned", ...over });
  const teams = [{ id: 1, name: "Team Alba", isActive: 1, isArchived: 0 }, { id: 2, name: "Team Rosa", isActive: 1, isArchived: 0 },
    { id: 3, name: "Team Old", isActive: 0, isArchived: 1 }];
  const state = (available: boolean, over: Record<string, unknown> = {}) => ({ available, explicitlyUnavailable: false, workScheduleUnavailable: !available,
    overrideIsAvailable: null, overrideNote: null, ...over });
  beforeEach(() => {
    fakes.callOuts.mockResolvedValue([{ taskId: 4, at: at("2026-12-20T13:00:00Z"), from: "Rosa Diaz", said: "I'm off Wednesday", items: [{ title: "Move Wednesday", done: false }], needsStaff: true }]);
    fakes.availability.mockImplementation(async (_db: unknown, date: string) => new Map([
      [1, date === "2026-12-22" ? state(false, { explicitlyUnavailable: true }) : date === "2026-12-23" ? state(false, { overrideIsAvailable: 0, overrideNote: "Holiday party" }) : state(true)],
      [2, date === "2026-12-26" || date === "2026-12-27" ? state(false) : state(true)],
    ]));
  });
  it("groups each day by team, counts visits without a team, and says who works and why the others are off", async () => {
    const jobs = [job({}), job({ jobId: 2, serviceDateTime: "2026-12-21T19:30:00.000Z" }), job({ jobId: 3, teamName: null, status: "unassigned" }),
      job({ jobId: 4, jobDate: "2026-12-23", teamName: "Team Alba", serviceDateTime: "2026-12-23T08:30:00" })];
    const db = queuedDb([jobs, teams]);
    const result = await scheduleWeek(db, {}, TODAY, NOW) as any;
    expect(result.from).toBe("2026-12-21"); expect(result.to).toBe("2026-12-27"); expect(result.days).toHaveLength(7);
    expect(fakes.availability).toHaveBeenCalledTimes(7);
    expect(fakes.availability.mock.calls[0]![2].map((team: any) => team.name)).toEqual(["Team Alba", "Team Rosa"]); // archived teams left out
    expect(result.days[0]).toEqual({ date: "2026-12-21", weekday: "Mon", cleanings: 3, withoutTeam: 1,
      byTeam: [{ team: "Team Rosa", cleanings: 2, firstStart: "9:00 AM" }], teamsWorking: ["Team Alba", "Team Rosa"], teamsOff: [] });
    expect(result.days[1].teamsOff).toEqual([{ team: "Team Alba", why: "marked unavailable that day" }]);
    expect(result.days[2]).toMatchObject({ weekday: "Wed", cleanings: 1, byTeam: [{ team: "Team Alba", cleanings: 1, firstStart: "8:30 AM" }],
      teamsOff: [{ team: "Team Alba", why: "day off override: Holiday party" }] });
    expect(result.days[5].teamsOff).toEqual([{ team: "Team Rosa", why: "weekly day off" }]);
    expect(result.callOuts).toEqual([{ from: "Rosa Diaz", texted: "Sun, Dec 20, 8:00 AM", said: "I'm off Wednesday", items: [{ title: "Move Wednesday", done: false }], staffStillNeedToAct: true }]);
    expect(result.cleaningsList).toBeUndefined();
  });
  it("lists each cleaning when asked, with New York times for UTC and local visit times", async () => {
    const result = await scheduleWeek(queuedDb([[job({}), job({ jobId: 2, serviceDateTime: "2026-12-21T19:30:00.000Z", teamName: "  " })], teams]),
      { from: "2026-12-21", days: 1, cleanings: true }, TODAY, NOW) as any;
    expect(result.cleaningsList).toEqual([
      { date: "2026-12-21", time: "9:00 AM", customer: "Dana Reyes", team: "Team Rosa", service: "Standard Cleaning", jobId: 1 },
      { date: "2026-12-21", time: "2:30 PM", customer: "Dana Reyes", team: null, service: "Standard Cleaning", jobId: 2 },
    ]);
    expect(startTime({ serviceDateTime: "2026-06-01T13:00:00Z" })).toBe("9:00 AM"); // summer time
    expect(startTime({ serviceDateTime: null })).toBeNull();
  });
  it("lists every cleaning and every call-out (owner, 2026-12-27: \"Remove the caps that hide data\")", async () => {
    const many = Array.from({ length: 160 }, (_, i) => job({ jobId: i + 1 }));
    fakes.callOuts.mockResolvedValue(Array.from({ length: 60 }, (_, i) => ({ taskId: i, at: at("2026-12-20T13:00:00Z"), from: `Cleaner ${i}`, said: "Off", items: [], needsStaff: false })));
    const result = await scheduleWeek(queuedDb([many, teams]), { from: "2026-12-21", days: 1, cleanings: true }, TODAY, NOW) as any;
    expect(result.cleaningsList).toHaveLength(160);
    expect(result.cleaningsListNote).toBeUndefined();
    expect(result.callOuts).toHaveLength(60);
    expect(fakes.callOuts).toHaveBeenLastCalledWith(expect.anything(), NOW, { all: true });
  });
  it("at most 14 days, and bad input is answered plainly", async () => {
    const result = await scheduleWeek(queuedDb([[], teams]), { from: "2026-12-21", days: 30 }, TODAY, NOW) as any;
    expect(result.days).toHaveLength(14); expect(result.to).toBe("2027-01-03"); expect(result.note).toBe("Showing 14 days, the most at once.");
    expect(await scheduleWeek(queuedDb([]), { from: "Dec 21" }, TODAY, NOW)).toEqual({ error: "Give the first day as YYYY-MM-DD." });
    expect(await scheduleWeek(queuedDb([]), { days: 0 }, TODAY, NOW)).toEqual({ error: "Give the number of days as a whole number from 1 to 14." });
  });
});

describe("which pages have a lookup", () => {
  it("every page has one (Batch B added the Inbox, Calls and Emails lists)", () => {
    // hr_check reads Hiring and Payroll; find_team / find_team_member read the team list.
    const covered = new Set<string>([...Object.values(READ_TOOL_PAGES), "hiring", "payroll", "team"]);
    expect(PAGES.filter((page) => !covered.has(page))).toEqual([]);
    expect(READ_TOOL_PAGES.booking_notes).toBe("bookings");
    expect(READ_TOOL_PAGES.schedule_week).toBe("schedule");
  });
});

function read(path: string) { return readFileSync(new URL(`../${path}`, import.meta.url), "utf8"); }
function walk(dir: string): string[] {
  const root = new URL(`../${dir}`, import.meta.url).pathname;
  return readdirSync(root).flatMap((name) => {
    const full = join(root, name), rel = `${dir}/${name}`;
    return statSync(full).isDirectory() ? walk(rel) : [rel];
  });
}
