// Book again from a Launch27 visit: the drawer, search and popup (offline render; no backend).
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
const search = readFileSync(resolve(root, "client/src/components/BookingCrmSearch.tsx"), "utf8");
const dialog = readFileSync(resolve(root, "client/src/components/BookAgainDialog.tsx"), "utf8");
const noop = () => null;
const childModules: Record<string, unknown> = {
  "@/components/NativeBookingsWorkspace": { default: noop },
  "@/pages/InternalBooking": { InternalBooking: noop },
  "@/pages/CustomerBookingLinksAdmin": { default: noop },
  "@/components/BookingPaymentActions": { BookingPaymentActions: noop },
  "@/components/PortalRequestPaymentActions": { PortalRequestPaymentActions: noop },
  "@/components/BookingTeamMagicLink": { BookingTeamMagicLink: noop },
  "@/components/NativeBookingAmountEditor": { NativeBookingAmountEditor: noop },
  "@/components/BookingCancelReinstate": { CancelBookingDialog: noop, CancelledPanel: noop, ReinstateDialog: noop },
  "@/components/BookingActivity": { BookingActivityPanel: noop },
  "@/components/EditPriceDialog": { EditPriceDialog: noop },
  "@/components/BookingCrmSearch": { BookingCrmSearch: noop },
  "@/components/BookAgainDialog": { BookAgainDialog: noop },
  "@/components/VisitPaymentActions": { VisitPaymentActions: noop },
  "@/components/BookingPaymentLinkActions": { BookingPaymentLinkActions: noop },
  "@shared/publicBookingPricing": { PUBLIC_BOOKING_PRICED_EXTRAS: {} },
  "@/lib/bookingArrivalDisplay": { getBookingArrivalWindowLabel: () => null },
  "@/lib/trpc": { trpc: new Proxy({}, { get() { throw new Error("Offline CRM must not call a backend"); } }) },
};
function drawer() {
  const module = { exports: {} as any };
  const runtime = { ...jsxRuntime };
  // Execute the actual drawer, but do not execute unrelated payment/payroll/link children.
  for (const key of ["jsx", "jsxs"] as const) runtime[key] = ((type: any, props: any, elementKey: any) =>
    jsxRuntime[key](typeof type === "function" ? noop : type, props, elementKey)) as any;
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
function markup(source: string, onBookAgain?: (value: unknown) => void) {
  const active = {
    source, key: `${source}:701`, id: 701, publicNumber: "L27-900701", customerName: "Synthetic Customer",
    status: "completed", requestedLocalDate: "2026-09-28", requestedLocalTime: "08:30", address: "701 Test Avenue",
    serviceName: "1 bedroom", firstCleaningTotalCents: 15900, bedrooms: 1, bathrooms: 2,
    recurrence: "One time", extras: [], assignedTeamName: "Synthetic Team", assignedTeamId: 8,
    paymentStatus: "not_started", specialRequestNotes: [], staffNotes: null, customerPhone: "", customerEmail: null,
  };
  const query = { isLoading: false, isError: false, isFetching: false, data: null };
  const mutation = { isPending: false };
  const model = {
    active, staffSignoffQuery: query, staffPhotosQuery: query, staffMessagesQuery: query, detailQuery: query,
    assignBookingTeam: mutation, bookingTeamsQuery: query, bookingTeams: [], updateLeadflowJob: mutation,
    updateBookingDetails: mutation, updateFunnelSchedule: mutation, updatePortalSchedule: mutation,
    customerMagicLink: mutation, beforePhotos: [], afterPhotos: [], staffMessages: [],
    rescheduleDate: "2026-09-28", rescheduleTime: "08:30", teamPortalLinkVersion: { current: 0 },
  };
  return renderToStaticMarkup(React.createElement(drawer(), { model, onBookAgain }));
}

// Book again from a Launch27 visit (owner-approved 2026-12-08).
describe("Book again on Launch27 visits in the actual Bookings CRM drawer", () => {
  it("a Launch27 visit (no LeadFlow booking) now has a Book again button, opened with the visit as the source", () => {
    expect(markup("leadflow", () => {})).toContain(">Book again</button>");
    expect(page).toContain(`onClick={() => onBookAgain({ launch27JobId: active.id })}`);
  });
  it("LeadFlow bookings keep their Book again button with the booking as the source", () => {
    expect(markup("booking", () => {})).toContain(">Book again</button>");
    expect(page).toContain(`onClick={() => onBookAgain({ bookingId: active.id })}`);
  });
  it("no Book again where the page doesn't offer it", () => {
    expect(markup("leadflow")).not.toContain(">Book again</button>");
  });
  it("search: Launch27 results get Book again from the visit they show; the popup warns not to also book it in Launch27", () => {
    expect(search).toContain(`result.kind === "launch27" && onBookAgain && result.key.startsWith("leadflow:job:")`);
    expect(search).toContain(`onBookAgain({ launch27JobId: Number(result.key.slice("leadflow:job:".length)) })`);
    expect(search).toContain(`onBookAgain({ bookingId: Number(result.key.slice("booking:".length)) })`);
    expect(dialog).toContain("This creates a LeadFlow booking that LeadFlow manages and bills. Don't also book it in Launch27.");
    expect(dialog).toContain(`{ sourceLaunch27JobId: launch27JobId! }`);
  });
});
