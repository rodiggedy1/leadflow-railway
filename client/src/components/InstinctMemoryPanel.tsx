import { useState } from "react";
import { Check, ChevronDown, History, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import "./instinct-memory-panel.css";

/**
 * Instinct memory (owner-approved Step 2, 2026-12-17): what the memory reader has stored about this person — commitments
 * and obligations, preferences and restrictions, decisions and changes, customer and property facts — each with the exact
 * words it came from, where it applies (standing, one appointment, one property, temporary) and, for closed items, why.
 * Read-only except two buttons: Done (a promise or owed item is finished) and Wrong (the item is not true).
 * Nothing shows when nothing is stored. Instinct does not use these items yet (that is Step 3).
 */
type Item = {
  id: number; memoryType: string; scopeKind: string; visitDate: string | null; addressText: string | null; statement: string; aboutOther: string | null;
  temporary?: boolean; owedBy?: string | null; statusEvidence?: string | null;
  evidenceQuote: string; sourceKind: string; saidBy: string; saidByName: string | null; saidAtMs: number; status: string; statusReason: string | null;
  statusChangedAtMs: number | null; statusChangedBy: string | null; dueAtMs: number | null; validUntilMs: number | null;
};

/** The four categories; items stored before them keep their old labels. */
const TYPE_LABEL: Record<string, string> = {
  commitment: "Commitment", preference: "Preference", decision: "Decision", fact: "Fact",
  obligation: "We owe", restriction: "Rule", exception: "One-off change", access: "Access", identity: "Who's who",
};
const isPromise = (type: string) => type === "commitment" || type === "obligation";
function typeLabel(item: Item): string {
  if (item.memoryType === "commitment" && item.owedBy === "us") return "We promised";
  if (item.memoryType === "commitment" && item.owedBy === "them") return "They agreed";
  return TYPE_LABEL[item.memoryType] ?? item.memoryType;
}
const SAID_BY_LABEL: Record<string, string> = {
  customer: "customer", cleaner: "cleaner", staff: "staff", instinct: "Instinct", auto_text: "automatic text", phone_ai: "phone AI", other_ai: "AI", unknown: "our side",
};
const SOURCE_LABEL: Record<string, string> = { sms: "text", call: "call", note: "note", booking_change: "booking change" };
const STATUS_LABEL: Record<string, string> = { fulfilled: "Done", expired: "Expired", superseded: "Replaced", disputed: "Marked wrong" };
const fmtDate = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" }).format(new Date(ms));
const fmtDateTime = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const visitDay = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));

function scopeLabel(item: Item): string {
  switch (item.scopeKind) {
    case "visit": return item.visitDate ? `Visit ${visitDay(item.visitDate)} only` : "One visit";
    case "booking": return "Their regular schedule";
    case "address": return item.addressText ? `At ${item.addressText}` : "Property not identified";
    case "conversation": return "This conversation";
    default: return "Standing";
  }
}
function timingLabel(item: Item): string | null {
  if (item.scopeKind === "visit" || isPromise(item.memoryType)) return null;
  if (item.validUntilMs !== null && (item.temporary || item.scopeKind !== "visit")) return `Until ${fmtDate(item.validUntilMs)}`;
  if (item.temporary) return "Temporary (end not stated)";
  return null;
}

