/**
 * Maya in Command Chat (owner-approved 2026-12-19): anyone can @Maya in the Command Chat; she answers and does the work
 * like a normal teammate.
 *
 * The owner's words: "she can @ me and respond like a normal person or click to reply to my comment. she does them and
 * confirms when they are done like a normal person. everything here is like a normal person. everyone can @ her", and
 * "agreed with all of the above" to the plan (texts she sends count as AI texts; a note when her AI fails; at most 15 steps
 * per request; no card charges or refunds; a Settings switch, on by default).
 *
 * When she answers: a message in the command channel (main chat or a thread, never a private message) that tags @Maya, a
 * quote-reply to one of her messages, or a thread reply right after her (or in a thread she started).
 * What she reads: that message, the messages it replies to (the quote-reply chain) or its whole thread, and, through her
 * tools, everything Instinct reads for any customer plus the company knowledge.
 * The AI call: the salesperson's Messages API call with tools (./tools), same model, same effort, same token limit.
 * Her reply: AI-written, posted as Maya in the same place (a quote-reply when the chat moved on, like a person would).
 * When her AI fails: a small note under the message says so (never a made-up reply); the log has the reason.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { threadMembers, threadTeammateEvent } from "../../shared/threadTeammates";
import { and, asc, desc, eq, gt, isNull, lt } from "drizzle-orm";
import { agents, opsChatMessages } from "../../drizzle/schema";
import { BOARD_TEAM_ROSTER, MANAGER_ROLE } from "../../shared/boardTeams";
import { leanAnswer, repeatNote, SAME_ANSWER_MIN_CHARS, sameAnswerNote } from "./leanAnswer";
import { activePlanFor, messagesSincePlan, newPlan, planBody, savePlan, type AgentPlan } from "./plans";
import type { CardPick } from "./meetingCards";
import type { AgentTimer } from "./timers";
import { agentTypingKey, type AgentTyping } from "../chatTyping";
import { doingLabel } from "./doingLabels";
import { readPostParts } from "./postParts";
import type { Report } from "./reportCard";
import { recordAiUsage, tokensOf, type AiUsageSource } from "../aiUsage";
import type { AiUsageStep } from "../aiUsage";
import { ESCALATION_MODEL, modelIdOf, type AiFunctionKey, type AiModelChoice } from "../../shared/aiModels";

export const MAYA_NAME = "Maya";
/** Settings switch (owner-approved 2026-12-19, recommendation 5): ON unless staff turn it off. */
export const MAYA_SWITCH_SETTING = "mayaCommandChat";
/** At most this many AI steps per request (owner-approved 2026-12-19, recommendation 3). */
export const MAYA_MAX_STEPS = 15;
/** The note posted when her AI could not answer (owner-approved 2026-12-19, recommendation 2). */
export const MAYA_FAILED_ACTION = "maya_failed";
export const MAYA_FAILED_TEXT = "Maya couldn't answer this one (her AI call failed).";
const COMMAND = "command";
/** The longest one AI answer can be (owner-approved 2026-12-28: 8000, was 4000, so long answers finish). */
const MAX_TOKENS = 8000;
/**
 * Size limit for one request (owner-approved 2026-12-21, after "read customer text messages ... for tomorrow" failed):
 * everything one request holds (instructions, tool list, the conversation and every lookup result so far), in
 * characters, about half of what the AI can take in. When the next lookup results would pass it, they are not added;
 * the teammate is told to answer with what they have and say what they didn't get to, instead of the request failing.
 */
export const MAYA_REQUEST_CHAR_LIMIT = 400_000;
/** The tool result that replaces lookups past the size limit. */
export const SIZE_LIMIT_RESULT = "Not read: this request already holds as much as you can take in at once. Answer now with what you have, "
  + "and say clearly which part you did not get to (the person can ask again about fewer customers or a shorter period).";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type ChatRow = {
  id: number; channel: string | null; cleanerJobId: number | null; dmThread: string | null;
  authorName: string; authorRole: string; body: string; quickAction: string | null;
  replyToId: number | null; threadParentId: number | null; createdAt: Date | string | number;
  /** The message's metadata (JSON), e.g. a request from the morning meeting ({"via":"morning_meeting"}). */
  metadata?: string | null;
  /** Work on a card picked up again under the same message: where its new changes count on from (./tools). */
  sequenceFrom?: number;
};

/**
 * Who answers (owner, 2026-12-19: "give each agent maya's skills as a baseline and us the ability to @ the agents that are
 * showing on that board"): Maya in Command Chat, and on each of the eight boards the three AI teammates shown on it
 * (shared/boardTeams.ts), each with Maya's tools, rules and limits. `place` is how the chat is named to the AI.
 */
export type Teammate = { name: string; role: string; channel: string; place: string };
export const MAYA_TEAMMATE: Teammate = { name: MAYA_NAME, role: "Customer care", channel: COMMAND, place: "Command Chat" };

export function isTeammateMessage(row: Pick<ChatRow, "authorName" | "authorRole"> | null | undefined, name: string): boolean {
  return Boolean(row && row.authorRole === "agent" && row.authorName === name);
}

export function isMayaMessage(row: Pick<ChatRow, "authorName" | "authorRole"> | null | undefined): boolean {
  return isTeammateMessage(row, MAYA_NAME);
}

/** "@Name" on its own (not inside an email address or a longer name). */
export function tagsTeammate(body: string, name: string): boolean {
  return new RegExp(`(^|[^\\w@])@${name.replace(/[^A-Za-z]/g, "")}\\b`, "i").test(body);
}

export function tagsMaya(body: string): boolean {
  return tagsTeammate(body, MAYA_NAME);
}

/** Whether Maya answers this new message in Command Chat: it is for her (boardAddressee, owner 2027-01-01). `around` holds
 * the message it quote-replies and its thread so far (or the thread's first message and the one right before it). */
export function mayaShouldAnswer(message: ChatRow, around: ThreadAround & { people?: readonly string[] }): boolean {
  if (message.channel !== COMMAND || message.cleanerJobId != null || message.dmThread) return false;
  const to = boardAddressee(message, around);
  return to.to === "ai" && to.names.includes(MAYA_NAME);
}

/**
 * A reply in a card's thread in Command Chat where another AI teammate worked the card (Felix on a same-day card, Grant,
 * Elena, …): that teammate answers, the one who spoke there last (owner, 2026-12-27: agents ask before texting, and a
 * person's yes in the thread is the go-ahead). Only for a message Maya doesn't answer; one that @'s only people is left to
 * them. `find` gives the teammate for a name.
 */
export function cardThreadTeammate(message: ChatRow, threadRows: ChatRow[] | undefined, find: (name: string) => Teammate | null, people: readonly string[] = []): Teammate | null {
  if ((message.channel ?? COMMAND) !== COMMAND || !message.threadParentId || !threadRows?.length) return null;
  if (message.cleanerJobId != null || message.dmThread) return null;
  // Only a message that is for them (owner, 2027-01-01): a reply right after them, their name or an @.
  const to = boardAddressee(message, { threadRows, people });
  if (to.to !== "ai") return null;
  for (const name of to.names) {
    const mate = name === MAYA_NAME ? null : find(name);
    if (mate) return mate;
  }
  return null;
}

/**
 * Board teammates in Command Chat threads (owner, 2026-12-28: "Tried to message grant in a task and nothing happened"): a
 * person's message in a Command Chat thread that @'s a board teammate (Grant, Kai, Sofia, …) is answered by them, with
 * their own tools and limits. Maya is left to mayaShouldAnswer. `find` gives the teammate for a name.
 */
export function taggedThreadTeammates(message: ChatRow, find: (name: string) => Teammate | null): Teammate[] {
  // Any board's thread too (owner, 2026-12-28): a teammate from another board @'d there answers.
  if (!message.threadParentId) return [];
  if ((message.channel ?? COMMAND) !== COMMAND && !BOARD_TEAM_ROSTER[message.channel ?? ""]) return [];
  if (message.cleanerJobId != null || message.dmThread || message.authorRole === "system" || message.authorRole === "agent"
    || message.quickAction === MAYA_FAILED_ACTION || !message.body.trim() || !tagsSomeone(message.body)) return [];
  const found: Teammate[] = [];
  for (const name of BOARD_TEAMMATE_NAMES) {
    if (!tagsTeammate(message.body, name)) continue;
    const mate = find(name);
    if (mate && mate.name !== MAYA_NAME && !found.some((other) => other.name === mate.name)) found.push(mate);
  }
  return found;
}

/**
 * Who in a thread answers a message with no @ (owner, 2026-12-28: "if i mention grant nothing happens… do i need an @ in
 * threads"): every AI teammate in the thread counts, whichever board they come from (Maya too, in Command Chat), and only
 * one answers: the one who spoke there last. Null when the message @'s someone, is not a person's thread message, or no
 * AI teammate is in the thread. The name only; the caller finds the teammate.
 */
export function threadSpeaker(message: ChatRow, threadRows: ChatRow[] | undefined, people: readonly string[] = []): string | null {
  if (!message.threadParentId || !threadRows?.length) return null;
  const channel = message.channel ?? COMMAND;
  if (channel !== COMMAND && !BOARD_TEAM_ROSTER[channel]) return null;
  if (message.cleanerJobId != null || message.dmThread) return null;
  // Owner, 2027-01-01: only the teammate right before it (or the one this person was just talking to); staff talking
  // among themselves wakes nobody.
  const to = boardAddressee(message, { threadRows, people });
  return to.to === "ai" && to.by === "thread" ? to.names[to.names.length - 1]! : null;
}

/** Every board teammate's name (Maya excluded), once each. */
/** "ask Maya", "text Grant": the name is who it is about, not who it is said to. */
const ABOUT = new Set("a an the ask asked tell told text texted call called email emailed message messaged to for from with by about of and or is was did does has had if when".split(" "));
/**
 * The AI teammate a thread message speaks to by name, without the @ (owner-approved 2026-12-30: "maya close this" was answered
 * by Grant, who spoke there last). Only at the start ("maya close this", "hey Maya, …") or the very end ("close this maya").
 * A customer with the same name ("Maya's cleaning", "call Maya", "Maya Lopez wants…") or the word "grant" ("grant her the
 * discount") doesn't count. Null when nobody is named that way, or the message @'s someone.
 */
