/**
 * Command Chat, Slack-style basics (owner-approved 2026-12-12):
 *   - edit and delete your own typed messages (admins may delete any typed message in the command channel);
 *   - search the team chat (command channel, its threads and your own private messages);
 *   - private messages between office staff, readable only by the two people in them.
 *
 * Nothing here changes the database structure. Edits and deletions are recorded in the message's existing
 * `metadata` JSON: the public part (`chatEdit`, `chatDeleted`) tells screens to show "(edited)" or "This message
 * was deleted.", and the private part (`chatAudit`) keeps the earlier wording so nothing is truly lost. The
 * private part is removed from everything sent to a browser (see publicChatMetadata).
 */
import { and, desc, eq, inArray, isNotNull, isNull, like, or } from "drizzle-orm";
import { agents, channelPins, opsChatMessages, opsChatReactions, opsChatReads, users } from "../drizzle/schema";

export const DELETED_MESSAGE_TEXT = "This message was deleted.";
export const COMMAND_CHANNEL = "command";
const MAX_BODY = 4000;
const MAX_KEPT_EDITS = 20;

export type ChatActionErrorCode = "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT";
export class ChatActionError extends Error {
  constructor(readonly code: ChatActionErrorCode, message: string) {
    super(message);
    this.name = "ChatActionError";
  }
}

/** Who is using Command Chat, worked out on the server (never taken from what the browser says). */
export type ChatIdentity = {
  /** Private-message key: the staff member's email (or a name slug when no staff record matches). */
  key: string;
  /** Older private messages were keyed by a slug of the name; they stay readable. */
  legacyKey: string;
  agentId: number | null;
  name: string;
  /** Every name this person's messages may carry (compared without letter case). */
  names: string[];
  /** Admins may delete any typed message in the command channel (not private messages). */
  canModerate: boolean;
};

type AgentSession = { agentId: number; agentName: string; agentEmail: string; isAdmin: boolean } | null;
type OpsCaller = { id: string; name: string; isOwner: boolean; email?: string };
// The Drizzle database; kept loose so tests can pass a small read/write fake.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export function chatSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

/** The same key the existing private messages use: both people's keys, sorted, joined by "::". */
export function dmThreadKey(keyA: string, keyB: string): string {
  return [keyA, keyB].sort().join("::");
}

function uniqueNames(values: Array<string | null | undefined>) {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const value of values) {
    const name = value?.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names;
}

/**
 * The Command Chat page signs in with the staff login, so that session decides who you are. An owner signed in
 * only through the older owner login is matched to their staff record by name, exactly like the existing
 * private-message key lookup (exact name first, then first name).
 */
export async function resolveChatIdentity(db: Db, caller: OpsCaller, getAgentSession: () => Promise<AgentSession>): Promise<ChatIdentity> {
  let session: AgentSession = null;
  try { session = await getAgentSession(); } catch { session = null; }
  if (session) {
    const [agent] = await db.select({ id: agents.id, name: agents.name, email: agents.email, isAdmin: agents.isAdmin, isActive: agents.isActive })
      .from(agents).where(eq(agents.id, session.agentId)).limit(1);
    if (agent && agent.isActive === 1) {
      // When the owner is also signed in, the page posts under the owner's profile name (getMyProfile).
      let ownerName: string | null = null;
      if (caller.isOwner) {
        const [userRow] = await db.select({ name: users.name }).from(users).where(eq(users.openId, caller.id)).limit(1);
        ownerName = userRow?.name?.trim() || null;
      }
      return {
        key: agent.email,
        legacyKey: chatSlug(agent.name),
        agentId: agent.id,
        name: agent.name,
        names: uniqueNames([agent.name, session.agentName, ownerName]),
        canModerate: agent.isAdmin === 1,
      };
    }
  }
  if (caller.isOwner) {
    const [userRow] = await db.select({ name: users.name }).from(users).where(eq(users.openId, caller.id)).limit(1);
    const ownerName = (userRow?.name ?? caller.name ?? "Owner").trim() || "Owner";
    const staff: Array<{ id: number; name: string; email: string; isActive: number }> = await db
      .select({ id: agents.id, name: agents.name, email: agents.email, isActive: agents.isActive }).from(agents);
    const firstName = ownerName.split(/\s+/)[0].toLowerCase();
    const match = staff.find((agent) => agent.name === ownerName)
      ?? staff.find((agent) => agent.isActive === 1 && agent.email && agent.name.toLowerCase().startsWith(firstName));
    if (match) {
      return { key: match.email, legacyKey: chatSlug(match.name), agentId: match.id, name: match.name, names: uniqueNames([match.name, ownerName]), canModerate: true };
    }
    return { key: chatSlug(ownerName), legacyKey: chatSlug(ownerName), agentId: null, name: ownerName, names: [ownerName], canModerate: true };
  }
  // An agent session the middleware accepted but that no longer maps to an active staff record.
  const email = caller.email ?? caller.id;
  return { key: email, legacyKey: chatSlug(caller.name), agentId: null, name: caller.name, names: uniqueNames([caller.name]), canModerate: false };
}

// ── Metadata: public flags vs the private copy of earlier wording ─────────────────────────────────────────────

type ChatMetadata = Record<string, unknown> & {
  chatEdit?: { at: number };
  chatDeleted?: { at: number; by: string };
  chatAudit?: { edits?: Array<{ body: string; at: number; by: string }>; deleted?: { body: string; mediaUrl: string | null; at: number; by: string } };
};

export function parseChatMetadata(raw: string | null | undefined): ChatMetadata | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as ChatMetadata : null;
  } catch {
    return null;
  }
}

