// Board routing (owner-approved 2026-12-18): the small line under a conversation's newest card on a Baseboard board.
// Command Chat: "Escalated by … · Resolve" (back to its department board) or "Not sorted yet" with a board to send it to.
// Department boards: "Send to Command Chat" with a short reason. Only the routing row changes; no message is sent.
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { SORTABLE_BOARD_KEYS, boardLabel, type RouteControl, type SortableBoardKey } from "./boardFeed";

export function BoardRouteStrip({ control, onNotice }: { control: NonNullable<RouteControl>; onNotice: (message: string) => void }) {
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
    return (
      <div className="bb-route is-escalated" role="group" aria-label="Escalation">
        <span className="bb-route-text"><b>Escalated{control.by ? ` by ${control.by}` : ""}</b>{control.reason ? <> · {control.reason}</> : null}</span>
        <button type="button" className="bb-route-btn" disabled={busy} onClick={() => resolve.mutate({ key: control.key })}>{busy ? "Saving…" : "Resolve"}</button>
      </div>
    );
  }
  if (control.kind === "sort") {
    return (
      <div className="bb-route is-unsorted" role="group" aria-label="Not sorted yet">
        <span className="bb-route-text"><b>Not sorted yet</b> · choose its board</span>
        <select className="bb-route-select" aria-label="Board for this conversation" value={target} disabled={busy} onChange={(event) => setTarget(event.target.value as SortableBoardKey | "")}>
          <option value="">Board…</option>
          {SORTABLE_BOARD_KEYS.map((key) => <option key={key} value={key}>{boardLabel(key)}</option>)}
        </select>
        <button type="button" className="bb-route-btn" disabled={busy || !target} onClick={() => { if (target) resolve.mutate({ key: control.key, board: target }); }}>{busy ? "Saving…" : "Move"}</button>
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
