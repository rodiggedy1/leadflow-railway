// Group texts on a REAL local TiDB (owner-approved 2026-12-23): 100 and 250 invented people, a fake sender, restarts,
// double Send, two servers at once, Quo refusals and slow sends. Runs only when AGENT_PLANS_TEST_DB points at a local
// throwaway database (mysql://root@127.0.0.1:<port>/<db>) with the LeadFlow tables and the two new group-text tables.
// Nothing leaves this machine: the sender is a test double. Invented names and 555 numbers.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })), append: vi.fn(async () => undefined) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import {
  clearGroupTextReplyCache, createGroupTextDraft, forgetGroupTextJobsForTest, groupTextJobsIdle, groupTextView, loadGroupText, loadRecipients,
  maybePostSummary, remindGroupText, resumeGroupText, resumeGroupTexts, retryGroupText, sendGroupText, setIncluded, startGroupTextJob, stopGroupText,
  GROUP_TEXT_RESUME_LIMIT_MS, GROUP_TEXT_STALE_MS, type GroupTextDeps, type SendResult,
} from "./groupTexts";
import { sendOutcome } from "./groupTextLive";
import { createMayaTools } from "./maya/tools";
import type { ChatRow } from "./maya/chat";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const T0 = Date.parse("2026-12-23T15:00:00Z");
let clock = T0;

const NAMES = ["Theo", "Dana", "Rosa", "Milo", "Iris", "Owen", "Lena", "Hugo", "Nora", "Felix"];
const phoneFor = (i: number) => `+1202555${String(1000 + i).padStart(4, "0")}`;
const people = (count: number, from = 0) => Array.from({ length: count }, (_, k) => {
  const i = from + k;
  return { phone: phoneFor(i), name: `Team ${NAMES[i % NAMES.length]} ${i}`, language: i % 3 === 0 ? "es" : "en" };
});

/** A fake Quo: counts each delivered text per phone; can be slow, refuse, drop the connection or never answer. */
function fakeQuo(behaviour: (phone: string, attempt: number) => SendResult | "hang" | null = () => null, delayMs: (phone: string) => number = () => 0) {
  const delivered = new Map<string, number>();
  const attempts = new Map<string, number>();
  const bodies = new Map<string, string>();
  const send: GroupTextDeps["send"] = async (phone, body) => {
    const attempt = (attempts.get(phone) ?? 0) + 1;
    attempts.set(phone, attempt);
    const wait = delayMs(phone);
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    const outcome = behaviour(phone, attempt);
    if (outcome === "hang") return new Promise<SendResult>(() => undefined);
    if (outcome) { if (outcome.ok) delivered.set(phone, (delivered.get(phone) ?? 0) + 1); return outcome; }
    delivered.set(phone, (delivered.get(phone) ?? 0) + 1);
    bodies.set(phone, body);
    return { ok: true, messageId: `MSG_${phone.slice(-4)}_${attempt}` };
  };
  return { send, delivered, attempts, bodies };
}
const depsWith = (send: GroupTextDeps["send"], extra: Partial<GroupTextDeps> = {}): GroupTextDeps => ({ send, gapMs: 0, nowMs: () => clock, ...extra });
const draft = (count: number, extra: Partial<Parameters<typeof createGroupTextDraft>[1]> = {}) => createGroupTextDraft(db, {
  channel: "schedule", agent: "Grant", requestedBy: "Robin Vale", title: "Working tomorrow?", textEn: "Hi {name}, are you working tomorrow?",
  textEs: "Hola {name}, ¿trabajas mañana?", people: people(count), ...extra }, { nowMs: () => clock });
const statuses = async (id: number) => {
  const counts: Record<string, number> = {};
  for (const person of await loadRecipients(db, id)) counts[person.status] = (counts[person.status] ?? 0) + 1;
  return counts;
};
const everyoneOnce = (delivered: Map<string, number>, count: number) => {
  expect(delivered.size).toBe(count);
  expect(Array.from(delivered.values()).every((times) => times === 1)).toBe(true);
};

