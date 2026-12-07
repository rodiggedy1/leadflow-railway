// Owner, 2026-12-07: the appointment's payment panel in the previous green look, its amount refreshed after a price change,
// and the Booking CRM list's payment column showing each appointment's own hold or charge (the first one included), with an
// older booking-level status only on the appointment created with the booking. Offline, invented data.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const noop = () => null;

function panel(visit: Record<string, unknown>, card: { brand: string; last4: string } | null = { brand: "visa", last4: "4242" }) {
  const invalidated: unknown[] = [];
  const target = { invalidate: vi.fn((input?: unknown) => { invalidated.push(input); return Promise.resolve(); }) };
  const mutation = { useMutation: () => ({ isPending: false, mutate: vi.fn() }) };
  const trpc = {
    useUtils: () => ({ bookingPaymentAdmin: { visits: { forBooking: target } }, bookings: { dayAppointments: target, list: target, get: target } }),
    bookingPaymentAdmin: { visits: {
      forBooking: { useQuery: () => ({ isLoading: false, data: { card, billedThroughLaunch27: false,
        visits: [{ jobId: 9, inactive: false, amountCents: 20000, payment: null, paidFromBooking: null, ...visit }] } }) },
      preauthorize: mutation, checkAgain: mutation, charge: mutation, release: mutation,
    } },
  };
  const module = { exports: {} as any };
  const code = ts.transpileModule(read("client/src/components/VisitPaymentActions.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  // Effects run straight away here (server rendering never runs them), so the price-change refresh can be seen.
  const react = { ...React, useEffect: (effect: () => void) => { effect(); } };
  runInNewContext(code, { module, exports: module.exports,
    require(id: string) {
      if (id === "react") return react;
      if (id === "react/jsx-runtime") return jsxRuntime;
      if (id === "lucide-react") return new Proxy({}, { get: () => noop });
      if (id === "sonner") return { toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } };
      if (id === "@/lib/trpc") return { trpc };
      throw new Error(`Offline test rejected import ${id}`);
    },
  });
  const render = (props: Record<string, unknown> = {}) => renderToStaticMarkup(React.createElement(module.exports.VisitPaymentActions, { bookingId: 77, jobId: 9, ...props }));
  return { render, invalidated };
}
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(match => match[1]);

describe("appointment payment panel: the previous green look, one place", () => {
  it("nothing done yet: card on file, no charge made, one Pre-authorize at the appointment's price", () => {
    const html = panel({}).render();
    expect(html).toContain("bg-[#f3fbf7]");
    expect(html).toContain("visa •••• 4242");
    expect(html).toContain("Card is securely on file. No charge has been made.");
    expect(buttons(html)).toEqual(["Pre-authorize $200.00"]);
  });
  it("pre-authorized: Charge at the current price and Release", () => {
    const html = panel({ payment: { id: 5, status: "authorized", amountCents: 20000, error: null, captureBefore: null, releasable: true } }).render();
    expect(html).toContain("Pre-authorized $200.00.");
    expect(buttons(html)).toEqual(["Charge $200.00", "Release"]);
  });
  it("charged: the amount, no buttons", () => {
    const html = panel({ payment: { id: 5, status: "captured", amountCents: 20000, error: null, capturedAt: null, by: "Jane" } }).render();
    expect(html).toContain("Charged $200.00 · Jane.");
    expect(buttons(html)).toEqual([]);
  });
  it("released: says so, and Pre-authorize is offered again", () => {
    const html = panel({ payment: { id: 5, status: "cancelled", amountCents: 17010, error: null, cancelledAt: null } }).render();
    expect(html).toContain("Released. Card is securely on file.");
    expect(buttons(html)).toEqual(["Pre-authorize $200.00"]);
  });
  it("paid or held earlier from the booking's old buttons: says so, no Pre-authorize", () => {
    const html = panel({ paidFromBooking: "This cleaning was already paid from the booking's payment section." }).render();
    expect(html).toContain("already paid from the booking");
    expect(buttons(html)).toEqual([]);
  });
  it("no card: the previous 'Payment not started' panel", () => {
    expect(panel({}, null).render()).toContain("Payment not started");
  });
});

describe("appointment payment panel: amount follows a price change", () => {
  it("the appointment's price differs from what the panel shows: the panel reloads", () => {
    const { render, invalidated } = panel({ amountCents: 17010 });
    render({ priceCents: 20000 });
    expect(invalidated).toEqual([{ bookingId: 77 }]);
  });
  it("same price: no reload", () => {
    const { render, invalidated } = panel({});
    render({ priceCents: 20000 });
    expect(invalidated).toEqual([]);
  });
});

describe("Booking CRM list: payment column", () => {
  const page = read("client/src/pages/BookingsCRMExactLive.tsx");
  const source = ts.createSourceFile("page.tsx", page, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn = "";
  source.forEachChild(node => { if (ts.isFunctionDeclaration(node) && node.name?.text === "rowPaymentStatus") fn = node.getText(source); });
  const rowPaymentStatus = runInNewContext(`${ts.transpileModule(fn, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}; rowPaymentStatus`) as (row: any) => { label: string } | null;
  const booking = { source: "booking", paymentMethod: "card", paymentStatus: "card_on_file", paymentBrand: "Visa", paymentLast4: "4242", billedThroughLaunch27: false };
  const first = { jobId: 8, bookingVisit: true, createdWithBooking: true };
  const later = { jobId: 9, bookingVisit: false, createdWithBooking: false };

  it("the first appointment shows its own hold and charge, like every other appointment", () => {
    expect(rowPaymentStatus({ ...booking, appointment: first, visitPayment: { status: "authorized", amountCents: 20000 } })?.label).toBe("On hold $200");
    expect(rowPaymentStatus({ ...booking, appointment: first, visitPayment: { status: "captured", amountCents: 20000 } })?.label).toBe("Charged $200");
    expect(rowPaymentStatus({ ...booking, appointment: later, visitPayment: { status: "captured", amountCents: 18000 } })?.label).toBe("Charged $180");
    expect(rowPaymentStatus({ ...booking, appointment: first, visitPayment: { status: "pending_card", amountCents: 20000 } })?.label).toBe("Hold pending – check");
    expect(rowPaymentStatus({ ...booking, appointment: first, visitPayment: { status: "failed", amountCents: 20000 } })?.label).toBe("Hold failed");
  });
  it("an older booking-level hold shows only on the appointment created with the booking, even after it was moved", () => {
    const held = { ...booking, paymentStatus: "authorized" };
    expect(rowPaymentStatus({ ...held, appointment: { ...first, bookingVisit: false }, visitPayment: null })?.label).toBe("On hold");
    // Another appointment now on the booking's original date is not the one that was held.
    expect(rowPaymentStatus({ ...held, appointment: { ...later, bookingVisit: true }, visitPayment: null })?.label).not.toBe("On hold");
  });
  it("an older booking-level charge never makes another appointment read Paid", () => {
    const charged = { ...booking, paymentStatus: "captured" };
    expect(rowPaymentStatus({ ...charged, appointment: { ...later, bookingVisit: true }, visitPayment: null })?.label).toBe("Visa •••• 4242");
    expect(rowPaymentStatus({ ...charged, appointment: first, visitPayment: null })).toBeNull(); // the column's existing "Paid"
  });
});
