/**
 * Smart schedule cards, step 1 (owner-approved 2026-12-11): the colored health edge, up to three tags, the hover/tap
 * quick look, the Spotlight row and the team "at risk" badge on /admin/schedule. Display only: it reads the day's
 * facts once (leadflowSchedule.daySignals) and never changes anything.
 * Part B (owner-approved 2026-12-11): the "may leave" score per card (leadflowSchedule.dayRisk), the May leave Spotlight
 * and the "regulars overdue" list (leadflowSchedule.overdueRegulars). Also display only.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info, Sparkles, Star, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { cardSmarts, SPOTLIGHTS, type CardSmarts, type ScheduleAppointmentRisk, type ScheduleJobSignals, type SpotlightKey } from "@shared/scheduleCardSignals";
import "./schedule-smart-cards.css";

export type SmartCardInfo = CardSmarts & { signals: ScheduleJobSignals | null; dimmed: boolean };
type SmartJob = { id: number; isNewClient?: boolean; assignment?: { teamId: number; teamName: string | null; driveTimeSecs: number | null } | null };

/** Tags and edge colour for every job of the day, plus the Spotlight counts. One lookup per day. */
export function useDaySmarts(date: string, jobs: SmartJob[], spotlight: SpotlightKey | null) {
  const query = trpc.leadflowSchedule.daySignals.useQuery({ date }, { staleTime: 5 * 60_000, refetchOnWindowFocus: false });
  const signalsById = useMemo(() => new Map(((query.data ?? []) as ScheduleJobSignals[]).map(signals => [signals.jobId, signals])), [query.data]);
  // A job added after the lookup (booked or moved in) gets its facts with one more lookup.
  const missing = Boolean(query.data) && jobs.some(job => !signalsById.has(job.id));
  useEffect(() => { if (missing && !query.isFetching) void query.refetch(); }, [missing]); // eslint-disable-line react-hooks/exhaustive-deps
  // Part B: the "may leave" score. A failure here only leaves the score off; the step-1 tags still show.
  const riskQuery = trpc.leadflowSchedule.dayRisk.useQuery({ date }, { staleTime: 5 * 60_000, refetchOnWindowFocus: false, retry: 1 });
  const riskById = useMemo(() => new Map(((riskQuery.data ?? []) as ScheduleAppointmentRisk[]).map(risk => [risk.jobId, risk])), [riskQuery.data]);
  const riskMissing = Boolean(riskQuery.data) && jobs.some(job => !riskById.has(job.id));
  useEffect(() => { if (riskMissing && !riskQuery.isFetching) void riskQuery.refetch(); }, [riskMissing]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    const byJob = new Map<number, SmartCardInfo>();
    const counts = Object.fromEntries(SPOTLIGHTS.map(item => [item.key, 0])) as Record<SpotlightKey, number>;
    for (const job of jobs) {
      const signals = signalsById.get(job.id) ?? null;
      const smart = cardSmarts({ assignedTeamId: job.assignment?.teamId ?? null, assignedTeamName: job.assignment?.teamName ?? null, driveTimeSecs: job.assignment?.driveTimeSecs ?? null, isNewClient: Boolean(job.isNewClient) }, signals, riskById.get(job.id) ?? null);
      smart.spotlight.forEach(key => { counts[key] += 1; });
      byJob.set(job.id, { ...smart, signals, dimmed: spotlight != null && !smart.spotlight.includes(spotlight) });
    }
    return { byJob, counts };
  }, [jobs, signalsById, riskById, spotlight]);
}

/** Up to three tags inside the card; the rest are counted ("+2") and listed in the quick look. */
export function SmartTags({ smart }: { smart?: SmartCardInfo }) {
  if (!smart?.tags.length) return null;
  const shown = smart.tags.slice(0, 3);
  const more = smart.tags.length - shown.length;
  return <span className="ssc-tags">{shown.map(tag => <span key={tag.key} className={`ssc-tag tone-${tag.tone}`}>{tag.label}</span>)}{more > 0 && <span className="ssc-tag tone-more">+{more}</span>}</span>;
}

