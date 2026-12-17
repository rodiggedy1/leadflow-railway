// Baseboard presentational components. They only display what they are given: no data fetching, no business logic.
import type { CSSProperties, ReactNode } from "react";
import "./baseboard.css";

type Link = { href?: string; onClick?: () => void };

function Clickable({ href, onClick, className, children, title }: Link & { className: string; children: ReactNode; title?: string }) {
  if (href) return <a href={href} className={className} title={title}>{children}</a>;
  if (onClick) return <button type="button" onClick={onClick} className={className} title={title}>{children}</button>;
  return <div className={className} title={title}>{children}</div>;
}

export function BbSkeleton({ width }: { width?: number | string }) {
  return <span className="bb-skel" style={width ? { width } : undefined} aria-hidden="true" />;
}

/** Shows a value, a loading placeholder, or an em dash when the source failed. Never a made-up number. */
export function BbValue({ loading, error, children, skeletonWidth }: { loading?: boolean; error?: boolean; children: ReactNode; skeletonWidth?: number | string }) {
  if (loading) return <BbSkeleton width={skeletonWidth} />;
  if (error) return <>—</>;
  return <>{children}</>;
}

export function BbPageIntro({ date, title, brief, action }: { date: ReactNode; title: ReactNode; brief?: ReactNode; action?: ReactNode }) {
  return (
    <div className="bb-intro">
      <div>
        <div className="bb-date">{date}</div>
        <h1 className="bb-title">{title}</h1>
        {brief ? <div className="bb-brief">{brief}</div> : null}
      </div>
      {action}
    </div>
  );
}

export function BbButton({ children, onClick, href, disabled, small, ariaLabel }: { children: ReactNode; onClick?: () => void; href?: string; disabled?: boolean; small?: boolean; ariaLabel?: string }) {
  const className = `bb-btn${small ? " bb-btn-sm" : ""}`;
  if (href) return <a className={className} href={href} aria-label={ariaLabel}>{children}</a>;
  return <button type="button" className={className} onClick={onClick} disabled={disabled} aria-label={ariaLabel}>{children}</button>;
}

export function BbStatTile({ label, value, sub, href, onClick, title }: Link & { label: ReactNode; value: ReactNode; sub?: ReactNode; title?: string }) {
  return (
    <Clickable href={href} onClick={onClick} className="bb-tile" title={title}>
      <small>{label}</small>
      <strong>{value}</strong>
      {sub ? <small>{sub}</small> : null}
    </Clickable>
  );
}

export function BbCard({ title, sub, action, children, className = "", style }: { title?: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <section className={`bb-card ${className}`.trim()} style={style}>
      {title || action ? (
        <div className="bb-card-head">
          <div>
            {title ? <h2 className="bb-card-title">{title}</h2> : null}
            {sub ? <p className="bb-card-sub">{sub}</p> : null}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function BbBigNumber({ value, label, size = 28 }: { value: ReactNode; label?: ReactNode; size?: 28 | 30 }) {
  return (
    <div className="bb-big">
      <strong className={size === 30 ? "bb-big-30" : undefined}>{value}</strong>
      {label ? <small>{label}</small> : null}
    </div>
  );
}

/** Row with a label, a bold count and a chevron ("Needs your attention"). */
export function BbCountRow({ label, count, href, onClick, title }: Link & { label: ReactNode; count: ReactNode; title?: string }) {
  return (
    <Clickable href={href} onClick={onClick} className="bb-row" title={title}>
      <span>{label}</span>
      <b>{count}</b>
      <small aria-hidden="true">›</small>
    </Clickable>
  );
}

/** Row with a label and a small grey value ("Sales today", "AI workforce"). */
export function BbValueRow({ label, value, href, onClick, title }: Link & { label: ReactNode; value: ReactNode; title?: string }) {
  return (
    <Clickable href={href} onClick={onClick} className="bb-row" title={title}>
      <span>{label}</span>
      <small>{value}</small>
    </Clickable>
  );
}

/** Row that leads somewhere ("View today's operations ↗"). */
export function BbLinkRow({ label, href, onClick }: Link & { label: ReactNode }) {
  return (
    <Clickable href={href} onClick={onClick} className="bb-row">
      <span>{label}</span>
      <span aria-hidden="true">↗</span>
    </Clickable>
  );
}

export type BbSegment = { value: number; color: string; label?: ReactNode };

export function BbProgress({ segments, legend }: { segments: BbSegment[]; legend?: boolean }) {
  return (
    <>
      <div className="bb-bar" role="presentation">
        {segments.map((segment, index) => (
          <span key={index} style={{ width: `${Math.max(0, Math.min(100, segment.value))}%`, background: segment.color }} />
        ))}
      </div>
      {legend ? (
        <div className="bb-legend">
          {segments.filter((segment) => segment.label).map((segment, index) => (
            <span key={index}><i style={{ background: segment.color }} />{segment.label}</span>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function BbActivityRow({ icon, title, meta, linkLabel, href }: { icon: ReactNode; title: ReactNode; meta: ReactNode; linkLabel: ReactNode; href: string }) {
  return (
    <div className="bb-activity">
      <span className="bb-activity-icon" aria-hidden="true">{icon}</span>
      <div className="bb-activity-text">
        <div className="bb-activity-title">{title}</div>
        <small>{meta}</small>
      </div>
      <a className="bb-activity-link" href={href}>{linkLabel}</a>
    </div>
  );
}

export function BbSegmented<T extends string>({ options, value, onChange, ariaLabel }: { options: readonly T[]; value: T; onChange: (next: T) => void; ariaLabel: string }) {
  return (
    <div className="bb-segmented" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button type="button" key={option} className={option === value ? "is-active" : undefined} aria-pressed={option === value} onClick={() => onChange(option)}>
          {option}
        </button>
      ))}
    </div>
  );
}

export function BbEmpty({ children }: { children: ReactNode }) {
  return <p className="bb-empty">{children}</p>;
}

export function BbError({ children }: { children: ReactNode }) {
  return <p className="bb-error" role="status">{children}</p>;
}

/** Colors for recharts inside Baseboard: greens and greys only, matching the prototype. */
export const bbChartTheme = {
  primary: "#315a49",
  secondary: "#71917d",
  tertiary: "#b9c8ba",
  muted: "#9aa39b",
  grid: "#efefeb",
  axis: "#777777",
  pie: ["#315a49", "#71917d", "#a7b9aa", "#d4dcd3", "#8d968e", "#c9b98f"],
} as const;
