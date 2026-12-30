/**
 * Interrupted work (owner-approved 2026-12-30, "Build all five fixes", fix 4). A teammate cut off partway (the app restarted, the
 * AI service didn't answer) left "I couldn't finish this one" on the card and never came back to it.
 *
 * - Each thing a teammate does on a card is noted on their own message as it happens (metadata.agentWork): what it was, for whom,
 *   and whether it is known to have worked. So a second try knows what the first one did, also after a restart.
 * - One more try, by the same teammate, who is told what is done and does only the rest (./followThrough). What texts, emails or
 *   calls someone is never repeated: not when it went out, and not when it isn't known whether it did.
 * - Only while the card is open and no person has it. The second time it fails, a person is told by name, with the reason.
 * - No new table.
 */
import { createHash } from "node:crypto";
import { and, eq, gte, inArray, like } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import type { MayaActionRecord, MayaToolResult } from "./chat";
import { changeMetadata, easternTime, timersFromMetadata } from "./timers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** One thing done on a card. "started": it isn't known whether it worked. */
export type WorkEntry = { key: string; target: string; tool: string; at: number; state: "started" | "done" | "failed"; summary: string };

/** What someone gets: a text, an email, a call, a new booking. Never twice, also when it isn't known whether the first went out. */
export const NEVER_TWICE: ReadonlySet<string> = new Set(["text_customer", "email_customer", "send_payment_link", "reply_in_portal", "reply_by_email", "text_team", "group_text",
  "call_person", "call_staff", "get_eta", "team_emergency", "money_cohort_send", "book_cleaning"]);
/** Bookkeeping, and what is only kept once the turn ends (a timer). */
const NOT_NOTED = new Set(["claim_task", "complete_task_item", "complete_task", "finish_card", "ask_teammate", "plan_steps", "tick_step", "my_timers", "my_duties", "set_timer"]);
/** A send that ended like this may still have gone out. */
const UNCLEAR = /time[ds]?[ -]?out|abort|network|socket|ECONN|fetch failed|unclear|may have/i;