export function TeamRiskBadge({ count }: { count: number }) {
  return count > 0 ? <span className="ssc-risk-badge">{count} at risk</span> : null;
}

export function SpotlightBar({ value, counts, onChange }: { value: SpotlightKey | null; counts: Record<SpotlightKey, number>; onChange: (value: SpotlightKey | null) => void }) {
  return <section className="ssc-spotlight" aria-label="Spotlight">
    <span><Sparkles size={12} />Spotlight:</span>
    {SPOTLIGHTS.map(item => <button type="button" key={item.key} data-tone={item.tone} className={value === item.key ? "is-active" : ""} disabled={!counts[item.key] && value !== item.key}
      aria-pressed={value === item.key} onClick={() => onChange(value === item.key ? null : item.key)}><i />{item.label} <b>{counts[item.key]}</b></button>)}
    {value && <button type="button" className="ssc-spotlight-clear" onClick={() => onChange(null)}>Clear</button>}
    <OverdueRegularsButton />
  </section>;
}

type OverdueRegular = { phone: string; name: string | null; lastCleaning: string; lastTeam: string | null; usualGapDays: number; daysSinceLast: number; weeksOverdue: number; nextAppointment: string | null };
const formatPhone = (phone: string) => phone.length === 10 ? `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}` : phone;

/** "N regulars overdue": regular customers past their usual rhythm today, worth a call. Opens a read-only list. */
function OverdueRegularsButton() {
  const query = trpc.leadflowSchedule.overdueRegulars.useQuery(undefined, { staleTime: 10 * 60_000, refetchOnWindowFocus: false, retry: 1 });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  const data = query.data as { today: string; total: number; customers: OverdueRegular[] } | undefined;
  if (!data) return null;
  return <>
    <button type="button" className="ssc-overdue-open" data-tone="red" disabled={!data.total} onClick={() => setOpen(true)}><i />{data.total === 1 ? "1 regular overdue" : `${data.total} regulars overdue`}</button>
    {open && createPortal(<div className="ssc-overdue-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div className="ssc-overdue" role="dialog" aria-modal="true" aria-label="Regulars overdue">
        <header>
          <div><b>Regulars overdue</b><span>{data.total} customer{data.total === 1 ? "" : "s"} past their usual rhythm · most recently due first</span></div>
          <button type="button" aria-label="Close" onClick={() => setOpen(false)}><X size={16} /></button>
        </header>
        <p className="ssc-overdue-note">About half of overdue regulars leave within 90 days. Customers booked only in Launch27 may show “None on LeadFlow schedule”: check Launch27 before calling.</p>
        <div className="ssc-overdue-list">
          {data.customers.map(customer => <article key={customer.phone}>
            <div className="ssc-overdue-who"><b>{customer.name ?? "Name not found"}</b><span>{formatPhone(customer.phone)}</span></div>
            <span className="ssc-tag tone-red">Overdue {customer.weeksOverdue} wk{customer.weeksOverdue === 1 ? "" : "s"}</span>
            <dl>
              <dt>Last cleaning</dt><dd>{shortDate(customer.lastCleaning)}{customer.lastTeam ? ` · ${customer.lastTeam}` : ""} ({customer.daysSinceLast} days ago)</dd>
              <dt>Usually</dt><dd>every {customer.usualGapDays} days</dd>
              <dt>Next appointment</dt><dd className={customer.nextAppointment ? "" : "is-none"}>{customer.nextAppointment ? shortDate(customer.nextAppointment) : "None on LeadFlow schedule"}</dd>
            </dl>
          </article>)}
        </div>
        {data.total > data.customers.length && <p className="ssc-overdue-note">Showing the {data.customers.length} most recently due of {data.total}.</p>}
      </div>
    </div>, document.body)}
  </>;
}

