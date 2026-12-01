// Autonomous booking actions (owner-approved 2026-11-29): the switches (all off), and full visibility on the existing
// task card (green "Resolved automatically by AI" on Done; what AI did and what staff still need to do on Open). The
// real component rendered offline (fake tRPC, no network, invented data). The run itself: the local-database test.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).React = React;

let current: any = null;
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: { enabled: boolean }) => options.enabled ? { data: current, isLoading: false, isError: false, isFetching: false } : { data: undefined, isLoading: false, isError: false } }));
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: async () => ({}) }) });
  return { trpc: {
    useUtils: () => ({ claudeCustomerTasks: { invalidate: async () => {} }, client: {} }),
    claudeCustomerTasks: {
      bookingActionVersions: { useQuery: () => ({ data: current ? { "9": "v1" } : {}, isLoading: false, isError: false }) },
      bookingActionVisits: { useQuery: () => ({ data: [], isLoading: false }) },
      setupBookingAction: mutation(), editBookingAction: mutation(), dismissBookingAction: mutation(), executeBookingAction: mutation(), verifyBookingAction: mutation(),
      beginBookingConfirmation: mutation(), finishBookingConfirmation: mutation(), retryTeamNotice: mutation(), markTeamNotice: mutation(),
    },
    bookings: { teams: { useQuery: () => ({ data: [], isLoading: false, isError: false }) } },
    leads: { sendMessage: mutation() },
  } };
});

describe("switches: one master and one per action, all ON from the start (owner, 2026-12-01); team changes have none", () => {
  it("existing Settings, General tab", () => {
    const settings = readFileSync("server/settingsRouter.ts", "utf8"), page = readFileSync("client/src/pages/SettingsExactLive.tsx", "utf8");
    for (const key of ["autoBookingActions", "autoBookingReschedule", "autoBookingRescheduleSeries", "autoBookingCancel", "autoBookingSkip", "autoBookingInstructions"]) {
      expect(settings).toMatch(new RegExp(`key: "${key}",\\n    value: "true",\\n    label: "[^"]+",\\n    description: "[^"]+",\\n    fieldType: "toggle",`));
    }
    // Admin staff (agent login), like the other admin-only settings; shown as its own card on the General tab.
    expect(settings).toContain("autopilotSwitches: adminAgentProcedure.query(");
    expect(settings).toContain("setAutopilotSwitch: adminAgentProcedure\n    .input(z.object({ key: z.enum(AUTOPILOT_SWITCH_KEYS), enabled: z.boolean() }))");
    expect(page).toContain("<section className=\"settings-column\"><AutopilotSwitchesLive />");
    expect(page).toContain("trpc.settings.setAutopilotSwitch.useMutation(");
    // STAGING ONLY test, separate from the task cards: shown only when the server says it is staging, refused elsewhere.
    expect(page).toContain("{switches.data?.stagingTest && <footer className=\"settings-staging-test\">");
    expect(settings).toContain("stagingTest: process.env.RAILWAY_ENVIRONMENT_NAME === \"staging\"");
    const run = readFileSync("server/instinct/bookingAutopilot.ts", "utf8");
    expect(run).toContain('if (environment !== "staging") throw new Error("The AI staging test runs on the staging site only.");');
    // No staff-facing "Let AI handle it": nothing on the task cards starts the AI.
    const panel = readFileSync("client/src/components/ClaudeBookingChangePanel.tsx", "utf8"), router = readFileSync("server/claudeCustomerTasksRouter.ts", "utf8");
    expect(panel).not.toMatch(/Let AI handle it|runBookingAutopilot|runAutopilotStagingTest/);
    expect(router).not.toMatch(/runBookingAutopilot|bookingAutopilot/);
    // Never closes a task: no task write in the autonomous run.
    expect(run).not.toMatch(/closeTask|completeTask|saveTask|status = "done"/);
    expect(settings).not.toMatch(/autoBookingTeam|autoBookingReassign/);
    const autopilot = readFileSync("server/instinct/bookingAutopilot.ts", "utf8");
    expect(autopilot).toContain("if (!setting || !await on(AUTOPILOT_MASTER_SETTING) || !await on(setting)) return \"off\";");
    expect(autopilot).not.toMatch(/runInitialLeadDraft|claudeAgentClient|cacheTtl|anthropic|leadflowBookingMessages/i); // no AI call; never the customer portal thread
  });
});

const task: any = { id: 9, sessionId: 4, customerPhone: "+13025550147", customerName: "Nora Lane", status: "done", sourceText: "Can we skip next week's cleaning?",
  title: "Skip", items: [{ id: "item-1", title: "Skip", evidenceQuote: "x", completedBy: { id: "leadflow-ai", name: "LeadFlow AI" }, completedAt: 5 }], activity: [] };
