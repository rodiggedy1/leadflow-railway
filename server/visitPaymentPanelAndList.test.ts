// Owner, 2026-12-07: the appointment's payment panel in the previous green look, its amount refreshed after a price change,
// and the Booking CRM list's payment column showing each appointment's own hold or charge, every appointment alike.
// Offline, invented data.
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
    expect(html).toContain('class="vpp" data-tone="saved"');
    expect(html).toContain('Visa<span class="vpp-last4"> •••• 4242</span>');
    expect(html).toContain("Card is securely on file. No charge has been made.");
    expect(buttons(html)).toEqual(["Pre-authorize $200.00"]);
  });
  it("pre-authorized: Charge at the current price and Release", () => {
    const html = panel({ payment: { id: 5, status: "authorized", amountCents: 20000, error: null, captureBefore: null, releasable: true } }).render();
    expect(html).toContain("Pre-authorized $200.00.");
    expect(buttons(html)).toEqual(["Charge $200.00", "Release"]);
  });
  it("owner, 2026-12-31: price above the hold → Charge stays available at the full price and the card says why", () => {
    const html = panel({ amountCents: 21400, payment: { id: 5, status: "authorized", amountCents: 17900, error: null, captureBefore: null, releasable: true } }).render();
    expect(html).toContain("Pre-authorized $179.00.");
    expect(html).toContain("The price is now $214.00, more than this hold: Charge takes $214.00 on the same card, then releases this hold.");
    expect(buttons(html)).toEqual(["Charge $214.00", "Release"]);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Charge/);
    const source = read("client/src/components/VisitPaymentActions.tsx");
    expect(source).toContain("hold is released only after that goes through; if the card declines, the hold stays.");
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
  it("buttons keep the green look: the panel never carries the old class that styles buttons as purple outlines", () => {
    const css = read("client/src/components/visit-payment-actions.css");
    expect(css).toMatch(/\.bcr-visit-payment button \{[^}]*border: 1px solid #6c59fa/);
    for (const visit of [{}, { payment: { id: 5, status: "authorized", amountCents: 20000, error: null, captureBefore: null, releasable: true } },
      { payment: { id: 5, status: "cancelled", amountCents: 20000, error: null, cancelledAt: null } }]) {
      const html = panel(visit).render();
      expect(html).not.toContain("bcr-visit-payment");
      expect(html).toContain("vpp-btn is-primary");
    }
  });
  it("button text keeps its colour inside the Booking CRM: the drawer's own rules set it (stronger than the page rule)", () => {
    expect(read("client/src/pages/operations-crm-review.css")).toMatch(/\.operations-crm-review button \{[^}]*color: inherit/);
    expect(read("client/src/pages/booking-drawer-v10.css")).toMatch(/\.vpp-btn\.is-primary \{[^}]*color: var\(--pay-primary-ink\)/);
    const html = panel({ payment: { id: 5, status: "authorized", amountCents: 20000, error: null, captureBefore: null, releasable: true } }).render();
    expect(html).toMatch(/<button[^>]*vpp-btn is-primary[^>]*>Charge \$200\.00<\/button>/);
    expect(html).toMatch(/<button[^>]*class="vpp-btn"[^>]*>Release<\/button>/);
  });
  it("no card: 'No card on file' (owner's wording, 2026-12-27)", () => {
    expect(panel({}, null).render()).toContain("No card on file");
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
  const appointment = (jobId: number) => ({ jobId, bookingVisit: jobId === 8 });

  it("every appointment shows its own hold and charge, all alike", () => {
    for (const jobId of [8, 9, 10]) {
      expect(rowPaymentStatus({ ...booking, appointment: appointment(jobId), visitPayment: { status: "authorized", amountCents: 20000 } })?.label).toBe("On hold $200");
      expect(rowPaymentStatus({ ...booking, appointment: appointment(jobId), visitPayment: { status: "captured", amountCents: 20000 } })?.label).toBe("Charged $200");
      expect(rowPaymentStatus({ ...booking, appointment: appointment(jobId), visitPayment: { status: "pending_card", amountCents: 20000 } })?.label).toBe("Hold pending – check");
      expect(rowPaymentStatus({ ...booking, appointment: appointment(jobId), visitPayment: { status: "failed", amountCents: 20000 } })?.label).toBe("Hold failed");
    }
  });
  it("an appointment without its own payment never shows the booking's hold or charge, whichever appointment it is", () => {
    for (const jobId of [8, 9, 10]) for (const paymentStatus of ["authorized", "captured"]) {
      expect(rowPaymentStatus({ ...booking, paymentStatus, appointment: appointment(jobId), visitPayment: null })?.label).toBe("Visa •••• 4242");
    }
  });
});
