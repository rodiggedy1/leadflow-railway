/**
 * Group texts (owner-approved 2026-12-23, "Approve all of it"): when someone asks an AI teammate to text many people at
 * once ("text all teams working today"), the AI saves one group text (a card on the board). Since 2026-12-28 (owner:
 * "shouldn't have to ask for a group text") the one a person asked for starts sending as soon as the teammate's reply is
 * posted, as if that person pressed Send; one a teammate made on their own waits for Send. Either way this job sends it,
 * so an AI call failing never stops, repeats or half-does it.
 *
 * Why nobody gets it twice, even with 250 people, a restart or two clicks on Send:
 *   - one row per person, and the database refuses a second row for the same phone in the same group text;
 *   - Send only works once (draft -> sending, one conditional update), so a double click or two browsers start it once;
 *   - each person is claimed (waiting -> sending) before their text goes out, so two senders never send the same one;
 *   - a person left "sending" by a restart becomes "unsure" and is never sent again on its own: the Retry button decides.
 * Pacing: one text a second, through the same sender and Quo gate as every other text (Quo's "too many" answers wait and
 * retry there), so customer texts are never held up. Replies are read from each person's existing text conversation.
 * Tables (0092/0093) are only read and written here. Invented names in tests only.
 */
import { sql } from "drizzle-orm";
import { samePhone10 } from "./leads/phone10";

type Db = any;

export const GROUP_TEXT_MAX_PEOPLE = 300;
export const GROUP_TEXT_GAP_MS = 1_000;
/** A sending job that hasn't moved on for this long has stopped (the server restarted): the minute check takes over. */
export const GROUP_TEXT_STALE_MS = 90_000;
/** How long after sending the replies are still collected, the summary posted and the Remind button offered. */
export const GROUP_TEXT_FOLLOW_MS = 2 * 24 * 60 * 60 * 1000;
export const GROUP_TEXT_UNSURE_NOTE = "Delivery uncertain: this text may or may not have arrived (Quo didn't give a clear answer, or the server restarted while it was going out). It won't be sent again unless someone retries this person and confirms.";
/** A send interrupted for longer than this (a rollback, a long outage) waits for staff to press Resume instead of carrying on by itself. */
export const GROUP_TEXT_RESUME_LIMIT_MS = 15 * 60 * 1000;

export type GroupTextStatus = "draft" | "sending" | "paused" | "sent" | "stopped" | "cancelled";
export type RecipientStatus = "waiting" | "sending" | "sent" | "failed" | "unsure" | "skipped";
export type ReplyKind = "yes" | "no" | "other";
export type SendResult = { ok: true; messageId: string | null } | { ok: false; error: string; unsure?: boolean };
export type GroupTextSender = (phone: string, body: string, name: string, group: GroupTextRow) => Promise<SendResult>;

export type GroupTextRow = {
  id: number; channel: string; requestMessageId: number | null; cardMessageId: number | null; agent: string; requestedBy: string | null;
  title: string; textEn: string; textEs: string | null; notReachable: string[]; status: GroupTextStatus; sentBy: string | null;
  createdAtMs: number; sendStartedAtMs: number | null; heartbeatAtMs: number | null; finishedAtMs: number | null; summaryPostedAtMs: number | null;
};
export type RecipientRow = {
  id: number; groupTextId: number; phone: string; name: string; language: string; included: boolean; note: string | null;
  status: RecipientStatus; body: string | null; claimedAtMs: number | null; sentAtMs: number | null; quoMessageId: string | null; error: string | null;
  reminderStatus: RecipientStatus | null; reminderClaimedAtMs: number | null; reminderSentAtMs: number | null; reminderError: string | null;
};
/** sentAtMs: already texted one by one in the same AI turn (owner-approved 2026-12-23): on the card as sent, never texted
 * again by the card (not ticked, no reminder), and their answer still shows. */
export type DraftPerson = { phone: string; name: string; language?: string | null; note?: string | null; included?: boolean; sentAtMs?: number | null };
export type GroupTextDeps = {
  send: GroupTextSender;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  gapMs?: number;
  /** A screen refresh for the board the card is on. */
  changed?: (group: Pick<GroupTextRow, "id" | "channel">) => void;
  /** Posts the teammate's line under the card once everyone has answered. */
  postSummary?: (group: GroupTextRow, body: string) => Promise<void>;
};

