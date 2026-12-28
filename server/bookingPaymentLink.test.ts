import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { decodeLinkToken, issueLinkToken, isPaymentLinkToken, linkEligibility, linkTokenStart, paymentInProgress, paymentLinkMessage } from "./bookingPaymentLink";

/** Booking payment link (owner-approved 2026-12-03). Offline: no backend, no Stripe, nothing sent. */
const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const transpile = (source: string) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const noop = () => null;

describe("link token", () => {
  it("carries the booking and payment record, plus 24 random bytes; tampering is refused", () => {
    const token = issueLinkToken(701, 9001);
    expect(token).toMatch(/^bp1_[A-Za-z0-9_-]{44}$/);
    expect(token.length).toBeLessThanOrEqual(64);
    expect(decodeLinkToken(token)).toEqual({ bookingId: 701, profileId: 9001 });
    expect(token.startsWith(linkTokenStart(701, 9001))).toBe(true);
    expect(issueLinkToken(701, 9001)).not.toBe(token);
    expect(isPaymentLinkToken(token)).toBe(true);
    expect(isPaymentLinkToken("hc1_abc")).toBe(false);
    for (const bad of ["", "bp1_", token.slice(0, -1), `${token}A`, token.replace("bp1_", "bp2_"), "bp1_" + "A".repeat(44)]) expect(decodeLinkToken(bad)).toBeNull();
  });
});

