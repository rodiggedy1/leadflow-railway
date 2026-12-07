// Offline checks for Phase 1 booking changes. The real-database behaviour (execution, rollback, duplicate
// protection, verification) is covered by claudeBookingActions.localdb.test.ts against a local throwaway TiDB.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  BOOKING_ACTION_CHANNEL, CLAUDE_BOOKING_ACTIONS_ENABLED, bookingActionKey, bookingConfirmationText, modelBookingActionSchema,
} from "../../shared/claudeBookingActions";
import { customerReplyPlanSchema, customerTaskSchema } from "../../shared/claudeCustomerTasks";
import { CLAUDE_CUSTOMER_SMS_PLAN_INSTRUCTIONS } from "./claudeCustomerSmsGeneration";
import { SMS_HISTORY_AND_RECORDS_INSTRUCTIONS } from "./smsBookingQuoteGeneration";
import { attachProposedBookingAction } from "./claudeBookingActions";

const read = (path: string) => readFileSync(path, "utf8");
const valid = { type: "reschedule_visit", visitDate: "2026-12-04", newDate: "2026-12-05", newTime: "14:00", evidenceQuote: "move it to Friday" } as const;

describe("owner-approved confirmation wording, filled only from verified values", () => {
  it("reschedule with an exact time", () => {
    expect(bookingConfirmationText({ customerName: "Maya Lane", type: "reschedule_visit", date: "2026-11-21", time: "10:00", arrivalWindow: null }))
      .toBe("Hi Maya, you're all set! Your cleaning has been moved to Saturday, November 21 at 10:00 AM. – Maids in Black");
  });
  it("reschedule that keeps an arrival window", () => {
    expect(bookingConfirmationText({ customerName: "Maya", type: "reschedule_visit", date: "2026-11-20", time: "08:00", arrivalWindow: { start: "08:00", end: "12:00" } }))
      .toBe("Hi Maya, you're all set! Your cleaning has been moved to Friday, November 20, with your arrival window of 8:00 AM–12:00 PM. – Maids in Black");
  });
  it("cancellation, and no name", () => {
    expect(bookingConfirmationText({ customerName: null, type: "cancel_visit", date: "2026-11-17", time: null, arrivalWindow: null }))
      .toBe("Hi there, your cleaning on Tuesday, November 17 has been cancelled. If you'd like to book again, just reply here. – Maids in Black");
  });
});

