/**
 * "Waiting on reply" (owner-approved 2026-12-25): customers we asked a question by text who haven't answered.
 *
 * A conversation is listed when our text is the last one, that text asks something (it has a "?"), and the customer has
 * not answered for 1 hour (owner, 2026-12-25; was 4), counting only 9 AM–8 PM Eastern. New leads and the customer-service line are both covered,
 * booked customers included. Most recent question at the top. A row goes away by itself when the customer replies; staff can also mark it Done / Not
 * needed (saved in app_settings, no new table). It comes back if we ask a new question later.
 *
 * Read only: nothing is sent to customers, no conversation is changed.
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { appSettings, conversationSessions, opsChatMessages } from "../../drizzle/schema";
import { threadMessages, isThumbtackRelayNotice, type ThreadMessage } from "./conversationThread";
import { isOptOutText } from "./leadFollowUpTexts";
import { easternToMs, easternWallTime } from "./leadFollowUpRules";
import { NEW_LEAD_SOURCES, leadPhoneKey } from "./leadCallStore";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Hours of the day (Eastern) that count toward the wait: the same 9 AM–8 PM window as the texting follow-ups. */
export const WAIT_WINDOW = { startHour: 9, endHour: 20 } as const;
/** In-window hours without an answer before a conversation is listed. */
export const WAIT_AFTER_MS = 1 * HOUR;
/** How far back conversations are read (by last activity): 7 days (owner, 2026-12-25; was 30). Older questions drop off the list. */
export const LOOK_BACK_MS = 7 * DAY;
/** The customer-service line; cleaner calls ("cs-inbound-cleaner") are not customers and are left out. */
export const CUSTOMER_LINE_SOURCE = "cs-inbound";
export const WAITING_SOURCES: readonly string[] = [...NEW_LEAD_SOURCES, CUSTOMER_LINE_SOURCE];
export const DISMISSED_SETTING = "waitingOnReplyDismissed";

export interface WaitingQuestion {
  question: string;
  askedBy: string;
  askedAtMs: number;
}

export interface WaitingRow extends WaitingQuestion {
  phoneKey: string;
  sessionId: number;
  leadName: string | null;
  leadPhone: string;
  leadSource: string | null;
  line: string;
  /** In-window time waited (what the 4-hour rule counts). */
  waitedInWindowMs: number;
  /** Plain time since we asked (what the row shows). */
  waitedMs: number;
}

/** Milliseconds between two times that fall inside 9 AM–8 PM Eastern. */
export function inWindowMs(fromMs: number, toMs: number): number {
  if (!(toMs > fromMs)) return 0;
  let total = 0;
  const first = easternWallTime(fromMs);
  // Walk day by day (Eastern dates), adding each day's overlap with its window.
  for (let offset = 0; offset < 400; offset += 1) {
    const day = new Date(Date.UTC(first.year, first.month - 1, first.day + offset, 12));
    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
    const start = easternToMs(y, m, d, WAIT_WINDOW.startHour);
    if (start >= toMs) break;
    const end = easternToMs(y, m, d, WAIT_WINDOW.endHour);
    const overlap = Math.min(end, toMs) - Math.max(start, fromMs);
    if (overlap > 0) total += overlap;
  }
  return total;
}

/** Who sent our text: the saved sender name ("LeadFlow AI" is Instinct's old name). */
export function askedByLabel(senderName: unknown, role: unknown): string {
  const name = typeof senderName === "string" ? senderName.trim() : "";
  if (name === "LeadFlow AI") return "Instinct";
  if (name) return name;
  return role === "assistant" ? "Instinct" : "Team";
}

/** Sender names by text (time + words), read from the raw saved records; the merged thread doesn't keep them. */
function senders(histories: unknown[]): Map<string, { senderName: unknown; role: unknown }> {
  const found = new Map<string, { senderName: unknown; role: unknown }>();
  for (const history of histories) {
    let parsed: unknown = history;
    if (typeof parsed === "string") { try { parsed = JSON.parse(parsed); } catch { continue; } }
    if (!Array.isArray(parsed)) continue;
    for (const raw of parsed as any[]) {
      const atMs = typeof raw?.ts === "number" ? raw.ts : typeof raw?.timestamp === "string" ? Date.parse(raw.timestamp) : NaN;
      if (!Number.isFinite(atMs) || typeof raw?.content !== "string") continue;
      const key = `${atMs}|${raw.content}`;
      const known = found.get(key);
      if (!known || (!known.senderName && raw?.senderName)) found.set(key, { senderName: raw?.senderName, role: raw?.role });
    }
  }
  return found;
}

