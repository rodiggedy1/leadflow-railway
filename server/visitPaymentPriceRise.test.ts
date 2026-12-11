// Owner, 2026-12-11 (Heather, $274 held, visit now $334): when an appointment's price rose above its pre-authorization,
// Charge is pressable at the full current price with a clear confirmation; a leftover hold is never hidden. Offline, invented data.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { parseVisitNotes, visitNotes } from "./visitPaymentNotes";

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
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(match => `${match[2]}${/ disabled=""/.test(match[1]) ? " (disabled)" : ""}`);

describe("price rose above the hold", () => {
  const held = { id: 5, status: "authorized", amountCents: 27400, error: null, captureBefore: null, releasable: true };
  it("Charge is pressable at the full current price and the panel says what it will do", () => {
    const html = panel({ amountCents: 33400, payment: held }).render();
    expect(buttons(html)).toEqual(["Charge $334.00", "Release"]);
    expect(html).toContain("Pre-authorized $274.00. The price is now $334.00; Charge takes the full price, then releases this hold.");
  });
  it("without a saved card the higher price can't be charged (the hold itself can still be released)", () => {
    const html = panel({ amountCents: 33400, payment: held }, null).render();
    expect(buttons(html)).toEqual(["Charge $334.00 (disabled)", "Release"]);
  });
  it("price unchanged or lower: exactly as before", () => {
    expect(buttons(panel({ amountCents: 27400, payment: held }).render())).toEqual(["Charge $274.00", "Release"]);
    const lower = panel({ amountCents: 25000, payment: held }).render();
    expect(buttons(lower)).toEqual(["Charge $250.00", "Release"]);
    expect(lower).not.toContain("The price is now");
  });
  it("a declined try shows on the hold that is still in place", () => {
    const html = panel({ amountCents: 33400, payment: { ...held, error: "Charging $334.00 failed: Your card was declined. This hold is still in place." } }).render();
    expect(html).toContain("Last try: Charging $334.00 failed: Your card was declined. This hold is still in place.");
    expect(buttons(html)).toEqual(["Charge $334.00", "Release"]);
  });
  it("charged, with an earlier hold Stripe couldn't release: says so, with its own Release", () => {
    const html = panel({ amountCents: 33400, payment: { id: 6, status: "captured", amountCents: 33400, error: null, capturedAt: null, by: "Jane" }, leftoverHold: { id: 5, amountCents: 27400 } }).render();
    expect(html).toContain("Charged $334.00 · Jane. An earlier $274.00 pre-authorization is still open; release it (the customer is not charged).");
    expect(buttons(html)).toEqual(["Release $274.00 hold"]);
    expect(buttons(panel({ amountCents: 33400, payment: { id: 6, status: "captured", amountCents: 33400, error: null, capturedAt: null, by: "Jane" }, leftoverHold: null }).render())).toEqual([]);
  });
  it("the confirmation names both amounts and that a decline keeps the hold", () => {
    const source = read("client/src/components/VisitPaymentActions.tsx");
    expect(source).toContain("The price went up from ${money(payment.amountCents)} to ${money(chargeAmount)} since the pre-authorization.");
    expect(source).toContain("and release the ${money(payment.amountCents)} hold?");
    expect(source).toContain("If the card is declined, the hold stays.");
  });
  it("a price-rise charge record names the hold it replaces; other records read exactly as before", () => {
    expect(parseVisitNotes(visitNotes(12, 345, { visitDate: "2026-12-10", idempotencyKey: "k", replacesPaymentId: 88 }))).toEqual({ bookingId: 12, jobId: 345, visitDate: "2026-12-10", idempotencyKey: "k", replacesPaymentId: 88 });
    expect(parseVisitNotes(visitNotes(12, 345, { visitDate: "2026-12-10" }))).toEqual({ bookingId: 12, jobId: 345, visitDate: "2026-12-10", idempotencyKey: undefined });
    expect(parseVisitNotes(visitNotes(12, 345, { replacesPaymentId: "88" }))).not.toHaveProperty("replacesPaymentId");
  });
});