const AI = { id: "leadflow-ai", name: "LeadFlow AI" };
const record = (extra: any) => ({ version: 1, taskId: 9, source: "claude", itemId: "item-1", revision: 1, status: "closed",
  request: { type: "skip_visit", visitDate: "2026-12-04", jobId: null, newDate: null, newTime: null, evidenceQuote: "x", scope: "visit", instructions: null, teamId: null, teamName: null },
  execution: { by: AI, at: 1, bookingId: 77, jobId: 601, publicBookingNumber: "B-1", canonicalVisit: false, previous: { date: "2026-12-04", time: "09:00" },
    expected: { date: "2026-12-04", time: "09:00", arrivalWindow: null, cancelled: false }, availabilityConfirmed: false, lateRescheduleWarning: false,
    change: { kind: "skip_visit", scope: "visit", wholeBooking: false, changedJobIds: [601], instructions: null, team: null, original: { teamId: 1, teamName: "T", notesSha: "x" },
      continuation: { jobId: 603, date: "2026-12-11", time: "09:00", created: true }, protectedJobIds: [], protectedFingerprint: "f" } },
  verification: { outcome: "verified", method: "direct_readback", explanation: "The visit is skipped; the next one is kept.", checkedAt: 2, attempts: 1 },
  confirmation: { text: "Hi Nora, your cleaning has been skipped.", status: "sent", by: AI, at: 3 }, history: [{ action: "proposed", actor: null, at: 1, note: null }], ...extra });
let Panel: any;
const render = async (data: any, t: any = task) => { Panel ??= (await import("../client/src/components/ClaudeBookingChangePanel")).ClaudeBookingChangePanel; current = data;
  return renderToStaticMarkup(React.createElement(Panel, { task: t, manual: null })).replace(/<!-- -->/g, ""); };
const done = ["Skipped Friday, December 4 at 9:00 AM; next cleaning Friday, December 11 at 9:00 AM (regular schedule).", "Verified: The visit is skipped; the next one is kept.",
  "Confirmation sent to the customer: “Hi Nora, your cleaning has been skipped.”"];

