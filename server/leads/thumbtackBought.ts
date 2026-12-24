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
 * Conversations that are not Thumbtack are left out.
 */
export async function readThumbtackBought(db: Executor, sessions: Array<{ id: number; leadPhone: string | null; leadSource: string | null; createdAtMs: number | null }>, nowMs: number): Promise<Map<number, ThumbtackBought>> {
  const result = new Map<number, ThumbtackBought>();
  const thumbtack = Array.from(new Map(sessions.filter((s) => isThumbtackSource(s.leadSource)).map((s) => [s.id, s])).values()).slice(0, 400);
  if (!thumbtack.length) return result;
  const ids = thumbtack.map((s) => s.id);
  const phoneKeys = Array.from(new Set(thumbtack.map((s) => leadPhoneKey(s.leadPhone)).filter((key): key is string => key !== null)));
  const since = Math.min(...thumbtack.map((s) => (s.createdAtMs ?? nowMs) - DAY));
  const variants = phoneKeys.flatMap((key) => [`+1${key}`, key, `1${key}`]).map((p) => sql`${p}`);
  const byId = new Map<number, any>();
  const read = async (query: any) => {
    const out = await db.execute(query);
    for (const row of (Array.isArray(out) && Array.isArray(out[0]) ? out[0] : Array.isArray(out) ? out : Array.isArray(out?.rows) ? out.rows : [])) byId.set(Number(row.id), row);
  };
  await read(sql`SELECT id, leadPhone, messageHistory FROM conversation_sessions WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
  if (variants.length) {
    await read(sql`SELECT id, leadPhone, messageHistory FROM conversation_sessions WHERE leadPhone IN (${sql.join(variants, sql`, `)})
      AND updatedAt >= ${new Date(since)} ORDER BY updatedAt DESC LIMIT 1000`);
  }
  const rows = Array.from(byId.values());
  for (const session of thumbtack) {
    const key = leadPhoneKey(session.leadPhone);
    const histories = rows.filter((row) => Number(row.id) === session.id || (key !== null && leadPhoneKey(row.leadPhone) === key)).map((row) => row.messageHistory);
    const from = (session.createdAtMs ?? -Infinity) - BEFORE_LEAD_MS;
    const messages = threadMessages(histories).filter((m) => m.atMs >= from).map(({ from: who, atMs, text }) => ({ from: who, atMs, text }));
    result.set(session.id, thumbtackBoughtStatus(messages, nowMs, session.leadSource));
  }
  return result;
}
