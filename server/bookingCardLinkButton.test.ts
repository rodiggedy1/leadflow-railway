import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";

/** "Copy card link" in the Booking CRM Payment section (owner-approved 2026-12-03). Offline: no backend, nothing sent. */
const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const transpile = (source: string) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const noop = () => null;

function button(navigator: unknown = undefined) {
  const calls: unknown[] = [];
  const toast = { success: vi.fn(), error: vi.fn() };
  const mutateAsync = vi.fn(async (input: unknown) => { calls.push(input); return { url: "https://quote.maidinblack.com/pay/abc", token: "abc", expiresAt: 1 }; });
  const useMutation = vi.fn(() => ({ isPending: false, mutateAsync }));
  const trpc = new Proxy({}, { get(_, area) {
    if (area === "stripe") return { generateCardAuthToken: { useMutation } };
    throw new Error(`The card link button must only use stripe.generateCardAuthToken (asked for ${String(area)})`);
  } });
  const module = { exports: {} as any };
  runInNewContext(transpile(read("client/src/components/BookingCardLinkButton.tsx")), { module, exports: module.exports, navigator,
    require(id: string) {
      if (id === "react/jsx-runtime") return jsxRuntime;
      if (id === "lucide-react") return { Copy: noop };
      if (id === "sonner") return { toast };
      if (id === "@/lib/trpc") return { trpc };
      if (id.endsWith(".css")) return {};
      throw new Error(`Offline card link button rejected import ${id}`);
    },
  });
  return { Component: module.exports.BookingCardLinkButton, calls, toast, useMutation };
}
function find(node: any, test: (node: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (test(node)) return node;
  for (const child of [node.props?.children].flat()) { const hit = find(child, test); if (hit) return hit; }
  return null;
}

describe("Copy card link button", () => {
  it("only copies the link: explains that nothing is sent and how the card reaches the booking", () => {
    const { Component } = button();
    const html = renderToStaticMarkup(React.createElement(Component, { customerPhone: "+15550100001", customerName: "Synthetic Customer" }));
    expect(html).toContain("Copy card link");
    expect(html).toContain("nothing is sent");
    expect(html).toContain("Check cards, then Bring over");
  });

  it("pressing it makes a link for that customer's phone and copies it, with no message sent", async () => {
    const writeText = vi.fn(async () => undefined);
    const { Component, calls, toast } = button({ clipboard: { writeText } });
    {
      const tree = Component({ customerPhone: "+15550100001", customerName: "Synthetic Customer" });
      const press = find(tree, node => node.type === "button");
      press.props.onClick();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("https://quote.maidinblack.com/pay/abc"));
      expect(calls).toEqual([{ customerPhone: "+15550100001", customerName: "Synthetic Customer" }]);
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Nothing was sent"));
    }
  });

  it("uses only the existing link maker; no SMS, email or payment code", () => {
    const source = read("client/src/components/BookingCardLinkButton.tsx");
    for (const marker of ["sendSms", "sendMessage", "sendEmail", "placeHold", "preauthorize", "charge", "fetch("]) expect(source).not.toContain(marker);
  });
});

