// The unified booking-change card (owner-approved 2026-11-29): one card for all five actions, Claude's or staff's. The real
// component rendered offline (fake tRPC, no network, invented data). Interaction (auto-save, set-up, approval) is covered
// in the local browser run against the real app.
import { expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).React = React;

let current: any = null;
let teams: any = { data: [{ id: 2, name: "Fictional Team Two" }, { id: 3, name: "Fictional Team Three" }], isLoading: false, isError: false };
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
    bookings: { teams: { useQuery: () => teams } },
    leads: { sendMessage: mutation() },
  } };
});

const task: any = { id: 9, sessionId: 4, customerPhone: "+13025550147", customerName: "Maya Lane", status: "claimed", sourceText: "Can we skip next week's cleaning?",
  title: "Booking request", items: [{ id: "item-1", title: "Skip next week", evidenceQuote: "skip next week's cleaning", completedBy: null, completedAt: null }], activity: [] };
const weekly = { jobId: 601, bookingId: 77, publicBookingNumber: "B-10432", date: "2026-12-04", time: "09:00", arrivalWindow: null, serviceName: "Standard cleaning",
  address: "123 Test St", teamName: "Fictional Team One", recurrence: "weekly", canonicalVisit: false, continuation: true };
const oneTime = { ...weekly, jobId: 501, date: "2026-12-05", recurrence: "one-time", canonicalVisit: true, continuation: undefined };
const record = (request: any, extra: any = {}) => ({ version: 1, taskId: 9, source: "claude", itemId: "item-1", revision: 1, status: "proposed", execution: null,
  verification: null, confirmation: null, history: [{ action: "proposed", actor: null, at: 1, note: null }], request: { visitDate: weekly.date, jobId: null, newDate: null, newTime: null, evidenceQuote: "x", ...request }, ...extra });
const assessment = (visit: any, change: any = {}, extra: any = {}) => ({ executable: true, manualReasons: [], warnings: [], visit, paymentStatus: "captured", effectiveNewTime: null,
  requiresAvailabilityConfirmation: false, change: { scope: "visit", recurring: true, laterVisitCount: 0, nextVisit: null, team: null, currentTeamName: visit.teamName, ...change }, ...extra });
const view = (rec: any, assess: any) => ({ enabled: true, visits: [weekly, oneTime], record: rec, assessment: assess });
let Panel: any;
const render = (data: any, manual: any = null) => { current = data; return renderToStaticMarkup(React.createElement(Panel, { task, manual })).replace(/<!-- -->/g, ""); };
const actionSelect = (html: string) => html.match(/<select[^>]*>(.*?)<\/select>/)![1];
const noIcons = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "");
// Task popup layout (owner, 2026-12-07): the request at the top, one callout, a short list of details (the fields stay on
// the card behind "Edit", same auto-save), and the main button in the popup's fixed footer (in place outside the popup).
const approve = (label: string, disabled = false) => `<div class="tp-actions"><button type="button" class="cct-primary"${disabled ? ' disabled=""' : ""}>${label}</button></div>`;

