/**
 * What counts as news on a card (owner-approved 2026-12-30: "a hard safeguard against AI feedback loops, rather than relying
 * exclusively on AI instructions" and "use code wherever possible to identify meaningful changes before invoking AI").
 *
 * Decided here, before any AI call; nothing is thrown away: what doesn't wake a teammate by itself is told with the next real news.
 * - An AI teammate's own work on a card never wakes them on it.
 * - What another AI teammate did (a step they added, a booking they changed) never wakes a second one: it is told with the next
 *   news. A call's result or an ETA that didn't come wakes them at most twice in a row, until a customer or a person does something.
 * - One thing the customer said or did wakes one teammate, not one per open card (./cardFollowUp). While a card waits for a person,
 *   a text Instinct already answered isn't news by itself, unless it sounds like the matter is over.
 * - Looked at five times in a day: at least an hour apart after that, except when a person here writes on the card.
 * - The same automatic reply again, a double send, a "Liked …" and a plain thank-you change nothing by themselves.
 * Pure functions only.
 */
import { ADDED_STEP_ID } from "../../shared/claudeCustomerTasks";
import type { ThreadMessage } from "../leads/conversationThread";
import { handoffTeammate } from "./handoffs";

/** from "ai": only an AI did this. "person": a coworker wrote on the card. minor: told with other news, never a reason to look. */
export type CardEvent = { at: number; text: string; from?: "ai" | "person"; minor?: true;
  /** The customer's doing, or about them: the same news on each of their cards. */ shared?: true;
  /** We answered this text, and it doesn't sound like something is settled. */ answered?: true;
  /** A coworker's message that code already knows is for an AI teammate (chat.ts boardAddressee). */ toAi?: true };
export type CardThreadRow = { id: number; cardId: number; authorName: string; authorRole: string | null; body: string; at: number; metadata: string | null; replyToId?: number | null };
/** What the card's earlier looks were: when, and how many in a row were only about an AI's own work. */
export type LookHistory = { looks: readonly number[]; chain: number; /** The last look about something a customer or a person did. */ newsAt?: number };

/** Wait until it has been quiet this long, but no longer than the second after the first new thing. */
export const LOOK_QUIET_MS = 3 * 60_000;
export const LOOK_MAX_WAIT_MS = 15 * 60_000;
export const AI_ONLY_LOOKS = 2;
export const LOOKS_BEFORE_SPACING = 5;
export const LOOK_SPACING_MS = 60 * 60_000;
export const DAY_MS = 86_400_000;
const GRACE_MS = 2 * 60_000;

export const objectOf = (value: string | null | undefined): Record<string, any> => {
  try { const parsed = JSON.parse(value ?? ""); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; }
};
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
export const isAiRow = (row: { authorName: string; authorRole: string | null }) => row.authorRole === "agent" && Boolean(handoffTeammate(row.authorName));
export const onlyFromAi = (events: readonly CardEvent[]) => { const real = events.filter((event) => !event.minor); return real.length > 0 && real.every((event) => event.from === "ai"); };

/** Something real is new, it is quiet (or has waited long enough), and neither brake holds it back. */
export function lookIsDue(events: readonly CardEvent[], now: number, history: LookHistory = { looks: [], chain: 0 }): boolean {
  const real = events.filter((event) => !event.minor);
  if (!real.length) return false;
  if (onlyFromAi(real) && history.chain >= AI_ONLY_LOOKS) return false;
  const today = history.looks.filter((at) => at > now - DAY_MS);
  if (today.length >= LOOKS_BEFORE_SPACING && now - Math.max(...today) < LOOK_SPACING_MS && !real.some((event) => event.from === "person")) return false;
  const at = real.map((event) => event.at);
  return now - Math.max(...at) >= LOOK_QUIET_MS || now - Math.min(...at) >= LOOK_MAX_WAIT_MS;
}

export type Window = readonly [from: number, to: number];
/** When AI teammates were at work on a card: their pickups, hand-offs, looks, and their answers in its thread. */
export function aiWindows(rows: readonly CardThreadRow[]): Window[] {
  return rows.filter(isAiRow).flatMap((row): Window[] => {
    const meta = objectOf(row.metadata), work = meta.agentFollowThrough;
    if (work?.look) return [[num(work.look.from) || row.at - 15 * 60_000, Math.max(row.at, num(work.at)) + GRACE_MS]];
    if (work) return [[row.at, Math.max(row.at, num(work.at)) + GRACE_MS]];
    return Array.isArray(meta.mayaActions) ? [[row.at - 10 * 60_000, row.at + GRACE_MS]] : [];
  });
}
const within = (windows: readonly Window[], at: number) => windows.some(([from, to]) => at >= from && at <= to);

/** Something an AI may have done: on this card (null: not news), for the customer's other card or by itself ("ai"), or not. */
export function whoDidIt(at: number, own: readonly Window[], others: readonly Window[], alwaysAi: boolean): "ai" | "someone" | null {
  if (within(own, at)) return null;
  return alwaysAi || within(others, at) ? "ai" : "someone";
}

