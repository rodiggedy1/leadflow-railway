import { createContext, useContext } from "react";
import { AlertCircle, CheckCircle2, Clock, Loader2 } from "lucide-react";
import { Face } from "./BoardCard";
import { listNames } from "./agentHandoffsModel";

/**
 * After the card (owner-approved 2026-12-22, server/maya/followThrough.ts): when an AI teammate picked a card up on their
 * own, a small line under the card says how it went: "Handled by Felix", "Needs you", or that they're on it. The full
 * message (what they did) is in the card's thread. Display only.
 */
export type FollowThroughState = "working" | "asked" | "handled" | "needs_you" | "checked" | "failed";
type FollowAction = { tool: string; ok: boolean; summary: string; at: number | null; by?: string };
/**
 * `actions` and `startedAt` (done cards, owner-approved 2026-12-23): what they did, for the "What Maya did" list.
 * `team` and `askedName` (agents asking each other, owner-approved 2026-12-23): every teammate who worked on the card, in
 * order, and who was asked while the card waits for them. One teammate: `team` is just them.
 */
export type FollowThroughInfo = { name: string; state: FollowThroughState; summary: string | null; at: number; startedAt: number;
  actions: FollowAction[]; team: string[]; askedName?: string | null;
  /** With "needs_you" (owner-approved 2026-12-30): who the card waits for, and when the teammate looks again by itself. */
  waitingFor?: { for: WaitingFor; until: number | null } | null };
export type WaitingFor = "customer" | "approval" | "staff" | "date";
const WAITING: readonly WaitingFor[] = ["customer", "approval", "staff", "date"];
const STATES: readonly FollowThroughState[] = ["working", "asked", "handled", "needs_you", "checked", "failed"];
type Entry = { name: string; state: FollowThroughState; summary: string | null; at: number; startedAt: number; actions: FollowAction[]; handoff: boolean; waitingFor?: FollowThroughInfo["waitingFor"] };
type FeedMessage = { threadParentId: number | null; role: string; from: string; metadata: string | null; ts: number };

/**
 * The teammates' messages on each card (by card id), from the feed's messages (the thread messages come with it), as one
 * line: someone working → "on it"; the last word an ask nobody has picked up yet → "asked"; anything left for a person →
 * needs you; otherwise handled (or checked). A card with one teammate reads exactly as before.
 */
/** A "working" note older than this was cut off (the app restarted mid-card): no spinner, it reads as couldn't finish
 * (owner-approved 2026-12-28; the server's minute check finishes it the same way, server/maya/followThrough.ts). */
export const FOLLOW_THROUGH_STUCK_MS = 15 * 60_000;

export function followThroughByCard(messages: ReadonlyArray<FeedMessage>, nowMs: number = Date.now()): Map<number, FollowThroughInfo> {
  const entries = new Map<number, Entry[]>();
  const asks = new Map<number, Array<{ to: string; at: number }>>();
  for (const message of messages) {
    if (!message.threadParentId || message.role !== "agent" || !message.metadata?.includes("agentFollowThrough") && !message.metadata?.includes("agentHandoff")) continue;
    try {
      const parsed = JSON.parse(message.metadata) as { agentFollowThrough?: { cardId?: unknown; state?: unknown; summary?: unknown; at?: unknown; handoff?: unknown; waitingFor?: { for?: unknown; until?: unknown } };
        mayaActions?: unknown; agentHandoff?: { cardId?: unknown; to?: unknown } };
      const ask = parsed.agentHandoff;
      if (ask && typeof ask.cardId === "number" && typeof ask.to === "string") {
        asks.set(ask.cardId, [...(asks.get(ask.cardId) ?? []), { to: ask.to, at: message.ts }]);
        continue;
      }
      const value = parsed.agentFollowThrough;
      const cardId = typeof value?.cardId === "number" ? value.cardId : null;
      const saved = STATES.includes(value?.state as FollowThroughState) ? value!.state as FollowThroughState : null;
      if (!cardId || !saved) continue;
      const at = typeof value?.at === "number" && Number.isFinite(value.at) ? value.at : message.ts;
      const state: FollowThroughState = saved === "working" && nowMs - at >= FOLLOW_THROUGH_STUCK_MS ? "failed" : saved;
      const actions = (Array.isArray(parsed.mayaActions) ? parsed.mayaActions : []).flatMap((item: unknown) => {
        const action = item as { tool?: unknown; ok?: unknown; summary?: unknown; at?: unknown; recovered?: unknown } | null;
        return action && typeof action.tool === "string" && typeof action.summary === "string"
          ? [{ tool: action.tool, ok: action.ok !== false, summary: action.summary, at: typeof action.at === "number" && Number.isFinite(action.at) ? action.at : null, ...(action.recovered === true ? { recovered: true } : {}) }] : [];
      });
      entries.set(cardId, [...(entries.get(cardId) ?? []), { name: message.from, state, summary: typeof value?.summary === "string" && value.summary.trim() ? value.summary.trim() : null, at,
        startedAt: Number.isFinite(message.ts) ? Math.min(message.ts, at) : at, actions, handoff: Boolean(value?.handoff && typeof value.handoff === "object"),
        waitingFor: WAITING.includes(value?.waitingFor?.for as WaitingFor) ? { for: value!.waitingFor!.for as WaitingFor, until: typeof value!.waitingFor!.until === "number" ? value!.waitingFor!.until : null } : null }]);
    } catch { /* not a follow-through message */ }
  }
  const byCard = new Map<number, FollowThroughInfo>();
  entries.forEach((list, cardId) => {
    const sorted = list.slice().sort((a, b) => a.startedAt - b.startedAt || a.at - b.at);
    // The teammate who picked the card up last (a later message under a portal card starts again), and the answers after them.
    let rootIndex = 0;
    sorted.forEach((entry, index) => { if (!entry.handoff) rootIndex = index; });
    const chain = sorted.slice(rootIndex);
    const root = chain[0]!;
    if (chain.length === 1 && root.state !== "asked") {
      byCard.set(cardId, { name: root.name, state: root.state, summary: root.summary, at: root.at, startedAt: root.startedAt, actions: root.actions, team: [root.name], ...(root.waitingFor ? { waitingFor: root.waitingFor } : {}) });
      return;
    }
    const team = chain.map(entry => entry.name).filter((name, index, all) => all.indexOf(name) === index);
    const actions = chain.flatMap(entry => entry.actions.map(action => ({ ...action, by: entry.name })));
    const at = Math.max(...chain.map(entry => entry.at));
    const base = { name: root.name, startedAt: root.startedAt, actions, team, at };
    const working = chain.find(entry => entry.state === "working");
    const last = chain[chain.length - 1]!;
    const stuck = chain.find(entry => entry.state === "needs_you" || entry.state === "failed");
    if (working) byCard.set(cardId, { ...base, name: working.name, state: "working", summary: null });
    else if (last.state === "asked") {
      const asked = (asks.get(cardId) ?? []).filter(ask => ask.at >= last.startedAt).map(ask => ask.to);
      byCard.set(cardId, { ...base, name: last.name, state: stuck ? stuck.state : "asked", summary: stuck?.summary ?? last.summary, askedName: asked[asked.length - 1] ?? null });
    } else if (stuck) byCard.set(cardId, { ...base, state: stuck.state, summary: stuck.summary, ...(stuck.waitingFor ? { waitingFor: stuck.waitingFor } : {}) });
    else byCard.set(cardId, { ...base, state: chain.every(entry => entry.state === "checked") ? "checked" : "handled",
      summary: [...chain].reverse().find(entry => entry.summary)?.summary ?? null });
  });
  return byCard;
}

