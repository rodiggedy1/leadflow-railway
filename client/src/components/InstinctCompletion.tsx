import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, ArrowUpRight, Check, ChevronRight, CircleAlert, Sparkles, X } from "lucide-react";
import { LEADFLOW_AI_ACTOR, formatBookingTime, type BookingActionRecord, type BookingActionView } from "@shared/claudeBookingActions";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import "./instinct-completion.css";

/** Instinct completion experience (owner-approved visual upgrade, 2026-12-01). DISPLAY ONLY: everything shown here is
 * read from the booking change's own execution record (what was changed, the verification, the team text, the customer
 * confirmation and the autonomous run summary). Nothing is executed, sent, re-checked or requested from here, and a step
 * is shown only when its record says it happened; a failed or uncertain step is shown as such, never as a success. */

export type InstinctTone = "handled" | "partial" | "failed";
export type InstinctState = { tone: InstinctTone; reviewed: boolean; record: BookingActionRecord; run: NonNullable<BookingActionRecord["autopilot"]> };

/** null = Instinct did not run on its own here (or was switched off / not allowed): the existing neutral task card. */
export function instinctOutcome(task: CustomerTask, view: BookingActionView | null | undefined): InstinctState | null {
  const record = view?.record, run = record?.autopilot;
  if (!record || !run || run.outcome === "not_run") return null;
  const tone: InstinctTone = run.outcome === "resolved" ? "handled" : record.execution ? "partial" : "failed";
  return { tone, reviewed: task.status === "done", record, run };
}

// ───────────── Wording, from the record only ─────────────
const monthDay = (date: string, weekday = false) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...(weekday ? { weekday: "short" as const } : {}), month: "short", day: "numeric" })
  .format(new Date(`${date}T12:00:00.000Z`));
const shortTime = (time: string) => formatBookingTime(time).replace(":00 ", " ");
const when = (date: string, time: string | null, window: { start: string; end: string } | null = null, weekday = false) =>
  `${monthDay(date, weekday)}${window ? `, ${shortTime(window.start)}–${shortTime(window.end)}` : time ? `, ${shortTime(time)}` : ""}`;
const clock = (at: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(at));
const dayClock = (at: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(at));
export function instinctAge(at: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return monthDay(new Date(at).toISOString().slice(0, 10));
}

/** The completed action and its before/after, the same for every action type. */
export type InstinctChange = { action: string; before: string | null; after: string | null; line: ReactNode };
export function instinctChange(record: BookingActionRecord, weekday = false): InstinctChange {
  const execution = record.execution;
  const type = record.request.type;
  // Book again by text (owner, 2026-12-01): a new one-time booking copied from the customer's last one.
  if (type === "book_again") {
    const after = execution ? when(execution.expected.date!, execution.expected.time, execution.expected.arrivalWindow, weekday) : when(record.request.visitDate, record.request.newTime, null, weekday);
    const from = execution?.bookAgain?.sourcePublicBookingNumber ?? null;
    // A new booking: nothing was replaced, so there is no crossed-out "before"; the booking it copies is named in the title.
    return { action: execution ? `Booked again${from ? ` (copy of ${from})` : ""}` : "Book again requested", before: null, after,
      line: <>{execution ? <b>{after}</b> : after}{execution ? ` · ${execution.publicBookingNumber}` : ""}</> };
  }
  if (!execution) {
    const label = type === "reschedule_visit" ? "Reschedule requested" : type === "cancel_visit" ? "Cancellation requested" : type === "skip_visit" ? "Skip requested"
      : type === "update_instructions" ? "Instructions update requested" : "Team change requested";
    const asked = type === "reschedule_visit" && record.request.newDate ? when(record.request.newDate, record.request.newTime, null, weekday) : null;
    return { action: label, before: when(record.request.visitDate, null, null, weekday), after: asked, line: asked ? <>{when(record.request.visitDate, null, null, weekday)} <ArrowRight aria-hidden="true" /> {asked}</> : when(record.request.visitDate, null, null, weekday) };
  }
  const change = execution.change, before = when(execution.previous.date, execution.previous.time, null, weekday);
  if (type === "reschedule_visit" && !execution.expected.cancelled) {
    const after = when(execution.expected.date!, execution.expected.time, execution.expected.arrivalWindow, weekday);
    return { action: execution.series ? "Recurring schedule moved" : "Appointment rescheduled", before, after,
      line: <><s>{before}</s> <ArrowRight aria-hidden="true" /> <b>{after}</b></> };
  }
  if (type === "cancel_visit" || execution.expected.cancelled) return { action: "Appointment cancelled", before, after: "Cancelled", line: <><s>{before}</s> · Cancelled</> };
  if (change?.kind === "skip_visit") {
    const next = change.continuation ? when(change.continuation.date, change.continuation.time, null, weekday) : null;
    return { action: next ? "Recurring cleaning skipped" : "Appointment skipped", before, after: next ? `Next cleaning · ${next}` : "Skipped",
      line: next ? <>Next cleaning · <b>{next}</b></> : <><s>{before}</s> · Skipped</> };
  }
  if (change?.kind === "update_instructions") {
    const scope = change.scope === "future" ? `${monthDay(execution.previous.date, weekday)} and every later appointment` : before;
    return { action: "Cleaning instructions updated", before: scope, after: change.instructions ? `“${change.instructions}”` : "Instructions added",
      line: record.teamNotice?.status === "sent" ? "Team notified" : scope };
  }
  if (change?.kind === "reassign_team") return { action: "Team changed", before: change.original.teamName ?? "No team", after: change.team?.name ?? "New team",
    line: <>{change.original.teamName ? <><s>{change.original.teamName}</s> <ArrowRight aria-hidden="true" /> </> : null}<b>{change.team?.name}</b></> };
  return { action: "Booking updated", before, after: null, line: before };
}

