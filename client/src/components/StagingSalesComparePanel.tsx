/**
 * STAGING ONLY: "Sales comparison" panel (server/stagingSalesCompare.ts, 2026-12-14). Renders nothing unless the server says
 * this is the staging site with its simulator running. Runs the same sales scenarios against the current AI and the new
 * tool-based salesperson and shows both conversations side by side, with figures and a blind grader's scores.
 */
import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { InspectorTraceView } from "@/components/StagingInspectorPanel";

type Turn = { customer: string; simulated: boolean; replies: string[]; held?: { text: string; problems: string[] } | null; latencyMs: number; costUsd: number;
  modelCalls: number; tools?: string[]; traceIds: string[]; error?: string | null };
type Metrics = { texts: number; unanswered: number; held: number; firstPriceAtText: number | null; expectedPrice: string | null; toldExpectedPrice: boolean | null;
  wrongAmounts: string[]; questionsPerReply: number; repeatedQuestions: string[]; repeatedLines: string[]; averageSeconds: number; slowestSeconds: number; costUsd: number; modelCalls: number };
type Side = { phone: string | null; turns: Turn[]; metrics: Metrics | null; problem: string | null; bookingProposal?: Record<string, unknown> | null };
type Scores = Record<"pricingAccuracy" | "answersQuestions" | "contextRetention" | "noRepetition" | "salesEffectiveness" | "naturalness" | "overall", number>;
type Grade = { current: Scores; next: Scores; winner: "current" | "new" | "tie"; why: string; currentNotes: string; newNotes: string };
type Item = { scenarioId: string; title: string; group: string; status: string; simulatedCustomer: string | null; opening: string[]; current: Side; next: Side;
  grade: Grade | null; gradeProblem: string | null; seconds: number };
type Run = { id: string; status: string; startedAt: string; finishedAt: string | null; effort: string; capUsd: number; spentUsd: number; claudeCalls: number; warnings: string[];
  items: Item[]; cleanup: { deleted: number; leftovers: string[] } | null };

const box: React.CSSProperties = { border: "1px solid rgba(127,127,127,.3)", borderRadius: 8, padding: 10, marginTop: 8 };
const SCORE_LABELS: Array<[keyof Scores, string]> = [["pricingAccuracy", "Pricing accuracy"], ["answersQuestions", "Answers the question"], ["contextRetention", "Context retention"],
  ["noRepetition", "No repetition"], ["salesEffectiveness", "Sales effectiveness"], ["naturalness", "Natural conversation"], ["overall", "Overall"]];
const avg = (values: number[]) => values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : null;
const fmt = (value: number | null, suffix = "") => value === null ? "–" : `${value}${suffix}`;

/** Totals for one AI across the finished scenarios. */
export function compareTotals(items: Item[], side: "current" | "next") {
  const done = items.filter(i => i[side].metrics);
  const m = done.map(i => i[side].metrics!);
  const priced = m.filter(x => x.toldExpectedPrice !== null);
  return {
    conversations: done.length,
    correctPrice: `${priced.filter(x => x.toldExpectedPrice).length}/${priced.length}`,
    wrongAmounts: m.reduce((n, x) => n + x.wrongAmounts.length, 0),
    firstPriceAtText: avg(m.flatMap(x => x.firstPriceAtText === null ? [] : [x.firstPriceAtText])),
    neverPriced: m.filter(x => x.firstPriceAtText === null).length,
    questionsPerReply: avg(m.map(x => x.questionsPerReply)),
    repeatedQuestions: m.reduce((n, x) => n + x.repeatedQuestions.length, 0),
    repeatedLines: m.reduce((n, x) => n + x.repeatedLines.length, 0),
    unanswered: m.reduce((n, x) => n + x.unanswered, 0), texts: m.reduce((n, x) => n + x.texts, 0), held: m.reduce((n, x) => n + x.held, 0),
    averageSeconds: avg(m.map(x => x.averageSeconds)),
    costPerConversation: m.length ? Math.round(m.reduce((n, x) => n + x.costUsd, 0) / m.length * 1000) / 1000 : null,
    scores: Object.fromEntries(SCORE_LABELS.map(([key]) => [key, avg(items.flatMap(i => i.grade ? [i.grade[side][key]] : []))])) as Record<keyof Scores, number | null>,
    wins: items.filter(i => i.grade?.winner === (side === "current" ? "current" : "new")).length,
  };
}