describe("the existing task card shows everything AI did", () => {
  // Instinct completion experience (owner, 2026-12-01): the same records, shown as "Consider it handled." with a timeline.
  it("Handled by Instinct: 'Consider it handled.' with the request, before/after, recorded steps and completion time; no buttons", async () => {
    const { bookingChangeStatus } = await import("../client/src/components/ClaudeBookingChangePanel");
    const data = { enabled: true, visits: [], assessment: null, record: record({ autopilot: { outcome: "resolved", at: 4, done, remaining: [], completedAt: Date.UTC(2026, 11, 1, 15, 5) } }) };
    expect(bookingChangeStatus(data as any)).toEqual({ tone: "done", text: "Handled by Instinct · Awaiting review" });
    expect(bookingChangeStatus(data as any, true)).toEqual({ tone: "done", text: "Handled by Instinct · Reviewed" });
    const html = await render(data, { ...task, status: "unclaimed", completedBy: null, completedAt: null });
    expect(html).toContain('class="ici-detail ici-handled"'); expect(html).toContain("Autonomous execution"); expect(html).toContain("Consider it handled.");
    expect(html).toContain("Awaiting staff review · Everything above is already done. Review it, then use Mark done. Nothing is done or sent again.");
    expect(html).not.toMatch(/<button/); // reviewing can never execute or send anything
    const reviewed = await render(data, { ...task, status: "done", completedBy: { id: "11", name: "Ana" }, completedAt: Date.UTC(2026, 11, 1, 16, 0) });
    expect(reviewed).toContain("Reviewed and marked done by Ana · Dec 1, 11:00 AM"); expect(reviewed).not.toContain("Awaiting staff review");
    expect(html).toContain("“Can we skip next week&#x27;s cleaning?”");
    // Before / after and one step per record entry, each from the record (never invented).
    expect(html).toContain("Recurring cleaning skipped"); expect(html).toContain("Fri, Dec 4, 9 AM"); expect(html).toContain("Next cleaning · Fri, Dec 11, 9 AM");
    for (const step of ["Customer request understood", "Booking independently verified", "Customer confirmation sent"]) expect(html).toContain(step);
    expect(html).not.toContain("Cleaning team notified"); // no team text was recorded for this change
    expect(html).toContain("Completed Dec 1, 10:05 AM · Instinct");
    expect(html).toContain("Skipped · Verified · Confirmation sent"); expect(html).toContain("approved by LeadFlow AI"); // the existing card stays
    expect(html).not.toContain("Still needs staff");
  });
  it("Open: what AI already did and what staff still need to do; the existing controls stay", async () => {
    const { bookingChangeStatus } = await import("../client/src/components/ClaudeBookingChangePanel");
    const data = { enabled: true, visits: [], assessment: null, record: record({ status: "verified", confirmation: { text: "Hi Nora", status: "ready", by: null, at: null },
      autopilot: { outcome: "open", at: 4, done: done.slice(0, 2), remaining: ["The customer confirmation was not sent: send it from the card.", "Still to do: Add fridge"], completedAt: null } }) };
    expect(bookingChangeStatus(data as any)).toEqual({ tone: "warning", text: "Partially handled by Instinct · staff action needed" });
    const html = await render(data, { ...task, status: "unclaimed" });
    expect(html).toContain('class="ici-detail ici-partial"'); expect(html).toContain("Partially handled by Instinct"); expect(html).not.toContain("Consider it handled.");
    expect(html).toContain("Booking independently verified"); expect(html).toContain("Customer confirmation not sent"); expect(html).toContain("Still needs staff");
    expect(html).toContain("<li>Still to do: Add fridge</li>"); expect(html).toContain("Send confirmation"); // the existing next step
  });
  it("Not completed by Instinct: the failure, never a success", async () => {
    const { bookingChangeStatus } = await import("../client/src/components/ClaudeBookingChangePanel");
    const data = { enabled: true, visits: [], assessment: null, record: record({ status: "proposed", execution: null, verification: null, confirmation: null,
      history: [{ action: "proposed", actor: null, at: 1, note: null }, { action: "execution_failed", actor: AI, at: 3, note: null }],
      autopilot: { outcome: "open", at: 4, done: [], remaining: ["The change could not be made (conflict). Review it and approve it on the card."], completedAt: null } }) };
    expect(bookingChangeStatus(data as any)).toEqual({ tone: "warning", text: "Instinct couldn't make this change · staff needed" });
    const html = await render(data, { ...task, status: "unclaimed", items: [{ ...task.items[0], completedBy: null, completedAt: null }] });
    expect(html).toContain('class="ici-detail ici-failed"'); expect(html).toContain("Instinct couldn&#x27;t complete this"); expect(html).toContain("The change could not be made");
    expect(html).toContain("Why it stopped"); expect(html).not.toContain("Consider it handled."); expect(html).not.toContain("verified");
  });
  it("Not done automatically: the reasons, then the existing approval card; no 'Let AI handle it' anywhere", async () => {
    const proposal = (extra: any = {}, assessment: any = {}) => ({ enabled: true, visits: [{ jobId: 601, bookingId: 77, publicBookingNumber: "B-1", date: "2026-12-04", time: "09:00", arrivalWindow: null,
      serviceName: "S", address: "A", teamName: "T", recurrence: "weekly", canonicalVisit: false, continuation: true }],
      record: record({ status: "proposed", execution: null, verification: null, confirmation: null, ...extra }),
      assessment: { executable: true, manualReasons: [], warnings: [], visit: { jobId: 601, bookingId: 77, publicBookingNumber: "B-1", date: "2026-12-04", time: "09:00", arrivalWindow: null,
        serviceName: "S", address: "A", teamName: "T", recurrence: "weekly", canonicalVisit: false, continuation: true }, paymentStatus: "not_started", effectiveNewTime: null,
        requiresAvailabilityConfirmation: false, change: { scope: "visit", recurring: true, laterVisitCount: 0, nextVisit: null, team: null, currentTeamName: "T" }, ...assessment } });
    const open = { ...task, status: "unclaimed", items: [{ ...task.items[0], completedBy: null, completedAt: null }] };
    const fresh = await render(proposal(), open);
    expect(fresh).not.toContain("Let AI handle it"); expect(fresh).toContain("Approve skip");
    const notRun = await render(proposal({ autopilot: { outcome: "not_run", at: 4, done: [], remaining: ["The customer sent another message after this request. Read it before changing the booking."], completedAt: null } }), open);
    expect(notRun).toContain("Not done automatically"); expect(notRun).toContain("<li>The customer sent another message after this request. Read it before changing the booking.</li>");
    expect(notRun).toContain("Approve skip"); expect(notRun).not.toContain("Let AI handle it");
    expect(await render(proposal({ source: "staff" }), open)).not.toContain("Let AI handle it");
    expect(await render(proposal({ request: { ...record({}).request, type: "reassign_team", teamId: 2, teamName: "Team Two" } }, { change: { scope: "visit", recurring: true, laterVisitCount: 0, nextVisit: null, team: { id: 2, name: "Team Two" }, currentTeamName: "T" } }), open)).not.toContain("Let AI handle it");
  });
});
