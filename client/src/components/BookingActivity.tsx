// Booking activity history (owner-approved 2026-11-30): staff only, read-only. Newest first, grouped by day, with filters.
import { useState, type ReactNode } from "react";
import { Bell, CalendarClock, CalendarDays, Clock, Database, DollarSign, Lock, PackagePlus, Plus, RotateCcw, Sparkles, StickyNote, Users, XCircle } from "lucide-react";
import { trpc } from "@/lib/trpc";
import "./booking-activity.css";

type Filter = "all" | "staff" | "ai" | "notes" | "schedule";
type Entry = { key: string; at: number; category: string; actorType: string; actor: string; approvedBy?: string | null; title: string; lines: string[];
  appointment: { date: string; time: string | null } | null; scope: string | null; reason: string | null; source: string | null; privateNote?: boolean };
const FILTERS: Array<[Filter, string]> = [["all", "All"], ["staff", "Staff"], ["ai", "AI"], ["notes", "Notes"], ["schedule", "Scheduling"]];
const matches = (entry: Entry, filter: Filter) => filter === "all"
  || (filter === "staff" && (entry.actorType === "staff" || entry.actorType === "ai_approved"))
  || (filter === "ai" && (entry.actorType === "ai" || entry.actorType === "ai_approved"))
  || (filter === "notes" && entry.category === "notes")
  || (filter === "schedule" && (entry.category === "schedule" || entry.category === "cancel"));