const rowsOf = (result: unknown): any[] => (Array.isArray(result) && Array.isArray((result as any)[0]) ? (result as any)[0] : Array.isArray(result) ? result as any[] : (result as any)?.rows ?? []);
const affected = (result: unknown): number => Number((result as any)?.affectedRows ?? (Array.isArray(result) ? (result as any)[0]?.affectedRows : 0) ?? 0);
const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const now = (deps?: Pick<GroupTextDeps, "nowMs">) => (deps?.nowMs ?? Date.now)();
const pause = (deps: Pick<GroupTextDeps, "sleep">, ms: number) => (deps.sleep ?? ((wait: number) => new Promise<void>((resolve) => setTimeout(resolve, wait))))(ms);
const STATUSES: RecipientStatus[] = ["waiting", "sending", "sent", "failed", "unsure", "skipped"];

function groupOf(row: any): GroupTextRow {
  let notReachable: string[] = [];
  try { const parsed = JSON.parse(row.notReachable ?? "[]"); if (Array.isArray(parsed)) notReachable = parsed.filter((x) => typeof x === "string"); } catch { /* none */ }
  return { id: Number(row.id), channel: String(row.channel), requestMessageId: num(row.requestMessageId), cardMessageId: num(row.cardMessageId),
    agent: String(row.agent), requestedBy: row.requestedBy ?? null, title: String(row.title), textEn: String(row.textEn), textEs: row.textEs ?? null,
    notReachable, status: row.status as GroupTextStatus, sentBy: row.sentBy ?? null, createdAtMs: Number(row.createdAtMs),
    sendStartedAtMs: num(row.sendStartedAtMs), heartbeatAtMs: num(row.heartbeatAtMs), finishedAtMs: num(row.finishedAtMs), summaryPostedAtMs: num(row.summaryPostedAtMs) };
}
function recipientOf(row: any): RecipientRow {
  return { id: Number(row.id), groupTextId: Number(row.groupTextId), phone: String(row.phone), name: String(row.name), language: String(row.language || "en"),
    included: Number(row.included) === 1, note: row.note ?? null, status: row.status as RecipientStatus, body: row.body ?? null,
    claimedAtMs: num(row.claimedAtMs), sentAtMs: num(row.sentAtMs), quoMessageId: row.quoMessageId ?? null, error: row.error ?? null,
    reminderStatus: (row.reminderStatus ?? null) as RecipientStatus | null, reminderClaimedAtMs: num(row.reminderClaimedAtMs),
    reminderSentAtMs: num(row.reminderSentAtMs), reminderError: row.reminderError ?? null };
}

/** "Team Alba" -> "Alba": what {name} becomes in the text. */
export function firstNameFor(name: string): string {
  const clean = name.replace(/^\s*team\s+/i, "").trim();
  return clean.split(/\s+/)[0] || clean || name;
}
/** The first "$215" in a person's note: what {price} becomes (Money Desk cohorts put "Quoted $215" there). */
export function priceInNote(note: string | null | undefined): string | null {
  return note?.match(/\$\s?\d[\d,]*(?:\.\d{2})?/)?.[0]?.replace(/\s/g, "") ?? null;
}
/** The text one person gets: Spanish when they speak Spanish and there is a Spanish text, with {name} filled in, and
 * {price} from the person's note (owner-approved 2026-12-28, Money Desk cohorts). */
export function textFor(group: Pick<GroupTextRow, "textEn" | "textEs">, person: Pick<RecipientRow, "name" | "language"> & { note?: string | null }): string {
  const base = person.language?.toLowerCase().startsWith("es") && group.textEs?.trim() ? group.textEs : group.textEn;
  return base.replace(/\{\s*name\s*\}/gi, firstNameFor(person.name)).replace(/\{\s*price\s*\}/gi, () => priceInNote(person.note) ?? "").trim();
}

