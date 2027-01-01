/**
 * Agents asking each other (owner-approved 2026-12-23: "i love #1", the demo "Agents talking to each other", then
 * "Use those defaults" and "Approved"): while an AI teammate works a card they picked up on their own (./followThrough),
 * they can ask the teammate whose area a part of it is, instead of handing that part to a person.
 *
 * Since 2026-12-30 nobody asks anymore (owner: "stop waking up two ais for the same fucking problem"): every teammate has the same
 * tools, so whoever has the card does all of it. What is below finishes the asks already made before that.
 *
 * - ask_teammate posts "@Grant can you push Dana's 12:30?" in the card's thread, from the asking teammate. Its unique key is
 *   ask:<card id>:<teammate>, so the same teammate is never asked twice on one card and two servers never post it twice.
 * - The asked teammate picks it up right after (or at the next minute check): their "On it…" reply is saved first with the
 *   key answer:<ask id>, so it is taken exactly once. They read the card and the thread, do the part with their own tools,
 *   and reply in the same thread. They can pass it on too.
 * - Limits (the owner's defaults): at most 3 asks per card; nobody already on the card is asked again; no answer within
 *   10 minutes makes it "Needs you" with what is left.
 * - A short line on the asked teammate's own board says who asked what, with a link to the card.
 * - When everyone asked has finished and nothing is left for a person, an Instinct task an AI teammate claimed is closed in
 *   that teammate's name (the same rule as Instinct's booking changes: anything left for a person stays open).
 * - No new table: everything lives in the card's thread messages (their metadata and unique keys). Follows the AI teammates'
 *   on/off switch, like the rest of the follow-through.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq, gte, inArray, like } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import { LOOK_FIRST, LOOK_FIRST_READ, type RecordsFirst } from "./cardAdmin";
import { boardChatTeammates, MAYA_TEAMMATE, type ChatRow, type MayaToolResult, type Teammate } from "./chat";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** The owner's defaults (2026-12-23): at most 3 asks per card, 10 minutes to answer. */
export const HANDOFF_MAX_PER_CARD = 3;
export const HANDOFF_WAIT_MS = 10 * 60_000;
export const ASK_KEY_PREFIX = "ask:";
export const ANSWER_KEY_PREFIX = "answer:";
const NOTE_KEY_PREFIX = "asknote:";

/** Who can be asked: the teammates who pick up cards (./followThrough), their board and their area (for the AI to choose). */
export const HANDOFF_TEAM: Readonly<Record<string, { board: string; area: string }>> = {
  // Owner-approved 2027-01-01: Instinct's tasks go to the teammate whose work they are (./taskRouting), Maya keeps the rest.
  Maya: { board: "command", area: "customers: texting or emailing a customer, their questions, notes on their cleanings" },
  Grant: { board: "schedule", area: "the schedule: moving, skipping or adding a cleaning, arrival times, team requests, reminders about a cleaning" },
  Felix: { board: "same-day-operations", area: "today's cleanings: the teams in the field, ETAs, late or missing teams, texting the cleaners" },
  Elena: { board: "payments", area: "payments: failed or expired cards, card links, receipts, what a customer owes" },
  Marcus: { board: "renewals", area: "ratings and reviews: thanking customers, following up on a low rating, passing praise to the team" },
  Bloom: { board: "sales", area: "new leads and price quotes" },
  Amara: { board: "outbound-sales", area: "hiring: job applicants" },
};
export const HANDOFF_NAMES = Object.keys(HANDOFF_TEAM);

const slug = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "");

/** ask:<card id>:<teammate>: one ask per teammate per card. */
export function askKey(cardId: number, name: string): string {
  return `${ASK_KEY_PREFIX}${cardId}:${slug(name)}`;
}
/** answer:<ask id>: the asked teammate's reply (or the 10-minute note), saved once. */
export function answerKey(askId: number): string {
  return `${ANSWER_KEY_PREFIX}${askId}`;
}
export function readAnswerKey(key: string | null | undefined): number | null {
  const match = typeof key === "string" ? /^answer:(\d+)$/.exec(key) : null;
  return match ? Number(match[1]) : null;
}