/** What a browser may see: everything except the private copy of earlier wording. Untouched otherwise. */
export function publicChatMetadata(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  if (!raw.includes("\"chatAudit\"")) return raw;
  const parsed = parseChatMetadata(raw);
  if (!parsed || !("chatAudit" in parsed)) return raw;
  const { chatAudit: _private, ...rest } = parsed;
  return JSON.stringify(rest);
}

export function chatMessageFlags(raw: string | null | undefined): { editedAt: number | null; deleted: boolean; deletedBy: string | null } {
  const meta = parseChatMetadata(raw);
  return {
    editedAt: typeof meta?.chatEdit?.at === "number" ? meta.chatEdit.at : null,
    deleted: Boolean(meta?.chatDeleted),
    deletedBy: typeof meta?.chatDeleted?.by === "string" ? meta.chatDeleted.by : null,
  };
}

// ── Who may change which message ──────────────────────────────────────────────────────────────────────────

export type ChatMessageRow = {
  id: number;
  channel: string | null;
  dmThread: string | null;
  cleanerJobId: number | null;
  threadParentId: number | null;
  authorName: string;
  authorRole: string;
  body: string;
  mediaUrl: string | null;
  quickAction: string | null;
  metadata: string | null;
};

function sameName(left: string, right: string) {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function isMyMessage(row: Pick<ChatMessageRow, "authorName">, identity: ChatIdentity) {
  return identity.names.some((name) => sameName(name, row.authorName));
}

export function isDmParticipant(dmThread: string | null, identity: ChatIdentity) {
  if (!dmThread) return false;
  const parts = dmThread.split("::");
  return parts.includes(identity.key) || parts.includes(identity.legacyKey);
}

/** Returns null when allowed, or the plain-language reason it is not. */
export function chatChangeBlockedReason(row: ChatMessageRow, identity: ChatIdentity, action: "edit" | "delete"): string | null {
  const inCommand = row.channel === COMMAND_CHANNEL && !row.dmThread && row.cleanerJobId === null;
  const inMyDm = !row.channel && row.cleanerJobId === null && isDmParticipant(row.dmThread, identity);
  if (!inCommand && !inMyDm) return "This message can't be changed here.";
  if (row.quickAction !== null || (row.authorRole !== "office" && row.authorRole !== "agent")) return "Only typed messages can be edited or deleted.";
  if (chatMessageFlags(row.metadata).deleted) return "This message was already deleted.";
  if (isMyMessage(row, identity)) return null;
  if (action === "delete" && inCommand && identity.canModerate) return null;
  return action === "edit" ? "You can only edit your own messages." : "You can only delete your own messages.";
}

const messageColumns = {
  id: opsChatMessages.id,
  channel: opsChatMessages.channel,
  dmThread: opsChatMessages.dmThread,
  cleanerJobId: opsChatMessages.cleanerJobId,
  threadParentId: opsChatMessages.threadParentId,
  authorName: opsChatMessages.authorName,
  authorRole: opsChatMessages.authorRole,
  body: opsChatMessages.body,
  mediaUrl: opsChatMessages.mediaUrl,
  quickAction: opsChatMessages.quickAction,
  metadata: opsChatMessages.metadata,
};

async function loadMessage(db: Db, messageId: number): Promise<ChatMessageRow> {
  const [row] = await db.select(messageColumns).from(opsChatMessages).where(eq(opsChatMessages.id, messageId)).limit(1);
  if (!row) throw new ChatActionError("NOT_FOUND", "That message no longer exists.");
  return row as ChatMessageRow;
}

function affectedRows(result: unknown): number | null {
  const header = Array.isArray(result) ? result[0] : result;
  const count = (header as { affectedRows?: unknown } | null | undefined)?.affectedRows;
  return typeof count === "number" ? count : null;
}

export type ChangedMessage = { id: number; channel: string | null; threadParentId: number | null; isDm: boolean };

export async function editChatMessage(db: Db, identity: ChatIdentity, input: { messageId: number; body: string }, now = Date.now()): Promise<ChangedMessage & { body: string; editedAt: number }> {
  const body = input.body.trim();
  if (!body) throw new ChatActionError("BAD_REQUEST", "A message can't be empty. Use Delete to remove it.");
  if (body.length > MAX_BODY) throw new ChatActionError("BAD_REQUEST", "That message is too long.");
  const row = await loadMessage(db, input.messageId);
  const blocked = chatChangeBlockedReason(row, identity, "edit");
  if (blocked) throw new ChatActionError("FORBIDDEN", blocked);
  const changed: ChangedMessage = { id: row.id, channel: row.channel, threadParentId: row.threadParentId, isDm: !row.channel };
  const previousEdit = chatMessageFlags(row.metadata).editedAt;
  if (body === row.body) return { ...changed, body, editedAt: previousEdit ?? now };
  const meta: ChatMetadata = parseChatMetadata(row.metadata) ?? {};
  const audit = { ...(meta.chatAudit ?? {}) };
  audit.edits = [...(audit.edits ?? []), { body: row.body, at: now, by: identity.name }].slice(-MAX_KEPT_EDITS);
  const nextMeta: ChatMetadata = { ...meta, chatEdit: { at: now }, chatAudit: audit };
  // Only applies if nobody changed the message in the meantime (so an edit can never bring back a deleted one).
  const result = await db.update(opsChatMessages).set({ body, metadata: JSON.stringify(nextMeta) })
    .where(and(eq(opsChatMessages.id, row.id), eq(opsChatMessages.body, row.body)));
  if (affectedRows(result) === 0) throw new ChatActionError("CONFLICT", "This message just changed. Please try again.");
  if (row.channel === COMMAND_CHANNEL) {
    // Quoted replies keep a copy of the words they quote; keep that copy current.
    await db.update(opsChatMessages).set({ replyToBody: body.slice(0, 512) })
      .where(and(eq(opsChatMessages.channel, COMMAND_CHANNEL), eq(opsChatMessages.replyToId, row.id)));
  } else if (row.dmThread && !row.channel && !row.cleanerJobId) {
    // Private replies (2026-12-25) quote too: only replies in the same private conversation.
    await db.update(opsChatMessages).set({ replyToBody: body.slice(0, MAX_REPLY_QUOTE) })
      .where(and(eq(opsChatMessages.dmThread, row.dmThread), eq(opsChatMessages.replyToId, row.id)));
  }
  return { ...changed, body, editedAt: now };
}

export async function deleteChatMessage(db: Db, identity: ChatIdentity, input: { messageId: number }, now = Date.now()): Promise<ChangedMessage> {
  const row = await loadMessage(db, input.messageId);
  const blocked = chatChangeBlockedReason(row, identity, "delete");
  if (blocked) throw new ChatActionError("FORBIDDEN", blocked);
  const meta: ChatMetadata = parseChatMetadata(row.metadata) ?? {};
  const audit = { ...(meta.chatAudit ?? {}), deleted: { body: row.body, mediaUrl: row.mediaUrl, at: now, by: identity.name } };
  const nextMeta: ChatMetadata = { ...meta, chatDeleted: { at: now, by: identity.name }, chatAudit: audit };
  const result = await db.update(opsChatMessages).set({ body: DELETED_MESSAGE_TEXT, mediaUrl: null, metadata: JSON.stringify(nextMeta) })
    .where(and(eq(opsChatMessages.id, row.id), eq(opsChatMessages.body, row.body)));
  if (affectedRows(result) === 0) throw new ChatActionError("CONFLICT", "This message just changed. Please try again.");
  if (row.channel === COMMAND_CHANNEL) {
    await db.update(opsChatMessages).set({ replyToBody: DELETED_MESSAGE_TEXT })
      .where(and(eq(opsChatMessages.channel, COMMAND_CHANNEL), eq(opsChatMessages.replyToId, row.id)));
  } else if (row.dmThread && !row.channel && !row.cleanerJobId) {
    // A deleted private message never stays readable inside a reply that quoted it.
    await db.update(opsChatMessages).set({ replyToBody: DELETED_MESSAGE_TEXT })
      .where(and(eq(opsChatMessages.dmThread, row.dmThread), eq(opsChatMessages.replyToId, row.id)));
  }
  return { id: row.id, channel: row.channel, threadParentId: row.threadParentId, isDm: !row.channel };
}

// ── Search ────────────────────────────────────────────────────────────────────────────────────────────────

export function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** Private-message threads that include this person (current key and the older name key). */
function myDmThreadCondition(identity: ChatIdentity) {
  const keys = Array.from(new Set([identity.key, identity.legacyKey].filter(Boolean)));
  return or(...keys.flatMap((key) => [like(opsChatMessages.dmThread, `${escapeLike(key)}::%`), like(opsChatMessages.dmThread, `%::${escapeLike(key)}`)]));
}

export type ChatSearchResult = {
  id: number;
  ts: number;
  from: string;
  body: string;
  kind: "channel" | "thread" | "dm";
  threadParentId: number | null;
  dmWithKey: string | null;
  dmWithName: string | null;
  /** The chat room the message is in ("command" for Command Chat, else the board's key); null for a private message. */
  channel: string | null;
};

const SEARCH_LIMIT = 40;

/**
 * Board search (owner, 2026-12-28: "Searching boards when you click nothing happens"): on a board, its own messages are
 * searched too, as well as Command Chat (task cards and their threads live there) and your private messages.
 * Read only. `board` is a board's room key, checked by the router.
 */
export async function searchTeamChat(db: Db, identity: ChatIdentity, input: { query: string; board?: string | null }): Promise<ChatSearchResult[]> {
  const query = input.query.trim();
  if (query.length < 2) return [];
  const pattern = `%${escapeLike(query.slice(0, 100))}%`;
  const columns = { ...messageColumns, createdAt: opsChatMessages.createdAt };
  const typed = and(isNull(opsChatMessages.quickAction), isNull(opsChatMessages.cleanerJobId), like(opsChatMessages.body, pattern));
  const rooms = Array.from(new Set([COMMAND_CHANNEL, ...(input.board ? [input.board] : [])]));
  const [channelRows, dmRows] = await Promise.all([
    db.select(columns).from(opsChatMessages)
      .where(and(rooms.length === 1 ? eq(opsChatMessages.channel, COMMAND_CHANNEL) : inArray(opsChatMessages.channel, rooms), typed))
      .orderBy(desc(opsChatMessages.createdAt), desc(opsChatMessages.id)).limit(SEARCH_LIMIT + 20),
    db.select(columns).from(opsChatMessages)
      .where(and(isNull(opsChatMessages.channel), isNotNull(opsChatMessages.dmThread), typed, myDmThreadCondition(identity)))
      .orderBy(desc(opsChatMessages.createdAt), desc(opsChatMessages.id)).limit(SEARCH_LIMIT + 20),
  ]);
  const rows = ([...channelRows, ...dmRows] as Array<ChatMessageRow & { createdAt: Date }>)
    .filter((row) => !chatMessageFlags(row.metadata).deleted)
    .filter((row) => (row.channel !== null && rooms.includes(row.channel)) || isDmParticipant(row.dmThread, identity))
    .filter((row) => row.authorRole === "office" || row.authorRole === "agent")
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id - left.id)
    .slice(0, SEARCH_LIMIT);
  const names = await staffNamesByKey(db, rows.some((row) => row.dmThread) );
  return rows.map((row) => {
    const otherKey = row.dmThread ? row.dmThread.split("::").find((part) => part !== identity.key && part !== identity.legacyKey) ?? identity.key : null;
    return {
      id: row.id,
      ts: row.createdAt.getTime(),
      from: row.authorName,
      body: row.body,
      kind: row.dmThread ? "dm" : row.threadParentId ? "thread" : "channel",
      threadParentId: row.threadParentId ?? null,
      dmWithKey: otherKey ? names.keyFor(otherKey) : null,
      dmWithName: otherKey ? names.nameFor(otherKey) : null,
      channel: row.dmThread ? null : row.channel ?? null,
    };
  });
}