export function InstinctMemoryPanel(props: { sessionId: number; bookingId?: undefined; tone?: "dark" | "light" } | { bookingId: number; sessionId?: undefined; tone?: "dark" | "light" }) {
  const [open, setOpen] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = { staleTime: 60_000, retry: false, refetchOnWindowFocus: false } as const;
  const byConversation = trpc.instinctMemory.forConversation.useQuery({ sessionId: props.sessionId ?? 0 }, { ...options, enabled: (props.sessionId ?? 0) > 0 });
  const byBooking = trpc.instinctMemory.forBooking.useQuery({ bookingId: props.bookingId ?? 0 }, { ...options, enabled: (props.bookingId ?? 0) > 0 });
  const query = props.sessionId ? byConversation : byBooking;
  const markConversation = trpc.instinctMemory.markFromConversation.useMutation();
  const markBooking = trpc.instinctMemory.markFromBooking.useMutation();
  const busy = markConversation.isPending || markBooking.isPending;
  const data = query.data;
  if (!data || (data.open.length === 0 && data.closed.length === 0)) return null;
  const openItems = data.open as Item[];
  const closedItems = data.closed as Item[];
  const overdue = new Set<number>(data.overdueIds);
  const summary = [`${openItems.length} open ${openItems.length === 1 ? "item" : "items"}`, overdue.size ? `${overdue.size} overdue` : null,
    openItems.some(i => isPromise(i.memoryType)) && !overdue.size ? "commitments open" : null].filter(Boolean).join(" · ");

  const mark = async (id: number, action: "done" | "wrong") => {
    setError(null);
    try {
      if (props.sessionId) await markConversation.mutateAsync({ sessionId: props.sessionId, id, action });
      else if (props.bookingId) await markBooking.mutateAsync({ bookingId: props.bookingId, id, action });
      await query.refetch();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save."); }
  };

  const row = (item: Item, closed: boolean) => {
    const promise = isPromise(item.memoryType);
    const timing = timingLabel(item);
    return <li key={item.id} className={`imp-item${overdue.has(item.id) ? " imp-overdue" : ""}${closed ? " imp-closed" : ""}`}>
      <div className="imp-head">
        <em className={`imp-type imp-type-${item.memoryType}`}>{typeLabel(item)}</em>
        <span className="imp-scope">{scopeLabel(item)}</span>
        {timing && <span className="imp-scope">{timing}</span>}
        {overdue.has(item.id) && item.dueAtMs !== null && <span className="imp-due imp-due-late">Overdue since {fmtDateTime(item.dueAtMs)}</span>}
        {!overdue.has(item.id) && !closed && item.dueAtMs !== null && <span className="imp-due">Due {fmtDateTime(item.dueAtMs)}</span>}
        {closed && <span className="imp-state">{STATUS_LABEL[item.status] ?? item.status}{item.statusChangedBy ? ` · ${item.statusChangedBy}` : ""}</span>}
      </div>
      <p className="imp-statement">{item.statement}{item.aboutOther ? <span className="imp-about"> (about {item.aboutOther})</span> : null}</p>
      <blockquote className="imp-quote">“{item.evidenceQuote}”<small>{SAID_BY_LABEL[item.saidBy] ?? item.saidBy}{item.saidByName ? ` (${item.saidByName})` : ""} · {SOURCE_LABEL[item.sourceKind] ?? item.sourceKind} · {fmtDate(item.saidAtMs)}</small></blockquote>
      {closed && item.statusEvidence && /\[[^\]]+\]$/.test(item.statusEvidence) && <blockquote className="imp-quote">“{item.statusEvidence.replace(/\s*\[[^\]]+\]$/, "")}”<small>shows it is {STATUS_LABEL[item.status]?.toLowerCase() ?? item.status}</small></blockquote>}
      {!closed && <div className="imp-actions">
        {promise && <button type="button" disabled={busy} onClick={() => void mark(item.id, "done")} title="The commitment was kept"><Check aria-hidden="true" />Done</button>}
        <button type="button" disabled={busy} onClick={() => void mark(item.id, "wrong")} title="This is not true or was misread"><X aria-hidden="true" />Wrong</button>
      </div>}
    </li>;
  };

  return <section className={`imp imp-${props.tone ?? "dark"}${open ? " imp-open" : ""}`} aria-label="Instinct memory">
    <button type="button" className="imp-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <History aria-hidden="true" /><span><b>Instinct memory</b><small>{summary}</small></span><ChevronDown aria-hidden="true" className="imp-chevron" />
    </button>
    {open && <div className="imp-body">
      <p className="imp-note">What the memory reader picked up from texts, calls, notes and booking changes, with the exact words. Instinct does not use it yet.</p>
      {error && <p className="imp-error" role="alert">{error}</p>}
      {openItems.length ? <ul className="imp-list">{openItems.map(item => row(item, false))}</ul> : <p className="imp-empty">Nothing open.</p>}
      {closedItems.length > 0 && <>
        <button type="button" className="imp-closed-toggle" aria-expanded={showClosed} onClick={() => setShowClosed(value => !value)}>
          {showClosed ? "Hide" : "Show"} closed ({closedItems.length})
        </button>
        {showClosed && <ul className="imp-list">{closedItems.map(item => row(item, true))}</ul>}
      </>}
    </div>}
  </section>;
}