/** The teammate by name (Maya is Command Chat's), or null for anyone not on the list. */
export function handoffTeammate(name: string | null | undefined): Teammate | null {
  const found = HANDOFF_NAMES.find((key) => key.toLowerCase() === String(name ?? "").trim().replace(/^@/, "").toLowerCase());
  if (!found) return null;
  if (found === MAYA_TEAMMATE.name) return MAYA_TEAMMATE;
  return boardChatTeammates(HANDOFF_TEAM[found].board).find((mate) => mate.name === found) ?? null;
}

/** What an ask holds (the metadata of the asking teammate's message). */
export type AgentHandoff = { cardId: number; from: string; to: string; request: string; hop: number; askedAt: number };

export function handoffFromMetadata(metadata: string | null | undefined): AgentHandoff | null {
  if (!metadata || !metadata.includes("agentHandoff")) return null;
  try {
    const value = (JSON.parse(metadata) as { agentHandoff?: Partial<AgentHandoff> }).agentHandoff;
    if (!value || typeof value.cardId !== "number" || typeof value.from !== "string" || typeof value.to !== "string") return null;
    return { cardId: value.cardId, from: value.from, to: value.to, request: typeof value.request === "string" ? value.request : "",
      hop: typeof value.hop === "number" ? value.hop : 1, askedAt: typeof value.askedAt === "number" ? value.askedAt : 0 };
  } catch { return null; }
}

/** The tool, with who can be asked and their areas. The same words for every teammate (owner-approved 2026-12-29, AI cost
 * change 1), so they share one copy of the card tools; asking yourself is refused when tried (createAskTeammate), as before. */
export function askTeammateTool(): Anthropic.Tool {
  return {
    name: "ask_teammate",
    description: [
      "Ask another AI teammate to do a part of this card that is their area, the way you'd ask a coworker in the office.",
      "They pick it up within a minute, read the card and this thread, do it with their own tools and reply here (they can text the customer or the team when that part needs it).",
      "Use it for a part that is really theirs and that you haven't done; say exactly what you need (who, which cleaning, which time, what to say).",
      "Don't do that part yourself after asking, and don't ask for something already done. Then finish your own part and call finish_card.",
      `Who does what: ${HANDOFF_NAMES.map((name) => `${name}: ${HANDOFF_TEAM[name].area}`).join("; ")}.`,
      `At most ${HANDOFF_MAX_PER_CARD} asks per card, and nobody already on this card (you included) can be asked.`,
    ].join(" "),
    input_schema: { type: "object", properties: {
      teammate: { type: "string", enum: HANDOFF_NAMES, description: "Who to ask (never yourself)." },
      request: { type: "string", description: "What you need from them, in one or two plain sentences, as you'd write it to a coworker (without the @name)." },
    }, required: ["teammate", "request"] },
  };
}

function insertId(result: unknown): number {
  const first = Array.isArray(result) ? result[0] : result;
  return Number((first as { insertId?: number })?.insertId ?? 0);
}

