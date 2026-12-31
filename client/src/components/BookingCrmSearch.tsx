import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, CornerDownLeft, Loader2, MapPin, Phone, Search, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import type { BookAgainSource } from "./BookAgainDialog";
import "./booking-crm-search.css";

/** Booking CRM search (owner-approved 2026-12-01): every booking on every date (LeadFlow and Launch27), by name, phone in
 * any format, email, address or booking number. Read-only: one request per pause in typing, at most 20 results. Opening a
 * result moves the day list to that booking's appointment and opens it there. The box still filters the day list below
 * exactly as before. Shortcuts: "/" or Ctrl/⌘K. */
type Visit = { key: string; date: string; status: string; upcoming: boolean; inactive: boolean };
type Result = {
  kind: "booking" | "launch27"; key: string; customerName: string; customerPhone: string | null; customerEmail: string | null;
  address: string | null; number: string; status: string; frequency: string | null; date: string; upcoming: boolean; inactive: boolean;
  /** Last and next visit, and every visit newest first (owner, 2026-12-01: past visits must be findable). */
  last: Visit | null; next: Visit | null; visits: Visit[]; visitCount: number;
};
type Model = {
  query: string; setQuery: (value: string) => void; setDate: (value: string) => void; setStatus: (value: any) => void;
  setActiveKey: (value: string | null) => void; setView: (value: "bookings") => void; setShowInactiveAppointments: (value: boolean) => void;
};

const dayLabel = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" })
  .format(new Date(`${date}T12:00:00.000Z`));
const phoneLabel = (phone: string | null) => {
  const digits = (phone ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : phone;
};
const statusLabel = (status: string) => status.replace(/_/g, " ").replace(/^\w/, letter => letter.toUpperCase());
const frequencyLabel = (value: string | null) => !value ? null : ({ "one-time": "One time", weekly: "Weekly", biweekly: "Every 2 weeks", triweekly: "Every 3 weeks",
  fourweekly: "Every 4 weeks", monthly: "Monthly" } as Record<string, string>)[value.toLowerCase()] ?? value;
const initials = (name: string) => name.split(/\s+/).filter(word => /^[A-Za-z\u00C0-\u024F]/.test(word)).slice(0, 2).map(word => word[0]!.toUpperCase()).join("") || "?";

/** The parts of `text` that match the search (words, or the phone digits), highlighted. */
function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  const words = query.trim().split(/\s+/).filter(word => word.length >= 1).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return text;
  const parts = text.split(new RegExp(`(${words.join("|")})`, "ig"));
  return parts.map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : <Fragment key={index}>{part}</Fragment>);
}
const phoneMatches = (phone: string | null, query: string) => {
  const digits = query.replace(/\D/g, "");
  return /^[\d\s()+.\-]+$/.test(query.trim()) && digits.length >= 4 && (phone ?? "").replace(/\D/g, "").includes(digits.length === 11 ? digits.slice(1) : digits);
};

