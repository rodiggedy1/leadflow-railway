// One card look (owner-approved 2026-12-31, "Build the card look"): new texts, new leads and tasks use the same card at
// the top right, and the top bar's Texts, Leads and Tasks buttons slide in the latest 10 as these same cards, in the same
// spot. Click a card to open it right there; click the button again, Close or Esc to slide them back out. A card never
// disappears by itself while the list is open: a finished task shrinks to a slim green "Done" line.
// Look only: every button on a card calls the action the old list or panel already used.
import React, { useEffect, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { InArrivalSlot } from "./arrivalStack";
import "./cards.css";

/** The top bar buttons show this many of the latest (owner: "the last 10"). */
export const LATEST_CARDS = 10;
/** How long the list takes to slide back out (last card's delay plus its own animation). */
export const LIST_LEAVE_MS = 520;

export type CardListKind = "texts" | "leads" | "tasks";

/** "Latest 10 texts" over the list (just "Latest texts" while there are fewer than 10). */
export function cardListLabel(kind: CardListKind, shown: number): string {
  return shown >= LATEST_CARDS ? `Latest ${LATEST_CARDS} ${kind}` : `Latest ${kind}`;
}

/** Keeps something on screen for `ms` after it is switched off, so it can slide out first. */
export function usePresence(open: boolean, ms: number) {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) { setShown(true); return; }
    const timer = setTimeout(() => setShown(false), ms);
    return () => clearTimeout(timer);
  }, [open, ms]);
  return { shown: open || shown, leaving: !open && shown };
}

export function BbCard({ tone, index = 0, open, onToggle, done = false, leaving = false, face, name, tag, when, side, line, sub, more, buttons, onClose, closeLabel = "Close",
  label, onHold }: {
  tone: "text" | "lead" | "task"; index?: number; open: boolean; onToggle: () => void; done?: boolean; leaving?: boolean;
  face: ReactNode; name: ReactNode; tag?: ReactNode; when?: ReactNode; line?: ReactNode; more?: ReactNode; buttons?: ReactNode;
  /** Right end of the name line (the full panels: who claimed it, or who closed it). Shown on done cards too. */
  side?: ReactNode;
  /** A small line under the message (the full Leads panel: status, source and town). */
  sub?: ReactNode;
  onClose?: () => void; closeLabel?: string; label: string;
  /** The mouse or keyboard is on the card (an arrival card waits while it is). */
  onHold?: (held: boolean) => void;
}) {
  // A click anywhere on the card (not on one of its buttons) opens or closes it. A finished card is the slim green line
  // but still opens, to read the message and use its buttons (Open text, Open task), as the old rows did.
  const onClick = (event: ReactMouseEvent<HTMLElement>) => {
    if ((event.target as Element).closest("button, a, input, textarea, select, [role='dialog']")) return;
    onToggle();
  };
  const expandable = Boolean(more);
  const showAll = !done || (open && expandable);
  return (
    <article className={`bb-acard is-${tone}${open && expandable ? " is-open" : ""}${done ? " is-done" : ""}${leaving ? " is-leaving" : ""}`}
      style={{ "--bb-i": index } as CSSProperties} aria-label={label} onClick={onClick}
      onMouseEnter={onHold ? () => onHold(true) : undefined} onMouseLeave={onHold ? () => onHold(false) : undefined}
      onFocus={onHold ? () => onHold(true) : undefined} onBlur={onHold ? () => onHold(false) : undefined}>
      <span className="bb-acard-face">{face}</span>
      <div className="bb-acard-body">
        <button type="button" className="bb-acard-main" aria-expanded={expandable ? open : undefined} disabled={!expandable} onClick={onToggle}>
          <span className="bb-acard-top"><b>{name}</b>{done ? null : tag}{when ? <span className="bb-acard-when">{when}</span> : null}{done ? <span className="bb-acard-done">· Done ✓</span> : null}{side ? <span className="bb-acard-side">{side}</span> : null}</span>
          {line && showAll ? <span className="bb-acard-line">{line}</span> : null}
          {sub && showAll ? <span className="bb-acard-sub">{sub}</span> : null}
        </button>
        {expandable ? <div className="bb-acard-more"><div inert={!open}>{more}</div></div> : null}
        {buttons && showAll ? <div className="bb-acard-btns">{buttons}</div> : null}
      </div>
      {onClose && !done ? <button type="button" className="bb-acard-x" aria-label={closeLabel} title={closeLabel} onClick={onClose}><X aria-hidden="true" /></button> : null}
    </article>
  );
}

/** The latest-10 list in the card column: a small label with Close on top, then the cards, sliding in one after another. */
export function CardList({ open, label, onClose, extra, children }: {
  open: boolean; label: string; onClose: () => void; extra?: ReactNode; children: ReactNode;
}) {
  const { shown, leaving } = usePresence(open, LIST_LEAVE_MS);
  // Esc slides the list out, except while a popup is open (Esc closes the popup first).
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("[role='dialog'][data-state='open']")) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!shown) return null;
  return (
    <InArrivalSlot slot="list">
      <section className={`bb-clist${leaving ? " is-leaving" : ""}`} aria-label={label}>
        <header className="bb-clist-head"><span>{label}</span>{extra}<button type="button" onClick={onClose}>Close</button></header>
        {children}
      </section>
    </InArrivalSlot>
  );
}

/** Round face with initials, for people without a photo. */
export function Initials({ name, tone = "" }: { name: string; tone?: string }) {
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";
  return <span className={`bb-acard-ini${tone ? ` is-${tone}` : ""}`} aria-hidden="true">{letters}</span>;
}
