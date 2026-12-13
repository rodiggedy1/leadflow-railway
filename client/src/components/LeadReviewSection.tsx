/**
 * Settings → General: "Lead review" (owner-requested 2026-12-13). Runs the read-only review of the newest leads (where each
 * stopped, response times, booking links) and shows the result; "Copy report" / "Download" give the full text with the
 * conversations. Admins only. Nothing is saved, changed or sent.
 */
import { useState } from "react";
import { Copy, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import "./schedule-risk-check.css";
import "./lead-review.css";

const LIMITS = [30, 60, 90] as const;
const QUIET = new Set(["never_replied", "quiet_after_link", "quiet_after_price", "quiet_after_chat"]);
const SHORT_OUTCOME: Record<string, string> = {
  booked: "Booked", opted_out: "Opted out", lost: "Lost", waiting_on_us: "Waiting on us", no_contact: "Not contacted",
  never_replied: "Never replied", quiet_after_link: "Quiet after link", quiet_after_price: "Quiet after price", quiet_after_chat: "Quiet in chat",
};
const day = (ms: number) => new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const minutes = (value: number | null) => value == null ? "never" : value < 120 ? `${value} min` : value < 2880 ? `${Math.round(value / 60)}h` : `${Math.round(value / 1440)}d`;
const hours = (value: number | null) => value == null ? "—" : value < 48 ? `${value}h` : `${Math.round(value / 24)}d`;

export default function LeadReviewSection() {
  const run = trpc.leadBoard.review.useMutation();
  const [limit, setLimit] = useState<number>(30);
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
      toast.error("Couldn't copy. Use Download instead.");
    }
  };
  const download = () => {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([report.text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `lead-review-${new Date(report.generatedAtMs).toISOString().slice(0, 10)}.txt`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <section className="settings-card srk lrv" aria-label="Lead review"><header><div><span>Leads</span><h2>Lead review</h2>
    <p>Looks at the newest leads to see where each one stopped: booked, waiting on us, never replied, or went quiet after the price or the booking link. Reads only: nothing is saved, changed or sent.</p></div></header>
    <div className="settings-live-fields">
      <article className="settings-live-field"><div><b>Run the review</b><p>{report ? `Last run just now (${Math.round(report.tookMs / 100) / 10}s), ${report.leads} leads.` : "Not run yet on this page."}</p></div>
        <div className="srk-actions">
          <button type="button" className="settings-quiet" disabled={run.isPending} onClick={() => run.mutate({ limit })}>{run.isPending ? <Loader2 size={14} className="animate-spin" /> : null}{run.isPending ? "Reviewing…" : report ? "Run again" : "Run lead review"}</button>
          <select aria-label="How many leads" className="lrv-limit" value={limit} disabled={run.isPending} onChange={event => setLimit(Number(event.target.value))}>
            {LIMITS.map(value => <option key={value} value={value}>Last {value} leads</option>)}
          </select>
          {report && <button type="button" className="settings-quiet" onClick={() => void copy()}><Copy size={13} />{copied ? "Copied" : "Copy report"}</button>}
          {report && <button type="button" className="settings-quiet" onClick={download}><Download size={13} />Download</button>}
        </div></article>
      {run.error && <div className="settings-live-empty" role="alert">{run.error.data?.code === "FORBIDDEN" ? "Only admin staff can run this review." : run.error.message}</div>}
      {report && <div className="srk-body">
        <div className="srk-stats">
          <div><b>{report.leads}</b><small>leads reviewed</small></div>
          <div><b>{report.outcomes.find(o => o.outcome === "booked")?.count ?? 0}</b><small>booked</small></div>
          <div><b>{minutes(report.medianFirstContactMin == null ? null : Math.round(report.medianFirstContactMin))}</b><small>first contact (median)</small></div>
          <div><b>{report.linksSent}</b><small>got a booking link · {report.repliedAfterLink} answered after it</small></div>
        </div>
        <h3>Where they stopped</h3>
        <div className="srk-table lrv-two" role="table" aria-label="Where they stopped">
          {report.outcomes.map(item => <div key={item.outcome} className="srk-row" role="row"><span role="cell">{item.label}</span><span role="cell"><b>{item.count}</b></span></div>)}
        </div>
        {report.quietAfterLinkByAge.some(bucket => bucket.count > 0) && <>
          <h3>Quiet after the booking link, for how long</h3>
          <div className="srk-table lrv-two" role="table" aria-label="Quiet after the booking link">
            {report.quietAfterLinkByAge.map(bucket => <div key={bucket.label} className="srk-row" role="row"><span role="cell">{bucket.label}</span><span role="cell"><b>{bucket.count}</b></span></div>)}
          </div></>}
        <h3>By source</h3>
        <div className="srk-table lrv-sources" role="table" aria-label="By source">
          <div className="srk-row srk-head" role="row"><span role="columnheader">Source</span><span role="columnheader">Leads</span><span role="columnheader">Replied</span><span role="columnheader">Booked</span></div>
          {report.sources.map(source => <div key={source.source} className="srk-row" role="row"><span role="cell">{source.source}</span><span role="cell">{source.leads}</span><span role="cell">{source.replied}</span><span role="cell">{source.booked}</span></div>)}
        </div>
        <h3>Each lead</h3>
        <div className="srk-table lrv-leads" role="table" aria-label="Each lead">
          <div className="srk-row srk-head" role="row"><span role="columnheader">Lead</span><span role="columnheader">Where it stopped</span><span role="columnheader">First contact</span><span role="columnheader">Replies</span><span role="columnheader">Link</span><span role="columnheader">Quiet</span></div>
          {report.rows.map(row => <div key={row.key} className="srk-row" role="row">
            <span role="cell">{row.firstName}{row.returning ? " ↺" : ""}<small>{row.source} · {day(row.receivedAtMs)}</small></span>
            <span role="cell" className={`lrv-outcome is-${row.outcome}`}>{SHORT_OUTCOME[row.outcome] ?? row.outcome}</span>
            <span role="cell">{minutes(row.firstContactMin)}</span>
            <span role="cell">{row.replies}{row.talked ? " + call" : ""}</span>
            <span role="cell">{row.linkSentAtMs == null ? "—" : row.repliedAfterLink ? "answered" : `no reply${row.chasesAfterLink ? ` · ${row.chasesAfterLink} chase` : ""}`}</span>
            <span role="cell">{QUIET.has(row.outcome) ? hours(row.quietHours) : "—"}</span>
          </div>)}
        </div>
        <details className="srk-text"><summary>Full report text (with conversations)</summary><pre>{report.text}</pre></details>
      </div>}
    </div>
  </section>;
}