describe("which bookings get a link", () => {
  // Owner, 2026-12-08: "a payment link should not be dependent on anything": every booking gets one. The reason is only a label.
  const profile = (over: Record<string, unknown> = {}) => ({ id: 1, paymentStatus: "not_started", stripePaymentMethodId: null, cardExpMonth: null, cardExpYear: null, ...over }) as any;
  const booking = (over: Record<string, unknown> = {}) => ({ status: "confirmed", paymentStatus: "not_started", paymentMethod: "card", ...over }) as any;
  const now = new Date("2026-12-03T12:00:00Z");
  it("every booking, whatever its status, payment method, payment state or card", () => {
    for (const status of ["needs_attention", "confirmed", "completed", "pending_payment", "cancelled", "expired"])
      for (const paymentMethod of ["card", "apple_pay", "google_pay", "invoice", "cashapp"])
        for (const paymentStatus of ["not_started", "setup_pending", "card_on_file", "failed", "captured", "authorized", "charge_pending", "authorization_pending", "capture_pending", "action_required"]) {
          expect(linkEligibility(booking({ status, paymentMethod, paymentStatus }), profile({ paymentStatus }), now).ok).toBe(true);
          expect(linkEligibility(booking({ status, paymentMethod, paymentStatus }), profile({ paymentStatus, stripePaymentMethodId: "pm_x", cardExpMonth: 12, cardExpYear: 2030 }), now).ok).toBe(true);
        }
    expect(linkEligibility(booking(), null, now)).toEqual({ ok: true, reason: "no_card" });
  });
  it("labels the card: none, expired, declined, or a working card on file", () => {
    expect(linkEligibility(booking(), profile(), now)).toEqual({ ok: true, reason: "no_card" });
    expect(linkEligibility(booking(), profile({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_x", cardExpMonth: 11, cardExpYear: 2026 }), now)).toEqual({ ok: true, reason: "expired" });
    expect(linkEligibility(booking(), profile({ paymentStatus: "failed", stripePaymentMethodId: "pm_x", cardExpMonth: 12, cardExpYear: 2030 }), now)).toEqual({ ok: true, reason: "declined" });
    // Sydney Walker (owner, 2026-12-08): the per-appointment hold failed but the booking's card still reads as on file. The link is offered.
    expect(linkEligibility(booking({ paymentStatus: "card_on_file" }), profile({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_x", cardExpMonth: 12, cardExpYear: 2030 }), now))
      .toEqual({ ok: true, reason: "card_on_file" });
  });
  it("a hold or charge in progress is never disturbed by a new card", () => {
    for (const status of ["authorized", "charge_pending", "authorization_pending", "capture_pending", "action_required"]) {
      expect(paymentInProgress({ paymentStatus: status }, { paymentStatus: "card_on_file" })).toBe(true);
      expect(paymentInProgress({ paymentStatus: "card_on_file" }, { paymentStatus: status })).toBe(true);
    }
    for (const status of ["not_started", "card_on_file", "failed", "captured", "setup_pending"]) expect(paymentInProgress({ paymentStatus: status }, { paymentStatus: status })).toBe(false);
  });
});


describe("text message", () => {
  it("is the owner-approved Booking CRM text (2026-12-16), with this link and the customer's first name", async () => {
    const url = "https://quote.maidinblack.com/add-payment/bp1_x";
    expect(paymentLinkMessage("Synthetic Customer", url)).toBe([
      "Hi Synthetic! 👋",
      `Your bank declined the card we have on file for your upcoming cleaning. It happens, and is often just a bank security check. We need a working card on file to keep your booking on the schedule, so please add one here: ${url}`,
      "",
      "🔒 100% secure – no one on our team sees your card info",
      "✅ Pre-auth only – you're NOT charged until after service.",
      "💳 Your card is not saved on our servers and is processed by Stripe.",
      "",
      "Thanks so much, we can't wait to see you! 🧹✨",
    ].join("\n"));
    expect(paymentLinkMessage("  ", url).startsWith("Hi there! 👋")).toBe(true);
    // The booking hand-off text is a separate text and stays as it was.
    const { buildExistingCardLinkSms } = await import("./internalBookingHandoffRouter");
    expect(buildExistingCardLinkSms("Synthetic", url)).toContain("Everything's all set for your service, we just need a card on file");
  });
});

describe("safety in the code", () => {
  const server = read("server/bookingPaymentLink.ts");
  it("Stripe labels never use the booking webhook's keys (so no booking status change or confirmation messages)", () => {
    const metadata = [...server.matchAll(/metadata: \{([^}]*)\}/g)].map(match => match[1]);
    expect(metadata.length).toBeGreaterThanOrEqual(2);
    for (const block of metadata) { expect(block).not.toMatch(/\bbookingId:/); expect(block).not.toMatch(/bookingPaymentProfileId/); }
    expect(server).not.toContain("bookingPaymentMetadata");
    expect(read("server/stripeWebhookRoute.ts")).toContain("Number(object.metadata.bookingId)");
  });
  it("charges nothing: no payment intents, holds or captures", () => {
    for (const marker of ["paymentIntents", ".capture(", "authorizeCanonical", "chargeCanonical"]) expect(server).not.toContain(marker);
  });
  it("the old /pay card link refuses these links in all three steps", () => {
    const legacy = read("server/stripeRouter.ts");
    expect(legacy.match(/if \(isPaymentLinkToken\(input\.token\)\) throw new TRPCError\(\{ code: "NOT_FOUND"/g)).toHaveLength(3);
  });
  it("like the /pay page, no agreement is shown, so none is recorded (a replaced Launch27 card's label is cleared)", () => {
    const page = read("client/src/pages/BookingPaymentLink.tsx");
    expect(page).not.toContain('type="checkbox"');
    expect(page).not.toContain("CONSENT");
    expect(server).not.toContain("BOOKING_PAYMENT_CONSENT");
    expect(server).toContain("profile.consentVersion === LAUNCH27_CARD_CONSENT_VERSION ? { consentVersion: null, consentText: null, consentAcceptedAt: null } : {}");
  });
  it("the customer page is a public route and the CRM shows the new actions for LeadFlow bookings", () => {
    expect(read("client/src/App.tsx")).toContain('<Route path={"/add-payment/:token"} component={BookingPaymentLink} />');
    expect(read("client/src/pages/BookingsCRMExactLive.tsx")).toContain('{active.source === "booking" && <BookingPaymentLinkActions bookingId={active.id} look="panel" />}');
    expect(read("client/src/pages/BookingsCRMExactLive.tsx")).not.toContain("BookingCardLinkButton");
  });
});

// ── Booking CRM buttons ───────────────────────────────────────────────────────
function actions(state: unknown, navigator: unknown = undefined) {
  const calls: Array<{ op: string; input: unknown }> = [];
  const toast = { success: vi.fn(), error: vi.fn() };
  const link = { token: "bp1_tok", url: "https://quote.maidinblack.com/add-payment/bp1_tok", message: "Hi Sam! link https://quote.maidinblack.com/add-payment/bp1_tok", customerPhone: "+15550100001" };
  const mutation = (op: string, answer: unknown) => ({ useMutation: () => ({ isPending: false, mutateAsync: vi.fn(async (input: unknown) => { calls.push({ op, input }); return answer; }) }) });
  const trpc = { bookingPaymentLink: { state: { useQuery: () => ({ data: state }) }, create: mutation("create", link),
    send: mutation("send", { success: true, message: "accepted" }) } };
  const hooks: { setters: Array<(value: unknown) => void> } = { setters: [] };
  const fakeReact = { useState: (initial: unknown) => { const box = { value: initial }; const set = (value: unknown) => { box.value = value; }; hooks.setters.push(set); return [box.value, set]; },
    // The Payment declined card's "Yes, text … the link" (owner, 2026-12-28) adds these; the Booking CRM buttons never use them.
    useRef: (initial: unknown) => ({ current: initial }), useEffect: () => undefined };
  const module = { exports: {} as any };
  runInNewContext(transpile(read("client/src/components/BookingPaymentLinkActions.tsx")), { module, exports: module.exports, navigator,
    require(id: string) {
      if (id === "react") return fakeReact;
      if (id === "react/jsx-runtime") return jsxRuntime;
      if (id === "lucide-react") return { Copy: noop, MessageSquare: noop };
      if (id === "sonner") return { toast };
      if (id === "@/lib/trpc") return { trpc };
      if (id.endsWith(".css")) return {};
      throw new Error(`Offline payment link actions rejected import ${id}`);
    },
  });
  return { Component: module.exports.BookingPaymentLinkActions, calls, toast, link };
}
function find(node: any, test: (node: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (test(node)) return node;
  for (const child of [node.props?.children].flat()) { const hit = find(child, test); if (hit) return hit; }
  return null;
}
const text = (node: any): string => node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : [node.props?.children].flat().map(text).join("");

describe("Apple Pay billing date (owner report 2026-12-03: a cleaning earlier today crashed the page)", () => {
  it("noon on the cleaning day when at least an hour away; otherwise 24 hours from now (Apple Pay needs a future date)", async () => {
    const { walletBillingDate } = await import("../client/src/pages/bookingPaymentLinkDates");
    const noon = (ymd: string) => new Date(`${ymd}T12:00:00`).getTime();
    const now = noon("2026-12-02") + 10.5 * 3600_000; // the reported case: the cleaning was today, now late evening
    expect(walletBillingDate("2026-12-02", now).getTime()).toBe(now + 24 * 3600_000);
    expect(walletBillingDate("2026-12-02", noon("2026-12-02") - 30 * 60_000).getTime()).toBe(noon("2026-12-02") + 23.5 * 3600_000);
    for (const value of ["2026-11-20", null, undefined, "", "soon", "2026-13-45"]) expect(walletBillingDate(value, now).getTime()).toBe(now + 24 * 3600_000);
    expect(walletBillingDate("2026-12-02", noon("2026-12-02") - 2 * 3600_000).getTime()).toBe(noon("2026-12-02"));
    expect(walletBillingDate("2026-12-09", now).getTime()).toBe(noon("2026-12-09"));
  });
});

describe("Google Pay / Apple Pay use the booking forms' own wallet checkout (owner: reuse it, don't reinvent it)", () => {
  const page = read("client/src/pages/BookingPaymentLink.tsx");
  it("the page renders the shared BookingWalletCardOnFileCheckout through a transport, like the /pay Apple Pay link", () => {
    expect(page).toContain('import { BookingWalletCardOnFileCheckout } from "@/components/internal-booking/BookingApplePayCheckout";');
    expect(page).toContain("<InternalBookingCheckoutProvider value={transport}>");
    expect(page).toContain("deferredPaymentDate={billingDate}");
    expect(page).toContain("walletBillingDate(booking.nextCleaningDate)");
    expect(page).not.toContain("ExpressCheckoutElement");
    expect(page).not.toContain("confirmSetup({");
    expect(read("client/src/components/internal-booking/ApplePayCardAuth.tsx")).toContain("<InternalBookingCheckoutProvider value={transport}>");
  });
  it("the transport only calls this link's own setup and save steps, and never Cash App", () => {
    expect(page).toContain("await startSetup.mutateAsync({ token: booking.token })");
    expect(page).toContain("await confirm.mutateAsync({ token: booking.token, paymentMethodId: input.paymentMethodId })");
    expect(page).toContain("const startSetup = trpc.bookingPaymentLink.startSetup.useMutation();");
    expect(page).not.toMatch(/trpc\.(bookingPayments|stripe)\./);
    expect(page.match(/This link saves a payment method only\./g)).toHaveLength(3);
  });
  it("the shared checkout's small print is hidden on this page only (owner: no small print)", () => {
    const css = read("client/src/pages/booking-payment-link.css");
    expect(css).toContain(".bpl-wallet .literal-book-wallet-consent { display: none; }");
    for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^}]*\}/g)!) expect(rule.trim().startsWith(".bpl-wallet")).toBe(true);
    expect(page).toContain('import "./booking-payment-link.css";');
    expect(page).toContain('<div className="bpl-wallet">');
  });
});

describe("Booking CRM payment link layout (owner report 2026-12-03: icons above button text, no gap under the payment box)", () => {
  it("keeps icon and text on one line in each button and spaces the row, with rules scoped to this component only", () => {
    const css = read("client/src/components/booking-payment-link-actions.css");
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^}]*\}/g)!.map(rule => rule.trim());
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) expect(rule.startsWith(".bpl-actions")).toBe(true);
    expect(css).toMatch(/\.bpl-actions \{ margin-top: 10px; \}/);
    expect(css).toMatch(/\.bpl-actions \.bcr-visit-payment button \{[^}]*display: inline-flex;[^}]*white-space: nowrap;/);
    expect(css).toMatch(/\.bpl-actions \.bcr-visit-payment button svg \{ display: inline-block;/);
    const source = read("client/src/components/BookingPaymentLinkActions.tsx");
    expect(source).toContain('import "./booking-payment-link-actions.css";');
    expect(source).toContain('<div className="bpl-actions" data-payment-link="true">');
    // The shared per-appointment payment row styles are unchanged.
    expect(read("client/src/components/visit-payment-actions.css")).not.toContain("bpl-");
  });
});

