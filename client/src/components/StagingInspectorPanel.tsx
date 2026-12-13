/**
 * STAGING ONLY: "AI Inspector" panel (server/instinct/aiTrace.ts, 2026-12-13). Renders nothing unless the server says this is the
 * staging site with its simulator running. For each customer text the AI handled: what it was given, its raw answers, API errors,
 * LeadFlow's checks and corrections, the quote, the text finally sent, cost and time. Admins only; nothing here changes anything.
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";

type Totals = { modelCalls: number; inputTokens: number; outputTokens: number; costUsd: number; modelLatencyMs: number; totalLatencyMs: number | null };
type Summary = { id: string; agent: string; startedAt: number; phoneMasked: string | null; inboundText: string; outcome: string | null; fallbacks: string[]; totals: Totals; eventCount: number };
type TraceEvent = { at: number; kind: string; label: string; data: unknown };

const box: React.CSSProperties = { border: "1px solid rgba(127,127,127,.3)", borderRadius: 8, padding: 10, marginTop: 8 };
const pre: React.CSSProperties = { whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12, margin: "4px 0 0", maxHeight: 420, overflow: "auto" };
/** Events that matter most are shown open; the long ones (instructions, raw answers) stay folded. */
const OPEN = new Set(["api_error", "fallback", "final_message", "outcome", "validation"]);
const KIND: Record<string, string> = { context: "Given to the AI", model_call: "AI answer", api_error: "API error", parse: "Answer read", validation: "LeadFlow check",
  quote_state: "Quote", fallback: "LeadFlow correction", final_message: "Text sent", outcome: "Outcome", note: "Note" };
const kindColor = (kind: string) => kind === "api_error" ? "#b91c1c" : kind === "fallback" ? "#b45309" : kind === "final_message" ? "#15803d" : undefined;

/** The raw answer, pretty-printed when it is JSON. */
export function readableData(kind: string, data: unknown): string {
  if (kind === "model_call" && data && typeof data === "object" && typeof (data as any).rawAnswer === "string") {
    let answer: unknown = (data as any).rawAnswer;
    try { answer = JSON.parse(answer as string); } catch { /* shown as written */ }
    return JSON.stringify({ ...(data as object), rawAnswer: answer }, null, 2);
  }
  return typeof data === "string" ? data : JSON.stringify(data ?? null, null, 2);
}
export const traceLine = (t: Pick<Summary, "totals" | "fallbacks" | "outcome">) =>
  `${t.totals.modelCalls} AI call(s), $${t.totals.costUsd.toFixed(4)}, ${t.totals.totalLatencyMs !== null ? `${(t.totals.totalLatencyMs / 1000).toFixed(1)}s` : "running"}`
  + `${t.fallbacks.length ? `, ${t.fallbacks.length} correction(s)` : ""}${t.outcome && t.outcome !== "finished" ? ` · ${t.outcome}` : ""}`;

/** One recorded customer text, step by step. */
export function InspectorTraceView({ id }: { id: string }) {
  const trace = trpc.settings.aiInspectorTrace.useQuery({ id }, { retry: false });
  if (trace.isLoading) return <p><Loader2 size={14} className="animate-spin" style={{ display: "inline" }} /> Loading…</p>;
  const t = trace.data as (Summary & { events: TraceEvent[]; droppedEvents: number }) | null | undefined;
  if (!t) return <p>Not found (the Inspector keeps the newest 300 texts, and is emptied when staging restarts).</p>;
  return <div style={{ fontSize: 13 }}>
    <p style={{ margin: "4px 0" }}><b>{t.agent}</b> · {new Date(t.startedAt).toLocaleString()} · {t.phoneMasked ?? "no phone"} · {traceLine(t)}</p>
    <p style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}><b>Customer:</b> {t.inboundText}</p>
    {t.events.map((e, k) => <details key={k} open={OPEN.has(e.kind)} style={{ borderTop: "1px solid rgba(127,127,127,.2)", padding: "4px 0" }}>
      <summary><small style={{ opacity: .7 }}>+{((e.at - t.startedAt) / 1000).toFixed(1)}s</small> <b style={{ color: kindColor(e.kind) }}>{KIND[e.kind] ?? e.kind}</b> · {e.label}</summary>
      <pre style={pre}>{readableData(e.kind, e.data)}</pre></details>)}
    {t.droppedEvents > 0 && <p style={{ color: "#b45309" }}>{t.droppedEvents} later step(s) not kept (limit per text).</p>}
  </div>;
}

export default function StagingInspectorPanel() {
  const [phone, setPhone] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const list = trpc.settings.aiInspectorList.useQuery({ phone: phone.trim() || undefined, limit: 100 }, { retry: false, refetchInterval: 5000 });
  const data = list.data as { available: true; traces: Summary[] } | { available: false } | undefined;
  if (!data?.available) return null;
  return <section className="settings-card" aria-label="AI Inspector"><header><div><span>Staging only</span><h2>AI Inspector</h2>
    <p>Every customer text the AI handled on staging: what it was given, its raw answers, errors, LeadFlow's checks and corrections, the quote, the text sent, cost and time.
      Kept for the newest 300 texts until staging restarts.</p></div></header>
    <div style={{ padding: "0 16px 16px" }}>
      <label>Phone <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="all" aria-label="Filter by phone" style={{ marginLeft: 6 }} /></label>
      {!data.traces.length && <p>No AI texts recorded yet.</p>}
      {data.traces.map(t => <div key={t.id} style={box}>
        <button type="button" className="settings-quiet" style={{ textAlign: "left", width: "100%" }} onClick={() => setOpen(open === t.id ? null : t.id)}>
          <small>{new Date(t.startedAt).toLocaleTimeString()} · {t.phoneMasked ?? "?"}</small> “{t.inboundText.slice(0, 90)}” <small style={{ color: t.fallbacks.length || (t.outcome ?? "").startsWith("error") ? "#b45309" : undefined }}>· {traceLine(t)}</small></button>
        {open === t.id && <InspectorTraceView id={t.id} />}
      </div>)}
    </div></section>;
}