/** Execution timeline: one step per record entry that exists. ok = recorded as done; warn = may have happened / still
 * to do; fail = recorded as not done. Nothing is inferred. */
export type InstinctStep = { key: string; label: string; detail?: string | null; at?: number | null; state: "ok" | "warn" | "fail" };
export function instinctSteps(record: BookingActionRecord): InstinctStep[] {
  const steps: InstinctStep[] = [];
  const proposed = record.history.find(entry => entry.action === "proposed");
  if (record.source === "claude" && proposed) steps.push({ key: "understood", label: "Customer request understood", at: proposed.at, state: "ok" });
  const execution = record.execution;
  if (execution) {
    const change = instinctChange(record);
    steps.push({ key: "updated", label: change.action, at: execution.at, state: "ok",
      detail: execution.by.id === "leadflow-ai" ? null : `by ${execution.by.name}` });
  } else {
    const failed = record.history.find(entry => entry.action === "execution_failed");
    steps.push({ key: "updated", label: "The change could not be made", at: failed?.at ?? record.autopilot?.at ?? null, state: "fail" });
  }
  const verification = record.verification;
  if (verification) steps.push(verification.outcome === "verified"
    ? { key: "verified", label: "Booking independently verified", at: verification.checkedAt, state: "ok" }
    : { key: "verified", label: "Booking not verified", detail: verification.explanation, at: verification.checkedAt, state: "fail" });
  const notice = record.teamNotice;
  if (notice) {
    const team = notice.teamName ?? "the team";
    if (notice.status === "sent") steps.push({ key: "team", label: "Cleaning team notified", detail: `Text sent to ${team}${notice.phoneLast4 ? ` · phone ending ${notice.phoneLast4}` : ""}`, at: notice.at, state: "ok" });
    else if (notice.status === "uncertain" || notice.status === "sending") steps.push({ key: "team", label: "Team text may have been sent", detail: `Check with ${team}`, at: notice.at, state: "warn" });
    else if (notice.status === "failed" || notice.status === "not_sent") steps.push({ key: "team", label: "Cleaning team not notified", detail: notice.error, at: notice.at, state: "fail" });
  }
  // Book again by text: the team it got (or why not), and the usual booking confirmation text instead of a separate one.
  const made = record.request.type === "book_again" ? record.execution?.bookAgain : undefined;
  if (made) {
    // No team is normal for a new booking (owner, 2026-12-01): shown as a plain step, never as a problem.
    steps.push(made.teamName ? { key: "team", label: "Cleaning team assigned", detail: made.teamName, at: execution!.at, state: "ok" }
      : { key: "schedule", label: "On the schedule (Unassigned)", detail: null, at: execution!.at, state: "ok" });
    if (record.verification?.outcome === "verified") steps.push({ key: "customer", label: "Booking confirmation sent to the customer", detail: "The usual booking confirmation text",
      at: record.confirmation?.at ?? null, state: "ok" });
    return steps;
  }
  const confirmation = record.confirmation;
  if (confirmation && record.status !== "proposed") {
    if (confirmation.status === "sent") steps.push({ key: "customer", label: "Customer confirmation sent", detail: confirmation.by && confirmation.by.id !== "leadflow-ai" ? `by ${confirmation.by.name}` : null, at: confirmation.at, state: "ok" });
    else if (confirmation.status === "uncertain" || confirmation.status === "sending") steps.push({ key: "customer", label: "Customer confirmation may have been sent", at: confirmation.at, state: "warn" });
    else if (confirmation.status === "ready") steps.push({ key: "customer", label: "Customer confirmation not sent", state: "fail" });
  }
  return steps;
}

