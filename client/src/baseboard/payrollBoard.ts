// Baseboard Payroll (owner, 2026-12-17): plain rules for the Payroll page at /admin/payroll-board, kept out of the .tsx
// file so the offline tests can check them. The figures are the live Payroll Summary's (leadflowJobs.getPayrollSummary);
// nothing here calculates pay, it only adds up, filters and labels the rows the server returns.

export type PayrollBoardRow = {
  teamId: number;
  teamName: string;
  jobs: number;
  jobRevenue: number;
  operationalCost: number;
  netJobAmount: number;
  basePay: number;
  manualAdj: number;
  payoutPct: number;
  finalPay: number;
};

export type PayrollTotals = { revenue: number; operations: number; net: number; base: number; manual: number; final: number; jobs: number };

/** The same sums as the old page's totals (PayrollSummaryExactLive.tsx). */
export function payrollTotals(rows: PayrollBoardRow[]): PayrollTotals {
  return {
    revenue: rows.reduce((sum, row) => sum + row.jobRevenue, 0),
    operations: rows.reduce((sum, row) => sum + row.operationalCost, 0),
    net: rows.reduce((sum, row) => sum + row.netJobAmount, 0),
    base: rows.reduce((sum, row) => sum + row.basePay, 0),
    manual: rows.reduce((sum, row) => sum + row.manualAdj, 0),
    final: rows.reduce((sum, row) => sum + row.finalPay, 0),
    jobs: rows.reduce((sum, row) => sum + row.jobs, 0),
  };
}

/** Team search (prototype "Search teams…"): matches any part of the team name, ignoring case. */
export function filterPayrollTeams<T extends { teamName: string }>(rows: T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  return needle ? rows.filter((row) => row.teamName.toLowerCase().includes(needle)) : rows;
}

/** Two letters for the team's round badge, as on the old page. */
export function payrollInitials(teamName: string): string {
  return teamName.split(/\s+/).map((part) => part[0] ?? "").join("").slice(0, 2);
}

/** "Dec 13 – Dec 19, 2026", the old page's week label. */
export function payrollWeekLabel(weekStart: string, weekEnd: string): string {
  const start = new Date(`${weekStart}T00:00:00`);
  const end = new Date(`${weekEnd}T00:00:00`);
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  return `${start.toLocaleDateString("en-US", options)} – ${end.toLocaleDateString("en-US", options)}, ${end.getFullYear()}`;
}

export type PayrollStat = { key: string; label: string; value: number; tone: "default" | "negative" | "positive"; note: string };

/** The six totals of the old page, as the prototype's number cards. Final payroll comes first (prototype "Total payroll"). */
export function payrollStats(totals: PayrollTotals, teamCount: number): PayrollStat[] {
  const period = "LeadFlow period total";
  return [
    { key: "final", label: "Final payroll", value: totals.final, tone: "positive", note: `${teamCount} team${teamCount === 1 ? "" : "s"} · ${totals.jobs} LeadFlow job${totals.jobs === 1 ? "" : "s"}` },
    { key: "revenue", label: "Job amount", value: totals.revenue, tone: "default", note: period },
    { key: "operations", label: "13% ops cost", value: totals.operations, tone: "negative", note: period },
    { key: "net", label: "Net amount", value: totals.net, tone: "default", note: period },
    { key: "base", label: "Base pay", value: totals.base, tone: "default", note: period },
    { key: "manual", label: "Payroll adj.", value: totals.manual, tone: totals.manual < 0 ? "negative" : "positive", note: period },
  ];
}

/** Line under the table: "6 teams" or "2 of 6 teams" while searching. */
export function payrollCountLabel(shown: number, total: number): string {
  const noun = (count: number) => `${count} team${count === 1 ? "" : "s"}`;
  return shown === total ? noun(total) : `${shown} of ${noun(total)}`;
}