describe("Booking CRM payment link buttons", () => {
  it("always shown, even before the card state has loaded or with a working card (owner, 2026-12-08)", () => {
    for (const state of [undefined, { eligible: true, reason: "card_on_file", card: { brand: "visa", last4: "9266" } }]) {
      const { Component } = actions(state);
      const html = renderToStaticMarkup(React.createElement(Component, { bookingId: 701 }));
      for (const part of ["Copy payment link", "Send by text"]) expect(html).toContain(part);
    }
    const working = actions({ eligible: true, reason: "card_on_file", card: { brand: "visa", last4: "9266" } });
    expect(renderToStaticMarkup(React.createElement(working.Component, { bookingId: 701 }))).toContain("Card on file (visa ending 9266)");
    expect(read("client/src/components/BookingPaymentLinkActions.tsx")).not.toMatch(/return null/);
  });
  it("shows Copy payment link and Send by text, and says why", () => {
    const { Component } = actions({ eligible: true, reason: "no_card", card: null });
    const html = renderToStaticMarkup(React.createElement(Component, { bookingId: 701 }));
    for (const part of ["No card on file", "Copy payment link", "Send by text", "nothing is charged"]) expect(html).toContain(part);
    const expired = actions({ eligible: true, reason: "expired", card: { brand: "visa", last4: "4242" } });
    expect(renderToStaticMarkup(React.createElement(expired.Component, { bookingId: 701 }))).toContain("Card expired (visa ending 4242)");
  });
  it("Copy only copies (nothing is sent)", async () => {
    const writeText = vi.fn(async () => undefined);
    const { Component, calls, toast, link } = actions({ eligible: true, reason: "no_card", card: null }, { clipboard: { writeText } });
    const tree = Component({ bookingId: 701 });
    find(tree, node => node.type === "button" && text(node).includes("Copy payment link")).props.onClick();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(link.url));
    expect(calls).toEqual([{ op: "create", input: { bookingId: 701 } }]);
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Nothing was sent"));
  });
  it("Send by text first shows the message for review; only Confirm & send sends it", async () => {
    const { Component, calls, link } = actions({ eligible: true, reason: "no_card", card: null });
    // Step 1: pressing Send by text makes the link and opens the review (no send).
    find(Component({ bookingId: 701 }), node => node.type === "button" && text(node).includes("Send by text")).props.onClick();
    await vi.waitFor(() => expect(calls).toEqual([{ op: "create", input: { bookingId: 701 } }]));
    // Step 2: in review, Confirm & send sends exactly the reviewed message for this booking and link.
    const source = read("client/src/components/BookingPaymentLinkActions.tsx");
    expect(source).toContain("send.mutateAsync({ bookingId, token: review.token, message, confirmed: true })");
    expect(source.match(/send\.mutateAsync/g)).toHaveLength(1);
    expect(calls.some(call => call.op === "send")).toBe(false);
    expect(link.message).toContain(link.url);
  });
});
