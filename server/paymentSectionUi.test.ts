// Owner, 2026-12-27: Booking CRM Payment section redesign (demo v2), look only. Tags and steps follow the payment's state,
// "No card on file", the payment-link panel only in the drawer (board cards keep their look), same buttons and steps.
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

function load(file: string, trpc: unknown) {
  const module = { exports: {} as any };
  const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  runInNewContext(code, { module, exports: module.exports, navigator: {},
    require(id: string) {
      if (id === "react") return { ...React, useEffect: () => undefined };
      if (id === "react/jsx-runtime") return jsxRuntime;
      if (id === "lucide-react") return new Proxy({}, { get: () => noop });
      if (id === "sonner") return { toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } };
      if (id === "@/lib/trpc") return { trpc };
      if (id.endsWith(".css")) return {};
      throw new Error(`Offline test rejected import ${id}`);
    } });
  return module.exports;
}
const deep: any = new Proxy(() => undefined, { get: () => deep, apply: () => undefined });
const mutation = { useMutation: () => ({ isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() }) };
const billedElsewhere = ["billedThrough", "Launch", "27"].join("");

function visitHtml(payment: Record<string, unknown> | null, card: { brand: string; last4: string } | null = { brand: "visa", last4: "4242" }) {
  const trpc = { useUtils: () => deep, bookingPaymentAdmin: { visits: {
    forBooking: { useQuery: () => ({ isLoading: false, data: { card, [billedElsewhere]: false,
      visits: [{ jobId: 9, inactive: false, amountCents: 20000, payment, paidFromBooking: null }] } }) },
    cardCheck: { useQuery: () => ({ data: { removed: false } }) },
    preauthorize: mutation, checkAgain: mutation, charge: mutation, release: mutation, useCurrentCard: mutation } } };
  return renderToStaticMarkup(React.createElement(load("client/src/components/VisitPaymentActions.tsx", trpc).VisitPaymentActions, { bookingId: 77, jobId: 9 }));
}
function linkHtml(reason: string, look?: "panel") {
  const trpc = { useUtils: () => deep, bookingPaymentLink: { state: { useQuery: () => ({ data: { reason, card: reason === "none" ? null : { brand: "visa", last4: "4242" } } }) },
    create: mutation, send: mutation } };
  return renderToStaticMarkup(React.createElement(load("client/src/components/BookingPaymentLinkActions.tsx", trpc).BookingPaymentLinkActions, { bookingId: 77, look }));
}
const steps = (html: string) => [...html.matchAll(/<li( data-step="(\w+)")?>/g)].map(m => m[2] ?? "");

describe("Payment section: tag and progress steps follow the state", () => {
  it("card saved, nothing held: Not held yet, step 1 done", () => {
    const html = visitHtml(null);
    expect(html).toContain(">Not held yet</span>");
    expect(steps(html)).toEqual(["done", "", ""]);
  });
  it("pre-authorized: On hold, step 2 is now", () => {
    const html = visitHtml({ id: 5, status: "authorized", amountCents: 20000, error: null, captureBefore: null, releasable: true });
    expect(html).toContain(">On hold</span>");
    expect(steps(html)).toEqual(["done", "now", ""]);
  });
  it("charged: Charged, every step done, no buttons", () => {
    const html = visitHtml({ id: 5, status: "captured", amountCents: 20000, capturedAt: null, by: "Office" });
    expect(html).toContain(">Charged</span>");
    expect(steps(html)).toEqual(["done", "done", "done"]);
    expect(html).not.toContain("<button");
  });
  it("failed: Failed tag, step 2 marked failed", () => {
    const html = visitHtml({ id: 5, status: "failed", amountCents: 20000, error: "declined" });
    expect(html).toContain(">Failed</span>");
    expect(steps(html)).toEqual(["done", "bad", ""]);
  });
  it("no card: 'No card on file', nothing done", () => {
    const html = visitHtml(null, null);
    expect(html).toContain("No card on file");
    expect(html).not.toContain("Payment not started");
    expect(steps(html)).toEqual(["", "", ""]);
  });
});

describe("Payment link: the drawer's panel look, board cards unchanged", () => {
  it("default look (board cards) keeps the previous markup", () => {
    const html = linkHtml("card_on_file");
    expect(html).toContain('<div class="bpl-actions" data-payment-link="true">');
    expect(html).not.toContain("bpl-panel");
  });
  it("panel look, card on file: Copy first, both plain buttons", () => {
    const html = linkHtml("card_on_file", "panel");
    expect(html).toContain('class="bpl-actions bpl-panel"');
    expect(html).not.toContain('data-tone="lead"');
    expect([...html.matchAll(/<button[^>]*class="([^"]+)"/g)].map(m => m[1])).toEqual(["vpp-btn", "vpp-btn"]);
    expect(html.indexOf("Copy payment link")).toBeLessThan(html.indexOf("Send by text"));
  });
  it("panel look, no card: Send by text first and solid", () => {
    const html = linkHtml("none", "panel");
    expect(html).toContain('data-tone="lead"');
    expect(html).toMatch(/<button[^>]*class="vpp-btn is-primary"[^>]*data-send-card-link="true"/);
    expect(html.indexOf("Send by text")).toBeLessThan(html.indexOf("Copy payment link"));
  });
  it("same actions and steps in both looks: copy, start text, confirm send; nothing sent without Confirm & send", () => {
    const src = read("client/src/components/BookingPaymentLinkActions.tsx");
    for (const call of ["void copy().catch(() => undefined)", "void startText().catch(() => undefined)", "void confirmSend().catch(() => undefined)"])
      expect(src.split(call).length - 1).toBe(2);
    expect(src.split('aria-label="Payment link text"').length - 1).toBe(2);
  });
  it("the drawer uses the panel look; the drawer's own rules set the button colours in both themes", () => {
    expect(read("client/src/pages/BookingsCRMExactLive.tsx")).toContain('<BookingPaymentLinkActions bookingId={active.id} look="panel" />');
    expect(read("client/src/baseboard/baseboard-bookings-light.css")).toMatch(/\.bpl-panel \{[^}]*--pay-primary: #2d5a40/);
    expect(read("client/src/pages/booking-drawer-v10.css")).toMatch(/\.bcr-v10-content \.vpp-btn \{[^}]*color: var\(--pay-ghost-ink\)/);
  });
});
