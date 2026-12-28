/**
 * Report cards (owner-approved 2026-12-28, after the demo "Agent report cards": "i like them", then "Approved"). Under an AI
 * teammate's reply when they answer with numbers: what they checked, then the card: number tiles, bars, a line chart, a
 * list of bars or a table, with where the numbers come from and when, Copy and Full screen.
 *
 * When it first arrives it builds in once (the checks tick, numbers count up, bars grow, lines draw, rows fade in); after
 * that, a reload or scrolling back, and for anyone who turns motion off, it shows finished. Also here: tables an AI
 * teammate writes in a post ("| a | b |") drawn as tables. Display only: it never reads or changes anything.
 */
import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Maximize2, X } from "lucide-react";
import { claimBuild, countStep, formatValue, reportAsText, shortValue, tileChange, type PostSegment, type Report, type ReportBlock, type ReportFormat, type ReportTile } from "./reportModel";
import "./report-card.css";

const STEP_MS = 450;
const LINE_COLORS = ["#2f6be6", "#d97a1f", "#1f9d6b", "#a24bd8"];

function reducedMotion(): boolean {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

function asOf(ms: number): string {
  if (!ms) return "";
  const at = new Date(ms);
  const zone = { timeZone: "America/New_York" } as const;
  const time = at.toLocaleTimeString("en-US", { ...zone, hour: "numeric", minute: "2-digit" });
  const day = (date: Date) => date.toLocaleDateString("en-US", { ...zone, month: "short", day: "numeric" });
  return day(at) === day(new Date()) ? time : `${day(at)}, ${time}`;
}

/** The number counting up to its value when the card builds in. */
function CountUp({ value, format, play }: { value: number; format: ReportFormat; play: boolean }) {
  const [shown, setShown] = useState(play ? 0 : value);
  useEffect(() => {
    if (!play) { setShown(value); return; }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / 1100);
      setShown(countStep(value, 1 - (1 - progress) ** 3));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, play]);
  return <>{formatValue(shown, format)}</>;
}

function Tile({ tile, play }: { tile: ReportTile; play: boolean }) {
  const change = tileChange(tile);
  return <div className="rc-tile">
    <small>{tile.label}</small>
    <strong><CountUp value={tile.value} format={tile.format} play={play} /></strong>
    {change && <span className={`rc-change ${change.flat ? "is-flat" : change.good ? "is-good" : "is-bad"}`}
      title={tile.previous !== null ? `Before: ${formatValue(tile.previous, tile.format)}` : undefined}>{change.text}</span>}
  </div>;
}

function Bars({ block, grown, play }: { block: Extract<ReportBlock, { kind: "bars" }>; grown: boolean; play: boolean }) {
  const max = Math.max(...block.points.map((point) => point.value), 0) || 1;
  const few = block.points.length <= 12;
  const every = few ? 1 : Math.ceil(block.points.length / 8);
  return <div className="rc-bars-wrap">
    <div className="rc-bars" style={{ gridTemplateColumns: `repeat(${block.points.length}, minmax(0, 1fr))` }}>
      {block.points.map((point, index) => {
        const height = Math.max(0, point.value) / (max * 1.12) * 100;
        const label = `${point.label}: ${formatValue(point.value, block.format)}`;
        return <div key={index} className="rc-bar" title={label} aria-label={label} role="img">
          {few && <em style={{ bottom: `calc(${grown ? height : 0}% + 6px)`, opacity: grown ? 1 : 0, transitionDelay: play ? `${index * 120}ms` : "0ms" }}>{shortValue(point.value, block.format)}</em>}
          <span style={{ height: `${grown ? height : 0}%`, transitionDelay: play ? `${index * 120}ms` : "0ms" }} />
        </div>;
      })}
    </div>
    <div className="rc-xlabels" style={{ gridTemplateColumns: `repeat(${block.points.length}, minmax(0, 1fr))` }}>
      {block.points.map((point, index) => <span key={index}>{index % every === 0 ? point.label : ""}</span>)}
    </div>
  </div>;
}

function HBars({ block, grown, play }: { block: Extract<ReportBlock, { kind: "hbars" }>; grown: boolean; play: boolean }) {
  const max = block.format === "percent" ? Math.max(100, ...block.points.map((point) => point.value)) : Math.max(...block.points.map((point) => point.value), 0) || 1;
  return <div className="rc-hbars">
    {block.points.map((point, index) => {
      const warn = (block.warnBelow !== null && point.value < block.warnBelow) || (block.warnAbove !== null && point.value > block.warnAbove);
      return <div key={index} className="rc-hrow" title={`${point.label}: ${formatValue(point.value, block.format)}`}>
        <span className="rc-hlabel">{point.label}</span>
        <div className="rc-htrack"><span className={warn ? "is-warn" : ""} style={{ width: `${grown ? Math.max(0, point.value) / max * 100 : 0}%`, transitionDelay: play ? `${index * 110}ms` : "0ms" }} /></div>
        <b><CountUp value={point.value} format={block.format} play={play} /></b>
      </div>;
    })}
  </div>;
}

