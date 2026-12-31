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
    // The new salesperson's own switch card (owner-approved 2026-12-15) sits just above this one.
    expect(page).toContain("<section className=\"settings-column\"><SalesAgentSwitchLive /><AiModelsLive /><AutopilotSwitchesLive />");
    expect(page).toContain("trpc.settings.setAutopilotSwitch.useMutation(");
    // Release: no staging-only test path at all (the AI starts only after its reply to a customer is accepted).
    const run = readFileSync("server/instinct/bookingAutopilot.ts", "utf8");
    for (const source of [page, settings, run]) expect(source).not.toMatch(/runAutopilotStagingTest|stagingTest|Staging test/);
    // No staff-facing "Let AI handle it": nothing on the task cards starts the AI.
    const panel = readFileSync("client/src/components/ClaudeBookingChangePanel.tsx", "utf8"), router = readFileSync("server/claudeCustomerTasksRouter.ts", "utf8");
    expect(panel).not.toMatch(/Let AI handle it|runBookingAutopilot|runAutopilotStagingTest/);
    expect(router).not.toMatch(/runBookingAutopilot|bookingAutopilot/);
    // A finished change closes its card in one place, only when every part of the request is done and nothing needs staff
    // (owner, 2026-12-23 and 2026-12-29: one request, one card).
    expect(run).not.toMatch(/saveTask|status = "done"|completeTask\(/);
    expect(run).toContain('if (outcome === "resolved") await settleChangeCard(db, taskId, deps.closer ?? AI);');
    const settle = readFileSync("server/instinct/changeParts.ts", "utf8");
    // An AI teammate who has the card (Maya) closes it in their own name; a person who claimed it still keeps it (owner, 2026-12-30).
    expect(settle).toContain("if ((!card.owner || card.owner.id === closer.id || aiOwner) && await nothingLeftOnCard(tx, card)) { markCardDone(card, aiOwner ?? closer, now); changed = true; }");
    expect(settle).toContain("const aiOwner = card.owner && AI_OWNER.test(card.owner.id) ? card.owner : null;");
    // A warning still keeps the card open, now as a step of its own until it's answered (owner-approved 2026-12-30).
    expect(settle).toContain(".every(kind => items.some(item => item.id === changeFlagStepId(kind, record.taskId) && item.completedBy));");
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
  // Task popup layout (owner, 2026-12-07): the request and the customer's words at the top, then ONE callout saying what
  // Instinct did / what is still to do / why it stopped, then the details. Instinct's steps are under Activity (the task card).
  it("Handled by Instinct: the request, the customer's words, one 'Completed by Instinct' band, the details; no buttons", async () => {
    const { bookingChangeStatus } = await import("../client/src/components/ClaudeBookingChangePanel");
    const data = { enabled: true, visits: [], assessment: null, record: record({ autopilot: { outcome: "resolved", at: 4, done, remaining: [], completedAt: Date.UTC(2026, 11, 1, 15, 5) } }) };
    expect(bookingChangeStatus(data as any)).toEqual({ tone: "done", text: "Handled by Instinct · Awaiting review" });
    expect(bookingChangeStatus(data as any, true)).toEqual({ tone: "done", text: "Handled by Instinct · Reviewed" });
    expect(bookingChangeStatus(data as any, true, true)).toEqual({ tone: "done", text: "Handled by Instinct · Closed" }); // closed by the AI itself
    const html = await render(data, { ...task, status: "unclaimed", completedBy: null, completedAt: null });
    expect(html).toContain('<p class="tp-kicker">Skip</p><h3 class="tp-title">Skip a cleaning</h3>');
    expect(html).toContain("Friday, December 4 · 9:00 AM</p></header>");
    expect(html).toContain("<figcaption>Customer message</figcaption><blockquote>“Can we skip next week&#x27;s cleaning?”</blockquote>");
    expect(html).toContain('<section class="tp-callout tp-callout-instinct" aria-label="Completed by Instinct">');
    expect(html).toContain('<p class="tp-callout-text">Skipped Fri, Dec 4, 9 AM · Verified · Confirmation sent</p>');
    expect(html).toContain("Skipped</dt><dd><span>Friday, December 4 · 9:00 AM</span></dd>");
    expect(html).toContain("Next cleaning</dt><dd><span>Friday, December 11 · 9:00 AM</span></dd>");
    // The booking number is folded away, not in the main view.
    expect(html).toMatch(/<details class="tp-more"><summary>View extras &amp; booking details[\s\S]*?Booking<\/dt><dd><span>B-1<\/span>/);
    expect(html).not.toMatch(/<button/); // reviewing can never execute or send anything
    expect(html).not.toContain("Team texted"); // no team text was recorded for this change
    expect(html).not.toMatch(/tp-callout-todo|tp-callout-stopped|Needs your approval/);
  });
  it("Open: what AI already did and what staff still need to do; the existing controls stay", async () => {
    const { bookingChangeStatus } = await import("../client/src/components/ClaudeBookingChangePanel");
    const data = { enabled: true, visits: [], assessment: null, record: record({ status: "verified", confirmation: { text: "Hi Nora", status: "ready", by: null, at: null },
      autopilot: { outcome: "open", at: 4, done: done.slice(0, 2), remaining: ["The customer confirmation was not sent: send it from the card.", "Still to do: Add fridge"], completedAt: null } }) };
    expect(bookingChangeStatus(data as any)).toEqual({ tone: "warning", text: "Partially handled by Instinct · staff action needed" });
    const html = await render(data, { ...task, status: "unclaimed" });
    expect(html).toContain('<section class="tp-callout tp-callout-todo" aria-label="Instinct did part of this · still to do">');
    expect(html).toContain('<ul class="tp-callout-list"><li>The customer confirmation was not sent: send it from the card.</li><li>Still to do: Add fridge</li></ul>');
    expect(html).not.toContain("Completed by Instinct");
    expect(html).toContain('<textarea class="cbc-textarea" aria-label="Confirmation to the customer" maxLength="1600">Hi Nora</textarea>');
    expect(html).toContain("Send confirmation</button>"); // the existing next step
  });
  it("Not completed by Instinct: the failure, never a success", async () => {
    const { bookingChangeStatus } = await import("../client/src/components/ClaudeBookingChangePanel");
    const data = { enabled: true, visits: [], assessment: null, record: record({ status: "proposed", execution: null, verification: null, confirmation: null,
      history: [{ action: "proposed", actor: null, at: 1, note: null }, { action: "execution_failed", actor: AI, at: 3, note: null }],
      autopilot: { outcome: "open", at: 4, done: [], remaining: ["The change could not be made (conflict). Review it and approve it on the card."], completedAt: null } }) };
    expect(bookingChangeStatus(data as any)).toEqual({ tone: "warning", text: "Instinct couldn't make this change · staff needed" });
    const html = await render(data, { ...task, status: "unclaimed", items: [{ ...task.items[0], completedBy: null, completedAt: null }] });
    expect(html).toContain('<section class="tp-callout tp-callout-stopped" aria-label="Instinct couldn&#x27;t make this change">');
    expect(html).toContain('<p class="tp-callout-text">The change could not be made (conflict). Review it and approve it on the card.</p>');
    expect(html).not.toContain("Completed by Instinct"); expect(html).not.toContain("Verified");
    expect(html).toContain("Approve skip</button>"); // the existing approval stays
  });
  it("Not done automatically: the reasons in the approval callout, then the existing approval; no 'Let AI handle it' anywhere", async () => {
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
    expect(notRun).toContain('<section class="tp-callout tp-callout-todo" aria-label="Needs your approval">');
    expect(notRun).toContain('<p class="tp-callout-text">The customer sent another message after this request. Read it before changing the booking.</p>');
    expect(fresh).toContain('<p class="tp-callout-text">Check the change, then approve it.</p>');
    expect(notRun).toContain("Approve skip"); expect(notRun).not.toContain("Let AI handle it");
    expect(await render(proposal({ source: "staff" }), open)).not.toContain("Let AI handle it");
    expect(await render(proposal({ request: { ...record({}).request, type: "reassign_team", teamId: 2, teamName: "Team Two" } }, { change: { scope: "visit", recurring: true, laterVisitCount: 0, nextVisit: null, team: { id: 2, name: "Team Two" }, currentTeamName: "T" } }), open)).not.toContain("Let AI handle it");
  });
});