/**
 * The question we're waiting on in one phone's conversation, or null. The last real text must be ours and ask
 * something; a customer's last word that was an opt-out means nothing is waiting.
 */
export function waitingQuestion(histories: unknown[], messages: ThreadMessage[] = threadMessages(histories)): WaitingQuestion | null {
  const real = messages.filter(message => !(message.from === "customer" && isThumbtackRelayNotice(message.text)) && message.text.trim());
  const last = real[real.length - 1];
  if (!last || last.from !== "us" || !last.text.includes("?")) return null;
  const lastCustomer = [...real].reverse().find(message => message.from === "customer");
  if (lastCustomer && isOptOutText(lastCustomer.text)) return null;
  const who = senders(histories).get(`${last.atMs}|${last.text}`);
  return { question: last.text.trim(), askedBy: askedByLabel(who?.senderName, who?.role), askedAtMs: last.atMs };
}

/** The line tag shown on a row. */
export function lineLabel(source: string | null | undefined): string {
  const value = (source ?? "").toLowerCase();
  if (value === CUSTOMER_LINE_SOURCE) return "Customer line";
  if (value.startsWith("thumbtack")) return "Thumbtack";
  if (value.startsWith("bark")) return "Bark";
  if (value === "yelp") return "Yelp";
  if (value === "email") return "Email";
  if (value === "ai_call" || value === "voice") return "Phone call";
  if (value === "inbound-sms") return "Text";
  return "Website";
}

/** Saved Done / Not needed marks: phone → the time of the question that was dismissed. */
export function parseDismissed(value: string | null | undefined): Record<string, number> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, at] of Object.entries(parsed)) if (typeof at === "number" && Number.isFinite(at)) out[key] = at;
    return out;
  } catch {
    return {};
  }
}

export interface SessionInput {
  id: number;
  leadPhone: string | null;
  leadName: string | null;
  leadSource: string | null;
  smsOptOut: number | null;
  messageHistory: unknown;
  updatedAt: Date | number | null;
}

/** The list, most recent question first (owner, 2026-12-25: "put the most recent at the top"), from a phone's saved conversations. Pure: no database. */
export function waitingRows(sessions: SessionInput[], dismissed: Record<string, number>, nowMs: number): WaitingRow[] {
  const byPhone = new Map<string, SessionInput[]>();
  for (const session of sessions) {
    const key = leadPhoneKey(session.leadPhone);
    if (!key) continue;
    byPhone.set(key, [...(byPhone.get(key) ?? []), session]);
  }
  const rows: WaitingRow[] = [];
  for (const [phoneKey, group] of Array.from(byPhone.entries())) {
    if (group.some(session => Number(session.smsOptOut) === 1)) continue;
    const waiting = waitingQuestion(group.map(session => session.messageHistory));
    if (!waiting) continue;
    if ((dismissed[phoneKey] ?? -Infinity) >= waiting.askedAtMs) continue;
    const waitedInWindowMs = inWindowMs(waiting.askedAtMs, nowMs);
    if (waitedInWindowMs < WAIT_AFTER_MS) continue;
    const time = (session: SessionInput) => session.updatedAt instanceof Date ? session.updatedAt.getTime() : Number(session.updatedAt ?? 0);
    const newest = [...group].sort((a, b) => time(b) - time(a) || b.id - a.id)[0];
    // A lead line (Thumbtack, website…) names the row over the customer-service copy of the same texts.
    const lead = group.find(session => session.leadSource !== CUSTOMER_LINE_SOURCE);
    const named = group.find(session => session.leadName?.trim());
    rows.push({
      ...waiting, phoneKey, sessionId: newest.id, leadPhone: newest.leadPhone ?? "", leadName: named?.leadName?.trim() ?? null,
      leadSource: (lead ?? newest).leadSource, line: lineLabel((lead ?? newest).leadSource), waitedInWindowMs, waitedMs: nowMs - waiting.askedAtMs,
    });
  }
  return rows.sort((a, b) => b.askedAtMs - a.askedAtMs);
}

// ── Database ────────────────────────────────────────────────────────────────────────────────────────────────────────

