/**
 * "Follow-ups right now" card (owner-approved 2026-12-24, step 1 of the follow-ups plan): under Maya's reply when someone
 * asks who is getting follow-ups. Same "Ledger" look as the Leads card: big numbers, then columns by when the next
 * follow-up goes out (Next hour, Later today, Tomorrow, This week & later) and Came back. Chips filter by kind (Never
 * replied, Went quiet, Follow-up date). Tapping a person opens a side panel with why they're here, their plan step by
 * step and the next text (Madison's texts word for word; the AI writes its follow-ups only when they are due), and
 * "Open texts". When a switch is off or in preview the card says so: nothing is sent, the list is who would be texted.
 * Display only: it reads leadBoard.followUps (server/leads/followUpBoard.ts) and never sends or changes anything.
 * Send now / Skip / Pause / Remove are step 2.
 */
import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BB_SIDEBAR_ITEMS } from "./shellModel";
import { LeadPipelineOpener, type PipelineLeadView, type PipelineSourceKey } from "./LeadPipelineCard";
import { trpc } from "@/lib/trpc";
import { getCustomerAvatarUrl } from "@/lib/customerAvatar";
import "./lead-pipeline.css";
import "./follow-ups.css";
import { LedgerEnteredProvider, RollingNumber, useLedgerArrivals, useLedgerEntrance } from "./ledgerMotion";

export type FollowUpPlanKey = "never" | "quiet" | "date";
export type FollowUpColumnKey = "hour" | "today" | "tomorrow" | "later" | "back";
export type FollowUpMode = "off" | "preview" | "on";
export type FollowUpStepView = { label: string; state: "done" | "next" | "later" | "skipped"; atMs: number | null; note: string | null };
export type FollowUpPersonView = {
  key: string; sessionId: number; name: string; phone: string; source: PipelineSourceKey | null; plan: FollowUpPlanKey; column: FollowUpColumnKey;
  nextLabel: string; nextAtMs: number | null; hold: string | null; nextBody: string | null; steps: FollowUpStepView[];
  detail: { receivedAtMs: number | null; unansweredCalls?: number; quietSinceMs?: number; quietStage?: string; reason?: string | null; setBy?: string | null; reply?: string | null; booked?: boolean };
  serviceType: string | null; bedrooms: string | null; bathrooms: string | null; address: string | null;
};
export type FollowUpBoardView = {
  generatedAtMs: number; modes: { texts: FollowUpMode; conversations: FollowUpMode }; people: FollowUpPersonView[];
  counts: { inFollowUps: number; dueToday: number; cameBack: number };
};

/** Whether a message carries the card (metadata.followUps from Maya's show_follow_ups). */
export function followUpsFromMetadata(metadata: string | null | undefined): boolean {
  if (!metadata || !metadata.includes("followUps")) return false;
  try { return Boolean((JSON.parse(metadata) as { followUps?: unknown }).followUps); } catch { return false; }
}

export const FOLLOW_UPS_REFRESH_MS = 60_000;
/** People listed in one column; the rest are "+N more". */
export const FOLLOW_UP_FACES = 14;

export const PLANS: Record<FollowUpPlanKey, { label: string; dot: string; ink: string; fill: string }> = {
  never: { label: "Never replied", dot: "#3d74a8", ink: "#2c5687", fill: "#e9f0f8" },
  quiet: { label: "Went quiet", dot: "#7d5bb0", ink: "#553d88", fill: "#f0ecf8" },
  date: { label: "Follow-up date", dot: "#b08a2a", ink: "#7a5410", fill: "#f8f0dc" },
};
const COLUMNS: Array<{ key: FollowUpColumnKey; label: string; line: string; ink: string }> = [
  { key: "hour", label: "Next hour", line: "#242522", ink: "#242522" },
  { key: "today", label: "Later today", line: "#6f706b", ink: "#44463f" },
  { key: "tomorrow", label: "Tomorrow", line: "#a8a69f", ink: "#55554f" },
  { key: "later", label: "This week & later", line: "#cfcdc6", ink: "#6f706b" },
  { key: "back", label: "Came back", line: "#2f7a55", ink: "#2a6b40" },
];
const SOURCE_NAME: Record<PipelineSourceKey, string> = { thumbtack: "Thumbtack", website: "Website", phone: "Phone call", google: "Google", bark: "Bark", followups: "Follow-ups", past: "Past customer" };
const STAGE_WORDS: Record<string, string> = { before_price: "before we sent a price", after_price: "after we sent a price", after_link: "after we sent the booking link" };
const LEADS_PAGE_HREF = BB_SIDEBAR_ITEMS.find((item) => item.key === "leads")?.href ?? "/admin/leads-board";
const firstName = (name: string) => name.trim().split(/\s+/)[0] || "Lead";
const fmt = (ms: number, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ...options }).format(new Date(ms));
const dayOf = (ms: number) => fmt(ms, { year: "numeric", month: "numeric", day: "numeric" });

