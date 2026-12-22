// Baseboard Schedule (owner, 2026-12-17): offline checks for /admin/schedule-board. No data, no network.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BB_NAV_ITEMS } from "../client/src/baseboard/shellModel";
import {
  DAY_BOARD_STATUS_FILTERS,
  dayBoardLane,
  dayBoardStatusMatches,
  scheduleInitials,
  scheduleTabFromSearch,
  scheduleTeamVisible,
} from "../client/src/baseboard/scheduleBoard";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const APP = read("client/src/App.tsx");
const PAGE = read("client/src/pages/BaseboardSchedule.tsx");
const CSS = read("client/src/baseboard/baseboard-schedule.css");

describe("Baseboard Schedule page", () => {
  it("has its own address and keeps the old Schedule and Day Board pages", () => {
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(APP).toContain('const BaseboardSchedule = SidebarSchedulePage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarSchedulePage = preloadableLazy(() => import("@/pages/BaseboardSchedule"));');
    expect(APP).toContain('<Route path={"/admin/schedule-board"} component={BaseboardSchedule} />');
    expect(APP).toContain('<Route path={"/admin/schedule"} component={AdminScheduleCRMExactRoute} />');
    expect(APP).toContain('<Route path={"/admin/day-board"} component={AdminDayBoardExactLiveRoute} />');
  });

  it("the sidebar Schedule link opens the new page", () => {
    expect(BB_NAV_ITEMS.find((item) => item.key === "schedule")?.href).toBe("/admin/schedule-board");
  });

  it("uses the same page permission as the old schedule pages", () => {
    expect(PAGE).toContain('<AdminPageGuard pageId="field-management"><BaseboardSchedulePage /></AdminPageGuard>');
    expect(APP).toContain('<AdminPageGuard pageId="field-management"><ReviewWorkspaceFrame navActivePath="/review/schedule-crm">');
  });

  it("opens the Day Board tab from ?tab=day-board, the Schedule tab otherwise", () => {
    expect(scheduleTabFromSearch("?tab=day-board")).toBe("day-board");
    expect(scheduleTabFromSearch("?tab=other")).toBe("schedule");
    expect(scheduleTabFromSearch("")).toBe("schedule");
  });

  it("Day Board status filter uses the board's own status groups", () => {
    expect(DAY_BOARD_STATUS_FILTERS).toEqual(["All statuses", "Not started", "Active", "Issues", "Done"]);
    expect(dayBoardStatusMatches("on_the_way", "All statuses")).toBe(true);
    expect(dayBoardStatusMatches("on_the_way", "Active")).toBe(true);
    expect(dayBoardStatusMatches("wrapping_up", "Active")).toBe(true);
    expect(dayBoardStatusMatches("no_show", "Issues")).toBe(true);
    expect(dayBoardStatusMatches("issue_at_property", "Active")).toBe(false);
    expect(dayBoardStatusMatches("completed", "Done")).toBe(true);
    expect(dayBoardStatusMatches("scheduled", "Not started")).toBe(true);
    expect(dayBoardStatusMatches(null, "Not started")).toBe(true);
    expect(dayBoardStatusMatches("completed", "Not started")).toBe(false);
    expect(dayBoardStatusMatches("arrived", "Not started")).toBe(false);
  });

  it("Day Board lanes: cleaner, then team, then Unassigned", () => {
    expect(dayBoardLane({ cleanerName: "Team Lark", teamName: "Lark" })).toBe("Team Lark");
    expect(dayBoardLane({ cleanerName: null, teamName: "Lark" })).toBe("Lark");
    expect(dayBoardLane({ cleanerName: null, teamName: null })).toBe("Unassigned");
  });

  it("Schedule team filter: all, one team, or Unassigned", () => {
    expect(scheduleTeamVisible("all", 3)).toBe(true);
    expect(scheduleTeamVisible("all", null)).toBe(true);
    expect(scheduleTeamVisible("3", 3)).toBe(true);
    expect(scheduleTeamVisible("3", 4)).toBe(false);
    expect(scheduleTeamVisible("3", null)).toBe(false);
    expect(scheduleTeamVisible("unassigned", null)).toBe(true);
    expect(scheduleTeamVisible("unassigned", 3)).toBe(false);
  });

  it("initials for the round avatars", () => {
    expect(scheduleInitials("Jamie Rivera")).toBe("JR");
    expect(scheduleInitials("Pat")).toBe("P");
    expect(scheduleInitials(null)).toBe("?");
  });

  it("keeps every style inside the Baseboard Schedule page, so the old pages keep their own look", () => {
    const selectors = CSS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "").split("}").map((block) => block.split("{")[0]).join(",")
      .split(",").map((part) => part.trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(100);
    for (const selector of selectors) expect(selector, selector).toMatch(/^(\.bb-root \.bb-sched|body:has\(\.bb-root \.bb-sched\) )/);
  });
});
