/**
 * STAGING ONLY: "AI rehearsal" panel (server/stagingRehearsal.ts). Renders nothing unless the server says this is the staging
 * site with its simulator running. Quick test (chosen scenarios, once each) or Full rehearsal (all, repeated); rerun one scenario
 * or every failed one; details per scenario; Clean up test records; Copy report.
 */
import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { InspectorTraceView } from "@/components/StagingInspectorPanel";

/** What the AI Inspector recorded for one customer text (server/stagingRehearsalEvaluation.ts TurnAi). */
type TurnAi = { traceIds: string[]; aiReplies: string[]; errors: string[]; serverCorrections: string[]; fallbacks: string[]; answersInFormat: number; answersRead: number;
  modelCalls: number; costUsd: number; latencyMs: number };
type Baseline = { conversations: number; passed: number; texts: number;
  scenarios: Array<{ id: string; title: string; runs: number; passed: number; failingChecks: Array<{ label: string; failed: number }> }>;
  categories: Record<"outcome" | "reliability" | "price" | "style", { checks: number; failed: number }>;
  aiErrors: number; serverCorrections: number; answersInFormat: number; answersRead: number; costPerConversationUsd: number; secondsPerText: { average: number; p90: number } };
type Item = { key: string; scenarioId: string; title: string; group: string; rep: number; status: string; phone: string | null; expected: string; seconds: number; failures: string[];
  simulatedCustomer?: string | null;
  turns: Array<{ text: string; simulated?: boolean; replyStatus: string; replyError: string | null; replies: string[]; teamTexts: string[]; changes: Array<{ type: string; outcome: string; notes: string[] }>; seconds: number; ai?: TurnAi }>;
  checks: Array<{ label: string; expected: string; actual: string; pass: boolean; category?: string }> };
type Run = { id: string; mode: string; status: string; startedAt: string; finishedAt: string | null; startedBy: string; capUsd: number; spentUsd: number; claudeCalls: number;
  warnings: string[]; items: Item[]; cleanup: { deleted: number; leftovers: string[] } | null; simulatedCustomerCalls?: number;
  structured?: { calls: number; withFormat: number; accepted: number; endTurn: number; shaped: number; rejected: number; withoutFormat: number; otherStops: string[] } | null;
  baseline?: Baseline | null; scenarioVersion?: number };
/** The baseline in plain words (2026-12-13): every conversation and repeat of the run summed up. */
export function baselineLines(b: Baseline | null | undefined): string[] {
  if (!b || !b.conversations) return [];
  const pct = (n: number, of: number) => of ? `${Math.round(n / of * 100)}%` : "–";
  const cat = (name: string, c: { checks: number; failed: number }) => `${name} ${c.checks - c.failed}/${c.checks}`;
  return [`BASELINE: ${b.passed} of ${b.conversations} conversations passed every check (${pct(b.passed, b.conversations)}); ${b.texts} customer texts.`,
    `Checks passed by kind: ${cat("outcome", b.categories.outcome)}, ${cat("reliability", b.categories.reliability)}, ${cat("price", b.categories.price)}, ${cat("style", b.categories.style)}.`,
    `Reliability: ${b.aiErrors} AI error(s); ${b.serverCorrections} time(s) LeadFlow replaced the AI's reply or made it answer again; ${b.answersInFormat} of ${b.answersRead} answers read in the structured format.`,
    `Cost: $${b.costPerConversationUsd.toFixed(3)} per conversation (the AI being tested). Time per text: ${b.secondsPerText.average}s on average, 90% within ${b.secondsPerText.p90}s.`,
    ...b.scenarios.map(s => `  ${s.passed}/${s.runs} ${s.title}${s.failingChecks.length ? ` — failed: ${s.failingChecks.map(f => `${f.label} ×${f.failed}`).join(", ")}` : ""}`)];
}
/** One text's Inspector summary for the report. */
export function turnAiLine(ai: TurnAi | undefined): string {
  if (!ai) return "Inspector: no record";
  return `Inspector: ${ai.modelCalls} AI call(s), $${ai.costUsd.toFixed(4)}, ${(ai.latencyMs / 1000).toFixed(1)}s`
    + `${ai.errors.length ? `; ERRORS: ${ai.errors.join("; ")}` : ""}${ai.serverCorrections.length ? `; LeadFlow corrected: ${ai.serverCorrections.join("; ")}` : ""}`
    + `${ai.traceIds.length ? ` [${ai.traceIds.map(id => id.slice(0, 8)).join(", ")}]` : ""}`;
}
/** Structured outputs during the run, from the API's own answers (staging simulator meter). */
export function structuredLine(s: Run["structured"]): string {
  if (!s) return "Structured outputs: not measured.";
  return `Structured outputs: ${s.withFormat} of ${s.calls} Claude calls sent the enforced answer format; ${s.accepted} accepted by the API, ${s.endTurn} finished normally, `
    + `${s.shaped} answered in exactly the structured shape; ${s.rejected} format rejections (fallback without format), ${s.withoutFormat} calls without the format`
    + `${s.otherStops.length ? `; other stops: ${s.otherStops.join(", ")}` : ""}.`;
}