/** "due now", "in 25 min", "3:40 PM", "Tomorrow 10:30 AM", "Fri 10:30 AM", "Jan 12". */
export function whenWords(atMs: number | null, nowMs: number): string {
  if (atMs === null) return "after an unanswered call";
  const minutes = Math.round((atMs - nowMs) / 60_000);
  if (minutes <= 0) return minutes < -24 * 60 ? `overdue since ${fmt(atMs, { month: "short", day: "numeric" })}` : "due now";
  if (minutes < 60) return `in ${minutes} min`;
  const time = fmt(atMs, { hour: "numeric", minute: "2-digit" });
  if (dayOf(atMs) === dayOf(nowMs)) return time;
  if (dayOf(atMs) === dayOf(nowMs + 86_400_000)) return `tomorrow ${time}`;
  if (atMs - nowMs < 6 * 86_400_000) return `${fmt(atMs, { weekday: "short" })} ${time}`;
  return fmt(atMs, { month: "short", day: "numeric" });
}
const agoWords = (ms: number, nowMs: number) => {
  const minutes = Math.max(0, Math.floor((nowMs - ms) / 60_000));
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} hr ago`;
};
const dateWords = (ms: number | null) => ms === null ? "" : fmt(ms, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The short line under a name ("Text 2 of 4 · tomorrow 10:30 AM", "Replied · 12 min ago"). */
export function followUpNote(person: FollowUpPersonView, nowMs: number): string {
  if (person.column === "back") return `${person.nextLabel} · ${person.nextAtMs ? agoWords(person.nextAtMs, nowMs) : ""}`;
  return `${person.nextLabel} · ${whenWords(person.nextAtMs, nowMs)}`;
}

/** The short time at the end of a one-line row (owner-approved 2026-12-25): "late" when the text should have gone more than
 * an hour ago, "now", "in 25 min" as "25 min", a clock time today or tomorrow, a weekday this week, else a date. Came back:
 * how long ago. The full words stay in the row's tooltip and in the side panel. */
export function rowTime(person: FollowUpPersonView, nowMs: number): { words: string; late: boolean } {
  if (person.column === "back") return { words: person.nextAtMs ? agoWords(person.nextAtMs, nowMs) : "", late: false };
  if (person.nextAtMs === null) return { words: "after a call", late: false };
  const minutes = Math.round((person.nextAtMs - nowMs) / 60_000);
  if (minutes <= -60) return { words: "late", late: true };
  if (minutes <= 0) return { words: "now", late: false };
  if (minutes < 60) return { words: `${minutes} min`, late: false };
  if (dayOf(person.nextAtMs) === dayOf(nowMs) || dayOf(person.nextAtMs) === dayOf(nowMs + 86_400_000)) return { words: fmt(person.nextAtMs, { hour: "numeric", minute: "2-digit" }), late: false };
  if (person.nextAtMs - nowMs < 6 * 86_400_000) return { words: fmt(person.nextAtMs, { weekday: "short" }), late: false };
  return { words: fmt(person.nextAtMs, { month: "short", day: "numeric" }), late: false };
}

/** Small dots for the plan's texts: filled = sent, ring = the next one, pale = later or skipped. */
function Pips({ steps }: { steps: FollowUpStepView[] }) {
  if (!steps.length) return <span aria-hidden="true" />;
  return <span className="bb-fu-pips" aria-hidden="true">{steps.map((step, index) => <i key={index} className={`is-${step.state}`} />)}</span>;
}

/** "Why they're here", in plain words. */
export function whyWords(person: FollowUpPersonView): string {
  const d = person.detail;
  if (person.column === "back") return person.plan === "never" ? "Hadn't replied before our follow-up texts." : "Went quiet, then got a follow-up.";
  if (person.plan === "never") {
    const calls = d.unansweredCalls ? ` · ${d.unansweredCalls} unanswered call${d.unansweredCalls === 1 ? "" : "s"}` : "";
    return `Hasn't replied yet. Came in ${dateWords(d.receivedAtMs)}${calls}.`;
  }
  if (person.plan === "quiet") return `Went quiet ${STAGE_WORDS[d.quietStage ?? ""] ?? "after our text"}.${d.quietSinceMs ? ` Our last text: ${dateWords(d.quietSinceMs)}.` : ""}`;
  return `${d.setBy ?? "Someone"} saved a follow-up${d.reason ? `: “${d.reason}”` : ""}.`;
}