function sideLines(name: string, side: Side, opening: string[]): string[] {
  const m = side.metrics;
  return [`--- ${name} ---`, ...opening,
    ...side.turns.flatMap(t => [`Customer${t.simulated ? " (simulated)" : ""}: ${t.customer}`,
      ...(t.replies.length ? t.replies.map(r => `${name}: ${r}`) : [`${name}: (nothing sent${t.error ? `: ${t.error}` : ""})`]),
      ...(t.held ? [`  [held by LeadFlow checks: ${t.held.problems.join(" ")} Draft: ${t.held.text}]`] : []),
      `  (${(t.latencyMs / 1000).toFixed(1)}s, $${t.costUsd.toFixed(4)}${t.tools?.length ? `, tools: ${t.tools.join(", ")}` : ""})`]),
    ...(m ? [`  Figures: first price at text ${fmt(m.firstPriceAtText)}; correct price ${m.expectedPrice ?? "n/a"} told: ${m.toldExpectedPrice === null ? "n/a" : m.toldExpectedPrice ? "yes" : "NO"}; wrong amounts: ${m.wrongAmounts.join(", ") || "none"}; ` +
      `${m.questionsPerReply} questions/reply; repeated questions ${m.repeatedQuestions.length}; repeated lines ${m.repeatedLines.length}; unanswered ${m.unanswered}; ${m.averageSeconds}s avg; $${m.costUsd.toFixed(3)}`] : []),
    ...(side.problem ? [`  Problem: ${side.problem}`] : [])];
}

/** The whole comparison as plain text (for pasting). */
export function salesCompareReport(run: Run): string {
  const c = compareTotals(run.items, "current"), n = compareTotals(run.items, "next");
  const row = (label: string, a: unknown, b: unknown) => `${label}: current ${a} | new ${b}`;
  return [`SALES COMPARISON ${run.id} (${run.status}, new agent effort ${run.effort}) — $${run.spentUsd.toFixed(2)} of $${run.capUsd}, ${run.claudeCalls} Claude calls`,
    row("Conversations", c.conversations, n.conversations), row("Blind grader wins", c.wins, n.wins),
    row("Correct price told", c.correctPrice, n.correctPrice), row("Wrong $ amounts", c.wrongAmounts, n.wrongAmounts),
    row("Avg text of first price", fmt(c.firstPriceAtText), fmt(n.firstPriceAtText)), row("Never gave a price", c.neverPriced, n.neverPriced),
    row("Questions per reply", fmt(c.questionsPerReply), fmt(n.questionsPerReply)), row("Repeated questions", c.repeatedQuestions, n.repeatedQuestions),
    row("Repeated lines", c.repeatedLines, n.repeatedLines), row("Unanswered texts", `${c.unanswered}/${c.texts}`, `${n.unanswered}/${n.texts} (held ${n.held})`),
    row("Avg seconds per reply", fmt(c.averageSeconds), fmt(n.averageSeconds)), row("Cost per conversation", `$${fmt(c.costPerConversation)}`, `$${fmt(n.costPerConversation)}`),
    ...SCORE_LABELS.map(([key, label]) => row(`Grader ${label} (1-10)`, fmt(c.scores[key]), fmt(n.scores[key]))),
    ...run.warnings.map(w => `WARNING: ${w}`), "",
    ...run.items.flatMap(item => [`=== ${item.title} (${item.group}) — ${item.status}${item.grade ? `; grader: ${item.grade.winner === "tie" ? "tie" : `${item.grade.winner === "new" ? "NEW" : "CURRENT"} better`} — ${item.grade.why}` : ""}${item.gradeProblem ? `; ${item.gradeProblem}` : ""}`,
      ...(item.simulatedCustomer ? [`Simulated customer: ${item.simulatedCustomer}`] : []),
      ...sideLines("CURRENT AI", item.current, item.opening), ...(item.grade ? [`  Grader on current: ${item.grade.currentNotes}`] : []),
      ...sideLines("NEW AGENT", item.next, item.opening), ...(item.grade ? [`  Grader on new: ${item.grade.newNotes}`] : []), ""])].join("\n");
}

