/**
 * "Today's jobs" card (owner, 2026-12-26: "design a card for same day operations board that shows the status of the jobs
 * and where the teams are ... a mini version of the day board where i can ask, show me the status of today's jobs"; demo
 * approved: "it looks good man, just proceed and build it"). Under Maya's reply when someone asks how today is going.
 *
 * The card: done count with a bar, small counts, "needs you" chips, and a timeline with one row per team (where they are
 * now, from their team-app taps) and their jobs as blocks with the customer's picture (the Day Board's pictures). Expand
 * (owner: "expandable to fullscreen (full board area) like the larger proposal") opens the full view over the board, with
 * filters, bigger tiles, the big timeline and a side card: the job you tapped (its taps), or Needs you and Teams right now.
 * The full view opens by itself for the person who asked, right after Maya answers (owner: "make the full view default").
 *
 * Display only: it reads leadflowJobs.todaysJobsCard (server/todaysJobsCard.ts, the Day Board's permission) every 30
 * seconds and never sends or changes anything.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, CalendarDays, Check, Maximize2, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { buildCardView, CARD_LINE_PX, CARD_PX, laneLayout, LEGEND, LOOKS, type BlockView, type CardData, type CardView, type Filter, type RowView } from "./todaysJobsModel";
import "./todays-jobs.css";
import { BoardBuilding } from "./BoardBuilding";

export const REFRESH_MS = 30_000;
export const DAY_BOARD_HREF = "/admin/day-board";

export type TodaysJobsMeta = { date: string; askedBy: string | null };

/** The card's details on a message (metadata.todaysJobs from Maya's show_todays_jobs), or null. */
export function todaysJobsFromMetadata(metadata: string | null | undefined): TodaysJobsMeta | null {
  if (!metadata || !metadata.includes("todaysJobs")) return null;
  try {
    const value = (JSON.parse(metadata) as { todaysJobs?: { date?: unknown; askedBy?: unknown } }).todaysJobs;
    if (!value || typeof value !== "object") return null;
    return { date: typeof value.date === "string" ? value.date : "", askedBy: typeof value.askedBy === "string" ? value.askedBy : null };
  } catch { return null; }
}

const dayLabel = (date: string) => date ? new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "Today";

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), intervalMs); return () => window.clearInterval(id); }, [intervalMs]);
  return now;
}

