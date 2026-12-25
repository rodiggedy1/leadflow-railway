// Removed saved card on the Booking CRM appointment payment panel (owner-approved 2026-12-24). Offline, invented data.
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
const FAILED = { id: 5, status: "failed", amountCents: 20000, error: "This card was removed from the customer in Stripe, so it can't be charged again." };

function panel(payment: Record<string, unknown> | null, check: unknown) {
  const target = { invalidate: vi.fn(() => Promise.resolve()) };
  const mutation = { useMutation: () => ({ isPending: false, mutate: vi.fn() }) };
  const checked: unknown[] = [];
  const trpc = {
    useUtils: () => ({ bookingPaymentAdmin: { visits: { forBooking: target, cardCheck: target } }, bookingPaymentLink: { state: target }, bookings: { dayAppointments: target, list: target, get: target } }),
    bookingPaymentAdmin: { visits: {
      forBooking: { useQuery: () => ({ isLoading: false, data: { card: { brand: "visa", last4: "1881" }, billedThroughLaunch27: false,
        visits: [{ jobId: 9, inactive: false, amountCents: 20000, payment, paidFromBooking: null }] } }) },
      cardCheck: { useQuery: (input: unknown) => { checked.push(input); return { data: check }; } },
      preauthorize: mutation, checkAgain: mutation, charge: mutation, release: mutation, useCurrentCard: mutation,
    } },
  };
  const module = { exports: {} as any };
  const code = ts.transpileModule(read("client/src/components/VisitPaymentActions.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(code, { module, exports: module.exports,
    require(id: string) {
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return jsxRuntime;
      if (id === "lucide-react") return new Proxy({}, { get: () => noop });
      if (id === "sonner") return { toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } };
      if (id === "@/lib/trpc") return { trpc };
      throw new Error(`Offline test rejected import ${id}`);
    },
  });
  const html = renderToStaticMarkup(React.createElement(module.exports.VisitPaymentActions, { bookingId: 77, jobId: 9 }));
  return { html, checked };
}
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(match => match[1]);

describe("removed card on the appointment payment panel", () => {
  it("card removed and the customer has another card: plain message, Send card link and Use ... instead", () => {
    const { html, checked } = panel(FAILED, { removed: true, message: "x", currentCard: { brand: "mastercard", last4: "5005", expMonth: 8, expYear: 2029 } });
    expect(checked).toEqual([{ bookingId: 77 }]);
    expect(html).toContain("This card was removed in Stripe.</strong> Send the customer a card link.");
    expect(html).toContain("The customer has another card in Stripe: <strong>Mastercard ending 5005</strong> (expires 08/29).");
    expect(buttons(html)).toEqual(["Send card link", "Use Mastercard ending 5005 instead", "Pre-authorize $200.00"]);
  });
  it("card removed and no other card: plain message and Send card link only", () => {
    const { html } = panel(FAILED, { removed: true, message: "x", currentCard: null });
    expect(html).toContain("This card was removed in Stripe.");
    expect(html).not.toContain("another card");
    expect(buttons(html)).toEqual(["Send card link", "Pre-authorize $200.00"]);
  });
  it("an ordinary decline (card still on the customer): no removed message", () => {
    const { html } = panel({ ...FAILED, error: "Your card was declined." }, { removed: false });
    expect(html).toContain("Last pre-authorization failed: Your card was declined.");
    expect(html).not.toContain("removed in Stripe");
    expect(buttons(html)).toEqual(["Pre-authorize $200.00"]);
  });
  it("no failed payment: Stripe is not asked at all", () => {
    for (const payment of [null, { id: 5, status: "authorized", amountCents: 20000, error: null, captureBefore: null, releasable: true }]) {
      const { html, checked } = panel(payment, { removed: true, message: "x", currentCard: null });
      expect(checked).toEqual([]);
      expect(html).not.toContain("removed in Stripe");
    }
  });
  it("the switch only happens after a confirm that says nothing is charged; Send card link opens the existing review", () => {
    const source = read("client/src/components/VisitPaymentActions.tsx");
    expect(source).toContain("if (window.confirm(`Use ${label} instead?\\n\\nThis only changes the card saved on this booking. Nothing is charged until you press Pre-authorize or Charge.`)) useCard.mutate(");
    expect(read("client/src/components/BookingPaymentLinkActions.tsx")).toContain('data-send-card-link="true"');
  });
});