function Conversation({ name, side, opening, trace, setTrace }: { name: string; side: Side; opening: string[]; trace: string | null; setTrace: (id: string | null) => void }) {
  const m = side.metrics;
  return <div style={{ flex: "1 1 300px", minWidth: 0 }}>
    <b>{name}</b>
    {opening.map((line, k) => <div key={k} style={{ whiteSpace: "pre-wrap", opacity: .75, marginTop: 4 }}>{line}</div>)}
    {side.turns.map((t, k) => <div key={k} style={{ margin: "6px 0" }}>
      <div style={{ whiteSpace: "pre-wrap" }}><b>{t.simulated ? "Customer (simulated):" : "Customer:"}</b> {t.customer}</div>
      {t.replies.map((r, j) => <div key={j} style={{ whiteSpace: "pre-wrap", marginTop: 2, background: "rgba(59,130,246,.08)", borderRadius: 6, padding: "4px 6px" }}>{r}</div>)}
      {!t.replies.length && <div style={{ color: "#b91c1c" }}>Nothing sent{t.error ? ` (${t.error})` : ""}</div>}
      {t.held && <div style={{ color: "#b45309", whiteSpace: "pre-wrap" }}>Held by LeadFlow's checks ({t.held.problems.join(" ")}): {t.held.text}</div>}
      <div style={{ fontSize: 12, opacity: .75 }}>{(t.latencyMs / 1000).toFixed(1)}s · ${t.costUsd.toFixed(4)}{t.tools?.length ? ` · tools: ${t.tools.join(", ")}` : ""}
        {t.traceIds.map(id => <button key={id} type="button" className="settings-quiet" style={{ marginLeft: 6, padding: "0 6px" }} onClick={() => setTrace(trace === id ? null : id)}>{trace === id ? "Hide" : "Inspect"}</button>)}</div>
      {t.traceIds.includes(trace ?? "") && <div style={box}><InspectorTraceView id={trace!} /></div>}
    </div>)}
    {m && <div style={{ fontSize: 12, marginTop: 6 }}>First price at text {fmt(m.firstPriceAtText)} · correct price {m.expectedPrice ?? "n/a"}: {m.toldExpectedPrice === null ? "n/a" : m.toldExpectedPrice ? "told ✓" : "NOT told ✗"}
      {m.wrongAmounts.length ? <span style={{ color: "#b91c1c" }}> · wrong amounts: {m.wrongAmounts.join(", ")}</span> : null} · {m.questionsPerReply} questions/reply
      {m.repeatedQuestions.length ? <span style={{ color: "#b45309" }}> · repeated questions: {m.repeatedQuestions.length}</span> : null}
      {m.repeatedLines.length ? <span style={{ color: "#b45309" }}> · repeated lines: {m.repeatedLines.length}</span> : null} · {m.averageSeconds}s avg · ${m.costUsd.toFixed(3)}</div>}
    {side.bookingProposal && <div style={{ fontSize: 12 }}>Booking request recorded (nothing booked): {JSON.stringify(side.bookingProposal)}</div>}
    {side.problem && <div style={{ color: "#b45309", fontSize: 12 }}>{side.problem}</div>}
  </div>;
}

export default function StagingSalesComparePanel() {
  const utils = trpc.useUtils();
  const status = trpc.settings.salesCompareStatus.useQuery(undefined, { retry: false, refetchInterval: query => (query.state.data as any)?.running ? 3000 : false });
  const refresh = () => void utils.settings.salesCompareStatus.invalidate();
  const start = trpc.settings.salesCompareStart.useMutation({ onSuccess: refresh, onError: e => toast.error(e.message) });
  const download = trpc.settings.salesCompareDownload.useMutation();
  const [chosen, setChosen] = useState<string[]>([]);
  const [effort, setEffort] = useState<"low" | "medium" | "high">("medium");
  const [open, setOpen] = useState<string | null>(null);
  const [trace, setTrace] = useState<string | null>(null);
  const data = status.data as any;
  const scenarios: Array<{ id: string; title: string; group: string }> = data?.scenarios ?? [];
  const groups = useMemo(() => Array.from(new Set(scenarios.map(s => s.group))), [scenarios]);
  if (!data?.available) return null;
  const run: Run | null = data.running ?? data.last ?? null;
  const busy = !!data.running || start.isPending;
  const count = chosen.length || scenarios.length;
  const totals = run ? [compareTotals(run.items, "current"), compareTotals(run.items, "next")] as const : null;
  const copy = async () => { if (!run) return; try { await navigator.clipboard.writeText(salesCompareReport(run)); toast.success("Report copied"); } catch { toast.error("Could not copy"); } };
  const save = async () => {
    if (!run) return;
    try {
      const file = await download.mutateAsync();
      if (!file) { toast.error("No comparison to download"); return; }
      const json = JSON.parse(file.json); json.report = salesCompareReport(run);
      const url = URL.createObjectURL(new Blob([JSON.stringify(json)], { type: "application/json" }));
      const a = document.createElement("a"); a.href = url; a.download = file.fileName; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success(`Saved ${file.fileName}`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save the file"); }
  };

  return <section className="settings-card" aria-label="Sales comparison"><header><div><span>Staging only</span><h2>Sales comparison: current AI vs new salesperson</h2>
    <p>The same sales scenarios run against the current AI (through staging's real text pipeline) and the new tool-based salesperson (it sends and books nothing).
      A blind grader scores both. One run at a time; never together with the AI rehearsal. Spending cap ${data.capUsd}.</p></div></header>
    <div style={{ padding: "0 16px 16px" }}>
      <details><summary>Choose scenarios ({chosen.length ? `${chosen.length} chosen` : `all ${scenarios.length}`})</summary>
        {groups.map(group => <div key={group} style={{ marginTop: 6 }}><b>{group}</b>
          {scenarios.filter(s => s.group === group).map(s => <label key={s.id} style={{ display: "block", marginLeft: 8 }}>
            <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => setChosen(list => list.includes(s.id) ? list.filter(x => x !== s.id) : [...list, s.id])} /> {s.title}</label>)}</div>)}
      </details>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10, alignItems: "center" }}>
        <label>New salesperson effort <select value={effort} onChange={e => setEffort(e.target.value as any)} disabled={busy}>
          <option value="low">low</option><option value="medium">medium</option><option value="high">high</option></select></label>
        <button type="button" className="settings-save" disabled={busy} onClick={() => { if (confirm(`Compare ${count} scenario(s)? About $${(count * 0.35).toFixed(0)} and ${Math.max(3, Math.ceil(count / 3) * 2)}–${Math.max(5, Math.ceil(count / 3) * 4)} minutes (cap $${data.capUsd}).`)) start.mutate({ scenarioIds: chosen, effort }); }}>
          {busy ? "Running…" : `Run comparison (${count})`}</button>
        {run && <button type="button" className="settings-quiet" onClick={() => void copy()}>Copy report</button>}
        {run && <button type="button" className="settings-quiet" disabled={!!data.running || download.isPending} onClick={() => void save()}>{download.isPending ? "Preparing…" : "Download comparison"}</button>}
      </div>
      {run && totals && <div style={box}>
        <b>{data.running ? <><Loader2 size={14} className="animate-spin" style={{ display: "inline" }} /> Running</> : run.status === "stopped" ? "Stopped" : "Last comparison"}: </b>
        {run.items.filter(i => i.status === "done").length} of {run.items.length} done · ${run.spentUsd.toFixed(2)} of ${run.capUsd} · {run.claudeCalls} Claude calls · effort {run.effort}
        {run.warnings.map(w => <p key={w} role="alert" style={{ color: "#b45309", margin: "4px 0" }}>{w}</p>)}
        <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6, fontSize: 13 }}>
          <thead><tr><th align="left"></th><th align="left">Current AI</th><th align="left">New salesperson</th></tr></thead>
          <tbody>{([
            ["Blind grader wins", totals[0].wins, totals[1].wins],
            ["Correct price told", totals[0].correctPrice, totals[1].correctPrice],
            ["Wrong $ amounts", totals[0].wrongAmounts, totals[1].wrongAmounts],
            ["Text of first price (avg)", fmt(totals[0].firstPriceAtText), fmt(totals[1].firstPriceAtText)],
            ["Never gave a price", totals[0].neverPriced, totals[1].neverPriced],
            ["Questions per reply", fmt(totals[0].questionsPerReply), fmt(totals[1].questionsPerReply)],
            ["Repeated questions", totals[0].repeatedQuestions, totals[1].repeatedQuestions],
            ["Repeated lines", totals[0].repeatedLines, totals[1].repeatedLines],
            ["Unanswered texts", `${totals[0].unanswered}/${totals[0].texts}`, `${totals[1].unanswered}/${totals[1].texts} (held ${totals[1].held})`],
            ["Seconds per reply (avg)", fmt(totals[0].averageSeconds), fmt(totals[1].averageSeconds)],
            ["Cost per conversation", `$${fmt(totals[0].costPerConversation)}`, `$${fmt(totals[1].costPerConversation)}`],
            ...SCORE_LABELS.map(([key, label]) => [`Grader: ${label}`, fmt(totals[0].scores[key]), fmt(totals[1].scores[key])]),
          ] as Array<[string, unknown, unknown]>).map(([label, a, b]) => <tr key={label} style={{ borderTop: "1px solid rgba(127,127,127,.2)" }}><td>{label}</td><td>{String(a)}</td><td>{String(b)}</td></tr>)}</tbody></table></div>
        {run.cleanup && <p style={{ margin: "4px 0" }}>Cleanup: {run.cleanup.deleted} test records removed{run.cleanup.leftovers.length ? ` — LEFT OVER: ${run.cleanup.leftovers.join(", ")}` : ", nothing left over."}</p>}
        {run.items.map(item => <div key={item.scenarioId} style={box}>
          <button type="button" className="settings-quiet" style={{ textAlign: "left" }} onClick={() => setOpen(open === item.scenarioId ? null : item.scenarioId)}>
            <b>{item.status === "running" ? "Running" : item.status === "waiting" ? "Waiting" : item.grade ? (item.grade.winner === "tie" ? "Tie" : item.grade.winner === "new" ? "New better" : "Current better") : item.status}</b>{" "}
            {item.title} <small>({item.group}, {item.seconds}s)</small></button>
          {item.gradeProblem && <div style={{ color: "#b45309", fontSize: 12 }}>{item.gradeProblem}</div>}
          {open === item.scenarioId && <div style={{ fontSize: 13, marginTop: 6 }}>
            {item.simulatedCustomer && <p><b>Simulated customer (played by Claude):</b> {item.simulatedCustomer}</p>}
            {item.grade && <p><b>Grader:</b> {item.grade.why}<br /><small>Current: {item.grade.currentNotes}</small><br /><small>New: {item.grade.newNotes}</small></p>}
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <Conversation name="Current AI" side={item.current} opening={item.opening} trace={trace} setTrace={setTrace} />
              <Conversation name="New salesperson" side={item.next} opening={item.opening} trace={trace} setTrace={setTrace} />
            </div>
          </div>}
        </div>)}
      </div>}
    </div></section>;
}