export function BookingCrmSearch({ model, onBookAgain, onReclean }: { model: Model; onBookAgain?: (source: BookAgainSource) => void; onReclean?: (source: BookAgainSource) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [debounced, setDebounced] = useState(model.query.trim());
  useEffect(() => { const timer = setTimeout(() => setDebounced(model.query.trim()), 180); return () => clearTimeout(timer); }, [model.query]);
  const enabled = open && debounced.length >= 2;
  const search = trpc.bookings.search.useQuery({ query: debounced }, { enabled, staleTime: 30_000, refetchOnWindowFocus: false, retry: false, placeholderData: previous => previous });
  const results: Result[] = useMemo(() => (enabled ? search.data?.results ?? [] : []), [enabled, search.data]);
  useEffect(() => setHighlighted(0), [debounced]);

  // "/" (outside text fields) or Ctrl/⌘K anywhere: jump to the search.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey)) {
        event.preventDefault(); input.current?.focus(); input.current?.select(); setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A result opens its primary visit (next, else the latest); Last, Next and All visits open that visit's own day.
  const [expanded, setExpanded] = useState<string | null>(null);
  const choose = (result: Pick<Result, "key" | "date" | "inactive">) => {
    model.setView("bookings");
    model.setStatus("All");
    if (result.inactive) model.setShowInactiveAppointments(true);
    model.setQuery("");
    model.setDate(result.date);
    model.setActiveKey(result.key);
    setOpen(false);
    input.current?.blur();
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") { if (open) { setOpen(false); event.preventDefault(); } else if (model.query) model.setQuery(""); return; }
    if (!results.length) return;
    if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); setHighlighted(index => (index + 1) % results.length); }
    if (event.key === "ArrowUp") { event.preventDefault(); setHighlighted(index => (index - 1 + results.length) % results.length); }
    if (event.key === "Enter" && open) { event.preventDefault(); choose(results[Math.min(highlighted, results.length - 1)]!); }
  };
  const showPanel = open && model.query.trim().length >= 2;
  const waiting = showPanel && (debounced !== model.query.trim() || search.isFetching) && !search.data;

  return <div className="bcs-wrap" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
    <label className={`bcr-search-box bcs-box${showPanel ? " is-open" : ""}`}>
      <Search size={15} />
      <input ref={input} value={model.query} role="combobox" aria-expanded={showPanel} aria-controls="bcs-results" aria-autocomplete="list"
        aria-activedescendant={showPanel && results[highlighted] ? `bcs-result-${highlighted}` : undefined}
        onChange={event => { model.setQuery(event.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
        placeholder="Search all bookings: name, phone, email, address, booking #" aria-label="Search all bookings" />
      {model.query ? <button type="button" className="bcs-clear" aria-label="Clear search" onClick={() => { model.setQuery(""); input.current?.focus(); }}><X size={13} /></button>
        : <kbd className="bcs-kbd" aria-hidden="true">/</kbd>}
    </label>
    {showPanel && <div className="bcs-panel" id="bcs-results" role="listbox" aria-label="Bookings found">
      <div className="bcs-head">
        <span>{waiting || (search.isFetching && debounced !== model.query.trim()) ? <><Loader2 className="bcs-spin" size={12} />Searching all bookings…</>
          : search.isError ? "Search is unavailable right now. The day list below still filters this day."
          : results.length ? `${results.length === 20 ? "Top 20" : results.length} booking${results.length === 1 ? "" : "s"} · all dates` : null}</span>
        {search.isFetching && !waiting && <Loader2 className="bcs-spin" size={12} aria-label="Updating" />}
      </div>
      {!waiting && !search.isError && enabled && search.data && !results.length && <div className="bcs-empty"><strong>No bookings match “{debounced}”</strong>
        <span>Try part of the name, the last 4 digits of the phone, or the street.</span></div>}
      {results.map((result, index) => {
        const frequency = frequencyLabel(result.frequency);
        const showVisits = expanded === `${result.kind}:${result.key}`;
        const visitButton = (visit: Visit, label: string, className: string) => <button type="button" className={className} title={`Open the ${dayLabel(visit.date)} visit`}
          onClick={event => { event.stopPropagation(); choose(visit); }}><small>{label}</small><span><CalendarDays size={11} />{dayLabel(visit.date)}</span></button>;
        return <Fragment key={`${result.kind}:${result.key}`}><div id={`bcs-result-${index}`} role="option" aria-selected={index === highlighted}
          className={`bcs-result${index === highlighted ? " is-active" : ""}`} onMouseEnter={() => setHighlighted(index)}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(result)}>
          <span className="bcs-avatar" aria-hidden="true">{initials(result.customerName)}</span>
          <span className="bcs-main">
            <span className="bcs-line1"><strong><Highlight text={result.customerName} query={debounced} /></strong>
              <em className={`bcs-status${result.inactive ? " is-inactive" : ""}`}>{statusLabel(result.status)}</em>
              {result.kind === "launch27" && <em className="bcs-source">Launch27</em>}</span>
            <span className="bcs-line2"><span className="bcs-number"><Highlight text={result.number} query={debounced} /></span>
              {frequency && <span>{frequency}</span>}
              {result.customerPhone && <span className={phoneMatches(result.customerPhone, debounced) ? "bcs-hit" : undefined}><Phone size={10} />{phoneLabel(result.customerPhone)}</span>}
              {result.customerEmail && !result.customerPhone && <span><Highlight text={result.customerEmail} query={debounced} /></span>}</span>
            {result.address && <span className="bcs-line3"><MapPin size={10} /><Highlight text={result.address} query={debounced} /></span>}
            <span className="bcs-links">
            {(() => {
              // Owner (2026-12-31): Launch27 imports act the same as LeadFlow bookings: Book again and Reclean on both.
              const source: BookAgainSource | null = result.kind === "booking" ? { bookingId: Number(result.key.slice("booking:".length)) }
                : result.key.startsWith("leadflow:job:") ? { launch27JobId: Number(result.key.slice("leadflow:job:".length)) } : null;
              if (!source) return null;
              return <>
                {onBookAgain && <button type="button" className="bcs-all bcs-again" onClick={event => { event.stopPropagation(); setOpen(false); onBookAgain(source); }}>Book again</button>}
                {onReclean && <button type="button" className="bcs-all bcs-again" onClick={event => { event.stopPropagation(); setOpen(false); onReclean(source); }}>Reclean</button>}
              </>;
            })()}
            {result.visitCount > 0 && <button type="button" className="bcs-all" aria-expanded={showVisits}
              onClick={event => { event.stopPropagation(); setExpanded(showVisits ? null : `${result.kind}:${result.key}`); }}>
              All visits ({result.visitCount})<ChevronDown size={11} /></button>}
            </span>
          </span>
          <span className="bcs-whens">
            {result.last && visitButton(result.last, "Last", "bcs-when")}
            {result.next && visitButton(result.next, "Next", "bcs-when is-next")}
          </span>
          {index === highlighted && <CornerDownLeft className="bcs-enter" size={13} aria-hidden="true" />}
        </div>
        {showVisits && <div className="bcs-visits" role="group" aria-label={`All visits: ${result.customerName}`} onMouseDown={event => event.preventDefault()}>
          {result.visits.map(visit => <button key={`${visit.key}:${visit.date}`} type="button" className={`bcs-visit${visit.upcoming ? " is-upcoming" : ""}${visit.inactive ? " is-inactive" : ""}`}
            onClick={() => choose(visit)}><span>{dayLabel(visit.date)}</span><em>{statusLabel(visit.status)}</em>{visit.upcoming && <small>Upcoming</small>}</button>)}
          {result.visitCount > result.visits.length && <p>Showing the latest {result.visits.length} of {result.visitCount} visits.</p>}
        </div>}
        </Fragment>;
      })}
      {results.length > 0 && <div className="bcs-foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>}
    </div>}
  </div>;
}