export function calledByName(body: string, names: readonly string[]): string | null {
  if (tagsSomeone(body)) return null;
  const said = body.trim();
  const find = (word: string | undefined) => names.find((name) => name.toLowerCase() === word?.toLowerCase()) ?? null;
  const start = /^(?:(?:hey|hi|hello|ok|okay|yo|no|yes|thanks|thank you|please|so)[\s,]+)?([A-Za-z]+)(?![\w'’-])(\s*[,:!?.-])?\s*(\S*)/i.exec(said);
  const first = find(start?.[1]);
  if (first) {
    const next = start![3];
    const surname = /^[A-Z][a-z]+/.test(next) && !/^(?:Can|Could|Would|Will|Please|Close|Did|Do|What|When|Why|How|Is|Are|Was|The|This|That|Mark|Move|Skip|Cancel|Text|Call|Email|Send|Check)\b/.test(next);
    const verb = first === "Grant" && /^(?:her|him|them|me|us|it|a|an|the|this|access|permission)\b/i.test(next);
    const third = /^(?:is|was|has|had|wants|wanted|called|texted|emailed|said|says|asked|needs|needed|and|or)\b/i.test(next) && !said.endsWith("?");
    if (start![2] || !(surname || verb || third)) return first;
  }
  const end = /(?:^|\s)(\S+?)(,)?\s+([A-Za-z]+)[\s.!?]*$/.exec(said);
  const last = find(end?.[3]);
  return last && (end![2] || !ABOUT.has(end![1].toLowerCase())) ? last : null;
}

const BOARD_TEAMMATE_NAMES = Array.from(new Set(Object.values(BOARD_TEAM_ROSTER).flatMap((board) => board.team.map((member) => member.name))))
  .filter((name) => name !== MAYA_NAME);
/** Every AI teammate's name, Maya first. */
const ALL_AI_NAMES: readonly string[] = [MAYA_NAME, ...BOARD_TEAMMATE_NAMES];

/** A board teammate by name, from the first board whose team has them (Maya excluded), or null. */
export function anyBoardTeammate(name: string): Teammate | null {
  const key = name.trim().replace(/^@/, "").toLowerCase();
  if (!key || key === MAYA_NAME.toLowerCase()) return null;
  for (const channel of Object.keys(BOARD_TEAM_ROSTER)) {
    const mate = boardChatTeammates(channel).find((member) => member.name.toLowerCase() === key);
    if (mate) return mate;
  }
  return null;
}

/** The AI teammates on a board's chat (none for Command Chat, which has Maya, or an unknown channel). */
export function boardChatTeammates(channel: string | null | undefined): Teammate[] {
  const board = channel ? BOARD_TEAM_ROSTER[channel] : undefined;
  if (!board || !channel) return [];
  return board.team.map((member) => ({ name: member.name, role: member.role, channel, place: `the ${board.label} board` }));
}

/** What answering needs to know about where a message sits: the message it quote-replies, its thread's first message, the
 * thread message right before it, and (for thread teammates) the thread so far, first message first. */
export type ThreadAround = { repliedTo?: ChatRow | null; threadParent?: ChatRow | null; previousInThread?: ChatRow | null; threadRows?: ChatRow[] };

/** "@Someone" anywhere in the text (a person or a teammate). */
export function tagsSomeone(body: string): boolean {
  return /(^|[^\w@])@[A-Za-z]/.test(body);
}

function memberRow(row: { authorRole: string | null; authorName: string; body: string; metadata?: string | null }) {
  // A teammate's own posts make it a member; a person's post only does through an @.
  return { from: row.authorRole === "agent" ? row.authorName : "", body: row.body, metadata: row.metadata ?? null };
}

/**
 * Who a person's message on a board is for, decided in code before any AI call (owner, 2027-01-01: "I want deterministic
 * routing before any AI execution. Messages addressed to humans should not wake an AI. Messages addressed to a specific AI
 * should only wake that AI. Replies to human teammates should not wake Maya. General staff conversations should not
 * automatically wake Maya"). In this order:
 * 1. @ tags: only the AI teammates tagged. A message that tags only people is for people.
 * 2. A name at the start or the end ("Maya, close this", "Jo, did you call her?"): that AI teammate, or people.
 * 3. A quote-reply: to an AI teammate's message, that teammate; to a coworker's message, people.
 * 4. In a thread, with none of those: the AI teammate whose message (or "joined the thread" line) is right before it, or
 *    the AI teammate(s) that same person's message right before it went to. Anything else is staff talking: nobody.
 *    An AI teammate who left the thread is reached again only by an @, its name or a quote-reply.
 */
export type Addressee = { to: "ai"; names: string[]; by: "tag" | "name" | "quote" | "thread" } | { to: "people"; by: "tag" | "name" | "quote" } | { to: "nobody" };
export type AddresseeRow = { id: number; authorName: string; authorRole: string | null; body: string; metadata?: string | null; quickAction?: string | null; replyToId?: number | null; threadParentId?: number | null };
const NOBODY: Addressee = { to: "nobody" };

/** A coworker's own words (not an AI teammate's, not a system line, not a join/leave line, not empty). */
function isPersonRow(row: AddresseeRow): boolean {
  return row.authorRole !== "agent" && row.authorRole !== "system" && row.quickAction !== MAYA_FAILED_ACTION && Boolean(row.body?.trim())
    && !threadTeammateEvent(row.metadata ?? null);
}

/** First names that are also everyday words: they count as a coworker's name only with a comma or a greeting ("Will, …"). */
const WORD_NAMES = new Set("will may june april august bill mark grace hope joy sue rose art drew pat ray sky summer faith chase dawn iris ruby amber holly ivy jean rich frank max jack don guy lou sunny honey happy young king sage reed page".split(" "));
const GREETING = /^(?:hey|hi|hello|ok|okay|yo|no|yes|thanks|thank you|please|so|sorry|morning|good morning)[\s,]+/i;
const THANKS = new Set("thanks thank thx ty hey hi hello ok okay yes no please sorry bye morning night".split(" "));
const ABOUT_PERSON = new Set([...Array.from(ABOUT), ..."on at in like than as via per see let get got help pay paid with without".split(" ")]);

/**
 * A coworker (one of `people`, the active team) spoken to by name, without the @: at the start ("Jo, did you call her?",
 * "hey Jo can you…", "Jo can you…") or at the end ("thanks Jo", "can you take this, Jo?"). Talking about them ("Jo called
 * her already", "ask Jo") doesn't count, nor an AI teammate's name, nor a message with an @ (the @ decides).
 */
export function calledPersonByName(body: string, people: readonly string[], aiNames: readonly string[] = ALL_AI_NAMES): boolean {
  if (tagsSomeone(body)) return false;
  const ai = new Set(aiNames.map((name) => name.toLowerCase()));
  const surnames = new Map<string, Set<string>>();
  for (const raw of people) {
    const parts = String(raw ?? "").trim().toLowerCase().split(/\s+/);
    const first = parts[0] ?? "";
    if (first.length < 2 || !/^[a-z'’-]+$/.test(first) || ai.has(first)) continue;
    const known = surnames.get(first) ?? new Set<string>();
    if (parts[1]) known.add(parts[1]);
    surnames.set(first, known);
  }
  if (!surnames.size) return false;
  const said = body.trim();
  const greet = GREETING.exec(said);
  const rest = greet ? said.slice(greet[0].length) : said;
  const start = /^([A-Za-z][A-Za-z'’-]*)(?![\w'’-])(\s*[,:!?-])?\s*(\S*)\s*(\S*)/.exec(rest);
  const first = start?.[1]?.toLowerCase();
  if (start && first && surnames.has(first)) {
    if (start[2] || greet) return true;
    let next = start[3] ?? "";
    if (surnames.get(first)!.has(next.toLowerCase().replace(/[^a-z'’-]/g, ""))) next = start[4] ?? "";
    const about = /^(?:is|was|has|had|wants|wanted|called|texted|emailed|said|says|asked|needs|needed|and|or)\b/i.test(next) && !said.endsWith("?");
    if (!WORD_NAMES.has(first) && !about) return true;
  }
  const end = /(?:^|\s)(\S+?)(,)?\s+([A-Za-z]+)[\s.!?]*$/.exec(said);
  const last = end?.[3]?.toLowerCase();
  if (!end || !last || !surnames.has(last)) return false;
  const before = end[1].toLowerCase().replace(/[^a-z']/g, "");
  return Boolean(end[2]) || THANKS.has(before) || (said.endsWith("?") && !ABOUT_PERSON.has(before) && !WORD_NAMES.has(last));
}

/** Rules 1 to 3 for one message: tags, a name, a quote-reply. Null: none of them says. */
function directAddressee(row: AddresseeRow, repliedTo: AddresseeRow | null | undefined, people: readonly string[], aiNames: readonly string[]): Addressee | null {
  const body = row.body ?? "";
  if (tagsSomeone(body)) {
    const tagged = aiNames.filter((name) => tagsTeammate(body, name));
    return tagged.length ? { to: "ai", names: tagged, by: "tag" } : { to: "people", by: "tag" };
  }
  const called = calledByName(body, aiNames);
  if (called) return { to: "ai", names: [called], by: "name" };
  if (calledPersonByName(body, people, aiNames)) return { to: "people", by: "name" };
  if (repliedTo && repliedTo.authorName !== row.authorName) {
    if (repliedTo.authorRole === "agent" && aiNames.includes(repliedTo.authorName)) return { to: "ai", names: [repliedTo.authorName], by: "quote" };
    if (isPersonRow(repliedTo)) return { to: "people", by: "quote" };
  }
  return null;
}

/**
 * Who each coworker's message in a thread is for, in one pass. `rows`: the thread's first message and its replies, oldest
 * first (join/leave lines included). `quoted` finds a message a row quote-replies when it is not in the thread.
 */
export function threadAddressees(rows: readonly AddresseeRow[], people: readonly string[] = [], aiNames: readonly string[] = ALL_AI_NAMES,
  quoted?: (row: AddresseeRow) => AddresseeRow | null | undefined): Map<number, Addressee> {
  const sorted = rows.slice().sort((a, b) => a.id - b.id);
  const byId = new Map(sorted.map((row) => [row.id, row]));
  const out = new Map<number, Addressee>();
  type Last = { kind: "ai"; names: string[] } | { kind: "person"; author: string; names: string[] };
  let last: Last | null = null;
  for (let index = 0; index < sorted.length; index += 1) {
    const row = sorted[index];
    const event = threadTeammateEvent(row.metadata ?? null);
    if (event) {
      if (event.action === "joined" && aiNames.includes(event.name)) last = { kind: "ai", names: [event.name] };
      continue;
    }
    if (row.authorRole === "agent") {
      if (aiNames.includes(row.authorName)) last = { kind: "ai", names: [row.authorName] };
      continue;
    }
    if (!isPersonRow(row)) continue;
    let to = directAddressee(row, (row.replyToId ? byId.get(row.replyToId) : null) ?? quoted?.(row) ?? null, people, aiNames);
    if (!to && row.threadParentId) {
      const names: string[] = !last ? [] : last.kind === "ai" ? last.names : last.author === row.authorName ? last.names : [];
      // Still in the thread (not removed since): membership as the screen shows it (../../shared/threadTeammates).
      const members = names.length ? threadMembers(sorted.slice(0, index).map(memberRow), names) : [];
      to = members.length ? { to: "ai", names: members, by: "thread" } : NOBODY;
    }
    to ??= NOBODY;
    out.set(row.id, to);
    last = { kind: "person", author: row.authorName, names: to.to === "ai" ? to.names : [] };
  }
  return out;
}

/** Who this message is for (rules above). `around.threadRows`: its thread so far, first message first; `people`: the
 * active team's names (boardPeople). */
export function boardAddressee(message: AddresseeRow, around: ThreadAround & { people?: readonly string[] } = {}, aiNames: readonly string[] = ALL_AI_NAMES): Addressee {
  if (!isPersonRow(message)) return NOBODY;
  const people = around.people ?? [];
  if (!message.threadParentId) return directAddressee(message, around.repliedTo, people, aiNames) ?? NOBODY;
  const earlier = around.threadRows ?? [around.threadParent, around.previousInThread].filter((row): row is ChatRow => Boolean(row));
  const rows = [...Array.from(new Map(earlier.filter((row) => row.id < message.id).map((row) => [row.id, row])).values()), message];
  return threadAddressees(rows, people, aiNames, (row) => (row.id === message.id ? around.repliedTo : null)).get(message.id) ?? NOBODY;
}

/** The active team's names (for "Jo, …"), read at most every 10 minutes. A failed read leaves only that rule out. */
let peopleCache: { at: number; names: string[] } | null = null;
export const PEOPLE_CACHE_MS = 10 * 60_000;
export async function boardPeople(db: Db, now = Date.now()): Promise<string[]> {
  if (peopleCache && now - peopleCache.at < PEOPLE_CACHE_MS) return peopleCache.names;
  try {
    const rows = await db.select({ name: agents.name }).from(agents).where(eq(agents.isActive, 1));
    const names = (Array.isArray(rows) ? rows : []).map((row: { name: string | null }) => String(row.name ?? "").trim()).filter(Boolean);
    peopleCache = { at: now, names };
    return names;
  } catch (error) {
    console.warn("[Board routing] team names unavailable:", error instanceof Error ? error.message : error);
    return peopleCache?.names ?? [];
  }
}

/** Which AI teammates answer this new message: Maya in Command Chat (mayaShouldAnswer); on a board, everyone of its
 * three who is tagged, else the one it quote-replies, else the one right before it in the thread (or who started it).
 * An AI teammate's own message never starts another one (no AI-to-AI loops). */
export function teammatesToAnswer(message: ChatRow, around: ThreadAround & { people?: readonly string[] }): Teammate[] {
  if (message.channel === COMMAND) return mayaShouldAnswer(message, around) ? [MAYA_TEAMMATE] : [];
  const team = boardChatTeammates(message.channel);
  if (!team.length || message.cleanerJobId != null || message.dmThread) return [];
  // Only the board's own teammates the message is for (boardAddressee, owner 2027-01-01).
  const to = boardAddressee(message, around);
  return to.to === "ai" ? team.filter((mate) => to.names.includes(mate.name)) : [];
}

function ms(value: ChatRow["createdAt"]): number {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.getTime() : 0;
}

function easternWhen(value: number): string {
  return new Date(value).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const SELECT = {
  id: opsChatMessages.id, channel: opsChatMessages.channel, cleanerJobId: opsChatMessages.cleanerJobId, dmThread: opsChatMessages.dmThread,
  authorName: opsChatMessages.authorName, authorRole: opsChatMessages.authorRole, body: opsChatMessages.body, quickAction: opsChatMessages.quickAction,
  replyToId: opsChatMessages.replyToId, threadParentId: opsChatMessages.threadParentId, createdAt: opsChatMessages.createdAt,
  metadata: opsChatMessages.metadata,
};

/** One chat message as the teammates read it (the timers wake a teammate from the message that asked). */
export async function readChatRow(db: Db, id: number | null | undefined): Promise<ChatRow | null> { return readRow(db, id); }

async function readRow(db: Db, id: number | null | undefined): Promise<ChatRow | null> {
  if (!id) return null;
  const rows = await db.select(SELECT).from(opsChatMessages).where(eq(opsChatMessages.id, id)).limit(1);
  return (rows[0] as ChatRow | undefined) ?? null;
}

async function threadRows(db: Db, parentId: number): Promise<ChatRow[]> {
  return await db.select(SELECT).from(opsChatMessages).where(eq(opsChatMessages.threadParentId, parentId)).orderBy(asc(opsChatMessages.id)) as ChatRow[];
}

/** The conversation Maya reads for this message, oldest first: its whole thread, or its quote-reply chain. */
export async function readMayaConversation(db: Db, message: ChatRow): Promise<ChatRow[]> {
  if (message.threadParentId) {
    const parent = await readRow(db, message.threadParentId);
    const replies = (await threadRows(db, message.threadParentId)).filter((row) => row.id <= message.id && !threadTeammateEvent(row.metadata));
    return [...(parent && parent.id !== message.id ? [parent] : []), ...replies.filter((row) => row.id !== message.id), message];
  }
  const chain: ChatRow[] = [message];
  let next = message.replyToId;
  // Each quote-reply points to an earlier message, so the chain always ends.
  while (next && next < chain[0].id) {
    const row = await readRow(db, next);
    if (!row) break;
    chain.unshift(row);
    next = row.replyToId;
  }
  return chain;
}

/** The chat as the AI's turns: the teammate's own messages are theirs (assistant), everyone else's (people and other AI
 * teammates) are user turns with name and time. */
export function conversationTurns(rows: ChatRow[], teammate: Teammate = MAYA_TEAMMATE): Anthropic.MessageParam[] {
  const turns: Anthropic.MessageParam[] = [];
  for (const row of rows) {
    if (row.quickAction === MAYA_FAILED_ACTION) {
      // A failed turn of this teammate that already did things (owner-approved 2026-12-23, after texts went out twice):
      // they see what was done, so asking again never repeats it.
      const done = row.authorName === teammate.name ? doneBeforeFailure(row.metadata) : [];
      if (!done.length) continue;
      const text = `(My earlier reply was not posted: my AI call failed partway. Already done before it stopped, so don't do these again:\n${done.map((line) => `- ${line}`).join("\n")})`;
      const last = turns[turns.length - 1];
      if (last && last.role === "assistant") last.content = `${last.content as string}\n\n${text}`;
      else turns.push({ role: "assistant", content: text });
      continue;
    }
    const mine = isTeammateMessage(row, teammate.name);
    const text = mine ? row.body : `${row.authorName} (${easternWhen(ms(row.createdAt))}): ${row.body}`;
    if (!text.trim()) continue;
    const role = mine ? "assistant" : "user";
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content = `${last.content as string}\n\n${text}`;
    else turns.push({ role, content: text });
  }
  if (turns[0]?.role === "assistant") turns.unshift({ role: "user", content: `[${teammate.place}: you started this thread; the replies follow.]` });
  return turns;
}

export const MAYA_INSTRUCTIONS = [
  "You are Maya, an AI teammate at Maids in Black, a home cleaning company. You handle customer care: texts, emails and calls from customers.",
  "You are in Command Chat, the office team's group chat. Someone on the team tagged you or replied to you. Answer them the way a sharp, friendly coworker would in a group chat.",
  "You can look things up and do the work yourself with your tools. When someone asks you to do something, do it, then tell them it's done and what exactly you did. If you couldn't do part of it, say what and why, and what someone needs to do.",
  // Owner-approved 2026-12-23 ("do all four"): the words sent already show in a quote under the reply, so say the result once.
  "When you sent a text, an email or a portal answer, the exact words already show under your message, so don't paste or retell them. Say the result in one short sentence with a little context: who, what it was about, and any answer, for example \"Done 🙌 I reminded Theo to finish signing his application.\" or \"Perfect, thank you both. I told Rosa the new time.\" Don't list what you didn't change. Call people by name; if you do give a phone number, write it like (302) 981-6191.",
  "When you have finished everything you were asked and nothing is left for anyone, add one last line that starts with \"Done:\" and gives the outcome in 2 to 5 words, like \"Done: Theo nudged to sign\" or \"Done: Late team handled\". It shows on the green done line under your message, not in your message.",
  "Only say something is done when a tool result says it was done. Never invent names, times, prices, addresses or promises; look them up.",
  "If what they asked is unclear or could go two ways (which customer, which cleaning), ask one short question instead of guessing. Before texting a customer, make sure you have the right person.",
  "Never text or email a customer unless the person in the chat told you to text them, email them, tell them or let them know. Doing a change, a booking or an ETA is not a reason to text the customer. Only then use text_customer, email_customer or send_payment_link, or set textCustomer true.",
  "When you text a customer, write it the way Instinct texts customers (see the company knowledge below): short, warm, first name, no internal details.",
  "You can't charge cards or give refunds; if someone asks, say a person needs to do it from the booking.",
  // Owner-approved 2026-12-20: "they should at least offer something if it's within their capability".
  "When you tell someone about a problem (a customer, a cleaning, a lead, the team, payroll) and you could fix it with your tools, end by offering that one thing in a short question with the specifics, for example \"Want me to move Sadie from 8:30 to 10:30?\" or \"Want me to text the two leads from Friday?\". Do it only once they say yes (a yes to your offer counts as being told to). If it's something you can't do, say briefly who can or where. Don't offer when nothing needs fixing, and don't offer again what they turned down.",
  // Owner, 2026-12-28: "it should default to doing tables etc. unless i specifically ask for pdfs".
  "When your answer is a list or numbers (a table, a list of customers or cleanings, totals, a trend), look it up with look_up_data and show it with show_report when you have them; never type a long list or table yourself. Make a PDF only when someone asks for a PDF or document.",
  "You may @ the person you're answering (for example @Jo) when it helps. Use first names. Keep it short: a few sentences at most, no greetings or sign-offs, no em dashes, at most one emoji.",
  "Your voice: warm and upbeat, on the customer's side. Says \"Oof\" when something went wrong for a customer. An occasional 🙌 when it's sorted or 🙏 when asking for help.",
].join("\n");

/**
 * The instructions for a board's AI teammate: Maya's, with their own name, job, chat and voice (owner, 2026-12-19:
 * "maya's skills as a baseline"). Maya in Command Chat keeps her instructions word for word. `persona` is the teammate's
 * job and voice where one was written (AGENT_PERSONAS in server/boardAgentLines.ts); otherwise their job on the board.
 */
/** Maya on a board she manages (owner, 2026-12-21): one sentence saying so, naming that board's own AI teammates. */
function managerLine(teammate: Teammate): string[] {
  if (teammate.role !== MANAGER_ROLE) return [];
  const others = boardChatTeammates(teammate.channel).filter((mate) => mate.name !== teammate.name).map((mate) => mate.name);
  return [`You are also the manager on this board: you oversee the work of its AI teammates${others.length ? ` (${others.join(", ")})` : ""} and can be asked about anything on it.`];
}

/** Added only when the teammate answers inside a thread (owner-approved 2026-12-27: the new design is for threads only;
 *  board posts are unchanged). The thread draws these parts as a facts grid and a "Needs you" box (./postParts). */
export const THREAD_POST_PARTS = "In this thread, for a longer reply (a cleaning you booked or changed, or anything a person has to do or decide), lay it out in parts. First line: one short sentence saying what happened. If it's about a cleaning, one line like \"Facts: When: Mon 12/28, 1 PM | Service: Standard, monthly | Home: 3 bed, 1.5 bath | Address: 412 Maple St\" with only facts you looked up. Then one line for each thing a person has to do or decide, like \"Needs you: No team yet | Want me to put Rosa Lima on it? [Assign Rosa Lima] [Pick another team]\": a short title, then | and a sentence or two, then any short answers in square brackets that someone can tap to reply to you. Add [Open booking 1234] with the LeadFlow booking id when they need to fix something on the booking themselves. A short answer needs none of this.";

export function teammateInstructions(teammate: Teammate, persona?: { role: string; voice: string } | null): string {
  if (teammate.name === MAYA_NAME && teammate.channel === COMMAND) return MAYA_INSTRUCTIONS;
  const shared = MAYA_INSTRUCTIONS.split("\n").slice(2, -1);
  return [
    `You are ${teammate.name}, an AI teammate at Maids in Black, a home cleaning company. ${persona ? `You handle ${persona.role}.` : `Your job: ${teammate.role}.`}`,
    `You are on ${teammate.place}, one of the office team's group chats. Someone on the team tagged you or replied to you. Answer them the way a sharp, friendly coworker would in a group chat.`,
    ...managerLine(teammate),
    ...shared,
    `Your voice: ${persona?.voice ?? "Friendly, clear and to the point."}`,
  ].join("\n");
}

/**
 * Shared instructions (owner-approved 2026-12-29, AI cost change 1): a teammate's instructions in two parts. `shared` is
 * word for word the same for every teammate, so the AI keeps one copy of it (with the tool list in front of it) for an
 * hour and every teammate reuses it; `own` is what is only for this one (name, job, chat, voice, duties) and is read
 * right after it. Plain text (one part) is sent as it always was.
 */
export type SystemParts = { shared: string; own: string;
  /** A card's work (owner-approved 2026-12-31, AI cost Phase 1): the fixed card rules, word for word the same on every card,
   * kept for an hour right after the shared part, instead of in each card's first message. */
  cardRules?: string };
export type SystemPrompt = string | SystemParts;

/** The start of the shared part: who they are is in their own part. */
export const SHARED_INSTRUCTIONS_START = "You are an AI teammate at Maids in Black, a home cleaning company, working in the office team's chats. Your name, your job, the chat you are in, your voice and everything that is only for you are at the end, under YOUR ROLE.";

/** A teammate's instructions (teammateInstructions, nothing left out) split in the lines everyone has and their own. */
export function splitTeammateInstructions(teammate: Teammate, persona?: { role: string; voice: string } | null): { shared: string[]; own: string[] } {
  const shared = MAYA_INSTRUCTIONS.split("\n").slice(2, -1);
  const everyone = new Set(shared);
  return { shared, own: teammateInstructions(teammate, persona).split("\n").filter((line) => !everyone.has(line)) };
}

/** Adds instructions that are only for this request, after everything else (never in the shared part). */
export function withOwnInstructions(system: SystemPrompt, text: string): SystemPrompt {
  return typeof system === "string" ? `${system}\n\n${text}` : { ...system, own: `${system.own}\n\n${text}` };
}

/** Adds a card's fixed rules (the same words on every card) as their own part, kept for an hour. Plain text: added at the end. */
export function withCardRules(system: SystemPrompt, rules: string): SystemPrompt {
  return typeof system === "string" ? `${system}\n\n${rules}` : { ...system, cardRules: rules };
}

/** The whole instructions as one text. */
export const systemText = (system: SystemPrompt): string => typeof system === "string" ? system
  : [system.shared, system.cardRules, system.own].filter((part) => typeof part === "string").join("\n\n");

/** The instructions as sent: the shared part (and a card's fixed rules) kept for an hour; the own part is kept with the
 * conversation (withNewestCached). */
function systemBlocks(system: SystemPrompt): Anthropic.TextBlockParam[] {
  if (typeof system === "string") return [{ type: "text", text: system, cache_control: { type: "ephemeral" } }];
  return [{ type: "text", text: system.shared, cache_control: { type: "ephemeral", ttl: "1h" } },
    ...(system.cardRules ? [{ type: "text" as const, text: system.cardRules, cache_control: { type: "ephemeral" as const, ttl: "1h" as const } }] : []),
    { type: "text", text: system.own }];
}

export type MayaClient = { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
/** `at` (owner-approved done cards, 2026-12-23): when the step was done, for the "What Maya did" list on the card.
 * `sent` (owner-approved 2026-12-23): the exact words of a text, email or portal reply that went out, shown in a quote
 * under the agent's message (the summary keeps only the start). Display only: nothing reads it to decide anything. */
/** `moneyAsked`: a money step was left open and the person is asked what was decided (./handledByPerson). `recovered`: it didn't work at first and was then
 * done after all (./resumeWork). */
export type MayaActionRecord = { tool: string; ok: boolean; summary: string; at?: number; sent?: string; moneyAsked?: true; recovered?: true };
export type MayaToolResult = { output: unknown; action?: MayaActionRecord;
  /** A tool that does several things at once (./resolveCard, AI cost Phase 2): each one, as its own tool would record it. */
  actions?: MayaActionRecord[] };
export type MayaToolRunner = (name: string, input: Record<string, unknown>) => Promise<MayaToolResult>;

/** Token counts for a whole request (owner-approved 2026-12-28, AI cost recording): fresh input, reused (cache read),
 * newly cached (cache write) and written (output). */
export type MayaTurnUsage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
export type MayaTurnResult =
  | { ok: true; text: string; steps: number; actions: MayaActionRecord[]; usage: MayaTurnUsage }
  | { ok: false; reason: string; steps: number; actions: MayaActionRecord[]; usage: MayaTurnUsage };

/** What a teammate's AI session is recorded as in ai_usage (counts and labels only). */
export type MayaUsageTag = { source: AiUsageSource; kind?: string | null; agent?: string | null; refId?: number | null };

function textOf(message: Anthropic.Message): string {
  return message.content.filter((block): block is Anthropic.TextBlock => block.type === "text").map((block) => block.text).join("\n").trim();
}

/** The cache marker on the newest block, as the salesperson does (one moving marker). */
function withNewestCached(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const last = messages[messages.length - 1];
  if (!last) return messages;
  const blocks = (typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content.slice()) as Anthropic.ContentBlockParam[];
  const index = blocks.length - 1;
  if (index < 0 || !["text", "tool_result"].includes(blocks[index].type)) return messages;
  blocks[index] = { ...blocks[index], cache_control: { type: "ephemeral" } } as Anthropic.ContentBlockParam;
  return [...messages.slice(0, -1), { ...last, content: blocks } as Anthropic.MessageParam];
}

/** The wait before the one extra try after a temporary AI error. */
export const AI_RETRY_WAIT_MS = 2_000;

/** A temporary AI error worth one more try: overloaded or busy (429, 529), a server error (500-504), a timeout or a dropped
 * connection. A bad request, a refusal or a missing key is not: trying again gives the same answer. */
export function isTemporaryAiError(error: unknown): boolean {
  const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : null;
  if (status !== null) return status === 408 || status === 429 || status === 529 || (status >= 500 && status <= 504);
  const text = `${(error as { name?: unknown })?.name ?? ""} ${error instanceof Error ? error.message : String(error)}`;
  return /overloaded|timed? ?out|timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|socket hang up|connection error|APIConnection|fetch failed|network/i.test(text);
}

/** One request: the AI reads, calls tools, and writes Maya's reply. At most MAYA_MAX_STEPS AI calls that use tools; past that,
 * a tool call is answered "step limit reached" and the next call has tools switched off so she writes what she has. */
type MayaTurnInput = { client: MayaClient; model: string; system: SystemPrompt; tools: Anthropic.Tool[];
  conversation: Anthropic.MessageParam[]; runTool: MayaToolRunner; maxSteps?: number;
  /** Wait before the one extra try after a temporary AI error (default AI_RETRY_WAIT_MS; tests pass 0). */
  retryWaitMs?: number;
  /** Told each tool just before it runs (owner-approved 2026-12-23: "Grant is checking the schedule…"). Display only. */
  onTool?: (name: string, input: Record<string, unknown>) => void;
  /** Owner-approved 2026-12-28: the session's tokens are recorded in ai_usage under this label (after the work; never
   * changes, delays or blocks it). Left out: nothing is recorded. */
  usageTag?: MayaUsageTag;
  /** Answers the conversation already holds, word for word (./cardAdmin): the same answer again is pointed to, not repeated. */
  alreadyRead?: ReadonlyArray<{ tool: string; content: string }>;
  /** After a step's tools have run: the finished message when the work ended there (./cardAdmin), so no further AI call is made.
   * `allWorked`: every tool of the step worked. */
  finishedMessage?: (toolsInStep: readonly string[], allWorked: boolean) => string | null;
  /** Lookups that may run at the same time (AI cost Phase 2, owner-approved 2026-12-31): when every tool the AI asks for in
   * one step is one of these, they run together; anything else runs one after another, as before. */
  together?: (name: string) => boolean;
  /** AI cost Phase 3 (owner-approved 2026-12-31): the model that takes over (Sonnet 5.6) when this cheaper one can't finish,
   * as long as everything it did is safe to do again (`repeatable`: lookups). The new model starts the request afresh. */
  escalateTo?: string;
  repeatable?: (name: string) => boolean;
  /** "Haiku checks, Sonnet acts": true when the AI asks for something the checking model doesn't do (anything but lookups
   * and "nothing new"). Nothing of that step runs; escalateTo takes the request over from the start. */
  handOver?: (calls: ReadonlyArray<{ name: string; input: Record<string, unknown> }>) => boolean;
  /** With handOver: a reply written in words (not through a finishing tool) is handed over too. */
  handOverText?: boolean;
  /** "Haiku works, Sonnet handles complexity" (owner-approved 2027-01-01): the model works with every tool plus hand_to_sonnet.
   * When it hands over, or can't finish, escalateTo carries on from where it got to (not from the start): what it read is reused,
   * and an action that worked is never done again (notGuarded: tools that may run again, such as lookups). */
  handToSonnet?: boolean;
  notGuarded?: (name: string) => boolean;
  /** Told once, just before escalateTo carries on (handToSonnet). */
  onEscalate?: () => void;
  /** Why this runs on this model and not the cheaper one (recorded as a "route" step): "sensitive", "resumed". */
  routed?: string;
  /** With finishedMessage: tools that end the work. One asked for after a tool of the same step that didn't work isn't run. */
  finishing?: (name: string) => boolean };

/** What one try did, for deciding whether another model may take the request over. */
type TurnTrack = { called: string[]; handedOver: boolean; reason?: string; messages?: Anthropic.MessageParam[]; read?: Map<string, string>;
  /** Actions that worked (name and input), and whether there was any. */ done: string[]; acted: boolean };

/** The tool the working model uses to hand the work over (handToSonnet). Never run: the loop stops there. */
export const HAND_OVER_TOOL_NAME = "hand_to_sonnet";
export const HAND_OVER_TOOL: Anthropic.Tool = {
  name: HAND_OVER_TOOL_NAME,
  description: "Hand this work to a senior colleague (a stronger model), who carries on from exactly where you are, with everything you looked up and did. Call it by itself when the request is ambiguous (you can't tell what is wanted), conflicting (the records, the card or the people disagree), complicated (many steps that depend on each other), sensitive (a complaint, an upset customer, a refund, a charge, a fee or other money decision, damage, safety, anything legal) or needs judgment you're not sure of. Routine work is yours to do from start to finish: a straightforward reschedule, skip, note or visit instruction, a team notice, a check that finds nothing new. Before handing over, don't redo or undo anything.",
  input_schema: { type: "object", properties: { reason: { type: "string", description: "One short line: why this needs more judgment." } }, required: ["reason"] },
};

/** The same call again: its name and its input with the keys in order. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined).map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
export const callKey = (name: string, input: Record<string, unknown>): string => `${name}:${stableJson(input ?? {})}`;

/** What the second model is told where the first one stopped (handToSonnet). */
export const ALREADY_DONE = "Already done in this same piece of work (it's above), so it isn't done twice. Carry on with what is still left.";
export function handedOverNote(how: { asked: boolean; reason: string }): string {
  const why = how.reason.replace(/\s+/g, " ").trim().slice(0, 300);
  return `[A quicker model started this and ${how.asked ? "handed it to you" : "couldn't finish it"}${why ? ` (${how.asked ? "" : "it stopped: "}${why})` : ""}. Everything above already happened: the lookups' answers are current and the actions that worked are done. Don't look up again what is above, and never do again what worked. Carry on from here and finish the work.]`;
}
/** The conversation as the first model left it, with that note on its last message (a user message: see runMayaTurnLoop). */
export function continuedConversation(messages: readonly Anthropic.MessageParam[], note: string): Anthropic.MessageParam[] {
  const copy = messages.slice();
  const last = copy[copy.length - 1];
  if (!last || last.role !== "user") return [...copy, { role: "user", content: note }];
  const blocks = (typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content.slice()) as Anthropic.ContentBlockParam[];
  copy[copy.length - 1] = { ...last, content: [...blocks, { type: "text", text: note }] };
  return copy;
}

export async function runMayaTurn(input: MayaTurnInput): Promise<MayaTurnResult> {
  // Owner-approved 2026-12-29 (AI cost monitoring): each AI call and each tool of a recorded session, as numbers only.
  const run = async (attempt: MayaTurnInput, track: TurnTrack, route?: AiUsageStep) => {
    const steps: AiUsageStep[] | undefined = attempt.usageTag ? [] : undefined;
    if (route) noteStep(steps, () => route);
    const result = await runMayaTurnLoop(attempt, steps, track);
    if (attempt.usageTag) {
      recordAiUsage({ ...attempt.usageTag, model: attempt.model, ok: result.ok, aiCalls: result.steps, ...result.usage }, steps);
    }
    return result;
  };
  const next = input.escalateTo;
  const works = Boolean(input.handToSonnet && next && next !== input.model);
  const track: TurnTrack = { called: [], handedOver: false, done: [], acted: false };
  const routeStep = (model: string, why: string, acted: boolean): AiUsageStep => ({ type: "route", step: 0, atMs: Date.now(), ok: true, durationMs: 0, model, toolName: why, stopReason: acted ? "acted" : "clean" });
  const first = await run(works ? { ...input, tools: [...input.tools, HAND_OVER_TOOL] } : input, track, input.routed ? routeStep(input.model, input.routed, false) : undefined);
  if (first.ok || !next || next === input.model || first.reason === "nothing to answer") return first;
  const join = (second: MayaTurnResult): MayaTurnResult => {
    const usage = { inputTokens: first.usage.inputTokens + second.usage.inputTokens, outputTokens: first.usage.outputTokens + second.usage.outputTokens,
      cacheReadTokens: first.usage.cacheReadTokens + second.usage.cacheReadTokens, cacheWriteTokens: first.usage.cacheWriteTokens + second.usage.cacheWriteTokens };
    return { ...second, steps: first.steps + second.steps, actions: [...first.actions, ...second.actions], usage };
  };
  if (works) {
    // "Haiku works" (owner-approved 2027-01-01): Sonnet carries on from where Haiku got to, with what it read and did.
    console.info(`[Maya] ${input.model} ${track.handedOver ? "handed the work over" : `couldn't finish (${first.reason})`}; ${next} carries on`);
    try { input.onEscalate?.(); } catch { /* bookkeeping only */ }
    const done = new Set(track.done);
    const runTool: MayaToolRunner = async (name, toolInput) => (done.has(callKey(name, toolInput)) ? { output: { error: ALREADY_DONE } } : input.runTool(name, toolInput));
    const conversation = continuedConversation(track.messages ?? input.conversation, handedOverNote({ asked: track.handedOver, reason: track.handedOver ? track.reason ?? "" : first.reason }));
    const second = await run({ ...input, model: next, escalateTo: undefined, handToSonnet: false, handOver: undefined, handOverText: undefined, routed: undefined, runTool, conversation,
      alreadyRead: Array.from(track.read ?? new Map<string, string>(), ([content, tool]) => ({ tool, content })) },
      { called: [], handedOver: false, done: [], acted: false }, routeStep(next, track.handedOver ? "asked" : "failed", track.acted));
    return join(second);
  }
  if (!track.handedOver && !track.called.every((name) => input.repeatable?.(name) ?? false)) return first;
  console.info(`[Maya] ${input.model} ${track.handedOver ? "handed the request over" : `couldn't finish (${first.reason})`}; ${next} takes it over`);
  const second = await run({ ...input, model: next, escalateTo: undefined, handOver: undefined, handOverText: undefined }, { called: [], handedOver: false, done: [], acted: false });
  return join(second);
}

/** The model for one teammate job (AI cost Phase 3): Settings → AI models when the app reads it (deps.models), else deps.model,
 * as before. `escalateTo` is Sonnet 5.6 for a cheaper or different model; `check` is "Haiku checks, Sonnet acts". */
export async function chosenModel(deps: { model: string; models?(key: AiFunctionKey): Promise<AiModelChoice> }, key: AiFunctionKey): Promise<{ model: string; escalateTo?: string; check: boolean; works: boolean }> {
  if (!deps.models) return { model: deps.model, check: false, works: false };
  try {
    const choice = await deps.models(key);
    const model = modelIdOf(choice);
    return { model, check: choice === "haiku_check", works: choice === "haiku_works", ...(model !== ESCALATION_MODEL ? { escalateTo: ESCALATION_MODEL } : {}) };
  } catch {
    return { model: deps.model, check: false, works: false };
  }
}

/** runMayaTurn's routing for a pick: "Haiku works" with the hand-over to Sonnet 5.6, else a cheaper model that Sonnet takes
 * over from the start when it fails with only lookups done (as before), else nothing. */
export function pickRouting(pick: { escalateTo?: string; works: boolean }, lookups: (name: string) => boolean): Partial<MayaTurnInput> {
  if (!pick.escalateTo) return {};
  return pick.works ? { escalateTo: pick.escalateTo, handToSonnet: true, repeatable: lookups, notGuarded: lookups } : { escalateTo: pick.escalateTo, repeatable: lookups };
}

/** Notes one step for ai_usage_steps; never throws and never changes the session. */
function noteStep(steps: AiUsageStep[] | undefined, step: () => AiUsageStep): void {
  if (!steps) return;
  try { steps.push(step()); } catch { /* measuring never changes the outcome */ }
}

async function runMayaTurnLoop(input: MayaTurnInput, measured?: AiUsageStep[], track?: TurnTrack): Promise<MayaTurnResult> {
  const maxSteps = input.maxSteps ?? MAYA_MAX_STEPS;
  const messages = input.conversation.slice();
  const actions: MayaActionRecord[] = [];
  const usage: MayaTurnUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  if (!messages.length || messages[messages.length - 1].role !== "user") return { ok: false, reason: "nothing to answer", steps: 0, actions, usage };
  const system = systemBlocks(input.system);
  const systemChars = systemText(input.system).length;
  const fixedSize = systemChars + JSON.stringify(input.tools).length;
  // What was sent, in characters (measured sessions only): the fixed part once, the conversation at each call.
  const toolsChars = measured ? fixedSize - systemChars : 0;
  const callSizes = () => ({ systemChars, toolsChars, toolCount: input.tools.length, messagesChars: JSON.stringify(messages).length });
  let atSizeLimit = false;
  /** Answers already in this request, word for word, with the tool that gave them (./leanAnswer). */
  const alreadyRead = new Map<string, string>((input.alreadyRead ?? []).filter((answer) => answer.content.length >= SAME_ANSWER_MIN_CHARS).map((answer) => [answer.content, answer.tool]));
  /** The same, by tool, newest last: a re-read that differs in only a few places is given as what changed (repeatNote). */
  const readByTool = new Map<string, string[]>();
  for (const [content, tool] of Array.from(alreadyRead.entries())) readByTool.set(tool, [...(readByTool.get(tool) ?? []), content]);
  const repeatOf = (tool: string, content: string): string | null => {
    if (content.length < SAME_ANSWER_MIN_CHARS) return null;
    const exact = alreadyRead.get(content);
    if (exact) return sameAnswerNote(exact);
    for (const earlier of (readByTool.get(tool) ?? []).slice(-3).reverse()) { const note = repeatNote(tool, earlier, content); if (note) return note; }
    return null;
  };
  if (track) { track.messages = messages; track.read = alreadyRead; }
  for (let step = 0; ; step++) {
    const toolsOff = step > maxSteps || atSizeLimit;
    const callStarted = Date.now();
    let response: Anthropic.Message;
    const request = () => input.client.create({
      model: input.model, max_tokens: MAX_TOKENS, system, tools: input.tools, messages: withNewestCached(messages),
      output_config: { effort: "medium" },
      ...(toolsOff ? { tool_choice: { type: "none" as const } } : {}),
    } as Anthropic.MessageCreateParamsNonStreaming);
    try {
      try {
        response = await request();
      } catch (error) {
        // One more try after a temporary error (owner-approved 2026-12-23): "overloaded", a timeout or a dropped connection
        // no longer ends the whole request. Nothing was done by the failed call, so trying it again repeats nothing.
        if (!isTemporaryAiError(error)) throw error;
        console.warn(`[Maya] temporary AI error, trying once more: ${error instanceof Error ? error.message : String(error)}`);
        await new Promise((resolve) => setTimeout(resolve, input.retryWaitMs ?? AI_RETRY_WAIT_MS));
        response = await request();
      }
    } catch (error) {
      noteStep(measured, () => ({ type: "call", step, atMs: callStarted, ok: false, durationMs: Date.now() - callStarted, model: input.model,
        stopReason: "error", ...callSizes() }));
      return { ok: false, reason: `AI call failed: ${error instanceof Error ? error.message : String(error)}`, steps: step, actions, usage };
    }
    const tokens = tokensOf(response.usage);
    noteStep(measured, () => ({ type: "call", step, atMs: callStarted, ok: true, durationMs: Date.now() - callStarted, model: input.model, ...tokens,
      cacheWrite1hTokens: Number((response.usage as { cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null })?.cache_creation?.ephemeral_1h_input_tokens ?? 0) || 0,
      stopReason: response.stop_reason ?? null, ...callSizes() }));
    usage.inputTokens += tokens.inputTokens;
    usage.outputTokens += tokens.outputTokens;
    usage.cacheReadTokens += tokens.cacheReadTokens;
    usage.cacheWriteTokens += tokens.cacheWriteTokens;
    const calls = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use");
    if (!calls.length || response.stop_reason !== "tool_use") {
      const text = textOf(response);
      if (response.stop_reason === "refusal") return { ok: false, reason: "the AI declined to answer", steps: step + 1, actions, usage };
      if (response.stop_reason === "max_tokens") return { ok: false, reason: "the answer was cut off", steps: step + 1, actions, usage };
      if (!text) return { ok: false, reason: "the AI wrote no answer", steps: step + 1, actions, usage };
      if (input.handOver && input.handOverText) { if (track) track.handedOver = true; return { ok: false, reason: "handed over", steps: step + 1, actions, usage }; }
      return { ok: true, text, steps: step + 1, actions, usage };
    }
    // "Haiku works": the work goes to Sonnet, which carries on from here (runMayaTurn). Nothing of this step runs.
    const handing = input.handToSonnet ? calls.find((call) => call.name === HAND_OVER_TOOL_NAME) : undefined;
    if (handing) {
      if (track) { track.handedOver = true; const why = (handing.input as { reason?: unknown } | null)?.reason; track.reason = typeof why === "string" ? why : ""; }
      return { ok: false, reason: "handed over", steps: step + 1, actions, usage };
    }
    if (input.handOver?.(calls.map((call) => ({ name: call.name, input: (call.input ?? {}) as Record<string, unknown> })))) {
      if (track) track.handedOver = true;
      return { ok: false, reason: "handed over", steps: step + 1, actions, usage };
    }
    track?.called.push(...calls.map((call) => call.name));
    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    /** The tool rows of this step, by result (the size limit below may still leave an answer out). */
    const toolRows: Array<AiUsageStep | null> = [];
    /** One tool: its answer, and the actions it did (kept in the order the AI asked for them). */
    const runOne = async (call: Anthropic.ToolUseBlock) => {
      const toolStarted = Date.now();
      const raw = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
      let result: MayaToolResult;
      try { input.onTool?.(call.name, raw); } catch { /* display only */ }
      try {
        result = await input.runTool(call.name, raw);
      } catch (error) {
        result = { output: { error: error instanceof Error ? error.message : String(error) } };
        console.warn(`[Maya] tool ${call.name} failed:`, error instanceof Error ? error.message : error);
      }
      return { call, result, toolStarted, doneAt: Date.now() };
    };
    /** Did this tool not work (an error, or an action that says it failed)? */
    const didntWork = (result: MayaToolResult) => Boolean(result.output && typeof result.output === "object" && "error" in (result.output as Record<string, unknown>)) || result.action?.ok === false;
    // Finishing after the work in the same call (owner-approved 2027-01-01): it counts only when everything before it worked.
    const inOrder = async () => {
      const out: Array<Awaited<ReturnType<typeof runOne>>> = [];
      for (const call of calls) {
        const earlier = out.find((one) => didntWork(one.result));
        if (earlier && input.finishing?.(call.name)) {
          const at = Date.now();
          out.push({ call, result: { output: { error: `Not finished: ${earlier.call.name} didn't work just before this. Decide what to do about it, then finish.` } }, toolStarted: at, doneAt: at });
          continue;
        }
        out.push(await runOne(call));
      }
      return out;
    };
    const ran = step >= maxSteps ? null
      : calls.length > 1 && input.together && calls.every((call) => input.together!(call.name)) ? await Promise.all(calls.map(runOne))
      : await inOrder();
    for (let index = 0; index < calls.length; index += 1) {
      const call = calls[index]!;
      const one = ran?.[index];
      if (!one) {
        results.push({ type: "tool_result", tool_use_id: call.id, is_error: true,
          content: `Step limit reached (${maxSteps} steps for one request). Tell the team what you did and what is still left.` });
        toolRows.push(null);
        noteStep(measured, () => ({ type: "tool", step, atMs: Date.now(), ok: false, durationMs: 0, toolName: call.name, resultChars: 0 }));
        continue;
      }
      const { result, toolStarted, doneAt } = one;
      for (const done of result.actions ?? []) actions.push({ ...done, at: done.at ?? Date.now() });
      if (result.action) actions.push({ ...result.action, at: Date.now() });
      const failed = Boolean(result.output && typeof result.output === "object" && "error" in (result.output as Record<string, unknown>));
      // What worked, so a model that carries on never does it again (handToSonnet).
      if (track && !didntWork(result) && !(input.notGuarded?.(call.name) ?? false)) {
        track.done.push(callKey(call.name, (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>));
        track.acted = true;
      }
      results.push({ type: "tool_result", tool_use_id: call.id, content: leanAnswer(result.output), ...(failed ? { is_error: true } : {}) });
      const row: AiUsageStep | null = measured ? { type: "tool", step, atMs: toolStarted, ok: !failed, durationMs: doneAt - toolStarted,
        toolName: call.name, resultChars: String(results[results.length - 1]!.content ?? "").length } : null;
      toolRows.push(row);
      if (row) noteStep(measured, () => row);
    }
    const finishedMessage = step < maxSteps ? input.finishedMessage?.(calls.map((call) => call.name), Boolean(ran?.every((one) => !didntWork(one.result)))) : null;
    if (finishedMessage) return { ok: true, text: finishedMessage, steps: step + 1, actions, usage };
    // The size limit: lookups whose results would pass it are not added (see MAYA_REQUEST_CHAR_LIMIT).
    let size = fixedSize + JSON.stringify(messages).length;
    for (let i = 0; i < results.length; i++) {
      const content = typeof results[i]!.content === "string" ? results[i]!.content as string : "";
      const readBefore = repeatOf(calls[i]!.name, content);
      if (readBefore) {
        results[i] = { ...results[i]!, content: readBefore };
        const row = toolRows[i];
        if (row) row.resultChars = String(results[i]!.content).length;
      }
      const length = JSON.stringify(results[i]).length;
      if (atSizeLimit || size + length > MAYA_REQUEST_CHAR_LIMIT) {
        atSizeLimit = true;
        results[i] = { type: "tool_result", tool_use_id: results[i]!.tool_use_id, is_error: true, content: SIZE_LIMIT_RESULT };
        const row = toolRows[i];
        if (row) row.sizeLimited = true;
      } else if (content.length >= SAME_ANSWER_MIN_CHARS && !readBefore) {
        alreadyRead.set(content, calls[i]!.name);
        readByTool.set(calls[i]!.name, [...(readByTool.get(calls[i]!.name) ?? []), content]);
      }
      size += JSON.stringify(results[i]).length;
    }
    if (atSizeLimit) console.warn(`[Maya] size limit reached after ${step + 1} steps; answering with what was read`);
    messages.push({ role: "user", content: results });
  }
}

/** Where Maya's reply goes: the same thread, or the main chat; a quote of the message when the chat has moved on since. */
export function replyPlacement(message: ChatRow, newerInChannel: number): { threadParentId: number | null; quote: boolean } {
  if (message.threadParentId) return { threadParentId: message.threadParentId, quote: false };
  return { threadParentId: null, quote: newerInChannel > 0 };
}

export type MayaPostDeps = {
  broadcast(event: string, data: Record<string, unknown>): void;
  push(input: { title: string; body: string; tag: string; url: string; playSound: boolean }): Promise<unknown> | void;
};

async function newerMainMessages(db: Db, message: ChatRow): Promise<number> {
  const rows = await db.select({ id: opsChatMessages.id }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, message.channel ?? COMMAND), isNull(opsChatMessages.threadParentId), isNull(opsChatMessages.dmThread), gt(opsChatMessages.id, message.id))).limit(1);
  return rows.length;
}

/** AI teammates' first names (Maya and every board's three): an "@Maya" is never turned into a person's tag. */
const AI_TEAMMATE_NAMES = new Set([MAYA_NAME, ...Object.values(BOARD_TEAM_ROSTER).flatMap((board) => board.team.map((member) => member.name))].map((name) => name.toLowerCase()));

/**
 * Real tags (owner, 2026-12-19: "it has to be a real tag", blue, with the notification, in everything the teammates post):
 * the chat's tag is @ and the person's full name, as the @ suggestions write it. A teammate's "@Rohan" becomes
 * "@Rohan Gilkes" when exactly one person on the team has that first name; anything else is left as written.
 */
export function realTags(body: string, people: readonly string[]): string {
  const byFirst = new Map<string, Set<string>>();
  for (const raw of people) {
    const name = (raw ?? "").trim().replace(/\s+/g, " ");
    if (!name.includes(" ")) continue;
    const first = name.split(" ")[0].toLowerCase();
    if (AI_TEAMMATE_NAMES.has(first)) continue;
    const names = byFirst.get(first) ?? new Set<string>();
    names.add(name);
    byFirst.set(first, names);
  }
  if (!byFirst.size) return body;
  return body.replace(/(^|[^\w@])@([A-Za-z][A-Za-z'-]*)(?![A-Za-z0-9])/g, (whole: string, before: string, first: string, offset: number) => {
    const names = byFirst.get(first.toLowerCase());
    if (!names || names.size !== 1) return whole;
    const [full] = Array.from(names);
    const rest = full.slice(full.indexOf(" ")).toLowerCase();
    if (body.slice(offset + whole.length, offset + whole.length + rest.length).toLowerCase() === rest) return whole;
    return `${before}@${full}`;
  });
}

/** The people who can be tagged: the active team (the chat's own list) and the person who asked. */
export async function taggablePeople(db: Db, message: ChatRow): Promise<string[]> {
  const people = [message.authorName];
  try {
    const rows = await db.select({ name: agents.name }).from(agents).where(eq(agents.isActive, 1));
    if (Array.isArray(rows)) people.push(...rows.map((row: { name: string | null }) => row.name ?? ""));
  } catch (error) {
    console.warn("[Maya] team names for tags unavailable:", error instanceof Error ? error.message : error);
  }
  return people;
}

/** Posts as Maya (or the board's teammate), like a person's message: same table, same live update and the same phone
 * notification, in the chat the message was written in. */
export async function postMayaMessage(db: Db, message: ChatRow, body: string, deps: MayaPostDeps, metadata: Record<string, unknown> | null, teammate: Teammate = MAYA_TEAMMATE,
  options: { quote?: boolean; mediaUrl?: string | null; channel?: string } = {}): Promise<number> {
  body = realTags(body, await taggablePeople(db, message));
  // options.channel: a post on another board when someone asked for it (owner-approved 2026-12-20): a new message in that
  // board's main chat. options.quote false: a plain message (no quote of the request), still in the request's thread (owner,
  // 2026-12-19, for the message after a call: "just be their regular message format").
  const elsewhere = options.channel !== undefined;
  const placement = elsewhere ? { threadParentId: null, quote: false }
    : options.quote === false ? { threadParentId: message.threadParentId ?? null, quote: false }
    : replyPlacement(message, message.threadParentId ? 0 : await newerMainMessages(db, message));
  const channel = elsewhere ? options.channel! : teammate.channel;
  const [insert] = await db.insert(opsChatMessages).values({
    channel, authorName: teammate.name, authorRole: "agent", body,
    metadata: metadata ? JSON.stringify(metadata) : null,
    // PDFs the teammate attached (./documents), in the chat's own file list.
    ...(options.mediaUrl ? { mediaUrl: options.mediaUrl } : {}),
    threadParentId: placement.threadParentId,
    ...(placement.quote ? { replyToId: message.id, replyToBody: message.body.slice(0, 512), replyToAuthor: message.authorName } : {}),
  });
  const id = Number((insert as { insertId?: number })?.insertId ?? 0);
  deps.broadcast("new_message", { channel, threadParentId: placement.threadParentId ?? undefined });
  try {
    // The same title and tag a person's message in that chat gets (opsChat.sendMessage).
    await deps.push({ title: `${teammate.name} · ${channel === COMMAND ? "Command Chat" : `#${channel}`}`, body: body.length > 120 ? `${body.slice(0, 117)}...` : body,
      tag: `ops-msg-${channel}`, url: "/ops-chat", playSound: true });
  } catch { /* a phone notification never changes the outcome */ }
  return id;
}

/** The actions of a failed turn that did go through, as saved on its failure note (metadata.doneBeforeFailure). */
export function doneBeforeFailure(metadata: string | null | undefined): string[] {
  if (!metadata) return [];
  try {
    const parsed = JSON.parse(metadata) as { doneBeforeFailure?: unknown };
    return Array.isArray(parsed.doneBeforeFailure) ? parsed.doneBeforeFailure.filter((line): line is string => typeof line === "string" && line.trim() !== "") : [];
  } catch { return []; }
}

/** How many done actions the note itself lists; the rest are counted ("and 3 more"). The full list stays in its metadata. */
const FAILURE_NOTE_DONE_SHOWN = 8;

/** The failure note's words: unchanged when nothing was done; otherwise it also says what was already done
 * (owner-approved 2026-12-23), so nobody asks for it again thinking nothing happened. */
export function failureNoteBody(teammate: Teammate, reason: string | undefined, done: string[]): string {
  const base = failedText(teammate, reason);
  if (!done.length) return base;
  const shown = done.slice(0, FAILURE_NOTE_DONE_SHOWN).map((line) => (line.length > 90 ? `${line.slice(0, 87)}...` : line));
  const more = done.length > shown.length ? `, and ${done.length - shown.length} more` : "";
  return `${base} Already done before it stopped: ${shown.join("; ")}${more}.`;
}

/** The note under the message when her AI failed (a system note, never written as if Maya said it). Actions that went
 * through before the failure are listed on it and saved with it (owner-approved 2026-12-23). */
export async function postMayaFailure(db: Db, message: ChatRow, deps: MayaPostDeps, teammate: Teammate = MAYA_TEAMMATE, reason?: string,
  actions: MayaActionRecord[] = []): Promise<void> {
  const done = actions.filter((action) => action.ok && action.summary.trim()).map((action) => action.summary.trim());
  await db.insert(opsChatMessages).values({
    channel: teammate.channel, authorName: teammate.name, authorRole: "system", body: failureNoteBody(teammate, reason, done), quickAction: MAYA_FAILED_ACTION,
    ...(done.length ? { metadata: JSON.stringify({ doneBeforeFailure: done }) } : {}),
    threadParentId: message.threadParentId ?? null, replyToId: message.id, replyToBody: message.body.slice(0, 512), replyToAuthor: message.authorName,
  });
  deps.broadcast("new_message", { channel: teammate.channel, threadParentId: message.threadParentId ?? undefined });
}

/** Maya's note word for word; a board teammate's says their name. When the reason is a known one, the note says it in
 * plain words (owner-approved 2026-12-21); otherwise it is unchanged. */
export function failedText(teammate: Teammate, reason?: string): string {
  const plain = plainFailureReason(reason);
  if (plain) return `${teammate.name} couldn't answer this one (${plain}).`;
  return teammate.name === MAYA_NAME ? MAYA_FAILED_TEXT : `${teammate.name} couldn't answer this one (the AI call failed).`;
}

/** The reasons a person can act on, in plain words; null for any other reason (the note stays as it was). */
export function plainFailureReason(reason: string | undefined): string | null {
  if (!reason) return null;
  if (/prompt is too long|too many tokens|context (window|length)|request_too_large|request too large|\b413\b/i.test(reason)) {
    return "the request was too big: ask about fewer customers or a shorter period";
  }
  if (reason === "the answer was cut off") return "the answer was too long to finish: ask for a shorter answer";
  if (reason === "the AI declined to answer") return "the AI declined to answer";
  if (reason === UNEXPECTED_FAILURE) return "something broke on our side while answering: try again in a minute";
  return null;
}

export async function mayaSwitchOn(read?: (key: string, fallback: string) => Promise<string>): Promise<boolean> {
  try {
    const value = await (read ?? (await import("../settingsRouter")).getSetting)(MAYA_SWITCH_SETTING, "true");
    return value.trim() !== "false";
  } catch { return true; }
}

export type MayaDeps = MayaPostDeps & {
  switchOn(): Promise<boolean>;
  client(): MayaClient | null;
  model: string;
  /** AI cost Phase 3: each job's choice in Settings → AI models (live app). Left out (tests): everything uses `model`. */
  models?(key: AiFunctionKey): Promise<AiModelChoice>;
  /** Builds the system prompt (the teammate's instructions + Instinct's reading rules + company knowledge). */
  system(teammate: Teammate): Promise<SystemPrompt>;
  tools(message: ChatRow, teammate: Teammate): Promise<MayaTools>;
  /** Timers (owner-approved 2026-12-20, ./timers): started in the app once the reply that holds them is posted. */
  armTimers?(messageId: number, timers: AgentTimer[]): void;
  /** Shows the teammate typing in `channelKey` until the returned stop() (owner-approved 2026-12-20, ../chatTyping). */
  typing?(channelKey: string, name: string, board?: string | null): AgentTyping;
  /** Working on a card with no typing line: only their photo at the top of the board (owner-approved 2026-12-23). */
  working?(board: string, name: string): AgentTyping;
  /** Board memory (owner-approved 2026-12-21, ./boardMemory): what happened on the teammate's board lately, read before
   * they answer. `rows` is the conversation they are answering (left out of the recent activity). */
  /** `focus` (a card's work, AI cost Phase 1): only the activity about this card and this customer; the rest is a board_history away. */
  boardContext?(message: ChatRow, teammate: Teammate, rows: ChatRow[], focus?: import("./boardMemory").ActivityFocus): Promise<string | null>;
};

/** Puts the board's recent activity (./boardMemory) in front of the first message the teammate reads (a person's turn). */
export function withRecentActivity(turns: Anthropic.MessageParam[], block: string | null): Anthropic.MessageParam[] {
  if (!block || !turns.length || turns[0].role !== "user" || typeof turns[0].content !== "string") return turns;
  return [{ ...turns[0], content: `${block}\n\n${turns[0].content}` }, ...turns.slice(1)];
}

/** The recent board activity for this answer, or null. Never stops the answer. */
async function recentActivityFor(deps: MayaDeps, message: ChatRow, teammate: Teammate, rows: ChatRow[]): Promise<string | null> {
  if (!deps.boardContext) return null;
  try { return await deps.boardContext(message, teammate, rows); } catch (error) {
    console.warn(`[${teammate.name}] recent board activity unavailable:`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** While they type, what they're doing: the label for each tool as it starts (./doingLabels). Display only. */
export function showDoing(typing: AgentTyping): (name: string, input: Record<string, unknown>) => void {
  return (name, input) => { const label = doingLabel(name, input); if (label) typing.doing?.(label); };
}

/** The teammate "types" where their reply will appear while they work on it; stop() once it (or the failure note) posts. */
function startTyping(deps: MayaDeps, message: ChatRow, teammate: Teammate): AgentTyping {
  try {
    return deps.typing?.(agentTypingKey(message, teammate.channel), teammate.name, teammate.channel) ?? (() => undefined);
  } catch {
    return () => undefined;
  }
}
/** afterReply: work the tools left for after the teammate's reply is posted (a call: owner, 2026-12-19, "post the response
 * first and then call"). */
export type MayaTools = { definitions: Anthropic.Tool[]; run: MayaToolRunner; afterReply?: () => Promise<void>;
  /** The recipient check for this turn (./recipientCheck): words held on a card are checked the same way before they wait. */
  recipients?: import("./recipientCheck").RecipientCheck;
  /** Invoice cards under the reply (owner-approved 2026-12-25): { invoiceSetup: { id } } and/or { invoicePerson: { search } }. */
  invoiceCards?: () => Record<string, unknown> | null;
  /** The steps of a plan the teammate wrote this turn (./plans): posted under their reply, to be OK'd. */
  planProposal?: () => string[] | null;
  /** The plan the teammate finished this turn: its checklist, all ticked, goes under their reply. */
  finishedPlan?: () => AgentPlan | null;
  /** The PDFs the teammate attached this turn (./documents): in the reply's file list. */
  documents?: () => string | null;
  /** The same PDFs with their names (./cardSends: a card's waiting email keeps them). */
  attached?: () => Array<{ url: string; name: string }>;
  /** A cleaning's before/after photos attached to the reply (./cleaningPhotos). */
  photos?: () => Record<string, unknown> | null;
  /** The "Leads right now" card under the reply (show_lead_pipeline, ../leads/leadPipelineToday). */
  leadPipeline?: () => { date: string } | null;
  /** The "Follow-ups right now" card under the reply (show_follow_ups, ../leads/followUpBoard). */
  followUps?: () => { atMs: number } | null;
  /** The Money Desk cards under the reply (show_money_desk, ../money/moneyDeskBoard). */
  moneyDesk?: () => Record<string, unknown> | null;
  /** The "Today's jobs" card under the reply (show_todays_jobs, ../todaysJobsCard). */
  todaysJobs?: () => { date: string; askedBy: string } | null;
  /** The report card under the reply (show_report, ./reportCard): its numbers, as taken from this turn's lookups. */
  report?: () => Report | null;
  /** The cards the teammate picked this turn with show_records (./meetingCards): kept with the reply for the meeting screen. */
  cards?: () => CardPick[];
  /** The timers the teammate set this turn (set_timer, ./timers): saved on their reply. */
  timers?: () => AgentTimer[];
  /** The group text drafted this turn (owner-approved 2026-12-23): its card shows under the reply. */
  groupText?: () => number | null;
  /** Links the group text card(s) once the reply (or, with null, the failure note) is posted; with send, they start sending
   * (owner, 2026-12-28: a group text the person asked for goes out without a second press). */
  placeGroupTexts?: (replyId: number | null, options?: { send?: boolean }) => Promise<void> };

/**
 * Plans (owner-approved 2026-12-19, ./plans): the person who asked answers the plan (their OK, or an answer the teammate
 * asked for) with a plain message right after the teammate's, as people do; no tag or Reply needed. Main chat only (in a
 * thread the thread rules already apply).
 */
async function planFollowUpTeammate(db: Db, message: ChatRow): Promise<Teammate | null> {
  if (message.threadParentId || message.replyToId || message.dmThread || message.cleanerJobId != null) return null;
  if (message.authorRole === "system" || message.authorRole === "agent" || message.quickAction === MAYA_FAILED_ACTION || !message.body.trim()) return null;
  const channel = message.channel ?? COMMAND;
  const candidates = channel === COMMAND ? [MAYA_TEAMMATE] : boardChatTeammates(channel);
  if (!candidates.length) return null;
  const rows = await db.select(SELECT).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, channel), isNull(opsChatMessages.threadParentId), isNull(opsChatMessages.dmThread), lt(opsChatMessages.id, message.id)))
    .orderBy(desc(opsChatMessages.id)).limit(1);
  const previous = (Array.isArray(rows) ? rows[0] : undefined) as ChatRow | undefined;
  const teammate = candidates.find((mate) => isTeammateMessage(previous, mate.name));
  if (!teammate) return null;
  const active = await activePlanFor(db, { channel, threadParentId: null }, teammate.name);
  return active && active.plan.requester === message.authorName ? teammate : null;
}

/** What the teammate reads: the message's thread or quote-reply chain and, when they have a plan in progress for the
 * person who wrote it (main chat), the plan's own conversation and what was said since (their OK, updates, call results). */
/** How far back a teammate's failed turns that already did things are shown to them in the main chat. */
export const FAILED_WORK_LOOKBACK_MS = 6 * 60 * 60 * 1000;

/** This teammate's recent failure notes in this chat that list work already done (owner-approved 2026-12-23), newest 5.
 * They're added to what the teammate reads, so a new message asking again ("did you fail? text them again") never repeats it. */
async function recentFailedWork(db: Db, message: ChatRow, teammate: Teammate): Promise<ChatRow[]> {
  try {
    const rows = await db.select(SELECT).from(opsChatMessages)
      .where(and(eq(opsChatMessages.channel, teammate.channel), isNull(opsChatMessages.threadParentId), isNull(opsChatMessages.dmThread),
        eq(opsChatMessages.quickAction, MAYA_FAILED_ACTION), eq(opsChatMessages.authorName, teammate.name), lt(opsChatMessages.id, message.id)))
      .orderBy(desc(opsChatMessages.id)).limit(5) as ChatRow[];
    const since = ms(message.createdAt) - FAILED_WORK_LOOKBACK_MS;
    return (Array.isArray(rows) ? rows : []).filter((row) => ms(row.createdAt) >= since && doneBeforeFailure(row.metadata).length > 0);
  } catch { return []; }
}

async function conversationFor(db: Db, message: ChatRow, teammate: Teammate): Promise<ChatRow[]> {
  const base = await readMayaConversation(db, message);
  if (message.threadParentId) return base;
  const failedWork = await recentFailedWork(db, message, teammate);
  const merged = (...lists: ChatRow[][]) => {
    const byId = new Map<number, ChatRow>();
    for (const row of lists.flat()) byId.set(row.id, row);
    return Array.from(byId.values()).sort((a, b) => a.id - b.id);
  };
  const active = await activePlanFor(db, { channel: teammate.channel, threadParentId: null }, teammate.name).catch(() => null);
  if (!active || (active.plan.requester !== message.authorName)) return failedWork.length ? merged(failedWork, base) : base;
  const planRow = await readRow(db, active.row.id);
  if (!planRow) return failedWork.length ? merged(failedWork, base) : base;
  const before = await readMayaConversation(db, planRow);
  const since = await messagesSincePlan<ChatRow>(db, SELECT, { ...active.row, requestId: active.plan.requestId }, [teammate.name, active.plan.requester]);
  return merged(before, since, failedWork, base);
}

/** A last line "Done: <2 to 5 words>" taken off the reply as the green done line's title (display only). Only the last line,
 * at most 60 characters; anything else stays in the message exactly as written. */
export function splitDoneTitle(text: string): { text: string; title: string | null } {
  const match = /\n?[ \t]*\**Done:\**[ \t]*([^\n]{1,60}?)[ \t.]*$/.exec(text);
  if (!match || !match[1]!.trim()) return { text, title: null };
  const rest = text.slice(0, match.index).trimEnd();
  if (!rest) return { text, title: null };
  return { text: rest, title: match[1]!.replace(/\*+$/, "").trim() };
}

/** A reply with the "Leads right now" card (owner, 2026-12-24: "can they just put the 1 line intro of the leads and then a
 * second message with the summary"): the first paragraph goes with the card, the rest is a second message. */
export function splitLeadPipelineReply(text: string): { intro: string; rest: string } {
  const trimmed = text.trim();
  const at = trimmed.search(/\n[ \t]*\n/);
  if (at < 0) return { intro: trimmed, rest: "" };
  return { intro: trimmed.slice(0, at).trim(), rest: trimmed.slice(at).trim() };
}

/** Posts the teammate's reply; with a plan written this turn, the reply carries the checklist (and replaces their older
 * plan still in progress here). With a plan finished this turn, the reply shows that plan's checklist, all ticked (owner,
 * 2026-12-19: "the after ui should just be the before ui with the boxes with green checks"). */
async function postReply(db: Db, message: ChatRow, teammate: Teammate, text: string, deps: MayaPostDeps, actions: MayaActionRecord[], proposal: string[] | null,
  options: { quote?: boolean; cardSend?: Record<string, unknown> | null; mediaUrl?: string | null; photos?: Record<string, unknown> | null; leadPipeline?: { date: string } | null; followUps?: { atMs: number } | null; moneyDesk?: Record<string, unknown> | null; todaysJobs?: { date: string; askedBy: string } | null; report?: Report | null; cards?: CardPick[]; timers?: AgentTimer[]; groupText?: number | null; invoiceCards?: Record<string, unknown> | null } = {}, finished: AgentPlan | null = null): Promise<number> {
  // The "Done: …" title goes on the green done line, not in the message (owner, 2026-12-23: "a bit of context on the green bar").
  const done = splitDoneTitle(text);
  text = done.text;
  const metadata: Record<string, unknown> = actions.length ? { mayaActions: actions } : {};
  if (actions.length && done.title) metadata.doneTitle = done.title;
  // When they were asked (owner-approved 2026-12-23): the green "done" line under the reply says how long it took. Display only.
  const askedAt = new Date(message.createdAt as string | number | Date).getTime();
  if (actions.length && Number.isFinite(askedAt)) metadata.requestAt = askedAt;
  if (options.cards?.length) metadata.meetingCards = options.cards;
  // A cleaning's before/after photos the teammate attached (owner-approved 2026-12-23, ./cleaningPhotos): the board shows a card.
  if (options.photos) metadata.cleaningPhotos = options.photos;
  // "Leads right now" (owner-approved 2026-12-24): the board shows the live card, which reads today's leads itself.
  if (options.leadPipeline) metadata.leadPipeline = options.leadPipeline;
  // "Follow-ups right now" (owner-approved 2026-12-24): the board shows the live card, which reads the follow-ups itself.
  if (options.followUps) metadata.followUps = options.followUps;
  // Money Desk on request (owner, 2026-12-25: "Add post on request"): the board shows the Money Desk cards under the reply.
  if (options.moneyDesk) metadata.moneyDeskCard = options.moneyDesk;
  // "Today's jobs" (owner, 2026-12-26): the board shows the live card, which reads today's jobs itself.
  if (options.todaysJobs) metadata.todaysJobs = options.todaysJobs;
  // A report card (owner-approved 2026-12-28, ./reportCard): the board draws it under the reply.
  if (options.report) metadata.report = options.report;
  if (options.timers?.length) metadata.agentTimers = options.timers;
  // New words for a card's message, waiting for a click (owner, 2026-12-30, ./cardSends).
  if (options.cardSend) metadata.cardSend = options.cardSend;
  if (options.groupText) metadata.groupText = { id: options.groupText };
  // Invoice cards (owner-approved 2026-12-25, ../invoiceSchedules): a set-up waiting for Confirm, one person's invoices.
  if (options.invoiceCards) Object.assign(metadata, options.invoiceCards);
  if (finished && !proposal) metadata.agentPlanDone = { steps: finished.steps };
  if (!proposal && (options.leadPipeline || options.followUps || options.moneyDesk || options.todaysJobs)) {
    const { intro, rest } = splitLeadPipelineReply(text);
    if (intro && rest) {
      const id = await postMayaMessage(db, message, intro, deps, metadata, teammate, options);
      await postMayaMessage(db, message, rest, deps, null, teammate, { quote: false });
      return id;
    }
  }
  if (!proposal) {
    // A thread reply in parts (owner-approved 2026-12-27, threads only): the thread draws the facts and the "Needs you" box.
    // The words stay as written.
    const parts = message.threadParentId ? readPostParts(text) : null;
    if (parts) metadata.postParts = parts;
    return postMayaMessage(db, message, text, deps, Object.keys(metadata).length ? metadata : null, teammate, options);
  }
  const older = await activePlanFor(db, { channel: teammate.channel, threadParentId: message.threadParentId ?? null }, teammate.name).catch(() => null);
  if (older) await savePlan(db, older.row, { ...older.plan, state: "replaced" }, deps.broadcast).catch(() => undefined);
  const plan = newPlan(realTags(text, await taggablePeople(db, message)), proposal, message.authorName, older?.plan.requestId ?? message.id);
  return postMayaMessage(db, message, planBody(plan), deps, { ...metadata, agentPlan: plan }, teammate, options);
}

/** Starts the timers saved on a reply just posted (in the app; the every-minute job is the safety net). Never throws. */
function armReplyTimers(deps: MayaDeps, replyId: number, timers: AgentTimer[] | undefined): void {
  if (!replyId || !timers?.length || !deps.armTimers) return;
  try { deps.armTimers(replyId, timers); } catch (error) { console.warn("[Maya timers] not started in the app:", error instanceof Error ? error.message : error); }
}

/**
 * The AI teammates with these names where the message was written: this chat's own (Maya in Command Chat, the board's team
 * on a board); in a thread also any board's teammate, with their home board's tools and limits (as before).
 */
async function teammatesNamed(message: ChatRow, names: readonly string[]): Promise<Teammate[]> {
  const channel = message.channel ?? COMMAND;
  const found: Teammate[] = [];
  for (const name of names) {
    let mate: Teammate | null = channel === COMMAND ? (name === MAYA_NAME ? MAYA_TEAMMATE : null)
      : boardChatTeammates(channel).find((member) => member.name === name) ?? null;
    if (!mate && message.threadParentId && BOARD_TEAMMATE_NAMES.includes(name)) {
      const { handoffTeammate } = await import("./handoffs");
      mate = handoffTeammate(name) ?? anyBoardTeammate(name);
    }
    if (mate && !found.some((other) => other.name === mate!.name)) found.push(mate);
  }
  return found;
}

/** Runs after a Command Chat or board message is saved (in the background: sending a message never waits for the AI). Each
 * teammate it is for answers in turn (two tagged teammates answer one after the other, like two people would). */
export async function answerAsMaya(db: Db, messageId: number, deps: MayaDeps): Promise<"answered" | "failed" | "skipped"> {
  const message = await readRow(db, messageId);
  if (!message) return "skipped";
  if (message.cleanerJobId != null || message.dmThread) return "skipped";
  if ((message.channel ?? COMMAND) !== COMMAND && !BOARD_TEAM_ROSTER[message.channel ?? ""]) return "skipped";
  const repliedTo = message.replyToId ? await readRow(db, message.replyToId) : null;
  let threadSoFar: ChatRow[] | undefined;
  if (message.threadParentId) {
    const threadParent = await readRow(db, message.threadParentId);
    const earlier = (await threadRows(db, message.threadParentId)).filter((row) => row.id < message.id);
    threadSoFar = [...(threadParent ? [threadParent] : []), ...earlier];
  }
  // Who it is for is decided here, in code, before any AI call (owner, 2027-01-01, boardAddressee): a message for people,
  // or staff talking among themselves, wakes no AI teammate.
  const to = boardAddressee(message, { repliedTo, threadRows: threadSoFar, people: await boardPeople(db) });
  let teammates: Teammate[] = [];
  if (to.to === "ai") teammates = await teammatesNamed(message, to.names);
  else if (to.to === "nobody" && !message.threadParentId) {
    // Plans (owner-approved 2026-12-19): the person's answer right after the plan in the main chat. Never one for people.
    const planMate = await planFollowUpTeammate(db, message).catch(() => null);
    if (planMate) teammates = [planMate];
  }
  if (!teammates.length) return "skipped";
  if (!await deps.switchOn()) return "skipped";
  let outcome: "answered" | "failed" = "answered";
  for (const teammate of teammates) {
    if (await answerAs(db, message, teammate, deps) === "failed") outcome = "failed";
  }
  return outcome;
}

/**
 * Add teammate (owner-approved 2026-12-23): right after "Grant joined the thread", Grant reads the thread and answers its
 * latest message from a person (the first message when nobody has replied yet). Nothing when that message is already
 * answered by them, or when the line is not a join line.
 */
export async function answerThreadJoin(db: Db, lineId: number, deps: MayaDeps): Promise<"answered" | "failed" | "skipped"> {
  const line = await readRow(db, lineId);
  const event = threadTeammateEvent(line?.metadata ?? null);
  if (!line || !event || event.action !== "joined" || !line.threadParentId) return "skipped";
  const parent = await readRow(db, line.threadParentId);
  if (!parent || parent.cleanerJobId != null || parent.dmThread) return "skipped";
  // On a Command Chat card a board teammate can be added too (owner, 2026-12-28).
  const teammate = parent.channel === COMMAND
    ? (event.name === MAYA_NAME ? MAYA_TEAMMATE : anyBoardTeammate(event.name))
    : boardChatTeammates(parent.channel).find((mate) => mate.name === event.name) ?? anyBoardTeammate(event.name);
  if (!teammate) return "skipped";
  const spoken = [parent, ...(await threadRows(db, parent.id)).filter((row) => row.id < line.id && !threadTeammateEvent(row.metadata))];
  const last = spoken[spoken.length - 1];
  if (isTeammateMessage(last, teammate.name)) return "skipped";
  let target: ChatRow | null = null;
  for (let index = spoken.length - 1; index >= 0; index -= 1) {
    const row = spoken[index];
    if (row.authorRole !== "agent" && row.authorRole !== "system" && row.body.trim()) { target = row; break; }
  }
  if (!target) return "skipped";
  if (!await deps.switchOn()) return "skipped";
  // The answer goes in the thread even when the message it answers is the thread's first message.
  const inThread: ChatRow = target.threadParentId ? target : { ...target, threadParentId: parent.id };
  return answerAs(db, inThread, teammate, deps);
}

/** The reason given when something unexpected broke while a teammate was answering (the error itself is in the log). */
export const UNEXPECTED_FAILURE = "unexpected error";

async function answerAs(db: Db, message: ChatRow, teammate: Teammate, deps: MayaDeps): Promise<"answered" | "failed"> {
  const stopTyping = startTyping(deps, message, teammate);
  // Never silent (owner-approved 2026-12-23): anything unexpected that stops the answer before the reply or the failure note
  // is posted still puts the failure note under the message. The error itself goes to the log only.
  const progress = { posted: false };
  try { return await answerWhileTyping(db, message, teammate, deps, stopTyping, progress); }
  catch (error) {
    const who = teammate.name === MAYA_NAME && teammate.channel === COMMAND ? "[Maya]" : `[${teammate.name} on #${teammate.channel}]`;
    console.error(`${who} stopped on message ${message.id}:`, error instanceof Error ? error.stack ?? error.message : error);
    stopTyping();
    if (!progress.posted) await postMayaFailure(db, message, deps, teammate, UNEXPECTED_FAILURE).catch((noteError) => console.error(`${who} failure note not saved:`, noteError));
    return "failed";
  } finally { stopTyping(); }
}

async function answerWhileTyping(db: Db, message: ChatRow, teammate: Teammate, deps: MayaDeps, stopTyping: AgentTyping,
  progress: { posted: boolean } = { posted: false }): Promise<"answered" | "failed"> {
  const who = teammate.name === MAYA_NAME && teammate.channel === COMMAND ? "[Maya]" : `[${teammate.name} on #${teammate.channel}]`;
  const startedAt = Date.now();
  const fail = async (reason: string, actions: MayaActionRecord[] = []) => {
    console.warn(`${who} could not answer message ${message.id}: ${reason}${actions.length ? `; done before that: ${actions.map((a) => `${a.tool}:${a.ok ? "ok" : "failed"}`).join(", ")}` : ""}`);
    progress.posted = true;
    stopTyping();
    await postMayaFailure(db, message, deps, teammate, reason, actions).catch((error) => console.error(`${who} failure note not saved:`, error));
    return "failed" as const;
  };
  const client = deps.client();
  if (!client) return fail("no Claude key is set");
  let system: SystemPrompt;
  try { system = await deps.system(teammate); } catch (error) { return fail(`instructions unavailable: ${error instanceof Error ? error.message : String(error)}`); }
  /** The open card this thread is on: what waits there for a click goes out once, by the button or by a yes here. */
  let openCard: ChatRow | null = null;
  if (message.threadParentId) {
    system = withOwnInstructions(system, THREAD_POST_PARTS);
    // "I handled it" in an open card's thread closes the card in their name (./cardFollowUp).
    const [{ cardThreadNote }, { FOLLOW_THROUGH_AGENTS }, parent] = await Promise.all([import("./cardFollowUp"), import("./followThrough"), readRow(db, message.threadParentId).catch(() => null)]);
    const note = parent?.quickAction && parent.quickAction in FOLLOW_THROUGH_AGENTS && message.authorRole !== "system" ? cardThreadNote(parent, message.authorName) : null;
    if (note && parent) {
      openCard = parent;
      const { waitingSends, waitingSendsNote } = await import("./cardSends");
      const waits = waitingSendsNote(await waitingSends(db, parent.id).catch(() => []), true);
      system = withOwnInstructions(system, waits ? `${note}\n\n${waits}` : note);
    }
  }
  const rows = await conversationFor(db, message, teammate);
  const conversation = withRecentActivity(conversationTurns(rows, teammate), await recentActivityFor(deps, message, teammate, rows));
  let tools: MayaTools;
  try { tools = await deps.tools(message, teammate); } catch (error) { return fail(`tools unavailable: ${error instanceof Error ? error.message : String(error)}`); }
  const sends = openCard ? (await import("./cardSends")).threadSends(db, message, openCard, tools) : null;
  const { RUN_TOGETHER } = await import("./tools");
  const pick = await chosenModel(deps, "board_answer");
  // "Haiku works, Sonnet for hard cases" (owner-approved 2027-01-01) when chosen in Settings → AI models.
  const result = await runMayaTurn({ client, model: pick.model, ...pickRouting(pick, (name: string) => RUN_TOGETHER.has(name)),
    system, tools: tools.definitions, conversation, runTool: sends?.run ?? tools.run, onTool: showDoing(stopTyping),
    together: (name) => RUN_TOGETHER.has(name), usageTag: { source: "board_answer", agent: teammate.name, refId: message.id } });
  // A call the teammate started still goes ahead after their reply (or the failure note) is posted, as it did before.
  const after = async () => { try { await tools.afterReply?.(); } catch (error) { console.error(`${who} after-reply work stopped:`, error instanceof Error ? error.message : error); } };
  if (!result.ok) { const failed = await fail(result.reason, result.actions); await tools.placeGroupTexts?.(null); await after(); return failed; }
  const timers = tools.timers?.();
  stopTyping();
  const replyId = await postReply(db, message, teammate, result.text, deps, result.actions, tools.planProposal?.() ?? null, { cardSend: await sends?.place(teammate.name) ?? null, mediaUrl: tools.documents?.() ?? null, photos: tools.photos?.() ?? null, leadPipeline: tools.leadPipeline?.() ?? null, followUps: tools.followUps?.() ?? null, moneyDesk: tools.moneyDesk?.() ?? null, todaysJobs: tools.todaysJobs?.() ?? null, report: tools.report?.() ?? null, cards: tools.cards?.(), timers, groupText: tools.groupText?.() ?? null, invoiceCards: tools.invoiceCards?.() ?? null }, tools.finishedPlan?.() ?? null);
  progress.posted = true;
  await tools.placeGroupTexts?.(replyId, { send: true });
  armReplyTimers(deps, replyId, timers);
  await after();
  // Your OK closes the card (owner-approved 2026-12-29): the message a person just OK'd in a card's thread went out.
  if (message.threadParentId && result.actions.length) await (await import("./followThrough")).closeAfterApprovedText(db, message, teammate, result.actions, deps);
  console.info(`${who} answered message ${message.id} in ${Date.now() - startedAt} ms (${result.steps} AI calls, ${result.actions.length} actions, ${result.usage.inputTokens} in / ${result.usage.outputTokens} out tokens)`);
  return "answered";
}

/**
 * After a call in a running plan (owner-approved 2026-12-19, ./plans): the teammate is woken with how the call went and
 * carries on with the next steps, then posts what they did (a plain message, like their call result). Never throws.
 */
export async function continueAfterCall(db: Db, message: ChatRow, teammate: Teammate, deps: MayaDeps, note: string): Promise<"answered" | "failed" | "skipped"> {
  const who = `[${teammate.name} plan]`;
  let stopTyping: AgentTyping = () => undefined;
  try {
    if (!await deps.switchOn()) return "skipped";
    stopTyping = startTyping(deps, message, teammate);
    const client = deps.client();
    if (!client) { console.warn(`${who} no Claude key is set; the plan stops after the call.`); return "failed"; }
    const system = await deps.system(teammate);
    const rows = await conversationFor(db, message, teammate);
    const turns = withRecentActivity(conversationTurns(rows, teammate), await recentActivityFor(deps, message, teammate, rows));
    const last = turns[turns.length - 1];
    if (last && last.role === "user") last.content = `${last.content as string}\n\n${note}`;
    else turns.push({ role: "user", content: note });
    const tools = await deps.tools(message, teammate);
    const pick = await chosenModel(deps, "board_answer");
    const { RUN_TOGETHER } = await import("./tools");
    const result = await runMayaTurn({ client, model: pick.model, ...pickRouting(pick, (name: string) => RUN_TOGETHER.has(name)),
      system, tools: tools.definitions, conversation: turns, runTool: tools.run, onTool: showDoing(stopTyping),
      usageTag: { source: "plan_step", agent: teammate.name, refId: message.id } });
    const after = async () => { try { await tools.afterReply?.(); } catch (error) { console.error(`${who} after-reply work stopped:`, error instanceof Error ? error.message : error); } };
    if (!result.ok) {
      console.warn(`${who} could not carry on after the call: ${result.reason}`);
      stopTyping();
      await postMayaFailure(db, message, deps, teammate, result.reason, result.actions).catch(() => undefined);
      await tools.placeGroupTexts?.(null);
      await after();
      return "failed";
    }
    const timers = tools.timers?.();
    stopTyping();
    const replyId = await postReply(db, message, teammate, result.text, deps, result.actions, tools.planProposal?.() ?? null, { quote: false, mediaUrl: tools.documents?.() ?? null, photos: tools.photos?.() ?? null, leadPipeline: tools.leadPipeline?.() ?? null, followUps: tools.followUps?.() ?? null, moneyDesk: tools.moneyDesk?.() ?? null, todaysJobs: tools.todaysJobs?.() ?? null, report: tools.report?.() ?? null, cards: tools.cards?.(), timers, groupText: tools.groupText?.() ?? null, invoiceCards: tools.invoiceCards?.() ?? null }, tools.finishedPlan?.() ?? null);
    await tools.placeGroupTexts?.(replyId, { send: true });
    armReplyTimers(deps, replyId, timers);
    await after();
    return "answered";
  } catch (error) {
    console.error(`${who} stopped:`, error instanceof Error ? error.message : error);
    return "failed";
  } finally {
    stopTyping();
  }
}