function Line({ block, play }: { block: Extract<ReportBlock, { kind: "line" }>; play: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [drawn, setDrawn] = useState(!play);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const resize = new ResizeObserver(() => setWidth(element.clientWidth));
    resize.observe(element);
    return () => resize.disconnect();
  }, []);
  useEffect(() => {
    if (!play || !width) return;
    const frame = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(frame);
  }, [play, width]);
  const H = 220, L = 44, R = 14, B = 26, T = 18;
  const values = block.series.flatMap((line) => line.values.filter((value): value is number => value !== null));
  // Round numbers down the side (0, 10, 20, 30), about three steps.
  const high = Math.max(...values, 0), low = Math.min(0, ...values);
  const rough = (high - low) / 3 || 1;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const stepSize = ([1, 2, 2.5, 5, 10].find((n) => n * magnitude >= rough) ?? 10) * magnitude;
  const top = Math.ceil(high / stepSize) * stepSize || stepSize;
  const bottom = Math.floor(low / stepSize) * stepSize;
  const x = (index: number) => L + index * (Math.max(width, 200) - L - R) / Math.max(1, block.labels.length - 1);
  const y = (value: number) => T + (H - B - T) * (1 - (value - bottom) / (top - bottom || 1));
  const ticks = Array.from({ length: Math.round((top - bottom) / stepSize) + 1 }, (_, index) => bottom + index * stepSize);
  const every = Math.ceil(block.labels.length / Math.max(2, Math.floor(Math.max(width, 200) / 90)));
  const last = block.labels.length - 1;
  return <div className="rc-line" ref={box}>
    {width > 0 && <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label={block.title || "Line chart"}>
      {ticks.map((tick, index) => <g key={index}><line x1={L} x2={width - R} y1={y(tick)} y2={y(tick)} className="rc-grid" />
        <text x={L - 8} y={y(tick) + 4} textAnchor="end" className="rc-axis">{shortValue(tick, block.format)}</text></g>)}
      {block.labels.map((label, index) => index % every === 0 || index === last
        ? <text key={index} x={x(index)} y={H - 6} textAnchor={index === 0 ? "start" : index === last ? "end" : "middle"} className="rc-axis">{label}</text> : null)}
      {block.series.map((line, index) => {
        const color = LINE_COLORS[index % LINE_COLORS.length]!;
        let path = "";
        let gap = true;
        line.values.forEach((value, at) => {
          if (value === null) { gap = true; return; }
          path += `${gap ? "M" : "L"}${x(at).toFixed(1)} ${y(value).toFixed(1)} `;
          gap = false;
        });
        const end = line.values[last];
        return <g key={index}>
          <path d={path} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" pathLength={1}
            style={{ strokeDasharray: 1, strokeDashoffset: drawn ? 0 : 1, transition: play ? `stroke-dashoffset 1.3s ${index * 0.2}s cubic-bezier(.3,.7,.2,1)` : "none" }} />
          {line.values.map((value, at) => value === null ? null : <circle key={at} cx={x(at)} cy={y(value)} r={8} fill="transparent"><title>{`${line.name}, ${block.labels[at]}: ${formatValue(value, block.format)}`}</title></circle>)}
          {end !== null && end !== undefined && <><circle cx={x(last)} cy={y(end)} r={4.5} fill={color} style={{ opacity: drawn ? 1 : 0, transition: play ? `opacity .3s ${1.2 + index * 0.2}s` : "none" }} />
            <text x={x(last) - 8} y={y(end) - 10} textAnchor="end" className="rc-endlabel" style={{ opacity: drawn ? 1 : 0, transition: play ? `opacity .3s ${1.2 + index * 0.2}s` : "none" }}>{shortValue(end, block.format)}</text></>}
        </g>;
      })}
    </svg>}
    {block.series.length > 1 && <div className="rc-legend">{block.series.map((line, index) => <span key={index}><i style={{ background: LINE_COLORS[index % LINE_COLORS.length] }} />{line.name}</span>)}</div>}
  </div>;
}

function Table({ block, play }: { block: Extract<ReportBlock, { kind: "table" }>; play: boolean }) {
  const right = block.columns.map((column) => column.format !== "text" && column.format !== "date");
  return <div className="rc-table-wrap">
    <div className="rc-scroll"><table className="rc-table">
      <thead><tr>{block.columns.map((column, index) => <th key={index} className={right[index] ? "is-num" : ""}>{column.label}</th>)}</tr></thead>
      <tbody>{block.rows.map((row, index) => <tr key={index} className={play ? "is-new" : ""} style={play ? { animationDelay: `${Math.min(index, 20) * 70}ms` } : undefined}>
        {row.map((cell, at) => <td key={at} className={right[at] ? "is-num" : ""}>{formatValue(cell, block.columns[at]!.format)}</td>)}</tr>)}</tbody>
    </table></div>
    {block.total > block.rows.length && <p className="rc-more">Showing {block.rows.length} of {block.total.toLocaleString("en-US")}.</p>}
  </div>;
}

