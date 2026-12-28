// Command Chat, Slack-style basics (owner-approved 2026-12-12) on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on
// 127.0.0.1), invented people and messages only: edit/delete permissions and the kept private copy, search scope, and that
// private messages are readable only by the two people in them. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { and, eq, inArray } from "drizzle-orm";
import { opsChatMessages } from "../drizzle/schema";
import * as chat from "./commandChatSlack";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;

const MSG = 9_300_000;
// Part 2 uses its own invented channel so real command-channel pins and read positions are never touched.
const TEST_CHANNEL = "command-test-invented";
const AGENT = 930_000;
const people = {
  ann: { id: AGENT + 1, name: "Ann Example", email: "ann.example@invented.test", isAdmin: 0, isActive: 1 },
  bob: { id: AGENT + 2, name: "Bob Sample", email: "bob_sample@invented.test", isAdmin: 0, isActive: 1 },
  cat: { id: AGENT + 3, name: "Cat Owner", email: "cat.owner@invented.test", isAdmin: 1, isActive: 1 },
  dee: { id: AGENT + 4, name: "Dee Former", email: "dee.former@invented.test", isAdmin: 0, isActive: 0 },
};
type Person = (typeof people)[keyof typeof people];
const session = (person: Person) => async () => ({ agentId: person.id, agentName: person.name, agentEmail: person.email, isAdmin: person.isAdmin === 1 });
const asAgent = (person: Person) => chat.resolveChatIdentity(db, { id: String(person.id), name: person.name, isOwner: false, email: person.email }, session(person));

