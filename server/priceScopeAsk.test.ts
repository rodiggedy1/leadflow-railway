// Owner, 2026-12-27: "When changing price should ask if this price and future price too".
// For a recurring booking, both price editors start with no choice; Save stays off until one is picked. One-time bookings are unchanged.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
(globalThis as any).React = React; // the component files use the automatic JSX runtime in the app build

vi.mock("@/lib/trpc", () => ({ trpc: { bookings: { updateManualAmount: { useMutation: () => ({ isPending: false, mutateAsync: vi.fn() }) } } } }));
vi.mock("@/components/BookingCancelReinstate", () => ({ Modal: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children) }));

import { EditPriceDialog } from "../client/src/components/EditPriceDialog";
import { initialAmountScope, isRecurringAmount } from "../client/src/components/NativeBookingAmountEditor";

const booking = { id: 71, customerName: "Test Customer", requestedLocalDate: "2026-11-20", firstCleaningTotalCents: 17549, futureVisitTotalCents: 15000, manualAmountRevision: 3 };
const render = (recurrence: string) => renderToStaticMarkup(React.createElement(EditPriceDialog, { active: { ...booking, recurrence }, onClose: () => {}, onSaved: () => {} }));
const saveButton = (html: string) => html.match(/<button[^>]*class="primary"[^>]*>/)![0];

describe("price change asks this one or all future (owner, 2026-12-27)", () => {
  it("Edit price: a recurring booking starts with neither choice picked and Save off", () => {
    const html = render("weekly");
    expect(html).toContain("This appointment only");
    expect(html).toContain("This and all future appointments");
    expect(html.match(/type="radio"[^>]*checked/g)).toBeNull();
    expect(saveButton(html)).toContain("disabled");
  });

  it("Edit price: a one-time booking shows no choice, as before", () => {
    const html = render("one-time");
    expect(html).not.toContain("This and all future appointments");
    expect(html).not.toContain("type=\"radio\"");
  });

  it("Edit price: Save stays off until a choice is made", () => {
    const source = readFileSync(new URL("../client/src/components/EditPriceDialog.tsx", import.meta.url), "utf8");
    expect(source).toContain('useState<"visit" | "subsequent" | null>(recurring ? null : "visit")');
    expect(source).toContain("disabled={mutation.isPending || cents === null || unavailable || unchanged || needsScope}");
  });

  it("Final price box: recurring starts with no choice; one-time is this job only", () => {
    for (const recurrence of ["weekly", "biweekly", "triweekly", "fourweekly", "monthly"]) {
      expect(isRecurringAmount(recurrence)).toBe(true);
      expect(initialAmountScope(recurrence)).toBeNull();
    }
    for (const recurrence of ["one-time", "", null, undefined]) {
      expect(isRecurringAmount(recurrence)).toBe(false);
      expect(initialAmountScope(recurrence)).toBe("visit");
    }
  });
});