/** "Felix", "Felix and Grant", "Felix, Grant and Maya". */
const names = (team: readonly string[]) => listNames(team);

/** What the line says. */
const checksAt = (until: number | null, nowMs: number) => (until && until > nowMs ? `, checks ${new Date(until).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "");
export function followThroughText(info: FollowThroughInfo, nowMs: number = Date.now()): { label: string; tone: "ok" | "warn" | "busy" | "wait" } {
  const first = info.name.split(/\s+/)[0] || info.name;
  const team = info.team?.length ? info.team : [info.name];
  if (info.state === "working") return { label: `${first} is on it…`, tone: "busy" };
  if (info.state === "asked") return { label: info.askedName ? `${first} asked ${info.askedName.split(/\s+/)[0]}…` : `${first} asked a teammate…`, tone: "busy" };
  if (info.state === "handled") return { label: `Handled by ${names(team)}`, tone: "ok" };
  if (info.state === "checked") return { label: `Checked by ${names(team)}`, tone: "ok" };
  const waiting = info.state === "needs_you" ? info.waitingFor : null;
  if (waiting?.for === "customer") return { label: `${first}: waiting for the customer${checksAt(waiting.until, nowMs)}`, tone: "wait" };
  if (waiting?.for === "date" && waiting.until && waiting.until > nowMs) return { label: `${first}: waiting${checksAt(waiting.until, nowMs)}`, tone: "wait" };
  if (waiting?.for === "approval") return { label: `${first}: needs your OK`, tone: "warn" };
  if (info.state === "needs_you") return { label: `${first}: needs you`, tone: "warn" };
  return { label: `${first} couldn't finish this one`, tone: "warn" };
}

export const FollowThroughCards = createContext<ReadonlyMap<number, FollowThroughInfo> | null>(null);

export function FollowThroughLine({ cardId, onOpen }: { cardId: number; onOpen?: () => void }) {
  const info = useContext(FollowThroughCards)?.get(cardId);
  if (!info) return null;
  const { label, tone } = followThroughText(info);
  const Icon = tone === "busy" ? Loader2 : tone === "ok" ? CheckCircle2 : tone === "wait" ? Clock : AlertCircle;
  // Several teammates on the card: their faces side by side (the one asked joins while they're being asked).
  const faces = info.state === "asked" && info.askedName ? [info.name, info.askedName] : tone === "ok" && info.team?.length > 1 ? info.team : [info.name];
  const body = <>
    <Icon className={tone === "busy" ? "animate-spin" : undefined} aria-hidden="true" />
    {faces.length > 1 ? <span className="bb-follow-faces">{faces.map(name => <Face key={name} name={name} agent />)}</span> : <Face name={info.name} agent />}
    <b>{label}</b>
    {info.summary && tone !== "busy" ? <span className="bb-follow-summary">· {info.summary}</span> : null}
  </>;
  return onOpen
    ? <button type="button" className={`bb-follow-line is-${tone}`} onClick={onOpen} title="See what they did">{body}</button>
    : <p className={`bb-follow-line is-${tone}`} role="status">{body}</p>;
}
