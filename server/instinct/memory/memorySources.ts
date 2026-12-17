/**
 * Instinct Memory — where the reader looks (owner-approved Step 2, 2026-12-17). READ-ONLY queries over what LeadFlow
 * already saves: texts (conversation_sessions), Madison calls (voice_calls), outbound AI calls (call_log), confirmation
 * calls (confirmation_calls), staff Quo calls (openphone_call_recordings) and booking notes / booking changes
 * (ops_chat_messages). Emails are not read (their bodies are not stored).
 */
import { createHash } from "crypto";
import { sql } from "drizzle-orm";
import { conversationEntries, type AuthorType } from "../../aiImprovementReview";
import { subjectPhone, type SaidBy, type SourceItem, type Subject } from "./memoryRules";
import { num, rowsOf, type Executor } from "./memoryStore";

/** Late call transcripts: anything that arrived up to this long before the last read point is checked again. */
export const LATE_ARRIVAL_MS = 6 * 60 * 60 * 1000;
export const MAX_CANDIDATES = 300;

const last10 = (key: string) => key.replace(/\D/g, "").slice(-10);
export const phoneVariants = (subjectKey: string) => { const d = last10(subjectKey); return [`+1${d}`, d, `1${d}`]; };
const inList = (values: Array<string | number>) => sql.join(values.map(v => sql`${v}`), sql`, `);
const secs = (ms: number) => Math.floor(ms / 1000);
const sha10 = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 10);

export interface Candidate { subjectKey: string; lastMs: number }

/** Everyone with something new since `sinceMs`, oldest activity first. */
export async function discoverSubjects(db: Executor, sinceMs: number, limit = MAX_CANDIDATES): Promise<Candidate[]> {
  const latest = new Map<string, number>();
  const add = (phone: unknown, at: unknown) => {
    const key = subjectPhone(phone); const ms = num(at);
    if (!key || ms === null) return;
    latest.set(key, Math.max(latest.get(key) ?? 0, ms));
  };
  for (const row of rowsOf(await db.execute(sql`SELECT leadPhone AS phone, UNIX_TIMESTAMP(updatedAt) * 1000 AS at FROM conversation_sessions
    WHERE updatedAt >= FROM_UNIXTIME(${secs(sinceMs)})`))) add(row.phone, row.at);
  for (const row of rowsOf(await db.execute(sql`SELECT callerPhone AS phone, UNIX_TIMESTAMP(createdAt) * 1000 AS at FROM voice_calls
    WHERE createdAt >= FROM_UNIXTIME(${secs(sinceMs)})`))) add(row.phone, row.at);
  for (const row of rowsOf(await db.execute(sql`SELECT calledPhone AS phone, completedAt AS at FROM call_log WHERE completedAt >= ${sinceMs}`))) add(row.phone, row.at);
  for (const row of rowsOf(await db.execute(sql`SELECT calledPhone AS phone, completedAt AS at FROM confirmation_calls WHERE completedAt >= ${sinceMs}`))) add(row.phone, row.at);
  for (const row of rowsOf(await db.execute(sql`SELECT callerPhone AS phone, UNIX_TIMESTAMP(createdAt) * 1000 AS at FROM openphone_call_recordings
    WHERE createdAt >= FROM_UNIXTIME(${secs(sinceMs)})`))) add(row.phone, row.at);
  const notes = rowsOf(await db.execute(sql`SELECT metadata, lastActivityAt AS at FROM ops_chat_messages
    WHERE channel IN ('booking_notes', 'booking_activity') AND lastActivityAt >= ${sinceMs} LIMIT 2000`));
  const byBooking = new Map<number, number>();
  for (const row of notes) {
    try {
      const meta = JSON.parse(String(row.metadata ?? "null"));
      const id = num(meta?.bookingId); const at = num(row.at);
      if (id !== null && at !== null) byBooking.set(id, Math.max(byBooking.get(id) ?? 0, at));
    } catch { /* unreadable record: skipped */ }
  }
  if (byBooking.size) {
    const ids = Array.from(byBooking.keys());
    for (let i = 0; i < ids.length; i += 500) {
      for (const row of rowsOf(await db.execute(sql`SELECT id, customerPhone FROM bookings WHERE id IN (${inList(ids.slice(i, i + 500))})`))) {
        add(row.customerPhone, byBooking.get(Number(row.id)));
      }
    }
  }
  return Array.from(latest, ([subjectKey, lastMs]) => ({ subjectKey, lastMs })).sort((a, b) => a.lastMs - b.lastMs || a.subjectKey.localeCompare(b.subjectKey)).slice(0, limit);
}