// Task popup (owner, 2026-12-07): the headline says what happened in a few words, the line under it gives the context, and
// only what the headline cannot carry is shown below it (the full new instructions, extras, price). Each fact once; a value
// is crossed out only where it really changed.
describe("task popup: headline", () => {
  const base = (type: string, change: any, extra: any = {}) => {
    const r: any = record({});
    return { ...r, request: { ...r.request, type }, execution: { ...r.execution, previous: { date: "2026-12-07", time: "14:30" },
      expected: { date: "2026-12-07", time: "14:30", arrivalWindow: null, cancelled: false }, change: change === null ? undefined : { ...r.execution.change, ...change }, ...extra } };
  };
  const text = "Please park on the street. Do not leave your car in the roundabout unless you leave the keys with the front desk.";
  it("instructions: the appointment once, the full new instructions, and later appointments only when they changed too", async () => {
    const { instinctHeadline } = await import("../client/src/components/InstinctCompletion");
    expect(instinctHeadline(base("update_instructions", { kind: "update_instructions", instructions: text, continuation: null }), "handled")).toEqual({
      title: "Cleaning instructions updated", sub: "Mon, Dec 7, 2:30 PM", instructions: { label: "New instructions", text }, rows: [] });
    expect(instinctHeadline(base("update_instructions", { kind: "update_instructions", scope: "future", instructions: text, continuation: null }), "handled").sub)
      .toBe("Mon, Dec 7, 2:30 PM and every later appointment");
  });
  it("instructions with extras: the extras and the price before and after", async () => {
    const { instinctHeadline } = await import("../client/src/components/InstinctCompletion");
    const { rows } = instinctHeadline(base("update_instructions", { kind: "update_instructions", instructions: "Extras: Inside oven", continuation: null,
      extras: { items: [{ id: "inside-oven", label: "Inside oven", action: "add", quantity: 1, unitPriceCents: 3500 }], jobId: 601, date: "2026-12-07", beforeCents: 21500, afterCents: 25000, method: "appointment" } }), "handled");
    expect(rows).toEqual([{ key: "extras", label: "Extras", old: null, value: "Added Inside oven" }, { key: "price", label: "Price", old: "$215.00", value: "$250.00" }]);
  });
  it("team, reschedule, cancel, skip and book again: one line each", async () => {
    const { instinctHeadline } = await import("../client/src/components/InstinctCompletion");
    const head = (record: any) => { const h = instinctHeadline(record, "handled"); return [h.title, h.sub]; };
    expect(head(base("reassign_team", { kind: "reassign_team", team: { id: 2, name: "Martha Calderon" }, original: { teamId: 1, teamName: "Onilda", notesSha: "x" }, continuation: null })))
      .toEqual(["Team changed to Martha Calderon", "Mon, Dec 7, 2:30 PM · was Onilda"]);
    expect(head(base("reschedule_visit", null, { expected: { date: "2026-12-09", time: "10:00", arrivalWindow: null, cancelled: false } }))).toEqual(["Rescheduled to Wed, Dec 9, 10 AM", "Was Mon, Dec 7, 2:30 PM"]);
    expect(head(base("cancel_visit", null, { expected: { date: null, time: null, arrivalWindow: null, cancelled: true } }))).toEqual(["Cancelled Mon, Dec 7, 2:30 PM", null]);
    expect(head(base("skip_visit", { kind: "skip_visit", continuation: { jobId: 603, date: "2026-12-14", time: "14:30", created: true } }))).toEqual(["Skipped Mon, Dec 7, 2:30 PM", "Next cleaning Mon, Dec 14, 2:30 PM"]);
    expect(head(base("book_again", null, { publicBookingNumber: "MIB-1", expected: { date: "2026-12-12", time: "09:30", arrivalWindow: null, cancelled: false },
      bookAgain: { sourceBookingId: 5, sourcePublicBookingNumber: "B-OLD", priceCents: 18000, card: null, teamName: null, teamNote: null } }))).toEqual(["Booked again for Sat, Dec 12, 9:30 AM", "MIB-1 · copy of B-OLD"]);
  });
  it("the popup shows the instructions in full, once, and never crosses out the appointment", async () => {
    const r = base("update_instructions", { kind: "update_instructions", instructions: text, continuation: null });
    const data = { enabled: true, visits: [], assessment: null, record: { ...r, autopilot: { outcome: "resolved", at: 4, done: [], remaining: [], completedAt: 5 } } };
    const html = await render(data, { ...task, status: "unclaimed", completedBy: null, completedAt: null });
    expect(html).toContain(`<div class="tp-row tp-row-long"><dt>`); expect(html).toContain(`New instructions</dt><dd><span>${text}</span></dd>`);
    expect(html.split(text).length - 1).toBe(1); expect(html).not.toContain("<s>");
    // The cleaning's date is shown once, under the title.
    expect(html.split("Monday, December 7 · 2:30 PM").length - 1).toBe(1);
  });
});
