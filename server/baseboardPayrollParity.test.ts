// Baseboard Payroll — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of the live Payroll Summary disappears from the new Payroll page, or if the
// page's data, figures or downloads drift from the old page's (same lookups, same helper functions).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE = read("client/src/pages/BaseboardPayroll.tsx");
const OLD = read("client/src/pages/PayrollSummaryExactLive.tsx");
const RULES = read("client/src/baseboard/payrollBoard.ts");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const PAYROLL_SECTION = PARITY.slice(PARITY.indexOf("## Payroll ("), PARITY.indexOf("## Invoices ("));

// Lines that must be word-for-word the same on both pages, so both run the same code.
const SAME = {
  summaryQuery: "trpc.leadflowJobs.getPayrollSummary.useQuery({ weekStart })",
  detailQuery: "trpc.leadflowJobs.getPayrollTeamDetail.useQuery(",
  detailEnabled: "{ enabled: detailOpen && selectedTeamId !== null },",
  summaryCsv: "triggerCsvDownload(buildSummaryCsv(rows, weekStart, data?.weekEnd ?? weekEnd), `leadflow-payroll-summary-${weekStart}-to-${data?.weekEnd ?? weekEnd}.csv`);",
  workbookFetch: "const teamDetails = await Promise.all(rows.map((row) => utils.leadflowJobs.getPayrollTeamDetail.fetch({ teamId: row.teamId, weekStart }))) as TeamDetailData[];",
  workbookRows: "rows: leadflowWorkbookRows(rows),",
  workbookDetails: "teamDetails: leadflowWorkbookDetails(teamDetails),",
  workbookToast: "toast.success(`${filename} downloaded with ${teamDetails.length} team tab${teamDetails.length === 1 ? \"\" : \"s\"}.`);",
  detailCsv: "buildTeamDetailCsv(detail.teamName, detail.weekStart, detail.weekEnd, detail.jobs, detail.totalFinalPay),",
  prevWeek: "function prevWeek() { setWeekStart(fmt(addDays(new Date(`${weekStart}T00:00:00`), -7))); }",
  nextWeek: "function nextWeek() { setWeekStart(fmt(addDays(new Date(`${weekStart}T00:00:00`), 7))); }",
  firstWeek: "useState(() => fmt(getPayWeekStart(new Date())))",
  keyboard: "if (event.key === \"Enter\" || event.key === \" \") {",
  escape: "const closeOnEscape = (event: KeyboardEvent) => event.key === \"Escape\" && setDetailOpen(false);",
  reconcile: "const reconciles = Boolean(detail) && Math.abs(calculatedFinalPay - team.finalPay) < 0.01;",
  backToTeamPay: "navigate(\"/admin/team-pay\")",
};

