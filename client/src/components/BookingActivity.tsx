// Booking activity history (owner-approved 2026-11-30): staff only, read-only. Newest first, compact, with filters.
import { useState } from "react";
import { Bell, CalendarClock, Database, DollarSign, Lock, PackagePlus, Plus, RotateCcw, Sparkles, StickyNote, Users, XCircle } from "lucide-react";
import { trpc } from "@/lib/trpc";
import "./booking-activity.css";

type Filter = "all" | "staff" | "ai" | "notes" | "schedule";
const FILTERS: Array<[Filter, string]> = [["all", "All"], ["staff", "Staff"], ["ai", "AI"], ["notes", "Notes"], ["schedule", "Scheduling"]];
const when = (at: number | null | undefined) => at ? new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Not recorded";
const dateLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const timeLabel = (time: string | null | undefined) => {
  if (!time || !/^\d{2}:\d{2}/.test(time)) return "";
  const [h, m] = time.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

function Icon({ entry }: { entry: any }) {
  const size = 14;
  if (entry.privateNote) return <Lock size={size} className="ba-icon private" />;
  if (entry.actorType === "ai" || entry.actorType === "ai_approved") return <Sparkles size={size} className="ba-icon ai" />;
  if (entry.title.includes("reinstated")) return <RotateCcw size={size} className="ba-icon ok" />;
  switch (entry.category) {
    case "cancel": return <XCircle size={size} className="ba-icon cancel" />;
    case "price": return <DollarSign size={size} className="ba-icon ok" />;
    case "extras": return <PackagePlus size={size} className="ba-icon" />;
    case "team": return <Users size={size} className="ba-icon" />;
    case "notes": return <StickyNote size={size} className="ba-icon" />;
    case "notification": return <Bell size={size} className="ba-icon" />;
    case "import": return <Database size={size} className="ba-icon" />;
    case "booking": return entry.title === "Booking created" ? <Plus size={size} className="ba-icon ok" /> : <CalendarClock size={size} className="ba-icon" />;
    default: return <CalendarClock size={size} className="ba-icon" />;
  }
}
/** Who did it: the staff member, Instinct AI (and the staff member who approved it), the customer, the system or the import. */
const who = (entry: { actorType: string; actor: string; approvedBy?: string | null }) =>
  entry.actorType === "ai_approved" ? `Instinct AI · approved by ${entry.approvedBy}`
    : entry.actorType === "customer" && entry.actor !== "Customer" ? `${entry.actor} (customer)` : entry.actor;

export function BookingActivityPanel({ bookingId }: { bookingId: number }) {
  const query = trpc.bookings.activity.useQuery({ bookingId }, { staleTime: 5_000 });
  const [filter, setFilter] = useState<Filter>("all");
  const data = query.data;
  const entries = (data?.entries ?? []).filter(entry => filter === "all"
    || (filter === "staff" && (entry.actorType === "staff" || entry.actorType === "ai_approved"))
    || (filter === "ai" && (entry.actorType === "ai" || entry.actorType === "ai_approved"))
    || (filter === "notes" && entry.category === "notes")
    || (filter === "schedule" && (entry.category === "schedule" || entry.category === "cancel")));
  return (
    <section className="ba-panel" aria-label="Booking activity">
      {query.isLoading ? <p className="ba-muted">Loading activity…</p> : query.isError || !data ? <p className="ba-error">Activity could not be loaded. Close and reopen the booking.</p> : <>
        <dl className="ba-origin">
          <div><dt>Booking source</dt><dd>{data.origin.source}</dd></div>
          <div><dt>Originally booked by</dt><dd>{data.origin.bookedBy ?? "Not recorded"}</dd></div>
          <div><dt>Booked on</dt><dd>{when(data.origin.createdAt)}</dd></div>
          {data.migrated && <div><dt>Imported from Launch27</dt><dd>{when(data.origin.importedAt)}{data.origin.importedBy ? ` · ${data.origin.importedBy}` : ""}</dd></div>}
        </dl>
        <div className="ba-filters" role="tablist" aria-label="Filter activity">
          {FILTERS.map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={filter === value} onClick={() => setFilter(value)}>{label}</button>
          ))}
        </div>
        {entries.length === 0 ? <p className="ba-muted">No activity{filter === "all" ? " recorded yet" : " for this filter"}.</p> : (
          <ol className="ba-timeline">
            {entries.map(entry => (
              <li key={entry.key} className={`ba-entry ${entry.actorType}`}>
                <Icon entry={entry} />
                <div className="ba-body">
                  <strong>{entry.title}{entry.privateNote && <small className="ba-private">Private</small>}</strong>
                  <span className="ba-meta">
                    {who(entry)}{" · "}{when(entry.at)}{entry.source ? ` · ${entry.source}` : ""}
                  </span>
                  {entry.appointment?.date && <span className="ba-line ba-appointment">Appointment: {dateLabel(entry.appointment.date)}{entry.appointment.time ? `, ${timeLabel(entry.appointment.time)}` : ""}</span>}
                  {entry.lines.map((line, index) => <span key={index} className="ba-line">{line}</span>)}
                  {entry.scope && <span className="ba-line ba-scope">Scope: {entry.scope}</span>}
                  {entry.reason && <span className="ba-line">Reason: {entry.reason}</span>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </>}
    </section>
  );
}
