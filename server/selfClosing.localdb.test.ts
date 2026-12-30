// Self-closing cards (owner-approved 2026-12-29) on a real local throwaway TiDB (127.0.0.1 only): each kind of card with
// proof, without proof and with misleading proof; two servers at once; nothing sent. Invented data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { cleanerJobs, customerPortalServiceRequests, leadflowJobs, opsChatMessages } from "../drizzle/schema";

const outside = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", () => new Proxy({ sendSms: async (input: unknown) => { outside.calls.push(input); return { success: true }; } } as Record<string, unknown>,
  { get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : () => { outside.calls.push(key); }), has: () => true }));

// Felix on his own (owner, 2026-12-30): on for these tests of how his cards wait for him; the last test turns it off.
const felixState = vi.hoisted(() => ({ on: true }));
vi.mock("./maya/felixPause", async (original) => ({ ...(await original<typeof import("./maya/felixPause")>()), felixSwitch: async () => ({ on: felixState.on, since: null }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const run = url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url) ? describe : describe.skip;
const NOW = Date.parse("2026-12-29T15:00:00-05:00"), MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const TODAY = "2026-12-29";
/** Times go in the way the app itself writes them (UTC). */
const utc = (at: number) => new Date(at).toISOString().slice(0, 23).replace("T", " ");
let pool: mysql.Pool, db: any, n = 0;
const phone = () => `+1302555${String(1000 + ++n).padStart(4, "0")}`;
const signals: string[] = [];
const check = async (now = NOW) => (await import("./selfClosing")).closeHandledCards(db, now, { broadcast: event => { signals.push(event); } });
const forget = async () => (await import("./selfClosing")).forgetOpenCards();

async function card(quickAction: string, metadata: Record<string, unknown>, o: { at?: number; cleanerJobId?: number; cardStatus?: string } = {}) {
  const [res] = await db.insert(opsChatMessages).values({ channel: "command", from: "System", authorName: "System", authorRole: "system", body: "Invented card", quickAction,
    metadata: JSON.stringify(metadata), cleanerJobId: o.cleanerJobId ?? null, cardStatus: o.cardStatus ?? "active", createdAt: new Date(o.at ?? NOW - 2 * HOUR) } as any);
  return Number(res.insertId);
}
const read = async (id: number) => { const [row] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.id, id)); return { ...row, meta: JSON.parse(row.metadata) }; };
const doneNote = async (id: number) => { const { meta } = await read(id); return meta.boardCard?.doneBy ? `${meta.boardCard.doneBy} | ${meta.boardCard.note}` : null; };
async function job(jobStatus: string | null, o: { bookingId?: number; jobDate?: string; etaTimestamp?: number } = {}) {
  const [res] = await db.insert(cleanerJobs).values({ completedJobId: 0, bookingId: o.bookingId ?? 990000 + ++n, cleanerProfileId: 1, cleanerName: "Team Alpha (fictional)", jobDate: o.jobDate ?? TODAY,
    bookingStatus: "assigned", jobStatus, etaTimestamp: o.etaTimestamp ?? null, photoSubmitted: 0, flagged: 0 } as any);
  return Number(res.insertId);
}
const history = (jobId: number, status: string, at: number, source = "cleaner_app") => pool.query("INSERT INTO job_status_history (cleanerJobId, status, changedAt, source) VALUES (?,?,?,?)", [jobId, status, utc(at), source]);
const talk = (to: string, o: { at?: number; outcome?: string; direction?: string; seconds?: number; agent?: string | null } = {}) => pool.query(
  `INSERT INTO lead_call_attempts (callKey, source, leadPhone, direction, agentName, startedAtMs, durationSec, outcome, createdAtMs, updatedAtMs) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  [`quo:${++n}`, "quo", to.slice(-10), o.direction ?? "outgoing", o.agent === undefined ? "Dana Fictional" : o.agent, o.at ?? NOW - HOUR, o.seconds ?? 120, o.outcome ?? "answered", NOW, NOW]);
const staffText = (to: string, at: number, source = "quo") => pool.query(
  "INSERT INTO instinct_conversation_pauses (phone, pausedAtMs, pausedUntilMs, source, byName, updatedAtMs) VALUES (?,?,?,?,?,?)", [to, at, at + HOUR, source, "Dana Fictional", at]);
const missed = async (from: string, at = NOW - 2 * HOUR) => Number(((await pool.query("INSERT INTO missed_calls (openphoneCallId, phoneNumberId, callerPhone, calledAt, calledBack) VALUES (?,'PNinvented',?,?,0)", [`AC${++n}`, from, utc(at)]))[0] as any).insertId);
const missedRow = async (id: number) => ((await pool.query("SELECT calledBack, calledBackByAgentName by_, notes FROM missed_calls WHERE id = ?", [id]))[0] as any[])[0];
const callback = async (from: string, at = NOW - 2 * HOUR) => Number(((await pool.query("INSERT INTO callback_tasks (callerPhone, completed, createdAt) VALUES (?,0,?)", [from, utc(at)]))[0] as any).insertId);
const callbackRow = async (id: number) => ((await pool.query("SELECT completed, completedByAgentName by_ FROM callback_tasks WHERE id = ?", [id]))[0] as any[])[0];

async function task(customerPhone: string, items: Array<{ id: string; title: string }>, o: { title?: string; claimed?: boolean } = {}) {
  const receivedAt = NOW - 2 * HOUR, sessionId = 700000 + ++n, owner = o.claimed ? { id: "agent-7", name: "Dana Fictional" } : null;
  const [res] = await db.insert(opsChatMessages).values({ channel: "command", from: "Instinct", authorName: "Instinct", authorRole: "system", body: "Invented task", quickAction: "claude_customer_task",
    sessionId, cardStatus: "active", createdAt: new Date(receivedAt), metadata: "{}" } as any);
  const id = Number(res.insertId);
  const saved = { id, version: 1, kind: "claude_customer_task", sessionId, customerName: "Invented Customer", customerPhone, sourceMessageId: `msg-${id}`, sourceText: "Can you help?", receivedAt,
    receivingPhoneNumberId: "PNinvented", receivingPhoneNumber: "+13025550000", title: o.title ?? "Review customer message after reply failure",
    items: items.map(item => ({ ...item, evidenceQuote: "Can you help?", completedBy: null, completedAt: null })), status: owner ? "claimed" : "unclaimed", owner, claimedAt: owner ? receivedAt : null,
    completedAt: null, completedBy: null, completionNote: null, reply: { text: "No customer reply was submitted.", status: "suppressed", providerMessageId: null },
    activity: [{ action: "created", actor: null, at: receivedAt, note: null }] };
  const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
  const store = createClaudeCustomerTaskPersistence();
  await db.update(opsChatMessages).set({ metadata: JSON.stringify({ taskId: id, task: saved }) }).where(eq(opsChatMessages.id, id));
  store.parseTask((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id]) as any)[0][0]); // the invented task is a valid one
  return id;
}
const REVIEW = "Review the unanswered customer message and follow up";

async function visit(o: { date: string; start?: string | null; status?: string; bookingId?: number; extras?: string; updatedAt?: number }) {
  const [res] = await db.insert(leadflowJobs).values({ origin: "native", bookingId: o.bookingId ?? 880000 + ++n, jobDate: o.date, serviceDateTime: o.start ?? `${o.date}T09:00:00-05:00`,
    customerName: "Invented Customer", customerPhone: "+13025550199", jobAddress: "1 Fictional Lane", bookingStatus: o.status ?? "assigned", jobTotalCents: 16000, extras: o.extras ?? null } as any);
  await pool.query("UPDATE leadflow_jobs SET updatedAt = ? WHERE id = ?", [utc(o.updatedAt ?? NOW - HOUR), res.insertId]);
  return Number(res.insertId);
}
async function portalCard(kind: "reschedule" | "add_extras", visitId: number, o: { date?: string; extras?: unknown[] } = {}) {
  const publicRequestNumber = `REQ-${++n}`, at = new Date(NOW - 2 * HOUR);
  await db.insert(customerPortalServiceRequests).values({ publicRequestNumber, accountId: 1, serviceId: kind, serviceName: kind, customerName: "Invented Customer", customerPhone: "+13025550199",
    customerRequest: "x", scopeSelections: { bookingSource: "leadflow", bookingId: visitId, originalSchedule: "2027-01-02 09:00", extras: o.extras ?? [] }, address: "1 Fictional Lane",
    requestedLocalDate: o.date ?? "2027-01-05", requestedLocalTime: "Morning (8:00–11:00 AM)", estimatedTotalCents: 0, createdAt: at, updatedAt: at } as any);
  return card(`customer_portal_${kind}_request`, { publicRequestNumber });
}
const change = (kind: string, bookingId: number, o: { from?: string; to?: string; leadflowJobId?: number }) => card("launch27_change", { version: 1, kind, bookingId, publicBookingNumber: "B-1",
  customerName: "Invented Customer", launch27Key: `id:${5000 + ++n}`, from: o.from ? { date: o.from, time: "09:00" } : null, to: o.to ? { date: o.to, time: "09:00" } : null,
  leadflowJobId: o.leadflowJobId ?? null, detectedAt: NOW - 2 * HOUR });

run("self-closing cards", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { outside.calls.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }); db = drizzle(pool); process.env.DATABASE_URL = url;
  });
  afterAll(async () => { expect(outside.calls).toEqual([]); vi.unstubAllGlobals(); await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["ops_chat_messages", "cleaner_jobs", "job_status_history", "cleaner_portal_job_progress", "leadflow_jobs", "bookings", "missed_calls", "callback_tasks", "lead_call_attempts",
      "instinct_conversation_pauses", "conversation_sessions", "voice_calls", "field_mgmt_log", "job_sms_replies", "customer_portal_service_requests", "cron_heartbeats", "gmail_state"])
      await pool.query(`DELETE FROM \`${table}\``);
    signals.length = 0; await forget();
  });

  it("team cards: arrived and on the way close; no proof, the overnight 'completed' and a late ETA on the way stay", async () => {
    const arrived = await job("in_progress"), way = await job("on_the_way"), silent = await job(null), swept = await job("completed");
    await history(arrived, "arrived", NOW - HOUR); await history(way, "on_the_way", NOW - HOUR); await history(swept, "completed", NOW - HOUR, "engine");
    const a = await card("noshow_alert", { cleanerJobId: arrived }), late = await card("stale_eta", {}, { cleanerJobId: arrived }), b = await card("possible_noshow", {}, { cleanerJobId: way });
    const open = [await card("stale_eta", {}, { cleanerJobId: way }), await card("noshow_alert", {}, { cleanerJobId: silent }), await card("post_start_overdue", {}, { cleanerJobId: swept })];
    expect(await check()).toBe(3);
    expect(await doneNote(a)).toBe("LeadFlow | Closed by LeadFlow: team arrived 2:00 PM");
    expect(await doneNote(late)).toBe("LeadFlow | Closed by LeadFlow: team arrived 2:00 PM");
    expect(await doneNote(b)).toBe("LeadFlow | Closed by LeadFlow: team on the way since 2:00 PM");
    for (const id of open) expect(await doneNote(id)).toBeNull();
    expect((await read(a)).cardStatus).toBe("active"); // the jobs' own flag is not touched
    expect(signals).toEqual(["task_update"]);
  });

  it("the teammate looks first (restored 2026-12-29): a tap never closes a no check-in, overdue or late-call card before Felix has worked it", async () => {
    const { cardsToFollowThrough, claimCard, finishCard } = await import("./maya/followThrough");
    const { closeArrivalCardsFor } = await import("./selfClosing");
    const jobId = await job("in_progress"); await history(jobId, "arrived", NOW - MINUTE);
    const at = NOW - 3 * MINUTE;
    const mine = [await card("possible_noshow", {}, { cleanerJobId: jobId, at }), await card("post_start_overdue", {}, { cleanerJobId: jobId, at }),
      await card("eta_call_result", { resultType: "no_answer" }, { cleanerJobId: jobId, at })];
    const others = [await card("noshow_alert", {}, { cleanerJobId: jobId, at }), await card("stale_eta", {}, { cleanerJobId: jobId, at })];
    // The tap itself, and the every-minute check: only the two that a tap always took away.
    expect(await closeArrivalCardsFor(db, [jobId], NOW)).toBe(2);
    for (const id of others) expect(await doneNote(id)).toContain("team arrived");
    expect(await check()).toBe(0);
    const waiting = (await cardsToFollowThrough(db, NOW)).filter((row: any) => mine.includes(row.id));
    expect(waiting.map((row: any) => row.id)).toEqual(mine);
    // Felix is on the first one: it stays open while he works, and closes on the next check once he is finished.
    const replyId = (await claimCard(db, waiting[0], { name: "Felix", channel: "same-day-operations" } as any))!;
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [utc(NOW), replyId]);
    expect(await check()).toBe(0);
    await finishCard(db, replyId, waiting[0], { state: "needs_you", text: "The team is 20 minutes late. OK to tell the customer?", summary: "OK to tell the customer?" });
    expect(await check()).toBe(1);
    expect(await doneNote(mine[0])).toContain("team arrived");
    expect(await doneNote(mine[1])).toBeNull();
    // Half an hour old: no teammate picks it up any more, so it no longer waits.
    expect(await check(NOW + 28 * MINUTE)).toBe(2);
  });

  it("the teammate looks first: a card a person claimed, or with the AI teammates off, closes on the proof as before", async () => {
    const { closeHandledCards } = await import("./selfClosing");
    const jobId = await job("in_progress"); await history(jobId, "arrived", NOW - MINUTE);
    const claimed = await card("possible_noshow", { boardCard: { claimedBy: "Dana Fictional", claimedAt: NOW, doneBy: null, doneAt: null, note: null, v: 1 } }, { cleanerJobId: jobId, at: NOW - MINUTE });
    const free = await card("post_start_overdue", {}, { cleanerJobId: jobId, at: NOW - MINUTE });
    expect(await check()).toBe(1);
    expect(await doneNote(claimed)).toContain("team arrived");
    expect(await doneNote(free)).toBeNull();
    expect(await closeHandledCards(db, NOW, { broadcast: () => {}, teammatesOn: async () => false })).toBe(1);
    expect(await doneNote(free)).toContain("team arrived");
  });

  it("Felix on his own off (2026-12-30): his cards wait for nobody, so a tap closes them as before AI teammates worked them", async () => {
    const { closeArrivalCardsFor } = await import("./selfClosing");
    const jobId = await job("in_progress"); await history(jobId, "arrived", NOW - MINUTE);
    const at = NOW - 3 * MINUTE;
    const cards = [await card("possible_noshow", {}, { cleanerJobId: jobId, at }), await card("post_start_overdue", {}, { cleanerJobId: jobId, at }),
      await card("noshow_alert", {}, { cleanerJobId: jobId, at })];
    felixState.on = false;
    try {
      expect(await closeArrivalCardsFor(db, [jobId], NOW)).toBe(3);
      for (const id of cards) expect(await doneNote(id)).toContain("team arrived");
    } finally { felixState.on = true; }
  });

  it("the teammate looks first on every other kind too (restored 2026-12-29): solved in the first minutes, the card still goes to them", async () => {
    const { cardsToFollowThrough, claimCard, finishCard } = await import("./maya/followThrough");
    const customer = phone(), to = phone(), jobId = await job(null);
    await staffText(customer, NOW - 30_000);
    await pool.query("INSERT INTO field_mgmt_log (cleanerJobId, step, recipientPhone, deliveryStatus, firedAt, success) VALUES (?,'invented',?,'delivered',?,1)", [jobId, to, utc(NOW - 30_000)]);
    const moved = await visit({ date: "2027-01-05" }), extras = await visit({ date: "2027-01-02", extras: '["inside_fridge"]' });
    await visit({ date: "2027-02-10", bookingId: 9101 });
    await pool.query("INSERT INTO cron_heartbeats (jobName, ranAt, resultSummary) VALUES ('gmail-health-check',?,'ok')", [utc(NOW - 10_000)]);
    const ids = [await task(customer, [{ id: "reply-failure-review", title: REVIEW }]), await card("sms_undelivered", { phone: to }, { cleanerJobId: jobId }),
      await portalCard("reschedule", moved), await portalCard("add_extras", extras, { extras: [{ id: "inside_fridge", label: "Inside fridge", quantity: 1 }] }),
      await change("added", 9101, { to: "2027-02-10" }), await card("gmail_reauth_required", {}), await card("sync_mismatch", { date: TODAY })];
    // All of them two minutes old, each with its proof already there.
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id IN (?)", [utc(NOW - 2 * MINUTE), ids]);
    await pool.query("UPDATE customer_portal_service_requests SET createdAt = ?", [utc(NOW - 2 * HOUR)]);
    await card("sync_ok", { date: TODAY }, { at: NOW - 30_000 });
    const closedNow = async () => { const out: number[] = []; for (const id of ids) { const row = await read(id); if (row.meta.boardCard?.doneBy || row.meta.resolution || row.meta.task?.status === "done") out.push(id); } return out; };
    expect(await check()).toBe(0);
    const waiting = (await cardsToFollowThrough(db, NOW)).filter((row: any) => ids.includes(row.id));
    expect(waiting.map((row: any) => row.id)).toEqual(ids);
    // Once the teammate has finished with them, each closes on its proof as before.
    for (const row of waiting) {
      const replyId = (await claimCard(db, row, { name: "Maya", channel: "command" } as any))!;
      await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [utc(NOW), replyId]);
    }
    expect(await check()).toBe(0);
    for (const row of waiting) {
      const [[reply]] = await pool.query("SELECT id FROM ops_chat_messages WHERE threadParentId = ? AND authorRole = 'agent'", [row.id]) as any;
      await finishCard(db, reply.id, row, { state: "checked", text: "Looked at it.", summary: "Looked at it." });
    }
    expect(await check()).toBe(ids.length);
    expect(await closedNow()).toEqual(ids);
  });

  it("team app marks count for LeadFlow visits, and a card a person claimed keeps their claim", async () => {
    const visitId = await visit({ date: TODAY }), jobId = await job("completed", { bookingId: -visitId });
    await pool.query("INSERT INTO cleaner_portal_job_progress (leadflowJobId, cleanerProfileId, teamId, jobStatus, arrivedAt, updatedAt, createdAt) VALUES (?,1,1,?,?,?,?)",
      [visitId, "completed", utc(NOW - HOUR), utc(NOW), utc(NOW)]);
    const id = await card("noshow_alert", { boardCard: { claimedBy: "Dana Fictional", claimedAt: NOW - HOUR, doneBy: null, doneAt: null, note: null, v: 1 } }, { cleanerJobId: jobId });
    expect(await check()).toBe(1);
    expect((await read(id)).meta.boardCard).toMatchObject({ claimedBy: "Dana Fictional", doneBy: "LeadFlow", note: "Closed by LeadFlow: team arrived 2:00 PM", v: 2 });
  });

  it("missed calls and callbacks: talking closes both, a text only the missed call; voicemail, Madison and an unsent text close nothing", async () => {
    const [talked, texted, voicemail, madison, unsent, sentHere] = [phone(), phone(), phone(), phone(), phone(), phone()];
    const m = [], c = [];
    for (const who of [talked, texted, voicemail, madison, unsent, sentHere]) { m.push(await missed(who)); c.push(await callback(who)); }
    await talk(talked); await staffText(texted, NOW - HOUR); await talk(voicemail, { outcome: "voicemail" });
    await talk(madison, { direction: "incoming" });
    await pool.query("INSERT INTO voice_calls (vapiCallId, callerPhone, createdAt) VALUES (?,?,?)", ["call-1", madison, utc(NOW - HOUR)]);
    await staffText(unsent, NOW - HOUR, "leadflow"); await staffText(sentHere, NOW - HOUR, "leadflow");
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?,?,?)", [sentHere, "Invented", JSON.stringify([{ role: "assistant", content: "Hi", ts: NOW - HOUR + 2000 }])]);
    expect(await check()).toBe(4);
    expect(await missedRow(m[0])).toEqual({ calledBack: 1, by_: "LeadFlow", notes: "Closed by LeadFlow: Dana talked to them 2:00 PM" });
    expect(await callbackRow(c[0])).toEqual({ completed: 1, by_: "LeadFlow: Dana talked to them 2:00 PM" });
    expect(await missedRow(m[1])).toMatchObject({ calledBack: 1, notes: "Closed by LeadFlow: Dana texted them 2:00 PM" });
    expect((await missedRow(m[5])).calledBack).toBe(1);
    for (const i of [2, 3, 4]) expect((await missedRow(m[i])).calledBack).toBe(0);
    for (const i of [1, 2, 3, 4, 5]) expect((await callbackRow(c[i])).completed).toBe(0);
    expect(signals).toContain("missed_call_resolved");
  });

  it("a call before the missed call, or with someone else, is not proof", async () => {
    const who = phone(), id = await missed(who, NOW - HOUR);
    await talk(who, { at: NOW - 2 * HOUR }); await talk(phone());
    expect(await check()).toBe(0);
    expect((await missedRow(id)).calledBack).toBe(0);
  });

  it("reply didn't send: a later staff text finishes the task; other steps stay open", async () => {
    const one = phone(), two = phone(), three = phone();
    const only = await task(one, [{ id: "item-1", title: REVIEW }], { claimed: true });
    const mixed = await task(two, [{ id: "item-1", title: "Move the cleaning" }, { id: "reply-failure-review", title: "Review the customer reply failure and follow up" }], { title: "Move the cleaning" });
    const quiet = await task(three, [{ id: "item-1", title: REVIEW }]);
    await staffText(one, NOW - HOUR); await staffText(two, NOW - HOUR);
    expect(await check()).toBe(2);
    const done = (await read(only)).meta.task, half = (await read(mixed)).meta.task;
    expect(done).toMatchObject({ status: "done", completedBy: { id: "leadflow-ai" }, completionNote: "Closed by LeadFlow: Dana replied 2:00 PM" });
    expect(done.activity.map((a: any) => a.note)).toContain("Took over from Dana Fictional (agent-7).");
    expect(half.status).toBe("unclaimed");
    expect(half.items.map((item: any) => Boolean(item.completedBy))).toEqual([false, true]);
    expect((await read(quiet)).meta.task.status).toBe("unclaimed");
    expect(await check(NOW + MINUTE)).toBe(0);
  });

  it("undelivered text: only a later delivered text to the same phone on the same job", async () => {
    const jobId = await job(null), good = phone(), other = phone();
    const yes = await card("sms_undelivered", { phone: good }, { cleanerJobId: jobId }), no = await card("sms_undelivered", { phone: other }, { cleanerJobId: jobId });
    const log = (to: string, status: string, at: number) => pool.query("INSERT INTO field_mgmt_log (cleanerJobId, step, recipientPhone, deliveryStatus, firedAt, success) VALUES (?,?,?,?,?,1)", [jobId, `s${++n}`, to, status, utc(at)]);
    await log(good, "delivered", NOW - HOUR); await log(other, "undelivered", NOW - HOUR); await log(other, "delivered", NOW - 3 * HOUR);
    expect(await check()).toBe(1);
    expect(await doneNote(yes)).toBe("LeadFlow | Closed by LeadFlow: a later text reached them 2:00 PM");
    expect(await doneNote(no)).toBeNull();
  });

  it("My Home requests close only when the booking shows exactly what they asked for", async () => {
    const moved = await visit({ date: "2027-01-05" }), waiting = await visit({ date: "2027-01-02" }), wrongTime = await visit({ date: "2027-01-05", start: "2027-01-05T14:00:00-05:00" });
    const withFridge = await visit({ date: "2027-01-02", extras: '["inside_fridge"]' }), without = await visit({ date: "2027-01-02", extras: '["inside_oven"]' });
    const fridge = [{ id: "inside_fridge", label: "Inside fridge", quantity: 1 }];
    const a = await portalCard("reschedule", moved), e = await portalCard("add_extras", withFridge, { extras: fridge });
    const open = [await portalCard("reschedule", waiting), await portalCard("reschedule", wrongTime), await portalCard("add_extras", without, { extras: fridge })];
    expect(await check()).toBe(2);
    expect(await doneNote(a)).toBe("LeadFlow | Closed by LeadFlow: the cleaning is now on Jan 5, as they asked");
    expect(await doneNote(e)).toBe("LeadFlow | Closed by LeadFlow: Inside fridge is on the booking");
    for (const id of open) expect(await doneNote(id)).toBeNull();
  });

  it("Launch27 changes close when LeadFlow matches; not when it doesn't, was cleaned after all, or the day has passed", async () => {
    const [b1, b2, b3, b4, b5] = [1, 2, 3, 4, 5].map(k => 870000 + k);
    await visit({ bookingId: b1, date: "2027-01-05" }); await visit({ bookingId: b2, date: "2027-01-02" });
    const gone = await visit({ bookingId: b3, date: "2027-01-02", status: "cancelled" }), cleaned = await visit({ bookingId: b4, date: TODAY, status: "completed" });
    const matched = [await change("moved", b1, { from: "2027-01-02", to: "2027-01-05" }), await change("cancelled", b3, { from: "2027-01-02", leadflowJobId: gone })];
    const open = [await change("moved", b2, { from: "2027-01-02", to: "2027-01-05" }), await change("cancelled", b4, { from: TODAY, leadflowJobId: cleaned }), await change("cancelled", b5, { from: "2026-12-28" })];
    expect(await check()).toBe(2);
    for (const id of matched) expect(await read(id)).toMatchObject({ cardStatus: "resolved", meta: { resolution: { outcome: "matched", by: "LeadFlow" } } });
    for (const id of open) expect(await read(id)).toMatchObject({ cardStatus: "active" });
  });

  it("Gmail and sync: closes after a later good check, not an earlier or failed one", async () => {
    const sign = await card("gmail_reauth_required", {}), renew = await card("cron_failure", { cronName: "gmail-watch-renew" }), otherJob = await card("cron_failure", { cronName: "something-else" });
    const sync = await card("sync_mismatch", { date: TODAY }), otherDay = await card("sync_mismatch", { date: "2026-12-28" });
    const beat = (summary: string, at: number) => pool.query("INSERT INTO cron_heartbeats (jobName, ranAt, resultSummary) VALUES (?,?,?)", ["gmail-health-check", utc(at), summary]);
    await beat("ok", NOW - 3 * HOUR); await pool.query("INSERT INTO gmail_state (id, refreshToken, watchExpiration) VALUES (1,'invented',?)", [NOW + DAY]);
    expect(await check()).toBe(0);
    await beat("error: sign-in", NOW - HOUR); expect(await check(NOW + MINUTE)).toBe(0);
    await beat("ok", NOW - 5 * MINUTE); await pool.query("UPDATE gmail_state SET watchExpiration = ?", [NOW + 6 * DAY]);
    await card("sync_ok", { date: TODAY }, { at: NOW - 10 * MINUTE });
    expect(await check(NOW + 2 * MINUTE)).toBe(3);
    for (const id of [sign, renew, sync]) expect(await doneNote(id)).toContain("LeadFlow | Closed by LeadFlow: ");
    for (const id of [otherJob, otherDay]) expect(await doneNote(id)).toBeNull();
  });

  it("two servers at once close each card once, and a finished or older card is never touched", async () => {
    const jobId = await job("in_progress"), who = phone(), t = await task(who, [{ id: "item-1", title: REVIEW }]), m = await missed(who);
    const ids = []; for (let i = 0; i < 10; i++) ids.push(await card("noshow_alert", {}, { cleanerJobId: jobId }));
    const done = await card("noshow_alert", { boardCard: { claimedBy: "Dana Fictional", claimedAt: 1, doneBy: "Dana Fictional", doneAt: 2, note: null, v: 2 } }, { cleanerJobId: jobId });
    const old = await card("noshow_alert", {}, { cleanerJobId: jobId, at: NOW - 31 * DAY });
    await staffText(who, NOW - HOUR);
    await forget(); const first = check(); await forget(); const second = check();
    expect((await first) + (await second)).toBe(12);
    for (const id of ids) expect((await read(id)).meta.boardCard.v).toBe(1);
    expect((await read(t)).meta.task.activity.filter((a: any) => a.action === "completed")).toHaveLength(1);
    expect((await missedRow(m)).calledBack).toBe(1);
    expect((await read(done)).meta.boardCard).toMatchObject({ doneBy: "Dana Fictional", v: 2 });
    expect(await doneNote(old)).toBeNull();
  });

  it("a normal minute finds a card made after the last check and one already open", async () => {
    const first = await job(null), second = await job(null), a = await card("noshow_alert", {}, { cleanerJobId: first });
    expect(await check()).toBe(0);
    const b = await card("noshow_alert", {}, { cleanerJobId: second, at: NOW + 30_000 });
    await db.update(cleanerJobs).set({ jobStatus: "in_progress" }).where(sql`id IN (${first}, ${second})`);
    expect(await check(NOW + MINUTE)).toBe(2);
    for (const id of [a, b]) expect(await doneNote(id)).toContain("team is there");
  });

  it("the reopen script reopens everything LeadFlow closed, and nothing a person closed", async () => {
    const jobId = await job("in_progress"), who = phone(), other = phone();
    const id = await card("noshow_alert", {}, { cleanerJobId: jobId }), byPerson = await card("noshow_alert", { boardCard: { claimedBy: "Dana Fictional", claimedAt: 1, doneBy: "Dana Fictional", doneAt: 2, note: null, v: 2 } });
    const t = await task(who, [{ id: "item-1", title: REVIEW }]), m = await missed(other), c = await callback(other);
    await visit({ bookingId: 875000, date: "2027-01-05" }); const l = await change("moved", 875000, { from: "2027-01-02", to: "2027-01-05" });
    await pool.query("INSERT INTO missed_calls (openphoneCallId, phoneNumberId, callerPhone, calledAt, calledBack, calledBackByAgentName) VALUES ('ACperson','PNinvented',?,?,1,'Dana Fictional')", [other, utc(NOW)]);
    await staffText(who, NOW - HOUR); await talk(other);
    expect(await check()).toBe(5);
    const script = readFileSync("docs/claude/rollback/self-closing-cards-reopen.sql", "utf8").replace(/^--.*$/gm, "");
    for (const statement of script.split(";").map(part => part.trim()).filter(Boolean)) await pool.query(statement);
    expect(await doneNote(id)).toBeNull();
    expect(await doneNote(byPerson)).toContain("Dana Fictional");
    expect((await read(t)).meta.task).toMatchObject({ status: "unclaimed", owner: null, completedBy: null });
    const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
    createClaudeCustomerTaskPersistence().parseTask((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [t]) as any)[0][0]);
    expect(await read(l)).toMatchObject({ cardStatus: "active" });
    expect((await missedRow(m)).calledBack).toBe(0);
    expect((await callbackRow(c)).completed).toBe(0);
    expect(((await pool.query("SELECT COUNT(*) k FROM missed_calls WHERE calledBack = 1"))[0] as any[])[0].k).toBe(1);
  });

  it("one kind of card failing never stops the others", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const jobId = await job("in_progress"), id = await card("noshow_alert", {}, { cleanerJobId: jobId });
    await card("gmail_reauth_required", {});
    const broken = new Proxy(db, { get: (target, key) => (key === "select" ? (cols: any) => { if (cols?.until) throw new Error("invented failure"); return target.select(cols); } : typeof target[key] === "function" ? target[key].bind(target) : target[key]) });
    expect(await (await import("./selfClosing")).closeHandledCards(broken, NOW, { broadcast: () => {} })).toBe(1);
    expect(await doneNote(id)).toContain("LeadFlow");
    quiet.mockRestore();
  });

  it("overnight: a job never marked arrived keeps its late-ETA card, marked done; a new one can still be posted later", async () => {
    const jobId = await job("completed"), id = await card("stale_eta", {}, { cleanerJobId: jobId });
    const { closeLateEtaCardsOvernight, stillOpenForLeadFlow } = await import("./selfClosing");
    const blocking = async () => (await db.select({ id: opsChatMessages.id }).from(opsChatMessages).where(sql`${opsChatMessages.id} = ${id} AND ${stillOpenForLeadFlow}`)).length;
    expect(await blocking()).toBe(1);
    expect(await closeLateEtaCardsOvernight(db, [jobId], NOW)).toBe(1);
    expect(await doneNote(id)).toBe("LeadFlow | Closed by LeadFlow: the day ended and the team never marked arrived");
    expect(await blocking()).toBe(0);
  });
});
