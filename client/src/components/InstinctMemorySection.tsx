import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";

/**
 * Settings → General → Instinct memory (owner-approved Step 2, 2026-12-17). Admin only.
 * The switch (off by default), the daily AI-call limit, the model, Run now, the one-time catch-up and, on staging only,
 * the quality check on invented conversations. Nothing here sends anything to customers or teams.
 */
const MODEL_LABEL: Record<string, string> = { "claude-haiku-5-5": "Haiku (cheaper, default)", "claude-sonnet-5-5": "Sonnet (stronger, about 15× the cost)" };
/**
 * Cost of one reader call, from the real token counts of the first quality checks (Haiku about $0.0002, Sonnet about
 * $0.003 per call); the "at most" line uses a little more to stay on the safe side. Real costs are counted per call.
 */
const COST_PER_CALL: Record<string, number> = { "claude-haiku-5-5": 0.0002, "claude-sonnet-5-5": 0.003 };
const MAX_COST_PER_CALL: Record<string, number> = { "claude-haiku-5-5": 0.0003, "claude-sonnet-5-5": 0.004 };
/** The fact-checker reads each case where something was stored (about 3 in 4 cases), about $0.02 per case. */
const FACT_CHECK_PER_CASE = 0.015;
const SET_LABEL: Record<string, string> = { original: "Original set", heldout: "Held-out set" };
const pct = (value: number | null | undefined) => value === null || value === undefined ? "—" : `${Math.round(value * 1000) / 10}%`;
const usd = (value: number | null | undefined) => `$${(value ?? 0).toFixed(value && value < 0.01 ? 4 : value && value < 1 ? 3 : 2)}`;
const when = (ms: number | null | undefined) => ms ? new Date(ms).toLocaleString() : "—";
const elapsed = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`; };

type Dim = { rate: number | null; checked: number; right: number };
const dimLine = (label: string, d: Dim, extra?: string) => <li><b>{label}:</b> {pct(d.rate)} <small>({d.right} of {d.checked}{extra ? `; ${extra}` : ""})</small></li>;

export default function InstinctMemorySection() {
  const utils = trpc.useUtils();
  const [poll, setPoll] = useState(false);
  // Refreshes every 3 seconds while a run or a quality check is going, also after the page is reloaded.
  const state = trpc.instinctMemory.settings.useQuery(undefined, {
    retry: false,
    refetchInterval: query => {
      const value = query.state.data as { running?: boolean; evalRun?: { status?: string } | null } | undefined;
      return value?.running || value?.evalRun?.status === "running" || poll ? 3000 : false;
    },
  });
  const refresh = () => void utils.instinctMemory.settings.invalidate();
  const save = trpc.instinctMemory.saveSettings.useMutation({ onSettled: refresh });
  const run = trpc.instinctMemory.runNow.useMutation({ onSuccess: () => setPoll(true), onSettled: refresh });
  const catchUp = trpc.instinctMemory.catchUp.useMutation({ onSettled: refresh });
  const startEval = trpc.instinctMemory.startEval.useMutation({ onSuccess: () => setPoll(true), onSettled: refresh });
  const [limitDraft, setLimitDraft] = useState<string | null>(null);
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const [days, setDays] = useState("14");
  const [evalModel, setEvalModel] = useState("claude-haiku-5-5");
  const [evalSet, setEvalSet] = useState<"original" | "heldout">("original");
  const [factCheck, setFactCheck] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const data = state.data;
  const busy = Boolean(data?.running) || data?.evalRun?.status === "running";
  if (poll && data && !busy && !run.isPending && !startEval.isPending) setTimeout(() => setPoll(false), 0);
  // A one-second clock for the elapsed time while something is running.
  useEffect(() => { if (!busy) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [busy]);
  // Elapsed time uses the server clock (the difference between the two clocks is taken from the last refresh).
  const skew = data ? data.serverNowMs - (state.dataUpdatedAt || Date.now()) : 0;
  const since = (startMs: number | null | undefined) => startMs ? elapsed(now + skew - startMs) : "";

  const enabled = data?.enabled ?? false;
  const limit = limitDraft ?? String(data?.dailyLimit ?? 1000);
  const model = modelDraft ?? data?.model ?? "claude-haiku-5-5";
  const roughMax = (Number(limit) || 0) * (MAX_COST_PER_CALL[model] ?? 0.004);
  const saveAll = (nextEnabled: boolean) => {
    if (nextEnabled && !enabled && !window.confirm(`Switch on the Instinct memory reader?\n\nEvery 5 minutes it reads new texts, calls, notes and booking changes and stores what is worth remembering. It uses up to ${limit} AI calls a day (at most about ${usd(roughMax)} a day on ${MODEL_LABEL[model] ?? model}). Nothing is sent to customers or teams, and Instinct does not use the memory yet.`)) return;
    save.mutate({ enabled: nextEnabled, dailyLimit: Math.max(0, Math.round(Number(limit) || 0)), model });
    setLimitDraft(null); setModelDraft(null);
  };
  const download = async () => {
    setDownloading(true);
    try {
      const result = await utils.instinctMemory.evalResult.fetch();
      const blob = new Blob([JSON.stringify(result, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `instinct-memory-quality-check-${result?.set ?? "set"}-${result?.model ?? "run"}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    } finally { setDownloading(false); }
  };
  const last = data?.state.lastRun;
  const evalRun = data?.evalRun;
  const error = save.error ?? run.error ?? catchUp.error ?? startEval.error;
  const setSize = data?.evalSets?.[evalSet] ?? 0;
  const evalCost = setSize * (COST_PER_CALL[evalModel] ?? 0.003) + (factCheck ? setSize * FACT_CHECK_PER_CASE : 0);
  const summary = evalRun?.summary;

  return <section className="settings-card" aria-label="Instinct memory"><header><div><span>Instinct</span><h2>Instinct memory</h2>
    <p>Reads new texts, calls, booking notes and booking changes every 5 minutes and stores what the business must know or must not forget: commitments and obligations, preferences and restrictions, decisions and changes, and customer and property facts, each with the exact words it came from. Staff see it in the Command Chat and Booking CRM drawers. Nothing is sent to anyone, and Instinct does not use it yet. Off by default.</p></div><em>{enabled ? "On" : "Off"}</em></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError || !data ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <>
        <article className="settings-live-field"><div><b>Reader</b><p>{enabled ? `On since ${when(data.state.startedAtMs)}. Reads activity from ${when(data.state.startFromMs)} on.` : data.state.startedAtMs ? "Off. Switching on again carries on where it stopped." : "Off. When switched on, it reads from that moment on (use the catch-up below for older messages)."}</p></div>
          <div className="settings-lead-text-modes" role="group" aria-label="Instinct memory reader">
            <button type="button" className={`settings-quiet ${!enabled ? "is-active" : ""}`} aria-pressed={!enabled} disabled={save.isPending} onClick={() => saveAll(false)}>Off</button>
            <button type="button" className={`settings-quiet ${enabled ? "is-active" : ""}`} aria-pressed={enabled} disabled={save.isPending} onClick={() => saveAll(true)}>On</button>
          </div></article>
        <article className="settings-live-field"><div><b>AI calls per day and model</b><p>The reader stops for the day at this limit. At most about {usd(roughMax)} a day (a typical call costs about {usd(COST_PER_CALL[model] ?? 0.003)}). Today: {data.today ? `${data.today.calls} calls, ${usd(data.today.costUsd)}${data.today.timedOut ? `, ${data.today.timedOut} timed out` : ""}` : "no calls yet"}.</p>
          <input aria-label="AI calls per day" inputMode="numeric" value={limit} onChange={event => setLimitDraft(event.target.value.replace(/\D/g, ""))} />
          <select aria-label="AI model" value={model} onChange={event => setModelDraft(event.target.value)}>{data.models.map(item => <option key={item.id} value={item.id}>{MODEL_LABEL[item.id] ?? item.id}</option>)}</select></div>
          <button type="button" className="settings-quiet" disabled={save.isPending || (limitDraft === null && modelDraft === null)} onClick={() => saveAll(enabled)}>Save</button></article>
        <article className="settings-live-field"><div><b>Run now</b><p>{data.runBlocked ?? "Does the same as the 5-minute run (useful where scheduled jobs are off, like staging)."}{data.running ? ` Running for ${since(data.runStartedAtMs)}…` : ""}{last ? ` Last run ${when(last.atMs)}: ${last.subjects} people, ${last.calls} AI calls, ${last.stored} stored, ${last.updated} updated, ${last.rejected} refused by the checks, ${last.expired} expired, ${last.failed} failed${last.timedOut ? ` (${last.timedOut} timed out after 2 minutes; read again next run)` : ""}.${last.note ? ` ${last.note}` : ""}` : ""}</p></div>
          <button type="button" className="settings-quiet" disabled={!enabled || Boolean(data.runBlocked) || data.running || run.isPending} onClick={() => run.mutate()}>{data.running || run.isPending ? <Loader2 size={14} className="animate-spin" /> : null}{data.running ? "Running…" : "Run now"}</button></article>
        <article className="settings-live-field"><div><b>One-time catch-up</b><p>People the reader has not read yet are read from this many days back (up to 90), within the daily limit. Best used once, right after switching on. {data.state.catchUp ? `Last used ${when(data.state.catchUp.atMs)} for ${data.state.catchUp.days} days by ${data.state.catchUp.by}.` : ""}</p>
          <input aria-label="Catch-up days" inputMode="numeric" value={days} onChange={event => setDays(event.target.value.replace(/\D/g, ""))} /></div>
          <button type="button" className="settings-quiet" disabled={!data.state.startedAtMs || catchUp.isPending || !(Number(days) >= 1 && Number(days) <= 90)}
            onClick={() => { if (window.confirm(`Read the last ${days} days for everyone not read yet? It uses AI calls from the daily limit.`)) catchUp.mutate({ days: Number(days) }); }}>Catch up</button></article>
        <article className="settings-live-field"><div><b>What is stored</b><p>{Object.keys(data.counts).length ? Object.entries(data.counts).map(([status, n]) => `${n} ${status === "active" ? "open" : status}`).join(" · ") : "Nothing yet."} · {data.people} people read.</p></div></article>
        {data.evalAvailable && data.evalSets && <article className="settings-live-field"><div><b>Quality check (staging only)</b><p>Runs the reader on invented conversations and scores each part separately. Original set: {data.evalSets.original} cases (used while writing the instructions). Held-out set: {data.evalSets.heldout} cases (written separately, never used to adjust the instructions). The fact check has a separate AI ({data.judgeModel}) read every stored item against the messages. Pass: at least 95% of stored items with no problem, at least 80% captured, no sensitive information, and no errors or time-outs. About {usd(evalCost)} for this run.</p>
          <select aria-label="Quality check set" value={evalSet} onChange={event => setEvalSet(event.target.value as "original" | "heldout")}>
            <option value="original">{SET_LABEL.original} ({data.evalSets.original})</option><option value="heldout" disabled={!data.evalSets.heldout}>{SET_LABEL.heldout} ({data.evalSets.heldout})</option></select>
          <select aria-label="Quality check model" value={evalModel} onChange={event => setEvalModel(event.target.value)}>{data.models.map(item => <option key={item.id} value={item.id}>{MODEL_LABEL[item.id] ?? item.id}</option>)}</select>
          <label><input type="checkbox" checked={factCheck} onChange={event => setFactCheck(event.target.checked)} /> Fact check (about {usd(setSize * FACT_CHECK_PER_CASE)})</label>
          {evalRun && summary && <div className="settings-live-eval">
            <p>{evalRun.status === "running" ? `Running ${SET_LABEL[evalRun.set] ?? evalRun.set} on ${evalRun.model}: ${evalRun.done} of ${evalRun.total} · ${since(evalRun.startedAtMs)}…`
              : `${evalRun.status === "finished" ? "Finished" : "Stopped"}: ${SET_LABEL[evalRun.set] ?? evalRun.set} on ${evalRun.model}, ${evalRun.done} of ${evalRun.total} in ${elapsed((evalRun.finishedAtMs ?? evalRun.startedAtMs) - evalRun.startedAtMs)}.`}
              {" "}Cost {usd(evalRun.usage.costUsd)}{evalRun.factCheck ? ` + fact check ${usd(evalRun.judgeUsage.costUsd)}` : ""}.
              {summary.timedOut ? ` ${summary.timedOut} timed out (not scored).` : ""}{summary.errors ? ` ${summary.errors} errors (not scored).` : ""}
              {summary.judgeTimedOut || summary.judgeErrors ? ` Fact check: ${summary.judgeTimedOut} timed out, ${summary.judgeErrors} errors.` : ""}
              {evalRun.status !== "running" ? <> <b>{summary.passes ? "PASS" : "NOT YET"}</b></> : null}</p>
            <p>Stored items with no problem: <b>{pct(summary.storedCorrect)}</b> ({summary.storedTotal - summary.problemItems} of {summary.storedTotal})</p>
            <ul style={{ margin: "6px 0", paddingLeft: 18 }}>
              {dimLine("Factual accuracy", summary.dimensions.factualAccuracy, evalRun.factCheck ? undefined : "fact check off")}
              {dimLine("Information captured", summary.dimensions.capture)}
              {dimLine("Right category", summary.dimensions.classification)}
              {dimLine("Right scope", summary.dimensions.scope, `${summary.dimensions.scope.traps} widened`)}
              {dimLine("Right timing", summary.dimensions.timing)}
              {dimLine("Updates", summary.dimensions.updates, `${summary.dimensions.updates.unexpected} unexpected`)}
              {dimLine("Traceable to exact words", summary.dimensions.traceability, `who said it right: ${pct(summary.dimensions.traceability.speaker.rate)}`)}
              <li><b>Sensitive information stored:</b> {summary.dimensions.sensitive.count}</li>
              <li><b>Stored what should not be stored:</b> {summary.dimensions.restraint.count}</li>
            </ul>
            <p><small>Original scoring (for comparison with the first runs): stored correct {pct(summary.original.storedCorrect)}, captured {pct(summary.original.capturedRate)} ({pct(summary.original.capturedLooseRate)} if the category is ignored).</small></p>
          </div>}</div>
          <div className="settings-lead-text-modes">
            <button type="button" className="settings-quiet" disabled={startEval.isPending || evalRun?.status === "running" || !setSize}
              onClick={() => { if (window.confirm(`Run the quality check on the ${SET_LABEL[evalSet].toLowerCase()} (${setSize} cases) with ${MODEL_LABEL[evalModel] ?? evalModel}${factCheck ? " and the fact check" : ""}? About ${usd(evalCost)}.`)) startEval.mutate({ model: evalModel, set: evalSet, factCheck }); }}>
              {evalRun?.status === "running" ? <Loader2 size={14} className="animate-spin" /> : null}Run check</button>
            <button type="button" className="settings-quiet" disabled={!evalRun || downloading} onClick={() => void download()}>Download result</button>
          </div></article>}
        {error && <small role="alert">{error.message}</small>}
      </>}
    </div>
  </section>;
}
