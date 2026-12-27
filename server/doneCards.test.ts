// Done cards (owner-approved demo "Done cards", 2026-12-23): what an AI teammate did on a card, and the Closed today tab.
// Offline, invented data only. Display only: nothing here changes a task, a booking or a card.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { BookingActionRecord } from "@shared/claudeBookingActions";
import {
  DONE_MOMENT_WINDOW_MS, actionStep, bookingChangeHeadline, bookingChangeSteps, closingStep, doneWord, followThroughSteps,
  isAgentActorId, shouldCelebrate, taskReceipt, tookText,
} from "../client/src/baseboard/doneReceiptModel";
import { closedByAgent, filterClosed } from "../client/src/baseboard/boardTasksModel";
import { followThroughByCard } from "../client/src/baseboard/followThroughLine";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

const T0 = Date.UTC(2026, 11, 23, 21, 0, 0);
const record = (over: Record<string, unknown> = {}, execution: Record<string, unknown> = {}) => ({
  version: 1, taskId: 41, source: "claude", itemId: null, revision: 1, status: "verified",
  request: { type: "reschedule_visit" },
  execution: {
    by: { id: "leadflow-ai", name: "LeadFlow AI" }, at: T0 + 20_000, bookingId: 7, jobId: 9, publicBookingNumber: "B-7", canonicalVisit: true,
    previous: { date: "2026-12-24", time: "08:30" },
    expected: { date: "2026-12-24", time: "12:30", arrivalWindow: null, cancelled: false },
    availabilityConfirmed: true, lateRescheduleWarning: false, ...execution,
  },
  verification: { outcome: "verified", method: "direct_readback", explanation: "", checkedAt: T0 + 30_000, attempts: 1 },
  confirmation: { text: "You're all set for 12:30 PM.", status: "sent", by: null, at: T0 + 40_000 },
  teamNotice: null,
  autopilot: { outcome: "resolved", at: T0 + 40_000, done: [], remaining: [], completedAt: T0 + 40_000 },
  history: [],
  ...over,
}) as unknown as BookingActionRecord;
const task = (over: Record<string, unknown> = {}) => ({
  title: "Dana wants to move Thursday's cleaning", status: "open", receivedAt: T0, completedAt: null as number | null,
  completedBy: null as { id: string; name: string } | null, items: [] as Array<{ title: string; completedAt: number | null }>, ...over,
});
const base = { announcer: "Maya", record: null, followThrough: null, handledAt: null, first: "Dana", quote: "Can we do 12:30 instead?", source: "text" as const };

describe("who counts as an AI teammate", () => {
  it("maya-ai, a board teammate and Instinct; never a person", () => {
    expect(isAgentActorId("maya-ai")).toBe(true);
    expect(isAgentActorId("grant-ai")).toBe(true);
    expect(isAgentActorId("leadflow-ai")).toBe(true);
    expect(isAgentActorId("staff-12")).toBe(false);
    expect(isAgentActorId("12")).toBe(false);
    expect(isAgentActorId(null)).toBe(false);
  });
});