/** A step added to the card, as news. Steps from the AI teammates' tools: "maya", "eta" (no answer to their Get ETA), "change". */
export function addedStepNews(item: { id?: unknown; title?: unknown }, own: readonly Window[], others: readonly Window[]): CardEvent | null {
  const added = ADDED_STEP_ID.exec(String(item?.id));
  if (!added) return null;
  const at = Number(added[3]), byAi = added[1] === "maya" || added[1] === "eta";
  // From the customer's other card, closed into this one: the message about it is the news (../instinct/sameJob).
  if (added[1] === "joined") return null;
  const who = byAi || added[1] === "change" ? whoDidIt(at, own, others, byAi) : "someone";
  return who ? { at, text: `A step was added to the card: "${shortText(String(item.title ?? ""))}"`, ...(who === "ai" ? { from: "ai" as const, ...(added[1] === "eta" ? {} : { minor: true as const }) } : {}) } : null;
}

export const shortText = (text: string) => { const plain = text.replace(/\s+/g, " ").trim(); return plain.length > 300 ? `${plain.slice(0, 299)}…` : plain; };
const NOT_WORDS = new RegExp("[^\\p{L}\\p{N}]+", "gu");
const same = (text: string) => text.toLowerCase().replace(NOT_WORDS, " ").trim();

/** An automatic reply is at least this long and comes right after our text. */
const AUTO_REPLY_MIN_CHARS = 20, AUTO_REPLY_WITHIN_MS = 90_000, DOUBLE_SEND_MS = 2 * 60_000;
const REACTION = /^(?:liked|loved|laughed at|emphasized|removed an? [\s\S]{1,40} from|reacted [\s\S]{1,12} to)\s*[“"]([\s\S]*)[”"]\s*$/i;
const THANKS = new RegExp("^(?:(?:many |much )?(?:thank you|thanks|thank u|thx|ty)(?: (?:so|very) much| a lot| again| you too)?|[\\s!.❤️🙏😊🥰💕])+$", "iu");
const WANTS_ANSWER = /\?|let me know|let us know|please (?:reply|confirm|respond|tell)|reply (?:yes|with)|does that work|\bconfirm\b/i;

/** Does this customer text change anything by itself? `before` is the conversation up to it, oldest first. */
export function textIsMinor(message: ThreadMessage, before: readonly ThreadMessage[]): boolean {
  const text = message.text.trim(), key = same(text);
  const earlier = before.filter((other) => other.from === "customer" && other.text.trim() === text);
  if (earlier.some((other) => message.atMs - other.atMs <= DOUBLE_SEND_MS)) return true;
  const ours = before.filter((other) => other.from === "us").at(-1);
  if (key.length >= AUTO_REPLY_MIN_CHARS && ours && message.atMs - ours.atMs <= AUTO_REPLY_WITHIN_MS
    && before.some((other) => other.from === "customer" && same(other.text) === key)) return true;
  const reaction = REACTION.exec(text);
  // A "Liked" on a question is an answer, and so is one on a text too long to tell.
  if (reaction) return !WANTS_ANSWER.test(reaction[1]!) && !/(…|\.\.\.)\s*$/.test(reaction[1]!);
  return text.length > 0 && THANKS.test(text) && Boolean(ours) && !WANTS_ANSWER.test(ours!.text);
}

/** The customer's newest texts as news. */
export function customerNews(messages: readonly ThreadMessage[], keep = 20): CardEvent[] {
  return messages.flatMap((message, index) => (message.from === "customer" ? [{ message, index }] : [])).slice(-keep)
    .map(({ message, index }) => ({ at: message.atMs, text: shortText(message.text), ...(textIsMinor(message, messages.slice(0, index)) ? { minor: true as const } : {}),
      ...(messages.slice(index + 1).some((later) => later.from === "us") && !SETTLES.test(message.text) ? { answered: true as const } : {}) }));
}
/** Words that may mean a card is over, or that the person it waits for has their answer. */
const SETTLES = /\b(?:never ?mind|no longer|(?:don'?t|do not|won'?t) (?:need|want|bother)|already|forget (?:it|about)|all (?:set|good)|resolved|sorted|fixed|settled|taken care|figured|solved|refund\w*|credit\w*|charg\w+|paid|pay|got (?:it|the|my|a)|received|found|cancel\w*|stop|complain\w*|still|again|ignore|yes|no|ok|okay|sure|deal|agree\w*|accept\w*)\b/i;

/** Our own unanswered call tells nothing new by itself; a saved result does. */
const UNANSWERED = new Set(["no_answer", "busy", "failed", "office_missed", "pending"]);
export const callIsMinor = (call: { direction: string; outcome: string; result?: unknown }) => call.direction === "outgoing" && UNANSWERED.has(call.outcome) && !call.result;

/** The last time an AI teammate called this number on the card, when nobody (customer or coworker) did anything since. */
export function calledWithoutNews(phone: string, rows: readonly CardThreadRow[], events: readonly CardEvent[]): { at: number; outcome: string } | null {
  const last10 = (value: unknown) => String(value ?? "").replace(/\D/g, "").slice(-10);
  const calls = rows.filter(isAiRow).flatMap((row) => { const call = objectOf(row.metadata).agentCall; return call && last10(call.phone) === last10(phone) ? [{ at: row.at, outcome: String(call.outcome ?? "unknown") }] : []; });
  const last = calls.at(-1);
  if (!last) return null;
  const since = events.some((event) => event.from !== "ai" && !event.minor && event.at > last.at)
    || rows.some((row) => row.at > last.at && row.authorRole !== "system" && !isAiRow(row) && row.body.trim());
  return since ? null : last;
}
