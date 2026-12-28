/**
 * Did we buy this Thumbtack lead? (owner-approved 2026-12-24). READS ONLY.
 *
 * Thumbtack's lead price, status and refund link are on every lead, bought or not, so they cannot tell. Thumbtack's own
 * relay can: we text every Thumbtack lead, and while a lead is not bought Thumbtack answers right away with "We couldn't
 * connect you yet. To contact this customer, accept the lead on Thumbtack." (isThumbtackRelayNotice). Once it is bought
 * our texts go through and no notice comes back.
 *
 * - Bought: the customer's own text came through after any notice (this covers a lead bought later), or we texted them,
 *   at least 1 minute has passed, and no notice came back after our latest text.
 * - Not bought: the notice came back after our latest text and the customer has not written since. A "New Thumbtack
 *   opportunity" text alert (leadSource thumbtack-sms) that was never texted is not bought either.
 * - Checking: we have not texted them yet, or our latest text is under 1 minute old. Shown with no mark and not counted.
 *
 * The "Leads right now" card (./leadPipelineToday) counts only bought Thumbtack leads, and the leads sidebar marks each
 * Thumbtack card Bought / Not bought (server/leadBoardRouter.ts). Both use thumbtackBoughtStatus.
 */
import { sql } from "drizzle-orm";
import { isThumbtackRelayNotice, threadMessages } from "./conversationThread";
import { leadPhoneKey } from "./leadCallStore";
import type { ConversationMessage } from "./leadFollowUpTexts";
import { samePhone10 } from "./phone10";

interface Executor { execute(query: any): Promise<any> }

export type ThumbtackBought = "bought" | "not_bought" | "checking";

/** How long after our latest text a missing notice means the line is connected. */
export const THUMBTACK_NOTICE_WAIT_MS = 60_000;
/** Texts from this long before the lead came in still belong to it (same window as the leads card). */
const BEFORE_LEAD_MS = 10 * 60_000;
const DAY = 24 * 3_600_000;

const lower = (value: unknown) => typeof value === "string" ? value.trim().toLowerCase() : "";

/** A Thumbtack lead conversation (thumbtack, thumbtack-sms, ...). */
export function isThumbtackSource(leadSource: unknown): boolean {
  return lower(leadSource).startsWith("thumbtack");
}

/** Pure: bought, not bought or still checking, from the lead's texts. */
export function thumbtackBoughtStatus(messages: ConversationMessage[], nowMs: number, leadSource?: unknown): ThumbtackBought {
  let lastNotice = -Infinity, lastCustomer = -Infinity, lastOurs = -Infinity;
  for (const m of messages) {
    if (m.from === "customer" && isThumbtackRelayNotice(m.text)) lastNotice = Math.max(lastNotice, m.atMs);
    else if (m.from === "customer" && m.text.trim() !== "") lastCustomer = Math.max(lastCustomer, m.atMs);
    else if (m.from === "us" && m.text.trim() !== "") lastOurs = Math.max(lastOurs, m.atMs);
  }
  if (lastCustomer > -Infinity && lastCustomer > lastNotice) return "bought"; // the customer's own text came through
  if (lastNotice > -Infinity && lastNotice >= lastOurs) return "not_bought"; // the notice answered our latest text
  if (lastOurs === -Infinity) return lower(leadSource) === "thumbtack-sms" ? "not_bought" : "checking";
  return nowMs - lastOurs >= THUMBTACK_NOTICE_WAIT_MS ? "bought" : "checking";
}

/**
 * For the leads sidebar: the status of each Thumbtack conversation (by session id), from its own texts and those of any
 * other conversation with the same phone touched since the day before it came in (the inbox copy holds texts too).
 * A card linked to the customer's newest conversation that is not itself marked Thumbtack (the inbox copy, once a bought
 * lead starts texting) still gets the status, from the same phone's Thumbtack conversation (owner, 2026-12-24: a bought
 * lead showed on the "Leads right now" card but its sidebar card did not turn green). Other leads are left out.
 */
