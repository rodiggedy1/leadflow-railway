import { createContext, useContext } from "react";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { Face } from "./BoardCard";

/**
 * After the card (owner-approved 2026-12-22, server/maya/followThrough.ts): when an AI teammate picked a card up on their
 * own, a small line under the card says how it went: "Handled by Felix", "Needs you", or that they're on it. The full
 * message (what they did) is in the card's thread. Display only.
 */
export type FollowThroughState = "working" | "handled" | "needs_you" | "checked" | "failed";
/** `actions` and `startedAt` (done cards, owner-approved 2026-12-23): what they did, for the "What Maya did" list. */
export type FollowThroughInfo = { name: string; state: FollowThroughState; summary: string | null; at: number; startedAt: number;
  actions: Array<{ tool: string; ok: boolean; summary: string; at: number | null }> };
const STATES: readonly FollowThroughState[] = ["working", "handled", "needs_you", "checked", "failed"];

/** The teammate's message on each card (by card id), from the feed's messages (the thread messages come with it). */
export function followThroughByCard(messages: ReadonlyArray<{ threadParentId: number | null; role: string; from: string; metadata: string | null; ts: number }>): Map<number, FollowThroughInfo> {
  const byCard = new Map<number, FollowThroughInfo>();
  for (const message of messages) {
    if (!message.threadParentId || message.role !== "agent" || !message.metadata?.includes("agentFollowThrough")) continue;
    try {
      const parsed = JSON.parse(message.metadata) as { agentFollowThrough?: { cardId?: unknown; state?: unknown; summary?: unknown; at?: unknown }; mayaActions?: unknown };
      const value = parsed.agentFollowThrough;
      const cardId = typeof value?.cardId === "number" ? value.cardId : null;
      const state = STATES.includes(value?.state as FollowThroughState) ? value!.state as FollowThroughState : null;
      if (!cardId || !state) continue;
      const at = typeof value?.at === "number" && Number.isFinite(value.at) ? value.at : message.ts;
      const previous = byCard.get(cardId);
      if (previous && previous.at > at) continue;
      const actions = (Array.isArray(parsed.mayaActions) ? parsed.mayaActions : []).flatMap((item: unknown) => {
        const action = item as { tool?: unknown; ok?: unknown; summary?: unknown; at?: unknown } | null;
        return action && typeof action.tool === "string" && typeof action.summary === "string"
          ? [{ tool: action.tool, ok: action.ok !== false, summary: action.summary, at: typeof action.at === "number" && Number.isFinite(action.at) ? action.at : null }] : [];
      });
      byCard.set(cardId, { name: message.from, state, summary: typeof value?.summary === "string" && value.summary.trim() ? value.summary.trim() : null, at,
        startedAt: Number.isFinite(message.ts) ? Math.min(message.ts, at) : at, actions });
    } catch { /* not a follow-through message */ }
  }
  return byCard;
}

/** What the line says. */
export function followThroughText(info: FollowThroughInfo): { label: string; tone: "ok" | "warn" | "busy" } {
  const first = info.name.split(/\s+/)[0] || info.name;
  if (info.state === "working") return { label: `${first} is on it…`, tone: "busy" };
  if (info.state === "handled") return { label: `Handled by ${first}`, tone: "ok" };
  if (info.state === "checked") return { label: `Checked by ${first}`, tone: "ok" };
  if (info.state === "needs_you") return { label: `${first}: needs you`, tone: "warn" };
  return { label: `${first} couldn't finish this one`, tone: "warn" };
}

export const FollowThroughCards = createContext<ReadonlyMap<number, FollowThroughInfo> | null>(null);

export function FollowThroughLine({ cardId, onOpen }: { cardId: number; onOpen?: () => void }) {
  const info = useContext(FollowThroughCards)?.get(cardId);
  if (!info) return null;
  const { label, tone } = followThroughText(info);
  const Icon = tone === "busy" ? Loader2 : tone === "ok" ? CheckCircle2 : AlertCircle;
  const body = <>
    <Icon className={tone === "busy" ? "animate-spin" : undefined} aria-hidden="true" />
    <Face name={info.name} agent />
    <b>{label}</b>
    {info.summary && tone !== "busy" ? <span className="bb-follow-summary">· {info.summary}</span> : null}
  </>;
  return onOpen
    ? <button type="button" className={`bb-follow-line is-${tone}`} onClick={onOpen} title="See what they did">{body}</button>
    : <p className={`bb-follow-line is-${tone}`} role="status">{body}</p>;
}