async function staffNamesByKey(db: Db, needed: boolean) {
  const staff: Array<{ name: string; email: string }> = needed ? await db.select({ name: agents.name, email: agents.email }).from(agents) : [];
  const byKey = new Map<string, { name: string; email: string }>();
  for (const person of staff) {
    byKey.set(person.email, person);
    if (!byKey.has(chatSlug(person.name))) byKey.set(chatSlug(person.name), person);
  }
  return {
    nameFor: (key: string) => byKey.get(key)?.name ?? key,
    keyFor: (key: string) => byKey.get(key)?.email ?? key,
  };
}

// ── Private messages ──────────────────────────────────────────────────────────────────────────────────────

type StaffRow = { id: number; name: string; email: string; profilePhotoUrl: string | null; isActive: number };

async function loadStaff(db: Db): Promise<StaffRow[]> {
  return db.select({ id: agents.id, name: agents.name, email: agents.email, profilePhotoUrl: agents.profilePhotoUrl, isActive: agents.isActive })
    .from(agents).orderBy(agents.name);
}

function isMe(person: Pick<StaffRow, "id" | "email">, identity: ChatIdentity) {
  return (identity.agentId !== null && person.id === identity.agentId) || person.email === identity.key;
}

/** Both thread keys a conversation with this person may have been saved under. */
function threadsWith(identity: ChatIdentity, person: Pick<StaffRow, "email" | "name">) {
  return Array.from(new Set([dmThreadKey(identity.key, person.email), dmThreadKey(identity.legacyKey, chatSlug(person.name))]));
}