/** Who goes in a column (soonest first; came back: newest first) and how many are left over. */
export function columnPeople(people: FollowUpPersonView[], column: FollowUpColumnKey, expanded: boolean): { shown: FollowUpPersonView[]; more: number } {
  const here = people.filter((p) => p.column === column);
  const limit = expanded ? here.length : FOLLOW_UP_FACES;
  return { shown: here.slice(0, limit), more: Math.max(0, here.length - limit) };
}

/** The line about the switches, or null when both are on. */
export function modeLine(modes: FollowUpBoardView["modes"]): string | null {
  if (modes.texts === "on" && modes.conversations === "on") return null;
  const word = (mode: FollowUpMode) => mode === "on" ? "On" : mode === "preview" ? "Preview" : "Off";
  if (modes.texts === "off" && modes.conversations === "off") return "Follow-up texts are off · this is who would be texted. Nothing is sent.";
  return `Never-replied texts: ${word(modes.texts)} · Went-quiet follow-ups: ${word(modes.conversations)}. Nothing is sent while a switch is off or in preview.`;
}
const planIsLive = (person: FollowUpPersonView, modes: FollowUpBoardView["modes"]) =>
  person.plan === "date" || (person.plan === "never" ? modes.texts === "on" : modes.conversations === "on");

function useOnScreen<T extends Element>() {
  const ref = useRef<T | null>(null);
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") { setOnScreen(true); return; }
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.some((entry) => entry.isIntersecting)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, onScreen] as const;
}

export function FollowUpsCard() {
  const [ref, onScreen] = useOnScreen<HTMLElement>();
  const query = trpc.leadBoard.followUps.useQuery(undefined, {
    enabled: onScreen, refetchInterval: onScreen ? FOLLOW_UPS_REFRESH_MS : false, refetchIntervalInBackground: false, refetchOnWindowFocus: onScreen, retry: 1,
  });
  const data = (query.data as FollowUpBoardView | undefined) ?? null;
  const entered = useLedgerEntrance(ref, Boolean(data));
  useLedgerArrivals(ref, data?.generatedAtMs ?? null);
  return <article ref={ref} className="bb-ledger bb-fu" aria-label="Follow-ups right now">
    <LedgerEnteredProvider value={entered}>
      <FollowUpsView data={data} loading={query.isLoading && onScreen} failed={Boolean(query.error) && !query.data} />
    </LedgerEnteredProvider>
  </article>;
}

function Face({ person, size = 30 }: { person: FollowUpPersonView; size?: number }) {
  const photo = getCustomerAvatarUrl(person.phone, person.name);
  return <span className="bb-ledger-face" style={size !== 30 ? { width: size, height: size } : undefined}>
    {photo ? <img src={photo} alt="" /> : <span className="bb-ledger-initial">{firstName(person.name)[0]}</span>}
    {size === 30 && <span className="bb-ledger-source-dot" style={{ background: PLANS[person.plan].dot }} title={PLANS[person.plan].label} />}
  </span>;
}