describe("the booking change done card", () => {
  it("a clear title only once the change is made and checked", () => {
    expect(bookingChangeHeadline(record(), "Dana")).toBe("Moved Dana's Dec 24 cleaning to 12:30 PM");
    expect(bookingChangeHeadline(record({}, { expected: { date: "2026-12-26", time: "10:00", arrivalWindow: null, cancelled: false } }), "Dana"))
      .toBe("Moved Dana's Dec 24 cleaning to Sat, Dec 26 at 10:00 AM");
    expect(bookingChangeHeadline(record({ request: { type: "cancel_visit" } }), "Dana")).toBe("Cancelled Dana's Dec 24 cleaning");
    expect(bookingChangeHeadline(record({ request: { type: "skip_visit" } }), "")).toBe("Skipped the Dec 24 cleaning");
    expect(bookingChangeHeadline(record({ status: "executed" }), "Dana")).toBeNull();
    expect(bookingChangeHeadline(record({ execution: null }), "Dana")).toBeNull();
  });
  it("every step in order: read, moved, checked, confirmed, and whether the task is closed", () => {
    const steps = bookingChangeSteps(record(), { ...task(), source: "text" }, "Dana", "Can we do 12:30 instead?");
    expect(steps.map((s) => s.text)).toEqual(["Read Dana's text", "Moved the cleaning", "Checked it saved on the schedule", "Confirmed with Dana",
      "Task still open: Mark done closes it"]);
    expect(steps[0]!.detail).toBe("“Can we do 12:30 instead?”");
    expect(steps[1]!.change).toEqual({ day: "Thu, Dec 24", from: "8:30 AM", to: "12:30 PM" });
    expect(steps.at(-1)!.kind).toBe("wait");
  });
  it("problems become steps for a person, never shown as done", () => {
    const steps = bookingChangeSteps(record({
      verification: { outcome: "not_verified", method: null, explanation: "", checkedAt: T0, attempts: 2 },
      teamNotice: { status: "uncertain", teamName: "Team Rose", text: "Heads up", at: T0 },
      confirmation: { text: "x", status: "uncertain", by: null, at: T0 },
    }), { ...task(), source: "call" }, "Dana", null);
    expect(steps[0]!.text).toBe("Listened to Dana's call");
    expect(steps.filter((s) => s.kind === "you").map((s) => s.text)).toEqual([
      "Couldn't confirm it saved: please check the schedule", "The text to Team Rose may not have gone out", "The confirmation to Dana may not have gone out"]);
  });
  it("the last step says who closed it", () => {
    expect(closingStep(task({ status: "done", completedAt: T0, completedBy: { id: "maya-ai", name: "Maya" } })).text).toBe("Closed the task");
    expect(closingStep(task({ status: "done", completedAt: T0, completedBy: { id: "staff-3", name: "Jo Park" } })).text).toBe("Jo closed the task");
    expect(closingStep(task()).kind).toBe("wait");
  });
});

describe("a teammate's saved actions in plain words", () => {
  it("texts keep the words that were sent; bookkeeping is hidden; failures go to a person", () => {
    expect(actionStep({ tool: "text_customer", ok: true, summary: 'Texted Dana: "See you at 12:30!"', at: T0 })).toEqual(
      { text: "Texted Dana", detail: "“See you at 12:30!”", at: T0, kind: "done" });
    expect(actionStep({ tool: "claim_task", ok: true, summary: "Claimed task #4" })).toBeNull();
    expect(actionStep({ tool: "finish_card", ok: true, summary: "x" })).toBeNull();
    expect(actionStep({ tool: "text_team", ok: false, summary: "Team Rose has no phone" })).toEqual(
      { text: "Didn't work: Team Rose has no phone", at: null, kind: "you" });
    expect(actionStep({ tool: "set_timer", ok: true, summary: 'Timer: check at 3:15 PM: "ETA reply"' })!.text).toBe("Set a reminder to check back 3:15 PM");
    expect(actionStep({ tool: "set_timer", ok: true, summary: 'Timer: check at 9:00 AM: "Check whether Vinu (booking 4, +1555) paid. Use payments_check."' })!.detail).toBe("Check whether Vinu paid.");
    expect(actionStep({ tool: "complete_task", ok: true, summary: "Closed task #4" })!.kind).toBe("closing");
    expect(actionStep({ tool: "create_task", ok: true, summary: 'Created task #9 "Call Dana back"' })).toEqual(
      { text: "Made a task for staff", detail: "Call Dana back", at: null, kind: "you" });
  });
  it("in order, repeats collapsed, closing last, the summary when there were only lookups", () => {
    const steps = followThroughSteps([
      { tool: "complete_task", ok: true, summary: "Closed task #4", at: T0 + 50 },
      { tool: "text_customer", ok: true, summary: 'Texted Dana: "On it"', at: T0 + 10 },
      { tool: "text_customer", ok: true, summary: 'Texted Dana: "On it"', at: T0 + 20 },
    ], T0 + 60, "Sorted Dana's time");
    expect(steps.map((s) => s.text)).toEqual(["Texted Dana", "Closed the task"]);
    expect(steps[1]!.at).toBe(T0 + 50);
    expect(followThroughSteps([], T0, "Compared the Launch27 change").map((s) => [s.text, s.at])).toEqual([["Compared the Launch27 change", T0]]);
    expect(followThroughSteps(null, T0, null)).toEqual([]);
  });
});

