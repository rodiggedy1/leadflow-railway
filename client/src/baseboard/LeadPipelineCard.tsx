/**
 * "Leads right now" card (owner-approved 2026-12-24): under Maya's reply when someone asks where the leads are. It shows
 * today's leads (New York time) flowing from their source (Thumbtack, Website, Phone call, Google, Bark) into the stages
 * New → Talking → Quoted → Booked / Lost, each lead as its client photo (the same photos as texts). A green ring: the
 * customer has answered and texts went back and forth in the last 15 minutes. An orange ring: Madison is on a call with
 * them now. Tapping a face opens that lead's texts. The card refreshes about every 30 seconds while it is on screen.
 * Look (owner's pick 2026-12-24, design "D · Maya says it"): no box. Maya's reply is one sentence with the counts and the faces
 * ("6 leads so far today. 1 new, 1 talking, 2 quoted, 1 booked for $214, and 1 lost"), a thin bar by stage, where the leads
 * came from, the latest change on one line, and two buttons: Call (opens that lead's texts, where the Call button is) and
 * Open Leads. No moving ticker, no minimize.
 * Display only: it reads leadBoard.pipelineToday (server/leads/leadPipelineToday.ts) and never sends or changes anything.
 */
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { BB_SIDEBAR_ITEMS } from "./shellModel";
import { trpc } from "@/lib/trpc";
import { getCustomerAvatarUrl } from "@/lib/customerAvatar";
import "./lead-pipeline.css";

export type PipelineSourceKey = "thumbtack" | "website" | "phone" | "google" | "bark" | "followups" | "past";
export type PipelineStageKey = "new" | "talking" | "quoted" | "booked" | "lost";
export type PipelineLeadView = {
  key: string; sessionId: number; name: string; phone: string | null; source: PipelineSourceKey; stage: PipelineStageKey; ring: "call" | "texting" | null;
  receivedAtMs: number; lastTextAtMs: number | null; serviceType: string | null; bedrooms: string | null; bathrooms: string | null; address: string | null;
  bookedCents?: number | null;
};
export type PipelineActivityView = { leadKey: string; kind: "new" | "texted" | "replied" | "quoted" | "booked" | "lost" | "optout" | "call"; atMs: number };

/** How the page opens a lead's texts (the existing text drawer). Without it, a face links to the lead's page. */
export const LeadPipelineOpener = createContext<((lead: PipelineLeadView) => void) | null>(null);

/** Whether a message carries the card (metadata.leadPipeline from Maya's show_lead_pipeline). */
export function leadPipelineFromMetadata(metadata: string | null | undefined): boolean {
  if (!metadata || !metadata.includes("leadPipeline")) return false;
  try { return Boolean((JSON.parse(metadata) as { leadPipeline?: unknown }).leadPipeline); } catch { return false; }
}

export const REFRESH_MS = 30_000;
/** Faces shown for one stage in the sentence; the rest are a "+N" badge. */
export const MAX_FACES = 3;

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
  return <article ref={ref} className="bb-leadsnow" aria-label="Leads right now">
    <LeadPipelineView data={query.data ?? null} loading={query.isLoading && onScreen} failed={Boolean(query.error) && !query.data} />
  </article>;
}

type PipelineData = { date: string; generatedAtMs: number; bookedCents?: number; sources: Array<{ source: PipelineSourceKey; count: number }>; leads: PipelineLeadView[]; activity?: PipelineActivityView[] };

