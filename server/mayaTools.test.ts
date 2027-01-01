/** Maya's tools (owner-approved 2026-12-19): each calls the function LeadFlow already uses. Offline, invented data, fakes only. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const fakes = vi.hoisted(() => ({
  sendSms: vi.fn(), append: vi.fn(), callerSession: vi.fn(), createTask: vi.fn(), parseTask: vi.fn(), taskRow: vi.fn(), saveTask: vi.fn(),
  openTask: vi.fn(), addPart: vi.fn(), attach: vi.fn(), view: vi.fn(), upcoming: vi.fn(), autopilot: vi.fn(), instinctTask: vi.fn(), eta: vi.fn(), booker: vi.fn(), bookerDeps: [] as unknown[],
  createLink: vi.fn(), sendLink: vi.fn(), recentLink: vi.fn(), note: vi.fn(), cardAsk: vi.fn(), paused: vi.fn(),
  teams: vi.fn(), markedOff: vi.fn(), setPreferred: vi.fn(), prefBookings: vi.fn(), savePreference: vi.fn(), avoided: vi.fn(), setAvoid: vi.fn(), store: { list: vi.fn(), get: vi.fn(), claimTask: vi.fn(), completeItem: vi.fn(), completeTask: vi.fn() },
}));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./instinct/callInstinctParity", () => ({ callerSession: fakes.callerSession }));
vi.mock("./instinct/claudeCustomerTasksStore", () => ({
  createClaudeCustomerTaskPersistence: () => ({ createTask: fakes.createTask, parseTask: fakes.parseTask, taskRow: fakes.taskRow, saveTask: fakes.saveTask }),
  createClaudeCustomerTasksStore: () => fakes.store, openTaskForConversation: fakes.openTask,
}));
vi.mock("./instinct/changeParts", () => ({ addChangePart: fakes.addPart }));
vi.mock("./instinct/claudeBookingActions", () => ({ attachProposedBookingAction: fakes.attach, getBookingActionView: fakes.view, upcomingVisits: fakes.upcoming }));
vi.mock("./instinct/bookingAutopilot", () => ({ runBookingAutopilot: fakes.autopilot }));
vi.mock("./instinct/etaRequest", async (original) => ({ ...(await original<typeof import("./instinct/etaRequest")>()), createInstinctTask: fakes.instinctTask, startInstinctEtaRequest: fakes.eta }));
vi.mock("./instinct/salesAgent/booking", async (original) => ({ salesBookingInput: (await original<typeof import("./instinct/salesAgent/booking")>()).salesBookingInput, createSalesAgentBooker: (_db: unknown, _phone: string, deps: unknown) => { fakes.bookerDeps.push(deps); return fakes.booker; } }));
vi.mock("./instinct/customerAsked", async (original) => ({ ...(await original<typeof import("./instinct/customerAsked")>()), customerCardAsk: fakes.cardAsk }));
vi.mock("./instinct/conversationPause", async (original) => ({ ...(await original<typeof import("./instinct/conversationPause")>()), isInstinctPausedSafely: fakes.paused }));
vi.mock("./bookingPaymentLink", () => ({ createPaymentLink: fakes.createLink, sendPaymentLink: fakes.sendLink }));
vi.mock("./bookingNotesService", () => ({ addOfficeNote: fakes.note }));
vi.mock("./maya/paymentLinkRepeat", () => ({ recentCardLinkText: fakes.recentLink }));
vi.mock("./teams/teamPreferences", async (original) => ({ ...(await original<typeof import("./teams/teamPreferences")>()), activeTeams: fakes.teams,
  teamMarkedOff: fakes.markedOff, setPreferredTeamForPhone: fakes.setPreferred, preferenceBookingsForPhone: fakes.prefBookings, saveTeamPreference: fakes.savePreference,
  readAvoidedTeams: fakes.avoided, setAvoidTeamForPhone: fakes.setAvoid }));

// Recipient check (owner-approved 2027-01-01): a person on the team gave these invented numbers in the chat.
vi.mock("./maya/recipientCheck", async () => (await import("./maya/recipientCheckTestStaff")).staffGaveNumbers(["2025550101", "2028885362", "2035550142", "5550100005"]));
import { createMayaTools, MAYA_ACTOR, teammateIdentity } from "./maya/tools";
import type { ChatRow } from "./maya/chat";

const message: ChatRow = { id: 77, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo", authorRole: "office",
  body: "@Maya move Dana Reyes's Friday cleaning to Monday please", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date("2026-12-19T15:00:00Z") };
const tx = { tx: true, execute: vi.fn(async () => [[]]) };
const db = { transaction: vi.fn(async (work: (t: unknown) => unknown) => work(tx)) };
const tools = () => createMayaTools(db, message, { nowMs: () => Date.parse("2026-12-19T15:00:00Z") });

beforeEach(() => {
  vi.clearAllMocks();
  fakes.bookerDeps.length = 0;
  fakes.sendSms.mockResolvedValue({ success: true, messageId: "MSG_INVENTED" });
  fakes.append.mockResolvedValue(undefined);
  fakes.callerSession.mockResolvedValue({ id: 501, name: "Dana Reyes" });
  fakes.recentLink.mockResolvedValue(null);
  fakes.openTask.mockResolvedValue(null);
  fakes.cardAsk.mockResolvedValue(null);
  fakes.paused.mockResolvedValue(false);
});

describe("Maya's tools: what she can do", () => {
  it("has exactly the approved tools: lookups, texts, booking changes, bookings, payment link, ETA, tasks, notes, calls, reminders, team texts, group texts, plans; no charges or refunds", async () => {
    const { definitions } = await tools();
    expect(definitions.map((tool) => tool.name)).toEqual(["find_customer", "read_customer", "upcoming_visits", "schedule_for_day", "get_price", "open_tasks",
      "text_customer", "email_customer", "change_booking",
      // A customer's preferred team (owner-approved 2026-12-25, "Approve team plan"): saved on the booking, moves nothing.
      "preferred_team",
      "dont_send_team",
      // Emergency mode: a team can't work today (owner-approved 2026-12-25).
      "team_emergency",
      "book_cleaning", "send_payment_link", "get_eta", "create_task", "claim_task", "complete_task_item", "complete_task", "add_note",
      "find_team_member", "call_person", "set_reminder", "team_availability", "payments_check", "quality_check", "sales_check", "hr_check", "ratings", "find_team", "text_team", "group_text", "plan_steps", "tick_step", "my_duties",
      "attach_document", "attach_photos", "post_on_board",
      // Invoices (owner-approved 2026-12-25): set up (drafts only, a person confirms), status, pause/stop, reminders, PDF.
      "invoice_setup", "invoice_status", "change_invoice_setup", "invoice_reminders", "invoice_pdf",
      // Cleaning proposals (owner-approved 2026-12-25): the PDF under the reply, with its link; texts no one.
      "make_proposal",
      "bookings_report", "metrics_report", "board_history", "booking_notes", "schedule_week",
      "inbox_list", "calls_list", "emails_list", "invoices_list", "payroll_report", "day_texts",
      // A cleaning's before/after photos (owner-approved 2026-12-23); attach_photos (above) puts them under the reply.
      "cleaning_photos",
      // Today's leads with the live "Leads right now" card (owner-approved 2026-12-24), read-only.
      "show_lead_pipeline",
      // Who's in lead follow-ups with the live "Follow-ups right now" card (owner-approved 2026-12-24), read-only.
      "show_follow_ups",
      // The Money Desk lists with their cards (owner, 2026-12-25: "Add post on request"), read-only.
      "show_money_desk",
      // Today's jobs with the live "Today's jobs" card (owner, 2026-12-26: "proceed and build it"), read-only.
      "show_todays_jobs"]);
    expect(definitions.some((tool) => /charge|refund/i.test(tool.name))).toBe(false);
  });
  it("book_cleaning reuses the salesperson's booking fields, with the phone and without the customer-agreement check", async () => {
    const { definitions } = await tools();
    const book = definitions.find((tool) => tool.name === "book_cleaning")!.input_schema as { properties: Record<string, unknown>; required: string[] };
    expect(book.properties.phone).toBeTruthy();
    expect(book.properties.customer_agreement).toBeUndefined();
    expect(book.required).toContain("phone");
    expect(book.required).not.toContain("customer_agreement");
  });
  it("get_price is the salesperson's own price tool", async () => {
    const { run } = await tools();
    const result = await run("get_price", { bedrooms: 2, bathrooms: 1, service: "standard" });
    expect(result.action).toBeUndefined();
    expect(result.output).toBeTruthy();
  });
});

describe("Maya's tools: texting a customer", () => {
  it("texts from the customer service line and adds it to the conversation as Maya (the staff Command Chat path)", async () => {
    const { run } = await tools();
    const result = await run("text_customer", { phone: "(202) 555-0101", customerName: "Dana", text: "Hi Dana! Your cleaning is now Monday at 10." });
    expect(fakes.sendSms).toHaveBeenCalledWith({ to: "+12025550101", content: "Hi Dana! Your cleaning is now Monday at 10.", fromNumberId: "PN_CS_INVENTED" });
    expect(fakes.append).toHaveBeenCalledWith(expect.objectContaining({ recipientPhone: "+12025550101", senderName: "Maya", openPhoneMessageId: "MSG_INVENTED" }));
    expect(result.action).toMatchObject({ tool: "text_customer", ok: true });
  });
  it("a text that didn't go out is reported as not done and isn't added to the conversation", async () => {
    fakes.sendSms.mockResolvedValue({ success: false, error: "rate limited" });
    const { run } = await tools();
    const result = await run("text_customer", { phone: "2025550101", text: "Hi" });
    expect(fakes.append).not.toHaveBeenCalled();
    expect(result).toMatchObject({ output: { error: expect.stringContaining("rate limited") }, action: { ok: false } });
  });
});

describe("Live screens after a teammate's booking change (owner, 2026-12-25)", () => {
  beforeEach(() => {
    fakes.createTask.mockResolvedValue(900);
    fakes.taskRow.mockResolvedValue({});
    fakes.parseTask.mockReturnValue({ id: 900, reply: { status: "prepared" } });
    fakes.attach.mockResolvedValue(true);
    fakes.view.mockResolvedValue({ record: { autopilot: { done: [], remaining: [] } } });
  });
  it("a change that runs tells Booking CRM and the schedule straight away; one left for staff doesn't", async () => {
    const { broadcastOpsUpdate } = await import("./sseBroadcast");
    const funnel = () => (broadcastOpsUpdate as any).mock.calls.filter((call: unknown[]) => call[0] === "booking_funnel_update").length;
    fakes.autopilot.mockResolvedValueOnce("resolved").mockResolvedValueOnce("off");
    const { run } = await tools();
    const change = { type: "reschedule_visit", visitDate: "2026-12-26", newDate: "2026-12-28", newTime: null, evidenceQuote: "x" };
    await run("change_booking", { phone: "2025550101", title: "Move", bookingAction: change });
    expect(funnel()).toBe(1);
    await run("change_booking", { phone: "2025550101", title: "Move", bookingAction: change });
    expect(funnel()).toBe(1);
  });
  it("one request, one card (owner-approved 2026-12-29): a change goes on the customer's open card; the same change again makes nothing", async () => {
    fakes.openTask.mockResolvedValue({ id: 44 });
    fakes.addPart.mockResolvedValueOnce({ outcome: "added", partId: 901 }).mockResolvedValueOnce({ outcome: "already", partId: null });
    fakes.autopilot.mockResolvedValue("resolved");
    const { run } = await tools();
    const change = { type: "skip_visit", visitDate: "2026-12-26", evidenceQuote: "x" };
    const made = await run("change_booking", { phone: "2025550101", title: "Skip", bookingAction: change });
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.addPart).toHaveBeenCalledWith(tx, 44, expect.objectContaining({ runAgain: true, change: expect.objectContaining({ type: "skip_visit", visitDate: "2026-12-26" }) }));
    expect(fakes.autopilot).toHaveBeenCalledWith(db, 901, expect.anything());
    expect(made.output).toMatchObject({ taskId: 44, outcome: "resolved" });
    const again = await run("change_booking", { phone: "2025550101", title: "Skip", bookingAction: change });
    expect(again.output).toMatchObject({ taskId: 44, changed: false });
    expect(fakes.autopilot).toHaveBeenCalledTimes(1);
  });
  it("both schedule pages refresh on it; the cleaner portal refreshes after every finished change (team switches included)", () => {
    const read = (file: string) => readFileSync(resolve(__dirname, "..", file), "utf8");
    for (const page of ["client/src/pages/LeadflowScheduleCRMExactLive.tsx", "client/src/pages/BaseboardSchedule.tsx"])
      expect(read(page)).toContain("onBookingFunnelUpdate: () => utils.leadflowSchedule.getSchedule.invalidate({ date })");
    expect(read("client/src/components/NativeBookingsWorkspace.tsx")).toContain("onBookingFunnelUpdate: refreshBookingAndFunnelQueries,");
    expect(read("server/instinct/claudeBookingActions.ts")).toMatch(/if \(result\.executedNow\) \{\n\s+try \{ \(await import\("\.\.\/cleanerPortalUpdates"\)\)\.broadcastCleanerPortalJobsChanged\(\); \}/);
    expect(read("server/instinct/bookingAutopilot.ts")).toContain("await actions.executeBookingAction(db, taskId,");
    expect(read("client/src/hooks/useCleanerPortalUpdates.ts")).toContain('if (update.type === "jobs_changed") refresh();');
  });
});

describe("Maya's tools: booking changes (Instinct's own path)", () => {
  beforeEach(() => {
    fakes.createTask.mockResolvedValue(900);
    fakes.taskRow.mockResolvedValue({});
    fakes.parseTask.mockReturnValue({ id: 900, reply: { status: "prepared" } });
    fakes.attach.mockResolvedValue(true);
    fakes.autopilot.mockResolvedValue("resolved");
    fakes.view.mockResolvedValue({ record: { autopilot: { done: ["Moved Friday's cleaning to Monday."], remaining: [] } } });
  });
  it("saves a task with the change, then LeadFlow AI makes it (staff asked, so the automatic switches don't stop it)", async () => {
    const { run } = await tools();
    const change = { type: "reschedule_visit", visitDate: "2026-12-25", newDate: "2026-12-28", newTime: null, evidenceQuote: "x" };
    const result = await run("change_booking", { phone: "2025550101", title: "Move Friday's cleaning to Monday", bookingAction: change });
    const [, identity, plan, key] = fakes.createTask.mock.calls[0];
    expect(identity).toMatchObject({ sessionId: 501, customerPhone: "+12025550101", receivingPhoneNumberId: "PN_CS_INVENTED", receivingPhoneNumber: "+12028885362",
      sourceText: `Jo in Command Chat: ${message.body}` });
    expect(identity.sourceMessageId).toMatch(/^maya-chat:77:booking:1$/);
    expect(key).toBe(identity.sourceMessageId);
    expect(plan.task.title).toBe("Move Friday's cleaning to Monday");
    expect(fakes.attach).toHaveBeenCalledWith(tx, { id: 900, items: [{ id: "item-1", evidenceQuote: identity.sourceText }] },
      { ...change, evidenceQuote: identity.sourceText }, identity.sourceText, { preferenceBy: { source: "agent", setBy: "Maya" } });
    expect(fakes.saveTask.mock.calls[0][1].reply).toEqual({ text: "No reply was sent for this message.", status: "suppressed", providerMessageId: null });
    const deps = fakes.autopilot.mock.calls[0][2];
    expect(await deps.readSetting("instinctAutopilotEnabled")).toBe("true");
    expect(deps.textCustomer).toBe(false); // not asked to text the customer (owner, 2026-12-19)
    expect(deps.senderName).toBe("Maya"); // when she does text, the conversation shows it from Maya
    expect(result).toMatchObject({ output: { taskId: 900, outcome: "resolved", done: ["Moved Friday's cleaning to Monday."] }, action: { ok: true } });
  });
  it("texts the customer the confirmation only when the team told her to (textCustomer true)", async () => {
    const { run } = await tools();
    await run("change_booking", { phone: "2025550101", title: "Note", bookingAction: { type: "update_instructions" }, textCustomer: true });
    await run("change_booking", { phone: "2025550101", title: "Note", bookingAction: { type: "update_instructions" }, textCustomer: "yes" });
    expect(fakes.autopilot.mock.calls[0][2].textCustomer).toBe(true);
    expect(fakes.autopilot.mock.calls[1][2].textCustomer).toBe(false); // anything but true: no text
  });
  it("a change LeadFlow can't use is left on the task card for staff (nothing is run)", async () => {
    fakes.attach.mockResolvedValue(false);
    const { run } = await tools();
    const result = await run("change_booking", { phone: "2025550101", title: "x", bookingAction: { type: "reschedule_visit" } });
    expect(fakes.autopilot).not.toHaveBeenCalled();
    expect(result.output).toMatchObject({ taskId: 900, changed: false });
  });
  it("a team switch nobody asked for (a card, a timer, another teammate) stays on the card for staff", async () => {
    fakes.autopilot.mockResolvedValue("off");
    for (const authorRole of ["system", "agent"]) {
      const { run } = await createMayaTools(db, { ...message, authorRole }, { nowMs: () => Date.parse("2026-12-19T15:00:00Z") });
      const result = await run("change_booking", { phone: "2025550101", title: "Team", bookingAction: { type: "reassign_team", teamName: "Go Green" } });
      expect(result.output).toMatchObject({ outcome: "off", note: expect.stringContaining("staff") });
    }
    expect(fakes.teams).not.toHaveBeenCalled();
    for (const call of fakes.autopilot.mock.calls) expect(call[2].teamChangeAskedByPerson).toBeUndefined();
    for (const call of fakes.attach.mock.calls) expect(call[4]).toEqual({ preferenceBy: { source: "agent", setBy: "Maya" } });
  });
  it("a team switch a person asked for: finds the active team, checks it isn't off that day, then makes it (owner-approved 2026-12-25)", async () => {
    fakes.teams.mockResolvedValue([{ id: 4, name: "Team Go Green" }, { id: 5, name: "Team Blue" }]);
    fakes.markedOff.mockResolvedValue(null);
    const { run } = await tools();
    const change = { type: "reassign_team", visitDate: "2026-12-26", teamName: "gogreen", scope: "future" };
    const result = await run("change_booking", { phone: "2025550101", title: "Team", bookingAction: change });
    expect(fakes.markedOff).toHaveBeenCalledWith(db, 4, "2026-12-26");
    expect(fakes.attach.mock.calls[0][4]).toEqual({ team: { id: 4, name: "Team Go Green" }, preferenceBy: { source: "agent", setBy: "Maya" } });
    expect(fakes.autopilot.mock.calls[0][2]).toMatchObject({ teamChangeAskedByPerson: true, textCustomer: false });
    expect(result.action).toMatchObject({ ok: true });
  });
  it("a person asks for a team the customer is tagged don't send: the switch is made, with a heads-up (owner, 2026-12-25)", async () => {
    fakes.teams.mockResolvedValue([{ id: 4, name: "Team Go Green" }, { id: 5, name: "Team Blue" }]);
    fakes.markedOff.mockResolvedValue(null);
    fakes.prefBookings.mockResolvedValueOnce([31]);
    fakes.avoided.mockResolvedValueOnce(new Map([[31, [{ bookingId: 31, kind: "avoid", teamId: 5, teamName: "Team Blue", source: "customer_text", setBy: "Instinct", quote: "don't send them again", createdAtMs: 1 }]]]));
    const { run } = await tools();
    const result = await run("change_booking", { phone: "2025550101", title: "Team", bookingAction: { type: "reassign_team", visitDate: "2026-12-26", teamName: "Blue" } });
    expect(fakes.autopilot.mock.calls[0][2]).toMatchObject({ teamChangeAskedByPerson: true });
    expect(result.output).toMatchObject({ headsUp: 'Heads up: this customer is tagged don\'t send Team Blue ("don\'t send them again").' });
    expect(result.action.summary).toContain("Heads up: this customer is tagged don't send Team Blue");
  });
  it("refuses a team that is marked off that day, or a name that isn't one active team, and changes nothing", async () => {
    fakes.teams.mockResolvedValue([{ id: 4, name: "Team Go Green" }, { id: 5, name: "Team Blue" }]);
    fakes.markedOff.mockResolvedValue("sick");
    const { run } = await tools();
    const off = await run("change_booking", { phone: "2025550101", title: "Team", bookingAction: { type: "reassign_team", visitDate: "2026-12-26", teamName: "Blue" } });
    expect(off).toMatchObject({ output: { error: "Team Blue is marked off on 2026-12-26 (sick). Nothing was changed." }, action: { ok: false } });
    const unknown = await run("change_booking", { phone: "2025550101", title: "Team", bookingAction: { type: "reassign_team", visitDate: "2026-12-26", teamName: "Purple" } });
    expect(unknown.action).toMatchObject({ ok: false });
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.autopilot).not.toHaveBeenCalled();
  });
});

describe("Maya's tools: a customer's preferred team (owner-approved 2026-12-25)", () => {
  it("saves it as the teammate, never moves a cleaning", async () => {
    fakes.setPreferred.mockResolvedValue({ saved: true, team: { id: 4, name: "Team Go Green" }, bookingIds: [31], changed: [31] });
    const { run } = await tools();
    const result = await run("preferred_team", { phone: "(202) 555-0101", team: "last", said: "same team as last time" });
    expect(fakes.setPreferred).toHaveBeenCalledWith(db, expect.objectContaining({ phone: "+12025550101", team: "last", source: "agent", setBy: "Maya", quote: "same team as last time" }));
    expect(fakes.attach).not.toHaveBeenCalled();
    expect(fakes.autopilot).not.toHaveBeenCalled();
    expect(result).toMatchObject({ output: { saved: true, team: "Team Go Green" }, action: { ok: true, summary: "Preferred team: Team Go Green" } });
  });
  it("clears it with \"none\"; a customer without an open booking is told plainly", async () => {
    fakes.prefBookings.mockResolvedValueOnce([31]).mockResolvedValueOnce([]);
    fakes.savePreference.mockResolvedValue({ changed: [31] });
    const { run } = await tools();
    expect(await run("preferred_team", { phone: "2025550101", team: "none" })).toMatchObject({ output: { cleared: true }, action: { ok: true } });
    expect(fakes.savePreference).toHaveBeenCalledWith(db, expect.objectContaining({ bookingIds: [31], team: null, source: "agent", setBy: "Maya" }));
    expect(await run("preferred_team", { phone: "2025550101", team: "none" })).toMatchObject({ action: { ok: false } });
  });
  it("a failed save says why", async () => {
    fakes.setPreferred.mockResolvedValue({ saved: false, error: "There's no active team called Purple." });
    const { run } = await tools();
    expect(await run("preferred_team", { phone: "2025550101", team: "Purple" })).toMatchObject({ output: { error: "There's no active team called Purple." }, action: { ok: false } });
  });
});

describe("Maya's tools: don't-send teams (owner, 2026-12-25: the teammate adds the don't send tag in Booking CRM)", () => {
  it("adds it as the teammate, never moves a cleaning", async () => {
    fakes.setAvoid.mockResolvedValue({ saved: true, team: { id: 5, name: "Team Blue" }, bookingIds: [31], changed: [31] });
    const { run } = await tools();
    const result = await run("dont_send_team", { phone: "(202) 555-0101", team: "last", said: "don't send that team again" });
    expect(fakes.setAvoid).toHaveBeenCalledWith(db, expect.objectContaining({ phone: "+12025550101", team: "last", avoid: true, source: "agent", setBy: "Maya", quote: "don't send that team again" }));
    expect(fakes.attach).not.toHaveBeenCalled();
    expect(fakes.autopilot).not.toHaveBeenCalled();
    expect(result).toMatchObject({ output: { saved: true, dontSend: true, team: "Team Blue" }, action: { ok: true, summary: "Don't send: Team Blue" } });
  });
  it("remove true takes it off; a failed save says why", async () => {
    fakes.setAvoid.mockResolvedValueOnce({ saved: true, team: { id: 5, name: "Team Blue" }, bookingIds: [31], changed: [31] })
      .mockResolvedValueOnce({ saved: false, error: "This customer has no don't-send teams." });
    const { run } = await tools();
    expect(await run("dont_send_team", { phone: "2025550101", team: "Blue", remove: true })).toMatchObject({ action: { ok: true, summary: "Took Team Blue off the don't-send list" } });
    expect(fakes.setAvoid.mock.calls[0][1]).toMatchObject({ avoid: false });
    expect(await run("dont_send_team", { phone: "2025550101", team: "Blue", remove: true })).toMatchObject({ output: { error: "This customer has no don't-send teams." }, action: { ok: false } });
  });
});

describe("Maya's tools: bookings, links, ETA, tasks and notes", () => {
  it("books with the salesperson's booking and doesn't text the customer unless told to", async () => {
    fakes.booker.mockResolvedValue({ booked: true, booking: { bookingId: 44, publicBookingNumber: "MB-1044", paymentUrl: "https://x/add-payment/bp1_x", confirmationText: "You're booked!" } });
    const { run } = await tools();
    const result = await run("book_cleaning", { phone: "2025550101", date: "2026-12-30" });
    expect(fakes.booker).toHaveBeenCalledWith({ date: "2026-12-30" }, []);
    expect(fakes.sendSms).not.toHaveBeenCalled();
    expect(result).toMatchObject({ output: { booked: true, confirmationText: expect.stringContaining("not sent") }, action: { ok: true, summary: expect.stringContaining("not texted") } });
  });
  it("texts the You're booked confirmation as Maya when told to", async () => {
    fakes.booker.mockResolvedValue({ booked: true, booking: { bookingId: 44, publicBookingNumber: "MB-1044", paymentUrl: "https://x/add-payment/bp1_x", confirmationText: "You're booked!" } });
    const { run } = await tools();
    const result = await run("book_cleaning", { phone: "2025550101", date: "2026-12-30", textCustomer: true });
    expect(fakes.booker).toHaveBeenCalledWith({ date: "2026-12-30" }, []);
    expect(await (fakes.bookerDeps[0] as { allowed: () => Promise<boolean> }).allowed()).toBe(true);
    expect(fakes.sendSms).toHaveBeenCalledWith(expect.objectContaining({ to: "+12025550101", content: "You're booked!" }));
    expect(result.action).toMatchObject({ ok: true, summary: expect.stringContaining("MB-1044") });
  });
  it("a booking that couldn't be made is reported with the reason; nothing is texted", async () => {
    fakes.booker.mockResolvedValue({ booked: false, reason: "The booking details are not complete (date)." });
    const { run } = await tools();
    const result = await run("book_cleaning", { phone: "2025550101" });
    expect(fakes.sendSms).not.toHaveBeenCalled();
    expect(result.action).toMatchObject({ ok: false });
  });
  it("sends the booking payment link with the existing sender; her own wording keeps the one link", async () => {
    fakes.createLink.mockResolvedValue({ token: "tok", url: "https://x/add-payment/bp1_y", message: "default", customerName: "Dana" });
    const { run } = await tools();
    await run("send_payment_link", { bookingId: 44, text: "Hi Dana, here's the link to add your card: {link}" });
    expect(fakes.sendLink).toHaveBeenCalledWith(db, { bookingId: 44, token: "tok", message: "Hi Dana, here's the link to add your card: https://x/add-payment/bp1_y" }, expect.any(Function));
    // The existing sender sends it; the conversation shows it from Maya (her name and picture).
    const send = fakes.sendLink.mock.calls[0][2];
    await send({ to: "+12025550101", content: "Hi Dana, link", fromNumberId: "PN_CS_INVENTED" });
    expect(fakes.sendSms).toHaveBeenCalledWith({ to: "+12025550101", content: "Hi Dana, link", fromNumberId: "PN_CS_INVENTED" });
    expect(fakes.append).toHaveBeenCalledWith(expect.objectContaining({ recipientPhone: "+12025550101", message: "Hi Dana, link", senderName: "Maya", openPhoneMessageId: "MSG_INVENTED" }));
  });
  it("never sends a second card link in a day, whoever sent the first (owner, 2026-12-23)", async () => {
    fakes.createLink.mockResolvedValue({ token: "tok", url: "https://x/add-payment/bp1_y", message: "default", customerName: "Dana", customerPhone: "+12025550101" });
    fakes.recentLink.mockResolvedValue({ at: Date.parse("2026-12-19T14:47:00Z"), by: "Jo Staff" });
    const { run } = await tools();
    const result = await run("send_payment_link", { bookingId: 44 });
    expect(fakes.recentLink).toHaveBeenCalledWith(db, "+12025550101", Date.parse("2026-12-19T15:00:00Z"));
    expect(fakes.sendLink).not.toHaveBeenCalled();
    expect(fakes.sendSms).not.toHaveBeenCalled();
    expect(result.action).toMatchObject({ ok: false });
    expect(JSON.stringify(result.output)).toMatch(/already got a card link Sat 9:47 AM \(from Jo Staff\)/);
    // No earlier link: it goes out as before.
    fakes.recentLink.mockResolvedValue(null);
    await run("send_payment_link", { bookingId: 44 });
    expect(fakes.sendLink).toHaveBeenCalledTimes(1);
  });
  it("starts the existing Get ETA (staff asked, so a pause doesn't stop it)", async () => {
    fakes.eta.mockResolvedValue("asked");
    const { run } = await tools();
    const result = await run("get_eta", { phone: "2025550101" });
    expect(await fakes.eta.mock.calls[0][2].isPaused()).toBe(false);
    expect(fakes.eta.mock.calls[0][2].agentName).toBe("Maya"); // the answer goes to staff, not texted to the customer
    expect(result.action).toMatchObject({ ok: true });
    await run("get_eta", { phone: "2025550101", textCustomer: true });
    expect(fakes.eta.mock.calls[1][2].agentName).toBeUndefined(); // told to: the customer gets the answer, as with Instinct
  });
  // Owner, 2026-12-30: "finish the fucking task and send the confirmation text message", "this rule goes for everything".
  it("on the customer's own card, a new booking's You're booked text and the team's ETA go to the customer by themselves; not while the office is texting them, and not from another card", async () => {
    fakes.booker.mockResolvedValue({ booked: true, booking: { bookingId: 44, publicBookingNumber: "MB-1044", paymentUrl: "https://x/add-payment/bp1_x", confirmationText: "You're booked!" } });
    fakes.eta.mockResolvedValue("asked");
    const onCard: ChatRow = { ...message, id: 78, authorName: "Maya", authorRole: "agent", body: "working the card", threadParentId: 900 };
    const cardTools = () => createMayaTools(db, onCard, { nowMs: () => Date.parse("2026-12-19T15:00:00Z") });
    fakes.cardAsk.mockResolvedValue({ by: "text", pickedDate: false });
    let { run } = await cardTools();
    expect(await run("book_cleaning", { phone: "2025550101", date: "2026-12-30" })).toMatchObject({ output: { confirmationText: "sent" } });
    expect(fakes.cardAsk).toHaveBeenCalledWith(db, 900);
    expect(fakes.sendSms).toHaveBeenCalledWith(expect.objectContaining({ to: "+12025550101", content: "You're booked!" }));
    await run("get_eta", { phone: "2025550101" });
    expect(fakes.eta.mock.calls[0][2].agentName).toBeUndefined(); // the customer gets the team's answer
    // A person in the office is texting them: nothing goes out by itself.
    fakes.sendSms.mockClear(); fakes.paused.mockResolvedValue(true);
    ({ run } = await cardTools());
    expect(await run("book_cleaning", { phone: "2025550101", date: "2026-12-30" })).toMatchObject({ output: { confirmationText: expect.stringContaining("not sent") } });
    await run("get_eta", { phone: "2025550101" });
    expect(fakes.eta.mock.calls[1][2].agentName).toBe("Maya");
    // Not the customer's own card (an alert): as before.
    fakes.paused.mockResolvedValue(false); fakes.cardAsk.mockResolvedValue(null);
    ({ run } = await cardTools());
    expect(await run("book_cleaning", { phone: "2025550101", date: "2026-12-30" })).toMatchObject({ output: { confirmationText: expect.stringContaining("not sent") } });
    expect(fakes.sendSms).not.toHaveBeenCalled();
    // A person asking in the chat chooses, as before (the first tests above).
  });
  it("every tool that can text a customer says it's only when the team told her to", async () => {
    const { definitions } = await tools();
    const byName = Object.fromEntries(definitions.map((tool) => [tool.name, tool]));
    for (const name of ["change_booking", "book_cleaning", "get_eta"]) expect((byName[name].input_schema as { properties: Record<string, unknown> }).properties.textCustomer).toBeDefined();
    for (const name of ["text_customer", "email_customer", "send_payment_link"]) expect(byName[name].description).toMatch(/only when the person in the chat told you/);
  });
  it("creates a task card through Instinct's task function", async () => {
    fakes.instinctTask.mockResolvedValue(901);
    const { run } = await tools();
    const result = await run("create_task", { phone: "2025550101", title: "Call Dana back", items: ["Call Dana about the gate code"] });
    expect(fakes.instinctTask.mock.calls[0][2]).toEqual({ title: "Call Dana back", items: [{ title: "Call Dana about the gate code" }] });
    expect(result.action).toMatchObject({ ok: true });
  });
  it("marks a task done like a person: claims it first if nobody has; never someone else's", async () => {
    const task = { id: 5, title: "t", status: "unclaimed", owner: null, items: [] };
    fakes.store.get.mockResolvedValue(task);
    fakes.store.completeTask.mockResolvedValue({ ...task, status: "done" });
    const { run } = await tools();
    await run("complete_task", { taskId: 5, note: "Texted her" });
    expect(fakes.store.claimTask).toHaveBeenCalledWith(5, MAYA_ACTOR);
    expect(fakes.store.completeTask).toHaveBeenCalledWith(5, "Texted her", MAYA_ACTOR);
    fakes.store.get.mockResolvedValue({ ...task, status: "claimed", owner: { id: "u1", name: "Ana" } });
    vi.clearAllMocks();
    const result = await run("complete_task", { taskId: 5 });
    expect(fakes.store.completeTask).not.toHaveBeenCalled();
    expect(result).toMatchObject({ output: { error: expect.stringContaining("Ana") }, action: { ok: false } });
  });
  it("adds an office note as Maya, in a transaction", async () => {
    const { run } = await tools();
    await run("add_note", { bookingId: 44, text: "Gate code 1234" });
    expect(fakes.note).toHaveBeenCalledWith(tx, { bookingId: 44, text: "Gate code 1234", actor: MAYA_ACTOR });
  });
  it("an error in an action is recorded as not done; an error in a lookup is just told to her", async () => {
    fakes.note.mockRejectedValue(new Error("Booking not found."));
    fakes.upcoming.mockRejectedValue(new Error("db down"));
    const { run } = await tools();
    expect(await run("add_note", { bookingId: 44, text: "x" })).toMatchObject({ action: { tool: "add_note", ok: false, summary: "Booking not found." } });
    const lookup = await run("upcoming_visits", { phone: "2025550101" });
    expect(lookup).toEqual({ output: { error: "db down" } });
  });
});

describe("Maya's texts show her name and picture in the customer conversation (owner, 2026-12-19)", () => {
  const live = readFileSync(resolve(__dirname, "..", "client/src/pages/CommandChatExactLive.tsx"), "utf8");
  it("the conversation panel always has Maya's picture, on every board", () => {
    expect(live).toContain("const smsPhotoMap = useMemo(() => ({ ...photoMap, ...Object.fromEntries(COMMAND_AI_TEAM.map((member) => [member.name, member.photo])) }), [photoMap]);");
    expect(live).toMatch(/<SmsConversationDrawer [^>]*photoMap=\{smsPhotoMap\}/);
  });
});

// Owner, 2026-12-19: "give each agent maya's skills as a baseline and us the ability to @ the agents that are showing on
// that board". A board teammate uses the same tools; what they do carries their own name.
describe("a board teammate's tools: the same as Maya's, under their own name", () => {
  const sales: ChatRow = { ...message, id: 78, channel: "sales", body: "@Rafael move Dana Reyes's Friday cleaning to Monday please" };
  const rafael = { name: "Rafael", channel: "sales", place: "the Sales board" };
  const rafaelTools = () => createMayaTools(db, sales, { nowMs: () => Date.parse("2026-12-19T15:00:00Z"), teammate: rafael });

  it("who they are on records: Maya stays Maya everywhere; others get their own name and source ids", () => {
    expect(teammateIdentity()).toEqual({ actor: { ...MAYA_ACTOR }, sourcePrefix: "maya-chat:" });
    expect(teammateIdentity({ name: "Maya", channel: "command" })).toEqual({ actor: { ...MAYA_ACTOR }, sourcePrefix: "maya-chat:" });
    expect(teammateIdentity({ name: "Maya", channel: "same-day-operations" })).toEqual({ actor: { ...MAYA_ACTOR }, sourcePrefix: "maya-chat:" });
    expect(teammateIdentity({ name: "Rafael", channel: "sales" })).toEqual({ actor: { id: "rafael-ai", name: "Rafael" }, sourcePrefix: "board-ai:rafael:" });
  });
  it("has exactly Maya's tools", async () => {
    expect((await rafaelTools()).definitions.map((tool) => tool.name)).toEqual((await tools()).definitions.map((tool) => tool.name));
  });
  it("texts a customer as themself", async () => {
    const { run } = await rafaelTools();
    await run("text_customer", { phone: "(202) 555-0101", text: "Hi Dana!" });
    expect(fakes.append).toHaveBeenCalledWith(expect.objectContaining({ recipientPhone: "+12025550101", senderName: "Rafael" }));
  });
  it("a booking change names the board and the teammate", async () => {
    fakes.createTask.mockResolvedValue(900);
    fakes.taskRow.mockResolvedValue({});
    fakes.parseTask.mockReturnValue({ id: 900, reply: { status: "prepared" } });
    fakes.attach.mockResolvedValue(true);
    fakes.autopilot.mockResolvedValue("resolved");
    fakes.view.mockResolvedValue({ record: { autopilot: { done: ["Moved."], remaining: [] } } });
    const { run } = await rafaelTools();
    await run("change_booking", { phone: "2025550101", title: "Move", bookingAction: { type: "reschedule_visit", visitDate: "2026-12-25", newDate: "2026-12-28", newTime: null, evidenceQuote: "x" } });
    const [, identity] = fakes.createTask.mock.calls[0];
    expect(identity.sourceText).toBe(`Jo in the Sales board: ${sales.body}`);
    expect(identity.sourceMessageId).toBe("board-ai:rafael:78:booking:1");
    expect(fakes.autopilot.mock.calls[0][2].senderName).toBe("Rafael");
  });
  it("tasks and notes are done as them", async () => {
    const task = { id: 5, title: "t", status: "unclaimed", owner: null, items: [] };
    fakes.store.get.mockResolvedValue(task);
    fakes.store.completeTask.mockResolvedValue({ ...task, status: "done" });
    const { run } = await rafaelTools();
    await run("complete_task", { taskId: 5 });
    expect(fakes.store.claimTask).toHaveBeenCalledWith(5, { id: "rafael-ai", name: "Rafael" });
    await run("add_note", { bookingId: 44, text: "Gate code 1234" });
    expect(fakes.note).toHaveBeenCalledWith(tx, { bookingId: 44, text: "Gate code 1234", actor: { id: "rafael-ai", name: "Rafael" } });
  });
});

describe("show_records (live meeting cards, owner-approved 2026-12-20)", () => {
  it("is offered only on a question from the morning meeting, and only records which cards to show", async () => {
    const plain = await tools();
    expect(plain.definitions.some((tool) => tool.name === "show_records")).toBe(false);
    expect(await plain.run("show_records", { records: [{ kind: "lead", phone: "5550100005" }] })).toMatchObject({ output: { error: expect.any(String) } });
    expect(plain.cards()).toEqual([]);

    const fromMeeting = { ...message, metadata: JSON.stringify({ via: "morning_meeting" }) };
    const meeting = await createMayaTools(db, fromMeeting as ChatRow, { nowMs: () => Date.parse("2026-12-19T15:00:00Z") });
    expect(meeting.definitions.some((tool) => tool.name === "show_records")).toBe(true);
    const shown = await meeting.run("show_records", { title: "Waiting leads", tag: "waiting", records: [{ kind: "lead", phone: "(555) 010-0005" }, { kind: "cleaning", jobId: 21 }, { kind: "bogus" }] });
    expect(JSON.stringify(shown)).toContain("shown");
    expect(meeting.cards()).toEqual([{ title: "Waiting leads", tag: "waiting", records: [{ kind: "lead", phone: "5550100005" }, { kind: "cleaning", jobId: 21 }] }]);
    // Nothing else happened: no texts, no tasks, no notes.
    expect(fakes.sendSms).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.note).not.toHaveBeenCalled();
  });
});

describe("make_proposal (owner-approved 2026-12-25)", () => {
  const request = { name: "Jordan Ellis", phone: "2035550142", service: "standard", bedrooms: 3, bathrooms: 2, frequency: "biweekly",
    date: "2027-01-07", time: "10:30", checklist: [{ area: "Kitchen", items: ["Counters"] }], regularPrice: 150 };
  it("attaches the PDF to the reply and returns the proposal link; prepared by the person who asked; texts no one", async () => {
    const createLink = vi.fn(async () => ({ token: "mib-jordan-ellis-abc", urlPath: "/book/mib-jordan-ellis-abc" }));
    const store = vi.fn(async (key: string) => ({ url: `https://files.example.test/${key}` }));
    const { run, documents } = await createMayaTools(db, message, { nowMs: () => Date.parse("2026-12-19T15:00:00Z"), proposal: { createLink, store, origin: "https://app.example.test" } });
    const result = await run("make_proposal", request);
    const output = result.output as Record<string, unknown>;
    expect(output.proposalLink).toMatch(/^https:\/\/app\.example\.test\/proposal\/[a-f0-9]{20}$/);
    expect(output.bookingLink).toBe("https://app.example.test/book/mib-jordan-ellis-abc");
    expect(output.eachRegularCleaning).toBe("$150");
    expect(result.action).toMatchObject({ tool: "make_proposal", ok: true, summary: "Made a proposal for Jordan Ellis" });
    expect(JSON.parse(documents()!)).toEqual([expect.stringMatching(/\/proposals\/[a-f0-9]{20}\/Maids-in-Black-proposal\.pdf$/)]);
    expect(createLink.mock.calls[0][2]).toBe("Jo (proposal)");
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });
  it("no phone or date: still the real proposal, no booking link, says to email us (owner, 2026-12-30)", async () => {
    const createLink = vi.fn();
    const store = vi.fn(async (key: string) => ({ url: `https://files.example.test/${key}` }));
    const { run, documents } = await createMayaTools(db, message, { nowMs: () => Date.parse("2026-12-19T15:00:00Z"), proposal: { createLink, store, origin: "https://app.example.test" } });
    const result = await run("make_proposal", { service: "moveout", bedrooms: 2, bathrooms: 1 });
    const output = result.output as Record<string, unknown>;
    expect(result.action).toMatchObject({ tool: "make_proposal", ok: true });
    expect(createLink).not.toHaveBeenCalled();
    expect(output.proposalLink).toMatch(/\/proposal\/[a-f0-9]{20}$/);
    expect(String(output.bookingLink)).toMatch(/email us/);
    expect(JSON.stringify(output.filledInOrLeftOut)).toContain("No phone number yet");
    expect(String(output.next)).toMatch(/make it again/i);
    expect(JSON.parse(documents()!)).toHaveLength(1);
  });
  it("only service, bedrooms and bathrooms are required; it says to always use it", async () => {
    const { definitions } = await createMayaTools(db, message, { nowMs: () => Date.parse("2026-12-19T15:00:00Z") });
    const tool = definitions.find((d) => d.name === "make_proposal")!;
    expect((tool.input_schema as { required: string[] }).required).toEqual(["service", "bedrooms", "bathrooms"]);
    expect(tool.description).toMatch(/ALWAYS use this one, never attach_document/);
    expect(definitions.find((d) => d.name === "attach_document")!.description).toMatch(/Never for a proposal, quote or estimate/);
  });
  it("attach_document refuses a proposal, quote or estimate and points to make_proposal; other PDFs still work", async () => {
    const { run, documents } = await createMayaTools(db, message, { nowMs: () => Date.parse("2026-12-19T15:00:00Z") });
    for (const title of ["Move Out Cleaning Proposal", "Quote for Robin Vale", "Cleaning estimate", "PROPOSALS"]) {
      const refused = await run("attach_document", { title, text: "Some text" });
      expect(JSON.stringify(refused.output)).toContain("make_proposal");
    }
    expect(documents()).toBeNull();
  });
  it("makes nothing only when it can't be priced", async () => {
    const createLink = vi.fn();
    const { run, documents } = await createMayaTools(db, message, { nowMs: () => Date.parse("2026-12-19T15:00:00Z"), proposal: { createLink, store: vi.fn(), origin: "https://x.test" } });
    const result = await run("make_proposal", { ...request, service: "bogus" });
    expect(result.action).toMatchObject({ ok: false });
    expect(createLink).not.toHaveBeenCalled();
    expect(documents()).toBeNull();
  });
});