/** Plays a completion's entrance once per browser and surface, and only while the completion is new (30 minutes):
 * never again on refresh, and not when an older completion is opened. Without browser storage: no animation. */
const SEEN_KEY = "instinct-completion-seen-v1", NEW_FOR_MS = 30 * 60_000;
export function useInstinctReveal(key: string, at: number | null | undefined): boolean {
  const [play, setPlay] = useState(false);
  useEffect(() => {
    if (!at || Date.now() - at > NEW_FOR_MS) return;
    try {
      const seen: string[] = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? "[]");
      if (Array.isArray(seen) && seen.includes(key)) return;
      window.localStorage.setItem(SEEN_KEY, JSON.stringify([...(Array.isArray(seen) ? seen : []).slice(-150), key]));
      setPlay(true);
    } catch { /* storage unavailable: no animation rather than one on every refresh */ }
  }, [key, at]);
  return play;
}

const StepIcon = ({ state }: { state: InstinctStep["state"] }) => state === "ok" ? <Check aria-hidden="true" /> : state === "warn" ? <CircleAlert aria-hidden="true" /> : <X aria-hidden="true" />;
const toneWord = (state: InstinctState) => state.tone === "handled" ? "Handled by Instinct" : state.tone === "partial" ? "Partially handled by Instinct" : "Not completed by Instinct";

