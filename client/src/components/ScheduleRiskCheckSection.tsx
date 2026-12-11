/**
 * Settings → General: "Schedule risk check" (owner-approved 2026-12-11, step 2 part A). Runs the read-only history check
 * of the cancellation-risk signals and shows the result; "Copy report" copies the plain-text version. Admins only.
 * Nothing is saved, changed or sent.
 */
import { useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import "./schedule-risk-check.css";

const pct = (value: number | null) => value == null ? "—" : `${(value * 100).toFixed(1)}%`;

export default function ScheduleRiskCheckSection() {
  const run = trpc.leadflowSchedule.riskCheck.useMutation();
  const [copied, setCopied] = useState(false);
  const report = run.data;
  const copy = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.text);
      setCopied(true);
      toast.success("Report copied");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy. Select the report text below and copy it instead.");
    }
  };

  return <section className="settings-card srk" aria-label="Schedule risk check"><header><div><span>Scheduling</span><h2>Schedule risk check</h2>
    <p>Looks back over the last 12 months to see which warning signs came before regular customers left. Reads only: nothing is saved, changed or sent. Takes up to a minute.</p></div></header>
    <div className="settings-live-fields">
      <article className="settings-live-field"><div><b>Run the check</b><p>{report ? `Last run just now (${Math.round(report.tookMs / 100) / 10}s).` : "Not run yet on this page."}</p></div>
        <div className="srk-actions">
          <button type="button" className="settings-quiet" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 size={14} className="animate-spin" /> : null}{run.isPending ? "Checking…" : report ? "Run again" : "Run risk check"}</button>
          {report && <button type="button" className="settings-quiet" onClick={() => void copy()}><Copy size={13} />{copied ? "Copied" : "Copy report"}</button>}
        </div></article>
      {run.error && <div className="settings-live-empty" role="alert">{run.error.data?.code === "FORBIDDEN" ? "Only admin staff can run this check." : run.error.message}</div>}
      {report && <div className="srk-body">
        <div className="srk-stats">
          <div><b>{report.customers}</b><small>regular customers checked</small></div>
          <div><b>{pct(report.baseRate)}</b><small>normally leave within 90 days</small></div>
          <div><b>{pct(report.caught.customersWhoLeft - report.caught.noSnapshotBefore ? report.caught.flagged / (report.caught.customersWhoLeft - report.caught.noSnapshotBefore) : null)}</b><small>of those who left were flagged first</small></div>
          <div><b>{report.caught.medianDaysAhead == null ? "—" : `${(report.caught.medianDaysAhead / 7).toFixed(1)} wks`}</b><small>warning ahead (median)</small></div>
        </div>
        <h3>Warning signs</h3>
        <div className="srk-table" role="table" aria-label="Warning signs">
          <div className="srk-row srk-head" role="row"><span role="columnheader">Sign</span><span role="columnheader">Left, with it</span><span role="columnheader">Left, without</span><span role="columnheader">Times as often</span></div>
          {report.signals.map(signal => <div key={signal.key} className="srk-row" role="row">
            <span role="cell">{signal.label}<small>{signal.withCount} snapshots · tested from {signal.testedFrom ?? "no data"}</small></span>
            <span role="cell">{pct(signal.withRate)}</span><span role="cell">{pct(signal.withoutRate)}</span>
            <span role="cell" className={signal.onlyWithSign || (signal.ratio != null && signal.ratio >= 2) ? "is-strong" : ""}>{signal.onlyWithSign ? "only these left" : signal.ratio == null ? "not enough data" : `${signal.ratio.toFixed(1)}×`}</span>
          </div>)}
        </div>
        <h3>Combined score (draft)</h3>
        <div className="srk-tiers">{report.tiers.map(tier => <div key={tier.tier} className={`srk-tier is-${tier.tier}`}><b>{tier.tier === "red" ? "Red" : tier.tier === "amber" ? "Amber" : "Green"}</b><span>{pct(tier.rate)} left</span><small>{tier.left} of {tier.count}</small></div>)}</div>
        <h3>History available</h3>
        <ul className="srk-coverage">{report.coverage.map(item => <li key={item.key}><span>{item.label}</span><small>{item.rows ? `${item.rows.toLocaleString()} from ${item.from}` : "none"}</small></li>)}</ul>
        {report.monthly.length > 0 && <details className="srk-text srk-monthly"><summary>Cleanings per month, by record</summary>
          <div className="srk-table" role="table" aria-label="Cleanings per month">
            <div className="srk-row srk-head" role="row"><span role="columnheader">Month</span><span role="columnheader">Completed Jobs</span><span role="columnheader">Team app</span><span role="columnheader">Schedule</span><span role="columnheader">Counted</span></div>
            {report.monthly.map(row => <div key={row.month} className="srk-row" role="row"><span role="cell">{row.month}</span><span role="cell">{row.completedJobs}</span><span role="cell">{row.teamApp}</span><span role="cell">{row.schedule}</span><span role="cell"><b>{row.combined}</b></span></div>)}
          </div></details>}
        <details className="srk-text"><summary>Full report text</summary><pre>{report.text}</pre></details>
      </div>}
    </div>
  </section>;
}