/** Who is already on the card: the teammate who picked it up and everyone asked so far (with how many asks there were). */
export async function handoffsOnCard(db: Db, cardId: number): Promise<{ asked: string[]; count: number; startedBy: string | null }> {
  const asks = await db.select({ key: opsChatMessages.activeDedupKey, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(like(opsChatMessages.activeDedupKey, `${ASK_KEY_PREFIX}${cardId}:%`)) as Array<{ key: string | null; metadata: string | null }>;
  const first = await db.select({ authorName: opsChatMessages.authorName }).from(opsChatMessages)
    .where(eq(opsChatMessages.activeDedupKey, `follow:${cardId}`)).limit(1) as Array<{ authorName: string }>;
  const list = Array.isArray(asks) ? asks : [];
  return { asked: list.map((row) => handoffFromMetadata(row.metadata)?.to).filter((name): name is string => Boolean(name)),
    count: list.length, startedBy: Array.isArray(first) && first[0] ? first[0].authorName : null };
}

export type AskDeps = { broadcast?(event: string, data: unknown): void; nowMs?: () => number };

/**
 * ask_teammate for one teammate working one card. `card` is the card's own message (the thread's first message);
 * `onAsked` hears each ask that was saved (the caller starts the asked teammate once the asking teammate is finished).
 */
export function createAskTeammate(db: Db, card: Pick<ChatRow, "id" | "channel">, from: Teammate, deps: AskDeps, onAsked: (askId: number) => void) {
  const now = deps.nowMs ?? Date.now;
  const fail = (error: string): MayaToolResult => ({ output: { error }, action: { tool: "ask_teammate", ok: false, summary: error } });
  return async (input: Record<string, unknown>): Promise<MayaToolResult> => {
    const to = handoffTeammate(typeof input.teammate === "string" ? input.teammate : "");
    const request = typeof input.request === "string" ? input.request.trim().replace(/^@\w+[,:]?\s*/, "").slice(0, 600) : "";
    if (!to) return fail(`Ask one of: ${HANDOFF_NAMES.filter((name) => name !== from.name).join(", ")}.`);
    if (to.name === from.name) return fail("That's you: do it yourself, or leave it for a person.");
    if (!request) return fail("Say what you need from them.");
    const onCard = await handoffsOnCard(db, card.id);
    if (onCard.count >= HANDOFF_MAX_PER_CARD) return fail(`This card already had ${HANDOFF_MAX_PER_CARD} asks, the most allowed. Leave what's left for a person (finish_card needs_you).`);
    if (onCard.startedBy === to.name || onCard.asked.includes(to.name)) return fail(`${to.name} is already on this card and can't be asked again. Leave it for a person (finish_card needs_you).`);
    const channel = card.channel ?? "command";
    const at = now();
    const handoff: AgentHandoff = { cardId: card.id, from: from.name, to: to.name, request, hop: onCard.count + 1, askedAt: at };
    let askId = 0;
    try {
      askId = insertId(await db.insert(opsChatMessages).values({
        channel, authorName: from.name, authorRole: "agent", body: `@${to.name} ${request}`, threadParentId: card.id,
        activeDedupKey: askKey(card.id, to.name), metadata: JSON.stringify({ agentHandoff: handoff }),
      }));
    } catch {
      return fail(`${to.name} was already asked on this card.`);
    }
    if (!askId) return fail("The ask could not be saved.");
    // The short line on the asked teammate's own board (when the card is on another board), with a link to the card.
    const theirBoard = HANDOFF_TEAM[to.name].board;
    if (theirBoard !== channel) {
      await db.insert(opsChatMessages).values({
        channel: theirBoard, authorName: from.name, authorRole: "agent", body: `@${to.name} ${request}`,
        activeDedupKey: `${NOTE_KEY_PREFIX}${askId}`,
        metadata: JSON.stringify({ agentHandoffNote: { cardId: card.id, cardChannel: channel, askId, from: from.name, to: to.name } }),
      }).catch((error: unknown) => console.warn("[Hand-off] board line not saved:", error instanceof Error ? error.message : error));
      try { deps.broadcast?.("new_message", { channel: theirBoard }); } catch { /* screen refresh only */ }
    }
    try { deps.broadcast?.("new_message", { channel, threadParentId: card.id }); } catch { /* screen refresh only */ }
    onAsked(askId);
    return { output: { asked: true, note: `${to.name} picks it up within a minute and replies in this thread. Don't do that part yourself. Finish your own part, then call finish_card.` },
      action: { tool: "ask_teammate", ok: true, summary: `Asked ${to.name}: ${request}` } };
  };
}

/** What the asked teammate is told. */
export function handoffNote(card: Pick<ChatRow, "id" | "quickAction" | "authorName" | "body">, handoff: AgentHandoff, details: string,
  thread: Array<Pick<ChatRow, "authorName" | "body">>, teammate: Teammate, permission: string, leaveForPerson: string, records: RecordsFirst | null = null): string {
  return [
    `[${handoff.from}, another AI teammate, asked you for help on a card they're working. You're ${teammate.name}; answer them in the card's thread like a coworker would.]`,
    `${handoff.from} ASKED YOU: ${handoff.request}`,
    "",
    `THE CARD (card id ${card.id}, kind ${card.quickAction}, from ${card.authorName}):`,
    card.body.slice(0, 3000),
    `Card details: ${details}`,
    ...(thread.length ? ["The card's thread so far:", ...thread.slice(-10).map((row) => `${row.authorName}: ${row.body.slice(0, 600)}`)] : []),
    "",
    permission,
    (records ? LOOK_FIRST_READ : LOOK_FIRST) + " Never send a text the customer already got and never make a change twice. If it's already done, say so and finish.",
    "Do only what you were asked (and what that clearly needs). Don't redo what others on this card already did. If this card is a task someone else claimed, don't claim it or close it: just do your part.",
    "No more teammates can be asked on this card: if something is left that you can't do, leave it for a person.",
    leaveForPerson,
    "WHEN YOU'RE DONE: resolve_card is the way to do it: once you know what needs doing, give every step and how it ends in that one call; LeadFlow does the steps in order, with every check, and finishes only if all of them worked. You can also call your tools and put finish_card last in the same call: it counts only when everything before it worked. In the finish: \"handled\" when what you were asked is done, \"needs_you\" when a person still has to do something (say what). Put your reply to them in it (message); your work ends there. The reply: one to three short sentences, starting with what you did. No greetings.",
    ...(records ? ["", records.note] : []),
  ].join("\n");
}

/** The note when nobody answered in time (no AI call: it's written here). */
export function timeoutText(handoff: AgentHandoff): string {
  return `${handoff.to} didn't pick this up within ${Math.round(HANDOFF_WAIT_MS / 60_000)} minutes, so it's over to a person: ${handoff.request}`;
}

/** Asks waiting for an answer (newest 30 minutes), split into those to pick up now and those past the 10 minutes. */
export async function waitingAsks(db: Db, nowMs: number): Promise<{ pickUp: Array<{ id: number; handoff: AgentHandoff }>; overdue: Array<{ id: number; handoff: AgentHandoff; channel: string | null; threadParentId: number | null }> }> {
  const rows = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata, channel: opsChatMessages.channel, threadParentId: opsChatMessages.threadParentId, createdAt: opsChatMessages.createdAt })
    .from(opsChatMessages).where(and(like(opsChatMessages.activeDedupKey, `${ASK_KEY_PREFIX}%`), gte(opsChatMessages.createdAt, new Date(nowMs - HANDOFF_WAIT_MS * 3))))
    .limit(50) as Array<{ id: number; metadata: string | null; channel: string | null; threadParentId: number | null; createdAt: Date | string }>;
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return { pickUp: [], overdue: [] };
  const answered = await db.select({ key: opsChatMessages.activeDedupKey }).from(opsChatMessages)
    .where(inArray(opsChatMessages.activeDedupKey, list.map((row) => answerKey(row.id)))) as Array<{ key: string | null }>;
  const done = new Set((Array.isArray(answered) ? answered : []).map((row) => readAnswerKey(row.key)));
  const pickUp: Array<{ id: number; handoff: AgentHandoff }> = [];
  const overdue: Array<{ id: number; handoff: AgentHandoff; channel: string | null; threadParentId: number | null }> = [];
  for (const row of list.sort((a, b) => a.id - b.id)) {
    const handoff = handoffFromMetadata(row.metadata);
    if (!handoff || done.has(row.id)) continue;
    const asked = handoff.askedAt || new Date(row.createdAt).getTime();
    if (nowMs - asked >= HANDOFF_WAIT_MS) overdue.push({ id: row.id, handoff, channel: row.channel, threadParentId: row.threadParentId });
    else pickUp.push({ id: row.id, handoff });
  }
  return { pickUp, overdue };
}

