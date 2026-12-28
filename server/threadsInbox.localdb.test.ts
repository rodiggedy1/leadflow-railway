// Threads page on a REAL local TiDB (owner-approved 2026-12-24, "Approve Threads plan"). Runs only when AGENT_PLANS_TEST_DB
// points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>). Invented people only. Checks the list across
// boards, read marks, that Follow / Mark read / Mark unread write only the viewer's own rows and change no message, and the speed with tens of
// thousands of messages.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { followKey, latestReplyId, loadThreadsInbox, readKey, saveThreadMark, threadReadMark } from "./threadsInbox";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: any;
const NOW = Date.parse("2026-12-24T17:00:00Z");
const JO = { readerId: "jo-open-id", names: ["Jo Park"] };
const SAM = { readerId: "41", names: ["Sam Lee"] };
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);

async function post(values: { channel: string | null; author: string; role?: string; body: string; parent?: number | null; minutesAgo: number; dm?: string | null; job?: number | null; metadata?: string | null; quickAction?: string | null; cardStatus?: string | null }): Promise<number> {
  const [result]: any = await pool.query(
    "INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, createdAt, dmThread, cleanerJobId, metadata, quickAction, cardStatus) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [values.channel, values.author, values.role ?? "office", values.body, values.parent ?? null, at(values.minutesAgo), values.dm ?? null, values.job ?? null, values.metadata ?? null, values.quickAction ?? null, values.cardStatus ?? "active"]); // "active" = the table's default
  return Number(result.insertId);
}
const snapshot = async () => {
  const [messages]: any = await pool.query("SELECT COUNT(*) AS n, COALESCE(SUM(CRC32(CONCAT_WS('|', id, channel, authorName, body, IFNULL(metadata,''), IFNULL(threadParentId,0)))),0) AS h FROM ops_chat_messages");
  const [reads]: any = await pool.query("SELECT callerId, channel, lastReadMessageId FROM ops_chat_reads ORDER BY id");
  return { messages: messages[0], reads };
};

let command = 0; let schedule = 0; let sales = 0; let old = 0; let lastScheduleReply = 0; let aiStarted = 0; let cardStarted = 0;
let booking = 0; let note = 0; let alert = 0;

run("Threads page on a local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM ops_chat_reads");
    // Threads are started by people (owner, 2026-12-24); AI teammates, the system and the app's cards reply in them.
    command = await post({ channel: "command", author: "Sam Lee", body: "Two new leads came in overnight.", minutesAgo: 300 });
    await post({ channel: "command", author: "Jo Park", body: "@Maya call the first one", parent: command, minutesAgo: 290 });
    await post({ channel: "command", author: "Maya", role: "agent", body: "Done. Should I text the second?", parent: command, minutesAgo: 280 });
    schedule = await post({ channel: "schedule", author: "Sam Lee", body: "Vince Day wants Friday moved.", minutesAgo: 200 });
    await post({ channel: "schedule", author: "Sam Lee", body: "@Jo Park can you check?", parent: schedule, minutesAgo: 190 });
    lastScheduleReply = await post({ channel: "schedule", author: "Grant", role: "agent", body: "Team 3 is free at 10.", parent: schedule, minutesAgo: 180 });
    sales = await post({ channel: "sales", author: "Kim Ode", body: "Quote sent to Ana Ruiz.", minutesAgo: 100 });
    await post({ channel: "sales", author: "Sam Lee", body: "Nice", parent: sales, minutesAgo: 90 });
    // A thread started 40 days ago with an old reply and a new one: shows up, with both replies.
    old = await post({ channel: "payments", author: "Sam Lee", body: "Card failed for Lee Ortiz.", minutesAgo: 40 * 1440 });
    await post({ channel: "payments", author: "Jo Park", body: "I'll call her", parent: old, minutesAgo: 39 * 1440 });
    await post({ channel: "payments", author: "Elena", role: "agent", body: "She paid.", parent: old, minutesAgo: 30 });
    // Not on the list: a thread with only old replies, a private message thread, a cleaner-job thread, a channel that is not a board.
    const stale = await post({ channel: "renewals", author: "Kim Ode", body: "Old win-back idea", minutesAgo: 60 * 1440 });
    await post({ channel: "renewals", author: "Jo Park", body: "later", parent: stale, minutesAgo: 59 * 1440 });
    const dm = await post({ channel: "command", author: "Sam Lee", body: "private", minutesAgo: 50, dm: "dm:jo|sam" });
    await post({ channel: "command", author: "Jo Park", body: "private reply", parent: dm, minutesAgo: 49, dm: "dm:jo|sam" });
    const job = await post({ channel: null, author: "Ops", body: "job note", minutesAgo: 50, job: 9 });
    await post({ channel: null, author: "Jo Park", body: "job reply", parent: job, minutesAgo: 49, job: 9 });
    const other = await post({ channel: "urgent", author: "Ops", body: "old channel", minutesAgo: 50 });
    await post({ channel: "urgent", author: "Jo Park", body: "reply", parent: other, minutesAgo: 49 });
    // On the list too since 2026-12-27 (owner: "add cards"): threads under an AI teammate's post or the app's cards.
    aiStarted = await post({ channel: "schedule", author: "Grant", role: "agent", body: "Route for Monday is ready.", minutesAgo: 60 });
    await post({ channel: "schedule", author: "Jo Park", body: "@Grant thanks", parent: aiStarted, minutesAgo: 59 });
    cardStarted = await post({ channel: "command", author: "New Widget Lead", body: "New lead: Ana Ruiz", quickAction: "new_lead", cardStatus: "active", minutesAgo: 40 });
    await post({ channel: "command", author: "Jo Park", body: "I'll call her", parent: cardStarted, minutesAgo: 39 });
    booking = await post({ channel: "command", author: "New Booking", body: "New booking! Lee Ortiz", quickAction: "announce_booking", minutesAgo: 35 });
    await post({ channel: "command", author: "Jo Park", body: "Nice", parent: booking, minutesAgo: 34 });
    note = await post({ channel: "payments", author: "Sam Lee", body: "Office note saved", quickAction: "booking_note", cardStatus: "resolved", minutesAgo: 33 });
    await post({ channel: "payments", author: "Jo Park", body: "ok", parent: note, minutesAgo: 32 });
    alert = await post({ channel: "command", author: "System", role: "system", body: "Sync is behind", minutesAgo: 31 });
    await post({ channel: "command", author: "Jo Park", body: "looking", parent: alert, minutesAgo: 29 });
  }, 120_000);
  afterAll(async () => { await pool?.end(); });

  it("lists threads on Command Chat and the boards, cards included, newest reply first, and nothing else", async () => {
    const { threads, counts } = await loadThreadsInbox(db, JO, { now: NOW });
    expect(threads.map((t) => t.parentId)).toEqual([alert, old, note, booking, cardStarted, aiStarted, sales, schedule, command]);
    // Search reads the whole thread: the card's own words and every reply.
    expect(threads.find((t) => t.parentId === cardStarted)?.searchText).toContain("new lead: ana ruiz");
    expect(threads.find((t) => t.parentId === cardStarted)?.searchText).toContain("i'll call her");
    const byId = new Map(threads.map((t) => [t.parentId, t]));
    expect(byId.get(old)).toMatchObject({ replyCount: 2, boardLabel: "Payments", mine: true, following: true, unread: true });
    expect(byId.get(sales)).toMatchObject({ inIt: false, following: false, unread: true });
    expect(byId.get(schedule)).toMatchObject({ mentioned: true, following: true, waitingOnMe: false, newCount: 2 });
    expect(byId.get(command)).toMatchObject({ mine: true, waitingOnMe: true, newCount: 1, boardHref: `/admin/boards/mib-command?thread=${command}` });
    expect(counts).toEqual({ unread: 3, waiting: 1, mentions: 1 });
  });

  it("reads the existing read marks and keeps them per person", async () => {
    await pool.query("INSERT INTO ops_chat_reads (callerId, callerName, channel, lastReadMessageId) VALUES (?, 'Jo Park', ?, ?)", [JO.readerId, `thread:${schedule}`, lastScheduleReply]);
    const jo = await loadThreadsInbox(db, JO, { now: NOW });
    expect(jo.threads.find((t) => t.parentId === schedule)).toMatchObject({ unread: false, newCount: 0 });
    const sam = await loadThreadsInbox(db, SAM, { now: NOW });
    expect(sam.threads.find((t) => t.parentId === schedule)).toMatchObject({ mine: true, unread: true, newCount: 1 });
  });

  it("Follow and Mark read write only the viewer's own rows and never touch a message", async () => {
    const before = await snapshot();
    await saveThreadMark(db, { readerId: JO.readerId, name: "Jo Park" }, followKey(sales), 1);
    await saveThreadMark(db, { readerId: JO.readerId, name: "Jo Park" }, followKey(sales), 1);
    const latest = await latestReplyId(db, command);
    expect(latest).toBeGreaterThan(command);
    expect(await threadReadMark(db, command, JO, true)).toBe(latest);
    await saveThreadMark(db, { readerId: JO.readerId, name: "Jo Park" }, readKey(command), latest!);
    const after = await snapshot();
    expect(after.messages).toEqual(before.messages);
    expect(after.reads.slice(0, before.reads.length)).toEqual(before.reads);
    expect(after.reads.slice(before.reads.length)).toEqual([
      { callerId: JO.readerId, channel: followKey(sales), lastReadMessageId: 1 },
      { callerId: JO.readerId, channel: readKey(command), lastReadMessageId: latest },
    ]);
    const jo = await loadThreadsInbox(db, JO, { now: NOW });
    expect(jo.threads.find((t) => t.parentId === sales)).toMatchObject({ following: true });
    expect(jo.threads.find((t) => t.parentId === command)).toMatchObject({ unread: false, newCount: 0 });
    const sam = await loadThreadsInbox(db, SAM, { now: NOW });
    expect(sam.threads.find((t) => t.parentId === command)?.unread).toBe(true);
  });

  it("Mark unread shows the newest reply from someone else as new, even with a second copy of the row", async () => {
    // A second copy of the same read row (two saves at the same moment) with a higher mark: the list reads the highest.
    await pool.query("INSERT INTO ops_chat_reads (callerId, callerName, channel, lastReadMessageId) VALUES (?, 'Jo Park', ?, 99999999)", [JO.readerId, readKey(command)]);
    const mark = await threadReadMark(db, command, JO, false);
    const [[maya]]: any = await pool.query("SELECT id FROM ops_chat_messages WHERE threadParentId = ? AND authorName = 'Maya' ORDER BY id DESC LIMIT 1", [command]);
    expect(mark).toBe(maya.id - 1);
    await saveThreadMark(db, { readerId: JO.readerId, name: "Jo Park" }, readKey(command), mark!);
    const jo = await loadThreadsInbox(db, JO, { now: NOW });
    expect(jo.threads.find((t) => t.parentId === command)).toMatchObject({ unread: true, newCount: 1 });
    // and Mark read again takes it back out
    await saveThreadMark(db, { readerId: JO.readerId, name: "Jo Park" }, readKey(command), (await threadReadMark(db, command, JO, true))!);
    expect((await loadThreadsInbox(db, JO, { now: NOW })).threads.find((t) => t.parentId === command)?.unread).toBe(false);
  });

  it("a reply an AI teammate saves under its own board counts, and Mark read covers it (the bug Done had)", async () => {
    // Maya (Command Chat's teammate) answers in the Schedule thread; her reply is saved under "command".
    const mayaReply = await post({ channel: "command", author: "Maya", role: "agent", body: "I texted Vince.", parent: schedule, minutesAgo: 10 });
    let jo = await loadThreadsInbox(db, JO, { now: NOW });
    expect(jo.threads.find((t) => t.parentId === schedule)).toMatchObject({ unread: true, newCount: 1 });
    expect(await latestReplyId(db, schedule)).toBe(mayaReply);
    await saveThreadMark(db, { readerId: JO.readerId, name: "Jo Park" }, readKey(schedule), (await threadReadMark(db, schedule, JO, true))!);
    jo = await loadThreadsInbox(db, JO, { now: NOW });
    expect(jo.threads.find((t) => t.parentId === schedule)).toMatchObject({ unread: false, newCount: 0 });
    expect(await threadReadMark(db, schedule, JO, false)).toBe(mayaReply - 1);
  });

  it("a new reply brings a read thread back; unfollow takes it out of the count", async () => {
    await post({ channel: "command", author: "Maya", role: "agent", body: "Second lead booked.", parent: command, minutesAgo: 5 });
    await saveThreadMark(db, { readerId: JO.readerId, name: "Jo Park" }, followKey(old), 0);
    const jo = await loadThreadsInbox(db, JO, { now: NOW });
    expect(jo.threads.find((t) => t.parentId === command)).toMatchObject({ unread: true, newCount: 1 });
    expect(jo.threads.find((t) => t.parentId === old)).toMatchObject({ following: false, unread: true });
    expect(jo.counts.unread).toBe(2); // command + sales (followed); schedule read; payments unfollowed
  });

  it("refuses marks on things that are not a board thread", async () => {
    const [[dm]]: any = await pool.query("SELECT id FROM ops_chat_messages WHERE dmThread IS NOT NULL AND threadParentId IS NULL LIMIT 1");
    const [[reply]]: any = await pool.query("SELECT id FROM ops_chat_messages WHERE threadParentId = ? LIMIT 1", [command]);
    const [[urgent]]: any = await pool.query("SELECT id FROM ops_chat_messages WHERE channel = 'urgent' AND threadParentId IS NULL LIMIT 1");
    expect(await latestReplyId(db, dm.id)).toBeNull();
    expect(await latestReplyId(db, reply.id)).toBeNull();
    expect(await latestReplyId(db, urgent.id)).toBeNull();
    expect(await latestReplyId(db, 99_999_999)).toBeNull();
    // threads under an AI teammate's post or a card are on the page now, so they take marks too (2026-12-27)
    expect(await latestReplyId(db, aiStarted)).toBeGreaterThan(aiStarted);
    expect(await latestReplyId(db, cardStarted)).toBeGreaterThan(cardStarted);
  });

  it("Show older reaches threads whose last reply is older than 30 days", async () => {
    const thirty = await loadThreadsInbox(db, JO, { now: NOW });
    expect(thirty.threads.some((t) => t.channel === "renewals")).toBe(false);
    const ninety = await loadThreadsInbox(db, JO, { now: NOW, days: 90 });
    expect(ninety.days).toBe(90);
    expect(ninety.threads.some((t) => t.channel === "renewals")).toBe(true);
  });

  it("stays quick with tens of thousands of messages", async () => {
    const channels = ["command", "announcements", "same-day-operations", "sales", "renewals", "payments", "schedule", "outbound-sales", "office"];
    const people = ["Jo Park", "Sam Lee", "Grant", "Maya", "Felix", "Ana Ruiz"];
    // 40,000 card / chat posts over 120 days, plus 1,500 threads with 10,000 replies.
    const plain: any[] = [];
    for (let i = 0; i < 40_000; i += 1) plain.push([channels[i % 9], people[i % 6], "office", `Card ${i}`, null, at((i * 4.3) % (120 * 1440))]);
    for (let i = 0; i < plain.length; i += 2_000) await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, createdAt) VALUES ?", [plain.slice(i, i + 2_000)]);
    const [parents]: any = await pool.query("SELECT id, channel, createdAt FROM ops_chat_messages WHERE body LIKE 'Card %' ORDER BY id LIMIT 1500");
    const replies: any[] = [];
    for (let i = 0; i < 10_000; i += 1) {
      const parent = parents[i % parents.length];
      const created = new Date(Math.min(NOW - 60_000, new Date(parent.createdAt).getTime() + (1 + (i % 50)) * 3_600_000));
      replies.push([parent.channel, people[(i + 1) % 6], i % 3 ? "office" : "agent", i % 7 ? `Reply ${i}` : `@Jo Park reply ${i}?`, parent.id, created]);
    }
    for (let i = 0; i < replies.length; i += 2_000) await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, createdAt) VALUES ?", [replies.slice(i, i + 2_000)]);
    const [[{ n }]]: any = await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages");
    expect(Number(n)).toBeGreaterThan(50_000);

    const times: number[] = [];
    let result: Awaited<ReturnType<typeof loadThreadsInbox>> | null = null;
    for (let i = 0; i < 5; i += 1) {
      const start = performance.now();
      result = await loadThreadsInbox(db, JO, { now: NOW });
      times.push(performance.now() - start);
    }
    const start365 = performance.now();
    const year = await loadThreadsInbox(db, JO, { now: NOW, days: 365 });
    const ms365 = performance.now() - start365;
    times.sort((a, b) => a - b);
    console.log(`[threads load] messages=${n} threads30=${result!.threads.length} median30=${times[2].toFixed(0)}ms max30=${times[4].toFixed(0)}ms threads365=${year.threads.length} ms365=${ms365.toFixed(0)}`);
    expect(result!.threads.length).toBeGreaterThan(50);
    expect(times[2]).toBeLessThan(1_500);
  }, 600_000);
});