/** Collapsed card in the task sidebar ("queue") and in the Command Chat feed ("stream"). Review opens the task. */
export function InstinctCompactCard({ task, state, placement, now = Date.now(), onReview }: {
  task: CustomerTask; state: InstinctState; placement: "queue" | "stream"; now?: number; onReview: () => void;
}) {
  const { record, run, tone, reviewed } = state;
  const change = instinctChange(record);
  const name = task.customerName || "Customer";
  const at = run.completedAt ?? run.at;
  const reveal = useInstinctReveal(`${placement}:${task.id}:${run.at}`, at);
  const outstanding = run.remaining.length;
  if (placement === "queue") return <div className={`ici-compact ici-${tone}${reveal ? " ici-reveal" : ""}`}>
    <div className="ici-compact-top"><strong>{name}</strong><time dateTime={new Date(at).toISOString()} title={dayClock(at)}>{instinctAge(at, now)}</time></div>
    <p className="ici-compact-action">{change.action}</p>
    <p className="ici-compact-change">{change.line}</p>
    {tone !== "handled" && outstanding > 0 && <p className="ici-compact-todo"><AlertTriangle aria-hidden="true" /><span>{run.remaining[0]}</span></p>}
    <div className="ici-compact-foot">
      <span className="ici-brand"><Sparkles aria-hidden="true" />{toneWord(state)}{reviewed && <span className="ici-reviewed"><Check aria-hidden="true" />Reviewed</span>}</span>
      <button type="button" className="ici-review" onClick={onReview} aria-label={`Review task: ${task.title}`}>Review<ArrowUpRight aria-hidden="true" /></button>
    </div>
  </div>;
  const steps = instinctSteps(record);
  const verified = steps.find(step => step.key === "verified"), customer = steps.find(step => step.key === "customer"), team = steps.find(step => step.key === "team");
  const chips = [
    verified && { key: "verified", state: verified.state, text: verified.state === "ok" ? "Verified" : "Not verified" },
    customer && { key: "customer", state: customer.state, text: customer.state === "ok" ? "Customer notified" : customer.state === "warn" ? "Customer may have been notified" : "Customer not notified" },
    // Book again assigns a team (nobody is texted): "Team assigned", or "No team yet".
    team && { key: "team", state: team.state, text: record.request.type === "book_again" ? (team.state === "ok" ? "Team assigned" : "No team yet")
      : team.state === "ok" ? "Team notified" : team.state === "warn" ? "Team may have been notified" : "Team not notified" },
  ].filter(Boolean) as Array<{ key: string; state: InstinctStep["state"]; text: string }>;
  return <div className={`ici-chat ici-${tone}${reveal ? " ici-reveal" : ""}`}>
    <div className="ici-chat-top">
      <span className="ici-chat-icon" aria-hidden="true"><Sparkles /></span>
      <div className="ici-chat-heading"><small>Instinct AI</small>
        <strong>{tone === "handled" ? "Consider it handled." : tone === "partial" ? "Partially handled." : "Couldn't complete this."}</strong></div>
      <time dateTime={new Date(at).toISOString()} title={dayClock(at)}>{instinctAge(at, now)}</time>
    </div>
    <p className="ici-chat-title">{name} — {change.action}</p>
    <p className="ici-chat-change">{change.line}</p>
    {tone !== "handled" && outstanding > 0 && <p className="ici-compact-todo"><AlertTriangle aria-hidden="true" /><span>Needs staff: {run.remaining[0]}{outstanding > 1 ? ` (+${outstanding - 1} more)` : ""}</span></p>}
    <div className="ici-chat-foot">
      <ul className="ici-chips">{chips.map(chip => <li key={chip.key} className={`ici-chip ici-chip-${chip.state}`}><StepIcon state={chip.state} />{chip.text}</li>)}
        {reviewed && <li className="ici-chip ici-chip-reviewed"><Check aria-hidden="true" />Reviewed</li>}</ul>
      <button type="button" className="ici-review" onClick={onReview} aria-label={`View details: ${task.title}`}>View details<ChevronRight aria-hidden="true" /></button>
    </div>
  </div>;
}

/** Expanded task: the autonomous execution, step by step, above the existing booking-change card and its controls. */
export function InstinctCompletionDetail({ task, state }: { task: CustomerTask; state: InstinctState }) {
  const { record, run, tone, reviewed } = state;
  const change = instinctChange(record, true);
  const steps = instinctSteps(record);
  const reveal = useInstinctReveal(`detail:${task.id}:${run.at}`, run.completedAt ?? run.at);
  const request = task.sourceText?.trim();
  const heading = tone === "handled" ? "Consider it handled." : tone === "partial" ? "Partially handled by Instinct" : "Instinct couldn't complete this";
  return <section className={`ici-detail ici-${tone}${reveal ? " ici-reveal" : ""}`} role="status" aria-label="Instinct autonomous execution">
    <header className="ici-detail-head">
      <span className="ici-detail-icon" aria-hidden="true"><Sparkles /></span>
      <div><small>Autonomous execution</small><h4>{heading}</h4></div>
    </header>
    {request && <div className="ici-request"><span>Customer request</span><p>“{request}”</p></div>}
    <div className="ici-action">
      <span>{record.execution ? "Completed action" : "Requested action"}</span>
      <strong>{change.action}</strong>
      {(change.before || change.after) && <div className="ici-compare">
        {change.before && <div className="ici-before"><small>Before</small><span>{change.before}</span></div>}
        {change.before && change.after && <ArrowRight className="ici-compare-arrow" aria-hidden="true" />}
        {change.after && <div className="ici-after"><small>{record.execution ? "After" : "Requested"}</small><span>{change.after}</span></div>}
      </div>}
    </div>
    <ol className="ici-steps" aria-label="Execution timeline">
      {steps.map((step, index) => <li key={step.key} className={`ici-step ici-step-${step.state}`} style={{ ["--i" as string]: index }}>
        <span className="ici-step-mark"><StepIcon state={step.state} /></span>
        <div><span>{step.label}</span>{step.detail && <small>{step.detail}</small>}</div>
        {step.at ? <time dateTime={new Date(step.at).toISOString()} title={dayClock(step.at)}>{clock(step.at)}</time> : null}
      </li>)}
    </ol>
    {run.remaining.length > 0 && <div className="ici-todo"><span>{tone === "failed" ? "Why it stopped" : "Still needs staff"}</span>
      <ul>{run.remaining.map((line, index) => <li key={index}>{line}</li>)}</ul></div>}
    <p className={`ici-review-state${reviewed ? " is-reviewed" : ""}`}>
      {reviewed ? <><Check aria-hidden="true" />Reviewed and marked done by {task.completedBy?.name ?? "staff"}{task.completedAt ? ` · ${dayClock(task.completedAt)}` : ""}</>
        : tone === "handled" ? <>Awaiting staff review · Everything above is already done. Review it, then use Mark done. Nothing is done or sent again.</>
        : <>Awaiting staff action · Finish the items above, then use Mark done.</>}
    </p>
    <p className="ici-signature">{run.completedAt ? `Completed ${dayClock(run.completedAt)}` : `Stopped ${dayClock(run.at)}`} · Instinct</p>
  </section>;
}