/** Who wrote a saved text, in memory terms. Unknown on our side is usually an automatic text. */
export function saidByOf(author: AuthorType, subjectKind: Subject["kind"]): SaidBy {
  switch (author) {
    case "customer": return subjectKind === "cleaner" ? "cleaner" : "customer";
    case "instinct": return "instinct";
    case "leadflow_ai": case "other_ai": return "other_ai";
    case "staff": case "internal_note": return "staff";
    default: return "unknown";
  }
}

/** A Quo call transcript is saved as [{identifier, content}]; shown as "Customer:" / "Our side:" lines. */
export function quoTranscriptText(raw: unknown, subjectKey: string): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return raw;
    return parsed.map((part: any) => {
      const who = typeof part?.identifier === "string" && last10(part.identifier) === last10(subjectKey) ? "Customer" : "Our side";
      return `${who}: ${String(part?.content ?? "").trim()}`;
    }).filter(line => !/:\s*$/.test(line)).join("\n");
  } catch { return raw; }
}

const change = (c: any) => `${String(c?.label ?? c?.field ?? "detail")}: ${c?.before === undefined || c?.before === null || c?.before === "" ? "(none)" : String(c.before)} → ${c?.after === undefined || c?.after === null || c?.after === "" ? "(none)" : String(c.after)}`;
/** Booking notes and booking changes as plain sentences. */
export function bookingRecordText(channel: string, meta: any): string | null {
  if (!meta || typeof meta !== "object") return null;
  if (channel === "booking_notes") {
    const kind = String(meta.kind ?? "note");
    const what = kind === "general_instructions" ? "Standing instructions for every visit" : kind === "appointment_instructions" ? `Instructions for the visit on ${meta.jobDate ?? "?"}`
      : kind === "office_note" ? "Office note" : kind === "note_edit" ? "Note edited" : kind === "note_delete" ? "Note deleted" : "Note";
    const text = typeof meta.text === "string" ? meta.text.trim() : "";
    const before = typeof meta.previousText === "string" && meta.previousText.trim() ? ` (was: ${meta.previousText.trim()})` : "";
    return text || before ? `${what} on booking #${meta.bookingId}: ${text || "(removed)"}${before}` : null;
  }
  const changes = Array.isArray(meta.changes) ? meta.changes.map(change) : [];
  const visits = meta.visits && typeof meta.visits === "object"
    ? ["moved", "added", "removed"].flatMap(k => Array.isArray(meta.visits[k]) && meta.visits[k].length ? [`${meta.visits[k].length} visit(s) ${k}`] : []) : [];
  if (!changes.length && !visits.length) return null;
  const scope = meta.scope ? ` (${String(meta.scope)}${meta.appointment ? `, visit ${typeof meta.appointment === "string" ? meta.appointment : meta.appointment?.date ?? ""}` : ""})` : "";
  return `Booking #${meta.bookingId} changed${scope} by ${meta.actor?.type === "customer" ? "the customer" : String(meta.actor?.name ?? "staff")}: ${[...changes, ...visits].join("; ")}`;
}

export interface SubjectItems { subject: Subject; texts: SourceItem[]; others: SourceItem[] }

/**
 * Everything saved for one person: all their texts (they are cheap and give context) and their calls, notes and booking
 * changes since `othersSinceMs`.
 */