/** The card's picture (separate from the data so it can be checked with invented people). */
export function FollowUpsView({ data, loading = false, failed = false }: { data: FollowUpBoardView | null; loading?: boolean; failed?: boolean }) {
  const [filter, setFilter] = useState<FollowUpPlanKey | "all">("all");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Partial<Record<FollowUpColumnKey, boolean>>>({});
  const people = useMemo(() => (data?.people ?? []).filter((p) => filter === "all" || p.plan === filter), [data, filter]);

  if (failed) return <p className="bb-ledger-note">The follow-ups couldn't be loaded. It tries again in a moment.</p>;
  if (loading && !data) return <p className="bb-ledger-note">Loading the follow-ups…</p>;
  if (!data) return null;

  const nowMs = data.generatedAtMs;
  const active = data.people.filter((p) => p.column !== "back");
  const next = active.find((p) => (p.column === "hour" || p.column === "today") && p.nextAtMs !== null);
  const open = data.people.find((p) => p.key === openKey) ?? null;
  const notice = modeLine(data.modes);
  const chips: Array<{ key: FollowUpPlanKey | "all"; label: string }> = [{ key: "all", label: "All" }, ...(["never", "quiet", "date"] as const).map((key) => ({ key, label: PLANS[key].label }))];

  return <>
    <div className="bb-ledger-top">
      <div className="bb-ledger-big"><strong><RollingNumber value={data.counts.inFollowUps} /></strong><span>in follow-ups</span></div>
      <div className="bb-ledger-big is-new"><strong><RollingNumber value={data.counts.dueToday} /></strong><span>due today</span></div>
      <div className="bb-ledger-big is-money"><strong><RollingNumber value={data.counts.cameBack} /></strong><span>came back (24 hr)</span></div>
      <span className="bb-ledger-live" title={`Updated ${fmt(nowMs, { hour: "numeric", minute: "2-digit" })}`}><i aria-hidden="true" />Live · updated {fmt(nowMs, { hour: "numeric", minute: "2-digit" })}</span>
    </div>
    {notice && <p className="bb-fu-mode" role="note">{notice}</p>}
    <div className="bb-fu-bar">
      <div className="bb-fu-chips" role="group" aria-label="Show">
        {chips.map((chip) => {
          const count = chip.key === "all" ? active.length : active.filter((p) => p.plan === chip.key).length;
          return <button key={chip.key} type="button" className="bb-fu-chip" aria-pressed={filter === chip.key} onClick={() => setFilter(chip.key)}>
            {chip.key !== "all" && <i style={{ background: PLANS[chip.key].dot }} aria-hidden="true" />}{chip.label}<span>{count}</span>
          </button>;
        })}
      </div>
      {next && <button type="button" className="bb-fu-next" onClick={() => setOpenKey(next.key)}>
        Next: <strong>{firstName(next.name)}</strong> · {next.nextLabel} {whenWords(next.nextAtMs, nowMs)}<span>Preview</span>
      </button>}
    </div>
    {data.people.length === 0 ? <p className="bb-ledger-note">Nobody is in follow-ups right now.</p> : <div className={`bb-ledger-cols${COLUMNS.filter((column) => people.some((p) => p.column === column.key)).length >= 4 ? " is-tight" : ""}`}
      style={{ ["--bb-fu-cols" as string]: COLUMNS.map((column) => people.some((p) => p.column === column.key) ? "minmax(0,1fr)" : "minmax(0,.4fr)").join(" ") } as React.CSSProperties}>
      {COLUMNS.map((column) => {
        const { shown, more } = columnPeople(people, column.key, Boolean(expanded[column.key]));
        const count = people.filter((p) => p.column === column.key).length;
        return <section key={column.key} className={`bb-ledger-col${count ? "" : " is-empty"}`} style={{ borderTopColor: column.line, ["--bb-ledger-rule" as string]: column.line } as React.CSSProperties} aria-label={`${count} ${column.label.toLowerCase()}`}>
          <h4 style={{ color: column.ink }}><b>{count}</b> {column.label}</h4>
          <div className="bb-ledger-people">
            {shown.map((person) => {
              const note = followUpNote(person, nowMs);
              const time = rowTime(person, nowMs);
              // One line per person (owner-approved 2026-12-25): face, name, the plan's dots and a short time.
              return <button key={person.key} type="button" className="bb-ledger-person bb-fu-row" title={`${person.name} · ${note}`} aria-label={`${person.name}, ${PLANS[person.plan].label}, ${note}. Open plan`} onClick={() => setOpenKey(person.key)}
                data-motion-key={`${person.key}:${person.column}`} data-motion-good={person.column === "back" ? "1" : undefined}>
                <Face person={person} />
                <strong className="bb-fu-name">{person.name}</strong>
                <Pips steps={person.steps} />
                <span className={`bb-fu-when${time.late ? " is-late" : ""}${person.column === "back" ? " is-back" : ""}`}>{time.words}</span>
              </button>;
            })}
            {!count && <p className="bb-fu-none">{column.key === "back" ? "Nobody yet" : "Nobody"}</p>}
            {more > 0 && <button type="button" className="bb-ledger-more" onClick={() => setExpanded({ ...expanded, [column.key]: true })}>+{more} more</button>}
          </div>
        </section>;
      })}
    </div>}
    <div className="bb-ledger-foot">
      <span className="bb-fu-legend"><span className="bb-fu-pips" aria-hidden="true"><i className="is-done" /><i className="is-next" /><i className="is-later" /></span>next text
        · <b>late</b> = should have gone already</span>
      <span>Stops by itself when they reply, book or text STOP · follow-up dates are for staff, not texted</span>
      <a className="bb-ledger-open" href={LEADS_PAGE_HREF}>Open Leads</a>
    </div>
    {open && <FollowUpPanel person={open} nowMs={nowMs} live={planIsLive(open, data.modes)} onClose={() => setOpenKey(null)} />}
  </>;
}