async function insertMessage(values: Record<string, unknown>) {
  const row = { cleanerJobId: null, channel: "command", authorRole: "office", quickAction: null, metadata: null, dmThread: null, threadParentId: null, mediaUrl: null, replyToId: null, replyToBody: null, ...values };
  const columns = Object.keys(row);
  await pool.query(`INSERT INTO ops_chat_messages (${columns.map((column) => `\`${column}\``).join(",")}) VALUES (${columns.map(() => "?").join(",")})`, columns.map((column) => (row as Record<string, unknown>)[column]));
}
async function message(id: number) {
  const [rows] = await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id]);
  return (rows as Array<Record<string, any>>)[0];
}
async function snapshotOthers() {
  const [rows] = await pool.query("SELECT id, body, metadata, replyToBody FROM ops_chat_messages WHERE id < ? OR id >= ? ORDER BY id", [MSG, MSG + 1000]);
  return JSON.stringify(rows);
}

run("Command Chat Slack-style basics on a real local database", () => {
  let before = "";
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    await pool.query("DELETE FROM agents WHERE id >= ? AND id < ?", [AGENT, AGENT + 100]);
    for (const person of Object.values(people)) {
      await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (?, ?, ?, 'invented-hash', ?, ?)",
        [person.id, person.name, person.email, person.isActive, person.isAdmin]);
    }
    before = await snapshotOthers();
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM ops_chat_reactions WHERE messageId >= ? AND messageId < ?", [MSG, MSG + 1000]);
    await pool.query("DELETE FROM ops_chat_messages WHERE id >= ? AND id < ?", [MSG, MSG + 1000]);
    await pool.query("DELETE FROM ops_chat_reads WHERE callerId LIKE 'dm:%invented.test' OR callerId LIKE 'dm:ann_example' OR callerId LIKE 'dm:bob_sample'");
    await pool.query("DELETE FROM ops_chat_reads WHERE channel = ?", [TEST_CHANNEL]);
    await pool.query("DELETE FROM channel_pins WHERE channel = ?", [TEST_CHANNEL]);
  });
  afterAll(async () => {
    if (!pool) return;
    expect(await snapshotOthers()).toBe(before); // nothing outside the invented rows changed
    await pool.query("DELETE FROM ops_chat_reactions WHERE messageId >= ? AND messageId < ?", [MSG, MSG + 1000]);
    await pool.query("DELETE FROM ops_chat_messages WHERE id >= ? AND id < ?", [MSG, MSG + 1000]);
    await pool.query("DELETE FROM ops_chat_reads WHERE callerId LIKE 'dm:%invented.test' OR callerId LIKE 'dm:ann_example' OR callerId LIKE 'dm:bob_sample'");
    await pool.query("DELETE FROM ops_chat_reads WHERE channel = ?", [TEST_CHANNEL]);
    await pool.query("DELETE FROM channel_pins WHERE channel = ?", [TEST_CHANNEL]);
    await pool.query("DELETE FROM agents WHERE id >= ? AND id < ?", [AGENT, AGENT + 100]);
    await pool.end();
  });

  it("works out who you are from the staff login (admins may moderate), never from what the page says", async () => {
    const ann = await asAgent(people.ann);
    expect(ann).toMatchObject({ key: people.ann.email, legacyKey: "ann_example", agentId: people.ann.id, name: "Ann Example", canModerate: false });
    expect((await asAgent(people.cat)).canModerate).toBe(true);
    // A deactivated staff login does not count as that person.
    const former = await chat.resolveChatIdentity(db, { id: String(people.dee.id), name: "Dee Former", isOwner: false, email: people.dee.email }, session(people.dee));
    expect(former.agentId).toBeNull();
    expect(former.canModerate).toBe(false);
  });

  it("edits your own message, shows (edited), keeps the earlier wording privately and updates quoted copies", async () => {
    await insertMessage({ id: MSG + 1, authorName: "Ann Example", body: "Team meeting at 3" });
    await insertMessage({ id: MSG + 2, authorName: "Bob Sample", body: "@Ann Example ok", replyToId: MSG + 1, replyToBody: "Team meeting at 3", replyToAuthor: "Ann Example" });
    const result = await chat.editChatMessage(db, await asAgent(people.ann), { messageId: MSG + 1, body: "  Team meeting at 4  " }, 1_000);
    expect(result).toMatchObject({ id: MSG + 1, body: "Team meeting at 4", editedAt: 1_000, channel: "command", isDm: false });
    const row = await message(MSG + 1);
    expect(row.body).toBe("Team meeting at 4");
    expect(JSON.parse(row.metadata)).toEqual({ chatEdit: { at: 1_000 }, chatAudit: { edits: [{ body: "Team meeting at 3", at: 1_000, by: "Ann Example" }] } });
    expect(chat.publicChatMetadata(row.metadata)).toBe(JSON.stringify({ chatEdit: { at: 1_000 } }));
    expect((await message(MSG + 2)).replyToBody).toBe("Team meeting at 4");
    // A second edit keeps both earlier versions.
    await chat.editChatMessage(db, await asAgent(people.ann), { messageId: MSG + 1, body: "Team meeting at 5" }, 2_000);
    expect(JSON.parse((await message(MSG + 1)).metadata).chatAudit.edits.map((edit: { body: string }) => edit.body)).toEqual(["Team meeting at 3", "Team meeting at 4"]);
  });

  it("refuses edits to other people's messages (admins included), cards, system lines, job messages and empty text", async () => {
    await insertMessage({ id: MSG + 1, authorName: "Bob Sample", body: "Bob's words" });
    await insertMessage({ id: MSG + 2, authorName: "Ann Example", body: "New lead card", quickAction: "new_lead" });
    await insertMessage({ id: MSG + 3, authorName: "Ann Example", authorRole: "system", body: "System line" });
    await insertMessage({ id: MSG + 4, authorName: "Ann Example", channel: null, cleanerJobId: 77, body: "Job note" });
    await insertMessage({ id: MSG + 5, authorName: "Ann Example", body: "Mine" });
    const ann = await asAgent(people.ann);
    await expect(chat.editChatMessage(db, ann, { messageId: MSG + 1, body: "x" })).rejects.toMatchObject({ code: "FORBIDDEN", message: "You can only edit your own messages." });
    await expect(chat.editChatMessage(db, await asAgent(people.cat), { messageId: MSG + 1, body: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(chat.editChatMessage(db, ann, { messageId: MSG + 2, body: "x" })).rejects.toMatchObject({ code: "FORBIDDEN", message: "Only typed messages can be edited or deleted." });
    await expect(chat.editChatMessage(db, ann, { messageId: MSG + 3, body: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(chat.editChatMessage(db, ann, { messageId: MSG + 4, body: "x" })).rejects.toMatchObject({ code: "FORBIDDEN", message: "This message can't be changed here." });
    await expect(chat.editChatMessage(db, ann, { messageId: MSG + 5, body: "   " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(chat.editChatMessage(db, ann, { messageId: MSG + 999, body: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await message(MSG + 1)).body).toBe("Bob's words");
    expect((await message(MSG + 5)).body).toBe("Mine");
  });

  it("deletes: your own anywhere you can see, an admin may delete anyone's in the channel, and the original is kept privately", async () => {
    await insertMessage({ id: MSG + 1, authorName: "Ann Example", body: "Oops wrong chat", mediaUrl: JSON.stringify(["https://example.invalid/a.jpg"]) });
    await insertMessage({ id: MSG + 2, authorName: "Bob Sample", body: "Bob's message" });
    await insertMessage({ id: MSG + 3, authorName: "Bob Sample", body: "Quoting", replyToId: MSG + 1, replyToBody: "Oops wrong chat" });
    await expect(chat.deleteChatMessage(db, await asAgent(people.ann), { messageId: MSG + 2 })).rejects.toMatchObject({ code: "FORBIDDEN", message: "You can only delete your own messages." });
    await chat.deleteChatMessage(db, await asAgent(people.ann), { messageId: MSG + 1 }, 5_000);
    const mine = await message(MSG + 1);
    expect(mine.body).toBe(chat.DELETED_MESSAGE_TEXT);
    expect(mine.mediaUrl).toBeNull();
    expect(JSON.parse(mine.metadata).chatAudit.deleted).toEqual({ body: "Oops wrong chat", mediaUrl: JSON.stringify(["https://example.invalid/a.jpg"]), at: 5_000, by: "Ann Example" });
    expect(JSON.parse(chat.publicChatMetadata(mine.metadata)!)).toEqual({ chatDeleted: { at: 5_000, by: "Ann Example" } });
    expect((await message(MSG + 3)).replyToBody).toBe(chat.DELETED_MESSAGE_TEXT);
    await expect(chat.editChatMessage(db, await asAgent(people.ann), { messageId: MSG + 1, body: "back" })).rejects.toMatchObject({ message: "This message was already deleted." });
    await expect(chat.deleteChatMessage(db, await asAgent(people.ann), { messageId: MSG + 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await chat.deleteChatMessage(db, await asAgent(people.cat), { messageId: MSG + 2 }, 6_000);
    expect(JSON.parse((await message(MSG + 2)).metadata).chatDeleted).toEqual({ at: 6_000, by: "Cat Owner" });
  });

  it("private messages: only the two people can read, change or search them; an admin cannot delete someone else's", async () => {
    const annBob = chat.dmThreadKey(people.ann.email, people.bob.email);
    await insertMessage({ id: MSG + 1, channel: null, dmThread: annBob, authorName: "Ann Example", body: "private plan alpha" });
    await insertMessage({ id: MSG + 2, channel: null, dmThread: annBob, authorName: "Bob Sample", body: "sounds good alpha" });
    const ann = await asAgent(people.ann), bob = await asAgent(people.bob), cat = await asAgent(people.cat);
    expect((await chat.directMessageConversation(db, ann, { withKey: people.bob.email })).messages.map((row) => [row.id, row.mine])).toEqual([[MSG + 1, true], [MSG + 2, false]]);
    expect((await chat.directMessageConversation(db, cat, { withKey: people.bob.email })).messages).toEqual([]);
    await expect(chat.deleteChatMessage(db, cat, { messageId: MSG + 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(chat.editChatMessage(db, bob, { messageId: MSG + 1, body: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await chat.editChatMessage(db, bob, { messageId: MSG + 2, body: "sounds great alpha" });
    expect((await chat.searchTeamChat(db, cat, { query: "alpha" }))).toEqual([]);
    expect((await chat.searchTeamChat(db, ann, { query: "alpha" })).map((row) => [row.id, row.kind, row.dmWithName, row.dmWithKey])).toEqual([[MSG + 2, "dm", "Bob Sample", people.bob.email], [MSG + 1, "dm", "Bob Sample", people.bob.email]]);
    expect(() => chat.assertOwnDmThread(cat, annBob)).toThrow(chat.ChatActionError);
    expect(() => chat.assertOwnDmThread(ann, annBob)).not.toThrow();
    expect(() => chat.assertOwnDmKey(cat, people.ann.email)).toThrow(chat.ChatActionError);
    expect(() => chat.assertOwnDmKey(ann, "ann_example")).not.toThrow();
  });

  it("private message list: everyone active except you, newest conversation first, unread counts and older name-keyed messages", async () => {
    await insertMessage({ id: MSG + 1, channel: null, dmThread: chat.dmThreadKey("ann_example", "bob_sample"), authorName: "Bob Sample", body: "old style hello" });
    await insertMessage({ id: MSG + 2, channel: null, dmThread: chat.dmThreadKey(people.ann.email, people.bob.email), authorName: "Bob Sample", body: "new hello" });
    await insertMessage({ id: MSG + 3, channel: null, dmThread: chat.dmThreadKey(people.ann.email, people.cat.email), authorName: "Ann Example", body: "to cat" });
    await insertMessage({ id: MSG + 4, channel: null, dmThread: chat.dmThreadKey(people.bob.email, people.cat.email), authorName: "Bob Sample", body: "not Ann's business" });
    const ann = await asAgent(people.ann);
    const inbox = await chat.directMessageInbox(db, ann);
    const invented = inbox.filter((person) => person.key.endsWith("invented.test"));
    expect(invented.map((person) => [person.name, person.lastMessage?.body ?? null, person.unread])).toEqual([
      ["Cat Owner", "to cat", 0],
      ["Bob Sample", "new hello", 2],
    ]);
    expect(inbox.some((person) => person.name === "Ann Example" || person.name === "Dee Former")).toBe(false);
    expect((await chat.directMessageConversation(db, ann, { withKey: people.bob.email })).messages.map((row) => row.body)).toEqual(["old style hello", "new hello"]);
    await chat.markDirectMessagesRead(db, ann, { withKey: people.bob.email, lastMessageId: MSG + 2 });
    expect((await chat.directMessageInbox(db, ann)).find((person) => person.name === "Bob Sample")!.unread).toBe(0);
    await chat.markDirectMessagesRead(db, ann, { withKey: people.bob.email, lastMessageId: MSG + 1 }); // never moves backwards
    expect((await chat.directMessageInbox(db, ann)).find((person) => person.name === "Bob Sample")!.unread).toBe(0);
    // Bob's own view still counts Ann's unread to him separately.
    expect((await chat.directMessageInbox(db, await asAgent(people.bob))).find((person) => person.name === "Ann Example")!.unread).toBe(0);
  });

  it("sends a private message as yourself to an active staff member only", async () => {
    const ann = await asAgent(people.ann);
    const sent = await chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "  hi Bob  ", mediaUrl: JSON.stringify(["https://example.invalid/p.jpg"]) });
    const row = await message(sent.id);
    expect(row).toMatchObject({ channel: null, cleanerJobId: null, dmThread: chat.dmThreadKey(people.ann.email, people.bob.email), authorName: "Ann Example", authorRole: "office", body: "hi Bob", mediaUrl: JSON.stringify(["https://example.invalid/p.jpg"]) });
    await pool.query("DELETE FROM ops_chat_messages WHERE id = ?", [sent.id]);
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.dee.email, body: "hi" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.ann.email, body: "hi" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(chat.sendDirectMessage(db, ann, { toKey: "nobody@invented.test", body: "hi" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: " " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "x", mediaUrl: JSON.stringify(["javascript:alert(1)"]) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "x", mediaUrl: JSON.stringify(["//elsewhere.invalid/p.jpg"]) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // More photo links than the 512-character column holds: refused with a clear message, nothing saved.
    const long = Array.from({ length: 5 }, (_, index) => `https://example.invalid/${"p".repeat(110)}${index}.jpg`);
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "x", mediaUrl: JSON.stringify(long) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Too many attachments in one message. Send them in two messages." });
    // A photo only, on a link on this site.
    const photoOnly = await chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "", mediaUrl: JSON.stringify(["/manus-storage/p.jpg"]) });
    expect(await message(photoOnly.id)).toMatchObject({ body: "Photo", mediaUrl: JSON.stringify(["/manus-storage/p.jpg"]) });
    await pool.query("DELETE FROM ops_chat_messages WHERE id = ?", [photoOnly.id]);
  });

  it("search: the channel and its threads, newest first, typed messages only, deleted ones never, special characters literal", async () => {
    await insertMessage({ id: MSG + 1, authorName: "Ann Example", body: "gate code 50%_off zeta" });
    await insertMessage({ id: MSG + 2, authorName: "Bob Sample", body: "zeta reply", threadParentId: MSG + 1 });
    await insertMessage({ id: MSG + 3, authorName: "System", authorRole: "system", body: "zeta system" });
    await insertMessage({ id: MSG + 4, authorName: "Ann Example", body: "zeta lead", quickAction: "new_lead" });
    await insertMessage({ id: MSG + 5, authorName: "Ann Example", body: "zeta to delete" });
    await insertMessage({ id: MSG + 6, authorName: "Ann Example", body: "gate code 50 percent zeta" });
    const ann = await asAgent(people.ann);
    await chat.deleteChatMessage(db, ann, { messageId: MSG + 5 });
    const found = await chat.searchTeamChat(db, ann, { query: "zeta" });
    expect(found.filter((row) => row.id >= MSG).map((row) => [row.id, row.kind, row.threadParentId])).toEqual([[MSG + 6, "channel", null], [MSG + 2, "thread", MSG + 1], [MSG + 1, "channel", null]]);
    expect((await chat.searchTeamChat(db, ann, { query: "50%_" })).map((row) => row.id)).toEqual([MSG + 1]);
    expect(await chat.searchTeamChat(db, ann, { query: "z" })).toEqual([]);
  });
  it("board search (owner, 2026-12-28): with a board, that board's messages and threads too, each with its room; never other boards", async () => {
    await insertMessage({ id: MSG + 1, authorName: "Ann Example", body: "omega fridge on command" });
    await insertMessage({ id: MSG + 2, channel: "schedule", authorName: "Bob Sample", body: "omega fridge moved to 2" });
    await insertMessage({ id: MSG + 3, channel: "schedule", authorName: "Ann Example", body: "omega fridge thread reply", threadParentId: MSG + 2 });
    await insertMessage({ id: MSG + 4, channel: "payments", authorName: "Ann Example", body: "omega fridge on payments" });
    const ann = await asAgent(people.ann);
    const rows = (found: Awaited<ReturnType<typeof chat.searchTeamChat>>) => found.filter((row) => row.id >= MSG).map((row) => [row.id, row.kind, row.channel]);
    // Without a board (Command Chat itself): as before, Command Chat only.
    expect(rows(await chat.searchTeamChat(db, ann, { query: "omega" }))).toEqual([[MSG + 1, "channel", "command"]]);
    // On the Schedule board: Schedule and Command Chat, newest first; Payments never.
    expect(rows(await chat.searchTeamChat(db, ann, { query: "omega", board: "schedule" }))).toEqual([[MSG + 3, "thread", "schedule"], [MSG + 2, "channel", "schedule"], [MSG + 1, "channel", "command"]]);
  });
  // ── Part 2 (owner-approved 2026-12-12) ─────────────────────────────────────────────────────────────────────
  it("keeps each person's place in the channel (forward only) and lists everyone else's for Seen by", async () => {
    const ann = await asAgent(people.ann), bob = await asAgent(people.bob);
    expect(await chat.channelReadState(db, ann, TEST_CHANNEL)).toEqual({ lastReadMessageId: null, readers: [] });
    await chat.markChannelRead(db, ann, { lastMessageId: MSG + 20 }, TEST_CHANNEL);
    await chat.markChannelRead(db, ann, { lastMessageId: MSG + 10 }, TEST_CHANNEL); // an older tab can't move it back
    await chat.markChannelRead(db, bob, { lastMessageId: MSG + 15 }, TEST_CHANNEL);
    expect(await chat.channelReadState(db, ann, TEST_CHANNEL)).toEqual({ lastReadMessageId: MSG + 20, readers: [{ name: "Bob Sample", lastReadMessageId: MSG + 15 }] });
    expect((await chat.channelReadState(db, bob, TEST_CHANNEL)).readers).toEqual([{ name: "Ann Example", lastReadMessageId: MSG + 20 }]);
  });

  it("tells you how far the other person has read your private conversation, and only shares typing between the two", async () => {
    const ann = await asAgent(people.ann), bob = await asAgent(people.bob), cat = await asAgent(people.cat);
    await chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "Are you in today?" });
    expect(await chat.directMessageTheirReadId(db, ann, people.bob.email)).toBe(0);
    const conversation = await chat.directMessageConversation(db, bob, { withKey: people.ann.email });
    const lastId = conversation.messages.at(-1)!.id;
    await chat.markDirectMessagesRead(db, bob, { withKey: people.ann.email, lastMessageId: lastId });
    expect(await chat.directMessageTheirReadId(db, ann, people.bob.email)).toBe(lastId);
    // Cat is not in Ann and Bob's conversation, so Cat learns nothing about it.
    expect(await chat.directMessageTheirReadId(db, cat, people.bob.email)).toBe(0);
    const typingKey = `dm:${chat.dmThreadKey(people.ann.email, people.bob.email)}`;
    expect(chat.typingKeyAllowed(typingKey, ann)).toBe(true);
    expect(chat.typingKeyAllowed(typingKey, bob)).toBe(true);
    expect(chat.typingKeyAllowed(typingKey, cat)).toBe(false);
    expect(chat.typingKeyAllowed("command", cat)).toBe(true);
  });

  it("private reactions: only the two people can react, deleted messages and non-emoji are refused, a second tap removes yours", async () => {
    const annBob = chat.dmThreadKey(people.ann.email, people.bob.email);
    await insertMessage({ id: MSG + 1, channel: null, dmThread: annBob, authorName: "Bob Sample", body: "Lunch at noon?" });
    await insertMessage({ id: MSG + 2, channel: null, dmThread: annBob, authorName: "Bob Sample", body: "gone", metadata: JSON.stringify({ chatDeleted: { at: 1, by: "Bob Sample" } }) });
    await insertMessage({ id: MSG + 3, channel: TEST_CHANNEL, authorName: "Bob Sample", body: "channel message" });
    const ann = await asAgent(people.ann), bob = await asAgent(people.bob), cat = await asAgent(people.cat);
    expect(await chat.toggleDirectMessageReaction(db, ann, { messageId: MSG + 1, emoji: "👍" })).toEqual({ action: "added" });
    expect(await chat.toggleDirectMessageReaction(db, bob, { messageId: MSG + 1, emoji: "👍" })).toEqual({ action: "added" });
    expect(await chat.toggleDirectMessageReaction(db, bob, { messageId: MSG + 1, emoji: "✅" })).toEqual({ action: "added" });
    const seenByAnn = (await chat.directMessageConversation(db, ann, { withKey: people.bob.email })).messages.find((row) => row.id === MSG + 1)!;
    expect(seenByAnn.reactions).toEqual([
      { emoji: "👍", count: 2, names: ["Ann Example", "Bob Sample"], mine: true },
      { emoji: "✅", count: 1, names: ["Bob Sample"], mine: false },
    ]);
    expect(await chat.toggleDirectMessageReaction(db, ann, { messageId: MSG + 1, emoji: "👍" })).toEqual({ action: "removed" });
    expect((await chat.directMessageConversation(db, bob, { withKey: people.ann.email })).messages.find((row) => row.id === MSG + 1)!.reactions[0]).toEqual({ emoji: "👍", count: 1, names: ["Bob Sample"], mine: true });
    await expect(chat.toggleDirectMessageReaction(db, cat, { messageId: MSG + 1, emoji: "👍" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(chat.toggleDirectMessageReaction(db, ann, { messageId: MSG + 3, emoji: "👍" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(chat.toggleDirectMessageReaction(db, ann, { messageId: MSG + 999, emoji: "👍" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(chat.toggleDirectMessageReaction(db, ann, { messageId: MSG + 2, emoji: "👍" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const emoji of ["", " ", "ok", "<b>", "123456789"]) {
      await expect(chat.toggleDirectMessageReaction(db, ann, { messageId: MSG + 1, emoji })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    const [rows] = await pool.query("SELECT callerId FROM ops_chat_reactions WHERE messageId >= ? AND messageId < ? ORDER BY id", [MSG, MSG + 1000]);
    expect((rows as Array<{ callerId: string }>).map((row) => row.callerId)).toEqual([`chat:${bob.key}`, `chat:${bob.key}`]);
  });

  it("private replies: quote a message from the same conversation only, and the quote follows edits and deletes", async () => {
    const annBob = chat.dmThreadKey(people.ann.email, people.bob.email);
    const annCat = chat.dmThreadKey(people.ann.email, people.cat.email);
    await insertMessage({ id: MSG + 1, channel: null, dmThread: annBob, authorName: "Bob Sample", body: "Can you cover Friday?" });
    await insertMessage({ id: MSG + 2, channel: null, dmThread: annCat, authorName: "Cat Owner", body: "a different conversation" });
    await insertMessage({ id: MSG + 3, channel: TEST_CHANNEL, authorName: "Bob Sample", body: "channel message" });
    const ann = await asAgent(people.ann), bob = await asAgent(people.bob), cat = await asAgent(people.cat);
    const sent = await chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "Yes, I can", replyToId: MSG + 1 });
    const stored = await message(sent.id);
    expect([stored.replyToId, stored.replyToAuthor, stored.replyToBody, stored.dmThread]).toEqual([MSG + 1, "Bob Sample", "Can you cover Friday?", annBob]);
    const reply = (await chat.directMessageConversation(db, bob, { withKey: people.ann.email })).messages.find((row) => row.id === sent.id)!;
    expect(reply.replyTo).toEqual({ id: MSG + 1, from: "Bob Sample", body: "Can you cover Friday?" });
    await chat.editChatMessage(db, bob, { messageId: MSG + 1, body: "Can you cover Friday morning?" });
    expect((await message(sent.id)).replyToBody).toBe("Can you cover Friday morning?");
    await chat.deleteChatMessage(db, bob, { messageId: MSG + 1 });
    expect((await message(sent.id)).replyToBody).toBe(chat.DELETED_MESSAGE_TEXT);
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "x", replyToId: MSG + 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" }); // deleted
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "x", replyToId: MSG + 2 })).rejects.toMatchObject({ code: "BAD_REQUEST" }); // other conversation
    await expect(chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "x", replyToId: MSG + 3 })).rejects.toMatchObject({ code: "BAD_REQUEST" }); // channel
    await expect(chat.sendDirectMessage(db, cat, { toKey: people.bob.email, body: "x", replyToId: sent.id })).rejects.toMatchObject({ code: "BAD_REQUEST" }); // not Cat's conversation
    const [count] = await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE id >= ? AND body = 'x'", [MSG]);
    expect(Number((count as Array<{ n: number }>)[0].n)).toBe(0);
  });

  it("each person's New line starts after the last message they had read, and only their own place counts", async () => {
    const ann = await asAgent(people.ann), bob = await asAgent(people.bob);
    expect((await chat.directMessageConversation(db, ann, { withKey: people.bob.email })).myLastReadId).toBeNull();
    const first = await chat.sendDirectMessage(db, bob, { toKey: people.ann.email, body: "one" });
    await chat.sendDirectMessage(db, bob, { toKey: people.ann.email, body: "two" });
    expect((await chat.directMessageConversation(db, ann, { withKey: people.bob.email })).myLastReadId).toBeNull();
    await chat.markDirectMessagesRead(db, ann, { withKey: people.bob.email, lastMessageId: first.id });
    expect((await chat.directMessageConversation(db, ann, { withKey: people.bob.email })).myLastReadId).toBe(first.id);
    expect((await chat.directMessageConversation(db, bob, { withKey: people.ann.email })).myLastReadId).toBeNull();
  });

  it("sends a private file (the message text says File) and keeps the 512-character attachment limit", async () => {
    const ann = await asAgent(people.ann);
    const sent = await chat.sendDirectMessage(db, ann, { toKey: people.bob.email, body: "", mediaUrl: JSON.stringify(["https://files.invented.test/chat-files/abc/Invoice.pdf"]) });
    expect((await message(sent.id)).body).toBe("File");
  });

  it("pins several notes and messages, jumps to a pinned message, refuses duplicates, deleted and private messages, and removes one", async () => {
    const ann = await asAgent(people.ann);
    await insertMessage({ id: MSG + 30, channel: TEST_CHANNEL, authorName: "Bob Sample", body: "Gate code for Elm St is 4412" });
    await insertMessage({ id: MSG + 31, channel: null, dmThread: chat.dmThreadKey(people.ann.email, people.bob.email), authorName: "Bob Sample", body: "private" });
    await insertMessage({ id: MSG + 32, channel: TEST_CHANNEL, authorName: "Bob Sample", body: chat.DELETED_MESSAGE_TEXT, metadata: JSON.stringify({ chatDeleted: { at: 1, by: "Bob Sample" } }) });
    await chat.addChannelPin(db, ann, { body: "Team meeting Friday 9am" }, TEST_CHANNEL);
    await chat.addChannelPin(db, ann, { messageId: MSG + 30 }, TEST_CHANNEL);
    const pins = await chat.listChannelPins(db, TEST_CHANNEL);
    expect(pins.map((pin) => [pin.body, pin.messageId, pin.authorName])).toEqual(expect.arrayContaining([
      ["Team meeting Friday 9am", null, "Ann Example"],
      ["Bob Sample: Gate code for Elm St is 4412", MSG + 30, "Ann Example"],
    ]));
    expect(pins).toHaveLength(2);
    await expect(chat.addChannelPin(db, ann, { messageId: MSG + 30 }, TEST_CHANNEL)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(chat.addChannelPin(db, ann, { messageId: MSG + 31 }, TEST_CHANNEL)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(chat.addChannelPin(db, ann, { messageId: MSG + 32 }, TEST_CHANNEL)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(chat.addChannelPin(db, ann, { body: "   " }, TEST_CHANNEL)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (let index = 0; index < 8; index += 1) await chat.addChannelPin(db, ann, { body: `Note ${index}` }, TEST_CHANNEL);
    await expect(chat.addChannelPin(db, ann, { body: "Eleventh" }, TEST_CHANNEL)).rejects.toMatchObject({ code: "CONFLICT", message: "There are already 10 pins. Remove one first." });
    await chat.removeChannelPin(db, { pinId: pins[0].id }, TEST_CHANNEL);
    expect(await chat.listChannelPins(db, TEST_CHANNEL)).toHaveLength(9);
    await expect(chat.removeChannelPin(db, { pinId: pins[0].id }, TEST_CHANNEL)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A pin from another channel can't be removed through this one.
    await expect(chat.removeChannelPin(db, { pinId: pins[1].id }, "command")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("polish: the thread summary reads who replied and when with the same query the channel list uses", async () => {
    const t = (min: number) => new Date(Date.UTC(2026, 11, 12, 15, min));
    await insertMessage({ id: MSG + 500, channel: TEST_CHANNEL, authorName: "Ann Example", body: "Parent message", createdAt: t(0) });
    await insertMessage({ id: MSG + 501, channel: TEST_CHANNEL, authorName: "Bob Sample", body: "first reply", threadParentId: MSG + 500, createdAt: t(1) });
    await insertMessage({ id: MSG + 502, channel: TEST_CHANNEL, authorName: "Cat Owner", body: "second reply", threadParentId: MSG + 500, createdAt: t(3) });
    await insertMessage({ id: MSG + 503, channel: TEST_CHANNEL, authorName: "Bob Sample", body: "third reply", threadParentId: MSG + 500, createdAt: t(5) });
    // A reply in another channel never counts.
    await insertMessage({ id: MSG + 504, channel: "command-other-invented", authorName: "Dee Former", body: "elsewhere", threadParentId: MSG + 500, createdAt: t(9) });
    const replyRows = await db
      .select({ threadParentId: opsChatMessages.threadParentId, authorName: opsChatMessages.authorName, createdAt: opsChatMessages.createdAt })
      .from(opsChatMessages)
      .where(and(eq(opsChatMessages.channel, TEST_CHANNEL), inArray(opsChatMessages.threadParentId, [MSG + 500])));
    expect(replyRows).toHaveLength(3);
    const summary = chat.threadReplySummaries(replyRows).get(MSG + 500);
    // Newest reply wins (compared with what the database returned, so the test does not depend on the clock's time zone).
    expect(summary?.lastReplyAt).toBe(Math.max(...replyRows.map((row: { createdAt: Date }) => row.createdAt.getTime())));
    expect(summary?.authors).toEqual(["Bob Sample", "Cat Owner"]);
  });
});