export async function loadSubjectItems(db: Executor, subjectKey: string, othersSinceMs: number): Promise<SubjectItems> {
  const variants = phoneVariants(subjectKey);
  const sessions = rowsOf(await db.execute(sql`SELECT id, leadName, leadSource, messageHistory FROM conversation_sessions
    WHERE leadPhone IN (${inList(variants)}) ORDER BY id`));
  const kind: Subject["kind"] = sessions.some(s => s.leadSource === "cs-inbound-cleaner") ? "cleaner" : "customer";
  const name = [...sessions].reverse().map(s => typeof s.leadName === "string" ? s.leadName.trim() : "").find(Boolean) || null;
  const subject: Subject = { kind, key: subjectKey, name };

  const texts: SourceItem[] = conversationEntries(sessions.map(s => ({ id: Number(s.id), messageHistory: s.messageHistory })))
    .filter(entry => entry.text.trim())
    .map(entry => ({
      ref: `sms:${entry.providerRef ?? `h-${sha10(`${entry.sessionId}|${entry.atMs}|${entry.author}|${entry.text}`)}`}`,
      atMs: entry.atMs, who: saidByOf(entry.author, kind), whoName: entry.author === "customer" ? null : entry.authorName,
      channel: entry.author === "internal_note" ? "note" as const : "sms" as const, text: entry.text.trim(),
    }));

  const others: SourceItem[] = [];
  const call = (ref: string, atMs: unknown, title: string, text: unknown) => {
    const at = num(atMs); const body = typeof text === "string" ? text.trim() : "";
    if (at !== null && body) others.push({ ref, atMs: at, who: "unknown", whoName: null, channel: "call", text: `${title}\n${body}` });
  };
  for (const row of rowsOf(await db.execute(sql`SELECT id, UNIX_TIMESTAMP(createdAt) * 1000 AS at, transcript, summary FROM voice_calls
    WHERE callerPhone IN (${inList(variants)}) AND createdAt >= FROM_UNIXTIME(${secs(othersSinceMs)})`))) {
    call(`call:voice:${row.id}`, row.at, "Phone call answered by Madison (our phone AI):", row.transcript || row.summary);
  }
  for (const row of rowsOf(await db.execute(sql`SELECT id, completedAt AS at, transcript, transcriptEnglish FROM call_log
    WHERE calledPhone IN (${inList(variants)}) AND completedAt >= ${othersSinceMs}`))) {
    call(`call:ai-out:${row.id}`, row.at, "Phone call made by our AI caller:", row.transcriptEnglish || row.transcript);
  }
  for (const row of rowsOf(await db.execute(sql`SELECT id, completedAt AS at, transcript FROM confirmation_calls
    WHERE calledPhone IN (${inList(variants)}) AND completedAt >= ${othersSinceMs}`))) {
    call(`call:confirm:${row.id}`, row.at, "Appointment confirmation call made by our AI caller:", row.transcript);
  }
  for (const row of rowsOf(await db.execute(sql`SELECT id, direction, UNIX_TIMESTAMP(createdAt) * 1000 AS at, transcript FROM openphone_call_recordings
    WHERE callerPhone IN (${inList(variants)}) AND createdAt >= FROM_UNIXTIME(${secs(othersSinceMs)})`))) {
    call(`call:quo:${row.id}`, row.at, `Phone call with our office staff (${row.direction === "outgoing" ? "we called" : "they called"}):`, quoTranscriptText(row.transcript, subjectKey));
  }

  const bookingIds = rowsOf(await db.execute(sql`SELECT id FROM bookings WHERE customerPhone IN (${inList(variants)}) ORDER BY id DESC LIMIT 30`)).map(row => Number(row.id));
  if (bookingIds.length) {
    const patterns = sql.join(bookingIds.map(id => sql`metadata LIKE ${`%"bookingId":${id},%`}`), sql` OR `);
    for (const row of rowsOf(await db.execute(sql`SELECT id, channel, metadata, authorName, lastActivityAt AS at FROM ops_chat_messages
      WHERE channel IN ('booking_notes', 'booking_activity') AND lastActivityAt >= ${othersSinceMs} AND (${patterns}) ORDER BY id LIMIT 300`))) {
      let meta: any = null;
      try { meta = JSON.parse(String(row.metadata ?? "null")); } catch { meta = null; }
      if (!meta || !bookingIds.includes(Number(meta.bookingId))) continue;
      const text = bookingRecordText(String(row.channel), meta); const at = num(row.at);
      if (!text || at === null) continue;
      const byCustomer = row.channel === "booking_activity" && meta.actor?.type === "customer";
      others.push({ ref: `${row.channel === "booking_notes" ? "note" : "change"}:${row.id}`, atMs: at, who: byCustomer ? (kind === "cleaner" ? "cleaner" : "customer") : "staff",
        whoName: byCustomer ? null : (typeof row.authorName === "string" ? row.authorName : null), channel: row.channel === "booking_notes" ? "note" : "booking_change", text });
    }
  }
  others.sort((a, b) => a.atMs - b.atMs);
  return { subject, texts, others };
}