const plain = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const phone10 = (value: unknown) => { const digits = String(value ?? "").replace(/\D/g, ""); return digits.length >= 10 ? digits.slice(-10) : plain(value); };
const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${key}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}` : JSON.stringify(value ?? null);
const hash = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex").slice(0, 16);

/** Who or what it is for: the same person, booking or task, however the words differ. */
export function workTarget(tool: string, input: Record<string, unknown>): string {
  const parts: string[] = [];
  if (input.phone) parts.push(phone10(input.phone));
  if (input.email) parts.push(plain(input.email));
  for (const name of ["bookingId", "taskId", "invoiceId", "setupId", "jobId"]) if (input[name] != null) parts.push(`${name}=${String(input[name])}`);
  if (input.team && !input.phone) parts.push(plain(input.team));
  if (Array.isArray(input.people)) parts.push(input.people.map(plain).sort().join("+"));
  const change = input.bookingAction as { type?: unknown; visitDate?: unknown } | undefined;
  if (change && typeof change === "object") parts.push(`${plain(change.type)}@${plain(change.visitDate)}`);
  if (tool === "book_cleaning" && input.date) parts.push(plain(input.date));
  // The answer to this card's own portal message or email has one person it can go to.
  return `${tool}:${parts.length || tool === "reply_in_portal" || tool === "reply_by_email" ? parts.join("|") : hash(input)}`;
}
const workKey = (tool: string, input: Record<string, unknown>) => (NEVER_TWICE.has(tool) ? workTarget(tool, input) : `${tool}:${hash(input)}`);

export function readWork(metadata: string | null | undefined): WorkEntry[] | null {
  try {
    const saved = JSON.parse(metadata ?? "")?.agentWork;
    return Array.isArray(saved) ? saved.filter((entry) => entry && typeof entry.key === "string" && typeof entry.tool === "string" && typeof entry.at === "number") : null;
  } catch { return null; }
}

/** What an earlier try did. `known` false: it was cut off before this was noted, so nothing about it is certain. */
export type EarlierWork = { entries: WorkEntry[]; known: boolean; actions: MayaActionRecord[] };
export function earlierWork(metadata: string | null | undefined): EarlierWork {
  const entries = readWork(metadata);
  let saved: MayaActionRecord[] = [];
  try { const actions = JSON.parse(metadata ?? "")?.mayaActions; if (Array.isArray(actions)) saved = actions; } catch { /* none */ }
  return { entries: entries ?? [], known: entries !== null, actions: saved.length ? saved : actionsOf(entries ?? []) };
}
/** Noted work as the actions a card shows. */
export const actionsOf = (entries: readonly WorkEntry[]): MayaActionRecord[] => entries.filter((entry) => entry.state === "done").map((entry) => ({ tool: entry.tool, ok: true, summary: entry.summary, at: entry.at }));

/** Notes what is done on a card, on the teammate's message `rowId` (null: only for this turn), and stops a second try from doing it again. */
export function createWorkNotes(db: Db, rowId: number | null, earlier: EarlierWork | null, isLookup: (tool: string) => boolean) {
  const entries: WorkEntry[] = [...(earlier?.entries ?? [])];
  const save = async () => {
    if (rowId === null) return;
    try { await changeMetadata(db, rowId, (metadata) => ({ ...metadata, agentWork: entries })); }
    catch (error) { console.warn(`[After the card] work on message ${rowId} not noted:`, error instanceof Error ? error.message.slice(0, 200) : error); }
  };
  return {
    entries,
    /** Why this isn't done now (null: go ahead). Only a second try is ever stopped. */
    refuse(tool: string, input: Record<string, unknown>): string | null {
      if (!earlier || NOT_NOTED.has(tool) || isLookup(tool)) return null;
      const once = NEVER_TWICE.has(tool);
      if (once && !earlier.known) return "Your earlier try on this card was cut off, and it isn't known what went out then. Nothing is sent, called or booked again by you: check the records, and if it's still needed, say so in your message so a person can do it.";
      const key = workKey(tool, input), before = earlier.entries.filter((entry) => entry.key === key && entry.state !== "failed").pop();
      if (!before) return null;
      if (before.state === "done") return `You already did this at ${easternTime(before.at)}: ${before.summary || tool}. It is not done twice. If something more has to be said, leave it for a person.`;
      return once ? `Your earlier try was doing this at ${easternTime(before.at)} when it was cut off, so it may have gone out. It is never sent again: check the records, and if you can't see it there, say so in your message so a person can check.` : null;
    },
    async run(tool: string, input: Record<string, unknown>, go: () => Promise<MayaToolResult>): Promise<MayaToolResult> {
      if (NOT_NOTED.has(tool) || isLookup(tool)) return go();
      const entry: WorkEntry = { key: workKey(tool, input), target: workTarget(tool, input), tool, at: Date.now(), state: "started", summary: tool };
      entries.push(entry);
      await save();
      const result = await go(); // a tool that throws stays "started": it isn't known what it did
      const output = result.output as { error?: unknown } | null;
      const error = output && typeof output === "object" && "error" in output ? String(output.error) : null;
      const failed = error !== null || result.action?.ok === false;
      entry.summary = (result.action?.summary ?? error ?? tool).slice(0, 400);
      entry.state = !failed ? "done" : NEVER_TWICE.has(tool) && UNCLEAR.test(`${error ?? ""} ${entry.summary}`) ? "started" : "failed";
      await save();
      return result;
    },
    /** An action that didn't work and was then done after all isn't left for anyone. */
    settle(actions: MayaActionRecord[]): MayaActionRecord[] {
      return actions.map((action) => {
        if (action.ok) return action;
        const at = entries.findIndex((entry) => entry.tool === action.tool && entry.state !== "done" && entry.summary === action.summary.slice(0, 400));
        return at >= 0 && entries.slice(at + 1).some((entry) => entry.target === entries[at]!.target && entry.state === "done") ? { ...action, recovered: true } : action;
      });
    },
  };
}

