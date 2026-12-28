/**
 * "Leads right now" card (owner-approved 2026-12-24; redesigned 2026-12-26 in the "Today's jobs" style): under Maya's reply
 * when someone asks where the leads are. It starts small (owner, 2026-12-26: "start small as default"): booked of today's
 * leads, a few numbers, the leads who need someone, and the five stages (New → Talking → Quoted → Booked / Lost) with a few
 * faces each. Expand opens the full view over the board: number tiles, "Needs you" and "Talking right now", then every lead
 * as a card in its stage column. A green ring: texts went back and forth in the last 15 minutes. An orange ring: Madison is
 * on a call with them now. Tapping a lead opens the side panel with its calls and texts (LeadHistoryPanel), which has
 * "Open texts". Until the data arrives the agent "builds the board" (BoardBuilding), so the reply never sits there alone.
 * The card refreshes about every 30 seconds while it is on screen.
 * Display only: it reads leadBoard.pipelineToday (server/leads/leadPipelineToday.ts) and never sends or changes anything.
 */
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Filter, Maximize2 } from "lucide-react";
import { BB_SIDEBAR_ITEMS } from "./shellModel";
import { LeadsColumnOpener } from "./leadsColumn";
import { trpc } from "@/lib/trpc";
import { getCustomerAvatarUrl } from "@/lib/customerAvatar";
import { LeadHistoryPanel } from "./LeadHistoryPanel";
import { BoardBuilding } from "./BoardBuilding";
import { holdBoardScroll } from "./boardScroll";
import "./todays-jobs.css";
import "./lead-pipeline.css";

export type PipelineSourceKey = "thumbtack" | "website" | "phone" | "google" | "bark" | "followups" | "past";
export type PipelineStageKey = "new" | "talking" | "quoted" | "booked" | "lost";
export type PipelineLeadView = {
  key: string; sessionId: number; name: string; phone: string | null; source: PipelineSourceKey; stage: PipelineStageKey; ring: "call" | "texting" | null;
  receivedAtMs: number; lastTextAtMs: number | null; serviceType: string | null; bedrooms: string | null; bathrooms: string | null; address: string | null;
  bookedCents?: number | null;
  costCents?: number | null;
  /** Set on a booking by someone who isn't one of today's leads: how it was booked ("Website", "Staff", a name). */
  via?: string;
};
/** A booking made today by someone who isn't one of today's leads (owner, 2026-12-25: "count every booking"). */
export type PipelineBookingView = { key: string; bookingId: number; name: string; phone: string | null; bookedAtMs: number; bookedCents: number | null; via: string };

/** Today's other bookings as faces in the Booked column (no source dot; not counted as leads). */
export function otherBookingFaces(bookings: readonly PipelineBookingView[] | undefined): PipelineLeadView[] {
  return (bookings ?? []).map((booking) => ({
    key: booking.key, sessionId: 0, name: booking.name, phone: booking.phone, source: "past", stage: "booked", ring: null,
    receivedAtMs: booking.bookedAtMs, lastTextAtMs: null, serviceType: null, bedrooms: null, bathrooms: null, address: null,
    bookedCents: booking.bookedCents, via: booking.via,
  }));
}
export type PipelineActivityView = { leadKey: string; kind: "new" | "texted" | "replied" | "quoted" | "booked" | "lost" | "optout" | "call"; atMs: number };

/** How the page opens a lead's texts (the existing text drawer). Without it, a face links to the lead's page. */
export const LeadPipelineOpener = createContext<((lead: PipelineLeadView) => void) | null>(null);

/** Whether a message carries the card (metadata.leadPipeline from Maya's show_lead_pipeline). */
export function leadPipelineFromMetadata(metadata: string | null | undefined): boolean {
  if (!metadata || !metadata.includes("leadPipeline")) return false;
  try { return Boolean((JSON.parse(metadata) as { leadPipeline?: unknown }).leadPipeline); } catch { return false; }
}

export const REFRESH_MS = 30_000;
/** People listed under one stage; the rest are "+N more". */
export const MAX_FACES = 10;
/** Rows on the small card before "+N more" (owner, 2026-12-26). */
export const CARD_ROWS = 10;