const box: React.CSSProperties = { border: "1px solid rgba(127,127,127,.3)", borderRadius: 8, padding: 10, marginTop: 8 };
const color = (status: string) => status === "pass" ? "#15803d" : status === "fail" ? "#b91c1c" : status === "running" ? "#1d4ed8" : "#6b7280";
const label = (status: string) => ({ pass: "PASS", fail: "FAIL", running: "running…", waiting: "waiting", not_run: "not run" } as Record<string, string>)[status] ?? status;

/** A text in the report: its own line breaks kept, continuation lines indented under the speaker (owner, 2026-12-08: the full
 * SMS conversations, not only pass/fail). */
export function reportText(prefix: string, text: string): string {
  return `${prefix}${text.split("\n").join(`\n${" ".repeat(prefix.length)}`)}`;
}

export function rehearsalReport(run: Run): string {
  const passed = run.items.filter(i => i.status === "pass").length;
  const lines = [`AI REHEARSAL ${run.mode === "full" ? "FULL" : "QUICK"} (${run.id}, test scenarios v${run.scenarioVersion ?? 1}) by ${run.startedBy}, ${run.startedAt} to ${run.finishedAt ?? "still running"}`,
    `Result: ${passed} of ${run.items.length} passed. Claude: ${run.claudeCalls} calls${run.simulatedCustomerCalls ? ` (${run.simulatedCustomerCalls} by the simulated customer)` : ""}, $${run.spentUsd.toFixed(2)} of $${run.capUsd} cap.`,
    structuredLine(run.structured),
    ...baselineLines(run.baseline),
    ...run.warnings.map(w => `WARNING: ${w}`),
    run.cleanup ? `Cleanup: ${run.cleanup.deleted} test records removed${run.cleanup.leftovers.length ? `; LEFT: ${run.cleanup.leftovers.join(", ")}` : "; nothing left"}.` : "Cleanup: not done yet.", ""];
  for (const item of run.items) {
    lines.push(`[${label(item.status)}] ${item.title} #${item.rep} (${item.scenarioId}, ${item.seconds}s)`);
    if (item.expected) lines.push(`  Expected: ${item.expected}`);
    if (item.simulatedCustomer) lines.push(`  Simulated customer (played by Claude): ${item.simulatedCustomer}`);
    item.turns.forEach((t, n) => {
      lines.push(reportText(`  Customer ${n + 1}${t.simulated ? " (simulated)" : ""}: `, t.text));
      t.replies.forEach(r => lines.push(reportText("  AI: ", r)));
      t.ai?.aiReplies.forEach(r => { if (!t.replies.some(sent => sent.includes(r.trim()))) lines.push(reportText("  (AI's own words, not sent as written): ", r)); });
      lines.push(`  ${turnAiLine(t.ai)}`);
      if (!t.replies.length) lines.push(`  AI: (nothing sent; reply ${t.replyStatus}${t.replyError ? ` ${t.replyError}` : ""})`);
      t.teamTexts.forEach(r => lines.push(reportText("  To team: ", r)));
      (t as { aiActions?: Array<Array<string | null>> }).aiActions?.forEach(a => lines.push(`  Instinct's answer asked for: ${a.length ? a.map(x => x ?? "no change").join(" + ") : "no task"}`));
      t.changes.forEach(c => lines.push(`  Booking change: ${c.type} -> ${c.outcome}${c.notes.length ? ` (${c.notes.join("; ")})` : ""}`));
    });
    item.checks.forEach(c => lines.push(`  ${c.pass ? "ok  " : "FAIL"} ${c.label}: expected ${c.expected}; actual ${c.actual}`));
    if (item.status !== "pass") item.failures.filter(f => !item.checks.some(c => f.startsWith(c.label))).forEach(f => lines.push(`  ${f}`));
    lines.push("");
  }
  return lines.join("\n");
}

