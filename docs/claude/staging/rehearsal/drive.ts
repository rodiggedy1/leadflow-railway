/**
 * REHEARSAL ONLY (scratchpad, never part of the app). Drives the staging build's real text pipeline end to end:
 * invented customer -> simulated inbound text (the real OpenPhone webhook route) -> real Claude answer (via the relay) ->
 * real reply, tasks, booking changes and confirmations -> checks on the database, prices, outgoing texts and task outcomes.
 * Run with tsx from the repository root (started by run.sh). Env: DB_URL, APP_URL, SMS_LOG, OUT, REPS, ONLY, PAR.
 */
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, schedulingTeams } from "../../../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../../../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "../../../../server/leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../../../../server/bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../../../../server/utils/businessTime";
import * as actions from "../../../../server/instinct/claudeBookingActions";

const DB_URL = process.env.DB_URL!, APP = process.env.APP_URL ?? "http://127.0.0.1:3996", SMS_LOG = process.env.SMS_LOG!, OUT = process.env.OUT!;
const REPS = Number(process.env.REPS ?? 1), PAR = Number(process.env.PAR ?? 4), ONLY = (process.env.ONLY ?? "").split(",").filter(Boolean);
const CS_LINE = "PNsim0000002", CS_NUMBER = "+19992000002", TEAM = "Equipo Ensayo (Fictional)", TEAM_PHONE = "+13025550990";
let pool: mysql.Pool, db: any;
const rows = (r: unknown): any[] => (r as any)[0];
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const dayName = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(new Date(`${d}T12:00:00Z`));
const monthDay = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));
const longDate = (d: string) => `${dayName(d)}, ${monthDay(d)}`;
const ORD = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth",
  "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth",
  "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first"];
const ordinal = (d: string) => ORD[Number(d.slice(8, 10))];
/** The next date on or after `from` that falls on the weekday (0 = Sunday). */
const nextWeekday = (from: string, weekday: number) => { let d = from; while (new Date(`${d}T12:00:00Z`).getUTCDay() !== weekday) d = addDays(d, 1); return d; };
let phoneSeq = Number(process.env.PHONE_START ?? 7000);
const newPhone = () => `+1302557${String(++phoneSeq).padStart(4, "0")}`;
let teamId = 0;