it("one card for every action: same action and appointment dropdowns, only that action's fields, one approve button", async () => {
  Panel = (await import("../client/src/components/ClaudeBookingChangePanel")).ClaudeBookingChangePanel;
  const skip = render(view(record({ type: "skip_visit", scope: "visit" }), assessment(weekly, { nextVisit: { date: "2026-12-11", time: "09:00" } },
    { warnings: ["Nothing is charged or refunded. The skipped visit is simply not done."] })));
  for (const label of ["Reschedule", "Cancel", "Skip appointment", "Update cleaning instructions", "Change team"]) expect(actionSelect(skip)).toContain(`>${label}</option>`);
  expect(skip).toContain('<p class="tp-kicker">Skip</p><h3 class="tp-title">Skip a cleaning</h3>'); expect(skip).toContain("<blockquote>“Can we skip next week&#x27;s cleaning?”</blockquote>");
  expect(skip).toContain('<section class="tp-callout tp-callout-todo" aria-label="Needs your approval">');
  expect(noIcons(skip)).toContain("<dt>Skip</dt><dd><span>Friday, December 4 · 9:00 AM</span></dd>");
  expect(noIcons(skip)).toContain("<dt>Next cleaning</dt><dd><span>Friday, December 11 · 9:00 AM (no change)</span></dd>");
  expect(noIcons(skip)).toContain('<details class="tp-more"><summary>View extras &amp; booking details</summary><dl class="tp-rows"><div class="tp-row"><dt>Booking</dt><dd><span>B-10432</span></dd>');
  // The fields are still on the card (hidden until Edit), with the same summary.
  expect(skip).toContain('<div class="tp-editor" hidden="">'); expect(skip).toContain("<s>Fri, Dec 4 · 9:00 AM</s> → Skipped");
  expect(skip).toContain('<div class="tp-links"><button type="button">Edit</button><button type="button" class="tp-link-muted">Dismiss</button></div>');
  expect(skip).toContain(approve("Approve skip")); expect(skip.match(/Approve skip/g)?.length).toBe(1);
  expect(skip).not.toContain("Nothing is charged"); expect(skip).not.toMatch(/New date|New team|Applies to|Add<\/span>/);

  const instructions = render(view(record({ type: "update_instructions", scope: "future", instructions: "Use the side door." }), assessment(weekly, { scope: "future", laterVisitCount: 1 })));
  expect(instructions).toContain(">Use the side door.</textarea>"); expect(instructions).toContain('<option value="future" selected="">This and future appointments</option>');
  expect(instructions).toContain("Fri, Dec 4 and every later appointment"); expect(instructions).toContain(approve("Approve instructions"));
  expect(noIcons(instructions)).toContain('<div class="tp-row tp-row-long"><dt>New instructions</dt><dd><span>Use the side door.</span></dd></div><div class="tp-row"><dt>Applies to</dt><dd><span>This and every later cleaning</span></dd></div>');

  const resched = render(view(record({ type: "reschedule_visit", visitDate: oneTime.date, newDate: "2026-12-08", newTime: "14:00" }),
    assessment(oneTime, {}, { warnings: ["Within 24 hours of the visit: the $70 late-reschedule fee may apply. Staff decide; nothing is charged.", "LeadFlow can't check team availability. Confirm it before executing."] })));
  expect(resched).toContain("New date"); expect(resched).toContain("<s>Sat, Dec 5 · 9:00 AM</s> → Tue, Dec 8 · 2:00 PM");
  expect(resched).toContain("late-reschedule fee may apply"); expect(resched).not.toContain("team availability"); expect(resched).toContain(approve("Approve reschedule"));
  expect(noIcons(resched)).toContain("<dt>Now</dt><dd><span>Saturday, December 5 · 9:00 AM</span></dd></div><div class=\"tp-row\"><dt>Move to</dt><dd><span>Tuesday, December 8 · 2:00 PM</span></dd>");
  expect(resched).not.toContain("Applies to"); // one-time booking

  const cancel = render(view(record({ type: "cancel_visit", visitDate: oneTime.date }), assessment(oneTime)));
  expect(cancel).toContain("<s>Sat, Dec 5 · 9:00 AM</s> → Cancelled"); expect(cancel).toContain(approve("Approve cancellation"));
  expect(noIcons(cancel)).toContain("<dt>Cancel</dt><dd><span>Saturday, December 5 · 9:00 AM</span></dd>");
  // Reschedule and cancel offer only the booking's own appointments; the other actions offer every upcoming one.
  expect(cancel).not.toContain("Fri, Dec 4 · 9:00 AM</option>"); expect(skip).toContain("Fri, Dec 4 · 9:00 AM</option>");
});

it("team: chosen directly on the card; the requested team is shown; plain notes only", async () => {
  Panel ??= (await import("../client/src/components/ClaudeBookingChangePanel")).ClaudeBookingChangePanel;
  const asked = render(view(record({ type: "reassign_team", scope: "visit", teamId: null, teamName: "Team Two" }),
    assessment(weekly, {}, { executable: false, manualReasons: ['The customer asked for "Team Two". Choose the new team.'], warnings: ["LeadFlow can't check the new team's schedule. Make sure the team is available before approving."] })));
  expect(asked).toContain("Customer asked for “Team Two”."); expect(asked).toContain(">Fictional Team Two</option>");
  expect(asked).toContain('<section class="tp-callout tp-callout-todo" aria-label="Needs attention">'); expect(asked).toContain("<li>Choose the new team.</li>");
  expect(asked).not.toContain("The customer asked for &quot;");
  // No team chosen yet: the fields are shown straight away (no short list to read), and Approve waits.
  expect(asked).toContain('<div class="tp-editor">'); expect(asked).not.toContain("tp-details");
  expect(asked).toContain(approve("Approve team change", true));
  const chosen = render(view(record({ type: "reassign_team", scope: "visit", teamId: 2, teamName: "Fictional Team Two" }),
    assessment(weekly, { team: { id: 2, name: "Fictional Team Two" } }, { warnings: ["LeadFlow can't check the new team's schedule. Make sure the team is available before approving."] })));
  expect(chosen).toContain('<option value="2" selected="">Fictional Team Two</option>');
  expect(chosen).toContain("<s>Fictional Team One</s> → Fictional Team Two"); expect(chosen).toContain('<p class="tp-callout-text">Make sure Fictional Team Two is available.</p>');
  expect(noIcons(chosen)).toContain("<dt>Team</dt><dd><s>Fictional Team One</s><span>Fictional Team Two</span></dd>");
  expect(chosen).toContain(approve("Approve team change"));
  expect(chosen).not.toMatch(/recurring visit|continuation|cadence|booking record/i); // no technical explanations
  // Launch27 / unclear: no Approve on the card (the manual notice is shown by the task card).
  expect(render(view(record({ type: "skip_visit", scope: "visit" }), assessment(weekly)), { source: "launch27", launch27BookingIds: [1] })).not.toContain("Approve");
});

