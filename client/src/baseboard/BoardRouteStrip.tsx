// Board routing (owner-approved 2026-12-18): what shows under a conversation's newest card on a Baseboard board.
// Command Chat: an escalation or a conversation the AI couldn't place arrives as a full card from an AI teammate
// (owner, 2026-12-18: "get rid of this card and build a regular card introduced by ai"), with Resolve or a board picker.
// Department boards: "Send to Command Chat" with a short reason. Only the routing row changes; no message is sent.
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { BOARD_PERSONAS, BoardDelivered, feedTime } from "./BoardDelivered";
import { SORTABLE_BOARD_KEYS, boardLabel, escalationIntro, newBookingNotice, unsortedIntro, type RouteControl, type SortableBoardKey } from "./boardFeed";

export function BoardRouteStrip({ control, onNotice, name = null, sameAsCard = false, photoFor, at }: {
  control: NonNullable<RouteControl>; onNotice: (message: string) => void;
  /** Who the conversation is with, when known. */ name?: string | null;
  /** The escalation reason is the card right above, so it isn't repeated. */ sameAsCard?: boolean;
  /** A team member's photo by name. */ photoFor?: (name: string) => string | null;
  /** When the conversation's newest item arrived (time shown on the "not sorted" card). */ at?: number;
}) {
  const utils = trpc.useUtils();
  const done = () => { void utils.opsChat.boardRouting.invalidate(); void utils.opsChat.boardUnreadCounts.invalidate(); };
  const fail = (failure: { message?: string }) => onNotice(failure.message || "That didn't save. Try again.");
  const escalate = trpc.opsChat.escalateConversation.useMutation({ onSuccess: () => { done(); onNotice("Sent to Command Chat."); }, onError: fail });
  const resolve = trpc.opsChat.resolveConversation.useMutation({ onSuccess: (_result, input) => { done(); onNotice(input.board ? `Moved to ${boardLabel(input.board)}.` : "Resolved. Back on its board."); }, onError: fail });
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState<SortableBoardKey | "">("");
  const busy = escalate.isPending || resolve.isPending;

  if (control.kind === "resolve") {
    const intro = escalationIntro({ name, by: control.by, reason: control.reason, sameAsCard });
    const who = intro.fromAi ? BOARD_PERSONAS.maya : { name: control.by || "Team", photo: photoFor?.(control.by || "") ?? null };
    return (
      <div className="bb-route-card" role="group" aria-label="Escalation">
        <BoardDelivered name={who.name} photo={who.photo} time={feedTime(control.at)} line={intro.line} person={!intro.fromAi}>
          <div className="bb-feed-card bb-route-escalation">
            <div className="bb-feed-title-row"><strong>{newBookingNotice(control.reason) ? "New booking" : "Needs a manager"}</strong><span className="bb-feed-chip is-attention">{intro.fromAi ? "Escalated by AI" : `Escalated by ${who.name}`}</span></div>
            {intro.detail && <p>{intro.detail}</p>}
            <div className="bb-feed-foot">
              <span className="bb-feed-muted">Resolving sends it back to its board.</span>
              <button type="button" className="cct-primary" disabled={busy} onClick={() => resolve.mutate({ key: control.key })}>{busy ? "Saving…" : "Resolve"}</button>
            </div>
          </div>
        </BoardDelivered>
      </div>
    );
  }
  if (control.kind === "sort") {
    return (
      <div className="bb-route-card" role="group" aria-label="Not sorted yet">
        <BoardDelivered name={BOARD_PERSONAS.felix.name} photo={BOARD_PERSONAS.felix.photo} time={feedTime(at ?? Date.now())} line={unsortedIntro(name)}>
          <div className="bb-feed-card bb-route-sort">
            <div className="bb-feed-foot">
              <select className="bb-route-select" aria-label="Board for this conversation" value={target} disabled={busy} onChange={(event) => setTarget(event.target.value as SortableBoardKey | "")}>
                <option value="">Choose a board…</option>
                {SORTABLE_BOARD_KEYS.map((key) => <option key={key} value={key}>{boardLabel(key)}</option>)}
              </select>
              <button type="button" className="cct-primary" disabled={busy || !target} onClick={() => { if (target) resolve.mutate({ key: control.key, board: target }); }}>{busy ? "Saving…" : "Move"}</button>
            </div>
          </div>
        </BoardDelivered>
      </div>
    );
  }
  if (!asking) {
    return (
      <div className="bb-route" role="group" aria-label="Escalate">
        <button type="button" className="bb-route-link" onClick={() => setAsking(true)}>Send to Command Chat</button>
      </div>
    );
  }
  const send = () => { const text = reason.trim(); if (text && !busy) escalate.mutate({ key: control.key, reason: text }, { onSuccess: () => { setAsking(false); setReason(""); } }); };
  return (
    <form className="bb-route is-asking" aria-label="Send to Command Chat" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <input className="bb-route-input" autoFocus maxLength={255} value={reason} placeholder="Why does management need this?" aria-label="Reason for Command Chat"
        onChange={(event) => setReason(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setAsking(false); }} />
      <button type="submit" className="bb-route-btn" disabled={busy || !reason.trim()}>{busy ? "Sending…" : "Send"}</button>
      <button type="button" className="bb-route-link" onClick={() => { setAsking(false); setReason(""); }}>Cancel</button>
    </form>
  );
}