/** Saves the 10-minute note as the answer (once: its unique key is the answer's). True when this server saved it. */
export async function saveTimeout(db: Db, ask: { id: number; handoff: AgentHandoff; channel: string | null; threadParentId: number | null }, nowMs: number): Promise<boolean> {
  try {
    const text = timeoutText(ask.handoff);
    await db.insert(opsChatMessages).values({
      channel: ask.channel ?? "command", authorName: ask.handoff.from, authorRole: "agent", body: text,
      threadParentId: ask.threadParentId ?? ask.handoff.cardId, activeDedupKey: answerKey(ask.id),
      metadata: JSON.stringify({ agentFollowThrough: { cardId: ask.handoff.cardId, triggerId: ask.id, state: "needs_you",
        summary: `${ask.handoff.to} didn't answer in time: ${ask.handoff.request}`.slice(0, 300), at: nowMs, handoff: { from: ask.handoff.from, to: ask.handoff.to, askId: ask.id, timedOut: true } } }),
    });
    return true;
  } catch {
    return false;
  }
}

type ThreadState = { key: string | null; metadata: string | null };
const STATE_OF = (metadata: string | null): string | null => {
  try { return (JSON.parse(metadata ?? "{}") as { agentFollowThrough?: { state?: string } }).agentFollowThrough?.state ?? null; } catch { return null; }
};