it("after approval every action shares the same states: not verified → verified with confirmation → one done line", async () => {
  Panel ??= (await import("../client/src/components/ClaudeBookingChangePanel")).ClaudeBookingChangePanel;
  const execution = (change: any) => ({ by: { id: "11", name: "Ana" }, at: 1, bookingId: 77, jobId: 601, publicBookingNumber: "B-10432", canonicalVisit: false,
    previous: { date: "2026-12-04", time: "09:00" }, expected: { date: "2026-12-04", time: "09:00", arrivalWindow: null, cancelled: false }, availabilityConfirmed: true, lateRescheduleWarning: false, change });
  const base = { kind: "skip_visit", scope: "visit", wholeBooking: false, changedJobIds: [601], instructions: null, team: null,
    original: { teamId: 1, teamName: "Fictional Team One", notesSha: "x" }, continuation: { jobId: 603, date: "2026-12-11", time: "09:00", created: true }, protectedJobIds: [], protectedFingerprint: "f" };
  const verified = { outcome: "verified", method: "direct_readback", explanation: "ok", checkedAt: 2, attempts: 1 };
  const failed = render({ enabled: true, visits: [], assessment: null, record: record({ type: "skip_visit" }, { status: "verification_failed", execution: execution(base),
    verification: { ...verified, outcome: "not_verified", explanation: "Not verified: something changed." } }) });
  expect(failed).toContain('<section class="tp-callout tp-callout-stopped" aria-label="Changed · not verified">'); expect(failed).toContain("<li>Not verified: something changed.</li>");
  expect(noIcons(failed)).toContain(approve("Check again")); expect(failed).not.toContain("Approve");
  for (const [kind, extra, word, text] of [
    ["skip_visit", {}, "Skipped", "<dt>Next cleaning</dt><dd><span>Friday, December 11 · 9:00 AM</span></dd>"],
    ["update_instructions", { instructions: "Use the side door.", continuation: null, scope: "future" }, "Instructions updated", "<dt>Applies to</dt><dd><span>This and every later cleaning</span></dd>"],
    ["reassign_team", { team: { id: 2, name: "Fictional Team Two" }, continuation: null }, "Team changed", "<dt>Team</dt><dd><s>Fictional Team One</s><span>Fictional Team Two</span></dd>"],
  ] as const) {
    const html = render({ enabled: true, visits: [], assessment: null, record: record({ type: kind }, { status: "verified", execution: execution({ ...base, kind, ...extra }), verification: verified,
      confirmation: { text: "Hi Maya, thank you!", status: "ready", by: null, at: null } }) });
    expect(html).toContain(`<section class="tp-callout tp-callout-todo" aria-label="${word} by Ana · customer not texted yet">`);
    expect(html).toContain('<p class="tp-callout-text">Done and verified. Send the customer the confirmation below, or choose No confirmation needed.</p>');
    expect(noIcons(html)).toContain(text);
    expect(html).toContain("Customer confirmation"); expect(noIcons(html)).toContain(approve("Send confirmation")); expect(html).toContain("No confirmation needed");
    const done = render({ enabled: true, visits: [], assessment: null, record: record({ type: kind }, { status: "closed", execution: execution({ ...base, kind, ...extra }), verification: verified,
      confirmation: { text: "x", status: "sent", by: { id: "11", name: "Ana" }, at: 3 } }) });
    expect(done).toContain('<section class="tp-callout tp-callout-done" aria-label="Completed by Ana">');
    expect(done).toContain(`<p class="tp-callout-text">${word} · Verified · Confirmation sent</p>`); expect(done).not.toMatch(/<button/);
  }
});