const fullDate = (at: number | null | undefined) => at ? new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Not recorded";
const clock = (at: number) => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const dayKey = (at: number) => new Date(at).toDateString();
const dayHeading = (at: number) => {
  const today = new Date(), day = new Date(at);
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (day.toDateString() === today.toDateString()) return "Today";
  if (day.toDateString() === yesterday.toDateString()) return "Yesterday";
  return day.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(day.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
};
const dateLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const timeLabel = (time: string | null | undefined) => {
  if (!time || !/^\d{2}:\d{2}/.test(time)) return "";
  const [h, m] = time.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join("") || "?";

/** The colour family and icon of an entry. */
function look(entry: Entry): { tone: string; icon: ReactNode } {
  const size = 14;
  if (entry.privateNote) return { tone: "amber", icon: <Lock size={size} /> };
  if (entry.actorType === "ai" || entry.actorType === "ai_approved") return { tone: "violet", icon: <Sparkles size={size} /> };
  if (/reinstated/i.test(entry.title)) return { tone: "green", icon: <RotateCcw size={size} /> };
  switch (entry.category) {
    case "cancel": return { tone: "red", icon: <XCircle size={size} /> };
    case "price": return { tone: "green", icon: <DollarSign size={size} /> };
    case "extras": return { tone: "green", icon: <PackagePlus size={size} /> };
    case "team": return { tone: "teal", icon: <Users size={size} /> };
    case "notes": return { tone: "amber", icon: <StickyNote size={size} /> };
    case "notification": return { tone: "slate", icon: <Bell size={size} /> };
    case "import": return { tone: "slate", icon: <Database size={size} /> };
    case "booking": return entry.title === "Booking created" ? { tone: "green", icon: <Plus size={size} /> } : { tone: "blue", icon: <CalendarClock size={size} /> };
    default: return { tone: "blue", icon: <CalendarClock size={size} /> };
  }
}

/** Who did it, as a small chip. */
function Who({ entry }: { entry: Entry }) {
  if (entry.actorType === "ai") return <span className="ba-chip ai"><Sparkles size={10} />Instinct AI</span>;
  if (entry.actorType === "ai_approved") return <><span className="ba-chip ai"><Sparkles size={10} />Instinct AI</span><span className="ba-approved">approved by</span><span className="ba-chip staff"><i>{initials(entry.approvedBy ?? "")}</i>{entry.approvedBy}</span></>;
  if (entry.actorType === "staff") return <span className="ba-chip staff"><i>{initials(entry.actor)}</i>{entry.actor}</span>;
  if (entry.actorType === "customer") return <span className="ba-chip customer">{entry.actor === "Customer" ? "Customer" : `${entry.actor} · customer`}</span>;
  if (entry.actorType === "launch27") return <span className="ba-chip system">Launch27 import</span>;
  return <span className="ba-chip system">{entry.actor}</span>;
}

/** One detail line: "Label: old → new" is shown with the old value crossed out; a list of dates as chips. */
function Line({ text }: { text: string }) {
  const dates = text.match(/[A-Z][a-z]{2} \d{1,2}, \d{4}/g);
  if (dates && dates.length > 1 && text.replace(/[A-Z][a-z]{2} \d{1,2}, \d{4}/g, "").replace(/[,\s]/g, "") === "")
    return <span className="ba-dates">{dates.map(date => <span key={date}>{date.replace(/, \d{4}$/, "")}</span>)}</span>;
  const arrow = text.indexOf(" → ");
  if (arrow > 0) {
    const colon = text.lastIndexOf(": ", arrow);
    const label = colon > 0 ? text.slice(0, colon) : null;
    const before = text.slice(colon > 0 ? colon + 2 : 0, arrow), after = text.slice(arrow + 3);
    return <span className="ba-line ba-diff">{label && <em>{label}</em>}<s>{before}</s><span className="ba-arrow">→</span><b>{after}</b></span>;
  }
  return <span className="ba-line">{text}</span>;
}

export function BookingActivityPanel({ bookingId }: { bookingId: number }) {
  const query = trpc.bookings.activity.useQuery({ bookingId }, { staleTime: 5_000 });
  const [filter, setFilter] = useState<Filter>("all");
  const data = query.data;
  const all = (data?.entries ?? []) as Entry[];
  const entries = all.filter(entry => matches(entry, filter));
  const groups: Array<{ key: string; heading: string; items: Entry[] }> = [];
  for (const entry of entries) {
    const key = dayKey(entry.at);
    if (groups.at(-1)?.key !== key) groups.push({ key, heading: dayHeading(entry.at), items: [] });
    groups.at(-1)!.items.push(entry);
  }
  return (
    <section className="ba-panel" aria-label="Booking activity">
      {query.isLoading ? <p className="ba-muted">Loading activity…</p> : query.isError || !data ? <p className="ba-error">Activity could not be loaded. Close and reopen the booking.</p> : <>
        <dl className="ba-origin">
          <div><dt><Database size={12} />Booking source</dt><dd>{data.origin.source}</dd></div>
          <div><dt><Users size={12} />Originally booked by</dt><dd className={data.origin.bookedBy ? "" : "missing"}>{data.origin.bookedBy ?? "Not recorded"}</dd></div>
          <div><dt><CalendarDays size={12} />Booked on</dt><dd className={data.origin.createdAt ? "" : "missing"}>{fullDate(data.origin.createdAt)}</dd></div>
          {data.migrated && <div><dt><Clock size={12} />Imported from Launch27</dt><dd>{fullDate(data.origin.importedAt)}{data.origin.importedBy ? <small> · by {data.origin.importedBy}</small> : null}</dd></div>}
        </dl>
        <div className="ba-filters" role="tablist" aria-label="Filter activity">
          {FILTERS.map(([value, label]) => {
            const count = all.filter(entry => matches(entry, value)).length;
            return <button key={value} type="button" role="tab" aria-selected={filter === value} onClick={() => setFilter(value)}>{label}<span>{count}</span></button>;
          })}
        </div>
        {entries.length === 0 ? <p className="ba-empty">No activity{filter === "all" ? " recorded yet" : " for this filter"}.</p> : (
          <div className="ba-timeline">
            {groups.map(group => (
              <section key={group.key} className="ba-day" aria-label={group.heading}>
                <h4>{group.heading}</h4>
                <ol>
                  {group.items.map(entry => {
                    const { tone, icon } = look(entry);
                    return (
                      <li key={entry.key} className={`ba-entry tone-${tone}`}>
                        <span className="ba-dot" aria-hidden="true">{icon}</span>
                        <div className="ba-card">
                          <div className="ba-head">
                            <strong>{entry.title}</strong>
                            {entry.privateNote && <span className="ba-private"><Lock size={9} />Private</span>}
                            <time title={fullDate(entry.at)}>{clock(entry.at)}</time>
                          </div>
                          <div className="ba-meta"><Who entry={entry} />{entry.source && <span className="ba-source">{entry.source}</span>}</div>
                          {(entry.appointment?.date || entry.scope) && (
                            <div className="ba-pills">
                              {entry.appointment?.date && <span className="ba-pill appt"><CalendarDays size={11} />{dateLabel(entry.appointment.date)}{entry.appointment.time ? ` · ${timeLabel(entry.appointment.time)}` : ""}</span>}
                              {entry.scope && <span className="ba-pill">{entry.scope}</span>}
                            </div>
                          )}
                          {entry.lines.length > 0 && <div className="ba-lines">{entry.lines.map((line, index) => <Line key={index} text={line} />)}</div>}
                          {entry.reason && <p className="ba-reason">“{entry.reason.replace(/^"|"$/g, "")}”</p>}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        )}
      </>}
    </section>
  );
}
