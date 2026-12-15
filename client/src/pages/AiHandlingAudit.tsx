// AI Handling Audit (owner-approved 2026-12-05): admin staff only, read-only. What LeadFlow AI finished on its own, what
// needed staff and why. Nothing on this page changes anything.
import React, { useState } from "react";
import { trpc } from "@/lib/trpc";
import { easternDateIso } from "@shared/easternTime";
import AiImprovementReviewSection from "@/components/AiImprovementReviewSection";

const box: React.CSSProperties = { background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, padding: 16 };
const muted: React.CSSProperties = { color: "#6b7280", fontSize: 13 };

function Stat({ label, value }: { label: string; value: string }) {
  return <div style={{ ...box, flex: "1 1 160px" }}><div style={muted}>{label}</div><div style={{ fontSize: 26, fontWeight: 700, marginTop: 4 }}>{value}</div></div>;
}
function Counts({ title, note, rows }: { title: string; note: string; rows: Array<{ label: string; count: number }> }) {
  return (
    <section style={{ ...box, flex: "1 1 340px", minWidth: 0 }}>
      <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>{title}</h2>
      <p style={{ ...muted, margin: "4px 0 10px" }}>{note}</p>
      {rows.length === 0 ? <p style={muted}>None.</p> : (
        <ol style={{ margin: 0, paddingLeft: 0, listStyle: "none" }}>
          {rows.slice(0, 30).map(row => (
            <li key={row.label} style={{ display: "flex", gap: 12, justifyContent: "space-between", padding: "6px 0", borderTop: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ overflowWrap: "anywhere" }}>{row.label}</span><strong>{row.count}</strong>
            </li>))}
        </ol>)}
      {rows.length > 30 && <p style={muted}>…and {rows.length - 30} more (all of them are in the CSV rows).</p>}
    </section>
  );
}

