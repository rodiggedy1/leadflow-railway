/**
 * Team availability icon (owner, 2026-12-16): a small calendar button in the Command Chat header. It pulses when a cleaner
 * texted that they're off, available again or starting at a different time, and nobody here has looked yet. Clicking it shows
 * the team, what they said and what LeadFlow recorded on the schedule (last 14 days). Read-only; "seen" is kept per browser.
 */
import { useEffect, useRef, useState } from "react";
import { CalendarDays, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import "./command-chat-team-availability.css";

const SEEN_KEY = "ccc-team-availability-seen";
const readSeen = () => { try { return Number(window.localStorage.getItem(SEEN_KEY)) || 0; } catch { return 0; } };
const writeSeen = (id: number) => { try { window.localStorage.setItem(SEEN_KEY, String(id)); } catch { /* per-browser convenience only */ } };
const when = (ms: number) => ms ? new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

export function TeamAvailabilityButton() {
  const { data: notes = [] } = trpc.opsChat.teamAvailabilityNotes.useQuery(undefined, { refetchInterval: 60_000, retry: false, staleTime: 30_000 });
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(readSeen);
  const ref = useRef<HTMLDivElement>(null);
  const newest = notes.reduce((max, note) => Math.max(max, note.taskId), 0);
  const unseen = notes.filter(note => note.taskId > seen).length;
  const needsStaff = notes.filter(note => note.needsStaff).length;
  useEffect(() => {
    if (!open) return;
    if (newest > seen) { writeSeen(newest); setSeen(newest); }
    const close = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open, newest, seen]);
  const label = unseen ? `${unseen} new team availability note${unseen === 1 ? "" : "s"} from cleaners` : "Team availability from cleaners' texts";
  return (
    <div className="ccc-team-availability" ref={ref}>
      <button type="button" className={`ccc-team-availability-button${unseen ? " is-new" : ""}${needsStaff ? " needs-staff" : ""}`}
        aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <CalendarDays />{unseen > 0 && <b>{unseen}</b>}
      </button>
      {open && (
        <section className="ccc-team-availability-panel" role="dialog" aria-label="Team availability from cleaners' texts">
          <header><strong>Team availability</strong><small>From cleaners' texts · last 14 days</small>
            <button type="button" aria-label="Close" onClick={() => setOpen(false)}><X /></button></header>
          {notes.length === 0 ? <p className="ccc-team-availability-empty">No days off or start-time changes from cleaners yet.</p> : (
            <ul>{notes.map(note => (
              <li key={note.taskId} className={note.needsStaff ? "needs-staff" : undefined}>
                <div className="ccc-team-availability-meta"><b>{note.from ?? "Cleaner"}</b><time>{when(note.at)}</time>{note.needsStaff && <em>Needs staff</em>}</div>
                <blockquote>“{note.said}”</blockquote>
                <ol>{note.items.map((item, index) => <li key={index} className={item.done ? "is-done" : "is-open"}>{item.done ? "✓ " : "• "}{item.title}</li>)}</ol>
              </li>
            ))}</ul>
          )}
        </section>
      )}
    </div>
  );
}