/** The card's picture (separate from the data so it can be checked with invented leads). */
export function LeadPipelineView({ data, loading = false, failed = false }: { data: PipelineData | null; loading?: boolean; failed?: boolean }) {
  const open = useContext(LeadPipelineOpener);
  const leads = data?.leads ?? [];
  const nowMs = data?.generatedAtMs ?? 0;
  const activity = (data?.activity ?? []).flatMap((item) => { const lead = leads.find((l) => l.key === item.leadKey); return lead ? [{ item, lead }] : []; });
  const bookedCents = data?.bookedCents ?? leads.reduce((sum, lead) => sum + (lead.stage === "booked" && lead.bookedCents ? lead.bookedCents : 0), 0);
  const stageWord = (lead: PipelineLeadView) => lead.stage === "booked" && lead.bookedCents ? `booked ${dollars(lead.bookedCents)}` : STAGES.find((stage) => stage.key === lead.stage)?.label.toLowerCase() ?? "";
  const tag = (lead: PipelineLeadView) => `${lead.name} · ${lead.ring === "call" ? "Madison on a call" : lead.ring === "texting" ? "texting now" : stageWord(lead)} · ${SOURCES.find((s) => s.key === lead.source)?.name ?? ""}`;
  const photoOf = (lead: PipelineLeadView) => {
    const photo = lead.phone ? getCustomerAvatarUrl(lead.phone, lead.name) : null;
    return photo ? <img src={photo} alt="" /> : <span className="bb-leadsnow-initial">{firstName(lead.name)[0]}</span>;
  };
  /** A lead's face: opens their texts (or the lead's page when the page has no text drawer). */
  const faceLink = (lead: PipelineLeadView, className: string, inside: React.ReactNode, label: string) => open
    ? <button key={lead.key} type="button" className={className} title={tag(lead)} aria-label={`${label}. Open texts`} onClick={() => open(lead)}>{inside}</button>
    : <a key={lead.key} className={className} title={tag(lead)} aria-label={`${label}. Open lead`} href={`/admin/leads?leadId=${lead.sessionId}`}>{inside}</a>;
  const face = (lead: PipelineLeadView) => {
    const ring = lead.ring === "call" ? ORANGE : lead.ring === "texting" ? GREEN : null;
    return faceLink(lead, `bb-leadsnow-face${lead.stage === "lost" ? " is-lost" : ""}`,
      <>{photoOf(lead)}{ring && <span className="bb-leadsnow-ring" style={{ borderColor: ring }} />}</>, tag(lead));
  };

  if (failed) return <p className="bb-leadsnow-note">Today's leads couldn't be loaded. It tries again in a moment.</p>;
  if (loading && !data) return <p className="bb-leadsnow-note">Loading today's leads…</p>;
  if (!data) return null;

  const parts = STAGES.flatMap((stage) => {
    const count = leads.filter((lead) => lead.stage === stage.key).length;
    if (!count) return [];
    const { faces, more } = stageFaces(leads, stage.key);
    return [<span key={stage.key} className="bb-leadsnow-part">
      <b style={{ color: stage.ink }}>{count} {stage.label.toLowerCase()}</b>
      <span className="bb-leadsnow-faces">{faces.map(face)}{more > 0 && <span className="bb-leadsnow-more">+{more}</span>}</span>
      {stage.key === "booked" && bookedCents > 0 && <> for <b className="bb-leadsnow-money">{dollars(bookedCents)}</b></>}
    </span>];
  });
  const sentence = parts.flatMap((part, index) => index === 0 ? [part] : [index === parts.length - 1 ? (parts.length > 2 ? ", and " : " and ") : ", ", part]);
  const counts = STAGES.map((stage) => ({ stage, count: leads.filter((lead) => lead.stage === stage.key).length })).filter((item) => item.count > 0);
  const from = SOURCES.flatMap((source) => {
    const count = source.key === "bark" || source.key === "followups" || source.key === "past" ? 0 : data.sources.find((item) => item.source === source.key)?.count ?? 0;
    return count ? [`${count} ${source.name}`] : [];
  });
  const latest = activity[0];
  const callLead = stageFaces(leads, "new").faces[0];

  return <>
    <p className="bb-leadsnow-sentence">
      {leads.length === 0 ? "No leads yet today." : <><b>{leads.length} {leads.length === 1 ? "lead" : "leads"}</b> so far today. {sentence}.</>}
    </p>
    {counts.length > 0 && <div className="bb-leadsnow-bar" role="img" aria-label={counts.map((item) => `${item.count} ${item.stage.label.toLowerCase()}`).join(", ")}>
      {counts.map((item) => <span key={item.stage.key} style={{ flexGrow: item.count, background: item.stage.line }} />)}
    </div>}
    <div className="bb-leadsnow-meta">
      <span>{from.length > 0 ? `From ${from.join(" · ")}` : ""}</span>
      <span className="bb-leadsnow-live" title={`Updated ${clock(data.generatedAtMs)}`}><i aria-hidden="true" />Live · updated {clock(data.generatedAtMs)}</span>
    </div>
    {latest && (() => {
      const w = activityWords(latest.item, latest.lead, nowMs);
      return <div className="bb-leadsnow-latest">
        <span className="bb-leadsnow-latest-label">Latest</span>
        {faceLink(latest.lead, "bb-leadsnow-latest-row", <><span className="bb-leadsnow-face is-small">{photoOf(latest.lead)}</span>
          <span>{w.before}<b>{w.name}</b>{w.after} <em>· {ago(latest.item.atMs, nowMs)}</em></span></>, `${w.before}${w.name}${w.after}`)}
      </div>;
    })()}
    <div className="bb-leadsnow-actions">
      {callLead && faceLink(callLead, "bb-leadsnow-action", <><span className="bb-leadsnow-face is-small">{photoOf(callLead)}</span>Call {firstName(callLead.name)}</>,
        `Call ${firstName(callLead.name)}`)}
      <a className="bb-leadsnow-action" href={LEADS_PAGE_HREF}>Open Leads</a>
    </div>
  </>;
}