/** Each "Kept" or "Added" row of the Payroll section of PARITY.md and the code that proves it is there. */
const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["Back to Team Pay", [[PAGE, SAME.backToTeamPay], [OLD, SAME.backToTeamPay], [PAGE, "Team Pay</button>"]]],
  ["Previous and next pay week, with the week's dates", [[PAGE, SAME.prevWeek], [OLD, SAME.prevWeek], [PAGE, SAME.nextWeek], [OLD, SAME.nextWeek], [PAGE, SAME.firstWeek], [OLD, SAME.firstWeek], [PAGE, "aria-label=\"Previous pay week\""], [PAGE, "aria-label=\"Next pay week\""], [PAGE, "<b>{weekLabel}</b>"]]],
  ["Summary CSV download", [[PAGE, SAME.summaryCsv], [OLD, SAME.summaryCsv], [PAGE, "onClick={handleSummaryCsvDownload} disabled={rows.length === 0}"]]],
  ["Download workbook (summary plus one tab per team)", [[PAGE, SAME.workbookFetch], [OLD, SAME.workbookFetch], [PAGE, SAME.workbookRows], [PAGE, SAME.workbookDetails], [OLD, SAME.workbookDetails], [PAGE, SAME.workbookToast], [OLD, SAME.workbookToast], [PAGE, "const { downloadPayrollWorkbook } = await import(\"@/lib/payrollWorkbook\");"], [PAGE, "\"Building workbook…\""]]],
  ["LeadFlow-only payroll source line", [[PAGE, "LEADFLOW ONLY"], [OLD, "LEADFLOW ONLY"], [PAGE, "LeadFlow payroll source · Booking-assigned teams · Cleaner Portal pay percentages · final-payout ledger"], [PAGE, "data-payroll-source=\"leadflow\""]]],
  ["Totals: job amount, 13% ops cost, net amount, base pay, payroll adjustments, final payroll and job count", [[PAGE, "payrollStats(totals, rows.length).map((stat) => ("], [PAGE, "{rows.length > 0 && ("], [RULES, "label: \"Job amount\""], [RULES, "label: \"13% ops cost\""], [RULES, "label: \"Net amount\""], [RULES, "label: \"Base pay\""], [RULES, "label: \"Payroll adj.\""], [RULES, "label: \"Final payroll\""], [RULES, "LeadFlow job"]]],
  ["Team table: jobs, job amount, 13% ops, net amount, payout %, base pay, payroll adj., final pay, with a total row", [[PAGE, "<th>Team</th><th>Jobs</th><th>Job amount</th><th>13% ops</th><th>Net amount</th><th>Payout %</th><th>Base pay</th><th>Payroll adj.</th><th>Final pay</th>"], [PAGE, "<td>{row.payoutPct}%</td>"], [PAGE, "{signedMoney(row.manualAdj)}"], [PAGE, "<td><b>{money(row.finalPay)}</b></td>"], [PAGE, "<td>{money(shownTotals.final)}</td>"]]],
  ["Open a team's detail by click or keyboard (Enter or Space)", [[PAGE, "onClick={() => openTeamDetail(row.teamId)}"], [PAGE, "onKeyDown={(event) => onTeamRowKeyDown(event, row.teamId)}"], [PAGE, SAME.keyboard], [OLD, SAME.keyboard], [PAGE, "aria-label={`View ${row.teamName} LeadFlow payroll detail for ${weekLabel}`}"]]],
  ["Loading, error and empty states", [[PAGE, "Loading LeadFlow payroll data…"], [PAGE, "Failed to load LeadFlow payroll data."], [PAGE, "No payable LeadFlow bookings were found for this period."], [OLD, "No payable LeadFlow bookings were found for this period."]]],
  ["Total LeadFlow payout this period", [[PAGE, "Total LeadFlow payout this period <b>{money(totals.final)}</b>"], [OLD, "Total LeadFlow payout this period"]]],
  ["Team detail: each job's date, time, customer, service and every pay figure, with totals", [[PAGE, SAME.detailQuery], [OLD, SAME.detailQuery], [PAGE, SAME.detailEnabled], [OLD, SAME.detailEnabled], [PAGE, "<td><b>{job.jobDate}</b><small>{job.time}</small></td>"], [PAGE, "<td><b>{job.customer}</b><small>{job.service || job.status}</small></td>"], [PAGE, "<td>{money(calculatedFinalPay)}</td>"], [PAGE, "Loading LeadFlow payroll detail…"], [PAGE, "No payable LeadFlow bookings were found for this team in the selected pay week."]]],
  ["Team detail: check that the jobs add up to the summary row", [[PAGE, SAME.reconcile], [OLD, SAME.reconcile], [PAGE, "\"Matches LeadFlow Summary\" : \"Detail total needs review\""], [PAGE, "LeadFlow Summary row total"]]],
  ["Team detail: Detail CSV download", [[PAGE, SAME.detailCsv], [OLD, SAME.detailCsv], [PAGE, "{isDownloading ? \"Building CSV…\" : \"Detail CSV\"}"]]],
  ["Close the team detail (Back to summary, ✕, Escape or clicking outside)", [[PAGE, ">Back to summary</button>"], [PAGE, "aria-label=\"Close payroll detail\""], [PAGE, SAME.escape], [OLD, SAME.escape], [PAGE, "if (event.target === event.currentTarget) onClose();"]]],
  ["This week button", [[PAGE, "onClick={() => setWeekStart(thisWeek)}>This week</button>"]]],
  ["Search teams", [[PAGE, "filterPayrollTeams(rows, query)"], [PAGE, "placeholder=\"Search teams…\""], [RULES, "export function filterPayrollTeams"]]],
];

describe("Baseboard Payroll — no lost functions (PARITY.md)", () => {
  it("every Kept and Added function in the checklist is there", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const [source, snippet] of evidence) expect(source, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same functions", () => {
    const rows = [...PAYROLL_SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
  });

  it("uses the old page's own helper functions, so figures and downloads are identical", () => {
    for (const name of ["fmt", "getPayWeekStart", "addDays", "money", "signedMoney", "moneyTone", "triggerCsvDownload", "buildSummaryCsv", "buildTeamDetailCsv", "leadflowWorkbookRows", "leadflowWorkbookDetails"]) {
      expect(OLD, name).toContain(`export function ${name}(`);
    }
    expect(PAGE).toContain("} from \"@/pages/PayrollSummaryExactLive\";");
    expect(PAGE).not.toMatch(/function (buildSummaryCsv|buildTeamDetailCsv|money|fmt|getPayWeekStart)\(/);
  });

  it("only reads data: no payroll writes on the new page", () => {
    expect(PAGE).not.toMatch(/useMutation|\.mutate\(|trpc\.teamPay\./);
    expect([...PAGE.matchAll(/trpc\.([a-zA-Z]+)\.([a-zA-Z]+)\.use/g)].map((m) => `${m[1]}.${m[2]}`).sort())
      .toEqual(["leadflowJobs.getPayrollSummary", "leadflowJobs.getPayrollTeamDetail"]);
  });
});