/** The side panel for one person: why, the plan, the next text, Open texts. Nothing in it changes anything. */
export function FollowUpPanel({ person, nowMs, live, onClose }: { person: FollowUpPersonView; nowMs: number; live: boolean; onClose: () => void }) {
  const openTexts = useContext(LeadPipelineOpener);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const plan = PLANS[person.plan];
  const lead: PipelineLeadView = {
    key: person.key, sessionId: person.sessionId, name: person.name, phone: person.phone, source: person.source ?? "website", stage: person.detail.booked ? "booked" : "talking",
    ring: null, receivedAtMs: person.detail.receivedAtMs ?? nowMs, lastTextAtMs: null, serviceType: person.serviceType, bedrooms: person.bedrooms, bathrooms: person.bathrooms, address: person.address,
  };
  const nextStep = person.steps.find((step) => step.state === "next");
  const panel = <div className="bb-fu-layer">
    <button type="button" className="bb-fu-scrim" aria-label="Close" tabIndex={-1} onClick={onClose} />
    <aside className="bb-fu-panel" role="dialog" aria-modal="true" aria-label={`${person.name}: follow-ups`}>
      <header className="bb-fu-head">
        <Face person={person} size={44} />
        <div>
          <h3>{person.name}</h3>
          <p><span className="bb-fu-pill" style={{ color: plan.ink, background: plan.fill }}><i style={{ background: plan.dot }} />{plan.label}</span>
            {person.source && <span className="bb-fu-src">{SOURCE_NAME[person.source]}</span>}</p>
        </div>
        <button ref={closeRef} type="button" className="bb-fu-close" aria-label="Close" onClick={onClose}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>
      <div className="bb-fu-body">
        <section><h4>Why they're here</h4><p>{whyWords(person)}</p></section>
        {person.column === "back" && person.detail.reply && <section className="bb-fu-reply">
          <h4>They replied · {person.nextAtMs ? agoWords(person.nextAtMs, nowMs) : ""}</h4><p>“{person.detail.reply}”</p>
          <small>{person.detail.booked ? "They're booked. Follow-ups stopped." : "Follow-ups stopped. The conversation carries on in their texts."}</small>
        </section>}
        {!live && person.column !== "back" && <p className="bb-fu-off">The {person.plan === "never" ? "never-replied texts" : "went-quiet follow-ups"} switch isn't on, so nothing will be sent.</p>}
        <section>
          <h4>The plan</h4>
          <ol className="bb-fu-steps">
            {person.steps.map((step, index) => <li key={index} className={`is-${step.state}`}>
              <span className="bb-fu-dot" aria-hidden="true" />
              <div>
                <p><b>{step.label}</b><time>{step.state === "next" ? whenWords(step.atMs, nowMs) : step.atMs ? dateWords(step.atMs) : ""}</time></p>
                {step.note && <small>{step.note}</small>}
                {step === nextStep && person.nextBody && <blockquote><small>Madison sends this, word for word:</small>{person.nextBody}</blockquote>}
                {step === nextStep && !person.nextBody && person.plan === "quiet" && <blockquote><small>Maya writes this from the conversation when it's due.</small></blockquote>}
              </div>
            </li>)}
          </ol>
          {person.column !== "back" && person.plan !== "date" && <p className="bb-fu-stops">Stops by itself if they reply, book or text STOP.</p>}
        </section>
      </div>
      <footer className="bb-fu-foot">
        {openTexts
          ? <button type="button" className="bb-fu-open" onClick={() => { onClose(); openTexts(lead); }}>Open {firstName(person.name)}'s texts</button>
          : <a className="bb-fu-open" href={`/admin/leads?leadId=${person.sessionId}`}>Open {firstName(person.name)}'s lead</a>}
      </footer>
    </aside>
  </div>;
  return typeof document === "undefined" ? panel : createPortal(panel, document.body);
}
