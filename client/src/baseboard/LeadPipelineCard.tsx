/**
 * "Leads right now" card (owner-approved 2026-12-24): under Maya's reply when someone asks where the leads are. It shows
 * today's leads (New York time) flowing from their source (Thumbtack, Website, Phone call, Google, Bark) into the stages
 * New → Talking → Quoted → Booked / Lost, each lead as its client photo (the same photos as texts). A green ring: the
 * customer has answered and texts went back and forth in the last 15 minutes. An orange ring: Madison is on a call with
 * them now. Tapping a face opens that lead's texts. The card refreshes about every 30 seconds while it is on screen.
 * Display only: it reads leadBoard.pipelineToday (server/leads/leadPipelineToday.ts) and never sends or changes anything.
 */
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { getCustomerAvatarUrl } from "@/lib/customerAvatar";
import "./lead-pipeline.css";

export type PipelineSourceKey = "thumbtack" | "website" | "phone" | "google" | "bark";
export type PipelineStageKey = "new" | "talking" | "quoted" | "booked" | "lost";
export type PipelineLeadView = {
  key: string; sessionId: number; name: string; phone: string | null; source: PipelineSourceKey; stage: PipelineStageKey; ring: "call" | "texting" | null;
  receivedAtMs: number; lastTextAtMs: number | null; serviceType: string | null; bedrooms: string | null; bathrooms: string | null; address: string | null;
  bookedCents?: number | null;
};

/** How the page opens a lead's texts (the existing text drawer). Without it, a face links to the lead's page. */
export const LeadPipelineOpener = createContext<((lead: PipelineLeadView) => void) | null>(null);

/** Whether a message carries the card (metadata.leadPipeline from Maya's show_lead_pipeline). */
export function leadPipelineFromMetadata(metadata: string | null | undefined): boolean {
  if (!metadata || !metadata.includes("leadPipeline")) return false;
  try { return Boolean((JSON.parse(metadata) as { leadPipeline?: unknown }).leadPipeline); } catch { return false; }
}

export const REFRESH_MS = 30_000;
/** Faces shown in one stage; the rest are a "+N" badge. */
export const MAX_FACES = 7;

const SOURCES: Array<{ key: PipelineSourceKey; name: string; color: string }> = [
  { key: "thumbtack", name: "Thumbtack", color: "#3d74a8" }, { key: "website", name: "Website", color: "#7d5bb0" },
  { key: "phone", name: "Phone call", color: "#b9563f" }, { key: "google", name: "Google", color: "#99761c" }, { key: "bark", name: "Bark", color: "#5a8540" },
];
const STAGES: Array<{ key: PipelineStageKey; label: string; sub: string; ink: string; fill: string; line: string }> = [
  // "Calm garden" look (owner's pick, 2026-12-24: option A3).
  { key: "new", label: "NEW", sub: "just came in", ink: "#2f5e96", fill: "#eaf2fa", line: "#6f98c6" },
  { key: "talking", label: "TALKING", sub: "they answered", ink: "#2a6b40", fill: "#e8f4eb", line: "#6faa80" },
  { key: "quoted", label: "QUOTED", sub: "got a price", ink: "#5e4494", fill: "#f1ecf8", line: "#9b83c6" },
  { key: "booked", label: "BOOKED", sub: "today", ink: "#7a5a06", fill: "#fbf2d9", line: "#c9a23c" },
  { key: "lost", label: "LOST", sub: "or opted out", ink: "#9a4335", fill: "#f8eae7", line: "#cc8a7e" },
];
/** Positions in a 100 × 55 box (the demo's layout, with Bark added under Google). Source labels sit in the map's left margin. */
const H = 55;
const NODE: Record<string, [number, number]> = {
  thumbtack: [3, 7], website: [3, 17], phone: [3, 27], google: [3, 37], bark: [3, 47],
  new: [25, 27], talking: [47, 27], quoted: [67, 18], booked: [89, 10], lost: [89, 36],
};
const EDGES: Array<[string, string]> = [["thumbtack", "new"], ["website", "new"], ["phone", "new"], ["google", "new"], ["bark", "new"],
  ["new", "talking"], ["talking", "quoted"], ["quoted", "booked"], ["quoted", "lost"], ["talking", "lost"]];
const GREEN = "#2f7a55", ORANGE = "#c2654a";
const pct = (value: number) => `${value.toFixed(2)}%`;
const firstName = (name: string) => name.trim().split(/\s+/)[0] || "Lead";
/** "$1,240": whole dollars. */
export const dollars = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;
const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(ms));

/** How many leads went along each line (thicker line, more leads). */
export function edgeCounts(leads: PipelineLeadView[]): Record<string, number> {
  const at = (stages: PipelineStageKey[]) => leads.filter((lead) => stages.includes(lead.stage)).length;
  const counts: Record<string, number> = {
    "new>talking": at(["talking", "quoted", "booked"]), "talking>quoted": at(["quoted", "booked"]), "quoted>booked": at(["booked"]),
    "quoted>lost": 0, "talking>lost": at(["lost"]),
  };
  for (const source of SOURCES) counts[`${source.key}>new`] = leads.filter((lead) => lead.source === source.key).length;
  return counts;
}