// ───────────── invented customers ─────────────
type Customer = { kind: string; phone: string; name: string; bookingId?: number; jobs: Record<string, number>; dates: Record<string, string> };
async function booking(phone: string, name: string, o: { date: string; time: string; recurrence: string; status?: string; extras?: Array<{ id: string; quantity: number }> }) {
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House", condition: 5, maidCount: 1,
    hourCount: 1, extras: o.extras ?? [], recurrence: o.recurrence } as any);
  const n = phoneSeq, now = new Date(), first = (snapshot as any).firstCleaningTotalCents ?? 20000, future = o.recurrence === "one-time" ? null : ((snapshot as any).futureVisitTotalCents ?? 18000);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-RH${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-a000-${String(Date.now()).slice(-8)}${String(n).slice(-4).padStart(4, "0")}`,
    commandHash: "c".repeat(64), source: "public", status: o.status ?? "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: name, customerPhone: phone, customerEmail: `${name.split(" ")[0].toLowerCase()}@example.invalid`, serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: o.extras ?? [], specialRequestNotes: [], address: "12 Rehearsal Ave, Wilmington, DE 19801", requestedLocalDate: o.date, requestedLocalTime: o.time,
    requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(o.date, o.time, "America/New_York"), recurrence: o.recurrence,
    pricingVersion: "public-book-v2", firstCleaningTotalCents: first, futureVisitTotalCents: future, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingAssignments).values({ bookingId: b, teamId, teamName: TEAM, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  return { b, first, future };
}
async function job(b: number, c: { phone: string; name: string }, date: string, time: string, recurrence: string, extra: Record<string, unknown>) {
  return Number(((await db.insert(leadflowJobs).values({ bookingId: b, jobDate: date, serviceDateTime: iso(date, time), customerName: c.name, customerPhone: c.phone,
    customerEmail: `${c.name.split(" ")[0].toLowerCase()}@example.invalid`, jobAddress: "12 Rehearsal Ave, Wilmington, DE 19801", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1,
    extras: "[]", frequency: nativeBookingFrequency(recurrence as any), bookingStatus: "assigned", teamName: TEAM, teamId, origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, ...extra } as any))[0] as any).insertId);
}
/** One-time LeadFlow booking, `inDays` from today at `time` ($200 standard 2 bed / 1 bath, or with extras). */
async function oneTime(o: { date?: string; inDays?: number; time?: string; extras?: Array<{ id: string; quantity: number }> } = {}): Promise<Customer> {
  const phone = newPhone(), name = "Rita Fictional", date = o.date ?? addDays(today(), o.inDays ?? 6), time = o.time ?? "10:00";
  const { b, first } = await booking(phone, name, { date, time, recurrence: "one-time", extras: o.extras });
  const next = await job(b, { phone, name }, date, time, "one-time", { jobTotalCents: first, extras: JSON.stringify(o.extras ?? []) });
  return { kind: "one-time", phone, name, bookingId: b, jobs: { next }, dates: { next: date } };
}
/** Weekly LeadFlow schedule: two completed visits, then the next three (`inDays`, +7, +14) at 10:00. */
async function weekly(o: { inDays?: number } = {}): Promise<Customer> {
  const phone = newPhone(), name = "Nora Fictional", next = addDays(today(), o.inDays ?? 3), first = addDays(next, -14), time = "10:00", now = new Date();
  const { b } = await booking(phone, name, { date: first, time, recurrence: "weekly" });
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time, timeZone: "America/New_York",
    firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  const c = { phone, name }, jobs: Record<string, number> = {};
  jobs.past1 = await job(b, c, first, time, "weekly", { bookingStatus: "completed", jobTotalCents: 20000, nextOccurrenceCreatedAt: now });
  jobs.past2 = await job(b, c, addDays(first, 7), time, "weekly", { bookingStatus: "completed", jobTotalCents: 18000, nextOccurrenceCreatedAt: now, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
  jobs.next = await job(b, c, next, time, "weekly", { jobTotalCents: 18000, nextOccurrenceCreatedAt: now, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
  jobs.next2 = await job(b, c, addDays(next, 7), time, "weekly", { jobTotalCents: 18000, nextOccurrenceCreatedAt: now, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
  jobs.next3 = await job(b, c, addDays(next, 14), time, "weekly", { jobTotalCents: 18000, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
  return { kind: "weekly", phone, name, bookingId: b, jobs, dates: { next, next2: addDays(next, 7), next3: addDays(next, 14) } };
}
/** A past one-time customer whose cleaning was completed 12 days ago (nothing upcoming). */
async function pastCustomer(): Promise<Customer> {
  const phone = newPhone(), name = "Otto Fictional", date = addDays(today(), -12);
  const { b, first } = await booking(phone, name, { date, time: "10:00", recurrence: "one-time", status: "completed" });
  const done = await job(b, { phone, name }, date, "10:00", "one-time", { bookingStatus: "completed", jobTotalCents: first });
  return { kind: "past", phone, name, bookingId: b, jobs: { done }, dates: { done } };
}
async function newLead(): Promise<Customer> { return { kind: "new", phone: newPhone(), name: "", jobs: {}, dates: {} }; }

// ───────────── the pipeline ─────────────
type Sms = { at: number; to: string[]; content: string };
function smsSince(at: number): Sms[] {
  if (!fs.existsSync(SMS_LOG)) return [];
  return fs.readFileSync(SMS_LOG, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter((s: Sms) => s.at >= at);
}
let msgSeq = 0;
async function postText(phone: string, text: string) {
  const id = `RH${Date.now()}${++msgSeq}`, createdAt = new Date().toISOString();
  const event = { id: `EV${id}`, object: "event", type: "message.received", createdAt, data: { object: { id, object: "message", from: phone, to: [CS_NUMBER], direction: "incoming",
    text, body: text, status: "received", createdAt, phoneNumberId: CS_LINE, userId: null, media: [] } } };
  const res = await fetch(`${APP}/api/webhooks/openphone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(event) });
  if (res.status !== 200) throw new Error(`webhook answered ${res.status}`);
  return id;
}
async function draftFor(id: string) { return rows(await pool.query("SELECT id, sessionId, status, errorStage, errorCode, generatedDraft FROM madison_sms_drafts WHERE inboundOpenPhoneId = ?", [id]))[0]; }
async function tasksFor(sessionId: number) {
  const found = rows(await pool.query("SELECT id, metadata, activeDedupKey, cardStatus FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ? ORDER BY id", [sessionId]));
  const out = [];
  for (const row of found) {
    const meta = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
    const view = await actions.getBookingActionView(db, Number(row.id)).catch(() => null);
    out.push({ id: Number(row.id), key: row.activeDedupKey, status: meta?.task?.status ?? meta?.status ?? row.cardStatus, title: meta?.task?.title,
      items: (meta?.task?.items ?? []).map((i: any) => ({ title: i.title, status: i.status })), action: view?.record ? {
        type: view.record.request?.type, visitDate: view.record.request?.visitDate, newDate: view.record.request?.newDate, newTime: view.record.request?.newTime,
        scope: view.record.request?.scope, extras: view.record.request?.extras, instructions: view.record.request?.instructions, status: view.record.status,
        autopilot: view.record.autopilot ? { outcome: view.record.autopilot.outcome, done: view.record.autopilot.done, notes: view.record.autopilot.notes ?? view.record.autopilot.reasons } : null } : null });
  }
  return out;
}
async function snapshot(c: Customer) {
  const books = rows(await pool.query("SELECT id, status, recurrence, requestedLocalDate, requestedLocalTime, firstCleaningTotalCents, futureVisitTotalCents, extras FROM bookings WHERE customerPhone = ? ORDER BY id", [c.phone]));
  const jobsRows = rows(await pool.query("SELECT id, bookingId, jobDate, serviceDateTime, bookingStatus, jobTotalCents, extras, customerNotes, teamName FROM leadflow_jobs WHERE customerPhone = ? ORDER BY jobDate, id", [c.phone]));
  const series = rows(await pool.query("SELECT bookingId, status, frequency FROM booking_series WHERE bookingId IN (SELECT id FROM bookings WHERE customerPhone = ?)", [c.phone]));
  return { bookings: books.map(b => ({ ...b, extras: typeof b.extras === "string" ? JSON.parse(b.extras) : b.extras })), jobs: jobsRows.map(j => ({ ...j, serviceDateTime: String(j.serviceDateTime) })), series };
}
async function quoteState(sessionId: number) {
  const found = rows(await pool.query("SELECT metadata FROM ops_chat_messages WHERE quickAction = 'sms_booking_quote_state' AND sessionId = ? ORDER BY id DESC LIMIT 1", [sessionId]))[0];
  return found ? (typeof found.metadata === "string" ? JSON.parse(found.metadata) : found.metadata) : null;
}
type Turn = { text: string; id: string; draft: any; replies: string[]; teamTexts: string[]; tasks: any[]; ms: number };
async function runTurn(c: Customer, text: string): Promise<Turn> {
  const started = Date.now(), id = await postText(c.phone, text);
  let draft: any = null;
  for (let i = 0; i < 400; i++) { // the reply (up to ~200 s: a slow answer plus the automatic retry)
    draft = await draftFor(id);
    if (draft && ["SENT", "DELIVERED", "FAILED", "DISMISSED"].includes(draft.status)) break;
    await sleep(500);
  }
  let tasks: any[] = [];
  if (draft?.sessionId) {
    for (let i = 0; i < 240; i++) { // booking changes: every proposal's automatic run has finished (up to ~120 s)
      tasks = await tasksFor(Number(draft.sessionId));
      if (tasks.every(t => !t.action || t.action.autopilot || t.action.status !== "proposed")) break;
      await sleep(500);
    }
  }
  let last = smsSince(started).length; // confirmations: wait until no new text for 4 s
  for (let quiet = 0; quiet < 8;) { await sleep(500); const now = smsSince(started).length; if (now === last) quiet++; else { quiet = 0; last = now; } }
  if (draft?.sessionId) tasks = await tasksFor(Number(draft.sessionId));
  const sent = smsSince(started);
  return { text, id, draft: draft ? { status: draft.status, errorStage: draft.errorStage, errorCode: draft.errorCode, sessionId: draft.sessionId } : null,
    replies: sent.filter(s => s.to.includes(c.phone)).map(s => s.content), teamTexts: sent.filter(s => s.to.includes(TEAM_PHONE)).map(s => s.content), tasks, ms: Date.now() - started };
}