export default function StagingRehearsalPanel() {
  const utils = trpc.useUtils();
  const status = trpc.settings.rehearsalStatus.useQuery(undefined, { retry: false, refetchInterval: query => (query.state.data as any)?.running ? 2000 : false });
  const refresh = () => void utils.settings.rehearsalStatus.invalidate();
  const start = trpc.settings.rehearsalStart.useMutation({ onSuccess: refresh, onError: e => toast.error(e.message) });
  const download = trpc.settings.rehearsalDownload.useMutation();
  const cleanup = trpc.settings.rehearsalCleanup.useMutation({ onSuccess: r => { toast.success(`Removed ${r.deleted} test records${r.leftovers.length ? `; left: ${r.leftovers.join(", ")}` : ""}`); refresh(); }, onError: e => toast.error(e.message) });
  const [chosen, setChosen] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  // Owner, 2026-12-08: show every scenario's whole SMS conversation at once, not only pass/fail.
  const [showAll, setShowAll] = useState(false);
  const [trace, setTrace] = useState<string | null>(null);
  const data = status.data as any;
  const scenarios: Array<{ id: string; title: string; group: string; repeat: number }> = data?.scenarios ?? [];
  const groups = useMemo(() => Array.from(new Set(scenarios.map(s => s.group))), [scenarios]);
  if (!data?.available) return null;
  const run: Run | null = data.running ?? data.last ?? null;
  const busy = !!data.running || start.isPending;
  const fullRuns = scenarios.reduce((n, s) => n + Math.max(1, s.repeat), 0);
  const go = (mode: "quick" | "full", ids: string[], withRepeats = false) => start.mutate({ mode, scenarioIds: ids, withRepeats });
  const repeatRuns = scenarios.filter(s => chosen.includes(s.id)).reduce((n, s) => n + Math.max(1, s.repeat), 0);
  const failedIds = run ? Array.from(new Set(run.items.filter(i => i.status === "fail" || i.status === "not_run").map(i => i.scenarioId))) : [];
  // Owner, 2026-12-14: keep the run and every Inspector trace as a file (staging keeps them only in memory until the next run or restart).
  const save = async () => {
    if (!run) return;
    try {
      const file = await download.mutateAsync();
      if (!file) { toast.error("No run to download"); return; }
      const data = JSON.parse(file.json);
      data.report = rehearsalReport(run);
      const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
      const a = document.createElement("a"); a.href = url; a.download = file.fileName; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success(`Saved ${file.fileName} (${data.traceCount} traces)`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save the file"); }
  };
  const copy = async () => { if (!run) return; try { await navigator.clipboard.writeText(rehearsalReport(run)); toast.success("Report copied"); } catch { toast.error("Could not copy"); } };

  return <section className="settings-card" aria-label="AI rehearsal"><header><div><span>Staging only</span><h2>AI rehearsal</h2>
    <p>Fictional customers text staging's real text pipeline; real Claude answers; then the bookings, prices, outgoing texts and tasks are checked, and the test records are removed.
      One run at a time. Spending cap: ${data.caps.quick} quick, ${data.caps.full} full.</p></div></header>
    <div style={{ padding: "0 16px 16px" }}>
      {(!data.setup.claudeAllowed || !data.setup.aiTexts) && <p role="alert" style={{ color: "#b91c1c" }}>Railway staging settings missing: {!data.setup.claudeAllowed && "STAGING_ALLOW_ANTHROPIC=true "}{!data.setup.aiTexts && "CLAUDE_CUSTOMER_SMS_ENABLED=true"}</p>}
      <details><summary>Choose scenarios for a Quick test ({chosen.length} chosen)</summary>
        {groups.map(group => <div key={group} style={{ marginTop: 6 }}><b>{group}</b>
          {scenarios.filter(s => s.group === group).map(s => <label key={s.id} style={{ display: "block", marginLeft: 8 }}>
            <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => setChosen(list => list.includes(s.id) ? list.filter(x => x !== s.id) : [...list, s.id])} /> {s.title}
            {s.repeat > 1 && <small style={{ opacity: .7 }}> (×{s.repeat} in full rehearsal)</small>}</label>)}</div>)}
      </details>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        <button type="button" className="settings-save" disabled={busy || !chosen.length} onClick={() => go("quick", chosen)}>{chosen.length ? `Quick test (${chosen.length}, about $${(chosen.length * 0.12).toFixed(2)})` : "Quick test (choose scenarios above)"}</button>
        {repeatRuns > chosen.length && <button type="button" className="settings-save" disabled={busy} onClick={() => go("quick", chosen, true)}>Quick test with repeats ({repeatRuns} runs, about ${(repeatRuns * 0.12).toFixed(2)})</button>}
        <button type="button" className="settings-save" disabled={busy} onClick={() => { if (confirm(`Run all ${fullRuns} scenario runs? About $${(fullRuns * 0.12).toFixed(0)} and 10–15 minutes (cap $${data.caps.full}).`)) go("full", []); }}>Full rehearsal ({fullRuns} runs)</button>
        {failedIds.length > 0 && <button type="button" className="settings-quiet" disabled={busy} onClick={() => go("quick", failedIds)}>Rerun failed ({failedIds.length})</button>}
        <button type="button" className="settings-quiet" disabled={busy || cleanup.isPending} onClick={() => cleanup.mutate()}>Clean up test records</button>
        {run && <button type="button" className="settings-quiet" onClick={() => void copy()}>Copy report</button>}
        {run && <button type="button" className="settings-quiet" disabled={!!data.running || download.isPending} onClick={() => void save()}>{download.isPending ? "Preparing…" : "Download run + traces"}</button>}
        {run && <button type="button" className="settings-quiet" onClick={() => setShowAll(value => !value)}>{showAll ? "Hide conversations" : "Show all conversations"}</button>}
      </div>
      {run && <div style={box}>
        <b>{data.running ? <><Loader2 size={14} className="animate-spin" style={{ display: "inline" }} /> Running</> : run.status === "stopped" ? "Stopped" : "Last run"}: </b>
        {run.items.filter(i => i.status === "pass").length} passed, {run.items.filter(i => i.status === "fail").length} failed, {run.items.filter(i => ["waiting", "running"].includes(i.status)).length} to go
        {" · "}${run.spentUsd.toFixed(2)} of ${run.capUsd} · {run.claudeCalls} Claude calls
        {run.warnings.map(w => <p key={w} role="alert" style={{ color: "#b45309", margin: "4px 0" }}>{w}</p>)}
        {run.structured && <p style={{ margin: "4px 0" }}>{structuredLine(run.structured)}</p>}
        {run.baseline && run.baseline.conversations > 0 && <details style={{ margin: "4px 0" }}><summary><b>Baseline</b>: {run.baseline.passed} of {run.baseline.conversations} conversations passed</summary>
          {baselineLines(run.baseline).slice(1).map((line, k) => <div key={k} style={{ whiteSpace: "pre-wrap", fontSize: 13 }}>{line}</div>)}</details>}
        {run.cleanup && <p style={{ margin: "4px 0" }}>Cleanup: {run.cleanup.deleted} test records removed{run.cleanup.leftovers.length ? ` — LEFT OVER: ${run.cleanup.leftovers.join(", ")}` : ", nothing left over."}</p>}
        {run.items.map(item => <div key={item.key} style={box}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="settings-quiet" style={{ textAlign: "left" }} onClick={() => setOpen(open === item.key ? null : item.key)}>
              <b style={{ color: color(item.status) }}>{label(item.status)}</b> {item.title}{item.rep > 1 ? ` #${item.rep}` : ""} <small>({item.seconds}s)</small></button>
            {!data.running && item.status !== "pass" && <button type="button" className="settings-quiet" disabled={busy} onClick={() => go("quick", [item.scenarioId])}>Rerun</button>}
          </div>
          {item.status === "fail" && !showAll && open !== item.key && <small style={{ color: "#b91c1c" }}>{item.failures[0]}</small>}
          {(showAll || open === item.key) && <div style={{ fontSize: 13, marginTop: 6 }}>
            {item.expected && <p><b>Expected:</b> {item.expected}</p>}
            {item.simulatedCustomer && <p><b>Simulated customer (played by Claude):</b> {item.simulatedCustomer}</p>}
            {item.turns.map((t, n) => <div key={n} style={{ margin: "6px 0" }}>
              <div style={{ whiteSpace: "pre-wrap" }}><b>{t.simulated ? "Customer (simulated):" : "Customer:"}</b> {t.text}</div>
              {t.replies.map((r, k) => <div key={k} style={{ whiteSpace: "pre-wrap", marginTop: 2 }}><b>AI reply:</b> {r}</div>)}
              {!t.replies.length && <div style={{ color: "#b91c1c" }}><b>AI reply:</b> nothing sent ({t.replyStatus}{t.replyError ? ` ${t.replyError}` : ""})</div>}
              {t.teamTexts.map((r, k) => <div key={k} style={{ whiteSpace: "pre-wrap" }}><b>To team:</b> {r}</div>)}
              {t.changes.map((c, k) => <div key={k}><b>Booking change:</b> {c.type.replace(/_/g, " ")} → {c.outcome}{c.notes.length ? ` (${c.notes.join("; ")})` : ""}</div>)}
              <div style={{ fontSize: 12, color: t.ai?.errors.length || t.ai?.serverCorrections.length ? "#b45309" : undefined }}>{turnAiLine(t.ai)}
                {t.ai?.traceIds.map(id => <button key={id} type="button" className="settings-quiet" style={{ marginLeft: 6, padding: "0 6px" }} onClick={() => setTrace(trace === id ? null : id)}>{trace === id ? "Hide" : "Inspect"}</button>)}</div>
              {t.ai?.traceIds.includes(trace ?? "") && <div style={box}><InspectorTraceView id={trace!} /></div>}
            </div>)}
            <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6 }}><thead><tr><th align="left">Check</th><th align="left">Expected</th><th align="left">Actual</th></tr></thead>
              <tbody>{item.checks.map((c, k) => <tr key={k} style={{ color: c.pass ? undefined : "#b91c1c", borderTop: "1px solid rgba(127,127,127,.2)" }}>
                <td>{c.pass ? "✓" : "✗"} {c.label}{c.category && c.category !== "outcome" ? <small style={{ opacity: .7 }}> ({c.category})</small> : null}</td><td>{c.expected}</td><td style={{ wordBreak: "break-word" }}>{c.actual}</td></tr>)}</tbody></table>
            {item.failures.filter(f => !item.checks.some(c => f.startsWith(c.label))).map(f => <p key={f} style={{ color: "#b91c1c" }}>{f}</p>)}
          </div>}
        </div>)}
      </div>}
    </div></section>;
}
