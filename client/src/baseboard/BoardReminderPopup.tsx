// Reminder popup on every Baseboard page (owner, 2026-12-19: "let's do reminders, but need a demo of the reminder popup
// when a reminder is due"). Same server calls and choices as the old Ops Chat popup (components/ReminderPopup.tsx):
// snooze 5 / 15 / 30 minutes or dismiss, and the same two-tone bell. The look follows the boards: the face of whoever set
// it (an AI teammate's picture, or the person's initials), the time, the text with tags in blue, and a link to the board.
import { ALERT_SOUNDS_OFF } from "@/lib/alertSounds";
import { useEffect, useRef, type ReactNode } from "react";
import { trpc } from "@/lib/trpc";
import { BB_BOARDS } from "./shellModel";
import { teammatePhoto } from "./boardRoom";
import "./board-reminder.css";

export type DueReminder = { id: number; channel: string; body: string; authorName: string; triggerAt: number };

const QUIET = { retry: false, refetchOnWindowFocus: false } as const;

/** The board a reminder was set on (its chat channel), or null when it is not one of the boards. */
export function reminderBoard(channel: string | null | undefined): { label: string; href: string } | null {
  const board = BB_BOARDS.find((entry) => entry.key === channel);
  return board ? { label: board.label, href: board.href } : null;
}

/** "3:05 PM" in New York time. */
export function reminderClock(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" });
}

/** The text with "@Full Name" tags marked, so they show blue as on the boards. */
function withTags(body: string): ReactNode[] {
  return body.split(/(@[A-Z][A-Za-z'-]*(?: [A-Z][A-Za-z'-]*)?)/).map((part, index) =>
    index % 2 === 1 ? <span key={index} className="bb-reminder-tag">{part}</span> : part);
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]?.toUpperCase() ?? "").join("") || "?";
}

function playBell() {
  if (ALERT_SOUNDS_OFF) return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const tone = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.35, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
      osc.start(start);
      osc.stop(start + duration);
    };
    tone(880, ctx.currentTime, 0.6);
    tone(660, ctx.currentTime + 0.35, 0.6);
  } catch { /* no sound available */ }
}

export function BoardReminderPopup() {
  // Checked every 30 seconds on every Baseboard page; only the signed-in person's own reminders come back.
  const due = trpc.opsChat.getDueReminders.useQuery(undefined, { ...QUIET, refetchInterval: 30_000 });
  const dismiss = trpc.opsChat.dismissReminder.useMutation({ onSuccess: () => due.refetch() });
  const snooze = trpc.opsChat.snoozeReminder.useMutation({ onSuccess: () => due.refetch() });

  const list = ((due.data as { reminders?: DueReminder[] } | undefined)?.reminders ?? []);
  const current = list[0] ?? null;
  const rang = useRef<number | null>(null);
  useEffect(() => {
    if (!current || rang.current === current.id) return;
    rang.current = current.id;
    playBell();
  }, [current]);

  if (!current) return null;
  const photo = teammatePhoto(current.authorName);
  const board = reminderBoard(current.channel);
  const busy = dismiss.isPending || snooze.isPending;

  return (
    <div className="bb-reminder" role="alertdialog" aria-labelledby="bb-reminder-title" aria-describedby="bb-reminder-body">
      <div className="bb-reminder-head">
        <span className="bb-reminder-bell" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M12 3a6 6 0 0 0-6 6v3.6L4.4 15.4A1 1 0 0 0 5.3 17h13.4a1 1 0 0 0 .9-1.6L18 12.6V9a6 6 0 0 0-6-6zm0 19a2.5 2.5 0 0 0 2.4-2h-4.8A2.5 2.5 0 0 0 12 22z" /></svg>
        </span>
        <span id="bb-reminder-title" className="bb-reminder-title">Reminder</span>
        <span className="bb-reminder-time">{reminderClock(current.triggerAt)}</span>
        <button type="button" className="bb-reminder-close" aria-label="Dismiss reminder" disabled={busy} onClick={() => dismiss.mutate({ reminderId: current.id })}>×</button>
      </div>
      <div className="bb-reminder-from">
        {photo ? <img className="bb-reminder-face" src={photo} alt="" /> : <span className="bb-reminder-face bb-reminder-initials" aria-hidden="true">{initials(current.authorName)}</span>}
        <span className="bb-reminder-who">
          <strong>{current.authorName}</strong>
          <span>{board ? `set this on ${board.label}` : "set this reminder"}</span>
        </span>
      </div>
      <p id="bb-reminder-body" className="bb-reminder-body">{withTags(current.body)}</p>
      <div className="bb-reminder-snooze" role="group" aria-label="Snooze">
        <span>Snooze</span>
        {[5, 15, 30].map((minutes) => (
          <button key={minutes} type="button" disabled={busy} onClick={() => snooze.mutate({ reminderId: current.id, minutes })}>{minutes} min</button>
        ))}
      </div>
      <div className="bb-reminder-actions">
        {board ? <a className="bb-reminder-open" href={board.href}>Open {board.label}</a> : <span />}
        <button type="button" className="bb-reminder-done" disabled={busy} onClick={() => dismiss.mutate({ reminderId: current.id })}>Done</button>
      </div>
      {list.length > 1 ? <p className="bb-reminder-more">{list.length - 1} more reminder{list.length - 1 === 1 ? "" : "s"} waiting</p> : null}
    </div>
  );
}
