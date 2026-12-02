import { useEffect, useRef, useState } from "react";
import { Loader2, Pause, Play } from "lucide-react";
import { trpc } from "@/lib/trpc";
import "./instinct-pause-bar.css";

/**
 * The AI switch beside Command chat's typing box (owner-approved 2026-12-02).
 *  - AI on: one quiet line and "Pause AI".
 *  - Paused (a staff text in the last 3 hours, or "Pause AI"): who paused it, when it comes back on by itself, a thin
 *    countdown line, and one clear "Turn AI back on" button.
 *  - While you type: it says Instinct is holding its reply.
 * Shows nothing for team conversations, conversations without a phone, or when Instinct's text replies are switched off.
 */
const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const left = (ms: number) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
};

export function InstinctPauseBar({ phone, typing }: { phone: string | null | undefined; typing: boolean }) {
  const usable = Boolean(phone && phone.replace(/[^\d]/g, "").length >= 10);
  const utils = trpc.useUtils();
  const status = trpc.instinctPause.status.useQuery({ phone: phone ?? "" }, {
    enabled: usable, staleTime: 5_000, refetchInterval: 30_000, refetchOnWindowFocus: true, retry: 1,
  });
  const [error, setError] = useState("");
  const onDone = (data: NonNullable<typeof status.data>) => { setError(""); utils.instinctPause.status.setData({ phone: phone ?? "" }, data); };
  const pause = trpc.instinctPause.pause.useMutation({ onSuccess: onDone, onError: () => setError("Couldn't pause the AI. Please try again.") });
  const resume = trpc.instinctPause.resume.useMutation({ onSuccess: onDone, onError: () => setError("Couldn't turn the AI back on. Please try again.") });

  // A clock that ticks every 15 s so the time left stays current; the pause ending by itself refreshes the status.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 15_000); return () => window.clearInterval(timer); }, []);
  const data = status.data;
  const skew = data ? data.serverNow - (status.dataUpdatedAt || Date.now()) : 0;
  const remaining = data?.paused && data.pausedUntilMs ? data.pausedUntilMs - (now + skew) : 0;
  const paused = Boolean(data?.paused) && remaining > 0;
  useEffect(() => { if (data?.paused && remaining <= 0) void status.refetch(); }, [data?.paused, remaining <= 0]); // eslint-disable-line react-hooks/exhaustive-deps
  // The typing box empties right after a text is sent: check again shortly, so "AI paused" shows without a page refresh.
  const wasTyping = useRef(typing);
  useEffect(() => {
    const stopped = wasTyping.current && !typing;
    wasTyping.current = typing;
    if (!stopped || !usable) return;
    const timers = [1_200, 4_000].map(ms => window.setTimeout(() => void status.refetch(), ms));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [typing, usable]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!usable || !data || !data.instinctAnswersTexts) return null;
  const busy = pause.isPending || resume.isPending;
  const totalMs = (data.pauseHours || 3) * 3_600_000;

  if (paused) {
    const who = data.byName || "Staff";
    const reason = data.source === "button" ? `${who} paused it` : `${who} texted${data.source === "quo_app" ? " from Quo" : ""}`;
    return <section className="ipb ipb-paused" aria-label="AI paused for this customer">
      <span className="ipb-icon" aria-hidden="true"><Pause /></span>
      <span className="ipb-text" role="status" aria-live="polite">
        <b>AI paused <span className="ipb-dot">·</span> <span className="ipb-why">{reason}{data.pausedAtMs ? ` at ${clock(data.pausedAtMs)}` : ""}</span></b>
        <small>{error || `Instinct won't reply to this customer. Back on by itself at ${clock(data.pausedUntilMs!)} (${left(remaining)} left).`}</small>
      </span>
      <button type="button" className="ipb-resume" disabled={busy} onClick={() => resume.mutate({ phone: phone! })}>
        {resume.isPending ? <Loader2 className="ipb-spin" aria-hidden="true" /> : <Play aria-hidden="true" />}
        {resume.isPending ? "Turning on…" : "Turn AI back on"}
      </button>
      <i className="ipb-progress" aria-hidden="true" style={{ transform: `scaleX(${Math.min(1, Math.max(0, remaining / totalMs))})` }} />
    </section>;
  }

  const resumedRecently = data.resumedAtMs && data.resumedByName && now + skew - data.resumedAtMs < 10 * 60_000;
  return <section className={`ipb ipb-on${typing ? " ipb-typing" : ""}`} aria-label="AI is answering this customer">
    <span className="ipb-live" aria-hidden="true" />
    <span className="ipb-text" role="status" aria-live="polite">
      <b>{typing ? <>Instinct is holding its reply while you type<span className="ipb-ellipsis" aria-hidden="true"><i /><i /><i /></span></> : "Instinct is answering this customer"}</b>
      <small>{error || (typing ? `Sending your text pauses the AI for ${data.pauseHours || 3} hours.`
        : resumedRecently ? `${data.resumedByName} turned it back on at ${clock(data.resumedAtMs!)}.` : `Any text you send pauses it for ${data.pauseHours || 3} hours.`)}</small>
    </span>
    <button type="button" className="ipb-pause" disabled={busy} onClick={() => pause.mutate({ phone: phone! })}>
      {pause.isPending ? <Loader2 className="ipb-spin" aria-hidden="true" /> : <Pause aria-hidden="true" />}
      {pause.isPending ? "Pausing…" : "Pause AI"}
    </button>
  </section>;
}

/**
 * Tells LeadFlow while staff are typing to this customer, so a reply Instinct has ready waits. Sent at most every 2.5 s while
 * the text changes; "stopped" when the box is emptied (after sending) or the conversation closes. Failures are ignored.
 */
export function useInstinctTypingSignal(phone: string | null | undefined, draft: string) {
  const typing = trpc.instinctPause.typing.useMutation({ onError: () => undefined });
  const send = useRef(typing.mutate);
  send.current = typing.mutate;
  const lastSent = useRef(0), active = useRef(false);
  const usable = Boolean(phone && phone.replace(/[^\d]/g, "").length >= 10);
  useEffect(() => {
    if (!usable) return;
    const hasText = draft.trim().length > 0, now = Date.now();
    if (hasText && (!active.current || now - lastSent.current >= 2_500)) { lastSent.current = now; active.current = true; send.current({ phone: phone!, typing: true }); }
    else if (!hasText && active.current) { active.current = false; send.current({ phone: phone!, typing: false }); }
  }, [draft, phone, usable]);
  useEffect(() => () => { if (active.current && usable) { active.current = false; send.current({ phone: phone!, typing: false }); } }, [phone, usable]);
}