function Block({ block, grown, play }: { block: ReportBlock; grown: boolean; play: boolean }) {
  const body: ReactNode = block.kind === "tiles" ? <div className="rc-tiles">{block.tiles.map((tile, index) => <Tile key={index} tile={tile} play={play} />)}</div>
    : block.kind === "bars" ? <Bars block={block} grown={grown} play={play} />
    : block.kind === "hbars" ? <HBars block={block} grown={grown} play={play} />
    : block.kind === "line" ? <Line block={block} play={play} />
    : <Table block={block} play={play} />;
  const title = block.kind === "tiles" ? "" : block.title;
  return <div className={`rc-block rc-block-${block.kind}`}>{title && <h4>{title}</h4>}{body}</div>;
}

function ReportBody({ report, play, actions }: { report: Report; play: boolean; actions: ReactNode }) {
  const [grown, setGrown] = useState(!play);
  useEffect(() => {
    if (!play) return;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setGrown(true)));
    return () => cancelAnimationFrame(frame);
  }, [play]);
  return <div className={`rc-body${play ? " is-playing" : ""}`}>
    {report.title && <h3>{report.title}</h3>}
    {report.blocks.map((block, index) => <Block key={index} block={block} grown={grown} play={play} />)}
    <footer className="rc-foot"><span className="rc-src">{[report.source && `From ${report.source}`, report.asOfMs ? `as of ${asOf(report.asOfMs)}` : ""].filter(Boolean).join(" · ")}</span>{actions}</footer>
  </div>;
}

function FullReport({ report, onClose }: { report: Report; onClose: () => void }) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return createPortal(<div className="rc-full" role="dialog" aria-modal="true" aria-label={report.title || "Report"} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="rc-card is-full"><button type="button" className="rc-close" onClick={onClose} aria-label="Close"><X size={18} /></button>
      <ReportBody report={report} play={false} actions={null} /></section>
  </div>, document.body);
}

/** The report card under a message. */
export function ReportCard({ report, messageId, postedAtMs }: { report: Report; messageId: number | undefined; postedAtMs: number }) {
  const [play] = useState(() => !reducedMotion() && claimBuild(messageId, postedAtMs, Date.now()));
  const steps = report.steps;
  const [ticked, setTicked] = useState(play ? 0 : steps.length);
  const [built, setBuilt] = useState(!play);
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  useEffect(() => {
    if (!play) return;
    if (ticked < steps.length) { const timer = window.setTimeout(() => setTicked((count) => count + 1), STEP_MS); return () => window.clearTimeout(timer); }
    const timer = window.setTimeout(() => setBuilt(true), steps.length ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [play, ticked, steps.length]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(""), 2200);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    try {
      void navigator.clipboard.writeText(reportAsText(report)).then(() => setCopied("yes"), () => setCopied("no"));
    } catch { setCopied("no"); }
  };
  const actions = <span className="rc-acts">
    <button type="button" onClick={copy}>{copied === "yes" ? <Check size={15} /> : <Copy size={15} />}{copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : "Copy"}</button>
    <button type="button" onClick={() => setFull(true)}><Maximize2 size={15} />Full screen</button>
  </span>;
  return <section className="rc-card" aria-label={report.title || "Report"}>
    {steps.length > 0 && <ul className="rc-steps">{steps.slice(0, play ? Math.min(steps.length, ticked + 1) : steps.length).map((step, index) =>
      <li key={index} className={index < ticked ? "is-done" : ""}><i aria-hidden="true" />{step}{index < ticked ? "" : "…"}</li>)}</ul>}
    {built ? <ReportBody report={report} play={play} actions={actions} /> : <div className="rc-wait" aria-label="Building the report"><span /><span /><span /></div>}
    {full && <FullReport report={report} onClose={() => setFull(false)} />}
  </section>;
}

/** An AI teammate's post with its "| a | b |" tables drawn as tables; the words around them as written. */
export function PostWithTables({ segments, renderText }: { segments: PostSegment[]; renderText: (text: string) => ReactNode }) {
  return <div className="bb-post rc-post">{segments.map((segment, index) => segment.kind === "text"
    ? segment.text.split(/\n\s*\n/).map((para, at) => <p key={`${index}-${at}`} className="bb-post-para">{renderText(para.trim())}</p>)
    : <div key={index} className="rc-scroll rc-post-table"><table className="rc-table">
        <thead><tr>{segment.header.map((cell, at) => <th key={at} className={segment.numeric[at] ? "is-num" : ""}>{renderText(cell)}</th>)}</tr></thead>
        <tbody>{segment.rows.map((row, at) => <tr key={at}>{row.map((cell, col) => <td key={col} className={segment.numeric[col] ? "is-num" : ""}>{renderText(cell)}</td>)}</tr>)}</tbody>
      </table></div>)}</div>;
}
