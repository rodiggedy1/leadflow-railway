/**
 * Command chat lead list, Leads Phase A (owner-approved 2026-12-13): the follow-up strip on each lead card
 * (why it needs you, calls so far, next call) and the quick "Log call" results. Nothing here sends a text or places a call.
 */
import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import "./lead-follow-up.css";
import { LEAD_PLAN_CALLS, RESULT_LABEL, autoTextSummary, callSummary, latestAutoText, waitingLabel, type LeadBoardEntry } from "./leadFollowUpModel";
export { LEAD_PLAN_CALLS, groupLeadsForBoard, unlistedLeadId, callSummary, waitingLabel, type LeadBoardEntry, type UnlistedLeadEntry } from "./leadFollowUpModel";

function callTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** Tomorrow 10:00 AM in the browser's time zone, as a datetime-local value. */
function defaultCallback(now: number): string {
  const date = new Date(now + 86_400_000);
  date.setHours(10, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), intervalMs); return () => window.clearInterval(id); }, [intervalMs]);
  return now;
}

export function LeadFollowUpStrip({ entry, lead, onSaved, onNotice }: {
  entry: LeadBoardEntry; lead: { name: string; phone: string | null; sessionId: number | null };
  onSaved: () => void; onNotice: (message: string) => void;
}) {
  const now = useNow();
  const [open, setOpen] = useState(false);
  const [callbackAt, setCallbackAt] = useState<string | null>(null);
  const saveResult = trpc.leadBoard.saveResult.useMutation();
  const markAsLost = trpc.leads.markAsLost.useMutation();
  const lastCall = entry.calls[0] ?? null;
  const lastOutgoing = entry.calls.find(call => call.direction === "outgoing") ?? null;
  // A result belongs to the latest call when it has none yet and was in the last 12 hours; otherwise it is logged as a new call.
  const resultTarget = lastOutgoing && !lastOutgoing.result && now - lastOutgoing.startedAtMs < 12 * 3_600_000 ? lastOutgoing : null;
  const pending = saveResult.isPending || markAsLost.isPending;

  const save = async (result: keyof typeof RESULT_LABEL, callbackAtMs: number | null = null) => {
    if (!lead.phone || pending) return;
    try {
      await saveResult.mutateAsync({ phone: lead.phone, sessionId: lead.sessionId ?? entry.sessionId ?? null, callKey: resultTarget?.callKey ?? null, result, callbackAtMs });
      const sessionId = lead.sessionId ?? entry.sessionId ?? null;
      if (result === "not_interested" && sessionId) await markAsLost.mutateAsync({ sessionId, lostReason: "other" });
      setOpen(false); setCallbackAt(null);
      onNotice(`${RESULT_LABEL[result]} saved for ${lead.name}.`);
      onSaved();
    } catch (error) {
      onNotice(error instanceof Error ? `Could not save: ${error.message}` : "Could not save the call result.");
    }
  };

  const showWaiting = entry.group === "act_now" && entry.waitingSinceMs !== null;
  const autoText = latestAutoText(entry);
  return <div className={`ccc-lead-followup is-${entry.group}${entry.actNowReason ? ` is-${entry.actNowReason}` : ""}`} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <div className="ccc-lead-followup-line">
      <strong>{entry.label}{showWaiting && <time> · {waitingLabel(entry.waitingSinceMs!, now)}</time>}</strong>
      <span className="ccc-lead-followup-dots" aria-label={`${entry.callCount} of ${LEAD_PLAN_CALLS} calls made`} title={`${entry.callCount} of ${LEAD_PLAN_CALLS} calls made`}>
        {Array.from({ length: LEAD_PLAN_CALLS }, (_, i) => <i key={i} className={i < entry.callCount ? "is-made" : ""} />)}
      </span>
    </div>
    {lastCall && <p className="ccc-lead-followup-last">📞 {lastCall.direction === "incoming" ? "Called us" : `Call ${Math.max(1, entry.callCount)}`} · {callSummary(lastCall)}{lastCall.agentName ? ` · ${lastCall.agentName.split(" ")[0]}` : ""} · {callTime(lastCall.startedAtMs)}</p>}
    {autoText && <p className="ccc-lead-followup-last">💬 {autoTextSummary(autoText)} · {callTime(autoText.atMs)}</p>}
    {entry.offerSent && <p className="ccc-lead-followup-offer">🏷️ Offer sent: $20 off the first cleaning ($30 if weekly or every 2 weeks). Take it off after they book.</p>}
    {entry.group !== "done" && lead.phone && !open && <button type="button" className="ccc-lead-followup-log" disabled={pending} onClick={() => setOpen(true)}>Log call</button>}
    {open && <div className="ccc-lead-followup-results" role="group" aria-label={`Call result for ${lead.name}`}>
      {callbackAt === null ? <>
        <button type="button" disabled={pending} onClick={() => void save("voicemail")}>Voicemail</button>
        <button type="button" disabled={pending} onClick={() => void save("talked")}>Talked</button>
        <button type="button" disabled={pending} onClick={() => setCallbackAt(defaultCallback(now))}>Callback…</button>
        <button type="button" disabled={pending} onClick={() => void save("not_interested")}>Not interested</button>
        <button type="button" className="is-cancel" aria-label="Close call results" onClick={() => setOpen(false)}>✕</button>
      </> : <>
        <input type="datetime-local" aria-label="Callback time" value={callbackAt} onChange={event => setCallbackAt(event.target.value)} />
        <button type="button" disabled={pending || !callbackAt} onClick={() => { const ms = callbackAt ? new Date(callbackAt).getTime() : NaN; if (Number.isFinite(ms)) void save("callback", ms); }}>Save callback</button>
        <button type="button" className="is-cancel" onClick={() => setCallbackAt(null)}>Back</button>
      </>}
      {resultTarget && <small>For the call {callTime(resultTarget.startedAtMs)}</small>}
    </div>}
  </div>;
}

/** Calls list for the lead details panel. */
export function LeadCallHistory({ entry }: { entry: LeadBoardEntry | null }) {
  if (!entry) return null;
  return <section className="ccc-lead-detail-section ccc-lead-call-history"><h3>Calls & follow-up</h3>
    <p className="ccc-lead-call-history-state"><strong>{entry.label}</strong> · {entry.callCount} of {LEAD_PLAN_CALLS} calls</p>
    {entry.calls.length ? <ul className="ccc-lead-detail-list">{entry.calls.map(call => <li key={call.callKey}>
      <span>{call.direction === "incoming" ? "Called us" : call.source === "bridge" ? "Office bridge" : "Call"} · {callTime(call.startedAtMs)}</span>
      <b>{callSummary(call)}</b>{call.agentName && <em> · {call.agentName}</em>}{call.callbackAtMs && <em> · back {callTime(call.callbackAtMs)}</em>}{call.resultNote && <q>{call.resultNote}</q>}
    </li>)}</ul> : <p>No calls yet.</p>}
    {entry.offerSent && <p className="ccc-lead-followup-offer">🏷️ Offer sent: $20 off the first cleaning ($30 if weekly or every 2 weeks). Take it off after they book.</p>}
    {entry.texts && entry.texts.length > 0 && <ul className="ccc-lead-detail-list ccc-lead-auto-texts" aria-label="Automatic texts">{entry.texts.map(text => <li key={`${text.step}-${text.atMs}`}>
      <span>Automatic text · {callTime(text.atMs)}</span><b>{autoTextSummary(text)}</b>
    </li>)}</ul>}
  </section>;
}