/** Starts small under the reply (owner, 2026-12-26); Expand opens the full view. Until the data arrives, the agent "builds the board". */
export function TodaysJobsCard({ meta, agent }: { meta: TodaysJobsMeta; agent?: string | null }) {
  const query = trpc.leadflowJobs.todaysJobsCard.useQuery(undefined, { refetchInterval: REFRESH_MS, refetchIntervalInBackground: false, staleTime: REFRESH_MS - 5_000, retry: false, throwOnError: false });
  const now = useNow(REFRESH_MS);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<number | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const open = useCallback(() => setHost(cardRef.current?.closest<HTMLElement>(".bb-main") ?? document.body), []);
  const close = useCallback(() => setHost(null), []);

  const data = query.data as CardData | undefined;
  const view = useMemo(() => data ? buildCardView(data, now, filter, selected) : null, [data, now, filter, selected]);
  const pick = useCallback((id: number) => setSelected((current) => current === id ? null : id), []);
  const forbidden = (query.error as { data?: { code?: string } } | null)?.data?.code === "FORBIDDEN";
  if (!data && query.isLoading) return <BoardBuilding agent={agent} title="Today's jobs" icon={<CalendarDays size={19} />} what="today's jobs" />;
  const title = `Live · ${dayLabel(data?.date ?? meta.date)} · ${new Date(now).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })}`;

  return <section className="tj-card" aria-label="Today's jobs" ref={cardRef}>
    <header className="tj-head">
      <span className="tj-head-icon" aria-hidden="true"><CalendarDays size={19} /></span>
      <div className="tj-head-text"><h3>Today's jobs</h3><p><i className="tj-live" />{title}</p></div>
      {view && <span className={`tj-tag ${view.attention.length ? "is-warn" : "is-ok"}`}>{view.attention.length ? `${view.attention.length} need you` : "All on track"}</span>}
      {view && <button type="button" className="tj-icon" aria-label="Expand to the full board" title="Expand" aria-expanded={host !== null} onClick={open}><Maximize2 size={17} /></button>}
    </header>
    {!view && <p className="tj-note">{query.isLoading ? "Loading today's jobs…" : forbidden ? "You don't have access to the Day Board." : "Today's jobs couldn't load. It will try again by itself."}</p>}
    {view && view.counts.total === 0 && <p className="tj-note">No cleanings on the schedule today.</p>}
    {view && view.counts.total > 0 && <>
      <Progress view={view} />
      {view.attention.length > 0 && <div className="tj-chips">{view.attention.map((item) => <button type="button" key={item.id} className={`tj-chip look-${item.look}`} onClick={() => pick(item.id)}><i style={{ background: LOOKS[item.look].color }} />{item.short}</button>)}</div>}
      <Timeline view={view} big={false} selected={selected} onPick={pick} />
      {view.selected && !host && <div className="tj-strip">
        <img src={view.selected.pic} alt="" />
        <span className="tj-strip-text"><span><b>{view.selected.job.customerName}{view.selected.job.area ? ` · ${view.selected.job.area}` : ""}</b><Pill look={view.selected.look} /></span><small>{view.selected.team} · {view.selected.expect}</small></span>
        <button type="button" className="tj-icon" aria-label="Close" onClick={() => setSelected(null)}><X size={16} /></button>
      </div>}
    </>}
    <footer className="tj-foot">
      <span>{view && view.counts.total > 0 ? "Tap a job for details · updates by itself" : ""}</span>
      {view && view.counts.total > 0 && <button type="button" className="tj-btn" onClick={open}>Expand</button>}
      <a className="tj-btn tj-main" href={DAY_BOARD_HREF}>Open Day Board</a>
    </footer>
    {host && view && <FullView view={view} title={title} host={host} filter={filter} onFilter={setFilter} selected={selected} onPick={pick} onClear={() => setSelected(null)} onClose={close} />}
  </section>;
}

function Pill({ look }: { look: keyof typeof LOOKS }) {
  return <span className="tj-pill" style={{ background: LOOKS[look].pill, color: LOOKS[look].ink }}>{LOOKS[look].label}</span>;
}

function Bar({ view }: { view: CardView }) {
  const label = `${view.counts.done} of ${view.counts.total} jobs done, ${view.counts.cleaning} cleaning, ${view.counts.onTheWay} on the way`;
  return <div className="tj-bar" role="img" aria-label={label}>{view.segments.map((look, index) =>
    <span key={index} style={{ background: look === "not_started" ? "#e4e4e0" : LOOKS[look].color }} />)}</div>;
}

function Progress({ view }: { view: CardView }) {
  return <div className="tj-progress">
    <div className="tj-progress-top">
      <div className="tj-done"><b>{view.counts.done}</b><span>of {view.counts.total} jobs done</span></div>
      <div className="tj-mini">
        <span><i style={{ background: LOOKS.in_progress.color }} /><b>{view.counts.cleaning}</b>cleaning</span>
        <span><i style={{ background: LOOKS.on_the_way.color }} /><b>{view.counts.onTheWay}</b>on the way</span>
        <span><i style={{ background: LOOKS.not_started.color }} /><b>{view.counts.toStart}</b>to start</span>
      </div>
    </div>
    <Bar view={view} />
  </div>;
}

