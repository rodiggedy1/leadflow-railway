// AI Improvement Review (owner-approved 2026-12-15): admin staff only, read-only. Downloads the latest Instinct tasks that
// needed a person, with their anonymised context, as a JSON file for analysis. Nothing here changes anything.
import React, { useState } from "react";
import { trpc } from "@/lib/trpc";

export const IMPROVEMENT_REVIEW_LIMITS = [25, 50, 100, 200] as const;
type Limit = typeof IMPROVEMENT_REVIEW_LIMITS[number];

const box: React.CSSProperties = { background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, padding: 16 };
const muted: React.CSSProperties = { color: "#6b7280", fontSize: 13 };
const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" }) : "—";

export default function AiImprovementReviewSection() {
  const [limit, setLimit] = useState<Limit>(100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const utils = trpc.useUtils();

  async function download() {
    setBusy(true); setError(null); setDone(null);
    try {
      const file = await utils.aiActions.aiHandlingAudit.improvementReview.fetch({ limit });
      const url = URL.createObjectURL(new Blob([JSON.stringify(file.review, null, 2)], { type: "application/json;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url; a.download = file.filename; a.click(); URL.revokeObjectURL(url);
      const review = file.review;
      const groups = review.summary.relatedGroups.sameMessage + review.summary.relatedGroups.possibleSameRequest;
      setDone(`${review.returned} task${review.returned === 1 ? "" : "s"}, ${day(review.coveredFrom)} – ${day(review.coveredTo)}, ${groups} group${groups === 1 ? "" : "s"} of related tasks.${review.fewerThanRequested ? ` ${review.fewerThanRequested}` : ""}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The review could not be made.");
    } finally { setBusy(false); }
  }

  return (
    <section style={{ ...box, marginTop: 16, display: "grid", gap: 10 }} aria-labelledby="ai-improvement-review-title">
      <h2 id="ai-improvement-review-title" style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>AI Improvement Review</h2>
      <p style={{ ...muted, margin: 0 }}>
        The latest Instinct tasks that needed a person (open and done), with the conversation around each one, Instinct's reply and actions,
        recorded errors, exact times, and what staff did. Launch27 change alerts, tasks from staff phone calls and tasks LeadFlow AI finished by
        itself are left out. Customers are anonymised (C-01, C-02…); staff names are kept. Read-only: nothing is changed or sent.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
        <label style={{ display: "grid", gap: 4, fontSize: 13 }}>Tasks
          <select value={limit} onChange={e => setLimit(Number(e.target.value) as Limit)} style={{ border: "1px solid #d1d5db", borderRadius: 6, padding: "6px 8px", background: "#fff" }}>
            {IMPROVEMENT_REVIEW_LIMITS.map(value => <option key={value} value={value}>Last {value} tasks</option>)}
          </select>
        </label>
        <button type="button" onClick={download} disabled={busy} style={{ background: "#111827", color: "#fff", border: 0, borderRadius: 8, padding: "8px 14px", fontWeight: 600, cursor: "pointer", opacity: busy ? 0.6 : 1 }}>
          {busy ? "Preparing…" : "Download JSON"}
        </button>
      </div>
      {done && <p role="status" style={{ margin: 0, fontSize: 14 }}>Downloaded: {done}</p>}
      {error && <p role="alert" style={{ color: "#b91c1c", margin: 0 }}>{error}</p>}
    </section>
  );
}
