// Movement for the Leads and Follow-ups cards (owner-approved 2026-12-25): look only, the numbers and people stay the same.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));
import { LedgerEnteredProvider, RollingNumber } from "../client/src/baseboard/ledgerMotion";
import { FollowUpsView, type FollowUpPersonView } from "../client/src/baseboard/FollowUpsCard";
import { LeadPipelineView } from "../client/src/baseboard/LeadPipelineCard";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const NOW = Date.UTC(2026, 11, 9, 18);
const html = (element: React.ReactElement) => renderToStaticMarkup(element);
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
let n = 0;
const fu = (partial: Partial<FollowUpPersonView>): FollowUpPersonView => ({ key: `k${++n}`, sessionId: n, name: `Test Person${n}`, phone: `21555503${String(n).padStart(2, "0")}`,
  source: "website", plan: "never", column: "today", nextLabel: "Text 2 of 4", nextAtMs: NOW + 3_600_000, hold: null, nextBody: null, steps: [], detail: { receivedAtMs: NOW - 86_400_000 },
  serviceType: null, bedrooms: null, bathrooms: null, address: null, ...partial });
const board = (people: FollowUpPersonView[]) => ({ generatedAtMs: NOW, modes: { texts: "on" as const, conversations: "on" as const }, people,
  counts: { inFollowUps: people.filter((p) => p.column !== "back").length, dueToday: 2, cameBack: people.filter((p) => p.column === "back").length } });

describe("card movement", () => {
  it("numbers show their real value before anything moves (and in dollars where they are money)", () => {
    expect(words(html(React.createElement(RollingNumber, { value: 38 })))).toBe(" 38 ");
    expect(words(html(React.createElement(LedgerEnteredProvider, { value: 1 }, React.createElement(RollingNumber, { value: 64800, format: (c: number) => `$${Math.round(c / 100)}` }))))).toBe(" $648 ");
    const leads = words(html(React.createElement(LeadPipelineView, { data: { date: "2026-12-09", generatedAtMs: NOW, sources: [], leads: [
      { key: "a", sessionId: 1, name: "Nova Test", phone: "2155550101", source: "website", stage: "booked", ring: null, receivedAtMs: NOW - 60_000, lastTextAtMs: null,
        serviceType: null, bedrooms: null, bathrooms: null, address: null, bookedCents: 21400, costCents: 1100 }] } })));
    expect(leads).toContain("1 lead today");
    expect(leads).toContain("$214 booked today");
    expect(leads).toContain("$11 per lead");
  });
  it("every person row carries a steady key (who + column) so only real arrivals glow; Booked and Came back glow green", () => {
    const fuHtml = html(React.createElement(FollowUpsView, { data: board([fu({ key: "x1", column: "hour" }), fu({ key: "x2", column: "back", nextLabel: "Replied", nextAtMs: NOW })]) }));
    expect(fuHtml).toContain('data-motion-key="x1:hour"');
    expect(fuHtml).toMatch(/data-motion-key="x2:back" data-motion-good="1"/);
    expect(fuHtml).not.toMatch(/data-motion-key="x1:hour" data-motion-good/);
    const leadHtml = html(React.createElement(LeadPipelineView, { data: { date: "2026-12-09", generatedAtMs: NOW, sources: [], leads: [
      { key: "L1", sessionId: 1, name: "Pat Sample", phone: "2155550102", source: "website", stage: "booked", ring: null, receivedAtMs: NOW, lastTextAtMs: null, serviceType: null, bedrooms: null, bathrooms: null, address: null, bookedCents: 100 }] } }));
    expect(leadHtml).toMatch(/data-motion-key="L1:booked" data-motion-good="1"/);
  });
  it("with four or more full columns the dots step aside so names keep room", () => {
    const four = html(React.createElement(FollowUpsView, { data: board(["hour", "today", "tomorrow", "back"].map((column) => fu({ column: column as FollowUpPersonView["column"] }))) }));
    expect(four).toContain('class="bb-ledger-cols is-tight"');
    const three = html(React.createElement(FollowUpsView, { data: board(["hour", "today", "tomorrow"].map((column) => fu({ column: column as FollowUpPersonView["column"] }))) }));
    expect(three).toContain('class="bb-ledger-cols"');
    expect(read("client/src/baseboard/follow-ups.css")).toContain(".bb-fu .is-tight .bb-fu-pips{display:none}");
  });
  it("both cards play it: entrance once, arrivals after a refresh; nothing moves with reduced motion", () => {
    for (const file of ["client/src/baseboard/FollowUpsCard.tsx", "client/src/baseboard/LeadPipelineCard.tsx"]) {
      const source = read(file);
      expect(source).toContain("useLedgerEntrance(ref, Boolean(");
      expect(source).toContain("useLedgerArrivals(ref, ");
      expect(source).toContain("<LedgerEnteredProvider value={entered}>");
    }
    const motion = read("client/src/baseboard/ledgerMotion.tsx");
    expect(motion).toContain("done.current = true");
    expect(motion).toContain("before.stamp === stamp");
    expect(motion).toContain("prefers-reduced-motion: reduce");
    expect(read("client/src/baseboard/ledger-motion.css")).toContain("@media (prefers-reduced-motion:reduce)");
  });
});