/** Where each face sits in its stage: the first in the middle, the next six around it; the rest are counted. */
export function packFaces(leads: PipelineLeadView[], stage: PipelineStageKey): { faces: Array<{ lead: PipelineLeadView; x: number; y: number }>; more: number } {
  const here = leads.filter((lead) => lead.stage === stage)
    // Live conversations first, then the newest.
    .sort((a, b) => Number(Boolean(b.ring)) - Number(Boolean(a.ring)) || b.receivedAtMs - a.receivedAtMs);
  const [cx, cy] = NODE[stage];
  const faces = here.slice(0, MAX_FACES).map((lead, index) => {
    if (index === 0) return { lead, x: cx, y: cy };
    const angle = (index - 1) * Math.PI / 3 - Math.PI / 2;
    return { lead, x: cx + 3.6 * Math.cos(angle), y: cy + 3.6 * Math.sin(angle) };
  });
  return { faces, more: Math.max(0, here.length - MAX_FACES) };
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
  return <article ref={ref} className="bb-pipeline" aria-label="Leads right now">
    <LeadPipelineView data={query.data ?? null} loading={query.isLoading && onScreen} failed={Boolean(query.error) && !query.data} />
  </article>;
}

type PipelineData = { date: string; generatedAtMs: number; bookedCents?: number; sources: Array<{ source: PipelineSourceKey; count: number }>; leads: PipelineLeadView[] };

