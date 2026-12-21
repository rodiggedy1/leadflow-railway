// Baseboard Payroll (owner, 2026-12-17): the prototype's Payroll page (Baseboard v33.2 .prpage) with every function of
// the live Payroll Summary (/admin/payroll-summary-live, PayrollSummaryExactLive.tsx). The figures come from the same two
// read-only lookups (leadflowJobs.getPayrollSummary and getPayrollTeamDetail), and the week maths, money format, CSV
// files and workbook are the old page's own functions. Only the layout and colours change; nothing here writes data.
// The prototype's Approve / Record payment / adjustment buttons were demo-only and are not built (see PARITY.md).
// The checklist is in docs/claude/baseboard/PARITY.md; server/baseboardPayrollParity.test.ts fails if a function goes
// missing. The old page is unchanged.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, Download, FileSpreadsheet, Loader2, Search, X } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import {
  filterPayrollTeams, payrollCountLabel, payrollInitials, payrollStats, payrollTotals, payrollWeekLabel,
} from "@/baseboard/payrollBoard";
import {
  addDays, buildSummaryCsv, buildTeamDetailCsv, fmt, getPayWeekStart, leadflowWorkbookDetails, leadflowWorkbookRows, money,
  moneyTone, signedMoney, triggerCsvDownload, type SummaryRow, type TeamDetailData,
} from "@/pages/PayrollSummaryExactLive";
import "@/baseboard/baseboard-payroll.css";

function PayrollDetailDialog({ team, weekLabel, detail, isLoading, onClose, onDownload, isDownloading }: {
  team: SummaryRow | null;
  weekLabel: string;
  detail: TeamDetailData | undefined;
  isLoading: boolean;
  onClose: () => void;
  onDownload: () => void;
  isDownloading: boolean;
}) {
  if (!team) return null;
  const jobs = detail?.jobs ?? [];
  const calculatedFinalPay = jobs.reduce((sum, job) => sum + job.finalPay, 0);
  const reconciles = Boolean(detail) && Math.abs(calculatedFinalPay - team.finalPay) < 0.01;

  return (
    <div className="bb-pay-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="bb-pay-dialog" role="dialog" aria-modal="true" aria-labelledby="bb-pay-dialog-title">
        <header className="bb-pay-dialog-head">
          <div className="bb-pay-team">
            <span className="bb-pay-avatar">{payrollInitials(team.teamName)}</span>
            <div>
              <h2 id="bb-pay-dialog-title">{team.teamName}</h2>
              <p>{weekLabel} · {team.jobs} LeadFlow job{team.jobs === 1 ? "" : "s"} · {team.payoutPct}% payout rate</p>
            </div>
          </div>
          <button type="button" className="bb-pay-close" onClick={onClose} aria-label="Close payroll detail"><X size={16} /></button>
        </header>
        <div className="bb-pay-dialog-body">
          <div className="bb-pay-lines">
            <div className="bb-pay-line"><span>Job amount</span><b>{money(team.jobRevenue)}</b></div>
            <div className="bb-pay-line"><span>13% ops cost</span><b className="bb-pay-negative">−{money(team.operationalCost)}</b></div>
            <div className="bb-pay-line"><span>Net amount</span><b>{money(team.netJobAmount)}</b></div>
            <div className="bb-pay-line"><span>Base pay</span><b>{money(team.basePay)}</b></div>
            <div className="bb-pay-line"><span>Payroll adj.</span><b className={`bb-pay-${moneyTone(team.manualAdj).replace("psr-", "")}`}>{signedMoney(team.manualAdj)}</b></div>
            <div className="bb-pay-line is-total"><span>LeadFlow Summary row total</span><b>{money(team.finalPay)}</b></div>
          </div>
          {isLoading ? <div className="bb-pay-state"><Loader2 size={16} className="animate-spin" />Loading LeadFlow payroll detail…</div>
            : !detail ? <div className="bb-pay-state">No LeadFlow payroll detail was returned for this period.</div>
            : jobs.length === 0 ? <div className="bb-pay-state">No payable LeadFlow bookings were found for this team in the selected pay week.</div>
            : <>
              <div className={`bb-pay-notice ${reconciles ? "" : "is-warning"}`}>
                <CheckCircle2 size={16} />
                <div><strong>{reconciles ? "Matches LeadFlow Summary" : "Detail total needs review"}</strong><span>{reconciles ? "This booking-level detail matches the LeadFlow summary row." : "The booking detail differs from the LeadFlow summary row."}</span></div>
              </div>
              <div className="bb-pay-tablewrap">
                <table className="bb-pay-table bb-pay-detail">
                  <thead><tr><th>Date / time</th><th>Customer</th><th>Job amount</th><th>13% ops</th><th>Net amount</th><th>Pay rate</th><th>Base pay</th><th>Payroll adj.</th><th>Final pay</th></tr></thead>
                  <tbody>{jobs.map((job) => (
                    <tr key={job.id}>
                      <td><b>{job.jobDate}</b><small>{job.time}</small></td>
                      <td><b>{job.customer}</b><small>{job.service || job.status}</small></td>
                      <td>{money(job.jobRevenue)}</td>
                      <td className="bb-pay-negative">−{money(job.operationalCost)}</td>
                      <td>{money(job.netJobAmount)}</td>
                      <td>{job.payoutPct}%</td>
                      <td>{money(job.basePay)}</td>
                      <td className={`bb-pay-${moneyTone(job.manualAdj).replace("psr-", "")}`}>{signedMoney(job.manualAdj)}</td>
                      <td><b>{money(job.finalPay)}</b></td>
                    </tr>
                  ))}</tbody>
                  <tfoot><tr>
                    <td colSpan={2}>Total</td>
                    <td>{money(jobs.reduce((sum, job) => sum + job.jobRevenue, 0))}</td>
                    <td className="bb-pay-negative">−{money(jobs.reduce((sum, job) => sum + job.operationalCost, 0))}</td>
                    <td>{money(jobs.reduce((sum, job) => sum + job.netJobAmount, 0))}</td>
                    <td>—</td>
                    <td>{money(jobs.reduce((sum, job) => sum + job.basePay, 0))}</td>
                    <td className={`bb-pay-${moneyTone(jobs.reduce((sum, job) => sum + job.manualAdj, 0)).replace("psr-", "")}`}>{signedMoney(jobs.reduce((sum, job) => sum + job.manualAdj, 0))}</td>
                    <td>{money(calculatedFinalPay)}</td>
                  </tr></tfoot>
                </table>
              </div>
            </>}
        </div>
        <footer className="bb-pay-dialog-foot">
          <button type="button" className="bb-pay-button" onClick={onClose}>Back to summary</button>
          <button type="button" className="bb-pay-primary" onClick={onDownload} disabled={isDownloading || !detail}><Download size={14} />{isDownloading ? "Building CSV…" : "Detail CSV"}</button>
        </footer>
      </section>
    </div>
  );
}