const SOURCES: Array<{ key: PipelineSourceKey; name: string; color: string }> = [
  { key: "thumbtack", name: "Thumbtack", color: "#3d74a8" }, { key: "website", name: "Website", color: "#7d5bb0" },
  { key: "phone", name: "Phone call", color: "#b9563f" }, { key: "google", name: "Google", color: "#99761c" }, { key: "bark", name: "Bark", color: "#5a8540" },
  // Shown at 0 until the owner decides how to fill them (2026-12-24).
  { key: "followups", name: "Follow-ups", color: "#2e8a86" }, { key: "past", name: "Past customers", color: "#a0577a" },
];
const STAGES: Array<{ key: PipelineStageKey; label: string; sub: string; ink: string; fill: string; line: string }> = [
  // "Calm garden" look (owner's pick, 2026-12-24: option A3).
  { key: "new", label: "NEW", sub: "just came in", ink: "#2f5e96", fill: "#eaf2fa", line: "#6f98c6" },
  { key: "talking", label: "TALKING", sub: "they answered", ink: "#2a6b40", fill: "#e8f4eb", line: "#6faa80" },
  { key: "quoted", label: "QUOTED", sub: "got a price", ink: "#5e4494", fill: "#f1ecf8", line: "#9b83c6" },
  { key: "booked", label: "BOOKED", sub: "today", ink: "#7a5a06", fill: "#fbf2d9", line: "#c9a23c" },
  { key: "lost", label: "LOST", sub: "or opted out", ink: "#9a4335", fill: "#f8eae7", line: "#cc8a7e" },
];
const GREEN = "#2f7a55", ORANGE = "#c2654a";
const LEADS_PAGE_HREF = BB_SIDEBAR_ITEMS.find((item) => item.key === "leads")?.href ?? "/admin/leads-board";
const firstName = (name: string) => name.trim().split(/\s+/)[0] || "Lead";
/** The whole name as written (owner, 2026-12-26: "also use full names"). */
const fullName = (name: string) => name.trim().replace(/\s+/g, " ") || "Lead";
/** "$1,240": whole dollars. */
export const dollars = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;
/** "now", "2 min ago", "1 hr ago". */
export const ago = (ms: number, nowMs: number) => {
  const minutes = Math.max(0, Math.floor((nowMs - ms) / 60_000));
  return minutes < 1 ? "now" : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} hr ago`;
};
/** One activity line, in plain words ("Just texted Maria", "Ava booked · $214"). */
export function activityWords(item: PipelineActivityView, lead: PipelineLeadView, nowMs: number): { before: string; name: string; after: string } {
  const name = fullName(lead.name), source = SOURCES.find((s) => s.key === lead.source)?.name ?? "";
  switch (item.kind) {
    case "new": return { before: `New ${source} lead: `, name, after: "" };
    case "texted": return { before: nowMs - item.atMs <= 15 * 60_000 ? "Just texted " : "Texted ", name, after: "" };
    case "replied": return { before: "", name, after: " replied" };
    case "quoted": return { before: "Sent a price to ", name, after: "" };
    case "booked": return { before: "", name, after: lead.bookedCents ? ` booked · ${dollars(lead.bookedCents)}` : " booked" };
    case "optout": return { before: "", name, after: " opted out" };
    case "lost": return { before: "", name, after: " marked lost" };
    case "call": return { before: "On a call with ", name, after: "" };
  }
}
const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(ms));

/** The faces for one stage: live conversations first, then the newest; the rest are counted. */
export function stageFaces(leads: PipelineLeadView[], stage: PipelineStageKey): { faces: PipelineLeadView[]; more: number } {
  const here = leads.filter((lead) => lead.stage === stage)
    .sort((a, b) => Number(Boolean(b.ring)) - Number(Boolean(a.ring)) || b.receivedAtMs - a.receivedAtMs);
  return { faces: here.slice(0, MAX_FACES), more: Math.max(0, here.length - MAX_FACES) };
}

/** Refreshes only while the card is on screen (and the tab is visible). */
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

type PipelineData = { date: string; generatedAtMs: number; bookedCents?: number; costCents?: number; sources: Array<{ source: PipelineSourceKey; count: number }>; leads: PipelineLeadView[]; activity?: PipelineActivityView[];
  /** Every other booking made today (owner, 2026-12-25): in the Booked column and "booked today", not in the leads. */
  otherBookings?: PipelineBookingView[] };

export function LeadPipelineCard({ agent }: { agent?: string | null } = {}) {
  const [ref, onScreen] = useOnScreen<HTMLDivElement>();
  const query = trpc.leadBoard.pipelineToday.useQuery(undefined, {
    enabled: onScreen, refetchInterval: onScreen ? REFRESH_MS : false, refetchIntervalInBackground: false, refetchOnWindowFocus: onScreen, retry: 1,
  });
  const failed = Boolean(query.error) && !query.data;
  // First load (owner, 2026-12-26): the card grows from "building" to full size. If you could see it building,
  // keep it on screen (its top first) and stop the board sliding past it to the very bottom.
  const building = !query.data && !failed;
  const sawBuilding = useRef(false);
  if (building) sawBuilding.current = true;
  useLayoutEffect(() => {
    if (building || !sawBuilding.current) return;
    sawBuilding.current = false;
    const stream = ref.current?.closest<HTMLElement>(".ccc-message-stream");
    if (!ref.current || !stream) return;
    const view = stream.getBoundingClientRect();
    const card = ref.current.getBoundingClientRect();
    if (card.top < view.top || card.top >= view.bottom) return;
    const down = Math.min(card.bottom - view.bottom + 12, card.top - view.top - 12);
    if (down > 0) stream.scrollTop += down;
    holdBoardScroll();
  }, [building, ref]);
  return <div ref={ref} className="bb-lp">
    {building
      ? <BoardBuilding agent={agent} title="Leads right now" icon={<Filter size={18} />} what="today's leads" />
      : <LeadPipelineView data={query.data ?? null} failed={failed} />}
  </div>;
}

/** A lead's short note under their name ("Texting now", "$214", "Thumbtack · 25 min ago"). */
export function ledgerNote(lead: PipelineLeadView, nowMs: number): string {
  if (lead.ring === "call") return "On a call with Madison";
  if (lead.ring === "texting") return "Texting now";
  const source = lead.via ?? SOURCES.find((s) => s.key === lead.source)?.name ?? "";
  if (lead.stage === "booked" && lead.bookedCents) return `${dollars(lead.bookedCents)} · ${source}`;
  return `${source} · ${ago(lead.lastTextAtMs ?? lead.receivedAtMs, nowMs)}`;
}

/** How long a lead has been quiet before it "needs you" (⚠️ owner may change): a price went out and nothing for 2 hours. */
export const QUIET_AFTER_PRICE_MS = 2 * 60 * 60_000;
/** "2 hr 40 min", "35 min". */
export const howLong = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000)), hours = Math.floor(minutes / 60);
  return hours ? `${hours} hr${minutes % 60 ? ` ${minutes % 60} min` : ""}` : `${minutes} min`;
};
/** Today's leads that need someone: they got a price and haven't answered for 2 hours, quietest first. */
export function needsYou(leads: PipelineLeadView[], nowMs: number): Array<{ lead: PipelineLeadView; line: string }> {
  return leads
    .filter((lead) => lead.stage === "quoted" && !lead.ring && nowMs - (lead.lastTextAtMs ?? lead.receivedAtMs) >= QUIET_AFTER_PRICE_MS)
    .sort((a, b) => (a.lastTextAtMs ?? a.receivedAtMs) - (b.lastTextAtMs ?? b.receivedAtMs))
    .map((lead) => ({ lead, line: `No reply for ${howLong(nowMs - (lead.lastTextAtMs ?? lead.receivedAtMs))}` }));
}
/** "Deep · 3 bed, 2 bath" from what the lead told us (empty when we know nothing yet). */
export function jobLine(lead: PipelineLeadView): string {
  const count = (value: string | null, word: string) => !value ? null : /^\d+(\.\d+)?$/.test(value.trim()) ? `${value.trim()} ${word}` : value.trim();
  const service = lead.serviceType ? lead.serviceType.trim().replace(/^./, (c) => c.toUpperCase()) : null;
  const rooms = [count(lead.bedrooms, "bed"), count(lead.bathrooms, "bath")].filter(Boolean).join(", ");
  return [service, rooms].filter(Boolean).join(" · ");
}

type LeadFilter = "all" | "needs" | "talking";
const STAGE_BY_KEY = Object.fromEntries(STAGES.map((stage) => [stage.key, stage])) as Record<PipelineStageKey, (typeof STAGES)[number]>;
const stageName = (key: PipelineStageKey) => STAGE_BY_KEY[key].label.charAt(0) + STAGE_BY_KEY[key].label.slice(1).toLowerCase();

/** The card's picture (separate from the data so it can be checked with invented leads). */
export function LeadPipelineView({ data, loading = false, failed = false, startOpen = false }: { data: PipelineData | null; loading?: boolean; failed?: boolean; startOpen?: boolean }) {
  const open = useContext(LeadPipelineOpener);
  const openColumn = useContext(LeadsColumnOpener);
  const [panelKey, setPanelKey] = useState<string | null>(null);
  const [filter, setFilter] = useState<LeadFilter>("all");
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [full, setFull] = useState(startOpen);
  const [stagePick, setStagePick] = useState<PipelineStageKey | null>(null);
  const [allRows, setAllRows] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const expand = useCallback(() => { setHost(cardRef.current?.closest<HTMLElement>(".bb-main") ?? (typeof document === "undefined" ? null : document.body)); setFull(true); }, []);
  const shrink = useCallback(() => { setHost(null); setFull(false); }, []);
  const closePanel = useCallback(() => setPanelKey(null), []);
  const leads = data?.leads ?? [];
  const nowMs = data?.generatedAtMs ?? 0;
  const others = useMemo(() => otherBookingFaces(data?.otherBookings), [data?.otherBookings]);
  const needs = useMemo(() => needsYou(leads, nowMs), [leads, nowMs]);

  if (failed) return <section className="tj-card bb-lp-card" aria-label="Leads right now"><p className="tj-note">Today's leads couldn't be loaded. It tries again in a moment.</p></section>;
  if (loading && !data) return <section className="tj-card bb-lp-card" aria-label="Leads right now"><p className="tj-note">Loading today's leads…</p></section>;
  if (!data) return null;

  const bookedCents = data.bookedCents ?? leads.reduce((sum, lead) => sum + (lead.stage === "booked" && lead.bookedCents ? lead.bookedCents : 0), 0);
  const costCents = data.costCents ?? leads.reduce((sum, lead) => sum + (lead.costCents ?? 0), 0);
  const count = (stage: PipelineStageKey) => leads.filter((lead) => lead.stage === stage).length;
  const bookedLeads = count("booked");
  const bookings = bookedLeads + others.length;
  const talkingNow = leads.filter((lead) => lead.ring);
  const needKeys = new Set(needs.map((item) => item.lead.key));
  const time = clock(data.generatedAtMs);
  const day = data.date ? new Date(`${data.date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "Today";
  const live = `Live · ${day} · ${time}`;
  const sourceCount = (key: PipelineSourceKey) => key === "bark" || key === "followups" || key === "past" ? 0 : data.sources.find((item) => item.source === key)?.count ?? 0;
  const panelLead = panelKey ? [...leads, ...others].find((lead) => lead.key === panelKey) ?? null : null;
  const empty = leads.length === 0 && others.length === 0;

  const face = (lead: PipelineLeadView, size: number) => {
    const photo = lead.phone ? getCustomerAvatarUrl(lead.phone, lead.name) : null;
    const ring = lead.ring === "call" ? ORANGE : lead.ring === "texting" ? GREEN : null;
    const source = lead.via ? undefined : SOURCES.find((s) => s.key === lead.source);
    return <span className={`bb-lp-face${lead.stage === "lost" ? " is-lost" : ""}`} style={{ width: size, height: size }}>
      {photo ? <img src={photo} alt="" /> : <span className="bb-lp-initial">{firstName(lead.name)[0]}</span>}
      {ring && <span className="bb-lp-ring" style={{ borderColor: ring }} />}
      {source && <span className="bb-lp-src" style={{ background: source.color }} title={source.name} />}
    </span>;
  };
  const bar = <div className="tj-bar bb-lp-bar" aria-hidden="true">
    {STAGES.map((stage) => { const n = stage.key === "booked" ? bookings : count(stage.key); return n ? <span key={stage.key} style={{ flex: n, background: stage.line }} /> : null; })}
  </div>;
  const statusOf = (lead: PipelineLeadView): { text: string; color: string; live: boolean } => {
    if (lead.ring === "call") return { text: "On a call with Madison", color: "#a4502f", live: true };
    if (lead.ring === "texting") return { text: "Texting now", color: GREEN, live: true };
    if (needKeys.has(lead.key)) return { text: needs.find((item) => item.lead.key === lead.key)!.line, color: "#8a5a10", live: false };
    if (lead.stage === "new") return { text: `Came in ${ago(lead.receivedAtMs, nowMs)}`, color: "#6a6a65", live: false };
    return { text: ledgerNote(lead, nowMs), color: "#6a6a65", live: false };
  };
  const more = (n: number) => n <= 0 ? null : openColumn
    ? <button type="button" className="bb-lp-more" onClick={openColumn}>+{n} more</button>
    : <a className="bb-lp-more" href={LEADS_PAGE_HREF}>+{n} more</a>;
  const dim = (lead: PipelineLeadView) => filter === "needs" ? !needKeys.has(lead.key) : filter === "talking" ? !lead.ring : false;

  // ── Small card (the default) ──
  // "D · Pipeline strip" (owner, 2026-12-26): dark top line, five stage counts, the chosen stage's leads as a list.
  const firstStage: PipelineStageKey = bookings ? "booked" : STAGES.find((stage) => count(stage.key))?.key ?? "booked";
  const picked = stagePick ?? firstStage;
  const pickedHere = picked === "booked" ? [...leads, ...others] : leads;
  const pickedCount = pickedHere.filter((lead) => lead.stage === picked).length;
  // Up to 10 rows, then "+N more" opens them all (owner, 2026-12-26: "it should be 10 rows then a way to click to see all").
  const pickedAll = pickedHere.filter((lead) => lead.stage === picked)
    .sort((a, b) => Number(Boolean(b.ring)) - Number(Boolean(a.ring)) || b.receivedAtMs - a.receivedAtMs);
  const pickedRows = allRows ? pickedAll : pickedAll.slice(0, CARD_ROWS);
  // Same height for every stage (owner, 2026-12-26: tapping a stage moved the board): blank rows fill up to the busiest stage.
  const most = Math.max(...STAGES.map((stage) => stage.key === "booked" ? bookings : count(stage.key)));
  const blankRows = Math.max(0, Math.min(CARD_ROWS, most) - Math.max(1, pickedRows.length));
  const sourceName = (lead: PipelineLeadView) => lead.via ?? SOURCES.find((s) => s.key === lead.source)?.name ?? "";
  const card = <section ref={cardRef} className="tj-card bb-lp-card bb-lp-strip" aria-label="Leads right now">
    <header className="bb-lp-top">
      <div className="bb-lp-top-text">
        <div className="bb-lp-kicker"><i className="tj-live" />Leads right now · {day} · {time}</div>
        {empty ? <b>No leads yet today.</b> : <b className="bb-lp-done">{bookedLeads} of {leads.length} {leads.length === 1 ? "lead" : "leads"} booked <span>·</span> {dollars(bookedCents)}</b>}
        {!empty && <span className="bb-lp-cost"><span>Lead cost <b>{dollars(costCents)}</b></span><i aria-hidden="true" /><span>Per lead <b>{leads.length ? dollars(costCents / leads.length) : "—"}</b></span></span>}
      </div>
      <div className="bb-lp-top-side">
        {!empty && <span className={`bb-lp-flag${needs.length ? " is-warn" : ""}`}>{needs.length ? `${needs.length} need you` : "All on track"}</span>}
        <span className="bb-lp-sources">{SOURCES.filter((source) => source.key !== "followups" && source.key !== "past").map((source) => {
          const n = sourceCount(source.key);
          return <span key={source.key} className={n ? "" : "is-zero"}>{source.name} <b>{n}</b></span>;
        })}</span>
      </div>
    </header>
    {!empty && <>
      <div className="bb-lp-stages" role="group" aria-label="Stages">
        {STAGES.map((stage) => {
          const n = stage.key === "booked" ? bookings : count(stage.key);
          return <button key={stage.key} type="button" className={`bb-lp-stage${n ? "" : " is-zero"}${stage.key === picked ? " is-on" : ""}`} aria-pressed={stage.key === picked} aria-label={`${n} ${stage.label.toLowerCase()}`} onClick={() => { setStagePick(stage.key); setAllRows(false); }}>
            <b>{n}</b><span>{stage.label[0]}{stage.label.slice(1).toLowerCase()}</span>
          </button>;
        })}
      </div>
      {needs.length > 0 && <div className="tj-chips bb-lp-needs">{needs.slice(0, 4).map(({ lead, line }) =>
        <button type="button" key={lead.key} className="tj-chip look-late bb-lp-chip" onClick={() => setPanelKey(lead.key)}>{fullName(lead.name)} · {line.toLowerCase()}</button>)}</div>}
      <div className="bb-lp-rows">
        {pickedCount === 0 && <div className="bb-lp-none">No one {picked === "booked" ? "booked" : picked === "lost" ? "lost" : `in ${STAGE_BY_KEY[picked].label.toLowerCase()}`} yet.</div>}
        {pickedRows.map((lead) => <button key={lead.key} type="button" className="bb-lp-row" title={`${lead.name} · ${ledgerNote(lead, nowMs)}`} aria-label={`${lead.name}, ${ledgerNote(lead, nowMs)}. Open calls and texts`} onClick={() => setPanelKey(lead.key)}>
          <span className="bb-lp-row-who">
            {lead.ring && <i className="bb-lp-live" style={{ background: lead.ring === "call" ? ORANGE : GREEN }} aria-hidden="true" />}
            {face(lead, 28)}<b>{fullName(lead.name)}</b><small>{sourceName(lead)} · {clock(lead.receivedAtMs)}</small>
          </span>
          <span className="bb-lp-row-end">{lead.stage === "booked" && lead.bookedCents ? dollars(lead.bookedCents) : lead.ring === "call" ? "On a call" : lead.ring === "texting" ? "Texting now" : ""}</span>
        </button>)}
        {Array.from({ length: blankRows }, (_, i) => <span key={`blank${i}`} className="bb-lp-row bb-lp-blank" aria-hidden="true" />)}
        {pickedCount > pickedRows.length ? <button type="button" className="bb-lp-more" onClick={() => setAllRows(true)}>+{pickedCount - pickedRows.length} more</button>
          : most > CARD_ROWS && !allRows && <button type="button" className="bb-lp-more bb-lp-blank" tabIndex={-1} aria-hidden="true">+0 more</button>}
      </div>
    </>}
    <footer className="bb-lp-bottom">
      <span>{empty ? "" : "Tap a stage to see its leads"}</span>
      {!empty && <button type="button" className="tj-btn" onClick={expand}>Expand</button>}
      <a className="tj-btn tj-main" href={LEADS_PAGE_HREF}>Open Leads</a>
    </footer>
  </section>;

  // ── Full view over the board (Expand) ──
  const tiles = [
    { label: "Booked today", value: dollars(bookedCents), sub: `${bookings} ${bookings === 1 ? "booking" : "bookings"}`, dot: STAGE_BY_KEY.booked.line, money: true },
    { label: "Talking now", value: String(talkingNow.length), sub: "texting or on a call", dot: STAGE_BY_KEY.talking.line, money: false },
    { label: "Lead cost", value: dollars(costCents), sub: `${leads.length ? dollars(costCents / leads.length) : "—"} per lead`, dot: "#a3a39e", money: false },
    { label: "Need you", value: String(needs.length), sub: needs.length ? "tap to see who" : "nobody right now", dot: "#c9a23c", money: false },
  ];
  const filters: Array<[LeadFilter, string]> = [["all", "All leads"], ["needs", "Needs you"], ["talking", "Talking now"]];
  const fullView = full && (host || typeof document === "undefined") ? <FullFrame host={host} onClose={shrink}>
    <div className="tj-full-bar">
      <button type="button" className="tj-icon tj-back" aria-label="Back to the board" title="Back (Esc)" onClick={shrink} data-autofocus="1"><ArrowLeft size={20} /></button>
      <Filter size={18} aria-hidden="true" />
      <b>Leads right now</b>
      <span className="tj-full-live"><i className="tj-live" />{live}</span>
      <div className="tj-seg" role="tablist" aria-label="Show">
        {filters.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={filter === key} className={filter === key ? "is-on" : ""} onClick={() => setFilter(key)}>{label}</button>)}
      </div>
      <a className="tj-btn tj-main" href={LEADS_PAGE_HREF}>Open Leads</a>
    </div>
    <div className="tj-full-body">
      <div className="tj-full-main">
        <div className="tj-tiles">
          <div className="tj-tile tj-tile-wide"><div className="tj-done"><b>{bookedLeads}</b><span>of {leads.length} {leads.length === 1 ? "lead" : "leads"} booked</span></div>{bar}</div>
          {tiles.map((tile) => <div key={tile.label} className="tj-tile"><span><i style={{ background: tile.dot }} />{tile.label}</span><b className={tile.money ? "bb-lp-money" : ""}>{tile.value}</b><small className="bb-lp-sub">{tile.sub}</small></div>)}
        </div>
        <div className="bb-lp-pair">
          <div className="bb-lp-box">
            <span className="bb-lp-box-label"><i style={{ background: "#c9a23c" }} />Needs you</span>
            {needs.length === 0 ? <p className="bb-lp-quiet">Nobody is waiting on us right now.</p> : <div className="bb-lp-needs">
              {needs.map(({ lead, line }) => <button key={lead.key} type="button" className="bb-lp-need" onClick={() => setPanelKey(lead.key)}>
                {face(lead, 30)}<span><b>{lead.name} went quiet</b><small>{line}{lead.stage === "quoted" ? " since the price" : ""}.</small></span></button>)}
            </div>}
          </div>
          <div className="bb-lp-box">
            <span className="bb-lp-box-label"><i style={{ background: STAGE_BY_KEY.talking.line }} />Talking right now</span>
            {talkingNow.length === 0 ? <p className="bb-lp-quiet">No one is texting or on a call right now.</p> : <div className="bb-lp-pills">
              {talkingNow.map((lead) => { const status = statusOf(lead); return <button key={lead.key} type="button" className="bb-lp-pill" onClick={() => setPanelKey(lead.key)}>
                {face(lead, 30)}<span><b>{lead.name}</b><small style={{ color: status.color }}>{status.text}</small></span></button>; })}
            </div>}
            <p className="bb-lp-legend">Green ring: texting in the last 15 minutes. Orange: on a call with Madison.</p>
          </div>
        </div>
        <div className="bb-lp-kanban">
          {STAGES.map((stage) => {
            const here = stage.key === "booked" ? [...leads, ...others] : leads;
            const n = here.filter((lead) => lead.stage === stage.key).length;
            const { faces, more: extra } = stageFaces(here, stage.key);
            return <section key={stage.key} className="bb-lp-lane" style={{ background: stage.fill }} aria-label={`${n} ${stage.label.toLowerCase()}`}>
              <h4 style={{ color: stage.ink }}><b>{n}</b> {stage.label}
                {stage.key === "booked" && bookedCents > 0 && <em>{dollars(bookedCents)}</em>}</h4>
              <small className="bb-lp-lane-sub">{stage.sub}</small>
              {faces.map((lead) => { const status = statusOf(lead); const job = jobLine(lead); return <button key={lead.key} type="button" className={`bb-lp-lead${dim(lead) ? " is-dim" : ""}`}
                aria-label={`${lead.name}, ${stageName(lead.stage)}, ${status.text}. Open calls and texts`} onClick={() => setPanelKey(lead.key)}>
                <span className="bb-lp-lead-top">{face(lead, 32)}<span><b>{lead.name}</b><small>{lead.via ?? SOURCES.find((s) => s.key === lead.source)?.name}</small></span></span>
                {job && <span className="bb-lp-job">{job}</span>}
                <span className="bb-lp-status" style={{ color: status.color }}>{status.live && <i style={{ background: status.color }} />}{status.text}</span>
              </button>; })}
              {more(extra)}
            </section>;
          })}
        </div>
      </div>
    </div>
  </FullFrame> : null;

  return <>
    {card}
    {fullView}
    {panelLead && <LeadHistoryPanel lead={panelLead} nowMs={nowMs} openTexts={open} onClose={closePanel} />}
  </>;
}

/** The full view's frame: over the board (inside .bb-main), else the whole page. Esc goes back. */
function FullFrame({ host, onClose, children }: { host: HTMLElement | null; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.querySelector(".bb-fu-layer")) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const frame = <div ref={ref} className="tj-full bb-lp-full" data-host={!host || typeof document === "undefined" || host === document.body ? "page" : "main"} role="dialog" aria-modal="true" aria-label="Leads right now">{children}</div>;
  return host ? createPortal(frame, host) : frame;
}