/** The card's picture (separate from the data so it can be checked with invented leads). */
export function LeadPipelineView({ data, loading = false, failed = false }: { data: PipelineData | null; loading?: boolean; failed?: boolean }) {
  const open = useContext(LeadPipelineOpener);
  const [picked, setPicked] = useState<string | null>(null);
  const leads = data?.leads ?? [];
  const counts = edgeCounts(leads);
  const sourceCount = (key: PipelineSourceKey) => key === "bark" ? 0 : data?.sources.find((source) => source.source === key)?.count ?? 0;
  const live = leads.filter((lead) => lead.ring !== null);
  const booked = leads.filter((lead) => lead.stage === "booked").length;
  const bookedCents = data?.bookedCents ?? leads.reduce((sum, lead) => sum + (lead.stage === "booked" && lead.bookedCents ? lead.bookedCents : 0), 0);
  const stageWord = (lead: PipelineLeadView) => lead.stage === "booked" && lead.bookedCents ? `booked ${dollars(lead.bookedCents)}` : STAGES.find((stage) => stage.key === lead.stage)?.label.toLowerCase() ?? "";
  const tag = (lead: PipelineLeadView) => `${lead.name} · ${lead.ring === "call" ? "Madison on a call" : lead.ring === "texting" ? "texting now" : stageWord(lead)} · ${SOURCES.find((s) => s.key === lead.source)?.name ?? ""}`;
  const choose = (lead: PipelineLeadView) => { setPicked(lead.key); open?.(lead); };
  const face = (lead: PipelineLeadView, size: number) => {
    const photo = lead.phone ? getCustomerAvatarUrl(lead.phone, lead.name) : null;
    return photo ? <img src={photo} alt="" className={lead.stage === "lost" ? "is-lost" : ""} /> : <span className="bb-pipeline-initial" style={{ fontSize: size * 0.42 }}>{firstName(lead.name)[0]}</span>;
  };
  const faceButton = (lead: PipelineLeadView, x: number, y: number) => {
    const ring = lead.ring === "call" ? ORANGE : lead.ring === "texting" ? GREEN : null;
    const chosen = picked === lead.key;
    const style = { left: pct(x), top: pct(y / H * 100), borderColor: chosen ? "#242522" : lead.stage === "booked" ? "#315a49" : "#ffffff" };
    const inside = <>{face(lead, 30)}{ring && <span className="bb-pipeline-ring" style={{ borderColor: ring }} />}{chosen && <span className="bb-pipeline-tag">{tag(lead)}</span>}</>;
    return open
      ? <button key={lead.key} type="button" className={`bb-pipeline-face${chosen ? " is-picked" : ""}`} style={style} title={tag(lead)} aria-label={`${tag(lead)}. Open texts`} onClick={() => choose(lead)}>{inside}</button>
      : <a key={lead.key} className={`bb-pipeline-face${chosen ? " is-picked" : ""}`} style={style} title={tag(lead)} aria-label={`${tag(lead)}. Open lead`} href={`/admin/leads?leadId=${lead.sessionId}`}>{inside}</a>;
  };

  return <>
    <header className="bb-pipeline-head">
      <div className="bb-pipeline-head-main">
        <div className="bb-pipeline-title"><h3>Leads right now</h3><span className="bb-pipeline-live"><span />LIVE</span>{data && <span className="bb-pipeline-clock">{clock(data.generatedAtMs)}</span>}</div>
        <div className="bb-pipeline-chips">
          <span>{leads.length} lead{leads.length === 1 ? "" : "s"} today</span>
          <span className="is-booked">{booked} booked</span>
          <span className="is-live">{live.length} talking now</span>
        </div>
      </div>
      <div className="bb-pipeline-money" aria-label={`${dollars(bookedCents)} booked today`}><strong>{dollars(bookedCents)}</strong><span>booked today</span></div>
    </header>
    {failed ? <p className="bb-pipeline-note">Today's leads couldn't be loaded. It tries again in a moment.</p>
      : loading && !data ? <p className="bb-pipeline-note">Loading today's leads…</p>
      : <div className="bb-pipeline-stage-wrap">
        <div className="bb-pipeline-map">
          <svg aria-hidden="true" viewBox={`0 0 100 ${H}`} preserveAspectRatio="none">
            {EDGES.map(([a, b]) => {
              const A = NODE[a], B = NODE[b], dx = (B[0] - A[0]) / 2, count = counts[`${a}>${b}`] ?? 0;
              const color = SOURCES.find((s) => s.key === a)?.color ?? STAGES.find((s) => s.key === (b === "lost" ? "lost" : a))?.line ?? "#6f98c6";
              const d = `M${A} C${[A[0] + dx, A[1]]} ${[B[0] - dx, B[1]]} ${B}`, weight = Math.min(count, 6);
              // A soft band, with a dotted trail on top that flows toward the next stage when leads went that way.
              return <g key={`${a}>${b}`}>
                <path d={d} fill="none" stroke={color} strokeOpacity={count ? 0.14 : 0.07} strokeWidth={5 + weight * 3} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                <path className={count ? "bb-pipeline-trail is-moving" : "bb-pipeline-trail"} d={d} fill="none" stroke={color} strokeOpacity={count ? 0.9 : 0.35}
                  strokeWidth={2 + weight} strokeDasharray="1 9" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              </g>;
            })}
          </svg>
          {STAGES.map((stage) => {
            const [x, y] = NODE[stage.key], count = leads.filter((lead) => lead.stage === stage.key).length;
            return <div key={stage.key}>
              {stage.key === "talking" && live.length > 0 && <div className="bb-pipeline-halo" style={{ left: pct(x), top: pct(y / H * 100), borderColor: stage.line }} />}
              <div className="bb-pipeline-node" style={{ left: pct(x), top: pct(y / H * 100), borderColor: stage.line, background: stage.fill }} />
              <div className="bb-pipeline-node-label" style={{ left: pct(x), top: pct(y / H * 100) }}>
                <span style={{ color: stage.ink }}>{stage.label}</span><strong>{count}</strong>
                {stage.key === "booked" && bookedCents > 0 ? <b className="bb-pipeline-booked-money">{dollars(bookedCents)}</b> : <small>{stage.sub}</small>}
              </div>
            </div>;
          })}
          {SOURCES.map((source) => {
            const [x, y] = NODE[source.key];
            return <div key={source.key}>
              <div className="bb-pipeline-source-dot" style={{ left: pct(x), top: pct(y / H * 100), background: source.color }} />
              <div className="bb-pipeline-source" style={{ left: pct(x), top: pct(y / H * 100) }}><span style={{ color: source.color }}>{source.name}</span><small>{sourceCount(source.key)} today</small></div>
            </div>;
          })}
          {STAGES.flatMap((stage) => {
            const { faces, more } = packFaces(leads, stage.key);
            const [x, y] = NODE[stage.key];
            return [...faces.map((item) => faceButton(item.lead, item.x, item.y)),
              ...(more ? [<span key={`${stage.key}-more`} className="bb-pipeline-more" style={{ left: pct(x + 4.6), top: pct((y + 3.6) / H * 100) }}>+{more}</span>] : [])];
          })}
        </div>
        <div className="bb-pipeline-legend">
          <span><i style={{ borderColor: GREEN }} />Texting now</span><span><i style={{ borderColor: ORANGE }} />On a call</span><span><i className="is-grey" />Lost (greyed)</span>
        </div>
        {leads.length === 0 && <p className="bb-pipeline-note">No leads yet today.</p>}
      </div>}
    <div className="bb-pipeline-talking">
      <strong>Talking now</strong>
      {live.length === 0 ? <span className="bb-pipeline-none">No live conversations right now</span>
        : live.slice(0, 6).map((lead) => {
          const label = lead.ring === "call" ? "on a call" : "texting";
          const inside = <><span className="bb-pipeline-chip-face">{face(lead, 24)}</span>{firstName(lead.name)}<em style={{ color: lead.ring === "call" ? ORANGE : GREEN }}>{label}</em></>;
          return open
            ? <button key={lead.key} type="button" className="bb-pipeline-chip" aria-label={`Open ${lead.name}'s texts`} onClick={() => choose(lead)}>{inside}</button>
            : <a key={lead.key} className="bb-pipeline-chip" href={`/admin/leads?leadId=${lead.sessionId}`}>{inside}</a>;
        })}
    </div>
    <footer className="bb-pipeline-foot">Updates every 30 seconds while this card is on screen · Thumbtack counts only leads we bought</footer>
  </>;
}