export default function AiHandlingAudit() {
  const [from, setFrom] = useState(() => easternDateIso(new Date(), -29));
  const [to, setTo] = useState(() => easternDateIso(new Date()));
  const [excludeComplaints, setExcludeComplaints] = useState(true);
  const [excludePayment, setExcludePayment] = useState(true);
  const [onlyStaff, setOnlyStaff] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const input = { from, to, excludeComplaints, excludePayment };
  const valid = from <= to;
  const report = trpc.aiActions.aiHandlingAudit.report.useQuery(input, { enabled: valid, refetchOnWindowFocus: false });
  const utils = trpc.useUtils();
  const data = report.data;
  const shown = data ? data.rows.filter(row => !onlyStaff || !row.handledByAi) : [];

  async function download() {
    setDownloading(true); setDownloadError(null);
    try {
      const file = await utils.aiActions.aiHandlingAudit.csv.fetch(input);
      const url = URL.createObjectURL(new Blob([file.csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url; a.download = file.filename; a.click(); URL.revokeObjectURL(url);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "The CSV could not be made.");
    } finally { setDownloading(false); }
  }

  return (
    <main style={{ padding: "20px 16px", maxWidth: 1200, margin: "0 auto", color: "#111827", background: "#f3f4f6", borderRadius: 12, minHeight: "100%", boxSizing: "border-box" }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>AI Handling Audit</h1>
      <p style={{ ...muted, margin: "4px 0 16px" }}>
        Each customer request Instinct turned into a task (texts, emails, Madison's calls, staff calls), and whether LeadFlow AI finished it on its own.
        Questions Instinct answered fully in its reply never become tasks, so they are not counted here. Read-only: nothing on this page changes anything.
      </p>

      <section style={{ ...box, display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-end", marginBottom: 16 }}>
        <label style={{ display: "grid", gap: 4, fontSize: 13 }}>From<input type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} style={{ border: "1px solid #d1d5db", borderRadius: 6, padding: "6px 8px" }} /></label>
        <label style={{ display: "grid", gap: 4, fontSize: 13 }}>To<input type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} style={{ border: "1px solid #d1d5db", borderRadius: 6, padding: "6px 8px" }} /></label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 14 }}><input type="checkbox" checked={excludeComplaints} onChange={e => setExcludeComplaints(e.target.checked)} />Exclude complaints</label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 14 }}><input type="checkbox" checked={excludePayment} onChange={e => setExcludePayment(e.target.checked)} />Exclude payment issues</label>
        <button type="button" onClick={download} disabled={!data || downloading} style={{ marginLeft: "auto", background: "#111827", color: "#fff", border: 0, borderRadius: 8, padding: "8px 14px", fontWeight: 600, cursor: "pointer", opacity: !data || downloading ? 0.6 : 1 }}>
          {downloading ? "Preparing…" : "Download CSV"}
        </button>
        <p style={{ ...muted, margin: 0, flexBasis: "100%" }}>
          Complaints: LeadFlow's existing complaint label, or the word "complain". Payment issues: the request mentions card, payment, pay, paid, charge, refund, invoice, bill, billing or receipt.
          The CSV leaves out names, phone numbers, emails, addresses, apartment numbers and door, gate and lockbox codes. Up to 92 days at a time.
        </p>
        {downloadError && <p role="alert" style={{ color: "#b91c1c", margin: 0, flexBasis: "100%" }}>{downloadError}</p>}
      </section>

      {!valid && <p role="alert" style={{ color: "#b91c1c" }}>Choose a start date on or before the end date.</p>}
      {report.isLoading && valid && <p style={muted}>Loading…</p>}
      {report.error && <p role="alert" style={{ color: "#b91c1c" }}>{report.error.message}</p>}

      {data && (<>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
          <Stat label="Customer requests" value={String(data.total)} />
          <Stat label="Fully handled by AI" value={String(data.handledByAi)} />
          <Stat label="Needed staff" value={String(data.neededStaff)} />
          <Stat label="AI resolution rate" value={data.resolutionRate === null ? "—" : `${data.resolutionRate}%`} />
        </div>
        {(data.excludedComplaints > 0 || data.excludedPayment > 0) && <p style={{ ...muted, marginTop: -6 }}>Left out: {data.excludedComplaints} complaint{data.excludedComplaints === 1 ? "" : "s"}, {data.excludedPayment} payment issue{data.excludedPayment === 1 ? "" : "s"}.</p>}
        {data.truncated && <p role="alert" style={{ color: "#b45309" }}>Only the latest 5,000 tasks are included. Choose a shorter date range to see everything.</p>}
        {!data.complaintLabelsRead && <p role="alert" style={{ color: "#b45309" }}>The complaint labels could not be read right now; only the word "complain" was used to find complaints.</p>}

        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, marginBottom: 16 }}>
          <Counts title="Why AI could not finish" note="The reason LeadFlow AI recorded, or why it did not try. Most common first." rows={data.reasons} />
          <Counts title="Missing capabilities" note="What staff had to do: the change AI tried, or the request as the AI wrote it when no automatic action exists." rows={data.missingCapabilities} />
        </div>

        <section style={box}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Requests ({shown.length})</h2>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 14 }}><input type="checkbox" checked={onlyStaff} onChange={e => setOnlyStaff(e.target.checked)} />Only requests that needed staff</label>
          </div>
          {shown.length === 0 ? <p style={muted}>No requests for these dates.</p> : shown.map(row => (
            <article key={row.taskId} style={{ borderTop: "1px solid #f3f4f6", padding: "12px 0", display: "grid", gap: 6, fontSize: 14 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <strong>#{row.taskId}</strong><span style={muted}>{row.date} · {row.channel}</span>
                <span style={{ fontSize: 12, fontWeight: 600, padding: "2px 8px", borderRadius: 8, background: row.handledByAi ? "#dcfce7" : "#fef3c7", color: row.handledByAi ? "#166534" : "#92400e" }}>{row.handledByAi ? "Handled by AI" : "Needed staff"}</span>
                {row.complaint && <span style={{ fontSize: 12, ...muted }}>Complaint</span>}
                {row.payment && <span style={{ fontSize: 12, ...muted }}>Payment</span>}
              </div>
              <div style={{ overflowWrap: "anywhere" }}><span style={muted}>Customer: </span>{row.customerRequest || "—"}</div>
              <div style={{ overflowWrap: "anywhere" }}><span style={muted}>AI reply: </span>{row.aiResponse || "—"}</div>
              <div style={{ overflowWrap: "anywhere" }}><span style={muted}>Task: </span>{[row.taskTitle, ...row.items].join(" · ")}</div>
              <div><span style={muted}>Action attempted: </span>{row.actionAttempted ?? "None"}{row.actionStatus ? <span style={muted}> · {row.actionStatus}</span> : null}</div>
              {!row.handledByAi && <div style={{ overflowWrap: "anywhere" }}><span style={muted}>Why not finished: </span>{row.reasons.join(" · ")}</div>}
            </article>))}
        </section>
      </>)}
      <AiImprovementReviewSection />
    </main>
  );
}