async function findStaffByKey(db: Db, key: string): Promise<StaffRow | null> {
  const [person] = await db.select({ id: agents.id, name: agents.name, email: agents.email, profilePhotoUrl: agents.profilePhotoUrl, isActive: agents.isActive })
    .from(agents).where(eq(agents.email, key)).limit(1);
  return person ?? null;
}

export type DirectMessagePerson = {
  agentId: number;
  name: string;
  key: string;
  photoUrl: string | null;
  lastMessage: { id: number; ts: number; from: string; body: string; mine: boolean } | null;
  unread: number;
};

export async function directMessageInbox(db: Db, identity: ChatIdentity): Promise<DirectMessagePerson[]> {
  const staff = (await loadStaff(db)).filter((person) => person.isActive === 1 && !isMe(person, identity));
  const rows: Array<{ id: number; dmThread: string; authorName: string; body: string; createdAt: Date }> = await db
    .select({ id: opsChatMessages.id, dmThread: opsChatMessages.dmThread, authorName: opsChatMessages.authorName, body: opsChatMessages.body, createdAt: opsChatMessages.createdAt })
    .from(opsChatMessages)
    .where(and(isNull(opsChatMessages.channel), isNull(opsChatMessages.cleanerJobId), isNotNull(opsChatMessages.dmThread), myDmThreadCondition(identity)))
    .orderBy(desc(opsChatMessages.id)).limit(2000);
  const readRows: Array<{ channel: string | null; lastReadMessageId: number }> = await db
    .select({ channel: opsChatReads.channel, lastReadMessageId: opsChatReads.lastReadMessageId })
    .from(opsChatReads)
    .where(inArray(opsChatReads.callerId, Array.from(new Set([`dm:${identity.key}`, `dm:${identity.legacyKey}`]))));
  const lastRead = new Map<string, number>();
  for (const read of readRows) {
    if (read.channel) lastRead.set(read.channel, Math.max(lastRead.get(read.channel) ?? 0, read.lastReadMessageId));
  }
  const people = staff.map((person): DirectMessagePerson => {
    const threads = new Set(threadsWith(identity, person));
    const mine = rows.filter((row) => threads.has(row.dmThread) && isDmParticipant(row.dmThread, identity));
    const latest = mine[0];
    const readUpTo = Math.max(0, ...Array.from(threads).map((thread) => lastRead.get(thread) ?? 0));
    return {
      agentId: person.id,
      name: person.name,
      key: person.email,
      photoUrl: person.profilePhotoUrl ?? null,
      lastMessage: latest ? { id: latest.id, ts: latest.createdAt.getTime(), from: latest.authorName, body: latest.body, mine: isMyMessage(latest, identity) } : null,
      unread: mine.filter((row) => row.id > readUpTo && !isMyMessage(row, identity)).length,
    };
  });
  return people.sort((left, right) => (right.lastMessage?.ts ?? 0) - (left.lastMessage?.ts ?? 0)
    || (right.lastMessage?.id ?? 0) - (left.lastMessage?.id ?? 0) || left.name.localeCompare(right.name));
}