describe("which cards get a done card", () => {
  it("a task only a person worked on keeps its usual card", () => {
    expect(taskReceipt(task(), base)).toBeNull();
    expect(taskReceipt(task({ status: "done", completedAt: T0, completedBy: { id: "staff-3", name: "Jo Park" } }), base)).toBeNull();
  });
  it("Instinct's own booking change, task still open: Handled, with the real headline (no fake 'closed')", () => {
    const receipt = taskReceipt(task(), { ...base, record: record() })!;
    expect(receipt.state).toBe("handled");
    expect(receipt.agent).toBe("Maya");
    expect(receipt.title).toBe("Moved Dana's Dec 24 cleaning to 12:30 PM");
    expect(receipt.closedAt).toBeNull();
    expect(receipt.steps.at(-1)!.text).toBe("Task still open: Mark done closes it");
  });
  it("closed by a teammate: Closed, by that teammate", () => {
    const receipt = taskReceipt(task({ status: "done", completedAt: T0 + 90_000, completedBy: { id: "grant-ai", name: "Grant" } }), base)!;
    expect(receipt).toMatchObject({ state: "closed", agent: "Grant", closer: null, closedAt: T0 + 90_000 });
    expect(receipt.steps.map((s) => s.text)).toEqual(["Read Dana's text", "Closed the task"]);
  });
  it("Instinct ('leadflow-ai') closing keeps the board teammate's name", () => {
    expect(taskReceipt(task({ status: "done", completedAt: T0, completedBy: { id: "leadflow-ai", name: "LeadFlow AI" } }), base)!.agent).toBe("Maya");
  });
  it("AI did the work, a person pressed Mark done: Closed, and it says who", () => {
    const receipt = taskReceipt(task({ status: "done", completedAt: T0, completedBy: { id: "staff-3", name: "Jo Park" } }), { ...base, record: record() })!;
    expect(receipt.state).toBe("closed");
    expect(receipt.closer).toBe("Jo");
    expect(receipt.steps.at(-1)!.text).toBe("Jo closed the task");
  });
  it("follow-through that needs a person: Over to you, with the card's own title", () => {
    const receipt = taskReceipt(task(), { ...base, followThrough: { name: "Felix", state: "needs_you", summary: "No free team Friday", at: T0 + 5, startedAt: T0, actions: [] } })!;
    expect(receipt.state).toBe("you");
    expect(receipt.agent).toBe("Felix");
    expect(receipt.title).toBe(task().title);
    expect(receipt.steps.at(-1)).toMatchObject({ text: "No free team Friday", kind: "you" });
  });
  it("follow-through still working is not a done card", () => {
    expect(taskReceipt(task(), { ...base, followThrough: { name: "Felix", state: "working", summary: null, at: T0, startedAt: T0, actions: [] } })).toBeNull();
  });
});

describe("the finish moment", () => {
  it("plays once per card, only for cards finished in the last 12 hours", () => {
    const now = T0 + 60_000;
    expect(shouldCelebrate(T0, now, new Set(), "task:1")).toBe(true);
    expect(shouldCelebrate(T0, now, new Set(["task:1"]), "task:1")).toBe(false);
    expect(shouldCelebrate(now - DONE_MOMENT_WINDOW_MS - 1, now, new Set(), "task:1")).toBe(false);
    expect(shouldCelebrate(null, now, new Set(), "task:1")).toBe(false);
  });
  it("how long it took, in plain words", () => {
    expect(tookText(T0, T0 + 48_000)).toBe("took 48 sec");
    expect(tookText(T0, T0 + 4 * 60_000)).toBe("took 4 min");
    expect(tookText(T0, T0 + 2 * 3_600_000)).toBeNull();
    expect(tookText(T0, T0 - 1)).toBeNull();
  });
  it("each teammate's own word", () => {
    expect(doneWord("Maya")).toBe("Sorted!");
    expect(doneWord("Grant")).toBe("Checks out.");
    expect(doneWord("Someone New")).toBe("Done!");
  });
});

