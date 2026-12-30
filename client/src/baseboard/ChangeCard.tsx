// The change card (owner-approved demo "My Home change card", 2026-12-30): skipped / moved / cancelled / new team in one
// look, built on the done card (./DoneReceipt), so the steps tick in, the DONE stamp lands once, and the board folds it
// into one green line when you scroll past it (./CardFold). Display only: the buttons a card passes in are its own.
import type { ReactNode } from "react";
import { ArrowRight, CalendarDays, Users } from "lucide-react";
import { DoneCard, type ReceiptState } from "./DoneReceipt";
import { cardClock } from "./BoardCard";
import { tileParts, tileText, type ChangeChip, type ChangeStripData, type ChangeTile, type ChangeView } from "./changeCardModel";
import type { DoneStep } from "./doneReceiptModel";
import "./change-card.css";

function TileBox({ tile }: { tile: ChangeTile }) {
  if (tile.date && (tile.kind ?? "date") === "date") {
    const parts = tileParts(tile.date);
    return <span className="bcc-box" aria-hidden="true"><small>{parts.weekday}</small><b>{parts.day}</b><small>{parts.month}</small></span>;
  }
  return <span className="bcc-box is-icon" aria-hidden="true">{tile.kind === "team" ? <Users /> : tile.kind === "none" ? <b>—</b> : <CalendarDays />}</span>;
}

function Tile({ tile }: { tile: ChangeTile }) {
  return <div className={`bcc-tile is-${tile.tone}`}>
    <TileBox tile={tile} />
    <span className="bcc-words"><span className="bcc-label">{tile.label}</span><span className="bcc-when">{tileText(tile)}</span></span>
  </div>;
}

/** The old date crossed out, an arrow, the new one (or a team, or "none"). */
export function ChangeStrip({ strip }: { strip: ChangeStripData }) {
  return <div className="bcc-strip" role="group" aria-label={`${strip.from.label} ${tileText(strip.from)}${strip.to ? `, ${strip.to.label} ${tileText(strip.to)}` : ""}`}>
    <Tile tile={strip.from} />
    {strip.to ? <><ArrowRight className="bcc-arrow" aria-hidden="true" /><Tile tile={strip.to} /></> : null}
  </div>;
}

export function ChangeChips({ chips }: { chips: ChangeChip[] }) {
  if (!chips.length) return null;
  return <div className="bcc-chips">{chips.map((chip, index) => <span key={index} className={`bcc-chip${chip.tone ? ` is-${chip.tone}` : ""}`}>{chip.text}</span>)}</div>;
}

export type ChangeCardProps = {
  momentKey: string;
  /** The teammate who tells it (Maya, Felix). */
  agent: { name: string; photo?: string | null };
  view: Pick<ChangeView, "title" | "sub" | "strip" | "chips" | "steps"> & { state: "done" | "you" };
  /** When the change happened (the card was posted). */
  at: number | null;
  /** A person finished it (Mark done, Move, Keep…): who and when. */
  closedBy?: { name: string; at: number | null; label?: string } | null;
  footer?: ReactNode;
  extra?: ReactNode;
  /** A receipt below this card already stamps it (LeadFlow or a teammate finished it). */
  quiet?: boolean;
  /** The pill's small words while it waits for a person. */
  waitingNote?: string;
};

/** Done (nothing to do, or someone finished it) or "Over to you"; the same card either way. */
export function ChangeCard({ momentKey, agent, view, at, closedBy = null, footer, extra, quiet = false, waitingNote }: ChangeCardProps) {
  const finished = view.state === "done" || Boolean(closedBy);
  const state: ReceiptState = finished ? "closed" : "you";
  const doneAt = closedBy?.at ?? at;
  const steps: DoneStep[] = closedBy
    ? [...view.steps.map(step => step.kind === "you" ? { ...step, kind: "done" as const } : step),
      { text: `${closedBy.label ?? "Marked done"} by ${closedBy.name.split(/\s+/)[0] || closedBy.name}`, at: closedBy.at, kind: "closing" as const }]
    : view.steps;
  const note = closedBy ? [closedBy.label ?? "Marked done", `by ${closedBy.name.split(/\s+/)[0] || closedBy.name}`, closedBy.at ? `· ${cardClock(closedBy.at)}` : null].filter(Boolean).join(" ")
    : finished ? ["Handled automatically", at ? cardClock(at) : null].filter(Boolean).join(" · ")
    : waitingNote ?? "Needs a person";
  return <DoneCard momentKey={momentKey} agent={agent} state={state} label={view.title} icon={<CalendarDays aria-hidden="true" />}
    title={view.title} sub={view.sub} steps={steps} startedAt={at} closedAt={finished ? doneAt : null} closer={closedBy?.name ?? null}
    note={note} stepsLabel="What happened" quiet={quiet}
    body={<><ChangeStrip strip={view.strip} /><ChangeChips chips={view.chips} /></>}
    extra={extra} footer={footer} />;
}