const shortDate = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const stars = (rating: number | null | undefined) => rating == null ? null : <span className="ssc-stars"><Star size={10} />{rating}</span>;
const clip = (text: string, max = 220) => text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Wraps a job card: colored edge, dimming for Spotlight, and the quick look on hover (desktop) or the ⓘ button (touch). */
export function SmartCard({ smart, customerNotes, children }: { smart?: SmartCardInfo; customerNotes?: string | null; children: ReactNode }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const peekRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | null>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const open = () => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(340, window.innerWidth - 16);
    const right = rect.right + 10 + width <= window.innerWidth - 8;
    const left = right ? rect.right + 10 : Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const top = right ? Math.max(8, Math.min(rect.top, window.innerHeight - 340)) : Math.min(rect.bottom + 6, window.innerHeight - 200);
    setPlace({ top, left });
  };
  const cancel = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; };
  useEffect(() => () => cancel(), []);
  useEffect(() => {
    if (!place) return;
    const close = (event: Event) => { if (!wrapRef.current?.contains(event.target as Node) && !peekRef.current?.contains(event.target as Node)) setPlace(null); };
    const hide = () => setPlace(null);
    document.addEventListener("pointerdown", close);
    window.addEventListener("scroll", hide, true);
    return () => { document.removeEventListener("pointerdown", close); window.removeEventListener("scroll", hide, true); };
  }, [place]);
  if (!smart) return <>{children}</>;
  const s = smart.signals;
  const request = s?.teamRequest;
  const note = request ? `“${request.quote}”` : customerNotes?.trim() ? clip(customerNotes.trim()) : null;
  return <div ref={wrapRef} className={`ssc-card health-${smart.health}${smart.dimmed ? " is-dim" : ""}`}
    onPointerEnter={event => { if (event.pointerType !== "mouse") return; cancel(); timer.current = window.setTimeout(open, 380); }}
    onPointerLeave={event => { if (event.pointerType !== "mouse") return; cancel(); setPlace(null); }}>
    {children}
    <button type="button" className="ssc-why" aria-label="Quick look" onClick={() => (place ? setPlace(null) : open())}><Info size={11} /></button>
    {place && createPortal(<div ref={peekRef} className="ssc-peek" role="dialog" aria-label="Quick look" style={{ top: place.top, left: place.left }}>
      <header className={`health-${smart.health}`}><i />{smart.health === "red" ? "Needs attention" : smart.health === "amber" ? "Worth a look" : "All clear"}</header>
      {smart.reasons.length > 0 && <ul>{smart.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
      {smart.tags.length > 3 && <p className="ssc-peek-tags">{smart.tags.map(tag => <span key={tag.key} className={`ssc-tag tone-${tag.tone}`}>{tag.label}</span>)}</p>}
      <dl>
        {s?.lastVisit && <><dt>Last visit</dt><dd>{shortDate(s.lastVisit.date)}{s.lastVisit.teamName ? ` · ${s.lastVisit.teamName}` : ""} {stars(s.lastVisit.rating)}</dd></>}
        {s?.lastRated && s.lastRated.date !== s.lastVisit?.date && <><dt>Last rating</dt><dd>{shortDate(s.lastRated.date)} {stars(s.lastRated.rating)}</dd></>}
        {s?.usualTeam && <><dt>Usual team</dt><dd>{s.usualTeam}</dd></>}
        {s && !s.lastVisit && <><dt>History</dt><dd>No earlier visits found</dd></>}
      </dl>
      {s && s.memory.length > 0 && <div className="ssc-peek-block"><b>AI memory</b><ul>{s.memory.map(item => <li key={item}>{item}</li>)}</ul></div>}
      {note && <div className="ssc-peek-block"><b>{request ? "Customer's request" : "Customer's note"}</b><p>{note}</p></div>}
      {!s && <p className="ssc-peek-muted">Customer history is still loading.</p>}
    </div>, document.body)}
  </div>;
}
