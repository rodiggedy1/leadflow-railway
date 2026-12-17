import { useState } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";

/**
 * Settings → General → Instinct memory (owner-approved Step 2, 2026-12-17). Admin only.
 * The switch (off by default), the daily AI-call limit, the model, Run now, the one-time catch-up and, on staging only,
 * the quality check on invented conversations. Nothing here sends anything to customers or teams.
 */
const MODEL_LABEL: Record<string, string> = { "claude-haiku-5-5": "Haiku (cheaper, default)", "claude-sonnet-5-5": "Sonnet (stronger, about 20× the cost)" };
/** Rough cost of one reader call, for the "at most" line (real costs are counted from each call's token counts). */
const ROUGH_COST_PER_CALL: Record<string, number> = { "claude-haiku-5-5": 0.001, "claude-sonnet-5-5": 0.02 };
const pct = (value: number | null | undefined) => value === null || value === undefined ? "—" : `${Math.round(value * 1000) / 10}%`;
const usd = (value: number | null | undefined) => `$${(value ?? 0).toFixed(value && value < 1 ? 3 : 2)}`;
const when = (ms: number | null | undefined) => ms ? new Date(ms).toLocaleString() : "—";

export default function InstinctMemorySection() {
  const utils = trpc.useUtils();
  const [poll, setPoll] = useState(false);
  const state = trpc.instinctMemory.settings.useQuery(undefined, { retry: false, refetchInterval: poll ? 4000 : false });
  const refresh = () => void utils.instinctMemory.settings.invalidate();
  const save = trpc.instinctMemory.saveSettings.useMutation({ onSettled: refresh });
  const run = trpc.instinctMemory.runNow.useMutation({ onSuccess: () => setPoll(true), onSettled: refresh });
  const catchUp = trpc.instinctMemory.catchUp.useMutation({ onSettled: refresh });
  const startEval = trpc.instinctMemory.startEval.useMutation({ onSuccess: () => setPoll(true), onSettled: refresh });
  const [limitDraft, setLimitDraft] = useState<string | null>(null);
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const [days, setDays] = useState("14");
  const [evalModel, setEvalModel] = useState("claude-haiku-5-5");
  const [downloading, setDownloading] = useState(false);
  const data = state.data;
  const busy = Boolean(data?.running) || data?.evalRun?.status === "running";
  if (poll && data && !busy && !run.isPending && !startEval.isPending) setTimeout(() => setPoll(false), 0);

  const enabled = data?.enabled ?? false;
  const limit = limitDraft ?? String(data?.dailyLimit ?? 1000);
  const model = modelDraft ?? data?.model ?? "claude-haiku-5-5";
  const roughMax = (Number(limit) || 0) * (ROUGH_COST_PER_CALL[model] ?? 0.02);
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
      link.download = `instinct-memory-quality-check-${result?.model ?? "run"}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    } finally { setDownloading(false); }
  };
  const last = data?.state.lastRun;
  const evalRun = data?.evalRun;
  const error = save.error ?? run.error ?? catchUp.error ?? startEval.error;

  return <section className="settings-card" aria-label="Instinct memory"><header><div><span>Instinct</span><h2>Instinct memory</h2>
    <p>Reads new texts, calls, booking notes and booking changes every 5 minutes and stores what is worth remembering: promises we made, things we owe, preferences, one-visit changes and access details, each with the exact words it came from. Staff see it in the Command Chat and Booking CRM drawers. Nothing is sent to anyone, and Instinct does not use it yet. Off by default.</p></div><em>{enabled ? "On" : "Off"}</em></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError || !data ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <>
        <article className="settings-live-field"><div><b>Reader</b><p>{enabled ? `On since ${when(data.state.startedAtMs)}. Reads activity from ${when(data.state.startFromMs)} on.` : data.state.startedAtMs ? "Off. Switching on again carries on where it stopped." : "Off. When switched on, it reads from that moment on (use the catch-up below for older messages)."}</p></div>
          <div className="settings-lead-text-modes" role="group" aria-label="Instinct memory reader">
            <button type="button" className={`settings-quiet ${!enabled ? "is-active" : ""}`} aria-pressed={!enabled} disabled={save.isPending} onClick={() => saveAll(false)}>Off</button>
            <button type="button" className={`settings-quiet ${enabled ? "is-active" : ""}`} aria-pressed={enabled} disabled={save.isPending} onClick={() => saveAll(true)}>On</button>
          </div></article>
        <article className="settings-live-field"><div><b>AI calls per day and model</b><p>The reader stops for the day at this limit. At most about {usd(roughMax)} a day. Today: {data.today ? `${data.today.calls} calls, ${usd(data.today.costUsd)}` : "no calls yet"}.</p>
          <input aria-label="AI calls per day" inputMode="numeric" value={limit} onChange={event => setLimitDraft(event.target.value.replace(/\D/g, ""))} />
          <select aria-label="AI model" value={model} onChange={event => setModelDraft(event.target.value)}>{data.models.map(item => <option key={item.id} value={item.id}>{MODEL_LABEL[item.id] ?? item.id}</option>)}</select></div>
          <button type="button" className="settings-quiet" disabled={save.isPending || (limitDraft === null && modelDraft === null)} onClick={() => saveAll(enabled)}>Save</button></article>
        <article className="settings-live-field"><div><b>Run now</b><p>{data.runBlocked ?? "Does the same as the 5-minute run (useful where scheduled jobs are off, like staging)."}{last ? ` Last run ${when(last.atMs)}: ${last.subjects} people, ${last.calls} AI calls, ${last.stored} stored, ${last.updated} updated, ${last.rejected} refused by the checks, ${last.expired} expired, ${last.failed} failed.${last.note ? ` ${last.note}` : ""}` : ""}</p></div>
          <button type="button" className="settings-quiet" disabled={!enabled || Boolean(data.runBlocked) || data.running || run.isPending} onClick={() => run.mutate()}>{data.running || run.isPending ? <Loader2 size={14} className="animate-spin" /> : null}{data.running ? "Running…" : "Run now"}</button></article>
        <article className="settings-live-field"><div><b>One-time catch-up</b><p>People the reader has not read yet are read from this many days back (up to 90), within the daily limit. Best used once, right after switching on. {data.state.catchUp ? `Last used ${when(data.state.catchUp.atMs)} for ${data.state.catchUp.days} days by ${data.state.catchUp.by}.` : ""}</p>
          <input aria-label="Catch-up days" inputMode="numeric" value={days} onChange={event => setDays(event.target.value.replace(/\D/g, ""))} /></div>
          <button type="button" className="settings-quiet" disabled={!data.state.startedAtMs || catchUp.isPending || !(Number(days) >= 1 && Number(days) <= 90)}
            onClick={() => { if (window.confirm(`Read the last ${days} days for everyone not read yet? It uses AI calls from the daily limit.`)) catchUp.mutate({ days: Number(days) }); }}>Catch up</button></article>
        <article className="settings-live-field"><div><b>What is stored</b><p>{Object.keys(data.counts).length ? Object.entries(data.counts).map(([status, n]) => `${n} ${status === "active" ? "open" : status}`).join(" · ") : "Nothing yet."} · {data.people} people read.</p></div></article>
        {data.evalAvailable && <article className="settings-live-field"><div><b>Quality check (staging only)</b><p>Runs the reader on 367 invented conversations and scores it. Pass: at least 95% of stored items correct and at least 80% of what it should know captured. About {usd(367 * (ROUGH_COST_PER_CALL[evalModel] ?? 0.02))} per run.</p>
          <select aria-label="Quality check model" value={evalModel} onChange={event => setEvalModel(event.target.value)}>{data.models.map(item => <option key={item.id} value={item.id}>{MODEL_LABEL[item.id] ?? item.id}</option>)}</select>
          {evalRun && <p>{evalRun.status === "running" ? `Running on ${evalRun.model}: ${evalRun.done} of ${evalRun.total}…` : `${evalRun.status === "finished" ? "Finished" : "Stopped"} (${evalRun.model}, ${evalRun.done} of ${evalRun.total}, ${usd(evalRun.usage.costUsd)}).`}
            {" "}Stored correct: <b>{pct(evalRun.summary.storedCorrect)}</b> ({evalRun.summary.wrongTotal} wrong of {evalRun.summary.storedTotal}) · Captured: <b>{pct(evalRun.summary.capturedRate)}</b> ({evalRun.summary.captured} of {evalRun.summary.shouldKnow}; {pct(evalRun.summary.capturedLooseRate)} if the type is ignored){evalRun.summary.errors ? ` · ${evalRun.summary.errors} errors` : ""}
            {evalRun.status !== "running" ? <> · <b>{evalRun.summary.passes ? "PASS" : "NOT YET"}</b></> : null}</p>}</div>
          <div className="settings-lead-text-modes">
            <button type="button" className="settings-quiet" disabled={startEval.isPending || evalRun?.status === "running"} onClick={() => { if (window.confirm(`Run the quality check on ${MODEL_LABEL[evalModel] ?? evalModel}? It makes 367 AI calls.`)) startEval.mutate({ model: evalModel }); }}>{evalRun?.status === "running" ? <Loader2 size={14} className="animate-spin" /> : null}Run check</button>
            <button type="button" className="settings-quiet" disabled={!evalRun || downloading} onClick={() => void download()}>Download result</button>
          </div></article>}
        {error && <small role="alert">{error.message}</small>}
      </>}
    </div>
  </section>;
}
