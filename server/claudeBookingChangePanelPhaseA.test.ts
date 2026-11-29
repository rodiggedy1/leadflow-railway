// Phase A booking-change panel (skip one visit, cleaning instructions, team): the real component rendered offline in each
// state (fake tRPC, no network, invented data). Reschedule/cancel rendering is covered unchanged by claudeBookingChangePanelUi.test.ts.
import { expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).React = React;

let current: any = null;
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: { enabled: boolean }) => options.enabled ? { data: current, isLoading: false, isError: false } : { data: undefined, isLoading: false, isError: false } }));
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: async () => ({}) }) });
  return { trpc: {
    useUtils: () => ({ claudeCustomerTasks: { invalidate: async () => {} }, client: {} }),
    claudeCustomerTasks: {
      bookingActionVersions: { useQuery: () => ({ data: current ? { "9": "v1" } : {}, isLoading: false, isError: false }) },
      bookingActionVisits: { useQuery: () => ({ data: [], isLoading: false }) },
      setupBookingAction: mutation(), editBookingAction: mutation(), dismissBookingAction: mutation(), executeBookingAction: mutation(), verifyBookingAction: mutation(),
      beginBookingConfirmation: mutation(), finishBookingConfirmation: mutation(),
    },
    bookings: { teams: { useQuery: () => ({ data: [{ id: 2, name: "Fictional Team B" }], isLoading: false, isError: false }) } },
    leads: { sendMessage: mutation() },
  } };
});

const task: any = { id: 9, sessionId: 4, customerPhone: "+13025550147", customerName: "Maya Lane", status: "claimed", sourceText: "Can we skip next week's cleaning?",
  title: "Booking request", items: [{ id: "item-1", title: "Skip next week", evidenceQuote: "skip next week's cleaning", completedBy: null, completedAt: null }], activity: [] };
const visit = { jobId: 601, bookingId: 77, publicBookingNumber: "B-10432", date: "2026-12-04", time: "09:00", arrivalWindow: null, serviceName: "Standard cleaning",
  address: "123 Test St", teamName: "Fictional Team A", recurrence: "weekly", canonicalVisit: false, continuation: true };
const record = (request: any, extra: any = {}) => ({ version: 1, taskId: 9, source: "claude", itemId: "item-1", revision: 1, status: "proposed", execution: null,
  verification: null, confirmation: null, history: [], request: { visitDate: "2026-12-04", jobId: null, newDate: null, newTime: null, evidenceQuote: "x", scope: "visit",
    instructions: null, teamId: null, teamName: null, ...request }, ...extra });
const assessment = (change: any, extra: any = {}) => ({ executable: true, manualReasons: [], warnings: [], visit, paymentStatus: "captured", effectiveNewTime: null,
  requiresAvailabilityConfirmation: false, change: { scope: "visit", recurring: true, laterVisitCount: 0, nextVisit: null, team: null, currentTeamName: "Fictional Team A", ...change }, ...extra });
const render = (data: any) => { current = data; return renderToStaticMarkup(React.createElement(Panel, { task })).replace(/<!-- -->/g, ""); };
let Panel: any;

it("proposed skip, instructions and team changes show exactly what will change, with the approve/edit/dismiss controls", async () => {
  Panel = (await import("../client/src/components/ClaudeBookingChangePanel")).ClaudeBookingChangePanel;
  const skip = render({ enabled: true, visits: [], record: record({ type: "skip_visit" }),
    assessment: assessment({ nextVisit: { date: "2026-12-11", time: "09:00" } }, { warnings: ["Nothing is charged or refunded. The skipped visit is simply not done."] }) });
  expect(skip).toContain("Awaiting approval");
  expect(skip).toContain("Skipped"); expect(skip).toContain("Next cleaning will stay: Fri, Dec 11 · 9 AM");
  expect(skip).toContain("Approve &amp; skip"); expect(skip).toContain("Edit change"); expect(skip).toContain("Dismiss proposal");
  expect(skip).toContain("Nothing is charged or refunded.");

  const instructions = render({ enabled: true, visits: [], record: record({ type: "update_instructions", scope: "future", instructions: "Use the side door." }),
    assessment: assessment({ scope: "future", laterVisitCount: 1 }) });
  expect(instructions).toContain("Add to cleaning instructions"); expect(instructions).toContain("Use the side door.");
  expect(instructions).toContain("This appointment and all future appointments (1 more already scheduled). Completed visits never change.");
  expect(instructions).toContain("Approve &amp; add instructions");

  const team = render({ enabled: true, visits: [], record: record({ type: "reassign_team", teamName: "Team B" }),
    assessment: assessment({}, { executable: false, manualReasons: ['The customer asked for "Team B". Choose the new team.'] }) });
  expect(team).toContain("Needs manual handling"); expect(team).toContain("Choose the team"); expect(team).toContain("Customer asked for: Team B");
  expect(team).toMatch(/<button[^>]*disabled=""[^>]*>Approve &amp; reassign team<\/button>/);
  expect(team).toContain("This appointment only. The next appointment stays as it is.");
});