/** A reply, as Yes, No or Other (the card's filters). Anything not clearly yes or no is Other, for a person to read. */
export function classifyReply(text: string): ReplyKind {
  const t = text.trim().toLowerCase().replace(/[’']/g, "'");
  if (!t) return "other";
  if (/^(👎|❌|🚫)/.test(t)) return "no";
  if (/^(👍|✅|👌|🙌|💯)/.test(t)) return "yes";
  if (/^(no|nope|nah|not|can't|cannot|can not|won't|unable|i'm off|im off|off|sick|no puedo|no estoy|no voy|no podemos)(?![a-z0-9])/.test(t)) return "no";
  if (/^(y|ya|yes+|yeah|yea|yep|yup|ok|okay|k|kk|sure|confirm|confirmed|correct|of course|absolutely|definitely|will do|got it|on it|si|sí|claro|listo|lista|perfecto|vale|i'm in|im in|we're in|i'm working|im working|we're working|working|available|i'm available|we're available|ready)(?![a-z0-9])/.test(t)) return "yes";
  return "other";
}

/** Creates the draft: one group text and one row per person (the same phone only once). Nothing is sent. */
export async function createGroupTextDraft(db: Db, input: { channel: string; agent: string; requestedBy?: string | null; requestMessageId?: number | null;
  title: string; textEn: string; textEs?: string | null; people: DraftPerson[]; notReachable?: string[] }, deps: Pick<GroupTextDeps, "nowMs"> = {}): Promise<{ id: number; people: number }> {
  const seen = new Set<string>();
  const people = input.people.filter((person) => { const key = person.phone.replace(/\D/g, "").slice(-10); if (!key || seen.has(key)) return false; seen.add(key); return true; });
  if (!people.length) throw new Error("A group text needs at least one person with a phone.");
  if (people.length > GROUP_TEXT_MAX_PEOPLE) throw new Error(`A group text can go to ${GROUP_TEXT_MAX_PEOPLE} people at most.`);
  const at = now(deps);
  const created = await db.execute(sql`INSERT INTO group_texts (channel, requestMessageId, agent, requestedBy, title, textEn, textEs, notReachable, status, createdAtMs)
    VALUES (${input.channel}, ${input.requestMessageId ?? null}, ${input.agent}, ${input.requestedBy ?? null}, ${input.title.slice(0, 255)}, ${input.textEn},
      ${input.textEs?.trim() ? input.textEs : null}, ${JSON.stringify(input.notReachable ?? [])}, 'draft', ${at})`);
  const id = Number((created as any)?.insertId ?? (Array.isArray(created) ? (created as any)[0]?.insertId : 0));
  if (!id) throw new Error("The group text could not be saved.");
  for (let start = 0; start < people.length; start += 100) {
    const chunk = people.slice(start, start + 100);
    const values = sql.join(chunk.map((person) => {
      const already = typeof person.sentAtMs === "number" && person.sentAtMs > 0 ? person.sentAtMs : null;
      return sql`(${id}, ${person.phone}, ${person.name.slice(0, 255)}, ${(person.language || "en").slice(0, 8)},
      ${already || person.included === false ? 0 : 1}, ${person.note ? person.note.slice(0, 255) : null}, ${already ? "sent" : "waiting"}, ${already})`;
    }), sql`, `);
    await db.execute(sql`INSERT IGNORE INTO group_text_recipients (groupTextId, phone, name, language, included, note, status, sentAtMs) VALUES ${values}`);
  }
  return { id, people: people.length };
}

export async function setCardMessage(db: Db, id: number, cardMessageId: number): Promise<void> {
  await db.execute(sql`UPDATE group_texts SET cardMessageId = ${cardMessageId} WHERE id = ${id}`);
}

export async function loadGroupText(db: Db, id: number): Promise<GroupTextRow | null> {
  const [row] = rowsOf(await db.execute(sql`SELECT * FROM group_texts WHERE id = ${id} LIMIT 1`));
  return row ? groupOf(row) : null;
}
export async function loadRecipients(db: Db, id: number): Promise<RecipientRow[]> {
  return rowsOf(await db.execute(sql`SELECT * FROM group_text_recipients WHERE groupTextId = ${id} ORDER BY id`)).map(recipientOf);
}

// ── The sending job ────────────────────────────────────────────────────────────────────────────────────────────────
const running = new Map<string, Promise<void>>();
/** Tests only: waits for every job this process started. */
export async function groupTextJobsIdle(): Promise<void> { while (running.size) await Promise.all(Array.from(running.values())); }
/** Tests only: a server restart (this process forgets the jobs it was running; their sends never finish). */
export function forgetGroupTextJobsForTest(): void { running.clear(); }

type Phase = "first" | "reminder";
const PHASE = {
  first: { status: "status", claimed: "claimedAtMs", sentAt: "sentAtMs", error: "error" },
  reminder: { status: "reminderStatus", claimed: "reminderClaimedAtMs", sentAt: "reminderSentAtMs", error: "reminderError" },
} as const;

/** Starts the job for this group text in this process unless it is already running here. */
export function startGroupTextJob(db: Db, id: number, phase: Phase, deps: GroupTextDeps): Promise<void> {
  const key = `${id}:${phase}`;
  const existing = running.get(key);
  if (existing) return existing;
  const job = runJob(db, id, phase, deps).catch((error) => {
    console.error(`[Group text] ${id} ${phase} stopped:`, error instanceof Error ? error.message : error);
  }).finally(() => { running.delete(key); });
  running.set(key, job);
  return job;
}

async function runJob(db: Db, id: number, phase: Phase, deps: GroupTextDeps): Promise<void> {
  const col = PHASE[phase];
  const gap = deps.gapMs ?? GROUP_TEXT_GAP_MS;
  let lastSendAt = 0;
  for (;;) {
    const wait = lastSendAt + gap - now(deps);
    if (lastSendAt && wait > 0) await pause(deps, wait);
    const group = await loadGroupText(db, id);
    if (!group) return;
    if (phase === "first" ? group.status !== "sending" : group.status !== "sent") return;
    await db.execute(sql`UPDATE group_texts SET heartbeatAtMs = ${now(deps)} WHERE id = ${id}`);
    const [next] = rowsOf(await db.execute(sql`SELECT * FROM group_text_recipients WHERE groupTextId = ${id} AND included = 1
      AND ${sql.raw(col.status)} = 'waiting' ORDER BY id LIMIT 1`)).map(recipientOf);
    if (!next) {
      if (phase === "first") {
        // Finished only if nobody is waiting (a Retry pressed this very moment keeps it going).
        const finished = await db.execute(sql`UPDATE group_texts SET status = 'sent', finishedAtMs = ${now(deps)}
          WHERE id = ${id} AND status = 'sending' AND NOT EXISTS (SELECT 1 FROM group_text_recipients
            WHERE groupTextId = ${id} AND included = 1 AND status = 'waiting')`);
        if (affected(finished)) deps.changed?.(group);
        else continue;
      }
      return;
    }
    const body = phase === "first" ? textFor(group, next) : (next.body ?? textFor(group, next));
    const claimAt = now(deps);
    const claim = phase === "first"
      ? await db.execute(sql`UPDATE group_text_recipients SET status = 'sending', claimedAtMs = ${claimAt}, body = ${body}, error = NULL
          WHERE id = ${next.id} AND status = 'waiting'`)
      : await db.execute(sql`UPDATE group_text_recipients SET reminderStatus = 'sending', reminderClaimedAtMs = ${claimAt}, reminderError = NULL
          WHERE id = ${next.id} AND reminderStatus = 'waiting'`);
    if (affected(claim) !== 1) continue;
    lastSendAt = claimAt;
    let result: SendResult;
    try {
      result = await deps.send(next.phone, body, next.name, group);
    } catch (error) {
      result = { ok: false, unsure: true, error: error instanceof Error ? error.message : String(error) };
    }
    const doneAt = now(deps);
    if (result.ok) {
      // A text that went out is recorded as sent, even if the minute check meanwhile marked it unsure.
      await db.execute(sql`UPDATE group_text_recipients SET ${sql.raw(col.status)} = 'sent', ${sql.raw(col.sentAt)} = ${doneAt},
        ${phase === "first" ? sql`quoMessageId = ${result.messageId}, ` : sql``}${sql.raw(col.error)} = NULL
        WHERE id = ${next.id} AND ${sql.raw(col.status)} IN ('sending', 'unsure')`);
    } else {
      const status = result.unsure ? "unsure" : "failed";
      await db.execute(sql`UPDATE group_text_recipients SET ${sql.raw(col.status)} = ${status}, ${sql.raw(col.error)} = ${result.error.slice(0, 500)}
        WHERE id = ${next.id} AND ${sql.raw(col.status)} = 'sending'`);
    }
    deps.changed?.(group);
  }
}

// ── What the card's buttons do ─────────────────────────────────────────────────────────────────────────────────────
export type ActionResult = { ok: true } | { ok: false; reason: string };

/** Send: only a draft, and only once (a second click or a second browser gets "already sending"). */
export async function sendGroupText(db: Db, id: number, by: string, deps: GroupTextDeps): Promise<ActionResult> {
  const [{ included }] = rowsOf(await db.execute(sql`SELECT COUNT(*) AS included FROM group_text_recipients WHERE groupTextId = ${id} AND included = 1`));
  if (!Number(included)) return { ok: false, reason: "Nobody is ticked to get this text." };
  const at = now(deps);
  const started = await db.execute(sql`UPDATE group_texts SET status = 'sending', sentBy = ${by.slice(0, 255)}, sendStartedAtMs = ${at}, heartbeatAtMs = ${at}
    WHERE id = ${id} AND status = 'draft'`);
  if (affected(started) !== 1) {
    const group = await loadGroupText(db, id);
    return { ok: false, reason: !group ? "This group text doesn't exist." : group.status === "cancelled" ? "This group text was cancelled."
      : `This group text was already sent${group.sentBy ? ` by ${group.sentBy}` : ""}.` };
  }
  // Unticked people are never sent to.
  await db.execute(sql`UPDATE group_text_recipients SET status = 'skipped' WHERE groupTextId = ${id} AND included = 0 AND status = 'waiting'`);
  const group = await loadGroupText(db, id);
  if (group) deps.changed?.(group);
  void startGroupTextJob(db, id, "first", deps);
  return { ok: true };
}

/** Stop: nobody else gets it (the text going out this second still finishes). Reminders still waiting stop too. */
export async function stopGroupText(db: Db, id: number, deps: Pick<GroupTextDeps, "changed"> = {}): Promise<ActionResult> {
  const stopped = await db.execute(sql`UPDATE group_texts SET status = 'stopped' WHERE id = ${id} AND status IN ('sending', 'paused', 'sent')`);
  if (affected(stopped) !== 1) return { ok: false, reason: "This group text isn't sending." };
  await db.execute(sql`UPDATE group_text_recipients SET status = 'skipped' WHERE groupTextId = ${id} AND status = 'waiting'`);
  await db.execute(sql`UPDATE group_text_recipients SET reminderStatus = 'skipped' WHERE groupTextId = ${id} AND reminderStatus = 'waiting'`);
  const group = await loadGroupText(db, id);
  if (group) deps.changed?.(group);
  return { ok: true };
}

/** Cancel a draft (nothing was sent). */
export async function cancelGroupText(db: Db, id: number, deps: Pick<GroupTextDeps, "changed"> = {}): Promise<ActionResult> {
  const cancelled = await db.execute(sql`UPDATE group_texts SET status = 'cancelled' WHERE id = ${id} AND status = 'draft'`);
  if (affected(cancelled) !== 1) return { ok: false, reason: "Only a draft can be cancelled." };
  const group = await loadGroupText(db, id);
  if (group) deps.changed?.(group);
  return { ok: true };
}

/**
 * Retry: the people whose text was not sent get it again. Bulk Retry never includes "Delivery uncertain" people; one of
 * them is retried only when named one by one AND the person pressing confirmed the warning that the first text may
 * already have arrived (confirmUncertain).
 */
export async function retryGroupText(db: Db, id: number, deps: GroupTextDeps, recipientIds?: number[], options: { confirmUncertain?: boolean } = {}): Promise<ActionResult & { retried?: number }> {
  const group = await loadGroupText(db, id);
  if (!group || !["sending", "sent", "stopped"].includes(group.status)) {
    return { ok: false, reason: group?.status === "paused" ? "This group text was interrupted. Press Resume or Stop first." : "This group text hasn't been sent." };
  }
  const picked = recipientIds?.filter((value) => Number.isInteger(value) && value > 0) ?? [];
  if (picked.length && !options.confirmUncertain) {
    const uncertain = rowsOf(await db.execute(sql`SELECT id FROM group_text_recipients WHERE groupTextId = ${id} AND status = 'unsure'
      AND id IN (${sql.join(picked.map((value) => sql`${value}`), sql`, `)})`));
    if (uncertain.length) return { ok: false, reason: "Delivery is uncertain for this person: the first text may already have arrived. Confirm to send it again." };
  }
  const reset = picked.length
    ? await db.execute(sql`UPDATE group_text_recipients SET status = 'waiting', error = NULL WHERE groupTextId = ${id}
        AND status IN ${options.confirmUncertain ? sql`('failed', 'unsure')` : sql`('failed')`} AND id IN (${sql.join(picked.map((value) => sql`${value}`), sql`, `)})`)
    : await db.execute(sql`UPDATE group_text_recipients SET status = 'waiting', error = NULL WHERE groupTextId = ${id} AND status = 'failed'`);
  const retried = affected(reset);
  if (!retried) return { ok: false, reason: "Nobody to retry." };
  await db.execute(sql`UPDATE group_texts SET status = 'sending', finishedAtMs = NULL, heartbeatAtMs = ${now(deps)} WHERE id = ${id}
    AND status IN ('sending', 'sent', 'stopped')`);
  deps.changed?.(group);
  void startGroupTextJob(db, id, "first", deps);
  return { ok: true, retried };
}

/** Resume: an interrupted send (paused by the minute check) carries on only when a person confirms it. */
export async function resumeGroupText(db: Db, id: number, by: string, deps: GroupTextDeps): Promise<ActionResult & { remaining?: number }> {
  const at = now(deps);
  const resumed = await db.execute(sql`UPDATE group_texts SET status = 'sending', heartbeatAtMs = ${at}, finishedAtMs = NULL WHERE id = ${id} AND status = 'paused'`);
  if (affected(resumed) !== 1) return { ok: false, reason: "This group text isn't paused." };
  const [row] = rowsOf(await db.execute(sql`SELECT COUNT(*) AS n FROM group_text_recipients WHERE groupTextId = ${id} AND included = 1 AND status = 'waiting'`));
  console.log(`[Group text] ${id} resumed by ${by.slice(0, 80)} (${Number(row?.n ?? 0)} waiting)`);
  const group = await loadGroupText(db, id);
  if (group) deps.changed?.(group);
  void startGroupTextJob(db, id, "first", deps);
  return { ok: true, remaining: Number(row?.n ?? 0) };
}

/** Remind: the same text again, once, only to people it reached who haven't answered. */
export async function remindGroupText(db: Db, id: number, deps: GroupTextDeps): Promise<ActionResult & { reminding?: number }> {
  const group = await loadGroupText(db, id);
  if (!group || group.status !== "sent") return { ok: false, reason: "Reminders can go out once everyone has been texted." };
  const people = await loadRecipients(db, id);
  const replies = await readReplies(db, people, deps);
  // Only people this card texted (not someone texted one by one before it, who is on the card unticked).
  const quiet = people.filter((person) => person.included && person.status === "sent" && !replies.has(person.id) && person.reminderStatus === null);
  if (!quiet.length) return { ok: false, reason: "Everyone has answered or was already reminded." };
  await db.execute(sql`UPDATE group_text_recipients SET reminderStatus = 'waiting' WHERE groupTextId = ${id} AND reminderStatus IS NULL
    AND status = 'sent' AND included = 1 AND id IN (${sql.join(quiet.map((person) => sql`${person.id}`), sql`, `)})`);
  await db.execute(sql`UPDATE group_texts SET heartbeatAtMs = ${now(deps)} WHERE id = ${id}`);
  deps.changed?.(group);
  void startGroupTextJob(db, id, "reminder", deps);
  return { ok: true, reminding: quiet.length };
}

/** While a draft: tick or untick a person, or change the words. */
export async function setIncluded(db: Db, id: number, recipientId: number, included: boolean): Promise<ActionResult> {
  const changed = await db.execute(sql`UPDATE group_text_recipients r JOIN group_texts g ON g.id = r.groupTextId SET r.included = ${included ? 1 : 0}
    WHERE r.id = ${recipientId} AND r.groupTextId = ${id} AND g.status = 'draft' AND r.status = 'waiting'`);
  return affected(changed) ? { ok: true } : { ok: false, reason: "Only a draft can be changed." };
}
export async function editGroupText(db: Db, id: number, textEn: string, textEs: string | null): Promise<ActionResult> {
  if (!textEn.trim()) return { ok: false, reason: "The text is empty." };
  if (textEn.length > 1600 || (textEs?.length ?? 0) > 1600) return { ok: false, reason: "The text is too long (1600 characters at most)." };
  const changed = await db.execute(sql`UPDATE group_texts SET textEn = ${textEn.trim()}, textEs = ${textEs?.trim() ? textEs.trim() : null} WHERE id = ${id} AND status = 'draft'`);
  return affected(changed) ? { ok: true } : { ok: false, reason: "Only a draft can be changed." };
}

// ── Replies ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Reply = { kind: ReplyKind; text: string; at: number };
const replyCache = new Map<number, { at: number; key: string; replies: Map<number, Reply> }>();
const REPLY_CACHE_MS = 10_000;
/** Tests only: forget the replies read so far. */
export function clearGroupTextReplyCache(): void { replyCache.clear(); }

/** Each texted person's first answer after their text, from their existing text conversation (read-only). */
export async function readReplies(db: Db, people: RecipientRow[], deps: Pick<GroupTextDeps, "nowMs"> = {}): Promise<Map<number, Reply>> {
  const sent = people.filter((person) => person.status === "sent" && person.sentAtMs);
  const replies = new Map<number, Reply>();
  if (!sent.length) return replies;
  const groupId = sent[0]!.groupTextId;
  // Read at most every 10 seconds per group text (the card refreshes while people answer), and again when more were texted.
  const key = String(sent.length);
  const cached = replyCache.get(groupId);
  if (cached && cached.key === key && now(deps) - cached.at < REPLY_CACHE_MS) return cached.replies;
  const phones = Array.from(new Set(sent.map((person) => person.phone)));
  const rows = rowsOf(await db.execute(sql`SELECT leadPhone, messageHistory FROM conversation_sessions
    WHERE leadPhone IN (${sql.join(phones.map((phone) => sql`${phone}`), sql`, `)}) AND ${samePhone10(phones)}`));
  const byPhone = new Map<string, Array<{ content: string; ts: number }>>();
  for (const row of rows) {
    let history: unknown;
    try { history = JSON.parse(row.messageHistory ?? "[]"); } catch { continue; }
    if (!Array.isArray(history)) continue;
    const key = String(row.leadPhone).replace(/\D/g, "").slice(-10);
    const list = byPhone.get(key) ?? [];
    for (const entry of history) {
      if (entry && entry.role === "user" && typeof entry.content === "string" && Number.isFinite(Number(entry.ts))) list.push({ content: entry.content, ts: Number(entry.ts) });
    }
    byPhone.set(key, list);
  }
  for (const person of sent) {
    const first = (byPhone.get(person.phone.replace(/\D/g, "").slice(-10)) ?? []).filter((entry) => entry.ts > person.sentAtMs!).sort((a, b) => a.ts - b.ts)[0];
    if (first) replies.set(person.id, { kind: classifyReply(first.content), text: first.content.slice(0, 500), at: first.ts });
  }
  replyCache.set(groupId, { at: now(deps), key, replies });
  return replies;
}

// ── The card ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type GroupTextView = {
  id: number; channel: string; agent: string; title: string; status: GroupTextStatus; textEn: string; textEs: string | null; sentBy: string | null;
  createdAtMs: number; sendStartedAtMs: number | null; finishedAtMs: number | null; notReachable: string[];
  counts: Record<RecipientStatus, number> & { people: number; ticked: number; yes: number; no: number; other: number; noAnswer: number; reminded: number };
  people: Array<{ id: number; name: string; language: string; included: boolean; note: string | null; status: RecipientStatus; error: string | null;
    sentAtMs: number | null; reply: Reply | null; reminder: RecipientStatus | null }>;
  canRemind: boolean;
  canResume: boolean;
};

export async function groupTextView(db: Db, id: number, deps: Pick<GroupTextDeps, "nowMs"> = {}): Promise<GroupTextView | null> {
  const group = await loadGroupText(db, id);
  if (!group) return null;
  const people = await loadRecipients(db, id);
  const replies = await readReplies(db, people, deps);
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<RecipientStatus, number>;
  let yes = 0, no = 0, other = 0, reminded = 0;
  for (const person of people) {
    counts[person.status] = (counts[person.status] ?? 0) + 1;
    const reply = replies.get(person.id);
    if (reply?.kind === "yes") yes += 1; else if (reply?.kind === "no") no += 1; else if (reply) other += 1;
    if (person.reminderStatus === "sent") reminded += 1;
  }
  const noAnswer = counts.sent - yes - no - other;
  const fresh = group.finishedAtMs !== null && now(deps) - group.finishedAtMs < GROUP_TEXT_FOLLOW_MS;
  const canRemind = group.status === "sent" && fresh && people.some((person) => person.included && person.status === "sent" && !replies.has(person.id) && person.reminderStatus === null);
  return { id: group.id, channel: group.channel, agent: group.agent, title: group.title, status: group.status, textEn: group.textEn, textEs: group.textEs,
    sentBy: group.sentBy, createdAtMs: group.createdAtMs, sendStartedAtMs: group.sendStartedAtMs, finishedAtMs: group.finishedAtMs, notReachable: group.notReachable,
    counts: { ...counts, people: people.length, ticked: people.filter((person) => person.included).length, yes, no, other, noAnswer, reminded },
    people: people.map((person) => ({ id: person.id, name: person.name, language: person.language, included: person.included, note: person.note, status: person.status,
      error: person.status === "unsure" ? GROUP_TEXT_UNSURE_NOTE : person.error, sentAtMs: person.sentAtMs, reply: replies.get(person.id) ?? null, reminder: person.reminderStatus })),
    canRemind, canResume: group.status === "paused" };
}

/** The teammate's line once everyone the text reached has answered: posted once (claimed first). */
export function summaryLine(view: Pick<GroupTextView, "title" | "counts">): string {
  const parts = [`${view.counts.yes} yes`, `${view.counts.no} no`];
  if (view.counts.other) parts.push(`${view.counts.other} other ${view.counts.other === 1 ? "answer" : "answers"} to read`);
  const missed = [view.counts.failed ? `${view.counts.failed} not sent` : "", view.counts.unsure ? `${view.counts.unsure} delivery uncertain` : ""].filter(Boolean);
  return `Everyone has answered "${view.title}": ${parts.join(", ")}.${missed.length ? ` Also ${missed.join(", ")} (see the card).` : ""}`;
}
export async function maybePostSummary(db: Db, id: number, deps: GroupTextDeps): Promise<boolean> {
  if (!deps.postSummary) return false;
  const view = await groupTextView(db, id, deps);
  if (!view || view.status !== "sent" || view.counts.sent === 0 || view.counts.noAnswer > 0) return false;
  if (view.finishedAtMs === null || now(deps) - view.finishedAtMs > GROUP_TEXT_FOLLOW_MS) return false;
  const claimed = await db.execute(sql`UPDATE group_texts SET summaryPostedAtMs = ${now(deps)} WHERE id = ${id} AND summaryPostedAtMs IS NULL AND status = 'sent'`);
  if (affected(claimed) !== 1) return false;
  const group = await loadGroupText(db, id);
  if (group) await deps.postSummary(group, summaryLine(view));
  return true;
}

// ── The every-minute check (scheduled jobs) ────────────────────────────────────────────────────────────────────────
/**
 * After a restart: a group text whose job stopped is taken over (only by one server: the takeover is claimed), anyone
 * left mid-send becomes "unsure" (never resent on its own), and the rest carry on. A send interrupted for longer than
 * GROUP_TEXT_RESUME_LIMIT_MS (a rollback, then a redeploy days later) is paused instead, and waits for a person to press
 * Resume; reminders left waiting that long are put back so Remind can be pressed again. Also posts the summary line
 * once everyone has answered. Nothing to do (one indexed read) while no group text is sending.
 */
export async function resumeGroupTexts(db: Db, deps: GroupTextDeps): Promise<number> {
  const at = now(deps);
  const groups = rowsOf(await db.execute(sql`SELECT * FROM group_texts WHERE status = 'sending'
    OR (status = 'sent' AND finishedAtMs > ${at - GROUP_TEXT_FOLLOW_MS})`)).map(groupOf);
  let touched = 0;
  const takeOver = async (group: GroupTextRow) => affected(await db.execute(sql`UPDATE group_texts SET heartbeatAtMs = ${at} WHERE id = ${group.id}
    AND (heartbeatAtMs IS NULL OR heartbeatAtMs < ${at - GROUP_TEXT_STALE_MS})`)) === 1;
  for (const group of groups) {
    try {
      const busyHere = running.has(`${group.id}:first`) || running.has(`${group.id}:reminder`);
      if (!busyHere) {
        // A text claimed long ago and never finished: the job sending it stopped. Never resent on its own.
        const stale = at - GROUP_TEXT_STALE_MS;
        const unsure = affected(await db.execute(sql`UPDATE group_text_recipients SET status = 'unsure', error = ${GROUP_TEXT_UNSURE_NOTE}
          WHERE groupTextId = ${group.id} AND status = 'sending' AND claimedAtMs < ${stale}`))
          + affected(await db.execute(sql`UPDATE group_text_recipients SET reminderStatus = 'unsure', reminderError = ${GROUP_TEXT_UNSURE_NOTE}
          WHERE groupTextId = ${group.id} AND reminderStatus = 'sending' AND reminderClaimedAtMs < ${stale}`));
        const lastSeen = group.heartbeatAtMs ?? group.sendStartedAtMs ?? group.createdAtMs;
        const longInterrupted = lastSeen < at - GROUP_TEXT_RESUME_LIMIT_MS;
        if (group.status === "sending") {
          if (longInterrupted) {
            // Only one server pauses it (the same claim as a takeover), and nothing is sent until a person presses Resume.
            const paused = affected(await db.execute(sql`UPDATE group_texts SET status = 'paused' WHERE id = ${group.id} AND status = 'sending'
              AND (heartbeatAtMs IS NULL OR heartbeatAtMs < ${at - GROUP_TEXT_RESUME_LIMIT_MS})`));
            if (paused) { console.log(`[Group text] ${group.id} was interrupted; paused until someone presses Resume`); deps.changed?.(group); touched += 1; }
          } else if (await takeOver(group)) { void startGroupTextJob(db, group.id, "first", deps); touched += 1; }
        } else {
          const [waiting] = rowsOf(await db.execute(sql`SELECT COUNT(*) AS n FROM group_text_recipients WHERE groupTextId = ${group.id} AND reminderStatus = 'waiting'`));
          if (Number(waiting?.n) && longInterrupted) {
            const putBack = affected(await db.execute(sql`UPDATE group_text_recipients SET reminderStatus = NULL WHERE groupTextId = ${group.id} AND reminderStatus = 'waiting'`));
            if (putBack) { deps.changed?.(group); touched += 1; }
          } else if (Number(waiting?.n) && await takeOver(group)) { void startGroupTextJob(db, group.id, "reminder", deps); touched += 1; }
        }
        if (unsure) { deps.changed?.(group); touched += 1; }
      }
      if (group.status === "sent" && group.summaryPostedAtMs === null && await maybePostSummary(db, group.id, deps)) touched += 1;
    } catch (error) {
      console.error(`[Group text] minute check for ${group.id}:`, error instanceof Error ? error.message : error);
    }
  }
  return touched;
}