export const MAX_ITEMS_PER_CALL = 40;
export const MAX_CHARS_PER_CALL = 40_000;
const CONTEXT_ITEMS = 8;
const LATER_ITEMS = 10;

export interface ReadPoint { upToMs: number; seenRefs: Record<string, number> }
export interface Chunk { fresh: SourceItem[]; context: SourceItem[]; later: SourceItem[]; hasMore: boolean }

/** True when the item was read before. Texts: by time. Calls, notes and changes: by reference (they can arrive late). */
export function alreadyRead(item: SourceItem, point: ReadPoint): boolean {
  if (item.channel === "sms") return item.atMs <= point.upToMs;
  return item.ref in point.seenRefs || item.atMs <= point.upToMs - LATE_ARRIVAL_MS;
}

/** The oldest unread items (at most 40, and not too long), what came just before them, and a few that came after. */
export function nextChunk(items: SubjectItems, point: ReadPoint): Chunk | null {
  const all = [...items.texts, ...items.others].sort((a, b) => a.atMs - b.atMs || a.ref.localeCompare(b.ref));
  const unread = all.filter(item => !alreadyRead(item, point));
  if (!unread.length) return null;
  const fresh: SourceItem[] = [];
  let chars = 0;
  for (const item of unread) {
    const size = Math.min(item.text.length, 12_000);
    if (fresh.length && (fresh.length >= MAX_ITEMS_PER_CALL || chars + size > MAX_CHARS_PER_CALL)
      && item.atMs !== fresh[fresh.length - 1].atMs) break;
    fresh.push(item); chars += size;
  }
  const firstAt = fresh[0].atMs;
  const freshRefs = new Set(fresh.map(item => item.ref));
  const context = all.filter(item => !freshRefs.has(item.ref) && item.atMs <= firstAt && alreadyRead(item, point)).slice(-CONTEXT_ITEMS);
  const rest = unread.filter(item => !freshRefs.has(item.ref));
  return { fresh, context, later: rest.slice(0, LATER_ITEMS), hasMore: rest.length > 0 };
}

/** The read point after a chunk was read. */
export function advance(point: ReadPoint, fresh: SourceItem[]): ReadPoint {
  const upToMs = Math.max(point.upToMs, ...fresh.map(item => item.atMs));
  const seenRefs = { ...point.seenRefs };
  for (const item of fresh) if (item.channel !== "sms") seenRefs[item.ref] = item.atMs;
  const keepFrom = upToMs - LATE_ARRIVAL_MS - 60 * 60 * 1000;
  return { upToMs, seenRefs: Object.fromEntries(Object.entries(seenRefs).filter(([, at]) => at >= keepFrom)) };
}
