// Unassign one appointment (owner-approved 2026-12-06): the drawer's button. Offline, invented data, renders the real drawer.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const page = readFileSync(resolve(root, "client/src/pages/BookingsCRMExactLive.tsx"), "utf8");
const noop = () => null;
const VisitPaymentActions = noop, BookingPaymentActions = noop;
const kept = new Set<unknown>();
const childModules: Record<string, unknown> = {
  "@/components/NativeBookingsWorkspace": { default: noop },
  "@/pages/InternalBooking": { InternalBooking: noop },
  "@/pages/CustomerBookingLinksAdmin": { default: noop },
  "@/components/BookingPaymentActions": { BookingPaymentActions },
  "@/components/PortalRequestPaymentActions": { PortalRequestPaymentActions: noop },
  "@/components/BookingTeamMagicLink": { BookingTeamMagicLink: noop },
  "@/components/NativeBookingAmountEditor": { NativeBookingAmountEditor: noop },
  "@/components/BookingCancelReinstate": { CancelBookingDialog: noop, CancelledPanel: noop, ReinstateDialog: noop },
  "@/components/BookingActivity": { BookingActivityPanel: noop },
  "@/components/EditPriceDialog": { EditPriceDialog: noop },
  "@/components/EditCustomerDetailsDialog": { EditCustomerDetailsDialog: noop },
  "@/components/RescheduleCalendar": { RescheduleCalendar: noop },
  "@/components/BookingDatePicker": { BookingDatePicker: noop },
  "@/components/BookingVisitMemory": { BookingConfirmationNotes: noop, BookingTeamRequest: noop },
  "@/components/BookingCrmSearch": { BookingCrmSearch: noop },
  // Instinct memory (owner-approved Step 2, 2026-12-17): its own read-only panel, rendered as nothing here.
  "@/components/InstinctMemoryPanel": { InstinctMemoryPanel: noop },
  "@/components/BookAgainDialog": { BookAgainDialog: noop },
  "@/components/Launch27MoveDialog": { Launch27MoveDialog: noop },
  "@/components/VisitPaymentActions": { VisitPaymentActions },
  "@/components/BookingPaymentLinkActions": { BookingPaymentLinkActions: noop },
  "@/components/PortalJobCorrections": { PortalJobStatus: noop, RemovePortalPhoto: noop },
  "@shared/publicBookingPricing": { PUBLIC_BOOKING_PRICED_EXTRAS: {} },
  "@/lib/bookingArrivalDisplay": { getBookingArrivalWindowLabel: () => null },
  "@/lib/trpc": { trpc: new Proxy({}, { get() { throw new Error("Offline CRM must not call a backend"); } }) },
};
function drawer() {
  const module = { exports: {} as any };
  const runtime = { ...jsxRuntime };
  for (const key of ["jsx", "jsxs"] as const) runtime[key] = ((type: any, props: any, elementKey: any) =>
    jsxRuntime[key](typeof type === "function" && !kept.has(type) ? noop : type, props, elementKey)) as any;
  const code = ts.transpileModule(page + "\nexport { BookingDetailDrawer };\n", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(code, { module, exports: module.exports,
    require(id: string) {
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return runtime;
      if (id === "lucide-react") return new Proxy({}, { get: () => noop });
      if (id.endsWith(".css")) return {};
      if (Object.hasOwn(childModules, id)) return childModules[id];
      throw new Error(`Offline CRM rejected import ${id}`);
    },
  });
  return module.exports.BookingDetailDrawer;
}
const today = "2026-12-06";
const appointments = [
  { jobId: 8, date: "2026-12-01", state: "completed", bookingVisit: true, teamName: "Synthetic Team" },
  { jobId: 9, date: "2026-12-15", state: "scheduled", bookingVisit: false, teamName: "Synthetic Team" },
  { jobId: 10, date: "2026-12-22", state: "scheduled", bookingVisit: false, teamName: null },
  { jobId: 11, date: "2026-12-29", state: "skipped", bookingVisit: false, teamName: "Synthetic Team" },
  { jobId: 12, date: "2026-12-06", state: "scheduled", bookingVisit: false, teamName: "Synthetic Team" },
];
function markup(openJobId: number | null, source = "booking", pending = false) {
  const active = {
    source, key: `${source}:701`, id: 701, publicNumber: "B-900701", customerName: "Synthetic Customer",
    status: "assigned", requestedLocalDate: "2026-12-01", requestedLocalTime: "10:30", address: "701 Test Avenue",
    serviceName: "Standard cleaning", firstCleaningTotalCents: 19100, bedrooms: 2, bathrooms: 1,
    recurrence: "weekly", extras: [], assignedTeamName: "Synthetic Team", assignedTeamId: 8,
    paymentStatus: "card_on_file", paymentMethod: "card", specialRequestNotes: [], staffNotes: null, customerPhone: "", customerEmail: null,
  };
  const query = { isLoading: false, isError: false, isFetching: false, data: null };
  const mutation = { isPending: false };
  const model = {
    active, staffSignoffQuery: query, staffPhotosQuery: query, staffMessagesQuery: query, detailQuery: query,
    assignBookingTeam: mutation, bookingTeamsQuery: query, bookingTeams: [], updateLeadflowJob: mutation,
    updateBookingDetails: mutation, updateFunnelSchedule: mutation, updatePortalSchedule: mutation,
    customerMagicLink: mutation, beforePhotos: [], afterPhotos: [], staffMessages: [],
    rescheduleDate: "2026-12-01", rescheduleTime: "10:30", teamPortalLinkVersion: { current: 0 },
    activeAppointmentJobId: openJobId, activeAppointment: appointments.find(a => a.jobId === openJobId) ?? null,
    appointmentsQuery: { ...query, data: { today, appointments } }, unassignAppointmentPending: pending, unassignActiveAppointment: () => undefined,
  };
  return renderToStaticMarkup(React.createElement(drawer(), { model }));
}

describe("Booking CRM drawer: Unassign this visit (owner-approved 2026-12-06)", () => {
  it("shows for an upcoming or today's scheduled appointment that has a team", () => {
    for (const id of [9, 12]) expect(markup(id)).toContain("Unassign this visit");
  });
  it("does not show for a past/completed, skipped or already-Unassigned appointment, with no appointment open, or for a non-LeadFlow booking", () => {
    for (const id of [8, 10, 11]) expect(markup(id)).not.toContain("Unassign this visit");
    expect(markup(null)).not.toContain("Unassign this visit");
    expect(markup(9, "leadflow")).not.toContain("Unassign this visit");
  });
  it("asks before acting, says nothing is sent, and shows progress", () => {
    // Asks in the drawer's own confirm popup since 2026-12-10 (owner): same wording, same action.
    expect(page).toContain("onClick={() => setConfirmFor({ key: active.key, kind: \"unassign\" })}");
    expect(page).toContain("It will show as Unassigned and leave the team's app. Nothing is sent to anyone.");
    expect(page).toContain("onClick={() => { setConfirmFor(null); model.unassignActiveAppointment(); }}");
    expect(page).not.toContain("window.confirm(\"Take the team off");
    expect(markup(9, "booking", true)).toContain("Unassigning…");
  });
  it("the workspace calls the new unassign action for the open appointment only", () => {
    const workspace = readFileSync(resolve(root, "client/src/components/NativeBookingsWorkspace.tsx"), "utf8");
    expect(workspace).toContain("unassignAppointment.mutate({ bookingId: active.id, jobId: activeAppointmentJobId }");
    const router = readFileSync(resolve(root, "server/bookingsRouter.ts"), "utf8");
    expect(router).toContain("unassignAppointment: bookingsAgentProcedure");
    expect(router).toContain("await keepingUnassignedVisits(tx, booking.id, getEasternBusinessDate(), () => keepingAppointmentInstructions(");
  });
});
