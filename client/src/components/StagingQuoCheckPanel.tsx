/**
 * STAGING ONLY: "Quo and team-text check" panel (server/stagingQuoCheck.ts). Renders nothing unless the server says this is the
 * staging site with its simulator running. One button; every check with expected and actual; Copy report.
 */
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

type Check = { label: string; expected: string; actual: string; pass: boolean };
type Section = { id: string; title: string; status: string; checks: Check[]; seconds: number };
type Run = { id: string; status: string; startedAt: string; finishedAt: string | null; startedBy: string; sections: Section[]; warnings: string[];
  textsDuringRun: { total: number; toFictionalNumbers: number; others: string[] }; cleanup: { deleted: number; leftovers: string[] } | null };
const box = { border: "1px solid rgba(127,127,127,.25)", borderRadius: 8, padding: 10, marginTop: 10 } as const;
const label = (s: string) => ({ pass: "PASS", fail: "FAIL", running: "RUNNING", waiting: "WAITING" } as Record<string, string>)[s] ?? s.toUpperCase();
const color = (s: string) => s === "pass" ? "#15803d" : s === "fail" ? "#b91c1c" : undefined;

export function quoCheckReport(run: Run): string {
  const passed = run.sections.filter(s => s.status === "pass").length;
  const lines = [`QUO AND TEAM-TEXT CHECK (${run.id}) by ${run.startedBy}, ${run.startedAt} to ${run.finishedAt ?? "still running"}`,
    `Result: ${passed} of ${run.sections.length} passed.`,
    `Texts during the check (all simulated, none left staging): ${run.textsDuringRun.total}, to the check's fictional numbers: ${run.textsDuringRun.toFictionalNumbers}${run.textsDuringRun.others.length ? `; others: ${run.textsDuringRun.others.join(", ")}` : ""}.`,
    ...run.warnings.map(w => `WARNING: ${w}`),
    run.cleanup ? `Cleanup: ${run.cleanup.deleted} test records removed${run.cleanup.leftovers.length ? `; LEFT: ${run.cleanup.leftovers.join(", ")}` : "; nothing left"}.` : "Cleanup: not done yet.", ""];
  for (const s of run.sections) {
    lines.push(`[${label(s.status)}] ${s.title} (${s.seconds}s)`);
    s.checks.forEach(c => lines.push(`  ${c.pass ? "ok  " : "FAIL"} ${c.label}: expected ${c.expected}; actual ${c.actual}`));
    lines.push("");
  }
  return lines.join("\n");
}

export default function StagingQuoCheckPanel() {
  const utils = trpc.useUtils();
  const status = trpc.settings.quoCheckStatus.useQuery(undefined, { retry: false, refetchInterval: query => (query.state.data as any)?.running ? 1500 : false });
  const start = trpc.settings.quoCheckStart.useMutation({ onSuccess: () => void utils.settings.quoCheckStatus.invalidate(), onError: e => toast.error(e.message) });
  const data = status.data as any;
  if (!data?.available) return null;
  const run: Run | null = data.running ?? data.last ?? null;
  const busy = !!data.running || start.isPending;
  const copy = async () => { if (!run) return; try { await navigator.clipboard.writeText(quoCheckReport(run)); toast.success("Report copied"); } catch { toast.error("Could not copy"); } };

  return <section className="settings-card" aria-label="Quo and team-text check"><header><div><span>Staging only</span><h2>Quo and team-text check</h2>
    <p>Checks team texts (only for a cleaning today) and the Quo limit protection with fictional customers and a fictional team. Staging's simulator answers
      like Quo (10 requests per second); every text stays on staging. About 30 seconds, no AI cost. Test records are removed afterwards.</p></div></header>
    <div style={{ padding: "0 16px 16px" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="settings-save" disabled={busy} onClick={() => start.mutate()}>{busy ? <Loader2 size={14} className="animate-spin" /> : null}Run the check</button>
        {run && <button type="button" className="settings-quiet" onClick={() => void copy()}>Copy report</button>}
      </div>
      {run && <div style={box}>
        <b>{data.running ? <><Loader2 size={14} className="animate-spin" style={{ display: "inline" }} /> Running</> : run.status === "stopped" ? "Stopped" : "Last run"}: </b>
        {run.sections.filter(s => s.status === "pass").length} of {run.sections.length} passed
        <p style={{ margin: "4px 0" }}>Texts during the check: {run.textsDuringRun.total} (all simulated), {run.textsDuringRun.toFictionalNumbers} to the check's fictional numbers.</p>
        {run.warnings.map(w => <p key={w} role="alert" style={{ color: "#b45309", margin: "4px 0" }}>{w}</p>)}
        {run.cleanup && <p style={{ margin: "4px 0" }}>Cleanup: {run.cleanup.deleted} test records removed{run.cleanup.leftovers.length ? ` — LEFT OVER: ${run.cleanup.leftovers.join(", ")}` : ", nothing left over."}</p>}
        {run.sections.map(s => <div key={s.id} style={box}>
          <div><b style={{ color: color(s.status) }}>{label(s.status)}</b> {s.title} <small>({s.seconds}s)</small></div>
          {s.checks.length > 0 && <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6, fontSize: 13 }}><thead><tr><th align="left">Check</th><th align="left">Expected</th><th align="left">Actual</th></tr></thead>
            <tbody>{s.checks.map((c, k) => <tr key={k} style={{ color: c.pass ? undefined : "#b91c1c", borderTop: "1px solid rgba(127,127,127,.2)" }}>
              <td>{c.pass ? "✓" : "✗"} {c.label}</td><td>{c.expected}</td><td style={{ wordBreak: "break-word" }}>{c.actual}</td></tr>)}</tbody></table>}
        </div>)}
      </div>}
    </div></section>;
}