function BaseboardPayrollView() {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  const [weekStart, setWeekStart] = useState(() => fmt(getPayWeekStart(new Date())));
  const [selectedTeamId, setSelectedTeamId] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [isWorkbookDownloading, setIsWorkbookDownloading] = useState(false);
  const [isDetailDownloading, setIsDetailDownloading] = useState(false);
  const [query, setQuery] = useState("");

  const weekEnd = useMemo(() => fmt(addDays(new Date(`${weekStart}T00:00:00`), 6)), [weekStart]);
  const weekLabel = useMemo(() => payrollWeekLabel(weekStart, weekEnd), [weekStart, weekEnd]);
  const thisWeek = fmt(getPayWeekStart(new Date()));

  const { data, isLoading, error } = trpc.leadflowJobs.getPayrollSummary.useQuery({ weekStart });
  const detailQuery = trpc.leadflowJobs.getPayrollTeamDetail.useQuery(
    { weekStart, teamId: selectedTeamId ?? 0 },
    { enabled: detailOpen && selectedTeamId !== null },
  );

  const rows = (data?.rows ?? []) as SummaryRow[];
  const shown = useMemo(() => filterPayrollTeams(rows, query), [rows, query]);
  const selectedTeam = rows.find((row) => row.teamId === selectedTeamId) ?? null;
  const detail = detailQuery.data as TeamDetailData | undefined;
  const totals = useMemo(() => payrollTotals(rows), [rows]);
  const shownTotals = useMemo(() => payrollTotals(shown), [shown]);

  useEffect(() => {
    if (!detailOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && setDetailOpen(false);
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [detailOpen]);

  const handleSummaryCsvDownload = useCallback(() => {
    if (rows.length === 0) return;
    triggerCsvDownload(buildSummaryCsv(rows, weekStart, data?.weekEnd ?? weekEnd), `leadflow-payroll-summary-${weekStart}-to-${data?.weekEnd ?? weekEnd}.csv`);
  }, [data?.weekEnd, rows, weekEnd, weekStart]);

  const handleWorkbookDownload = useCallback(async () => {
    if (rows.length === 0 || isWorkbookDownloading) return;
    setIsWorkbookDownloading(true);
    try {
      const teamDetails = await Promise.all(rows.map((row) => utils.leadflowJobs.getPayrollTeamDetail.fetch({ teamId: row.teamId, weekStart }))) as TeamDetailData[];
      const { downloadPayrollWorkbook } = await import("@/lib/payrollWorkbook");
      const filename = await downloadPayrollWorkbook({
        rows: leadflowWorkbookRows(rows),
        teamDetails: leadflowWorkbookDetails(teamDetails),
        weekStart,
        weekEnd: data?.weekEnd ?? weekEnd,
      });
      toast.success(`${filename} downloaded with ${teamDetails.length} team tab${teamDetails.length === 1 ? "" : "s"}.`);
    } catch (downloadError) {
      console.error("[LeadFlow Payroll Workbook] Download failed", downloadError);
      toast.error(downloadError instanceof Error ? downloadError.message : "LeadFlow payroll workbook download failed.");
    } finally {
      setIsWorkbookDownloading(false);
    }
  }, [data?.weekEnd, isWorkbookDownloading, rows, utils.leadflowJobs.getPayrollTeamDetail, weekEnd, weekStart]);

  const handleDetailCsvDownload = useCallback(async () => {
    if (!selectedTeam || !detail || isDetailDownloading) return;
    setIsDetailDownloading(true);
    try {
      triggerCsvDownload(
        buildTeamDetailCsv(detail.teamName, detail.weekStart, detail.weekEnd, detail.jobs, detail.totalFinalPay),
        `leadflow-payroll-${detail.teamName.replace(/[^a-z0-9]/gi, "-").toLowerCase()}-${detail.weekStart}-to-${detail.weekEnd}.csv`,
      );
    } finally {
      setIsDetailDownloading(false);
    }
  }, [detail, isDetailDownloading, selectedTeam]);

  function openTeamDetail(teamId: number) {
    setSelectedTeamId(teamId);
    setDetailOpen(true);
  }

  function onTeamRowKeyDown(event: React.KeyboardEvent<HTMLTableRowElement>, teamId: number) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openTeamDetail(teamId);
    }
  }

  function prevWeek() { setWeekStart(fmt(addDays(new Date(`${weekStart}T00:00:00`), -7))); }
  function nextWeek() { setWeekStart(fmt(addDays(new Date(`${weekStart}T00:00:00`), 7))); }

  return (
    <div className="bb-pay" data-payroll-source="leadflow">
      <header className="bb-pay-head">
        <div>
          <h1>Payroll</h1>
          <p>Review team earnings for each weekly pay period. Booking-assigned teams · LeadFlow only.</p>
        </div>
        <div className="bb-pay-actions">
          <button type="button" className="bb-pay-button" onClick={() => navigate("/admin/team-pay")}><ArrowLeft size={14} />Team Pay</button>
          <button type="button" className="bb-pay-button" onClick={handleSummaryCsvDownload} disabled={rows.length === 0}><Download size={14} />Summary CSV</button>
          <button type="button" className="bb-pay-primary" onClick={handleWorkbookDownload} disabled={rows.length === 0 || isWorkbookDownloading}>{isWorkbookDownloading ? <Loader2 size={14} className="animate-spin" /> : <FileSpreadsheet size={14} />}{isWorkbookDownloading ? "Building workbook…" : "Download workbook"}</button>
        </div>
      </header>

      <div className="bb-pay-period">
        <span className="bb-pay-week">
          <button type="button" className="bb-pay-step" onClick={prevWeek} aria-label="Previous pay week"><ChevronLeft size={16} /></button>
          <b>{weekLabel}</b>
          <button type="button" className="bb-pay-step" onClick={nextWeek} aria-label="Next pay week"><ChevronRight size={16} /></button>
        </span>
        <button type="button" className="bb-pay-button" disabled={weekStart === thisWeek} onClick={() => setWeekStart(thisWeek)}>This week</button>
        <span>Weekly pay period, Sunday to Saturday</span>
      </div>

      {rows.length > 0 && (
        <section className="bb-pay-stats" aria-label="LeadFlow payroll summary metrics">
          {payrollStats(totals, rows.length).map((stat) => (
            <article key={stat.key}>
              <small>{stat.label}</small>
              <strong className={`tone-${stat.tone}`}>{stat.tone === "negative" ? "−" : ""}{money(stat.value)}</strong>
              <span>{stat.note}</span>
            </article>
          ))}
        </section>
      )}

      <div className="bb-pay-tools">
        <span className="bb-pay-hint">Click a team to see its job-by-job LeadFlow payroll.</span>
        <label className="bb-pay-search">
          <Search size={14} />
          <input type="search" placeholder="Search teams…" aria-label="Search teams" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>

      <section className="bb-pay-tablewrap" aria-label="LeadFlow Payroll Summary table">
        {isLoading ? <BbLoadingRows label="Loading LeadFlow payroll data…" />
          : error ? <div className="bb-pay-state is-error">Failed to load LeadFlow payroll data.</div>
          : rows.length === 0 ? <div className="bb-pay-state">No payable LeadFlow bookings were found for this period.</div>
          : (
            <table className="bb-pay-table">
              <thead><tr><th>Team</th><th>Jobs</th><th>Job amount</th><th>13% ops</th><th>Net amount</th><th>Payout %</th><th>Base pay</th><th>Payroll adj.</th><th>Final pay</th><th aria-hidden="true" /></tr></thead>
              <tbody>
                {shown.map((row) => (
                  <tr
                    key={row.teamId}
                    className={selectedTeamId === row.teamId ? "is-selected" : ""}
                    tabIndex={0}
                    role="button"
                    aria-label={`View ${row.teamName} LeadFlow payroll detail for ${weekLabel}`}
                    onClick={() => openTeamDetail(row.teamId)}
                    onKeyDown={(event) => onTeamRowKeyDown(event, row.teamId)}
                  >
                    <td><div className="bb-pay-team"><span className="bb-pay-avatar">{payrollInitials(row.teamName)}</span><b>{row.teamName}</b></div></td>
                    <td>{row.jobs}</td>
                    <td>{money(row.jobRevenue)}</td>
                    <td className="bb-pay-negative">−{money(row.operationalCost)}</td>
                    <td>{money(row.netJobAmount)}</td>
                    <td>{row.payoutPct}%</td>
                    <td>{money(row.basePay)}</td>
                    <td className={`bb-pay-${moneyTone(row.manualAdj).replace("psr-", "")}`}>{signedMoney(row.manualAdj)}</td>
                    <td><b>{money(row.finalPay)}</b></td>
                    <td className="bb-pay-chevron">›</td>
                  </tr>
                ))}
                {shown.length === 0 && <tr className="bb-pay-none"><td colSpan={10}>No team matches “{query.trim()}”.</td></tr>}
              </tbody>
              <tfoot><tr>
                <td>Total{shown.length !== rows.length ? ` · ${payrollCountLabel(shown.length, rows.length)}` : ""}</td>
                <td>{shownTotals.jobs}</td>
                <td>{money(shownTotals.revenue)}</td>
                <td className="bb-pay-negative">−{money(shownTotals.operations)}</td>
                <td>{money(shownTotals.net)}</td>
                <td>—</td>
                <td>{money(shownTotals.base)}</td>
                <td className={`bb-pay-${moneyTone(shownTotals.manual).replace("psr-", "")}`}>{signedMoney(shownTotals.manual)}</td>
                <td>{money(shownTotals.final)}</td>
                <td />
              </tr></tfoot>
            </table>
          )}
      </section>

      <footer className="bb-pay-foot">
        <span><span className="bb-pay-badge">LEADFLOW ONLY</span>LeadFlow payroll source · Booking-assigned teams · Cleaner Portal pay percentages · final-payout ledger</span>
        {rows.length > 0 && <span className="bb-pay-total">Total LeadFlow payout this period <b>{money(totals.final)}</b><small>{payrollCountLabel(shown.length, rows.length)} shown</small></span>}
      </footer>

      {detailOpen && <PayrollDetailDialog team={selectedTeam} weekLabel={weekLabel} detail={detail} isLoading={detailQuery.isLoading || detailQuery.isFetching} onClose={() => setDetailOpen(false)} onDownload={handleDetailCsvDownload} isDownloading={isDetailDownloading} />}
    </div>
  );
}

export default function BaseboardPayroll() {
  return <BbShell active="payroll"><BaseboardPayrollView /></BbShell>;
}
