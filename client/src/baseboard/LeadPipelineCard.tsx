/**
 * "Leads right now" card (owner-approved 2026-12-24): under Maya's reply when someone asks where the leads are. It shows
 * today's leads (New York time) flowing from their source (Thumbtack, Website, Phone call, Google, Bark) into the stages
 * New → Talking → Quoted → Booked / Lost, each lead as its client photo (the same photos as texts). A green ring: the
 * customer has answered and texts went back and forth in the last 15 minutes. An orange ring: Madison is on a call with
 * them now. Tapping a face opens a side panel with that lead's calls and texts (LeadHistoryPanel, owner-approved 2026-12-24),
 * which has "Open texts" for the existing texts drawer. The card refreshes about every 30 seconds while it is on screen.
 * Look (design "A · Ledger", built for the owner to compare with D, 2026-12-24): no box. Big numbers (leads today, booked today,
 * new), then one column per stage with a coloured rule, the count and up to 3 people (face, name, a short note), then the
 * sources and Open Leads. When the chat is narrow (under 620px) the columns become rows, so nothing gets squeezed.
 * Display only: it reads leadBoard.pipelineToday (server/leads/leadPipelineToday.ts) and never sends or changes anything.
 */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { BB_SIDEBAR_ITEMS } from "./shellModel";
