import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";

/**
 * Screen refresh after payment presses (owner-approved 2026-12-03): the Booking CRM day list, bookings list and open
 * booking refresh after a hold/charge/release and after the billing switch, without a page reload. Display only.
 */
const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const noop = () => null;

function load(path: string, trpc: unknown) {
  const module = { exports: {} as any };
  const code = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(code, { module, exports: module.exports,
    require(id: string) {
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return jsxRuntime;
      if (id === "lucide-react") return new Proxy({}, { get: () => noop });
      if (id === "sonner") return { toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } };
      if (id === "@/lib/trpc") return { trpc };
      if (id.endsWith(".css")) return {};
      throw new Error(`Offline test rejected import ${id}`);
    },
  });
  return module.exports;
}
function fakeUtils() {
  const calls: string[] = [];
  const target = (name: string) => ({ invalidate: vi.fn((input?: unknown) => { calls.push(input === undefined ? name : `${name} ${JSON.stringify(input)}`); return Promise.resolve(); }) });
  return {
    calls,
    utils: {
      bookingPaymentAdmin: { visits: { forBooking: target("visits.forBooking") } },
      bookings: { dayAppointments: target("bookings.dayAppointments"), list: target("bookings.list"), get: target("bookings.get") },
      launch27Migration: { billing: target("launch27Migration.billing") },
    },
  };
}

describe("per-cleaning Pre-authorize / Charge / Release refresh the Booking CRM", () => {
  it("after any press: the appointment's payment line, the day list, the bookings list and the open booking", () => {
    const { utils, calls } = fakeUtils();
    const options: Record<string, any> = {};
    const mutation = (name: string) => ({ useMutation: (opts: unknown) => { options[name] = opts; return { isPending: false, mutate: vi.fn() }; } });
    const trpc = {
      useUtils: () => utils,
      bookingPaymentAdmin: { visits: {
        forBooking: { useQuery: () => ({ data: { card: { brand: "visa", last4: "4242" }, billedThroughLaunch27: false,
          visits: [{ jobId: 9, firstVisit: false, inactive: false, amountCents: 18000, payment: null }] } }) },
        preauthorize: mutation("preauthorize"), checkAgain: mutation("checkAgain"), charge: mutation("charge"), release: mutation("release"),
      } },
    };
    const { VisitPaymentActions } = load("client/src/components/VisitPaymentActions.tsx", trpc);
    renderToStaticMarkup(React.createElement(VisitPaymentActions, { bookingId: 77, jobId: 9 }));
    for (const name of ["preauthorize", "checkAgain", "charge", "release"]) {
      calls.length = 0;
      options[name].onSettled();
      expect(calls).toEqual(["visits.forBooking {\"bookingId\":77}", "bookings.dayAppointments", "bookings.list", "bookings.get {\"id\":77}"]);
    }
  });
});

describe("booking hold Capture / Cancel hold refresh the appointment's payment box", () => {
  it("after Cancel hold or Capture: the booking's payment, the appointment's payment box, the open booking and the bookings list", () => {
    const { utils, calls } = fakeUtils();
    const options: Record<string, any> = {};
    const mutation = (name: string) => ({ useMutation: (opts: unknown) => { options[name] = opts; return { isPending: false, mutate: vi.fn(), error: null }; } });
    const refetched: string[] = [];
    const trpc = {
      useUtils: () => utils,
      bookingPaymentAdmin: {
        getForBooking: { useQuery: () => ({ isLoading: false, refetch: () => { refetched.push("getForBooking"); return Promise.resolve(); },
          data: { profile: { cardBrand: "mastercard", cardLast4: "8620", stripePaymentMethodId: "pm_x" }, authorizations: [{ status: "authorized", amountCents: 15215 }], holdCaptureAmountCents: 15215, holdCaptureRefused: null } }) },
        captureHold: mutation("captureHold"), cancelHold: mutation("cancelHold"),
      },
    };
    const { BookingPaymentActions } = load("client/src/components/BookingPaymentActions.tsx", trpc);
    renderToStaticMarkup(React.createElement(BookingPaymentActions, { bookingId: 77, totalCents: 15215, paymentStatus: "authorized", holdOnly: true }));
    for (const name of ["cancelHold", "captureHold"]) {
      calls.length = 0; refetched.length = 0;
      options[name].onSuccess();
      expect(refetched).toEqual(["getForBooking"]);
      expect(calls).toEqual(["visits.forBooking {\"bookingId\":77}", "bookings.get {\"id\":77}", "bookings.list"]);
    }
  });
});

describe("billing switch refreshes the Booking CRM", () => {
  it("after switching: the Settings box plus the day list, bookings list and open booking (no other data)", () => {
    const { utils, calls } = fakeUtils();
    const options: Record<string, any> = {};
    const mutation = (name: string) => ({ useMutation: (opts: unknown) => { options[name] = opts; return { isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() }; } });
    const trpc = {
      useUtils: () => utils,
      launch27Migration: { billing: { useQuery: () => ({ data: { on: false, since: null, by: null }, isLoading: false, isError: false }) },
        checkCards: mutation("checkCards"), bringOverCards: mutation("bringOver"), undoCards: mutation("undo"), setBilling: mutation("setBilling") },
      stripe: { generateCardAuthToken: mutation("cardLink") },
    };
    const { default: Launch27CardsSection } = load("client/src/components/Launch27CardsSection.tsx", trpc);
    renderToStaticMarkup(React.createElement(Launch27CardsSection));
    options.setBilling.onSettled();
    expect(calls).toEqual(["launch27Migration.billing", "bookings.dayAppointments", "bookings.list", "bookings.get"]);
  });
});

describe("booking-level Place hold / Charge refresh the day list", () => {
  const workspace = read("client/src/components/NativeBookingsWorkspace.tsx");
  it("the workspace refreshes only the day list, and only when the opened booking's payment status changes", () => {
    const start = workspace.indexOf("const lastPaymentStatus = useRef");
    const block = workspace.slice(start, workspace.indexOf("}, [detailQuery.data]);", start));
    expect(start).toBeGreaterThan(0);
    expect(block).toContain("before && before.id === detail.id && before.status !== detail.paymentStatus");
    expect(block.match(/refetch\(\)/g)).toEqual(["refetch()"]);
    expect(block).toContain("dayAppointmentsQuery.refetch()");
  });
  it("leaves the protected booking payment buttons file untouched", () => {
    expect(read("client/src/components/BookingPaymentActions.tsx")).not.toContain("dayAppointments");
  });
});