type Db = any;

export async function readDismissed(db: Db): Promise<Record<string, number>> {
  const rows = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, DISMISSED_SETTING)).limit(1);
  return parseDismissed(rows[0]?.value);
}

/** Every phone with texts in the last 7 days on a lead line or the customer-service line, all of each phone's copies. */
export async function listWaitingOnReply(db: Db, nowMs = Date.now()): Promise<WaitingRow[]> {
  const columns = {
    id: conversationSessions.id, leadPhone: conversationSessions.leadPhone, leadName: conversationSessions.leadName,
    leadSource: conversationSessions.leadSource, smsOptOut: conversationSessions.smsOptOut,
    messageHistory: conversationSessions.messageHistory, updatedAt: conversationSessions.updatedAt,
  };
  const sessions: SessionInput[] = await db.select(columns).from(conversationSessions).where(and(
    inArray(conversationSessions.leadSource, [...WAITING_SOURCES]),
    gte(conversationSessions.updatedAt, new Date(nowMs - LOOK_BACK_MS)),
  )).orderBy(desc(conversationSessions.updatedAt)).limit(3000);
  return waitingRows(sessions, await readDismissed(db), nowMs);
}

/** Done / Not needed: hides this phone's current question (a newer question from us shows again). */
export async function dismissWaiting(db: Db, phone: string, askedAtMs: number, nowMs = Date.now()): Promise<void> {
  const key = leadPhoneKey(phone);
  if (!key || !Number.isFinite(askedAtMs)) throw new Error("Unknown conversation.");
  const current = await readDismissed(db);
  current[key] = Math.max(current[key] ?? 0, askedAtMs);
  // Marks for questions older than the look-back are no longer needed.
  for (const [phoneKey, at] of Object.entries(current)) if (at < nowMs - LOOK_BACK_MS - DAY) delete current[phoneKey];
  const value = JSON.stringify(current);
  const existing = await db.select({ id: appSettings.id }).from(appSettings).where(eq(appSettings.key, DISMISSED_SETTING)).limit(1);
  if (existing.length) await db.update(appSettings).set({ value }).where(eq(appSettings.key, DISMISSED_SETTING));
  else await db.insert(appSettings).values({ key: DISMISSED_SETTING, value, label: "Waiting on reply: dismissed (internal)",
    description: "Conversations marked Done / Not needed in the Waiting on reply list. Not edited by hand.", fieldType: "text" } as any);
}

/** Maya's 9 AM line, or null when nobody is waiting. */
export function morningLine(rows: WaitingRow[]): string | null {
  if (!rows.length) return null;
  const oldest = Math.max(...rows.map(row => row.waitedMs));
  const days = Math.floor(oldest / DAY);
  const age = days >= 1 ? `${days} day${days === 1 ? "" : "s"}` : `${Math.max(1, Math.floor(oldest / HOUR))} hour${Math.floor(oldest / HOUR) === 1 ? "" : "s"}`;
  const who = rows.length === 1 ? "1 customer hasn't" : `${rows.length} customers haven't`;
  return `${who} answered us. Oldest: ${age}.`;
}

/**
 * The 9 AM line: Maya posts one message on the MIB Command board when anyone is waiting (nothing when nobody is). Once a
 * day: the message carries the day's key, which the chat table keeps unique, so a restart or a second server can't post
 * it twice. Sends no texts.
 */
export async function postWaitingOnReplyMorningLine(db: Db, nowMs: number, broadcast: (event: string, data: Record<string, unknown>) => void):
  Promise<{ posted: boolean; count: number }> {
  const rows = await listWaitingOnReply(db, nowMs);
  const body = morningLine(rows);
  if (!body) return { posted: false, count: 0 };
  const wall = easternWallTime(nowMs);
  const day = `${wall.year}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
  try {
    await db.insert(opsChatMessages).values({
      channel: "command", authorName: "LeadFlow", authorRole: "agent", body,
      activeDedupKey: `waiting-on-reply:${day}`,
      metadata: JSON.stringify({ waitingOnReply: { count: rows.length, oldestMs: Math.max(...rows.map(row => row.waitedMs)), at: nowMs } }),
    });
  } catch {
    // Today's line is already there.
    return { posted: false, count: rows.length };
  }
  broadcast("new_message", { channel: "command" });
  return { posted: true, count: rows.length };
}
