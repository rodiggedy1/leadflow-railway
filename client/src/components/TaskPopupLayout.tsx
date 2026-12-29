import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, CheckCircle2, ChevronDown, CircleAlert, CircleX, CreditCard, FileText, Hash, ListPlus, MapPin, Receipt, Repeat, Sparkles, Users } from "lucide-react";
import { formatBookingTime } from "@shared/claudeBookingActions";
import "./task-popup.css";

/** Task popup layout (owner, 2026-12-07): every popup answers four questions at a glance — what the customer wants (the
 * request and their message), what Instinct has done and what still needs to happen (one callout), and what to do (the
 * fixed footer). The details sit in one short list, extras and booking numbers behind "View extras & booking details",
 * and Instinct's step-by-step history under Activity. DISPLAY ONLY: every button keeps its existing handler. */

/** The popup's fixed footer. A booking change puts its main button there; outside the popup it stays in place. */
export const PopupFooterSlot = createContext<HTMLElement | null>(null);
export function FooterActions({ children }: { children: ReactNode }) {
  const slot = useContext(PopupFooterSlot);
  return slot ? createPortal(children, slot) : <div className="tp-actions">{children}</div>;
}
/** Several booking changes on one card (owner-approved 2026-12-29): each keeps its main button right under it, looking as in
 * the footer. */
export function OwnActions({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return <><PopupFooterSlot.Provider value={slot}>{children}</PopupFooterSlot.Provider>
    <div className="cct-popup-actions"><span className="cct-popup-slot" ref={setSlot} /></div></>;
}

const longDate = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${date}T12:00:00.000Z`));
const clock = (time: string) => formatBookingTime(time);
/** "Saturday, December 12 · 8:30 AM" (or the arrival window). */
export function longWhen(date: string, time: string | null, window: { start: string; end: string } | null = null): string {
  return `${longDate(date)}${window ? ` · ${clock(window.start)}–${clock(window.end)}` : time ? ` · ${clock(time)}` : ""}`;
}

export function PopupRequest({ kicker, title, when }: { kicker: string; title: string; when?: string | null }) {
  return <header className="tp-request">
    <p className="tp-kicker">{kicker}</p>
    <h3 className="tp-title">{title}</h3>
    {when && <p className="tp-when"><CalendarDays aria-hidden="true" />{when}</p>}
  </header>;
}

export function PopupMessage({ label = "Customer message", children }: { label?: string; children: ReactNode }) {
  return <figure className="tp-message"><figcaption>{label}</figcaption><blockquote>{children}</blockquote></figure>;
}

/** instinct = Instinct did it (the green of the task list's Instinct cards, owner 2026-12-07: "make it clear it was done by
 * Instinct"); done = staff did it; todo = something still needs to happen; stopped = it could not be done. */
export type CalloutTone = "instinct" | "done" | "todo" | "stopped";
export function PopupCallout({ tone, title, lines = [], children }: { tone: CalloutTone; title: string; lines?: ReactNode[]; children?: ReactNode }) {
  const Icon = tone === "instinct" ? Sparkles : tone === "done" ? CheckCircle2 : tone === "todo" ? CircleAlert : CircleX;
  return <section className={`tp-callout tp-callout-${tone}`} aria-label={title}>
    <p className="tp-callout-title"><Icon aria-hidden="true" />{title}</p>
    {lines.length === 1 ? <p className="tp-callout-text">{lines[0]}</p>
      : lines.length > 1 ? <ul className="tp-callout-list">{lines.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
    {children}
  </section>;
}

const ICONS = { service: Sparkles, location: MapPin, team: Users, payment: CreditCard, date: CalendarDays, repeat: Repeat, note: FileText, extras: ListPlus, price: Receipt, booking: Hash };
export type PopupRow = { key: string; icon: keyof typeof ICONS; label: string; value: ReactNode; old?: string | null; long?: boolean };
function Rows({ rows }: { rows: PopupRow[] }) {
  return <dl className="tp-rows">{rows.map(row => {
    const Icon = ICONS[row.icon];
    return <div key={row.key} className={row.long ? "tp-row tp-row-long" : "tp-row"}>
      <dt><Icon aria-hidden="true" />{row.label}</dt>
      <dd>{row.old && <s>{row.old}</s>}<span>{row.value}</span></dd>
    </div>;
  })}</dl>;
}
/** The proposed or finished change: a heading (with the price where there is one), a few rows, the rest folded away. */
export function PopupDetails({ heading, aside, rows, more = [], links }: { heading: string; aside?: string | null; rows: PopupRow[]; more?: PopupRow[]; links?: ReactNode }) {
  return <section className="tp-details" aria-label={heading}>
    <div className="tp-details-head"><h4>{heading}</h4>{aside && <strong>{aside}</strong>}</div>
    {rows.length > 0 && <Rows rows={rows} />}
    {more.length > 0 && <details className="tp-more"><summary>View extras &amp; booking details<ChevronDown aria-hidden="true" /></summary><Rows rows={more} /></details>}
    {links && <div className="tp-links">{links}</div>}
  </section>;
}