it("after approval: not-verified, verified (with the prepared confirmation, sent only by staff) and closed", async () => {
  Panel ??= (await import("../client/src/components/ClaudeBookingChangePanel")).ClaudeBookingChangePanel;
  const execution = { by: { id: "11", name: "Ana" }, at: 1, bookingId: 77, jobId: 601, publicBookingNumber: "B-10432", canonicalVisit: false,
    previous: { date: "2026-12-04", time: "09:00" }, expected: { date: "2026-12-04", time: "09:00", arrivalWindow: null, cancelled: false }, availabilityConfirmed: true, lateRescheduleWarning: false,
    change: { kind: "reassign_team", scope: "future", wholeBooking: true, changedJobIds: [601, 602], instructions: null, team: { id: 2, name: "Fictional Team B" },
      original: { teamId: 1, teamName: "Fictional Team A", notesSha: "x" }, continuation: null, protectedJobIds: [500], protectedFingerprint: "f" } };
  const failed = render({ enabled: true, visits: [], assessment: null, record: record({ type: "reassign_team", scope: "future", teamId: 2, teamName: "Fictional Team B" },
    { status: "verification_failed", execution, verification: { outcome: "not_verified", method: "direct_readback", explanation: "Not verified: a visit that must not change was changed.", checkedAt: 2, attempts: 1 } }) });
  expect(failed).toContain("Team reassigned · not verified yet"); expect(failed).toContain("Verify again"); expect(failed).toContain("Not verified: a visit that must not change");
  expect(failed).toContain("Fictional Team B"); expect(failed).toContain("1 more already scheduled");
  const verified = render({ enabled: true, visits: [], assessment: null, record: record({ type: "reassign_team", scope: "future", teamId: 2 }, { status: "verified", execution,
    verification: { outcome: "verified", method: "direct_readback", explanation: "ok", checkedAt: 2, attempts: 1 },
    confirmation: { text: "Hi Maya, we've updated the cleaning team for your cleaning on Friday, December 4 and your future cleanings. – Maids in Black", status: "ready", by: null, at: null } }) });
  expect(verified).toContain("Team reassigned &amp; verified");
  expect(verified).toContain("we&#x27;ve updated the cleaning team for your cleaning on Friday, December 4 and your future cleanings.");
  expect(verified).toContain("Send confirmation"); expect(verified).toContain("No confirmation needed");
  const skipExecution = { ...execution, change: { ...execution.change, kind: "skip_visit", scope: "visit", wholeBooking: false, changedJobIds: [601], team: null,
    continuation: { jobId: 603, date: "2026-12-11", time: "09:00", created: true } } };
  const closed = render({ enabled: true, visits: [], assessment: null, record: record({ type: "skip_visit" }, { status: "closed", execution: skipExecution,
    verification: { outcome: "verified", method: "direct_readback", explanation: "ok", checkedAt: 2, attempts: 1 }, confirmation: { text: "x", status: "sent", by: { id: "11", name: "Ana" }, at: 3 } }) });
  expect(closed).toContain("Skipped"); expect(closed).toContain("Next cleaning stays: Fri, Dec 11 · 9 AM"); expect(closed).toContain("Verified · Confirmation sent");
});