/** How recent a conversation that is not marked Thumbtack must be to look for a Thumbtack one with the same phone. */
const SIBLING_LOOKBACK_MS = 2 * DAY;
export async function readThumbtackBought(db: Executor, sessions: Array<{ id: number; leadPhone: string | null; leadSource: string | null; createdAtMs: number | null }>, nowMs: number): Promise<Map<number, ThumbtackBought>> {
  const result = new Map<number, ThumbtackBought>();
  const unique = Array.from(new Map(sessions.map((s) => [s.id, s])).values());
  const thumbtack = unique.filter((s) => isThumbtackSource(s.leadSource)).slice(0, 400);
  const others = unique.filter((s) => !isThumbtackSource(s.leadSource) && leadPhoneKey(s.leadPhone) !== null
    && (s.createdAtMs ?? 0) >= nowMs - SIBLING_LOOKBACK_MS).slice(0, 400);
  if (!thumbtack.length && !others.length) return result;
  const phoneKeys = Array.from(new Set([...thumbtack, ...others].map((s) => leadPhoneKey(s.leadPhone)).filter((key): key is string => key !== null)));
  const since = Math.min(...[...thumbtack, ...others].map((s) => (s.createdAtMs ?? nowMs) - DAY));
  const variants = phoneKeys.flatMap((key) => [`+1${key}`, key, `1${key}`]).map((p) => sql`${p}`);
  const byId = new Map<number, any>();
  const read = async (query: any) => {
    const out = await db.execute(query);
    for (const row of (Array.isArray(out) && Array.isArray(out[0]) ? out[0] : Array.isArray(out) ? out : Array.isArray(out?.rows) ? out.rows : [])) byId.set(Number(row.id), row);
  };
  if (thumbtack.length) await read(sql`SELECT id, leadPhone, messageHistory FROM conversation_sessions WHERE id IN (${sql.join(thumbtack.map((s) => sql`${s.id}`), sql`, `)})`);
  if (variants.length) {
    await read(sql`SELECT id, leadPhone, leadSource, createdAt, messageHistory FROM conversation_sessions WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND ${samePhone10(phoneKeys.flatMap((key) => [`+1${key}`, key, `1${key}`]))}
      AND updatedAt >= ${new Date(since)} ORDER BY updatedAt DESC LIMIT 1000`);
  }
  const rows = Array.from(byId.values());
  const statusOf = (id: number, key: string | null, fromMs: number, leadSource: unknown) => {
    const histories = rows.filter((row) => Number(row.id) === id || (key !== null && leadPhoneKey(row.leadPhone) === key)).map((row) => row.messageHistory);
    const messages = threadMessages(histories).filter((m) => m.atMs >= fromMs).map(({ from: who, atMs, text }) => ({ from: who, atMs, text }));
    return thumbtackBoughtStatus(messages, nowMs, leadSource);
  };
  for (const session of thumbtack) {
    result.set(session.id, statusOf(session.id, leadPhoneKey(session.leadPhone), (session.createdAtMs ?? -Infinity) - BEFORE_LEAD_MS, session.leadSource));
  }
  for (const session of others) {
    const key = leadPhoneKey(session.leadPhone);
    const siblings = rows.filter((row) => Number(row.id) !== session.id && isThumbtackSource(row.leadSource) && leadPhoneKey(row.leadPhone) === key)
      .map((row) => ({ row, atMs: msOf(row.createdAt) })).filter((item): item is { row: any; atMs: number } => item.atMs !== null)
      .sort((a, b) => a.atMs - b.atMs);
    if (!siblings.length) continue;
    result.set(session.id, statusOf(session.id, key, siblings[0].atMs - BEFORE_LEAD_MS, siblings[0].row.leadSource));
  }
  return result;
}

/** Same reading as the "Leads right now" card (./leadPipelineToday). */
function msOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}
