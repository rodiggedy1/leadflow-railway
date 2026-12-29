// Finished cards fold into one green line (owner-approved 2026-12-23 demo): the card and its done receipt collapse into
// "✓ faces · what was done · 3 agents · 2 minutes"; clicking the line opens the card again, clicking again folds it.
// A card that still needs a person never folds. Display only (./cardFoldModel).
import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { Face } from "./BoardCard";
import { FOLD_AFTER_SEEN_MS, foldable, foldChoice, foldHeadline, foldSmall, foldStep, isScrolling, noteScroll, saveFoldChoice, type FoldState } from "./cardFoldModel";
import { holdBoardScroll } from "./boardScroll";
import "./card-fold.css";

const FOLD_ANIMATION_MS = 450;

const SCROLL_KEYS = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "]);
let watching = false;
/** Listens (once per page) for your own scrolling: wheel, finger, keys, and dragging the scroll pill. */
function watchScrolling() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  const quiet = { passive: true, capture: true } as const;
  window.addEventListener("wheel", () => noteScroll(true), quiet);
  window.addEventListener("touchmove", () => noteScroll(true), quiet);
  window.addEventListener("keydown", event => {
    const target = event.target as HTMLElement | null;
    if (SCROLL_KEYS.has(event.key) && !target?.closest?.("input, textarea, select, button, [contenteditable='true']")) noteScroll(true);
  }, quiet);
  const pill = (event: PointerEvent) => { if (event.buttons && (event.target as HTMLElement | null)?.closest?.(".bb-scroll-pill-root")) noteScroll(true); };
  window.addEventListener("pointerdown", pill, quiet);
  window.addEventListener("pointermove", pill, quiet);
  window.addEventListener("scroll", () => noteScroll(false), quiet);
}

/** Folds a card that is off the screen without moving what you're reading (browsers without scroll anchoring need a hand). */
function foldOutOfSight(box: HTMLElement, fold: () => void) {
  holdBoardScroll();
  const before = box.getBoundingClientRect().bottom;
  flushSync(fold);
  if (before > 0 || (typeof CSS !== "undefined" && CSS.supports?.("overflow-anchor", "auto"))) return;
  let stream = box.parentElement;
  while (stream && !(stream.scrollHeight > stream.clientHeight && /auto|scroll/.test(getComputedStyle(stream).overflowY))) stream = stream.parentElement;
  if (stream) stream.scrollTop += box.getBoundingClientRect().bottom - before;
}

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
  // Folded once you've scrolled past it, or by your own click (kept in this browser); until then a finished card is open.
  const [chosen, setChosen] = useState<"open" | "folded" | null>(() => foldChoice(cardKey));
  const [folding, setFolding] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [opening, setOpening] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const folded = canFold && chosen === "folded";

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

  // Scroll to it: the done moment plays and it folds. Scroll past it: folded. One you opened yourself stays open.
  useEffect(() => {
    if (!canFold || folded || chosen) return;
    const box = boxRef.current;
    if (!box || typeof IntersectionObserver === "undefined") return;
    watchScrolling();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let seen = false;
    // The small "folds in a moment" line changes the card's height: without the hold, the board would pull you back to the bottom.
    const clear = () => { if (!timer) return; clearTimeout(timer); timer = null; holdBoardScroll(); setWaiting(false); };
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      // The same measure as the done moment, so it always plays before the card folds.
      const onScreen = entry.isIntersecting && document.visibilityState === "visible"
        && (entry.intersectionRatio >= 0.55 || entry.intersectionRect.height >= window.innerHeight * 0.5);
      const step = foldStep({ onScreen, offScreen: !entry.isIntersecting, seen, scrolling: isScrolling() });
      if (onScreen) seen = true;
      if (!onScreen) clear();
      if (step === "fold-soon" && !timer) {
        holdBoardScroll();
        setWaiting(true);
        timer = setTimeout(() => { timer = null; setWaiting(false); holdBoardScroll(FOLD_ANIMATION_MS + 350); foldNow(); }, FOLD_AFTER_SEEN_MS);
      } else if (step === "fold-now") {
        observer.disconnect();
        saveFoldChoice(cardKey, "folded");
        foldOutOfSight(box, () => setChosen("folded"));
      }
    }, { threshold: [0, 0.25, 0.4, 0.55, 0.8, 1] });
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