/** What the teammate reads first on a second try. */
export function resumeNote(earlier: EarlierWork, metadata?: string | null): string {
  const done = earlier.entries.filter((entry) => entry.state === "done"), unsure = earlier.entries.filter((entry) => entry.state === "started");
  const waiting = timersFromMetadata(metadata ?? null).filter((timer) => timer.status === "waiting");
  return [
    "[YOU ALREADY STARTED ON THIS CARD AND WERE CUT OFF PARTWAY. You're picking it up where you left it. Do only what is still missing.]",
    ...(done.length ? ["WHAT YOU ALREADY DID (never do it again):", ...done.map((entry) => `- ${easternTime(entry.at)}: ${entry.summary}`)] : []),
    ...(unsure.length ? ["YOU WERE DOING THIS WHEN YOU WERE CUT OFF, SO IT MAY OR MAY NOT HAVE WORKED (look it up first):", ...unsure.map((entry) => `- ${easternTime(entry.at)}: ${entry.tool}${entry.target.includes(":") ? ` (${entry.target.slice(entry.target.indexOf(":") + 1)})` : ""}`)] : []),
    ...(waiting.length ? [`REMINDERS YOU ALREADY SET: ${waiting.map((timer) => `${easternTime(timer.dueAt)}: "${timer.check}"`).join("; ")}`] : []),
    ...(!earlier.known ? ["IT ISN'T KNOWN WHAT YOU DID THE FIRST TIME: read the customer's texts and calls, the bookings and the card's thread before anything else, and count what you find there as done."]
      : !done.length && !unsure.length ? ["Nothing was done yet the first time."] : []),
    "Messages you had written for a person's click are on the card only if they're listed as waiting there. Otherwise nobody got them: write them again.",
    "Your message and finish_card are about the whole card: what was done the first time and now.",
  ].join("\n");
}

/** Why it stopped, for a person. */
export function plainReason(reason: string): string {
  if (/^AI call failed/.test(reason)) return "the AI service wasn't answering";
  if (/restarted/.test(reason)) return "the app restarted while I was on it";
  if (/no Claude key/.test(reason)) return "the AI isn't set up here";
  if (/declined|cut off|no answer/.test(reason)) return reason;
  return `something in LeadFlow didn't work (${reason.slice(0, 160)})`;
}

// ── Which cards get their second try ────────────────────────────────────────────────────────────────────────────────
/** Wait a little first: what stopped it may still be going on. */
export const RESUME_WAIT_MS = 2 * 60_000;
export const WORK_TRIES = 2;
const RESUME_DAYS = 7, RESUME_SAME_DAY_MS = 2 * 60 * 60_000, SCAN_MS = 10 * 60_000;
let scannedAt = 0;
const soon = new Set<number>();
/** For tests: the next check looks at everything again. */
export const forgetResumes = () => { scannedAt = 0; soon.clear(); };
/** This message's work stopped just now. */
export const resumeSoon = (replyId: number) => { soon.add(replyId); };