function Timeline({ view, big, selected, onPick }: { view: CardView; big: boolean; selected: number | null; onPick: (id: number) => void }) {
  return <div className={`tj-timeline ${big ? "is-big" : ""}`}>
    <div className="tj-time-head">
      <span className="tj-team-col">{big ? "Team · where they are" : ""}</span>
      <div className="tj-lane">
        {view.ticks.map((tick) => <span key={tick.label} className="tj-tick" style={{ left: `${tick.pct}%`, opacity: Math.abs(tick.pct - view.nowPct) < (big ? 5 : 7) ? 0 : 1 }}>{tick.label}</span>)}
        <span className="tj-nowpill" style={{ left: `clamp(28px, ${view.nowPct}%, calc(100% - 28px))` }}>{view.nowLabel}</span>
      </div>
    </div>
    {view.rows.map((row) => <Row key={row.key} row={row} view={view} big={big} selected={selected} onPick={onPick} />)}
    <div className="tj-legend">
      {LEGEND.map((look) => <span key={look}><i style={{ background: LOOKS[look].color }} />{LOOKS[look].label}</span>)}
      {big && <span><i className="tj-ghost-key" />Booked time</span>}
    </div>
  </div>;
}

function Row({ row, view, big, selected, onPick }: { row: RowView; view: CardView; big: boolean; selected: number | null; onPick: (id: number) => void }) {
  // Every card the same width at its start time; one that would overlap goes on the next line (./todaysJobsModel laneLayout).
  const lane = useRef<HTMLDivElement>(null);
  const [laneWidth, setLaneWidth] = useState(0);
  useEffect(() => {
    const node = lane.current;
    if (!node) return;
    const measure = () => setLaneWidth(node.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  const cardWidth = big ? CARD_PX.big : CARD_PX.small;
  const lineHeight = big ? CARD_LINE_PX.big : CARD_LINE_PX.small;
  // Full names (owner, 2026-12-26): a card grows to fit a long name, so measure each card and place them again.
  const cards = useRef(new Map<number, HTMLElement>());
  const [widths, setWidths] = useState<Record<number, number>>({});
  useLayoutEffect(() => {
    const next: Record<number, number> = {};
    cards.current.forEach((node, id) => { next[id] = Math.ceil(node.offsetWidth); });
    setWidths((old) => Object.keys(next).length === Object.keys(old).length && Object.entries(next).every(([id, w]) => old[Number(id)] === w) ? old : next);
  });
  const layout = useMemo(() => laneLayout(row.blocks.map((block) => ({ id: block.id, leftPct: block.leftPct, width: widths[block.id] })), laneWidth, cardWidth), [row.blocks, widths, laneWidth, cardWidth]);
  const lines = Math.max(1, ...Array.from(layout.values()).map((spot) => spot.line + 1));
  return <div className="tj-row">
    <div className="tj-team-col tj-team">
      {/* Paper look (owner, 2026-12-26: "let's go with B. paper"): dark initials, the ring still shows where the team is. */}
      <span className="tj-avatar" style={{ background: row.key === "__unassigned" ? row.color : "#2b2b2b", boxShadow: `0 0 0 2px #fff, 0 0 0 ${big ? 4 : 3.5}px ${row.ring}` }}>{row.initials}</span>
      <span className="tj-team-text"><span>{row.name}</span><small style={{ color: row.stateInk }}>{big ? row.state : row.short}</small></span>
    </div>
    <div className="tj-lane" ref={lane} style={lines > 1 ? { minHeight: lines * lineHeight + 12 } : undefined}>
      <span className="tj-past" style={{ width: `${view.nowPct}%` }} />
      {view.ticks.map((tick) => <span key={tick.label} className="tj-grid" style={{ left: `${tick.pct}%` }} />)}
      {row.blocks.map((block) => block.ghost && <span key={`g${block.id}`} className="tj-ghost" title="Booked time" style={{ left: `${block.ghost.leftPct}%`, width: `${block.ghost.widthPct}%` }} />)}
      {row.blocks.map((block) => <Block key={block.id} block={block} big={big} on={selected === block.id} onPick={onPick} width={cardWidth} maxWidth={laneWidth || undefined} lineHeight={lineHeight} cardRef={(node) => { if (node) cards.current.set(block.id, node); else cards.current.delete(block.id); }} spot={laneWidth > 0 ? layout.get(block.id) ?? null : null} multi={lines > 1} />)}
      <span className="tj-nowline" style={{ left: `${view.nowPct}%` }} />
    </div>
  </div>;
}

function Block({ block, big, on, onPick, width, maxWidth, lineHeight, cardRef, spot, multi }: { block: BlockView; big: boolean; on: boolean; onPick: (id: number) => void; width: number; maxWidth?: number; lineHeight: number; cardRef: (node: HTMLElement | null) => void; spot: { x: number; line: number } | null; multi: boolean }) {
  const L = LOOKS[block.look];
  // Paper look: a flat tint with no outline (a dashed one only for a job with no team).
  const style: React.CSSProperties = {
    left: spot ? spot.x : `${block.leftPct}%`, width: "max-content", minWidth: width, maxWidth, background: L.bg,
    ...(multi && spot ? { top: 6 + spot.line * lineHeight, bottom: "auto", height: lineHeight - 4 } : {}),
    borderColor: block.look === "unassigned" ? L.color + "99" : "transparent", borderStyle: block.look === "unassigned" ? "dashed" : "solid",
    boxShadow: on ? `0 0 0 2px #fff, 0 0 0 4px ${L.color}, 0 10px 22px -8px rgba(30,30,28,.28)` : undefined,
    zIndex: on ? 3 : 1, opacity: block.dim ? 0.25 : 1,
  };
  return <button ref={cardRef} type="button" className={`tj-job${block.late ? " has-late" : ""}`} style={style} aria-label={block.title} title={block.title} aria-pressed={on} onClick={() => onPick(block.id)}>
    {big && L.fill && <span className="tj-fill" style={{ width: `${block.fillPct}%`, background: L.color + "14" }} />}
    <span className="tj-job-who">
      <span className="tj-job-dot" style={{ background: L.color }} />
      <img src={block.pic} alt="" />
      <span>{block.who}</span>
      {block.look === "completed" && <Check size={big ? 12 : 11} color={L.color} strokeWidth={3} />}
    </span>
    <span className="tj-job-time">{block.time}{big && block.area ? ` · ${block.area}` : ""}</span>
    {big && <span className="tj-job-label" style={{ color: L.ink }}>{block.label}</span>}
    {block.late && <span className="tj-late">{block.late}</span>}
  </button>;
}

function FullView({ view, title, host, filter, onFilter, selected, onPick, onClear, onClose }: {
  view: CardView; title: string; host: HTMLElement; filter: Filter; onFilter: (filter: Filter) => void; selected: number | null;
  onPick: (id: number) => void; onClear: () => void; onClose: () => void;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    backRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const filters: Array<[Filter, string]> = [["all", "All jobs"], ["needs", "Needs you"], ["onsite", "On site"]];
  const tiles = [
    { label: "Cleaning now", n: view.counts.cleaning, dot: LOOKS.in_progress.color, alert: false },
    { label: "On the way", n: view.counts.onTheWay, dot: LOOKS.on_the_way.color, alert: false },
    { label: "Still to start", n: view.counts.toStart, dot: LOOKS.not_started.color, alert: false },
    { label: "Need you", n: view.attention.length, dot: LOOKS.issue.color, alert: view.attention.length > 0 },
  ];
  const sj = view.selected;
  return createPortal(<div className="tj-full" data-host={host === document.body ? "page" : "main"} role="dialog" aria-modal="true" aria-label="Today's jobs">
    <div className="tj-full-bar">
      <button ref={backRef} type="button" className="tj-icon tj-back" aria-label="Back to the board" title="Back (Esc)" onClick={onClose}><ArrowLeft size={20} /></button>
      <CalendarDays size={18} aria-hidden="true" />
      <b>Today's jobs</b>
      <span className="tj-full-live"><i className="tj-live" />{title}</span>
      <div className="tj-seg" role="tablist" aria-label="Show">
        {filters.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={filter === key} className={filter === key ? "is-on" : ""} onClick={() => onFilter(key)}>{label}</button>)}
      </div>
      <a className="tj-btn tj-main" href={DAY_BOARD_HREF}>Open Day Board</a>
    </div>
    <div className="tj-full-body">
      <div className="tj-full-main">
        {view.counts.total === 0 ? <p className="tj-note">No cleanings on the schedule today.</p> : <>
          <div className="tj-tiles">
            <div className="tj-tile tj-tile-wide"><div className="tj-done"><b>{view.counts.done}</b><span>of {view.counts.total} jobs done</span></div><Bar view={view} /></div>
            {tiles.map((tile) => <div key={tile.label} className="tj-tile"><span><i style={{ background: tile.dot }} />{tile.label}</span><b className={tile.alert ? "is-alert" : ""}>{tile.n}</b></div>)}
          </div>
          <Timeline view={view} big selected={selected} onPick={onPick} />
        </>}
      </div>
      <aside className="tj-side">
        {sj ? <div className="tj-side-in">
          <div className="tj-side-top"><Pill look={sj.look} /><button type="button" className="tj-icon" aria-label="Close job details" onClick={onClear}><X size={16} /></button></div>
          <div className="tj-who"><img src={sj.pic} alt="" /><div><b>{sj.job.customerName}</b><span>{sj.job.area ? `${sj.job.area} · ` : ""}{sj.booked}</span></div></div>
          <div className="tj-teambox">
            <span className="tj-avatar" style={{ background: sj.teamInitials === "?" ? sj.teamColor : "#2b2b2b" }}>{sj.teamInitials}</span>
            <span><b>{sj.team}</b><small style={{ color: sj.expectInk }}>{sj.expect}</small></span>
          </div>
          {sj.taps.length > 0 && <div className="tj-taps">
            <span className="tj-side-label">Team-app taps</span>
            {sj.taps.map((tap, index) => {
              const color = tap.done ? LOOKS[tap.look].color : tap.missing ? LOOKS.no_checkin.color : "#d4d4cf";
              return <div key={tap.label} className="tj-tap">
                <span className="tj-tap-rail"><i style={{ background: tap.done ? color : "#fff", borderColor: color }} />{index < sj.taps.length - 1 && <b style={{ background: tap.done ? color + "66" : "#ececE8" }} />}</span>
                <span className="tj-tap-text"><span className={tap.done ? "is-done" : ""}>{tap.label}</span><span className={tap.missing ? "is-missing" : tap.done ? "is-done" : ""}>{tap.time}</span></span>
              </div>;
            })}
          </div>}
          <div className="tj-side-actions"><a className="tj-btn tj-main" href={DAY_BOARD_HREF}>Open on the Day Board</a></div>
        </div> : <div className="tj-side-in">
          <div className="tj-side-group">
            <span className="tj-side-label">Needs you</span>
            {view.attention.length ? view.attention.map((item) => <button type="button" key={item.id} className="tj-li" onClick={() => onPick(item.id)}>
              <i style={{ background: LOOKS[item.look].color }} /><span><b style={{ color: LOOKS[item.look].ink }}>{item.title}</b><small>{item.body}</small></span>
            </button>) : <span className="tj-all-good">Nothing right now. Every team is on track.</span>}
          </div>
          <div className="tj-side-group">
            <span className="tj-side-label">Teams right now</span>
            {view.rows.map((row) => <div key={row.key} className="tj-side-team">
              <span className="tj-avatar" style={{ background: row.key === "__unassigned" ? row.color : "#2b2b2b", boxShadow: `0 0 0 2px #fff, 0 0 0 3.5px ${row.ring}` }}>{row.initials}</span>
              <span><span>{row.name}</span><small style={{ color: row.stateInk }}>{row.state}</small></span>
            </div>)}
          </div>
          <span className="tj-side-foot">Where a team is comes from their team-app taps (On the Way, Arrived, In Progress, Completed).</span>
        </div>}
      </aside>
    </div>
  </div>, host);
}