describe("Closed today: tasks closed by AI teammates are listed and can be filtered", () => {
  const list = [
    { id: 1, status: "done", completedBy: { id: "maya-ai", name: "Maya" } },
    { id: 2, status: "done", completedBy: { id: "staff-3", name: "Jo Park" } },
    { id: 3, status: "done", completedBy: { id: "leadflow-ai", name: "LeadFlow AI" } },
  ] as const;
  it("Everyone / AI team / People", () => {
    expect(closedByAgent(list[0])).toBe(true);
    expect(closedByAgent({ status: "open", completedBy: { id: "maya-ai", name: "Maya" } })).toBe(false);
    expect(filterClosed(list, "all").map((t) => t.id)).toEqual([1, 2, 3]);
    expect(filterClosed(list, "ai").map((t) => t.id)).toEqual([1, 3]);
    expect(filterClosed(list, "people").map((t) => t.id)).toEqual([2]);
  });
  it("the panel shows the tab, the chips and the AI tag", () => {
    const panel = read("client/src/baseboard/BoardTasksPanel.tsx");
    expect(panel).toContain('label: "Closed today"');
    expect(panel).toContain("filterClosed(doneToday, closedFilter)");
    expect(panel).toContain('className="bb-tp-aitag"');
  });
});

describe("follow-through saved actions reach the card (display only)", () => {
  it("each action's time, and when the teammate picked the card up, are read from the saved card reply", () => {
    const map = followThroughByCard([{ threadParentId: 5, role: "agent", from: "Felix", ts: T0,
      metadata: JSON.stringify({ agentFollowThrough: { cardId: 5, state: "handled", summary: "Texted Dana", at: T0 + 100 },
        mayaActions: [{ tool: "text_customer", ok: true, summary: 'Texted Dana: "Hi"', at: T0 + 40 }, { tool: "bad" }] }) }]);
    expect(map.get(5)).toMatchObject({ startedAt: T0, actions: [{ tool: "text_customer", ok: true, summary: 'Texted Dana: "Hi"', at: T0 + 40 }] });
  });
  it("the server stamps each action with its time (no other change to the tool loop)", () => {
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain("if (result.action) actions.push({ ...result.action, at: Date.now() });");
  });
});

describe("Instinct closes a fully finished booking change (owner, 2026-12-23)", () => {
  it("only a possible fee, a possible schedule conflict or money on a cancelled booking keeps the task open", async () => {
    const { isStaffWarning } = await import("./instinct/bookingAutopilot");
    expect(isStaffWarning("Fee check: Within 24 hours of the visit: the $70 late-reschedule fee may apply.")).toBe(true);
    expect(isStaffWarning("Possible schedule conflict: Team A is marked unavailable on Fri, Jan 2.")).toBe(true);
    expect(isStaffWarning("Money on this booking is left as it is.")).toBe(true);
    for (const line of ["Rescheduled Fri → Sat at 2:00 PM.", "Note: Short gap to the next cleaning.", "On the schedule as Unassigned.", "Booked without a saved card (none on file)."])
      expect(isStaffWarning(line)).toBe(false);
  });
  it("Maya's own runs close in her name; the card wording says Closed when an AI closed it", () => {
    const tools = fs.readFileSync(path.resolve(__dirname, "maya/tools.ts"), "utf8");
    expect(tools).toContain("senderName: ACTOR.name, closer: { ...ACTOR } });");
    const card = fs.readFileSync(path.resolve(__dirname, "../client/src/components/ClaudeCustomerTasks.tsx"), "utf8");
    expect(card).toContain('bookingChangeStatus(booking.data, task.status === "done", task.status === "done" && /^[a-z]+-ai$/.test(task.completedBy?.id ?? ""));');
  });
});