/** The last time the card's teammate came back to it (./cardFollowUp): how it ended, and the thread's newest message then. */
async function latestLook(db: Db, cardId: number): Promise<{ state: string | null; afterId: number } | null> {
  const rows = await db.select({ metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.threadParentId, cardId), like(opsChatMessages.metadata, "%\"agentFollowThrough\"%\"look\"%"))).orderBy(desc(opsChatMessages.id)).limit(5) as ThreadState[];
  for (const row of Array.isArray(rows) ? rows : []) {
    try {
      const afterId = (JSON.parse(row.metadata ?? "{}") as { agentFollowThrough?: { look?: { afterId?: unknown } } })?.agentFollowThrough?.look?.afterId;
      if (typeof afterId === "number") return { state: STATE_OF(row.metadata), afterId };
    } catch { /* not a look */ }
  }
  return null;
}

/** How the asks on a card stand: still going (an ask unanswered or a teammate still working), or ended, and how. */
export async function chainOutcome(db: Db, cardId: number): Promise<"going" | "handled" | "needs_you" | "none"> {
  const found = await db.select({ id: opsChatMessages.id }).from(opsChatMessages)
    .where(like(opsChatMessages.activeDedupKey, `${ASK_KEY_PREFIX}${cardId}:%`)) as Array<{ id: number }>;
  if (!Array.isArray(found) || !found.length) return "none";
  // Once the card's teammate looked at it again (./cardFollowUp), only what was asked in that look counts.
  const look = await latestLook(db, cardId);
  const asks = look ? found.filter((row) => row.id > look.afterId) : found;
  if (!asks.length) return "none";
  const answers = await db.select({ key: opsChatMessages.activeDedupKey, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(inArray(opsChatMessages.activeDedupKey, asks.map((row) => answerKey(row.id)))) as ThreadState[];
  const list = Array.isArray(answers) ? answers : [];
  if (list.length < asks.length) return "going";
  const states = list.map((row) => STATE_OF(row.metadata));
  if (states.some((state) => state === "working")) return "going";
  // A teammate who passed it on ("asked") is finished once the one they asked answered (counted in `asks` above).
  if (states.some((state) => state !== "handled" && state !== "checked" && state !== "asked")) return "needs_you";
  // Anyone on the card who said a person still has to do something keeps it open too.
  const first = look ? [] : await db.select({ metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(eq(opsChatMessages.activeDedupKey, `follow:${cardId}`)).limit(1) as ThreadState[];
  const firstState = look ? look.state : Array.isArray(first) && first[0] ? STATE_OF(first[0].metadata) : null;
  if (firstState === "needs_you" || firstState === "failed") return "needs_you";
  return "handled";
}

/**
 * When the asks on a task card ended with nothing left for a person: closes the Instinct task in the name of the AI teammate
 * who claimed it (the teammate who took it never comes back to it). A task a person claimed is left as it is.
 * A task nobody claimed (owner, 2026-12-26: "the things the agent does they just close them") is claimed and closed in the
 * name of the teammate who did the work (`names[0]`, the card's own teammate).
 */
export async function closeHandledTask(db: Db, card: Pick<ChatRow, "id" | "quickAction">, names: string[], ok?: ApprovedText): Promise<"closed" | "left"> {
  if (card.quickAction !== "claude_customer_task") return closeHandledBoardCard(db, card, names, ok);
  try {
    const store = (await import("../instinct/claudeCustomerTasksStore")).createClaudeCustomerTasksStore(db as never);
    const task = await store.get(card.id);
    if (!task) return "left";
    // A booking change on the card still needs a person (a possible fee, a schedule conflict, not made): it stays open.
    if (!ok && task.status !== "done" && await (await import("../instinct/changeParts")).changesNeedStaff(db, task)) return "left";
    let owner = task.status === "claimed" ? task.owner : null;
    if (task.status === "unclaimed" && !task.owner && names[0]) {
      owner = (await import("./tools")).teammateIdentity({ name: names[0], channel: "" }).actor;
      // A person who claims it at the same moment wins: the claim then fails and the task is left open.
      await store.claimTask(card.id, owner);
    }
    // The person who gave the OK may have claimed the task themselves: their OK closes it in their name.
    if (!owner || (!/^[a-z]+-ai$/.test(owner.id) && !(ok && (ok.click || owner.name === ok.by)))) return "left";
    const closer = owner;
    const note = closingNote(names, closer.name, ok);
    await store.completeTask(card.id, note, { id: closer.id, name: closer.name });
    return "closed";
  } catch (error) {
    console.error("[Hand-off] task left open:", error instanceof Error ? error.message : error);
    return "left";
  }
}

/** A person's OK in the card's thread, after which the message went out (./followThrough closeAfterApprovedText). */
/** `click`: they answered with the buttons on the card (./cardSends), which finishes it whoever has it. */
export type ApprovedText = { by: string; note?: string; click?: true };
export const approvedNote = (by: string) => `The message ${by} OK'd went out.`;

function closingNote(names: string[], closer: string, ok?: ApprovedText): string | undefined {
  if (ok) return ok.note ?? approvedNote(ok.by);
  const others = names.filter((name) => name !== closer);
  return others.length ? `Closed after ${listNames(others)} finished ${others.length > 1 ? "their parts" : "their part"}.` : undefined;
}

/** Board cards that are done when an AI teammate finished them (owner-approved 2026-12-29, "Finished means done"). */
export const CLOSED_WHEN_HANDLED: ReadonlySet<string> = new Set(["customer_portal_message", "unanswered_alarm", "checkin_availability", "schedule_escalation_flag", "low_rating", "review_confirmed"]);
/** Closed by the records when handled (../selfClosing), and also once the message a person OK'd went out. The no check-in,
 * late and overdue cards, missed calls, booking-change cards and system cards are on neither list: only their own proof
 * closes them. A new application is a person's decision. */
export const CLOSED_AFTER_OK: ReadonlySet<string> = new Set([...Array.from(CLOSED_WHEN_HANDLED), "customer_portal_reschedule_request", "customer_portal_add_extras_request", "sms_undelivered"]);

/** Marks a board card done in the name of the teammate who finished it. A card a person claimed stays with them, unless
 * they are the one who gave the OK. */
async function closeHandledBoardCard(db: Db, card: Pick<ChatRow, "id" | "quickAction">, names: string[], ok?: ApprovedText): Promise<"closed" | "left"> {
  const closer = names[0];
  if (!closer || !card.quickAction || !(ok ? CLOSED_AFTER_OK : CLOSED_WHEN_HANDLED).has(card.quickAction)) return "left";
  try {
    const { closeBoardCardOnProof } = await import("../boardCardActions");
    const closed = await closeBoardCardOnProof(db, { messageId: card.id, closer, note: closingNote(names, closer, ok) ?? "", ...(ok?.click ? {} : { onlyIfFreeOr: [...names, ...(ok ? [ok.by] : [])] }) });
    return closed ? "closed" : "left";
  } catch (error) {
    console.error("[After the card] card left open:", error instanceof Error ? error.message : error);
    return "left";
  }
}

export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