export type ToResume = { replyId: number; metadata: string; authorName: string; cardId: number; triggerId: number; tries: number; askId: number | null };
export async function workToResume(db: Db, now: number): Promise<ToResume[]> {
  const all = now - scannedAt >= SCAN_MS;
  if (!all && !soon.size) return [];
  if (all) scannedAt = now;
  const rows = await db.select({ id: opsChatMessages.id, authorName: opsChatMessages.authorName, metadata: opsChatMessages.metadata }).from(opsChatMessages).where(and(
    eq(opsChatMessages.authorRole, "agent"), like(opsChatMessages.metadata, '%"agentFollowThrough"%"failed"%'),
    all ? gte(opsChatMessages.createdAt, new Date(now - RESUME_DAYS * 86_400_000)) : inArray(opsChatMessages.id, Array.from(soon)))) as Array<{ id: number; authorName: string; metadata: string }>;
  const found: ToResume[] = [];
  const seen = new Set<number>();
  for (const row of Array.isArray(rows) ? rows : []) {
    let work: Record<string, any> | undefined;
    try { work = JSON.parse(row.metadata)?.agentFollowThrough; } catch { continue; }
    const tries = typeof work?.tries === "number" ? work.tries : 1;
    // A look at a card has its own second try (./cardFollowUp); an ask nobody picked up is a person's now.
    if (!work || work.state !== "failed" || work.look || work.handoff?.timedOut || tries >= WORK_TRIES || typeof work.cardId !== "number") continue;
    seen.add(row.id); soon.add(row.id);
    if (now - Number(work.at ?? 0) < RESUME_WAIT_MS) continue;
    found.push({ replyId: row.id, metadata: row.metadata, authorName: row.authorName, cardId: work.cardId, triggerId: typeof work.triggerId === "number" ? work.triggerId : work.cardId, tries,
      askId: typeof work.handoff?.askId === "number" ? work.handoff.askId : null });
  }
  for (const id of Array.from(soon)) if (!seen.has(id)) soon.delete(id);
  if (!found.length) return [];
  const { LOOK_AGAIN_KINDS, cardIsOpen, personWithCard } = await import("./cardFollowUp");
  const cardIds = Array.from(new Set(found.map((entry) => entry.cardId)));
  const cards = new Map((await db.select({ id: opsChatMessages.id, quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus, createdAt: opsChatMessages.createdAt })
    .from(opsChatMessages).where(inArray(opsChatMessages.id, cardIds)) as Array<{ id: number; quickAction: string | null; metadata: string | null; cardStatus: string | null; createdAt: Date }>).map((card) => [card.id, card]));
  const looks = await db.select({ id: opsChatMessages.id, cardId: opsChatMessages.threadParentId, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(inArray(opsChatMessages.threadParentId, cardIds), like(opsChatMessages.metadata, '%"look":{%'))) as Array<{ id: number; cardId: number; metadata: string }>;
  const running = await (await import("../instinct/changeParts")).changesRunning(db, Array.from(cards.values()).filter((card) => card.quickAction === "claude_customer_task"));
  return found.filter((entry) => {
    const card = cards.get(entry.cardId);
    const old = !card ? 0 : now - new Date(card.createdAt).getTime();
    const wanted = card && cardIsOpen(card) && !personWithCard(card) && (LOOK_AGAIN_KINDS.has(String(card.quickAction)) || old < RESUME_SAME_DAY_MS)
      // The teammate came back to the card since: that says what is left now.
      && !looks.some((look) => look.cardId === entry.cardId && look.id > entry.replyId && !/"state":\s*"failed"/.test(look.metadata));
    if (!wanted) { soon.delete(entry.replyId); return false; }
    return !running.has(entry.cardId);
  }).sort((a, b) => a.replyId - b.replyId);
}

/** Takes the second try: only one server gets it. Everything noted about the first stays on the message. */
export async function claimResume(db: Db, entry: Pick<ToResume, "replyId" | "tries">, now: number): Promise<boolean> {
  soon.delete(entry.replyId);
  const taken = await changeMetadata(db, entry.replyId, (metadata) => {
    const work = metadata.agentFollowThrough;
    return work?.state === "failed" && (work.tries ?? 1) === entry.tries ? { ...metadata, agentFollowThrough: { ...work, state: "working", at: now, tries: entry.tries + 1 } } : null;
  });
  if (taken) await db.update(opsChatMessages).set({ body: "On it…" }).where(eq(opsChatMessages.id, entry.replyId));
  return taken;
}
