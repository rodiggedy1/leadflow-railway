// Baseboard Payroll (owner, 2026-12-17): offline checks for /admin/payroll-board. No data, no network.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BB_NAV_ITEMS } from "../client/src/baseboard/shellModel";
import {
  filterPayrollTeams,
  payrollCountLabel,
  payrollInitials,
  payrollStats,
  payrollTotals,
  payrollWeekLabel,
  type PayrollBoardRow,
} from "../client/src/baseboard/payrollBoard";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const APP = read("client/src/App.tsx");
const PAGE = read("client/src/pages/BaseboardPayroll.tsx");
const CSS = read("client/src/baseboard/baseboard-payroll.css");

const selectorsOf = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "").split("}")
  .map((block) => block.split("{")[0]).join(",").split(",").map((part) => part.trim()).filter(Boolean);

// Invented teams and figures.
const row = (teamId: number, teamName: string, jobs: number, revenue: number, adj: number): PayrollBoardRow => {
  const ops = Math.round(revenue * 13) / 100;
  const net = revenue - ops;
  const base = Math.round(net * 60) / 100;
  return { teamId, teamName, jobs, jobRevenue: revenue, operationalCost: ops, netJobAmount: net, basePay: base, manualAdj: adj, payoutPct: 60, finalPay: base + adj };
};
const ROWS = [row(1, "Team Juniper", 4, 1000, 25), row(2, "Harbor Crew", 2, 500, -10), row(3, "Juniper West", 1, 200, 0)];

describe("Baseboard Payroll page", () => {
  it("has its own address and keeps both old Payroll Summary pages", () => {
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(APP).toContain('const BaseboardPayroll = SidebarPayrollPage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarPayrollPage = preloadableLazy(() => import("@/pages/BaseboardPayroll"));');
    expect(APP).toContain('<Route path={"/admin/payroll-board"} component={BaseboardPayroll} />');
    expect(APP).toContain('<Route path={"/admin/payroll-summary"} component={PayrollSummary} />');
    expect(APP).toContain('<Route path={"/admin/payroll-summary-live"} component={AdminPayrollSummaryExactLiveRoute} />');
  });

  it("the sidebar Payroll link opens the new page", () => {
    expect(BB_NAV_ITEMS.find((item) => item.key === "payroll")?.href).toBe("/admin/payroll-board");
    expect(PAGE).toContain('<BbShell active="payroll">');
  });

  it("totals add up every team, like the old page", () => {
    const totals = payrollTotals(ROWS);
    expect(totals.jobs).toBe(7);
    expect(totals.revenue).toBe(1700);
    expect(totals.operations).toBeCloseTo(221);
    expect(totals.manual).toBe(15);
    expect(totals.final).toBeCloseTo(ROWS.reduce((sum, r) => sum + r.finalPay, 0));
    expect(payrollTotals([])).toEqual({ revenue: 0, operations: 0, net: 0, base: 0, manual: 0, final: 0, jobs: 0 });
  });

  it("number cards: final payroll first, then the old page's five totals", () => {
    const stats = payrollStats(payrollTotals(ROWS), ROWS.length);
    expect(stats.map((s) => s.label)).toEqual(["Final payroll", "Job amount", "13% ops cost", "Net amount", "Base pay", "Payroll adj."]);
    expect(stats[0].note).toBe("3 teams · 7 LeadFlow jobs");
    expect(stats.find((s) => s.key === "operations")?.tone).toBe("negative");
    expect(payrollStats(payrollTotals([ROWS[1]]), 1).find((s) => s.key === "manual")?.tone).toBe("negative");
    expect(payrollStats(payrollTotals([ROWS[1]]), 1)[0].note).toBe("1 team · 2 LeadFlow jobs");
  });

  it("team search, count line, initials and week label", () => {
    expect(filterPayrollTeams(ROWS, "juniper").map((r) => r.teamId)).toEqual([1, 3]);
    expect(filterPayrollTeams(ROWS, "  ")).toBe(ROWS);
    expect(filterPayrollTeams(ROWS, "nobody")).toEqual([]);
    expect(payrollCountLabel(3, 3)).toBe("3 teams");
    expect(payrollCountLabel(1, 3)).toBe("1 of 3 teams");
    expect(payrollCountLabel(1, 1)).toBe("1 team");
    expect(payrollInitials("Team Juniper")).toBe("TJ");
    expect(payrollInitials("Harbor")).toBe("H");
    expect(payrollWeekLabel("2026-12-13", "2026-12-19")).toBe("Dec 13 – Dec 19, 2026");
    expect(payrollWeekLabel("2026-12-27", "2027-01-02")).toBe("Dec 27 – Jan 2, 2027");
  });

  it("keeps every style inside the Baseboard Payroll page, so the old page keeps its own look", () => {
    const selectors = selectorsOf(CSS);
    expect(selectors.length).toBeGreaterThan(40);
    for (const selector of selectors) expect(selector).toMatch(/^\.bb-root \.bb-pay/);
  });
});
