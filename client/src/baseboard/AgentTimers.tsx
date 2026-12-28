/**
 * Under an AI teammate's reply when they set a timer for themselves (owner-approved 2026-12-20: "if you don't hear a
 * response in 5 minutes call the person"; server/maya/timers.ts): when they will check and what, with a Cancel button,
 * then how it went. The timers are in the message's metadata (agentTimers).
 *   ⏱ Maya checks at 3:07 PM: if Lisa hasn't texted back, call her      [Cancel]
 */
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { timerGist } from "./doneReceiptModel";
import "./agent-timers.css";

export { timerGist };

export type AgentTimerView = { id: string; dueAt: number; check: string; status: "waiting" | "checking" | "done" | "cancelled" | "failed";
  note: string | null; by: string | null; firedAt: number | null };

const STATUSES = ["waiting", "checking", "done", "cancelled", "failed"];
/** A check still "checking" after this long was interrupted (the server restarted mid-check). */
const CHECK_STALE_MS = 30 * 60 * 1000;

/** The timers in a message's metadata, or an empty list (every other message). */
export function agentTimersFromMetadata(metadata: string | null | undefined): AgentTimerView[] {
  if (!metadata) return [];
  try {
    const timers = (JSON.parse(metadata) as { agentTimers?: unknown }).agentTimers;
    if (!Array.isArray(timers)) return [];
    return timers.flatMap((raw): AgentTimerView[] => {
      const timer = raw as Record<string, unknown>;
      if (typeof timer?.id !== "string" || typeof timer.dueAt !== "number" || typeof timer.check !== "string") return [];
      const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
      return [{ id: timer.id, dueAt: timer.dueAt, check: timer.check, status: STATUSES.includes(String(timer.status)) ? timer.status as AgentTimerView["status"] : "waiting",
        note: text(timer.note), by: text(timer.by), firedAt: typeof timer.firedAt === "number" ? timer.firedAt : null }];
    });
  } catch { return []; }
}

/** "3:07 PM" today, "Mon, Dec 21, 9:00 AM" on another day (New York time, as the office works). */
export function timerClock(ms: number, nowMs: number = Date.now()): string {
  const day = (value: number) => new Date(value).toLocaleDateString("en-US", { timeZone: "America/New_York" });
  const sameDay = day(ms) === day(nowMs);
  return new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit",
    ...(sameDay ? {} : { weekday: "short", month: "short", day: "numeric" }) });
}

/** The line shown for a timer in each state. */
export function timerLine(timer: AgentTimerView, teammate: string, nowMs: number = Date.now()): { mark: string; text: string } {
  switch (timer.status) {
    case "waiting": return { mark: "⏱", text: `${teammate} checks at ${timerClock(timer.dueAt, nowMs)}: ${timer.check}` };
    case "checking": return timer.firedAt && nowMs - timer.firedAt > CHECK_STALE_MS
      ? { mark: "⚠️", text: `The check at ${timerClock(timer.dueAt, nowMs)} didn't finish: ${timer.check}` }
      : { mark: "⏳", text: `${teammate} is checking now: ${timer.check}` };
    case "done": return { mark: "✅", text: `Checked at ${timerClock(timer.firedAt ?? timer.dueAt, nowMs)}: ${timer.check}` };
    case "cancelled": return { mark: "➖", text: `Cancelled${timer.by ? ` by ${timer.by}` : ""}: ${timer.check}` };
    default: return { mark: "⚠️", text: `${timer.note ?? "The check could not run"} (${timerClock(timer.dueAt, nowMs)}): ${timer.check}` };
  }
}

/** The card's title and status label for a timer in each state. */
export function timerHeadline(timer: AgentTimerView, teammate: string, nowMs: number = Date.now()): { title: string; label: string; tone: "wait" | "busy" | "ok" | "off" | "bad" } {
  const at = timerClock(timer.dueAt, nowMs);
  switch (timer.status) {
    case "waiting": return { title: `${teammate} checks back ${at}`, label: "Scheduled", tone: "wait" };
    case "checking": return timer.firedAt && nowMs - timer.firedAt > CHECK_STALE_MS
      ? { title: `The ${at} check didn't finish`, label: "Didn't finish", tone: "bad" }
      : { title: `${teammate} is checking now`, label: "Checking", tone: "busy" };
    case "done": return { title: `${teammate} checked at ${timerClock(timer.firedAt ?? timer.dueAt, nowMs)}`, label: "Done", tone: "ok" };
    case "cancelled": return { title: `Check-in cancelled${timer.by ? ` by ${timer.by}` : ""}`, label: "Cancelled", tone: "off" };
    default: return { title: timer.note && timer.note !== "The check could not run" ? `${timer.note} (${at})` : `The ${at} check couldn't run`, label: "Didn't run", tone: "bad" };
  }
}

export function AgentTimers({ messageId, teammate, timers }: { messageId: number; teammate: string; timers: AgentTimerView[] }) {
  const cancel = trpc.agentTimer.cancel.useMutation();
  const [cancelled, setCancelled] = useState<Record<string, true>>({});
  const [open, setOpen] = useState<Record<string, true>>({});
  const [error, setError] = useState<string | null>(null);
  if (!timers.length) return null;
  return <ul className="bb-agent-timers" aria-label={`${teammate}'s timers`}>
    {timers.map((timer) => {
      const shown = cancelled[timer.id] && timer.status === "waiting" ? { ...timer, status: "cancelled" as const, by: "you" } : timer;
      const head = timerHeadline(shown, teammate);
      const gist = timerGist(shown.check);
      const more = gist !== shown.check.trim();
      return <li key={timer.id} className={`bb-agent-timer-card is-${shown.status}`} data-tone={head.tone}>
        <div className="bb-agent-timer-head">
          <span className="bb-agent-timer-icon" aria-hidden="true">{head.tone === "bad" ? "!" : "⏱"}</span>
          <strong>{head.title}</strong>
          <em>{head.label}</em>
        </div>
        <p className="bb-agent-timer-gist">{gist}</p>
        {head.tone === "bad" && <p className="bb-agent-timer-help">Nobody checked this. A person needs to look.</p>}
        {(more || shown.status === "waiting") && <div className="bb-agent-timer-foot">
          {more && <button type="button" className="bb-agent-timer-more" aria-expanded={Boolean(open[timer.id])}
            onClick={() => setOpen((current) => { const next = { ...current }; if (next[timer.id]) delete next[timer.id]; else next[timer.id] = true; return next; })}>
            {open[timer.id] ? "Hide details" : "Details"}</button>}
          {shown.status === "waiting" && <button type="button" className="bb-agent-timers-cancel" disabled={cancel.isPending}
            onClick={() => {
              setError(null);
              cancel.mutate({ messageId, timerId: timer.id }, {
                onSuccess: (result) => { if (result.cancelled) setCancelled((current) => ({ ...current, [timer.id]: true })); else setError(result.reason); },
                onError: () => setError("The timer could not be cancelled. Try again."),
              });
            }}>Cancel</button>}
        </div>}
        {more && open[timer.id] && <p className="bb-agent-timer-full">{shown.check}</p>}
      </li>;
    })}
    {error && <li className="bb-agent-timers-error" role="alert">{error}</li>}
  </ul>;
}