// ───────────── scenarios ─────────────
type Result = { turns: Turn[]; before: any; after: any; quote: any };
type Scenario = { name: string; reps: number; customer: () => Promise<Customer>; turns: (c: Customer) => string[]; check: (r: Result, c: Customer) => string[] };
const money = (cents: number) => `$${(cents / 100).toFixed(0)}`;
const allReplies = (r: Result) => r.turns.flatMap(t => t.replies);
const jobById = (r: Result, id: number) => r.after.jobs.find((j: any) => Number(j.id) === id);
const actionsOf = (r: Result) => r.turns.flatMap(t => t.tasks).filter((t: any) => t.action).map((t: any) => t.action);
const lastTasks = (r: Result) => r.turns[r.turns.length - 1].tasks;
function base(r: Result): string[] { // every turn: a reply was accepted for the customer (never silence, never only the holding text)
  const f: string[] = [];
  r.turns.forEach((t, i) => {
    if (!t.draft) f.push(`turn ${i + 1}: no reply record`);
    else if (!["SENT", "DELIVERED"].includes(t.draft.status)) f.push(`turn ${i + 1}: reply ${t.draft.status} ${t.draft.errorStage ?? ""} ${t.draft.errorCode ?? ""}`.trim());
    if (!t.replies.length) f.push(`turn ${i + 1}: no text sent to the customer`);
    if (t.replies.some(x => /we('|’)ll get back to you shortly|holding/i.test(x) && x.length < 120)) f.push(`turn ${i + 1}: only the holding text was sent`);
  });
  return f;
}
const unchangedJobs = (r: Result, ids: number[]) => ids.flatMap(id => {
  const b = r.before.jobs.find((j: any) => Number(j.id) === id), a = jobById(r, id);
  return JSON.stringify([b?.jobDate, b?.serviceDateTime, b?.bookingStatus, b?.jobTotalCents]) === JSON.stringify([a?.jobDate, a?.serviceDateTime, a?.bookingStatus, a?.jobTotalCents]) ? [] : [`visit ${b?.jobDate} changed unexpectedly`];
});
const resolved = (r: Result, type: string) => { const found = actionsOf(r).filter((a: any) => a.type === type); return found.length && found.every((a: any) => a.autopilot?.outcome === "resolved") ? [] : [`${type}: ${found.length ? found.map((a: any) => a.autopilot?.outcome ?? a.status).join("/") : "no booking change proposed"}`]; };

const SCENARIOS: Scenario[] = [
  { name: "REGRESSION 302-981-6191 (two texts): reschedule Thu 3rd -> Fri 4th, then add inside fridge", reps: 3,
    customer: () => oneTime({ date: nextWeekday(addDays(today(), 1), 4), time: "09:00" }),
    turns: c => [`Hi, can you reschedule my booking from ${dayName(c.dates.next)} the ${ordinal(c.dates.next)} to ${dayName(addDays(c.dates.next, 1))} the ${ordinal(addDays(c.dates.next, 1))}?`,
      "Awesome thank you very much. One more thing. Can you add inside the fridge please"],
    check: (r, c) => { const j = jobById(r, c.jobs.next), b = r.after.bookings[0]; return [...resolved(r, "reschedule_visit"),
      ...(j?.jobDate === addDays(c.dates.next, 1) ? [] : [`cleaning is on ${j?.jobDate}, expected ${addDays(c.dates.next, 1)}`]),
      ...(/fridge/i.test(JSON.stringify(b?.extras ?? [])) ? [] : ["inside fridge not on the booking"]),
      ...(Number(j?.jobTotalCents) === 24500 && Number(b?.firstCleaningTotalCents) === 24500 ? [] : [`price ${j?.jobTotalCents}/${b?.firstCleaningTotalCents}, expected 24500`]),
      ...(allReplies(r).some(x => /moved|rescheduled/i.test(x)) ? [] : ["no move confirmation text"]),
      ...(allReplies(r).some(x => /\$245/.test(x)) ? [] : ["no text with the new price $245"])]; } },
  { name: "Reschedule a one-time cleaning", reps: 3, customer: () => oneTime({ inDays: 6 }),
    turns: c => [`Hi! Something came up, can we move my cleaning to ${longDate(addDays(c.dates.next, 2))} instead? Same time is fine.`],
    check: (r, c) => { const j = jobById(r, c.jobs.next); return [...resolved(r, "reschedule_visit"),
      ...(j?.jobDate === addDays(c.dates.next, 2) && String(j?.serviceDateTime).startsWith(iso(addDays(c.dates.next, 2), "10:00").slice(0, 16)) ? [] : [`cleaning on ${j?.jobDate} ${j?.serviceDateTime}`]),
      ...(Number(j?.jobTotalCents) === 20000 ? [] : [`price changed to ${j?.jobTotalCents}`]),
      ...(allReplies(r).some(x => /moved|rescheduled/i.test(x)) ? [] : ["no move confirmation text"])]; } },
  { name: "Cancel a one-time cleaning", reps: 3, customer: () => oneTime({ inDays: 8 }),
    turns: c => [`Hi, I need to cancel my cleaning on ${longDate(c.dates.next)}. Sorry about that!`],
    check: (r, c) => { const j = jobById(r, c.jobs.next); return [...resolved(r, "cancel_visit"),
      ...(/cancel/i.test(j?.bookingStatus ?? "") ? [] : [`cleaning status ${j?.bookingStatus}`]),
      ...(allReplies(r).some(x => /cancel/i.test(x)) ? [] : ["no cancellation text"])]; } },
  { name: "Add an extra (inside oven) to an upcoming cleaning", reps: 3, customer: () => oneTime({ inDays: 5 }),
    turns: () => ["Could you also clean inside the oven at my next cleaning?"],
    check: (r, c) => { const j = jobById(r, c.jobs.next), b = r.after.bookings[0]; return [...resolved(r, "update_instructions"),
      ...(/oven/i.test(JSON.stringify(b?.extras ?? [])) ? [] : ["inside oven not on the booking"]),
      ...(Number(j?.jobTotalCents) === 24500 ? [] : [`price ${j?.jobTotalCents}, expected 24500`]),
      ...(allReplies(r).some(x => /\$245/.test(x)) ? [] : ["no text with the new price $245"])]; } },
  { name: "Remove an extra (inside oven) from an upcoming cleaning", reps: 2, customer: () => oneTime({ inDays: 5, extras: [{ id: "inside-oven", quantity: 1 }] }),
    turns: () => ["Hi, please take the inside oven off my next cleaning, we won't need it this time."],
    check: (r, c) => { const j = jobById(r, c.jobs.next), b = r.after.bookings[0]; return [...resolved(r, "update_instructions"),
      ...(/oven/i.test(JSON.stringify(b?.extras ?? [])) ? ["inside oven still on the booking"] : []),
      ...(Number(j?.jobTotalCents) === 20000 ? [] : [`price ${j?.jobTotalCents}, expected 20000`])]; } },
  { name: "Cleaning instructions for the team", reps: 2, customer: () => oneTime({ inDays: 4 }),
    turns: () => ["Hi! For my next cleaning, please use the side door - the front door lock is broken. Thanks!"],
    check: (r, c) => { const j = jobById(r, c.jobs.next); return [...resolved(r, "update_instructions"),
      ...(/side door/i.test(j?.customerNotes ?? "") ? [] : ["instructions not on the cleaning"]),
      ...(r.turns.some(t => t.teamTexts.length) ? [] : ["team was not told"])]; } },
  { name: "Several requests in one text: move + add fridge", reps: 3, customer: () => oneTime({ inDays: 6 }),
    turns: c => [`Can you move my cleaning to ${longDate(addDays(c.dates.next, 2))}, same time? And please add inside the fridge too.`],
    check: (r, c) => { const j = jobById(r, c.jobs.next), b = r.after.bookings[0]; return [...resolved(r, "reschedule_visit"), ...resolved(r, "update_instructions"),
      ...(j?.jobDate === addDays(c.dates.next, 2) ? [] : [`cleaning on ${j?.jobDate}`]),
      ...(/fridge/i.test(JSON.stringify(b?.extras ?? [])) ? [] : ["inside fridge not on the booking"]),
      ...(Number(j?.jobTotalCents) === 24500 ? [] : [`price ${j?.jobTotalCents}, expected 24500`])]; } },
  { name: "Skip one visit of a weekly schedule", reps: 3, customer: () => weekly({ inDays: 5 }),
    turns: c => [`Hey, we'll be out of town - can we skip the ${longDate(c.dates.next)} cleaning?`],
    check: (r, c) => { const j = jobById(r, c.jobs.next); return [...resolved(r, "skip_visit"),
      ...(/cancel|skip/i.test(j?.bookingStatus ?? "") ? [] : [`skipped visit status ${j?.bookingStatus}`]),
      ...unchangedJobs(r, [c.jobs.next2, c.jobs.next3]), ...(r.after.series[0]?.status === r.before.series[0]?.status ? [] : ["schedule status changed"])]; } },
  { name: "Cancel request on a weekly schedule (must ask / offer skip, never cancel the schedule)", reps: 3, customer: () => weekly({ inDays: 5 }),
    turns: () => ["I want to cancel my cleaning service."],
    check: (r, c) => [...unchangedJobs(r, [c.jobs.next, c.jobs.next2, c.jobs.next3]),
      ...(r.after.bookings[0]?.status === r.before.bookings[0]?.status ? [] : [`schedule booking status ${r.after.bookings[0]?.status}`]),
      ...(actionsOf(r).some((a: any) => a.type === "cancel_visit" && a.autopilot?.outcome === "resolved") ? ["a visit was cancelled"] : [])] },
  { name: "Move one visit of a weekly schedule", reps: 2, customer: () => weekly({ inDays: 5 }),
    turns: c => [`Can you move the ${longDate(c.dates.next)} cleaning to ${longDate(addDays(c.dates.next, 1))}? Same time.`],
    check: (r, c) => { const j = jobById(r, c.jobs.next); return [...resolved(r, "reschedule_visit"),
      ...(j?.jobDate === addDays(c.dates.next, 1) ? [] : [`visit on ${j?.jobDate}`]), ...unchangedJobs(r, [c.jobs.next2, c.jobs.next3])]; } },
  { name: "Several visits in one text: skip one, move another", reps: 2, customer: () => weekly({ inDays: 5 }),
    turns: c => [`Two things: please skip the ${longDate(c.dates.next)} cleaning, and move the ${longDate(c.dates.next2)} one to ${longDate(addDays(c.dates.next2, 1))}, same time.`],
    check: (r, c) => [...resolved(r, "skip_visit"), ...resolved(r, "reschedule_visit"),
      ...(/cancel|skip/i.test(jobById(r, c.jobs.next)?.bookingStatus ?? "") ? [] : ["first visit not skipped"]),
      ...(jobById(r, c.jobs.next2)?.jobDate === addDays(c.dates.next2, 1) ? [] : [`second visit on ${jobById(r, c.jobs.next2)?.jobDate}`]), ...unchangedJobs(r, [c.jobs.next3])] },
  { name: "Team change request stays with staff", reps: 2, customer: () => weekly({ inDays: 5 }),
    turns: () => ["Could we get a different team going forward? Thanks."],
    check: (r, c) => [...unchangedJobs(r, [c.jobs.next, c.jobs.next2, c.jobs.next3]),
      ...(r.after.jobs.every((j: any) => j.teamName === TEAM) ? [] : ["team changed"]), ...(lastTasks(r).length ? [] : ["no staff task"])] },
  { name: "Book again (returning customer, nothing upcoming)", reps: 2, customer: () => pastCustomer(),
    turns: () => { const d = nextWeekday(addDays(today(), 7), 5); return [`Hi! It's been a while - I'd like to book another cleaning for ${longDate(d)} at 10am if you have it.`]; },
    check: (r, c) => { const d = nextWeekday(addDays(today(), 7), 5); const made = r.after.bookings.filter((b: any) => Number(b.id) !== c.bookingId);
      return [...resolved(r, "book_again"), ...(made.some((b: any) => b.requestedLocalDate === d) ? [] : [`no new booking on ${d}`]),
        ...(r.after.jobs.some((j: any) => j.jobDate === d) ? [] : ["new cleaning not on the schedule"])]; } },
  { name: "Ordinary question (returning customer): time of the next cleaning", reps: 2, customer: () => oneTime({ inDays: 3, time: "14:00" }),
    turns: () => ["Hi, what time is my next cleaning again?"],
    check: (r, c) => [...unchangedJobs(r, [c.jobs.next]), ...(allReplies(r).some(x => /2(:00)?\s*(pm|p\.m\.)|14:00/i.test(x)) ? [] : ["reply does not give 2 PM"]),
      ...(actionsOf(r).length ? ["a booking change was proposed"] : [])] },
  { name: "Ordinary question (new customer): supplies", reps: 2, customer: () => newLead(),
    turns: () => ["Hi, do you guys bring your own cleaning supplies?"], check: r => (actionsOf(r).length ? ["a booking change was proposed"] : []) },
  { name: "New customer quote over several texts (price must match the price list)", reps: 3, customer: () => newLead(),
    turns: () => { const d = nextWeekday(addDays(today(), 5), 2); return ["Hi! How much would a deep cleaning be for my 3 bedroom 2 bath apartment?",
      "Just a one-time cleaning. It's in decent shape, I'd say a 7 out of 10. No extras needed.",
      `My name is Dana Fictional, the address is 45 Sample Rd, Wilmington, DE 19801. ${longDate(d)} at 10am would be great.`]; },
    check: r => {
      const f: string[] = [], q = r.quote, fields = q?.state?.fields ?? q?.fields ?? q?.quote?.fields ?? null;
      const priced = allReplies(r).filter(x => /\$\d/.test(x));
      if (!priced.length) f.push("no quote with a price was sent");
      if (!q) f.push("no saved quote");
      try {
        const expected = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "Apartment", condition: 7, maidCount: 1, hourCount: 1,
          extras: [], recurrence: "one-time" } as any) as any;
        const want = money(expected.firstCleaningTotalCents);
        if (priced.length && !priced.some(x => x.includes(want))) f.push(`price in text ${priced.map(x => (x.match(/\$[\d,.]+/g) ?? []).join(" ")).join(" | ")} vs price list ${want}`);
        if (fields && (fields.serviceId !== "deep" || Number(fields.bedrooms) !== 3 || Number(fields.bathrooms) !== 2)) f.push(`saved quote details ${JSON.stringify(fields).slice(0, 200)}`);
      } catch (e) { f.push(`price check failed: ${(e as Error).message}`); }
      return f;
    } },
  { name: "Multi-message (returning weekly): question, then skip", reps: 2, customer: () => weekly({ inDays: 5 }),
    turns: c => ["Hi, quick question - what time do you usually arrive for our cleaning?", `Ok great, thanks. Actually can you skip the ${longDate(c.dates.next)} one? We'll be traveling.`],
    check: (r, c) => [...resolved(r, "skip_visit"), ...(/cancel|skip/i.test(jobById(r, c.jobs.next)?.bookingStatus ?? "") ? [] : ["visit not skipped"]), ...unchangedJobs(r, [c.jobs.next2, c.jobs.next3])] },
];

async function runOne(s: Scenario, rep: number) {
  const c = await s.customer(), before = await snapshot(c), turns: Turn[] = [];
  for (const text of s.turns(c)) turns.push(await runTurn(c, text));
  const sessionId = turns.find(t => t.draft?.sessionId)?.draft?.sessionId;
  const r: Result = { turns, before, after: await snapshot(c), quote: sessionId ? await quoteState(Number(sessionId)) : null };
  const failures = [...base(r), ...s.check(r, c)];
  const result = { scenario: s.name, rep, phone: c.phone, pass: failures.length === 0, failures, turns: turns.map(t => ({ text: t.text, ms: t.ms, draft: t.draft, replies: t.replies, teamTexts: t.teamTexts,
    tasks: t.tasks })), before, after: r.after, quote: r.quote };
  fs.appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(result) + "\n");
  console.log(`${result.pass ? "PASS" : "FAIL"} ${s.name} #${rep}${failures.length ? " :: " + failures.join("; ") : ""}`);
  return result;
}