export type DirectMessage = { id: number; ts: number; from: string; body: string; mediaUrl: string | null; metadata: string | null; mine: boolean;
  /** The message this one answers (a quoted copy, as sent). */
  replyTo: DirectMessageReply | null;
  reactions: DirectMessageReaction[] };

export async function directMessageConversation(db: Db, identity: ChatIdentity, input: { withKey: string }) {
  const person = await findStaffByKey(db, input.withKey);
  if (!person || isMe(person, identity)) throw new ChatActionError("NOT_FOUND", "That person isn't on the staff list.");
  const threads = threadsWith(identity, person);
  const rows: Array<{ id: number; dmThread: string; authorName: string; body: string; mediaUrl: string | null; metadata: string | null; createdAt: Date;
    replyToId: number | null; replyToBody: string | null; replyToAuthor: string | null }> = await db
    .select({ id: opsChatMessages.id, dmThread: opsChatMessages.dmThread, authorName: opsChatMessages.authorName, body: opsChatMessages.body,
      mediaUrl: opsChatMessages.mediaUrl, metadata: opsChatMessages.metadata, createdAt: opsChatMessages.createdAt,
      replyToId: opsChatMessages.replyToId, replyToBody: opsChatMessages.replyToBody, replyToAuthor: opsChatMessages.replyToAuthor })
    .from(opsChatMessages)
    .where(and(isNull(opsChatMessages.channel), isNull(opsChatMessages.cleanerJobId), inArray(opsChatMessages.dmThread, threads)))
    .orderBy(desc(opsChatMessages.id)).limit(300);
  const visible = rows.filter((row) => isDmParticipant(row.dmThread, identity)).reverse();
  const reactions = await directMessageReactions(db, identity, visible.map((row) => row.id));
  const messages: DirectMessage[] = visible.map((row) => ({ id: row.id, ts: row.createdAt.getTime(), from: row.authorName, body: row.body, mediaUrl: row.mediaUrl ?? null,
    metadata: publicChatMetadata(row.metadata), mine: isMyMessage(row, identity),
    replyTo: row.replyToId ? { id: row.replyToId, from: row.replyToAuthor ?? "", body: row.replyToBody ?? "" } : null,
    reactions: reactions.get(row.id) ?? [] }));
  return { with: { agentId: person.id, name: person.name, key: person.email, photoUrl: person.profilePhotoUrl ?? null, active: person.isActive === 1 }, messages,
    myLastReadId: await myDirectMessageReadId(db, identity, threads) };
}

