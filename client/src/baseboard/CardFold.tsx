// Finished cards fold into one green line (owner-approved 2026-12-23 demo): the card and its done receipt collapse into
// "✓ faces · what was done · 3 agents · 2 minutes"; clicking the line opens the card again, clicking again folds it.
// A card that still needs a person never folds. Display only (./cardFoldModel).
import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Face } from "./BoardCard";
import { FOLD_AFTER_SEEN_MS, foldable, foldChoice, foldHeadline, foldSmall, saveFoldChoice, startsFolded, type FoldState } from "./cardFoldModel";
import { holdBoardScroll } from "./boardScroll";
import "./card-fold.css";

/** When this page was opened: cards finished before it start folded. */
const PAGE_OPENED_AT = Date.now();
const FOLD_ANIMATION_MS = 450;

/** `closedBy`: the person who closed it, when a person did (else "no one needed to step in"). */
export type FoldInfo = { state: FoldState; summary: string | null; team: readonly string[]; startedAt: number | null; doneAt: number | null;
  closedBy?: string | null;
  /** Replaces "no one needed to step in" ("" leaves it out), e.g. under a teammate's chat reply. */
  note?: string };

/** The green line on its own (also at the bottom of a finished card's thread). Looks like the approved demo. */
export function WrapUpLine({ info, folded, onToggle }: { info: FoldInfo; folded?: boolean; onToggle?: () => void }) {
  const team = Array.from(new Set(info.team.filter(Boolean)));
  const small = [foldSmall(team, info.startedAt, info.doneAt), info.note !== undefined ? info.note : info.closedBy ? `closed by ${info.closedBy}` : "no one needed to step in"].filter(Boolean).join(" · ");
  const body = <>
    <Check className="bb-fold-check" aria-hidden="true" />
    {team.length ? <span className="bb-fold-faces">{team.slice(0, 4).map(name => <Face key={name} name={name} agent />)}</span> : null}
    <b className="bb-fold-title">{foldHeadline(info.summary)}</b>
    <small className="bb-fold-small">· {small}</small>
  </>;
  if (!onToggle) return <div className="bb-fold-line is-static" role="status">{body}</div>;
  const label = folded ? "Open card" : "Fold card";
  // A mouse click doesn't leave the keyboard focus ring on the line; the keyboard still gets it.
  return <button type="button" className="bb-fold-line" aria-expanded={!folded} aria-label={`${foldHeadline(info.summary)}. ${label}`} title={label}
    onClick={(event) => { if (event.detail > 0) event.currentTarget.blur(); onToggle(); }}>
    {body}<ChevronDown className="bb-fold-toggle" aria-hidden="true" />
  </button>;
}

export function CardFold({ cardKey, info, children }: { cardKey: string; info: FoldInfo | null; children: ReactNode }) {
  const canFold = Boolean(info && foldable(info.state));
  // Your own open/fold click wins (kept in this browser); otherwise a card that finished before you opened the page starts folded.
  const [chosen, setChosen] = useState<"open" | "folded" | null>(() => foldChoice(cardKey));
  const [folding, setFolding] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [opening, setOpening] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const folded = canFold && (chosen ? chosen === "folded" : startsFolded(info!.state, info!.doneAt, PAGE_OPENED_AT));

  function foldNow() {
    saveFoldChoice(cardKey, "folded");
    setFolding(true);
    setTimeout(() => { setFolding(false); setChosen("folded"); }, FOLD_ANIMATION_MS);
  }
  function toggle() {
    holdBoardScroll(FOLD_ANIMATION_MS + 350);
    if (folded) { saveFoldChoice(cardKey, "open"); setChosen("open"); setOpening(true); return; }
    foldNow();
  }

  // A card that finishes while you're here folds once it has been on your screen for a few seconds. One you opened
  // yourself stays open.
  useEffect(() => {
    if (!canFold || folded || chosen) return;
    const box = boxRef.current;
    if (!box || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => { if (timer) { clearTimeout(timer); timer = null; } setWaiting(false); };
    const observer = new IntersectionObserver((entries) => {
      const seen = entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5);
      if (seen && !timer && document.visibilityState === "visible") {
        setWaiting(true);
        timer = setTimeout(() => { timer = null; setWaiting(false); foldNow(); }, FOLD_AFTER_SEEN_MS);
      } else if (!seen) clear();
    }, { threshold: [0, 0.5, 1] });
    observer.observe(box);
    return () => { observer.disconnect(); clear(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canFold, folded, chosen, cardKey]);

  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setOpening(false), FOLD_ANIMATION_MS);
    return () => clearTimeout(timer);
  }, [opening]);

  if (!canFold || !info) return <>{children}</>;
  // Inside the message: the agent's (or person's) words, then this green line, then the card, which opens below the line
  // and folds back up into it, so the line never moves (owner, 2026-12-23: "person's comment, green card, then bigger card").
  return <div ref={boxRef} className={`bb-fold${folded ? " is-folded" : ""}${folding ? " is-folding" : ""}${opening ? " is-opening" : ""}`}>
    <WrapUpLine info={info} folded={folded} onToggle={toggle} />
    {folded ? null : <div className="bb-fold-body"><div className="bb-fold-inner">{children}</div></div>}
    {waiting ? <div className="bb-fold-hint"><span className="bb-fold-bar"><i /></span>Done, so it folds in a moment</div> : null}
  </div>;
}