run("Group texts on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 12, timezone: "Z" });
    db = drizzle(pool);
  });
  beforeEach(async () => {
    clock = T0;
    clearGroupTextReplyCache();
    forgetGroupTextJobsForTest();
    for (const table of ["group_text_recipients", "group_texts", "conversation_sessions", "ops_chat_messages", "scheduling_teams", "cleaner_profiles"]) {
      await pool.query(`DELETE FROM ${table}`);
    }
  });
  afterAll(async () => { await pool?.end(); });

  it("1. 100 people: each gets exactly one text, in their language and with their first name; the card ends Sent", async () => {
    const { id, people: count } = await draft(100);
    expect(count).toBe(100);
    const quo = fakeQuo();
    expect(await sendGroupText(db, id, "Robin Vale", depsWith(quo.send))).toEqual({ ok: true });
    await groupTextJobsIdle();
    everyoneOnce(quo.delivered, 100);
    expect(quo.bodies.get(phoneFor(0))).toBe("Hola Theo, ¿trabajas mañana?");
    expect(quo.bodies.get(phoneFor(1))).toBe("Hi Dana, are you working tomorrow?");
    expect(await statuses(id)).toEqual({ sent: 100 });
    const group = await loadGroupText(db, id);
    expect(group).toMatchObject({ status: "sent", sentBy: "Robin Vale" });
    expect(group!.finishedAtMs).not.toBeNull();
  }, 120_000);

  it("2. 250 people, Send pressed in two browsers at the same moment and two servers running the job at once: one Send counts, nobody gets two", async () => {
    const { id } = await draft(250);
    const quo = fakeQuo(() => null, () => Math.floor(Math.random() * 3));
    const deps = depsWith(quo.send);
    const [first, second] = await Promise.all([sendGroupText(db, id, "Robin Vale", deps), sendGroupText(db, id, "Jo Park", deps)]);
    expect([first.ok, second.ok].sort()).toEqual([false, true]);
    expect((first.ok ? second : first)).toMatchObject({ ok: false, reason: expect.stringMatching(/already sent by (Robin Vale|Jo Park)/) });
    // A second server (a deploy overlapping the old one) runs the same job at the same time.
    forgetGroupTextJobsForTest();
    void startGroupTextJob(db, id, "first", deps);
    forgetGroupTextJobsForTest();
    void startGroupTextJob(db, id, "first", deps);
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (let i = 0; i < 600 && (await statuses(id)).sent !== 250; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    await groupTextJobsIdle();
    everyoneOnce(quo.delivered, 250);
    expect(await statuses(id)).toEqual({ sent: 250 });
    // A third press later still sends nothing.
    expect(await sendGroupText(db, id, "Sam Lee", deps)).toMatchObject({ ok: false });
    await groupTextJobsIdle();
    everyoneOnce(quo.delivered, 250);
  }, 180_000);

  it("3. the server restarts mid-send: the person being texted is marked unsure and never resent on its own; the rest carry on once", async () => {
    const { id } = await draft(100);
    const stuck = phoneFor(40);
    const before = fakeQuo((phone) => (phone === stuck ? "hang" : null));
    await sendGroupText(db, id, "Robin Vale", depsWith(before.send));
    for (let i = 0; i < 400 && !before.attempts.has(stuck); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(before.attempts.get(stuck)).toBe(1);
    // The old server is gone: its job never finishes. 30 seconds later the minute check runs on the new server: too soon to take over.
    forgetGroupTextJobsForTest();
    const after = fakeQuo();
    clock = T0 + 30_000;
    expect(await resumeGroupTexts(db, depsWith(after.send))).toBe(0);
    expect(after.attempts.size).toBe(0);
    // Past the 90 seconds: the new server takes over.
    clock = T0 + GROUP_TEXT_STALE_MS + 30_000;
    expect(await resumeGroupTexts(db, depsWith(after.send))).toBeGreaterThan(0);
    // Another server's minute check at the same moment doesn't start a second job.
    forgetGroupTextJobsForTest();
    await resumeGroupTexts(db, depsWith(after.send));
    await groupTextJobsIdle();
    for (let i = 0; i < 400 && (await loadGroupText(db, id))!.status !== "sent"; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(before.delivered.has(stuck)).toBe(false);
    expect(after.attempts.has(stuck)).toBe(false);
    for (const [phone, times] of Array.from(after.delivered)) {
      expect(times).toBe(1);
      expect(before.delivered.has(phone)).toBe(false);
    }
    expect(before.delivered.size + after.delivered.size).toBe(99);
    expect(await statuses(id)).toEqual({ sent: 99, unsure: 1 });
    const view = await groupTextView(db, id, { nowMs: () => clock });
    const person = view!.people.find((one) => one.status === "unsure")!;
    expect(person.error).toMatch(/may or may not have arrived/);
    // "Retry the failed" doesn't touch the unsure person; a Retry on that person needs the warning confirmed first.
    expect(await retryGroupText(db, id, depsWith(after.send))).toMatchObject({ ok: false, reason: "Nobody to retry." });
    expect(await retryGroupText(db, id, depsWith(after.send), [person.id])).toMatchObject({ ok: false, reason: expect.stringMatching(/may already have arrived/) });
    await groupTextJobsIdle();
    expect(after.attempts.has(stuck)).toBe(false);
    expect(await retryGroupText(db, id, depsWith(after.send), [person.id], { confirmUncertain: true })).toMatchObject({ ok: true, retried: 1 });
    await groupTextJobsIdle();
    expect(after.delivered.get(stuck)).toBe(1);
    expect(await statuses(id)).toEqual({ sent: 100 });
  }, 120_000);

  it("4. Quo refuses some (429 after its own retries), drops others, and is slow: refused ones can be retried once, dropped ones are unsure; nobody gets two", async () => {
    const { id } = await draft(100);
    const refused = new Set([phoneFor(3), phoneFor(17), phoneFor(58)]);
    const dropped = phoneFor(77);
    const quo = fakeQuo((phone, attempt) => {
      if (refused.has(phone) && attempt === 1) return { ok: false, error: "The text was not sent (OpenPhone API returned 429: Too Many Requests)." };
      if (phone === dropped && attempt === 1) throw new Error("socket hang up");
      return null;
    }, (phone) => (phone.endsWith("5") ? 15 : 0));
    await sendGroupText(db, id, "Robin Vale", depsWith(quo.send));
    await groupTextJobsIdle();
    expect(await statuses(id)).toEqual({ sent: 96, failed: 3, unsure: 1 });
    const view = await groupTextView(db, id, { nowMs: () => clock });
    expect(view!.counts).toMatchObject({ sent: 96, failed: 3, unsure: 1 });
    expect(await retryGroupText(db, id, depsWith(quo.send))).toMatchObject({ ok: true, retried: 3 });
    await groupTextJobsIdle();
    expect(await statuses(id)).toEqual({ sent: 99, unsure: 1 });
    for (const phone of Array.from(refused)) expect(quo.attempts.get(phone)).toBe(2);
    expect(quo.attempts.get(dropped)).toBe(1);
    everyoneOnce(new Map(Array.from(quo.delivered).filter(([phone]) => phone !== dropped)), 99);
  }, 120_000);

  it("5. one text a second: the job waits the gap between texts", async () => {
    const { id } = await draft(5);
    const waits: number[] = [];
    const quo = fakeQuo();
    await sendGroupText(db, id, "Robin Vale", depsWith(quo.send, { gapMs: 1000, sleep: async (ms) => { waits.push(ms); clock += ms; } }));
    await groupTextJobsIdle();
    everyoneOnce(quo.delivered, 5);
    // A second between each of the 5 texts, and one more before it checks that nobody is left.
    expect(waits).toEqual([1000, 1000, 1000, 1000, 1000]);
  });

  it("6. unticked people never get it; Stop mid-send stops everyone not yet texted", async () => {
    const { id } = await draft(30);
    const [left] = await loadRecipients(db, id);
    expect(await setIncluded(db, id, left!.id, false)).toEqual({ ok: true });
    let deps: GroupTextDeps;
    const quo = fakeQuo((_phone, _attempt) => null);
    let sent = 0;
    deps = depsWith(async (phone, body, name, group) => {
      const result = await quo.send(phone, body, name, group);
      sent += 1;
      if (sent === 10) await stopGroupText(db, id);
      return result;
    });
    await sendGroupText(db, id, "Robin Vale", deps);
    await groupTextJobsIdle();
    expect(quo.delivered.has(left!.phone)).toBe(false);
    expect(quo.delivered.size).toBe(10);
    expect(await statuses(id)).toEqual({ sent: 10, skipped: 20 });
    expect((await loadGroupText(db, id))!.status).toBe("stopped");
    expect(await setIncluded(db, id, left!.id, true)).toMatchObject({ ok: false });
  });

  it("7. answers from each person's text conversation: Yes / No / Other, Remind only the quiet ones (once), and one summary line when everyone has answered", async () => {
    const { id } = await draft(6);
    const quo = fakeQuo();
    await sendGroupText(db, id, "Robin Vale", depsWith(quo.send));
    await groupTextJobsIdle();
    clock += 60_000;
    const answer = async (i: number, content: string, offset = 0) => {
      await pool.query("INSERT INTO conversation_sessions (leadPhone, messageHistory) VALUES (?, ?)", [phoneFor(i),
        JSON.stringify([{ role: "user", content: "an older text", ts: T0 - 86_400_000 }, { role: "assistant", content: "Hi", ts: T0 }, { role: "user", content, ts: clock + offset }])]);
    };
    await answer(0, "Sí");
    await answer(1, "No, sorry");
    await answer(2, "What time?");
    clearGroupTextReplyCache();
    let view = await groupTextView(db, id, { nowMs: () => clock });
    expect(view!.counts).toMatchObject({ yes: 1, no: 1, other: 1, noAnswer: 3 });
    expect(view!.canRemind).toBe(true);
    const quiet = fakeQuo();
    expect(await remindGroupText(db, id, depsWith(quiet.send))).toMatchObject({ ok: true, reminding: 3 });
    await groupTextJobsIdle();
    expect(Array.from(quiet.delivered.keys()).sort()).toEqual([phoneFor(3), phoneFor(4), phoneFor(5)]);
    expect(quiet.bodies.get(phoneFor(3))).toBe(quo.bodies.get(phoneFor(3)));
    expect(await remindGroupText(db, id, depsWith(quiet.send))).toMatchObject({ ok: false });
    await groupTextJobsIdle();
    expect(quiet.delivered.size).toBe(3);
    // Not everyone has answered: no summary yet.
    const posts: string[] = [];
    const summaryDeps = depsWith(quo.send, { postSummary: async (_group, body) => { posts.push(body); } });
    clearGroupTextReplyCache();
    expect(await maybePostSummary(db, id, summaryDeps)).toBe(false);
    await answer(3, "yes");
    await answer(4, "👍");
    await answer(5, "can't, I'm sick");
    clearGroupTextReplyCache();
    // Two servers' minute checks at once: one summary line.
    const [a, b] = await Promise.all([maybePostSummary(db, id, summaryDeps), maybePostSummary(db, id, summaryDeps)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(posts).toEqual(['Everyone has answered "Working tomorrow?": 3 yes, 2 no, 1 other answer to read.']);
    await resumeGroupTexts(db, summaryDeps);
    expect(posts).toHaveLength(1);
    view = await groupTextView(db, id, { nowMs: () => clock });
    expect(view!.counts).toMatchObject({ yes: 3, no: 2, other: 1, noAnswer: 0, reminded: 3 });
  }, 60_000);

  it("8. Grant drafts it for 120 teams from the real team list: nothing is sent until a person presses Send; then each team once", async () => {
    for (let i = 0; i < 120; i += 1) {
      await pool.query("INSERT INTO scheduling_teams (name, launch27TeamId, isActive, isArchived) VALUES (?, ?, 1, 0)", [`Team ${NAMES[i % 10]} ${i}`, 5000 + i]);
      await pool.query("INSERT INTO cleaner_profiles (name, phone, language, isActive, launch27TeamId) VALUES (?, ?, ?, 1, ?)",
        [`Team ${NAMES[i % 10]} ${i}`, phoneFor(i), i % 2 ? "en" : "es", 5000 + i]);
    }
    const [asked]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('schedule', 'Robin Vale', 'office', '@Grant text every team about the holiday hours')");
    const message: ChatRow = { id: Number(asked.insertId), channel: "schedule", cleanerJobId: null, dmThread: null, authorName: "Robin Vale", authorRole: "office",
      body: "@Grant text every team about the holiday hours", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(T0) };
    const { run: tool, placeGroupTexts } = await createMayaTools(db, message, { nowMs: () => clock, teammate: { name: "Grant", role: "Office", channel: "schedule", place: "the Schedule board" },
      post: { broadcast: vi.fn(), push: vi.fn(async () => undefined) } });
    const result = await tool("group_text", { title: "Holiday hours", text: "Hi {name}, we're closed on the 25th.", text_es: "Hola {name}, cerramos el 25.", teams: ["all"] });
    expect(result.action).toMatchObject({ ok: true, summary: expect.stringContaining("Drafted a group text to 120 people") });
    expect(fakes.sendSms).not.toHaveBeenCalled();
    // The card goes under the reply (owner-approved 2026-12-23); with no reply to put it on, it gets its own card message.
    await placeGroupTexts(null);
    const [cards]: any = await pool.query("SELECT id, authorName, body, metadata FROM ops_chat_messages WHERE authorName = 'Grant'");
    expect(cards).toHaveLength(1);
    const id = JSON.parse(cards[0].metadata).groupText.id as number;
    expect((await loadGroupText(db, id))).toMatchObject({ status: "draft", cardMessageId: Number(cards[0].id), agent: "Grant", requestedBy: "Robin Vale" });
    expect((await loadRecipients(db, id))).toHaveLength(120);
    const quo = fakeQuo();
    await sendGroupText(db, id, "Robin Vale", depsWith(quo.send));
    await groupTextJobsIdle();
    everyoneOnce(quo.delivered, 120);
    expect(quo.bodies.get(phoneFor(0))).toBe("Hola Theo, cerramos el 25.");
  }, 120_000);

  it("10. Quo answers 500-504 or times out: 'Delivery uncertain', left out of bulk Retry and the minute check; one person only after the warning", async () => {
    const { id } = await draft(20);
    const answers: Record<string, string> = {
      [phoneFor(2)]: "OpenPhone API returned 500: Internal Server Error", [phoneFor(5)]: "OpenPhone API returned 502: Bad Gateway",
      [phoneFor(8)]: "OpenPhone API returned 503: Service Unavailable", [phoneFor(11)]: "OpenPhone API returned 504: Gateway Timeout",
      [phoneFor(14)]: "The operation was aborted due to timeout", [phoneFor(17)]: "OpenPhone API returned 400: invalid number",
    };
    // The real sorting of Quo's answer (groupTextLive.sendOutcome) on a fake Quo; a 5xx/timeout may still have been delivered.
    const quo = fakeQuo((phone, attempt) => (answers[phone] && attempt === 1 ? sendOutcome(answers[phone]) : null));
    await sendGroupText(db, id, "Robin Vale", depsWith(quo.send));
    await groupTextJobsIdle();
    expect(await statuses(id)).toEqual({ sent: 14, unsure: 5, failed: 1 });
    const view = await groupTextView(db, id, { nowMs: () => clock });
    for (const person of view!.people.filter((one) => one.status === "unsure")) expect(person.error).toMatch(/^Delivery uncertain.*may or may not have arrived/);
    // Bulk Retry: only the clear refusal (400) goes again.
    expect(await retryGroupText(db, id, depsWith(quo.send))).toMatchObject({ ok: true, retried: 1 });
    await groupTextJobsIdle();
    expect(await statuses(id)).toEqual({ sent: 15, unsure: 5 });
    expect(await retryGroupText(db, id, depsWith(quo.send))).toMatchObject({ ok: false, reason: "Nobody to retry." });
    // The minute check, now and days later, never resends them.
    for (const later of [GROUP_TEXT_STALE_MS * 2, 3 * 86_400_000]) {
      clock = T0 + later;
      await resumeGroupTexts(db, depsWith(quo.send));
      await groupTextJobsIdle();
    }
    expect(await statuses(id)).toEqual({ sent: 15, unsure: 5 });
    for (const phone of [2, 5, 8, 11, 14].map(phoneFor)) expect(quo.attempts.get(phone)).toBe(1);
    // One person, named one by one: refused without the confirmation, sent once with it.
    const one = (await loadRecipients(db, id)).find((person) => person.phone === phoneFor(8))!;
    expect(await retryGroupText(db, id, depsWith(quo.send), [one.id])).toMatchObject({ ok: false });
    expect(quo.attempts.get(phoneFor(8))).toBe(1);
    expect(await retryGroupText(db, id, depsWith(quo.send), [one.id], { confirmUncertain: true })).toMatchObject({ ok: true, retried: 1 });
    await groupTextJobsIdle();
    expect(quo.attempts.get(phoneFor(8))).toBe(2);
    expect(await statuses(id)).toEqual({ sent: 16, unsure: 4 });
    for (const phone of [2, 5, 11, 14].map(phoneFor)) expect(quo.attempts.get(phone)).toBe(1);
  }, 120_000);

  it("11. a send interrupted for days (a rollback, then a redeploy) is paused, not resumed: nothing goes out until a person presses Resume", async () => {
    const { id } = await draft(60);
    const stuck = phoneFor(25);
    const before = fakeQuo((phone) => (phone === stuck ? "hang" : null));
    await sendGroupText(db, id, "Robin Vale", depsWith(before.send));
    for (let i = 0; i < 400 && !before.attempts.has(stuck); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(before.delivered.size).toBe(25);
    // Rolled back: the job is gone. Three days later this code is deployed again and the minute check runs on two servers.
    forgetGroupTextJobsForTest();
    const after = fakeQuo();
    clock = T0 + 3 * 86_400_000;
    expect(await resumeGroupTexts(db, depsWith(after.send))).toBeGreaterThan(0);
    forgetGroupTextJobsForTest();
    await resumeGroupTexts(db, depsWith(after.send));
    await groupTextJobsIdle();
    expect(after.attempts.size).toBe(0);
    expect((await loadGroupText(db, id))!.status).toBe("paused");
    expect(await statuses(id)).toEqual({ sent: 25, unsure: 1, waiting: 34 });
    let view = await groupTextView(db, id, { nowMs: () => clock });
    expect(view).toMatchObject({ status: "paused", canResume: true, canRemind: false });
    // More minute checks, a bulk Retry and a Remind send nothing while it is paused.
    for (let k = 1; k <= 3; k += 1) { clock += 60_000; await resumeGroupTexts(db, depsWith(after.send)); }
    expect(await retryGroupText(db, id, depsWith(after.send))).toMatchObject({ ok: false, reason: expect.stringMatching(/Resume or Stop/) });
    expect(await remindGroupText(db, id, depsWith(after.send))).toMatchObject({ ok: false });
    await groupTextJobsIdle();
    expect(after.attempts.size).toBe(0);
    // A person presses Resume (twice, in two browsers): the 34 waiting get it once each; the 25 already texted and the uncertain one don't.
    const [first, second] = await Promise.all([resumeGroupText(db, id, "Jo Park", depsWith(after.send)), resumeGroupText(db, id, "Sam Lee", depsWith(after.send))]);
    expect([first.ok, second.ok].sort()).toEqual([false, true]);
    await groupTextJobsIdle();
    for (let i = 0; i < 400 && (await loadGroupText(db, id))!.status !== "sent"; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    everyoneOnce(after.delivered, 34);
    for (const phone of Array.from(before.delivered.keys())) expect(after.attempts.has(phone)).toBe(false);
    expect(after.attempts.has(stuck)).toBe(false);
    expect(await statuses(id)).toEqual({ sent: 59, unsure: 1 });
    view = await groupTextView(db, id, { nowMs: () => clock });
    expect(view!.canResume).toBe(false);
  }, 120_000);

  it("12. a short restart (a normal deploy) still carries on by itself; Stop works on a paused send", async () => {
    const { id } = await draft(10);
    const stuck = phoneFor(4);
    const before = fakeQuo((phone) => (phone === stuck ? "hang" : null));
    await sendGroupText(db, id, "Robin Vale", depsWith(before.send));
    for (let i = 0; i < 400 && !before.attempts.has(stuck); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    forgetGroupTextJobsForTest();
    const after = fakeQuo();
    clock = T0 + GROUP_TEXT_RESUME_LIMIT_MS - 60_000;
    await resumeGroupTexts(db, depsWith(after.send));
    await groupTextJobsIdle();
    expect(after.delivered.size).toBe(5);
    expect(await statuses(id)).toEqual({ sent: 9, unsure: 1 });

    const { id: second } = await draft(10, { title: "Second" });
    const hang = fakeQuo((phone) => (phone === phoneFor(4) ? "hang" : null));
    clock = T0;
    await sendGroupText(db, second, "Robin Vale", depsWith(hang.send));
    for (let i = 0; i < 400 && !hang.attempts.has(phoneFor(4)); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    forgetGroupTextJobsForTest();
    clock = T0 + GROUP_TEXT_RESUME_LIMIT_MS + 60_000;
    await resumeGroupTexts(db, depsWith(after.send));
    expect((await loadGroupText(db, second))!.status).toBe("paused");
    expect(await stopGroupText(db, second)).toEqual({ ok: true });
    expect(await resumeGroupText(db, second, "Jo Park", depsWith(after.send))).toMatchObject({ ok: false });
    await groupTextJobsIdle();
    expect(await statuses(second)).toEqual({ sent: 4, unsure: 1, skipped: 5 });
  }, 120_000);

  it("13. reminders left waiting through a long interruption are not sent by themselves; Remind can be pressed again", async () => {
    const { id } = await draft(8);
    const quo = fakeQuo((phone, attempt) => (phone === phoneFor(3) && attempt === 2 ? "hang" : null));
    await sendGroupText(db, id, "Robin Vale", depsWith(quo.send));
    await groupTextJobsIdle();
    expect(await remindGroupText(db, id, depsWith(quo.send))).toMatchObject({ ok: true, reminding: 8 });
    for (let i = 0; i < 400 && quo.attempts.get(phoneFor(3)) !== 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    forgetGroupTextJobsForTest();
    const sentSoFar = Array.from(quo.attempts.values()).reduce((sum, n) => sum + n, 0);
    clock = T0 + 60 * 60_000;
    await resumeGroupTexts(db, depsWith(quo.send));
    await groupTextJobsIdle();
    expect(Array.from(quo.attempts.values()).reduce((sum, n) => sum + n, 0)).toBe(sentSoFar);
    const people = await loadRecipients(db, id);
    expect(people.find((person) => person.phone === phoneFor(3))!.reminderStatus).toBe("unsure");
    expect(people.filter((person) => person.reminderStatus === null)).toHaveLength(4);
    expect(await remindGroupText(db, id, depsWith(quo.send))).toMatchObject({ ok: true, reminding: 4 });
    await groupTextJobsIdle();
    for (const person of await loadRecipients(db, id)) expect(quo.attempts.get(person.phone)!).toBeLessThanOrEqual(2);
  }, 120_000);

  it("14. people texted one by one before the card (owner-approved 2026-12-23): on the card as sent, never texted by Send, Retry or Remind, can't be ticked, and their answer counts", async () => {
    const before = people(2, 100).map((person) => ({ ...person, included: false, sentAtMs: T0 - 60_000, note: "Texted one by one at 9:59 AM" }));
    const { id } = await draft(3, { people: [...people(3), ...before] });
    expect(await statuses(id)).toEqual({ waiting: 3, sent: 2 });
    let view = await groupTextView(db, id, { nowMs: () => clock });
    expect(view!.counts).toMatchObject({ people: 5, ticked: 3, sent: 2 });
    const already = view!.people.filter((person) => person.sentAtMs === T0 - 60_000);
    expect(already.map((person) => [person.included, person.status])).toEqual([[false, "sent"], [false, "sent"]]);
    expect(await setIncluded(db, id, already[0]!.id, true)).toMatchObject({ ok: false });
    const quo = fakeQuo();
    await sendGroupText(db, id, "Robin Vale", depsWith(quo.send));
    await groupTextJobsIdle();
    everyoneOnce(quo.delivered, 3);
    for (const person of before) expect(quo.delivered.has(person.phone)).toBe(false);
    expect(await statuses(id)).toEqual({ sent: 5 });
    clock += 60_000;
    await pool.query("INSERT INTO conversation_sessions (leadPhone, messageHistory) VALUES (?, ?)", [phoneFor(100),
      JSON.stringify([{ role: "assistant", content: "Hi", ts: T0 - 60_000 }, { role: "user", content: "Sí", ts: clock }])]);
    clearGroupTextReplyCache();
    view = await groupTextView(db, id, { nowMs: () => clock });
    expect(view!.counts).toMatchObject({ yes: 1, noAnswer: 4 });
    const quiet = fakeQuo();
    expect(await remindGroupText(db, id, depsWith(quiet.send))).toMatchObject({ ok: true, reminding: 3 });
    await groupTextJobsIdle();
    expect(Array.from(quiet.delivered.keys()).sort()).toEqual([phoneFor(0), phoneFor(1), phoneFor(2)]);
    expect(quiet.delivered.has(phoneFor(101))).toBe(false);
  }, 60_000);

  it("9. the database itself refuses a second row for the same person in a group text", async () => {
    const { id } = await draft(3);
    await expect(pool.query("INSERT INTO group_text_recipients (groupTextId, phone, name, language, status) VALUES (?, ?, 'Copy', 'en', 'waiting')", [id, phoneFor(0)]))
      .rejects.toThrow(/Duplicate/i);
    const again = await createGroupTextDraft(db, { channel: "schedule", agent: "Grant", title: "x", textEn: "Hi", people: [...people(3), ...people(3)] });
    expect(again.people).toBe(3);
  });
  it("15. customers (owner-approved 2026-12-23): two one by one are fine, a 3rd is refused; the group text picks every customer booked that day, one text each, nobody twice", async () => {
    clock = T0;
    fakes.sendSms.mockClear();
    await pool.query("DELETE FROM leadflow_jobs");
    // Invented Christmas bookings: Kit Rowan has two cleanings, one is cancelled, one has no phone saved.
    await pool.query(`INSERT INTO leadflow_jobs (origin, jobDate, customerName, customerPhone, bookingStatus, bookingId) VALUES
      ('launch27', '2026-12-25', 'Kit Rowan', '(202) 555-0141', 'scheduled', 9101), ('launch27', '2026-12-25', 'Kit Rowan', '202-555-0141', 'scheduled', 9102),
      ('launch27', '2026-12-25', 'Jules Arden', '(202) 555-0142', 'scheduled', 9103), ('launch27', '2026-12-25', 'Marlo Pike', '(202) 555-0143', 'scheduled', 9104),
      ('launch27', '2026-12-25', 'Cass Vey', '(202) 555-0144', 'cancelled', 9105), ('launch27', '2026-12-25', 'Ned Quill', NULL, 'scheduled', 9106),
      ('launch27', '2026-12-26', 'Other Day', '(202) 555-0145', 'scheduled', 9107)`);
    const ask = "@Grant text everyone booked on Christmas that we're closed";
    const [asked]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('schedule', 'Robin Vale', 'office', ?)", [ask]);
    const message: ChatRow = { id: Number(asked.insertId), channel: "schedule", cleanerJobId: null, dmThread: null, authorName: "Robin Vale", authorRole: "office",
      body: ask, quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(T0) };
    const { run: tool, placeGroupTexts } = await createMayaTools(db, message, { nowMs: () => clock, teammate: { name: "Grant", role: "Office", channel: "schedule", place: "the Schedule board" },
      post: { broadcast: vi.fn(), push: vi.fn(async () => undefined) } });
    const closed = "Hi {name}! We don't offer service on Christmas. Which day works instead?";

    // Two customers one by one: sent. The third: refused, with group_text named.
    expect((await tool("text_customer", { phone: "(202) 555-0142", customerName: "Jules Arden", text: closed.replace("{name}", "Jules") })).action).toMatchObject({ ok: true });
    expect((await tool("text_customer", { phone: "(202) 555-0143", customerName: "Marlo Pike", text: closed.replace("{name}", "Marlo") })).action).toMatchObject({ ok: true });
    const third = await tool("text_customer", { phone: "(202) 555-0141", customerName: "Kit Rowan", text: closed.replace("{name}", "Kit") });
    expect(JSON.stringify(third.output)).toMatch(/3rd customer.*group_text.*customers/);
    expect(fakes.sendSms).toHaveBeenCalledTimes(2);
    // Texting one of the same two again is still allowed (it isn't a 3rd person).
    expect((await tool("text_customer", { phone: "202-555-0142", text: "One more thing, Jules." })).action).toMatchObject({ ok: true });

    // The group text for everyone booked that day.
    const result = await tool("group_text", { title: "Closed on Christmas", text: closed, who: "customers", date: "2026-12-25" });
    expect(result.action).toMatchObject({ ok: true, summary: expect.stringContaining("Drafted a group text to 1 person") });
    expect(JSON.stringify(result.output)).toContain("Ned Quill (no phone saved)");
    await placeGroupTexts(null);
    const [cards]: any = await pool.query("SELECT metadata FROM ops_chat_messages WHERE authorName = 'Grant'");
    const id = JSON.parse(cards[0].metadata).groupText.id as number;
    const onCard = await loadRecipients(db, id);
    expect(onCard.map((person) => [person.name, person.included, person.note?.startsWith("Texted one by one") ? "already" : person.note]).sort()).toEqual([
      ["Jules Arden", false, "already"], ["Kit Rowan", true, "2 cleanings"], ["Marlo Pike", false, "already"]]);
    expect(fakes.sendSms).toHaveBeenCalledTimes(3);

    // Send: only Kit Rowan gets it, once, with their first name. Nobody already texted gets it again.
    const quo = fakeQuo();
    await sendGroupText(db, id, "Robin Vale", depsWith(quo.send));
    await groupTextJobsIdle();
    expect(Array.from(quo.delivered.entries())).toEqual([["+12025550141", 1]]);
    expect(quo.bodies.get("+12025550141")).toBe("Hi Kit! We don't offer service on Christmas. Which day works instead?");

    // Named customers work too, and teams are untouched by who "customers".
    const named = await tool("group_text", { title: "Closed", text: closed, who: "customers", customers: [{ name: "Other Day", phone: "(202) 555-0145" }, { name: "Bad", phone: "12" }] });
    expect(named.action).toMatchObject({ ok: true });
    expect(JSON.stringify(named.output)).toContain("Bad (not a US phone)");
    expect((await tool("group_text", { title: "Closed", text: closed, who: "customers" })).action).toMatchObject({ ok: false });
    await pool.query("DELETE FROM leadflow_jobs");
  });
});
