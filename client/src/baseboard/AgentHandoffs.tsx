// Agents asking each other (owner-approved 2026-12-23): "Felix → Grant" on an ask in a card's thread, and "Open the card" on
// the short line the asked teammate gets on their own board. Display and navigation only.
import { ArrowRight, MessageSquare } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { cardThreadLink, handoffChipFromMetadata, handoffNoteFromMetadata } from "./agentHandoffsModel";
import "./agent-handoffs.css";

const first = (name: string) => name.split(/\s+/)[0] || name;

export function HandoffChip({ metadata }: { metadata: string | null | undefined }) {
  const chip = handoffChipFromMetadata(metadata);
  if (!chip) return null;
  return <span className="bb-handoff-chip" title={`${first(chip.from)} asked ${first(chip.to)}`}>{first(chip.from)}<ArrowRight aria-hidden="true" />{first(chip.to)}</span>;
}

export function HandoffOpenCard({ metadata }: { metadata: string | null | undefined }) {
  const note = handoffNoteFromMetadata(metadata);
  if (!note) return null;
  return <button type="button" className="bb-handoff-open" onClick={() => navigate(cardThreadLink(note))}>
    <MessageSquare aria-hidden="true" />Open the card<span className="bb-handoff-chip">{first(note.from)}<ArrowRight aria-hidden="true" />{first(note.to)}</span>
  </button>;
}
