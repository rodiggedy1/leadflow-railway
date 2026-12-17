// Payment follows the open date (owner, 2026-12-06): the drawer's Payment section shows the existing payment buttons for
// the appointment that is open — every appointment alike, the first included (owner, 2026-12-07). Beside them, the booking's
// panel appears only to finish a hold placed earlier from the booking. Offline, invented data, renders the real drawer.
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
// The two existing payment controls render a marker, so the test sees which one the drawer chose and with what.
const VisitPaymentActions = (props: any) => React.createElement("i", { "data-visit-payment": `${props.bookingId}:${props.jobId}`, "data-price": String(props.priceCents) });
const BookingPaymentActions = (props: any) => React.createElement("i", { "data-booking-payment": `${props.bookingId}:${props.totalCents}${props.holdOnly ? ":hold-only" : ""}` });
const kept = new Set<unknown>([VisitPaymentActions, BookingPaymentActions]);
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
const appointments = [
  { jobId: 8, date: "2026-12-01", state: "completed", bookingVisit: true, amountCents: 19100 },
  { jobId: 9, date: "2026-12-15", state: "scheduled", bookingVisit: false, amountCents: 16500 },
];
function markup({ openJobId, billedThroughLaunch27 = false, source = "booking", paymentMethod = "card", paymentStatus = "card_on_file", records = appointments }: { openJobId: number | null; billedThroughLaunch27?: boolean; source?: string; paymentMethod?: string; paymentStatus?: string; records?: typeof appointments }) {
  const active = {
    source, key: `${source}:701`, id: 701, publicNumber: "B-900701", customerName: "Synthetic Customer",
    status: "assigned", requestedLocalDate: "2026-12-01", requestedLocalTime: "10:30", address: "701 Test Avenue",
    serviceName: "Standard cleaning", firstCleaningTotalCents: 19100, bedrooms: 2, bathrooms: 1,
    recurrence: "biweekly", extras: [], assignedTeamName: "Synthetic Team", assignedTeamId: 8,
    paymentStatus, paymentMethod, paymentBrand: "visa", paymentLast4: "4242",
    billedThroughLaunch27, specialRequestNotes: [], staffNotes: null, customerPhone: "", customerEmail: null,
  };
  const query = { isLoading: false, isError: false, isFetching: false, data: null };
  const mutation = { isPending: false };
  const opened = appointments.find(appointment => appointment.jobId === openJobId) ?? null;
  const model = {
    active, staffSignoffQuery: query, staffPhotosQuery: query, staffMessagesQuery: query, detailQuery: query,
    assignBookingTeam: mutation, bookingTeamsQuery: query, bookingTeams: [], updateLeadflowJob: mutation,
    updateBookingDetails: mutation, updateFunnelSchedule: mutation, updatePortalSchedule: mutation,
    customerMagicLink: mutation, beforePhotos: [], afterPhotos: [], staffMessages: [],
    rescheduleDate: "2026-12-01", rescheduleTime: "10:30", teamPortalLinkVersion: { current: 0 },
    activeAppointmentJobId: openJobId, activeAppointment: opened,
    appointmentsQuery: { ...query, data: { today: "2026-12-06", appointments: records } },
  };
  return renderToStaticMarkup(React.createElement(drawer(), { model }));
}

describe("Booking CRM drawer: payment follows the open date", () => {
  it("a later date open: that date's own payment buttons; the booking's panel only to finish an earlier hold", () => {
    const html = markup({ openJobId: 9 });
    expect(html).toContain('data-visit-payment="701:9"');
    expect(html).toContain('data-booking-payment="701:19100:hold-only"');
    expect(html).not.toContain('data-booking-payment="701:19100"');
    expect(html).not.toContain("Payment actions here are for the booking");
    expect(page).not.toContain("Payment actions here are for the booking");
  });
  it("the booking's first date open: the same appointment buttons as every other date", () => {
    const html = markup({ openJobId: 8 });
    expect(html).toContain('data-visit-payment="701:8"');
    expect(html).toContain('data-booking-payment="701:19100:hold-only"');
    expect(html).not.toContain('data-booking-payment="701:19100"');
  });
  it("no date open: the booking's panel, unchanged", () => {
    const html = markup({ openJobId: null });
    expect(html).toContain('data-booking-payment="701:19100"');
    expect(html).not.toContain("data-visit-payment");
  });
  it("Cash App is unchanged: the first date keeps its Cash App panel; later dates keep their own buttons", () => {
    const first = markup({ openJobId: 8, paymentMethod: "cashapp", paymentStatus: "captured" });
    expect(first).toContain('data-booking-payment="701:19100"');
    expect(first).not.toContain("data-visit-payment");
    const later = markup({ openJobId: 9, paymentMethod: "cashapp", paymentStatus: "captured" });
    expect(later).toContain('data-visit-payment="701:9"');
    expect(later).not.toContain("data-booking-payment");
  });
  it("Launch27-billed: the Launch27 notice stays; the open date's control is the one that already says Billed through Launch27", () => {
    const html = markup({ openJobId: 9, billedThroughLaunch27: true });
    expect(html).toContain('data-billed-through-launch27="true"');
    expect(html).toContain('data-visit-payment="701:9"');
  });
  it("Skip this visit shows on every scheduled appointment alike, the booking's own date included (owner, 2026-12-07)", () => {
    const scheduled = [{ ...appointments[0], state: "scheduled" }, appointments[1]];
    for (const openJobId of [8, 9]) expect(markup({ openJobId, records: scheduled })).toContain("bcr-skip-visit");
  });
  it("payment buttons appear once: in the Payment section only, not in the appointment box (owner, 2026-12-07)", () => {
    expect(page.match(/<VisitPaymentActions\b/g)).toHaveLength(1);
    const item = page.slice(page.indexOf("function AppointmentItem("), page.indexOf("\n}\n", page.indexOf("function AppointmentItem(")));
    expect(item).not.toContain("VisitPaymentActions");
  });
  it("the panel gets the selected appointment's own current price, first or any later one (owner, 2026-12-07)", () => {
    expect(markup({ openJobId: 8 })).toContain('data-visit-payment="701:8" data-price="19100"');
    expect(markup({ openJobId: 9 })).toContain('data-visit-payment="701:9" data-price="16500"');
    // After Edit price the appointment's own record is reloaded first; the list row it was opened from may still be older.
    const saved = appointments.map(appointment => appointment.jobId === 9 ? { ...appointment, amountCents: 20000 } : appointment);
    expect(markup({ openJobId: 9, records: saved })).toContain('data-visit-payment="701:9" data-price="20000"');
  });
});
