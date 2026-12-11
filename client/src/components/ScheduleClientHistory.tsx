/**
 * New schedule customer drawer: last jobs, recent calls and recent messages, as on the old schedule's customer panel
 * (owner, 2026-12-11). Display only; the data comes from leadflowSchedule.clientProfile, which reads only.
 */
import { useState } from "react";
import { History, MessageSquare, Phone, Star } from "lucide-react";
import type { ScheduleClientProfile } from "../../../server/scheduleClientProfile";
import "./schedule-client-history.css";

/** "13h ago" / "2d ago", as on the old schedule's customer panel. */
function agoLabel(value: string | number | null | undefined): string {
  if (value == null) return "";
  const time = typeof value === "number" ? value : new Date(value).getTime();
  if (!Number.isFinite(time) || time <= 0) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
const CALL_PREVIEW = 120;
const callStepLabel = (step: string) => step === "confirmation_call" ? "Confirmation call" : step === "schedule_escalation" ? "Schedule escalation"
  : step === "exception_call" ? "Exception call" : step === "noshow_call" ? "No-show call" : step.replaceAll("_", " ");

/** A transcript shortened to a preview, with Show full transcript (as on the old schedule). */
function CallTranscript({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > CALL_PREVIEW;
  return <><p className="scr-call-transcript">&ldquo;{long && !open ? `${text.slice(0, CALL_PREVIEW)}…` : text}&rdquo;</p>
    {long && <button type="button" className="scr-call-more" onClick={() => setOpen(value => !value)}>{open ? "Show less" : "Show full transcript"}</button>}</>;
}

/** Last jobs, recent calls and recent messages (the old schedule's customer panel). Reads only. */
export default function ScheduleClientHistory({ profile }: { profile: ScheduleClientProfile }) {
  const history = profile.history;
  // OpenPhone and AI calls in one list, newest first.
  const calls = [
    ...profile.openPhoneCalls.map((call, index) => ({ kind: "openphone" as const, key: `op-${index}`, at: Date.parse(call.callStartedAt) || 0, call })),
    ...profile.recentCalls.map((call, index) => ({ kind: "ai" as const, key: `ai-${index}`, at: Date.parse(call.createdAt) || 0, call })),
  ].sort((a, b) => b.at - a.at);
  return <>
    {history && history.lastJobs.length > 0 && <section aria-label="Last jobs"><h3><History />Last {history.lastJobs.length} Jobs</h3>
      {history.lastJobs.map((item, index) => <div className="scr-history-row" key={`${item.jobDate}-${index}`}>
        <span className="scr-history-date">{item.jobDate ? new Date(`${item.jobDate}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—"}</span>
        <span className="scr-history-main"><b>{item.serviceType || "—"}</b>{item.teamName && <small>{item.teamName}</small>}</span>
        <span className="scr-history-side">{item.price != null && <b>${item.price}</b>}{item.rating != null && <i><Star />{item.rating}</i>}</span>
      </div>)}</section>}
    {(profile.recentCalls.length > 0 || profile.openPhoneCalls.length > 0) && <section aria-label="Recent calls"><h3><Phone />Recent calls</h3>
      {calls.map(item => item.kind === "openphone"
        ? <div className="scr-call-card" key={item.key}>
          <div className="scr-call-head"><b>OpenPhone <i>{item.call.direction === "outgoing" ? "Outbound" : "Inbound"}</i>{item.call.grade && <em className={`scr-grade scr-grade-${item.call.grade.toLowerCase()}`}>Grade: {item.call.grade}</em>}</b><small>{agoLabel(item.call.callStartedAt)}</small></div>
          {item.call.transcript && <CallTranscript text={item.call.transcript} />}
        </div>
        : <div className="scr-call-card" key={item.key}>
          <div className="scr-call-head"><b>{callStepLabel(item.call.step)} <i>{item.call.outcome.replaceAll("_", " ")}</i></b><small>{agoLabel(item.call.createdAt)}</small></div>
          {item.call.transcript ? <CallTranscript text={item.call.transcript} /> : item.call.summary ? <p>{item.call.summary}</p> : null}
        </div>)}</section>}
    {history && history.lastMessages.length > 0 && <section aria-label="Recent messages"><h3><MessageSquare />Recent messages</h3>
      {history.lastMessages.map((message, index) => <div className="scr-note-card scr-message-card" key={`${message.ts}-${index}`}>
        <label>Customer<span>{agoLabel(message.ts)}</span></label><p>{message.content}</p></div>)}</section>}
  </>;
}