/** Photos and files, as a JSON list of web links (the same format the command channel uses). */
export function cleanDirectMessageMedia(mediaUrl: string | undefined): string | null {
  if (!mediaUrl) return null;
  let urls: unknown;
  try { urls = JSON.parse(mediaUrl); } catch { throw new ChatActionError("BAD_REQUEST", "The attachment could not be read."); }
  if (!Array.isArray(urls)) throw new ChatActionError("BAD_REQUEST", "The attachment could not be read.");
  // Web links from our photo storage, or links on this site (a single leading slash).
  const clean = urls.filter((url): url is string => typeof url === "string" && (/^https?:\/\//i.test(url) || /^\/(?!\/)/.test(url)) && url.length <= 1024);
  if (clean.length !== urls.length || clean.length > 6) throw new ChatActionError("BAD_REQUEST", "The attachment could not be read.");
  if (!clean.length) return null;
  const stored = JSON.stringify(clean);
  // The photo column holds 512 characters.
  if (stored.length > 512) throw new ChatActionError("BAD_REQUEST", "Too many attachments in one message. Send them in two messages.");
  return stored;
}

export async function sendDirectMessage(db: Db, identity: ChatIdentity, input: { toKey: string; body: string; mediaUrl?: string; replyToId?: number }) {
  const person = await findStaffByKey(db, input.toKey);
  if (!person || person.isActive !== 1 || isMe(person, identity)) throw new ChatActionError("NOT_FOUND", "That person isn't on the active staff list.");
  const reply = input.replyToId ? await directMessageReplyTarget(db, identity, person, input.replyToId) : null;
  const mediaUrl = cleanDirectMessageMedia(input.mediaUrl);
  const files = mediaUrl ? (JSON.parse(mediaUrl) as string[]).filter((url) => chatFileExtension(url)) : [];
  const body = input.body.trim() || (mediaUrl ? (files.length ? "File" : "Photo") : "");
  if (!body) throw new ChatActionError("BAD_REQUEST", "Type a message first.");
  if (body.length > MAX_BODY) throw new ChatActionError("BAD_REQUEST", "That message is too long.");
  const dmThread = dmThreadKey(identity.key, person.email);
  const [result] = await db.insert(opsChatMessages).values({
    cleanerJobId: null,
    channel: null,
    dmThread,
    authorName: identity.name,
    authorRole: "office",
    body,
    mediaUrl,
    ...(reply ? { replyToId: reply.id, replyToBody: reply.body, replyToAuthor: reply.from } : {}),
  });
  return { id: Number((result as { insertId?: number } | undefined)?.insertId ?? 0) };
}

export async function markDirectMessagesRead(db: Db, identity: ChatIdentity, input: { withKey: string; lastMessageId: number }) {
  const person = await findStaffByKey(db, input.withKey);
  if (!person || isMe(person, identity)) throw new ChatActionError("NOT_FOUND", "That person isn't on the staff list.");
  const callerId = `dm:${identity.key}`;
  for (const thread of threadsWith(identity, person)) {
    const [existing] = await db.select({ id: opsChatReads.id, lastReadMessageId: opsChatReads.lastReadMessageId }).from(opsChatReads)
      .where(and(eq(opsChatReads.callerId, callerId), eq(opsChatReads.channel, thread), isNull(opsChatReads.cleanerJobId))).limit(1);
    if (existing) {
      if (existing.lastReadMessageId >= input.lastMessageId) continue;
      await db.update(opsChatReads).set({ lastReadMessageId: input.lastMessageId, callerName: identity.name }).where(eq(opsChatReads.id, existing.id));
    } else {
      await db.insert(opsChatReads).values({ callerId, callerName: identity.name, channel: thread, cleanerJobId: null, lastReadMessageId: input.lastMessageId });
    }
  }
  return { ok: true as const };
}

// ── Private-message upgrades (owner-approved 2026-12-25): reactions, replies and the "New messages" line ──────
// Still no change to the database structure: reactions use the existing ops_chat_reactions table, replies the
// message's existing reply columns (a quoted copy) and the "New messages" line the existing ops_chat_reads rows.

export type DirectMessageReply = { id: number; from: string; body: string };
export type DirectMessageReaction = { emoji: string; count: number; names: string[]; mine: boolean };
/** The longest quoted copy kept with a reply (the column holds 512 characters). */
export const MAX_REPLY_QUOTE = 500;

/** Who reacted in a private conversation: kept apart from the channel's reaction keys. */
export function directMessageReactorId(identity: ChatIdentity) {
  return `chat:${identity.key}`;
}

async function directMessageReactions(db: Db, identity: ChatIdentity, messageIds: number[]): Promise<Map<number, DirectMessageReaction[]>> {
  const byMessage = new Map<number, DirectMessageReaction[]>();
  if (!messageIds.length) return byMessage;
  const rows: Array<{ messageId: number; callerId: string; callerName: string; emoji: string }> = await db
    .select({ messageId: opsChatReactions.messageId, callerId: opsChatReactions.callerId, callerName: opsChatReactions.callerName, emoji: opsChatReactions.emoji })
    .from(opsChatReactions).where(inArray(opsChatReactions.messageId, messageIds)).orderBy(opsChatReactions.id);
  const me = directMessageReactorId(identity);
  for (const row of rows) {
    const list = byMessage.get(row.messageId) ?? [];
    let entry = list.find((item) => item.emoji === row.emoji);
    if (!entry) { entry = { emoji: row.emoji, count: 0, names: [], mine: false }; list.push(entry); }
    entry.count += 1;
    if (!entry.names.includes(row.callerName)) entry.names.push(row.callerName);
    if (row.callerId === me) entry.mine = true;
    byMessage.set(row.messageId, list);
  }
  return byMessage;
}

/** Where this person had read up to when the conversation loaded (null the first time). */
async function myDirectMessageReadId(db: Db, identity: ChatIdentity, threads: string[]): Promise<number | null> {
  const rows: Array<{ lastReadMessageId: number }> = await db.select({ lastReadMessageId: opsChatReads.lastReadMessageId }).from(opsChatReads)
    .where(and(inArray(opsChatReads.callerId, Array.from(new Set([`dm:${identity.key}`, `dm:${identity.legacyKey}`]))),
      inArray(opsChatReads.channel, threads), isNull(opsChatReads.cleanerJobId)));
  return rows.length ? Math.max(...rows.map((row) => row.lastReadMessageId)) : null;
}

type DmTargetRow = { id: number; channel: string | null; cleanerJobId: number | null; dmThread: string | null; authorName: string; body: string; metadata: string | null };

async function loadDirectMessage(db: Db, messageId: number): Promise<DmTargetRow | null> {
  const [row] = await db.select({ id: opsChatMessages.id, channel: opsChatMessages.channel, cleanerJobId: opsChatMessages.cleanerJobId, dmThread: opsChatMessages.dmThread,
    authorName: opsChatMessages.authorName, body: opsChatMessages.body, metadata: opsChatMessages.metadata })
    .from(opsChatMessages).where(eq(opsChatMessages.id, messageId)).limit(1);
  return row && !row.channel && !row.cleanerJobId && row.dmThread ? row : null;
}

/** A reply may only quote a message from the same private conversation that is still there. */
async function directMessageReplyTarget(db: Db, identity: ChatIdentity, person: StaffRow, messageId: number): Promise<DirectMessageReply> {
  const row = await loadDirectMessage(db, messageId);
  if (!row || !threadsWith(identity, person).includes(row.dmThread!) || !isDmParticipant(row.dmThread, identity) || chatMessageFlags(row.metadata).deleted) {
    throw new ChatActionError("BAD_REQUEST", "That message can't be replied to. It may have been deleted.");
  }
  return { id: row.id, from: row.authorName.slice(0, 128), body: row.body.slice(0, MAX_REPLY_QUOTE) };
}

/** Adds your reaction, or takes it away if you had already reacted with that emoji. Only for the two people. */
export async function toggleDirectMessageReaction(db: Db, identity: ChatIdentity, input: { messageId: number; emoji: string }) {
  const emoji = input.emoji.trim();
  if (!emoji || emoji.length > 8 || /[A-Za-z0-9<>&"']/.test(emoji)) throw new ChatActionError("BAD_REQUEST", "Pick an emoji to react with.");
  const row = await loadDirectMessage(db, input.messageId);
  if (!row || !isDmParticipant(row.dmThread, identity)) throw new ChatActionError("NOT_FOUND", "That message isn't in your private messages.");
  if (chatMessageFlags(row.metadata).deleted) throw new ChatActionError("BAD_REQUEST", "That message was deleted.");
  const callerId = directMessageReactorId(identity);
  const [existing] = await db.select({ id: opsChatReactions.id }).from(opsChatReactions)
    .where(and(eq(opsChatReactions.messageId, row.id), eq(opsChatReactions.callerId, callerId), eq(opsChatReactions.emoji, emoji))).limit(1);
  if (existing) {
    await db.delete(opsChatReactions).where(eq(opsChatReactions.id, existing.id));
    return { action: "removed" as const };
  }
  await db.insert(opsChatReactions).values({ messageId: row.id, callerId, callerName: identity.name.slice(0, 128), emoji });
  return { action: "added" as const };
}

/** The older private-message calls: only ever for a conversation the caller is part of. */
export function assertOwnDmKey(identity: ChatIdentity, key: string) {
  if (key !== identity.key && key !== identity.legacyKey) throw new ChatActionError("FORBIDDEN", "You can only use your own private messages.");
}
export function assertOwnDmThread(identity: ChatIdentity, dmThread: string) {
  if (!isDmParticipant(dmThread, identity)) throw new ChatActionError("FORBIDDEN", "You can only use your own private messages.");
}

// ── Part 2 (owner-approved 2026-12-12): "New messages" line, "Seen by", file attachments, several pins ──────────
// Still no change to the database structure: read positions use the existing ops_chat_reads table, files are
// stored like photos (their links go in the existing media column) and pins use the existing channel_pins table.

/** Command-channel read positions written by the new page use their own caller key, so older screens are unaffected. */
export function channelReaderId(identity: ChatIdentity) {
  return `chat:${identity.key}`;
}

export type ChannelReadState = {
  /** The last message this person has seen in the channel; null the first time they open it. */
  lastReadMessageId: number | null;
  /** Everyone else's read position, for "Seen by". */
  readers: Array<{ name: string; lastReadMessageId: number }>;
};

export async function channelReadState(db: Db, identity: ChatIdentity, channel = COMMAND_CHANNEL): Promise<ChannelReadState> {
  const rows: Array<{ callerId: string; callerName: string; lastReadMessageId: number }> = await db
    .select({ callerId: opsChatReads.callerId, callerName: opsChatReads.callerName, lastReadMessageId: opsChatReads.lastReadMessageId })
    .from(opsChatReads)
    .where(and(eq(opsChatReads.channel, channel), isNull(opsChatReads.cleanerJobId), like(opsChatReads.callerId, "chat:%")));
  const me = channelReaderId(identity);
  const mine = rows.find((row) => row.callerId === me);
  return {
    lastReadMessageId: mine ? mine.lastReadMessageId : null,
    readers: rows.filter((row) => row.callerId !== me).map((row) => ({ name: row.callerName, lastReadMessageId: row.lastReadMessageId })),
  };
}

/** Moves this person's read position forward only (an older tab can never make messages unread again). */
export async function markChannelRead(db: Db, identity: ChatIdentity, input: { lastMessageId: number }, channel = COMMAND_CHANNEL) {
  const callerId = channelReaderId(identity);
  const [existing] = await db.select({ id: opsChatReads.id, lastReadMessageId: opsChatReads.lastReadMessageId }).from(opsChatReads)
    .where(and(eq(opsChatReads.callerId, callerId), eq(opsChatReads.channel, channel), isNull(opsChatReads.cleanerJobId))).limit(1);
  if (existing) {
    if (existing.lastReadMessageId >= input.lastMessageId) return { lastReadMessageId: existing.lastReadMessageId };
    await db.update(opsChatReads).set({ lastReadMessageId: input.lastMessageId, callerName: identity.name }).where(eq(opsChatReads.id, existing.id));
  } else {
    await db.insert(opsChatReads).values({ callerId, callerName: identity.name, channel, cleanerJobId: null, lastReadMessageId: input.lastMessageId });
  }
  return { lastReadMessageId: input.lastMessageId };
}

/** How far the other person has read a private conversation (for "Seen" under your own last message). */
export async function directMessageTheirReadId(db: Db, identity: ChatIdentity, withKey: string): Promise<number> {
  const person = await findStaffByKey(db, withKey);
  if (!person || isMe(person, identity)) return 0;
  const rows: Array<{ lastReadMessageId: number }> = await db.select({ lastReadMessageId: opsChatReads.lastReadMessageId }).from(opsChatReads)
    .where(and(inArray(opsChatReads.callerId, Array.from(new Set([`dm:${person.email}`, `dm:${chatSlug(person.name)}`]))),
      inArray(opsChatReads.channel, threadsWith(identity, person)), isNull(opsChatReads.cleanerJobId)));
  return Math.max(0, ...rows.map((row) => row.lastReadMessageId));
}

/** "Typing…" for a private conversation is only shared between its two people. */
export function typingKeyAllowed(channelKey: string, identity: ChatIdentity) {
  if (!channelKey.startsWith("dm:")) return true;
  return isDmParticipant(channelKey.slice(3), identity);
}

// ── File attachments ─────────────────────────────────────────────────────────────────────────────────────────

export const MAX_CHAT_FILE_BYTES = 12 * 1024 * 1024;
/** The kinds of document the owner approved, and the type each is stored as (the browser's own label is not trusted). */
export const CHAT_FILE_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  txt: "text/plain",
};

export function chatFileExtension(name: string): string | null {
  const ext = name.split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "";
  return ext && Object.prototype.hasOwnProperty.call(CHAT_FILE_TYPES, ext) ? ext : null;
}

/** Where an uploaded file is stored. The file's own name stays at the end so people see it (and downloads keep it). */
export function chatFileStoragePlan(input: { filename: string; byteLength: number }, now: number, random: string) {
  const ext = chatFileExtension(input.filename);
  if (!ext) throw new ChatActionError("BAD_REQUEST", "Only PDF, Word, Excel, CSV and text files can be attached.");
  if (input.byteLength <= 0) throw new ChatActionError("BAD_REQUEST", "That file is empty.");
  if (input.byteLength > MAX_CHAT_FILE_BYTES) throw new ChatActionError("BAD_REQUEST", "That file is too large (12 MB at most).");
  const base = input.filename.slice(0, input.filename.length - ext.length - 1)
    .normalize("NFKD").replace(/[^A-Za-z0-9._ -]+/g, "").trim().replace(/\s+/g, "-").replace(/-+/g, "-").slice(0, 50) || "file";
  const safeRandom = random.replace(/[^a-z0-9]/gi, "").slice(0, 8) || "x";
  return { key: `chat-files/${now.toString(36)}${safeRandom}/${base}.${ext}`, contentType: CHAT_FILE_TYPES[ext], name: `${base}.${ext}` };
}

// ── Pins: several at once in the command channel ────────────────────────────────────────────────────────────

export const MAX_ACTIVE_PINS = 10;
const PINNED_MESSAGE_PREFIX = /^\[msg:(\d+)\] /;

/** A pinned message keeps a link to the message so the pin can jump to it. */
export function readPinBody(body: string): { body: string; messageId: number | null } {
  const match = body.match(PINNED_MESSAGE_PREFIX);
  return match ? { body: body.slice(match[0].length), messageId: Number(match[1]) } : { body, messageId: null };
}

export type ChannelPinView = { id: number; body: string; authorName: string; createdAt: number; messageId: number | null };

export async function listChannelPins(db: Db, channel = COMMAND_CHANNEL): Promise<ChannelPinView[]> {
  const rows: Array<{ id: number; body: string; authorName: string; createdAt: Date }> = await db
    .select({ id: channelPins.id, body: channelPins.body, authorName: channelPins.authorName, createdAt: channelPins.createdAt })
    .from(channelPins).where(and(eq(channelPins.channel, channel), isNull(channelPins.dismissedAt)))
    .orderBy(desc(channelPins.createdAt), desc(channelPins.id)).limit(MAX_ACTIVE_PINS * 2);
  return rows.map((row) => ({ id: row.id, ...readPinBody(row.body), authorName: row.authorName, createdAt: row.createdAt.getTime() }));
}

/** Adds a pin without removing the others. A note, or a typed message from the command channel. */
export async function addChannelPin(db: Db, identity: ChatIdentity, input: { body?: string; messageId?: number }, channel = COMMAND_CHANNEL) {
  let body = (input.body ?? "").trim();
  if (input.messageId) {
    const [row] = await db.select(messageColumns).from(opsChatMessages).where(eq(opsChatMessages.id, input.messageId)).limit(1) as ChatMessageRow[];
    if (!row || row.channel !== channel || row.dmThread) throw new ChatActionError("NOT_FOUND", "That message can't be pinned.");
    if (chatMessageFlags(row.metadata).deleted) throw new ChatActionError("BAD_REQUEST", "A deleted message can't be pinned.");
    const text = row.body.trim().slice(0, 1800) || "Photo";
    body = `[msg:${row.id}] ${row.authorName}: ${text}`;
  }
  if (!body) throw new ChatActionError("BAD_REQUEST", "Type what to pin first.");
  if (body.length > 2000) throw new ChatActionError("BAD_REQUEST", "That pin is too long.");
  const active = await listChannelPins(db, channel);
  if (input.messageId && active.some((pin) => pin.messageId === input.messageId)) throw new ChatActionError("CONFLICT", "That message is already pinned.");
  if (active.length >= MAX_ACTIVE_PINS) throw new ChatActionError("CONFLICT", `There are already ${MAX_ACTIVE_PINS} pins. Remove one first.`);
  await db.insert(channelPins).values({ channel, body, authorName: identity.name });
  return { ok: true as const };
}

export async function removeChannelPin(db: Db, input: { pinId: number }, channel = COMMAND_CHANNEL) {
  const [row] = await db.select({ id: channelPins.id, channel: channelPins.channel, dismissedAt: channelPins.dismissedAt })
    .from(channelPins).where(eq(channelPins.id, input.pinId)).limit(1);
  if (!row || row.channel !== channel || row.dismissedAt) throw new ChatActionError("NOT_FOUND", "That pin was already removed.");
  await db.update(channelPins).set({ dismissedAt: new Date() }).where(eq(channelPins.id, input.pinId));
  return { ok: true as const };
}

// ── Command Chat polish (owner-approved 2026-12-12): thread reply summaries ─────────────────────────────────

export type ThreadReplySummary = { lastReplyAt: number; authors: string[] };

/** Groups thread replies by parent: the newest reply time and up to 3 repliers, most recent first. */
export function threadReplySummaries(rows: ReadonlyArray<{ threadParentId: number | null; authorName: string; createdAt: Date }>): Map<number, ThreadReplySummary> {
  const byParent = new Map<number, Array<{ authorName: string; at: number }>>();
  for (const row of rows) {
    if (!row.threadParentId) continue;
    const list = byParent.get(row.threadParentId) ?? [];
    list.push({ authorName: row.authorName, at: row.createdAt.getTime() });
    byParent.set(row.threadParentId, list);
  }
  const result = new Map<number, ThreadReplySummary>();
  byParent.forEach((list, parentId) => {
    list.sort((a, b) => b.at - a.at);
    const authors: string[] = [];
    for (const reply of list) {
      const name = reply.authorName.trim();
      if (name && !authors.includes(name)) authors.push(name);
      if (authors.length === 3) break;
    }
    result.set(parentId, { lastReplyAt: list[0].at, authors });
  });
  return result;
}