describe("Booking CRM Payment section shows the button only for migrated Launch27 bookings without a card", () => {
  const page = read("client/src/pages/BookingsCRMExactLive.tsx");
  function shown(overrides: Record<string, unknown>) {
    const seen: any[] = [];
    const CardLink = (props: unknown) => { seen.push(props); return null; };
    const childModules: Record<string, unknown> = {
      "@/components/NativeBookingsWorkspace": { default: noop }, "@/pages/InternalBooking": { InternalBooking: noop },
      "@/pages/CustomerBookingLinksAdmin": { default: noop }, "@/components/BookingPaymentActions": { BookingPaymentActions: noop },
      "@/components/PortalRequestPaymentActions": { PortalRequestPaymentActions: noop }, "@/components/BookingTeamMagicLink": { BookingTeamMagicLink: noop },
      "@/components/NativeBookingAmountEditor": { NativeBookingAmountEditor: noop },
      "@/components/BookingCancelReinstate": { CancelBookingDialog: noop, CancelledPanel: noop, ReinstateDialog: noop },
      "@/components/BookingActivity": { BookingActivityPanel: noop }, "@/components/EditPriceDialog": { EditPriceDialog: noop },
      "@/components/BookingCrmSearch": { BookingCrmSearch: noop }, "@/components/BookAgainDialog": { BookAgainDialog: noop },
      "@/components/VisitPaymentActions": { VisitPaymentActions: noop }, "@/components/BookingCardLinkButton": { BookingCardLinkButton: CardLink },
      "@shared/publicBookingPricing": { PUBLIC_BOOKING_PRICED_EXTRAS: {} },
      "@/lib/bookingArrivalDisplay": { getBookingArrivalWindowLabel: () => null },
      "@/lib/trpc": { trpc: new Proxy({}, { get() { throw new Error("Offline CRM must not call a backend"); } }) },
    };
    const runtime = { ...jsxRuntime };
    for (const key of ["jsx", "jsxs"] as const) runtime[key] = ((type: any, props: any, elementKey: any) => {
      if (type === CardLink) { seen.push(props); return null; }
      return jsxRuntime[key](typeof type === "function" ? noop : type, props, elementKey);
    }) as any;
    const module = { exports: {} as any };
    runInNewContext(transpile(page + "\nexport { BookingDetailDrawer };\n"), { module, exports: module.exports,
      require(id: string) {
        if (id === "react") return React;
        if (id === "react/jsx-runtime") return runtime;
        if (id === "lucide-react") return new Proxy({}, { get: () => noop });
        if (id.endsWith(".css")) return {};
        if (Object.hasOwn(childModules, id)) return childModules[id];
        throw new Error(`Offline CRM rejected import ${id}`);
      },
    });
    const active = {
      source: "booking", key: "booking:701", id: 701, publicNumber: "LF-900701", customerName: "Synthetic Customer",
      status: "assigned", requestedLocalDate: "2026-11-22", requestedLocalTime: "10:30", address: "701 Test Avenue",
      serviceName: "Standard cleaning", firstCleaningTotalCents: 13900, bedrooms: 2, bathrooms: 1, recurrence: "Every 2 weeks",
      extras: [], assignedTeamName: "Synthetic Team", assignedTeamId: 8, paymentStatus: "not_started", paymentMethod: "card",
      specialRequestNotes: [], staffNotes: null, customerPhone: "+15550100001", customerEmail: null,
      migratedFromLaunch27At: 1_764_000_000_000, billedThroughLaunch27: true, ...overrides,
    };
    const query = { isLoading: false, isError: false, isFetching: false, data: null };
    const mutation = { isPending: false };
    const model = {
      active, staffSignoffQuery: query, staffPhotosQuery: query, staffMessagesQuery: query, detailQuery: query,
      assignBookingTeam: mutation, bookingTeamsQuery: query, bookingTeams: [], updateLeadflowJob: mutation,
      updateBookingDetails: mutation, updateFunnelSchedule: mutation, updatePortalSchedule: mutation,
      customerMagicLink: mutation, beforePhotos: [], afterPhotos: [], staffMessages: [],
      rescheduleDate: "2026-11-22", rescheduleTime: "10:30", teamPortalLinkVersion: { current: 0 },
    };
    renderToStaticMarkup(React.createElement(module.exports.BookingDetailDrawer, { model }));
    return seen;
  }

  it("migrated booking with no card: shown, for the booking's own phone and name", () => {
    expect(shown({})).toEqual([{ customerPhone: "+15550100001", customerName: "Synthetic Customer" }]);
    expect(shown({ billedThroughLaunch27: false })).toHaveLength(1); // billing switched to LeadFlow: still shown
  });
  it("not shown once the booking has a card, a hold or a charge", () => {
    for (const paymentStatus of ["card_on_file", "authorized", "captured", "charge_pending"]) expect(shown({ paymentStatus })).toEqual([]);
  });
  it("not shown for native LeadFlow bookings or imported Launch27 jobs (a link card would not reach them)", () => {
    expect(shown({ migratedFromLaunch27At: null, billedThroughLaunch27: false })).toEqual([]);
    expect(shown({ source: "leadflow", key: "leadflow:701" })).toEqual([]);
  });
  it("not shown without a phone number", () => {
    expect(shown({ customerPhone: "" })).toEqual([]);
  });
});