/** Work Instinct did and checked without a booking change (cleaner texts, YES confirmations; owner 2026-12-05): every item
 * is ticked by LeadFlow AI. Returns when it finished, or null. */
export function instinctHandledAt(task: CustomerTask): number | null {
  if (!task.items.length || !task.items.every(item => item.completedBy?.id === LEADFLOW_AI_ACTOR.id && item.completedAt !== null)) return null;
  return Math.max(...task.items.map(item => item.completedAt!));
}

/** Collapsed "Handled by Instinct" card for that work: what came in, what Instinct replied, and what it recorded or sent.
 * It stays under Open until staff mark it done; Review opens the task. */
export function InstinctWorkCard({ task, at, placement, now = Date.now(), onReview }: {
  task: CustomerTask; at: number; placement: "queue" | "stream"; now?: number; onReview: () => void;
}) {
  const name = task.customerName || "Customer";
  const reviewed = task.status === "done";
  const reveal = useInstinctReveal(`${placement}:work:${task.id}`, at);
  const lines = <>
    <p className="ici-compact-action cct-clamp">“{task.sourceText}”</p>
    {task.reply.text && <p className="ici-compact-action cct-clamp">Replied: {task.reply.text}</p>}
    {task.items.map(item => <p key={item.id} className={placement === "queue" ? "ici-compact-change" : "ici-chat-change"}><Check aria-hidden="true" /><span>{item.title}</span></p>)}
  </>;
  if (placement === "queue") return <div className={`ici-compact ici-handled${reveal ? " ici-reveal" : ""}`}>
    <div className="ici-compact-top"><strong>{name}</strong><time dateTime={new Date(at).toISOString()} title={dayClock(at)}>{instinctAge(at, now)}</time></div>
    <p className="ici-compact-action">{task.title}</p>
    {lines}
    <div className="ici-compact-foot">
      <span className="ici-brand"><Sparkles aria-hidden="true" />Handled by Instinct{reviewed && <span className="ici-reviewed"><Check aria-hidden="true" />Reviewed</span>}</span>
      <button type="button" className="ici-review" onClick={onReview} aria-label={`Review task: ${task.title}`}>Review<ArrowUpRight aria-hidden="true" /></button>
    </div>
  </div>;
  return <div className={`ici-chat ici-handled${reveal ? " ici-reveal" : ""}`}>
    <div className="ici-chat-top">
      <span className="ici-chat-icon" aria-hidden="true"><Sparkles /></span>
      <div className="ici-chat-heading"><small>Instinct AI</small><strong>Consider it handled.</strong></div>
      <time dateTime={new Date(at).toISOString()} title={dayClock(at)}>{instinctAge(at, now)}</time>
    </div>
    <p className="ici-chat-title">{name} — {task.title}</p>
    {lines}
    <div className="ici-chat-foot">
      <ul className="ici-chips">{reviewed && <li className="ici-chip ici-chip-reviewed"><Check aria-hidden="true" />Reviewed</li>}</ul>
      <button type="button" className="ici-review" onClick={onReview} aria-label={`View details: ${task.title}`}>View details<ChevronRight aria-hidden="true" /></button>
    </div>
  </div>;
}
