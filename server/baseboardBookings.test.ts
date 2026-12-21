// Baseboard Bookings (owner, 2026-12-17): offline checks for /admin/bookings-board. No data, no network.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BB_NAV_ITEMS } from "../client/src/baseboard/shellModel";
import {
  BOOKINGS_STATUS_FILTERS,
  BOOKINGS_TABS,
  bookingsCountLabel,
  bookingsDayButton,
  bookingsFirstStat,
  bookingsIntro,
} from "../client/src/baseboard/bookingsBoard";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const APP = read("client/src/App.tsx");
const PAGE = read("client/src/pages/BaseboardBookings.tsx");
const OLD = read("client/src/pages/BookingsCRMExactLive.tsx");
const CSS = read("client/src/baseboard/baseboard-bookings.css");
const LIGHT = read("client/src/baseboard/baseboard-bookings-light.css");

const selectorsOf = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "").split("}")
  .map((block) => block.split("{")[0]).join(",").split(",").map((part) => part.trim()).filter(Boolean);

describe("Baseboard Bookings page", () => {
  it("has its own address and keeps the old Bookings page", () => {
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(APP).toContain('const BaseboardBookings = SidebarBookingsPage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarBookingsPage = preloadableLazy(() => import("@/pages/BaseboardBookings"));');
    expect(APP).toContain('<Route path={"/admin/bookings-board"} component={BaseboardBookings} />');
    expect(APP).toContain('<Route path={"/admin/bookings"}');
  });

  it("the sidebar Bookings link opens the new page", () => {
    expect(BB_NAV_ITEMS.find((item) => item.key === "bookings")?.href).toBe("/admin/bookings-board");
  });

  it("uses the same page permission as the old Bookings page", () => {
    expect(PAGE).toContain('<AdminPageGuard pageId="bookings"><BaseboardBookingsPage /></AdminPageGuard>');
    expect(APP).toContain('<AdminPageGuard pageId="bookings"><ReviewWorkspaceFrame navActivePath="/review/bookings-crm"><NativeBookings /></ReviewWorkspaceFrame></AdminPageGuard>');
  });

  it("tabs and status buttons are the old page's, in its order", () => {
    expect(BOOKINGS_TABS.map((tab) => tab.label)).toEqual(["Bookings", "Leads", "Quotes", "Cancelled"]);
    expect([...BOOKINGS_STATUS_FILTERS]).toEqual(["All", "Confirmed", "Needs attention", "Completed"]);
    for (const option of BOOKINGS_STATUS_FILTERS) expect(OLD).toContain(`"${option}"`);
  });

  it("intro lines and the first count card keep the old wording", () => {
    for (const tab of ["bookings", "leads", "quotes"] as const) expect(OLD).toContain(bookingsIntro(tab));
    expect(bookingsIntro("cancelled")).toBe("Cancelled bookings and appointments. Open one or reinstate it.");
    expect(bookingsFirstStat("bookings")).toEqual({ label: "Bookings", note: "on selected date" });
    expect(bookingsFirstStat("leads")).toEqual({ label: "Leads", note: "in progress" });
    expect(bookingsFirstStat("quotes")).toEqual({ label: "Quotes", note: "created by agents" });
  });

  it("count line and day buttons", () => {
    expect(bookingsCountLabel(0, "bookings")).toBe("0 appointments shown");
    expect(bookingsCountLabel(1, "bookings")).toBe("1 appointment shown");
    expect(bookingsCountLabel(1, "leads")).toBe("1 lead shown");
    expect(bookingsCountLabel(3, "quotes")).toBe("3 quotes shown");
    expect(bookingsDayButton("2026-12-17")).toEqual({ weekday: "Thu", day: 17 });
    expect(bookingsDayButton("2027-01-01")).toEqual({ weekday: "Fri", day: 1 });
  });

  it("does not take the old page's full-screen height rule", () => {
    expect(PAGE).not.toContain("data-live-bookings");
  });

  it("keeps every style inside the Baseboard Bookings page, so the old page keeps its own look", () => {
    for (const [name, css, minimum] of [["baseboard-bookings.css", CSS, 60], ["baseboard-bookings-light.css", LIGHT, 300]] as const) {
      const selectors = selectorsOf(css);
      expect(selectors.length, name).toBeGreaterThan(minimum);
      for (const selector of selectors) expect(selector, `${name}: ${selector}`).toMatch(/^(\.bb-root \.bb-book|body:has\(\.bb-root \.bb-book\) )/);
    }
  });

  it("the light colours only change colours, never sizes or layout", () => {
    const props = [...LIGHT.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/[{;]\s*([a-z-]+)\s*:/g)].map((m) => m[1]);
    expect(props.length).toBeGreaterThan(300);
    for (const prop of props) expect(prop).toMatch(/^(--[a-z0-9-]+|color|fill|stroke|caret-color|accent-color|text-decoration-color|outline|outline-color|background|background-color|background-image|border(-[a-z-]+)?|box-shadow|text-shadow|column-rule)$/);
  });
});