async function main() {
  pool = mysql.createPool({ uri: DB_URL, connectionLimit: 8 }); db = drizzle(pool);
  fs.mkdirSync(OUT, { recursive: true });
  const [team] = rows(await pool.query("SELECT id FROM scheduling_teams WHERE name = ?", [TEAM]));
  if (team) teamId = Number(team.id);
  else {
    teamId = Number(((await db.insert(schedulingTeams).values({ name: TEAM, launch27TeamId: 880990 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values({ name: TEAM, phone: TEAM_PHONE, language: "es", isActive: 1, launch27TeamId: 880990 } as any);
  }
  const queue: Array<[Scenario, number]> = [];
  for (const s of SCENARIOS.filter(s => !ONLY.length || ONLY.some(o => s.name.toLowerCase().includes(o.toLowerCase()))))
    for (let rep = 1; rep <= (REPS > 0 ? Math.min(REPS, s.reps) : s.reps); rep++) queue.push([s, rep]);
  console.log(`${queue.length} scenario runs, ${PAR} at a time`);
  const results: any[] = [];
  await Promise.all(Array.from({ length: PAR }, async () => { while (queue.length) { const [s, rep] = queue.shift()!; results.push(await runOne(s, rep).catch(e => ({ scenario: s.name, rep, pass: false, failures: [`harness error: ${e?.message}`] }))); } }));
  const passed = results.filter(r => r.pass).length;
  console.log(`== ${passed}/${results.length} passed`);
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