import { LeadsColumnOpener } from "./leadsColumn";
import { trpc } from "@/lib/trpc";
import { getCustomerAvatarUrl } from "@/lib/customerAvatar";
import { LeadHistoryPanel } from "./LeadHistoryPanel";
import "./lead-pipeline.css";
import { LedgerEnteredProvider, RollingNumber, useLedgerArrivals, useLedgerEntrance } from "./ledgerMotion";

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
/** "$1,240": whole dollars. */
export const dollars = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;
/** "now", "2 min ago", "1 hr ago". */
export const ago = (ms: number, nowMs: number) => {
  const minutes = Math.max(0, Math.floor((nowMs - ms) / 60_000));
  return minutes < 1 ? "now" : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} hr ago`;
};
/** One activity line, in plain words ("Just texted Maria", "Ava booked · $214"). */
export function activityWords(item: PipelineActivityView, lead: PipelineLeadView, nowMs: number): { before: string; name: string; after: string } {
  const name = firstName(lead.name), source = SOURCES.find((s) => s.key === lead.source)?.name ?? "";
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

export function LeadPipelineCard() {
  const [ref, onScreen] = useOnScreen<HTMLElement>();
  const query = trpc.leadBoard.pipelineToday.useQuery(undefined, {
    enabled: onScreen, refetchInterval: onScreen ? REFRESH_MS : false, refetchIntervalInBackground: false, refetchOnWindowFocus: onScreen, retry: 1,
  });
  const entered = useLedgerEntrance(ref, Boolean(query.data));
  useLedgerArrivals(ref, query.data?.generatedAtMs ?? null);
  return <article ref={ref} className="bb-ledger" aria-label="Leads right now">
    <LedgerEnteredProvider value={entered}>
      <LeadPipelineView data={query.data ?? null} loading={query.isLoading && onScreen} failed={Boolean(query.error) && !query.data} />
    </LedgerEnteredProvider>
  </article>;
}

type PipelineData = { date: string; generatedAtMs: number; bookedCents?: number; costCents?: number; sources: Array<{ source: PipelineSourceKey; count: number }>; leads: PipelineLeadView[]; activity?: PipelineActivityView[];
  /** Every other booking made today (owner, 2026-12-25): in the Booked column and "booked today", not in the leads. */
  otherBookings?: PipelineBookingView[] };

/** A lead's short note under their name ("Texting now", "$214", "Thumbtack · 25 min ago"). */
export function ledgerNote(lead: PipelineLeadView, nowMs: number): string {
  if (lead.ring === "call") return "On a call with Madison";
  if (lead.ring === "texting") return "Texting now";
  const source = lead.via ?? SOURCES.find((s) => s.key === lead.source)?.name ?? "";
  if (lead.stage === "booked" && lead.bookedCents) return `${dollars(lead.bookedCents)} · ${source}`;
  return `${source} · ${ago(lead.lastTextAtMs ?? lead.receivedAtMs, nowMs)}`;
}

/** The card's picture (separate from the data so it can be checked with invented leads). */
export function LeadPipelineView({ data, loading = false, failed = false }: { data: PipelineData | null; loading?: boolean; failed?: boolean }) {
  const open = useContext(LeadPipelineOpener);
  const openColumn = useContext(LeadsColumnOpener);
  const [panelKey, setPanelKey] = useState<string | null>(null);
  const closePanel = useCallback(() => setPanelKey(null), []);
  const leads = data?.leads ?? [];
  const nowMs = data?.generatedAtMs ?? 0;
  const bookedCents = data?.bookedCents ?? leads.reduce((sum, lead) => sum + (lead.stage === "booked" && lead.bookedCents ? lead.bookedCents : 0), 0);
  const costCents = data?.costCents ?? leads.reduce((sum, lead) => sum + (lead.costCents ?? 0), 0);
  const sourceName = (lead: PipelineLeadView) => lead.via ?? SOURCES.find((s) => s.key === lead.source)?.name ?? "";
  const others = otherBookingFaces(data?.otherBookings);

  if (failed) return <p className="bb-ledger-note">Today's leads couldn't be loaded. It tries again in a moment.</p>;
  if (loading && !data) return <p className="bb-ledger-note">Loading today's leads…</p>;
  if (!data) return null;

  const person = (lead: PipelineLeadView) => {
    const photo = lead.phone ? getCustomerAvatarUrl(lead.phone, lead.name) : null;
    const ring = lead.ring === "call" ? ORANGE : lead.ring === "texting" ? GREEN : null;
    const source = lead.via ? undefined : SOURCES.find((s) => s.key === lead.source);
    const note = ledgerNote(lead, nowMs);
    const inside = <>
      <span className={`bb-ledger-face${lead.stage === "lost" ? " is-lost" : ""}`}>
        {photo ? <img src={photo} alt="" /> : <span className="bb-ledger-initial">{firstName(lead.name)[0]}</span>}
        {ring && <span className="bb-ledger-ring" style={{ borderColor: ring }} />}
        {source && <span className="bb-ledger-source-dot" style={{ background: source.color }} title={source.name} />}
      </span>
      <span className="bb-ledger-who"><strong>{lead.name}</strong><small>{note}</small></span>
    </>;
    const label = `${lead.name} · ${note} · ${sourceName(lead)}`;
    return <button key={lead.key} type="button" className="bb-ledger-person" title={label} aria-label={`${label}. Open calls and texts`} onClick={() => setPanelKey(lead.key)}
      data-motion-key={`${lead.key}:${lead.stage}`} data-motion-good={lead.stage === "booked" ? "1" : undefined}>{inside}</button>;
  };
  const newCount = leads.filter((lead) => lead.stage === "new").length;
  const panelLead = panelKey ? [...leads, ...others].find((lead) => lead.key === panelKey) ?? null : null;
  const sourceCount = (key: PipelineSourceKey) => key === "bark" || key === "followups" || key === "past" ? 0 : data.sources.find((item) => item.source === key)?.count ?? 0;

  return <>
    <div className="bb-ledger-top">
      <div className="bb-ledger-big"><strong><RollingNumber value={leads.length} /></strong><span>{leads.length === 1 ? "lead today" : "leads today"}</span></div>
      <div className="bb-ledger-big is-money"><strong><RollingNumber value={bookedCents} format={dollars} /></strong><span>booked today</span></div>
      <div className="bb-ledger-big is-new"><strong><RollingNumber value={newCount} /></strong><span>new</span></div>
      {/* Lead cost (owner, 2026-12-24): what today's leads cost, and blended cost per lead = total cost / all leads today. */}
      <div className="bb-ledger-big is-cost"><strong><RollingNumber value={costCents} format={dollars} /></strong><span>lead cost</span></div>
      <div className="bb-ledger-big is-cost"><strong>{leads.length ? <RollingNumber value={costCents / leads.length} format={dollars} /> : "—"}</strong><span>per lead</span></div>
      <span className="bb-ledger-live" title={`Updated ${clock(data.generatedAtMs)}`}><i aria-hidden="true" />Live · updated {clock(data.generatedAtMs)}</span>
    </div>
    {leads.length === 0 && others.length === 0 ? <p className="bb-ledger-note">No leads yet today.</p> : <div className="bb-ledger-cols">
      {STAGES.map((stage) => {
        // Booked also shows every other booking made today (owner, 2026-12-25), after today's leads that booked.
        const here = stage.key === "booked" ? [...leads, ...others] : leads;
        const { faces, more } = stageFaces(here, stage.key);
        const count = here.filter((lead) => lead.stage === stage.key).length;
        return <section key={stage.key} className={`bb-ledger-col${count ? "" : " is-empty"}`} style={{ borderTopColor: stage.line, ["--bb-ledger-rule" as string]: stage.line } as React.CSSProperties} aria-label={`${count} ${stage.label.toLowerCase()}`}>
          <h4 style={{ color: stage.ink }}><b>{count}</b> {stage.label.charAt(0) + stage.label.slice(1).toLowerCase()}
            {stage.key === "booked" && bookedCents > 0 && <span className="bb-ledger-col-money">{dollars(bookedCents)}</span>}</h4>
          <div className="bb-ledger-people">
            {faces.map(person)}
            {more > 0 && (openColumn
              ? <button type="button" className="bb-ledger-more" onClick={openColumn}>+{more} more</button>
              : <a className="bb-ledger-more" href={LEADS_PAGE_HREF}>+{more} more</a>)}
          </div>
        </section>;
      })}
    </div>}
    <div className="bb-ledger-foot">
      <span className="bb-ledger-sources">{SOURCES.filter((source) => source.key !== "followups" && source.key !== "past").map((source) => {
        const count = sourceCount(source.key);
        return <span key={source.key} className={count ? "" : "is-zero"}>{count > 0 && <i style={{ background: source.color }} aria-hidden="true" />}{count} {source.name}</span>;
      })}</span>
      <a className="bb-ledger-open" href={LEADS_PAGE_HREF}>Open Leads</a>
    </div>
    {panelLead && <LeadHistoryPanel lead={panelLead} nowMs={nowMs} openTexts={open} onClose={closePanel} />}
  </>;
}