describe("Claude's proposal is optional and can never fail or change the reply", () => {
  it("the reply plan accepts an optional bookingAction; the saved task format is unchanged", () => {
    const plan = customerReplyPlanSchema.parse({ replyText: "We'll take care of it.", task: { title: "Move", items: [{ title: "Move", evidenceQuote: "move it" }], bookingAction: { anything: true } } });
    expect(plan.task?.bookingAction).toEqual({ anything: true });
    expect(customerReplyPlanSchema.parse({ replyText: "Hi", task: null }).task).toBeNull();
    // The saved task record still has exactly its existing fields (old code can read every task).
    expect(Object.keys(customerTaskSchema.options[0].shape)).not.toContain("bookingAction");
  });
  it.each([
    [{ ...valid, type: "move" }], [{ ...valid, visitDate: "2026-02-30" }], [{ ...valid, newTime: "2pm" }], [{ ...valid, extra: 1 }],
    [{ ...valid, evidenceQuote: "" }], ["garbage"], [null],
  ])("rejects malformed proposals: %j", proposal => {
    expect(modelBookingActionSchema.safeParse(proposal).success).toBe(false);
  });
  it("attaches only a valid proposal grounded in the customer's message, and never throws", async () => {
    const inserted: unknown[] = [];
    const tx = { insert: () => ({ values: async (row: unknown) => { inserted.push(row); } }) } as any;
    const task = { id: 7, items: [{ id: "item-1", evidenceQuote: "move it to Friday" }] };
    // Owner, 2026-12-01: a quote that isn't word for word in the message no longer drops Instinct's proposal.
    expect(await attachProposedBookingAction(tx, task, { ...valid, evidenceQuote: "not in the message" }, "Can you move it to Friday?")).toBe(true);
    inserted.length = 0;
    expect(await attachProposedBookingAction(tx, task, { type: "cancel_visit" }, "Can you move it to Friday?")).toBe(false);
    expect(await attachProposedBookingAction(tx, task, undefined, "Can you move it to Friday?")).toBe(false);
    // A reschedule without the customer's new date is not proposed (the task stays manual).
    expect(await attachProposedBookingAction(tx, task, { ...valid, newDate: null, newTime: null }, "Can you move it to Friday?")).toBe(false);
    expect(await attachProposedBookingAction(tx, task, { ...valid, newDate: null, newTime: "14:00" }, "Can you move it to Friday?")).toBe(false);
    expect(inserted).toHaveLength(0);
    // A cancellation needs no new date, and a reschedule keeping the current time (newTime null) is still proposed.
    expect(await attachProposedBookingAction(tx, task, { ...valid, type: "cancel_visit", newDate: null, newTime: null }, "Can you move it to Friday?")).toBe(true);
    expect(await attachProposedBookingAction(tx, task, { ...valid, newTime: null }, "Can you move it to Friday?")).toBe(true);
    inserted.length = 0;
    expect(await attachProposedBookingAction(tx, task, valid, "Can you move it to Friday?")).toBe(true);
    expect(inserted[0]).toMatchObject({ channel: BOOKING_ACTION_CHANNEL, activeDedupKey: bookingActionKey(7) });
    expect(JSON.parse((inserted[0] as { metadata: string }).metadata)).toMatchObject({ taskId: 7, source: "claude", itemId: "item-1", status: "proposed",
      request: { type: "reschedule_visit", visitDate: "2026-12-04", jobId: null, newDate: "2026-12-05", newTime: "14:00" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing = { insert: () => ({ values: async () => { throw new Error("duplicate"); } }) } as any;
    await expect(attachProposedBookingAction(failing, task, valid, "Can you move it to Friday?")).resolves.toBe(false);
    warn.mockRestore();
  });
});

describe("minimal SMS-only prompt change", () => {
  it("adds one paragraph to the SMS-only records instructions and nothing to the shared plan instructions", () => {
    // Instinct acts (owner, 2026-12-01): LeadFlow makes the change itself right after the reply.
    // Several requests in one message (owner, 2026-12-02): each change on its own task item.
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain('BOOKING ACTION (on a task item): when the CURRENT incomingMessage clearly asks to move or cancel a specific existing cleaning visit');
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain('Several requests in one message (several visits, or several changes such as a move and an extra): one task item with its own bookingAction for each.');
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain("LeadFlow makes the change automatically right after your reply and texts the customer the confirmation.");
    // Stopping service (owner, 2026-12-06): one cleaning only when clearly meant; words that could mean stopping → ask.
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain("propose cancel_visit or skip_visit only when they clearly mean one specific cleaning");
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain("ask in replyText whether they mean only that one cleaning or all their future cleanings");
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain("Stopping all their regular cleanings is for staff: add a task, and don't say it is already done.");
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).not.toContain("the reply must still never say the change has been made.");
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.match(/BOOKING ACTION/g)).toHaveLength(1);
    expect(CLAUDE_CUSTOMER_SMS_PLAN_INSTRUCTIONS).not.toContain("bookingAction");
  });
});

describe("stopping service (owner, 2026-12-06)", () => {
  it("words that can mean stopping the service are recognised; a clear one-cleaning cancel or skip is not", async () => {
    const { mayMeanStoppingService } = await import("./claudeBookingActions");
    for (const text of ["Not interested", "not interested anymore", "Please stop the service", "Stop", "We don't need you anymore", "we dont want your service",
      "Cancel everything", "cancel all my cleanings", "Cancel all of my future appointments", "I'd like to cancel my service", "cancel my subscription",
      "We no longer need cleanings", "cancel it for good", "We won’t need you anymore"]) expect(mayMeanStoppingService(text), text).toBe(true);
    for (const text of ["Please cancel Friday's cleaning", "cancel my cleaning tomorrow", "Can we skip next week?", "Cancel today's cleaning please",
      "I need to cancel the 12th", "skip the cleaning on Dec 13"]) expect(mayMeanStoppingService(text), text).toBe(false);
  });
});

describe("scope, permissions and switches", () => {
  const router = read("server/claudeCustomerTasksRouter.ts");
  const module = read("server/instinct/claudeBookingActions.ts");
  it("changes require the existing bookings permission; existing task actions are unchanged", () => {
    for (const name of ["setupBookingAction", "editBookingAction", "dismissBookingAction", "executeBookingAction", "verifyBookingAction", "beginBookingConfirmation", "finishBookingConfirmation"])
      expect(router, name).toMatch(new RegExp(`${name}: bookingsAgentProcedure`));
    for (const name of ["claim", "completeItem", "complete", "list", "get"]) expect(router, name).toMatch(new RegExp(`\\n    ${name}: opsChatProcedure`));
  });
  it("executes only native visits through the existing booking functions; never payments or messages", () => {
    expect(module).toContain("eq(leadflowJobs.origin, NATIVE_BOOKING_OPERATIONAL_ORIGIN)");
    expect(module).toContain("updateCanonicalBookingDetails");
    expect(module).toContain("await rescheduleOperationalBooking(tx,");
    expect(module).toContain("await cancelCanonicalBookingInTransaction(tx,");
    expect(module).not.toMatch(/stripe|sendSms|captureHold|cancelHold|placeHold|chargeSavedCard|fetch\(/i);
  });
  it("task cards share one booking-change status request; reserving and finishing a confirmation each update other screens", () => {
    expect(router).toMatch(/bookingActionVersions: opsChatProcedure\.output\(z\.record\(z\.string\(\)\.regex\(\/\^\[1-9\]\\d\*\$\/\), z\.string\(\)\)\)\n\s+\.query\(\(\) => bookingActions\(\(actions, db\) => actions\.bookingActionVersions\(db\), false\)\)/);
    const begin = router.slice(router.indexOf("beginBookingConfirmation:"), router.indexOf("finishBookingConfirmation:"));
    expect(begin).toContain("})), // other open screens must see \"Sending\"");
    expect(begin).not.toMatch(/, false\)/);
    const finish = router.slice(router.indexOf("finishBookingConfirmation:"), router.indexOf("identity:"));
    expect(finish).not.toMatch(/, false\)/);
    const panel = read("client/src/components/ClaudeBookingChangePanel.tsx");
    expect(panel).toContain("trpc.claudeCustomerTasks.bookingActionVersions.useQuery(undefined,");
    // Details are keyed by the record fingerprint, outside the task cache, so "refresh every task" doesn't reload them.
    expect(panel).toContain('queryKey: ["claudeBookingChange", task.id, version]');
    expect(panel).not.toContain("trpc.claudeCustomerTasks.bookingAction.useQuery(");
    expect(panel).not.toContain("utils.claudeCustomerTasks.invalidate()");
  });
  it("finishing a confirmation never closes the task: only Mark done with its mandatory confirmation box does (owner, 2026-11-29)", () => {
    const finish = module.slice(module.indexOf("export async function finishBookingConfirmation"), module.indexOf("// ───────────────────────── team notice"));
    expect(finish).toContain('if (task.status !== "done") history.push({ action: "closed", actor, at, note: "Task left open for staff to mark done." });');
    expect(finish).not.toMatch(/saveTask|task\.status = |task\.owner = |completedBy = |completionNote|action: "completed"/);
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toContain("disabled={pending || !allowed || !confirmed} onClick={() => { if (confirmed) onConfirm(); }}");
  });
  it("approved 320px design: Approve is the staff approval (no checkbox); Mark done is untouched", () => {
    const panel = read("client/src/components/ClaudeBookingChangePanel.tsx");
    // Team notice (owner-approved 2026-11-29): instructions also send the team and message staff saw, checked again on the server.
    expect(panel).toContain("execute.mutateAsync({ id: task.id, revision: record.revision, jobId: visit.jobId, availabilityConfirmed: true,\n              ...(record.request.type === \"update_instructions\" ? { teamNotice: approvedTeamNotice(record.request, assessment!, task.customerName) } : {}) })");
    expect(panel).not.toContain("I confirmed a team is available");
    // Server rule unchanged for reschedule; Phase A (owner-approved 2026-11-29) applies the same rule to a team reassignment.
    expect(module).toContain('if ((reschedule || record.request.type === "reassign_team") && !input.availabilityConfirmed) fail("PRECONDITION_FAILED", "Confirm team availability before executing.");');
    expect(module).toContain('const reschedule = record.request.type === "reschedule_visit";');
    // The booking panel never completes or gates the task: no completion call and no Mark done button (it may tell staff,
    // in words, to use the existing Mark done; owner, 2026-11-29).
    expect(panel).not.toMatch(/actions\.complete|completeTask|complete\.mutate|>Mark done<|name: "Mark done"/);
    // Task popup layout (owner, 2026-12-07): the "Review it, then use Mark done" box was removed; a handled change shows
    // "Completed by Instinct" with no buttons, and the task's own Mark done is the popup's main button.
    expect(panel).toContain('<PopupCallout tone="instinct" title="Completed by Instinct"');
  });
  it("Activity history includes dismissed proposals through a read-only lookup used only by an open card", () => {
    const fn = module.slice(module.indexOf("export async function dismissedBookingActions"), module.indexOf("export async function bookingActionVersions"));
    expect(fn).toContain("SELECT metadata FROM ops_chat_messages WHERE activeDedupKey LIKE");
    expect(fn).not.toMatch(/UPDATE|INSERT|DELETE|transaction/);
    expect(router).toContain("dismissedBookingActions: opsChatProcedure.input(idInput).output(z.array(bookingActionRecordSchema))\n      .query(");
    const panel = read("client/src/components/ClaudeBookingChangePanel.tsx"), card = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(panel).toContain("enabled: sms && expanded,");
    expect(card).toContain("useBookingChange(task, expanded)");
    expect(card).toContain("...(booking.dismissed ?? []).flatMap((dismissed) => bookingChangeHistory(dismissed)),");
  });
  it("the off switch is a single code setting", () => {
    expect(CLAUDE_BOOKING_ACTIONS_ENABLED).toBe(true);
    expect(module).toContain('if (!CLAUDE_BOOKING_ACTIONS_ENABLED) manual.push("Booking changes are switched off. Handle this task manually.");');
  });
  it("the Messages API connection, model and caching are not touched", () => {
    expect(module).not.toMatch(/runInitialLeadDraft|claudeAgentClient|cacheTtl|SESSION_MODEL_ID/);
  });
});
