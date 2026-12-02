/**
 * STAGING ONLY (owner-approved 2026-12-02): checks, on the staging site, the two changes of claude/quo-gate-team-today:
 *  1. team instruction texts go out only for a cleaning TODAY; a later cleaning's instructions are saved and the card says why;
 *  2. the shared Quo gate: pacing under Quo's limit, texts first, polite retry on "too many requests", and a final failure
 *     that stays visible on the card (Send again works).
 * The staging simulator answers for Quo exactly like the real limit (10 requests per second, 429 with Retry-After) and can be
 * told to refuse the next texts to one fictional number. Fictional customers and the fictional rehearsal team only (reserved
 * numbers +1 445-555-01xx); every text goes to the simulator, never to a phone. All test records are removed afterwards.
 * Refuses unless this is the staging site with its simulator running (never production or Preview). Admin-only, one at a time.
 */
import { sql } from "drizzle-orm";
import * as R from "./stagingRehearsal";

export interface QuoCheckResult { label: string; expected: string; actual: string; pass: boolean }
export interface QuoCheckSection { id: string; title: string; status: "waiting" | "running" | "pass" | "fail"; checks: QuoCheckResult[]; seconds: number }
export interface QuoCheckRun { id: string; status: "running" | "finished" | "stopped"; startedAt: string; finishedAt: string | null; startedBy: string;
  sections: QuoCheckSection[]; warnings: string[]; textsDuringRun: { total: number; toFictionalNumbers: number; others: string[] }; cleanup: { deleted: number; leftovers: string[] } | null }

type Db = { execute: (query: any) => Promise<any>; insert: any; select: any; transaction: any };
type QuoLogEntry = { at: number; write: boolean; path: string; to: string[]; status: number; forced: boolean };
const rowsOf = (result: unknown): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const quoSim = () => (globalThis as any).__stagingSimQuo as { log: QuoLogEntry[]; refuse: Record<string, number> } | undefined;
const QUO_LINES_URL = "https://api.openphone.com/v1/phone-numbers"; // answered by the staging simulator (a harmless read)
const INSTRUCTIONS = "STAGING CHECK: please use the side door.";
let current: QuoCheckRun | null = null, last: QuoCheckRun | null = null;

export function quoCheckStatus() { return { running: current, last }; }

/** Starts the check in the background (about half a minute). */
export async function startQuoCheck(db: Db, startedBy: string) {
  R.assertStagingRehearsalAllowed();
  if (!quoSim()) throw new Error("The staging simulator on this server does not yet answer like Quo's limit. Redeploy staging, then try again.");
  const busy = R.stagingTestBusy();
  if (busy) throw new Error(busy);
  if (current) throw new Error("The check is already running.");
  const section = (id: string, title: string): QuoCheckSection => ({ id, title, status: "waiting", checks: [], seconds: 0 });
  const run: QuoCheckRun = { id: `quo-${Date.now()}`, status: "running", startedAt: new Date().toISOString(), finishedAt: null, startedBy, warnings: [], cleanup: null,
    textsDuringRun: { total: 0, toFictionalNumbers: 0, others: [] },
    sections: [
      section("today", "1. Instructions for a cleaning TODAY: the team is texted"),
      section("later", "2. Instructions for a cleaning in 3 days: saved, no team text, the card says why"),
      section("control", "3. Staging answers like Quo: more than 10 requests in a second without the gate are refused"),
      section("burst", "4. Busy moment through the gate: 40 background requests and 6 texts at once"),
      section("retry", "5. Quo says \"too many requests\" twice: the text is retried and sent once"),
      section("visible", "6. Quo keeps refusing: the failed team text stays visible on the card; Send again works"),
    ] };
  current = run;
  R.setOtherStagingCheck("The Quo and team-text check is running. Wait for it to finish.");
  void execute(db, run).catch(error => { run.warnings.push(`The check stopped: ${error instanceof Error ? error.message : String(error)}`); run.status = "stopped"; })
    .finally(() => {
      run.finishedAt = new Date().toISOString(); if (run.status === "running") run.status = "finished"; last = run; current = null; R.setOtherStagingCheck(null);
      const sim = quoSim(); if (sim) sim.refuse = {};
      console.log(`[staging-quo-check] ${run.id} ${run.status}: ${run.sections.filter(s => s.status === "pass").length}/${run.sections.length} passed` +
        run.sections.filter(s => s.status === "fail").map(s => ` | ${s.title}: ${s.checks.filter(c => !c.pass).map(c => `${c.label}: expected ${c.expected}; actual ${c.actual}`).join("; ")}`).join(""));
    });
  return { id: run.id };
}

const check = (label: string, expected: string, actual: unknown, pass: boolean): QuoCheckResult => ({ label, expected, actual: String(actual), pass });

async function execute(db: Db, run: QuoCheckRun) {
  const runStarted = Date.now();
  // Earlier leftovers of this tool or the rehearsal first; then fictional numbers that are free everywhere.
  const before = await R.ownedPhones(db);
  if (before.length) { const done = await R.cleanupRehearsalRecords(db, before); if (!done.leftovers.length) await R.saveOwnedPhones(db, []); else throw new Error(`Earlier test records could not all be removed: ${done.leftovers.join(", ")}`); }
  const inUse = await R.numbersInUse(db), free = R.BLOCK.filter(p => !inUse.has(p));
  if (free.length < 12) throw new Error("Not enough unused fictional test numbers. Use Clean up test records in the AI rehearsal panel, then try again.");
  const owned = free.slice(0, 12);
  await R.saveOwnedPhones(db, owned); // recorded BEFORE any record is created, so cleanup always finds them
  const [todayPhone, laterPhone, retryPhone, visiblePhone, ...burstPhones] = owned;
  const teamId = await R.rehearsalTeam(db);
  try {
    await step(run, "today", () => sameDay(db, todayPhone, teamId));
    await step(run, "later", () => laterDay(db, laterPhone, teamId));
    await step(run, "control", () => control());
    await sleep(1500);
    await step(run, "burst", () => burst(burstPhones.slice(0, 6)));
    await sleep(1500);
    await step(run, "retry", () => retry(retryPhone));
    await sleep(1500);
    await step(run, "visible", () => visible(db, visiblePhone, teamId));
  } finally {
    const sim = quoSim(); if (sim) sim.refuse = {};
    const texts = R.outbox().filter(m => m.at >= runStarted);
    const fictional = new Set([...R.BLOCK, R.TEAM_PHONE].map(R.digits));
    const others = texts.flatMap(m => m.to).filter(to => !fictional.has(R.digits(to)));
    run.textsDuringRun = { total: texts.length, toFictionalNumbers: texts.length - texts.filter(m => m.to.some(to => !fictional.has(R.digits(to)))).length, others: Array.from(new Set(others)) };
    if (others.length) run.warnings.push(`Other staging activity texted (simulated) numbers outside the check's fictional block during the run: ${Array.from(new Set(others)).join(", ")}.`);
    run.cleanup = await R.cleanupRehearsalRecords(db, owned);
    if (!run.cleanup.leftovers.length) await R.saveOwnedPhones(db, []);
  }
}

async function step(run: QuoCheckRun, id: string, body: () => Promise<QuoCheckResult[]>) {
  const s = run.sections.find(x => x.id === id)!;
  s.status = "running";
  const started = Date.now();
  try { s.checks = await body(); }
  catch (error) { s.checks = [...s.checks, check("could not run", "the step runs", error instanceof Error ? error.message : String(error), false)]; }
  s.seconds = Math.round((Date.now() - started) / 100) / 10;
  s.status = s.checks.length && s.checks.every(c => c.pass) ? "pass" : "fail";
}

/** The customer's "please use the side door" text with Claude's proposal, stored as the SMS pipeline stores it (no AI call). */
async function instructionsTask(db: Db, c: R.TestCustomer, visitDate: string) {
  const inbound = `Next time ${INSTRUCTIONS.replace("STAGING CHECK: ", "")}`;
  const now = Date.now(), messageId = `staging-quo-check-${now}-${R.digits(c.phone)}`;
  const inserted = await db.execute(sql`INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (${c.phone}, ${c.name},
    ${JSON.stringify([{ role: "user", content: inbound, ts: now, opMsgId: messageId }])})`) as unknown as [{ insertId?: number }];
  const sessionId = Number(inserted[0]?.insertId);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) throw new Error("The test conversation could not be created.");
  const actions = await import("./instinct/claudeBookingActions");
  const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
  const persistence = createClaudeCustomerTaskPersistence();
  const proposal = { type: "update_instructions", visitDate, newDate: null, newTime: null, evidenceQuote: inbound, scope: "visit", instructions: INSTRUCTIONS,
    teamTranslations: { es: "STAGING CHECK: por favor usen la puerta lateral.", pt: "STAGING CHECK: por favor usem a porta lateral." } };
  const taskId: number = await db.transaction(async (tx: any) => {
    const id = await persistence.createTask(tx, { sessionId, customerName: c.name, customerPhone: c.phone, sourceMessageId: messageId, sourceText: inbound,
      receivedAt: now, receivingPhoneNumberId: "PN-staging", receivingPhoneNumber: "+10000000000" },
      { replyText: "We'll add that to your appointment and confirm shortly.", task: { title: "New instructions", items: [{ title: "Use the side door", evidenceQuote: inbound }], bookingAction: proposal } },
      `staging-quo-check:${now}:${R.digits(c.phone)}`);
    await actions.attachProposedBookingAction(tx, { id: id!, items: [{ id: "item-1", evidenceQuote: inbound }] }, proposal, inbound);
    return id!;
  });
  return taskId;
}
/** The AI's automatic handling, as for a real text, with its switches on for this check only (staging settings unchanged). */
async function autopilot(db: Db, taskId: number) {
  const { runBookingAutopilot } = await import("./instinct/bookingAutopilot");
  return runBookingAutopilot(db as any, taskId, { readSetting: async () => "true" });
}
async function view(db: Db, taskId: number) {
  const { getBookingActionView } = await import("./instinct/claudeBookingActions");
  return (await getBookingActionView(db as any, taskId))!;
}
async function notesOf(db: Db, jobId: number) {
  const [row] = rowsOf(await db.execute(sql`SELECT customerNotes FROM leadflow_jobs WHERE id = ${jobId}`));
  return String(row?.customerNotes ?? "");
}
const textsTo = (phone: string, since: number) => R.outbox().filter(m => m.at >= since && m.to.some(to => R.digits(to) === R.digits(phone)));
const teamTextsFor = (jobId: number, since: number) => textsTo(R.TEAM_PHONE, since).filter(m => new RegExp(`job=leadflow%3A${jobId}(?!\\d)`).test(m.content));
const short = (text: string) => `"${text.replace(/\s+/g, " ").slice(0, 140)}${text.length > 140 ? "…" : ""}"`;

async function sameDay(db: Db, phone: string, teamId: number): Promise<QuoCheckResult[]> {
  const { getEasternBusinessDate } = await import("./leadflowJobsService");
  const today = getEasternBusinessDate();
  const c = await R.makeCustomer(db, { kind: "weekly", inDays: 0 }, phone, teamId);
  const jobId = c.jobs.next, since = Date.now();
  const taskId = await instructionsTask(db, c, c.next);
  const outcome = await autopilot(db, taskId);
  const team = teamTextsFor(jobId, since), customer = textsTo(c.phone, since), record = (await view(db, taskId)).record as any;
  return [
    check("cleaning date", `today (${today}, Eastern time)`, c.next, c.next === today),
    check("AI handling", "done (resolved)", outcome, outcome === "resolved"),
    check("team text", "1 text to the fictional team, with the instructions and the cleaner portal link", team.length ? `${team.length}: ${short(team[0].content)}` : "none",
      team.length === 1 && team[0].content.includes("side door")),
    check("customer confirmation", "1 text to the fictional customer", customer.length ? `${customer.length}: ${short(customer[0].content)}` : "none", customer.length === 1),
    check("saved on the appointment", "the instructions are in the appointment's notes", (await notesOf(db, jobId)).includes(INSTRUCTIONS) ? "saved" : "missing",
      (await notesOf(db, jobId)).includes(INSTRUCTIONS)),
    check("card", "team text recorded as sent", record.teamNotice?.status ?? "no team text on the card", record.teamNotice?.status === "sent"),
  ];
}

async function laterDay(db: Db, phone: string, teamId: number): Promise<QuoCheckResult[]> {
  const { TEAM_TEXT_NOT_TODAY_NOTE } = await import("../shared/claudeBookingActions");
  const c = await R.makeCustomer(db, { kind: "weekly", inDays: 3 }, phone, teamId);
  const jobId = c.jobs.next, since = Date.now();
  const taskId = await instructionsTask(db, c, c.next);
  const outcome = await autopilot(db, taskId);
  const team = teamTextsFor(jobId, since), customer = textsTo(c.phone, since), record = (await view(db, taskId)).record as any;
  const done: string[] = record.autopilot?.done ?? [];
  return [
    check("cleaning date", "in 3 days", c.next, true),
    check("AI handling", "done (resolved)", outcome, outcome === "resolved"),
    check("team text", "none (the cleaning is not today)", team.length ? `${team.length}: ${short(team[0].content)}` : "none", team.length === 0),
    check("customer confirmation", "1 text to the fictional customer", customer.length ? `${customer.length}: ${short(customer[0].content)}` : "none", customer.length === 1),
    check("saved on the appointment", "the instructions are in the appointment's notes (the team sees them in their portal)",
      (await notesOf(db, jobId)).includes(INSTRUCTIONS) ? "saved" : "missing", (await notesOf(db, jobId)).includes(INSTRUCTIONS)),
    check("card note", `"${TEAM_TEXT_NOT_TODAY_NOTE}"`, done.includes(TEAM_TEXT_NOT_TODAY_NOTE) ? "shown" : `not shown (${done.join(" | ") || "nothing"})`, done.includes(TEAM_TEXT_NOT_TODAY_NOTE)),
  ];
}

/** Without the gate (direct requests, as before this change), 15 at once: staging must refuse some, like Quo. */
async function control(): Promise<QuoCheckResult[]> {
  const since = Date.now();
  const answers = await Promise.all(Array.from({ length: 15 }, () => fetch(QUO_LINES_URL).then(r => r.status, () => 0)));
  const refused = answers.filter(s => s === 429).length;
  return [check("refused by staging's Quo limit", "at least 5 of 15 (Quo allows 10 per second)", `${refused} of 15 (log: ${quoSim()!.log.filter(e => e.at >= since && e.status === 429).length})`, refused >= 5)];
}

function maxPerSecond(times: number[]) {
  let best = 0;
  for (let i = 0, j = 0; i < times.length; i++) { while (times[i] - times[j] >= 1000) j++; best = Math.max(best, i - j + 1); }
  return best;
}

async function burst(phones: string[]): Promise<QuoCheckResult[]> {
  const { quoFetch } = await import("./quoGate");
  const { sendSms } = await import("./openphone");
  const since = Date.now();
  const background = Array.from({ length: 40 }, () => quoFetch(QUO_LINES_URL, undefined, { priority: "background", label: "staging check: background request" })
    .then(r => r.status, () => 0));
  const texts = phones.map((to, i) => sendSms({ to, content: `STAGING CHECK: busy-moment test text ${i + 1} (fictional number)` }));
  const [bgStatus, textResults] = await Promise.all([Promise.all(background), Promise.all(texts)]);
  const seconds = (Date.now() - since) / 1000;
  const log = quoSim()!.log.filter(e => e.at >= since);
  const order = log.filter(e => e.status !== 429).map(e => (e.write ? "text" : "background"));
  const lastText = order.lastIndexOf("text");
  const backgroundBeforeLastText = order.slice(0, lastText + 1).filter(kind => kind === "background").length;
  const perSecond = maxPerSecond(log.map(e => e.at));
  const each = phones.map(p => textsTo(p, since).length);
  return [
    check("refused by Quo's limit", "0", log.filter(e => e.status === 429).length, log.filter(e => e.status === 429).length === 0),
    check("most requests in any 1 second", "at most 8 (Quo allows 10)", perSecond, perSecond <= 9),
    check("texts first", "all 6 texts go ahead of the background requests still waiting (at most 3 had already started)",
      `last text was request ${lastText + 1} of ${order.length}; ${backgroundBeforeLastText} background requests went before it`, lastText >= 0 && backgroundBeforeLastText <= 3),
    check("all background requests answered", "40 of 40", `${bgStatus.filter(s => s === 200).length} of 40`, bgStatus.every(s => s === 200)),
    check("all texts sent", "6 of 6, each exactly once", `${textResults.filter(r => r.success).length} of 6; per number ${each.join(", ")}`,
      textResults.every(r => r.success) && each.every(n => n === 1)),
    check("time taken", "about 6 seconds (46 requests, evenly spread at 8 per second)", `${seconds.toFixed(1)} s`, seconds < 20),
  ];
}

async function retry(phone: string): Promise<QuoCheckResult[]> {
  const { sendSms } = await import("./openphone");
  quoSim()!.refuse[R.digits(phone)] = 2;
  const since = Date.now();
  const result = await sendSms({ to: phone, content: "STAGING CHECK: retry test text (fictional number)" });
  const seconds = (Date.now() - since) / 1000;
  const tries = quoSim()!.log.filter(e => e.at >= since && e.to.some(t => R.digits(t) === R.digits(phone))).map(e => e.status === 429 ? "refused" : "accepted");
  const sent = textsTo(phone, since).length;
  return [
    check("Quo's answers", "refused, refused, accepted", tries.join(", "), tries.join(",") === "refused,refused,accepted"),
    check("result", "sent", result.success ? "sent" : `failed: ${result.error}`, result.success),
    check("texts received", "exactly 1 (no duplicate)", sent, sent === 1),
    check("waited as Quo asked", "about 2 seconds (1 s after each refusal)", `${seconds.toFixed(1)} s`, seconds >= 1.9 && seconds < 15),
  ];
}

async function visible(db: Db, phone: string, teamId: number): Promise<QuoCheckResult[]> {
  const c = await R.makeCustomer(db, { kind: "weekly", inDays: 0 }, phone, teamId);
  const jobId = c.jobs.next, since = Date.now();
  const taskId = await instructionsTask(db, c, c.next);
  quoSim()!.refuse[R.digits(R.TEAM_PHONE)] = 3; // the team's next 3 texts are refused: the gate's 3 tries
  const outcome = await autopilot(db, taskId);
  const refused = quoSim()!.log.filter(e => e.at >= since && e.forced).length;
  const record = (await view(db, taskId)).record as any;
  const remaining: string[] = record.autopilot?.remaining ?? [];
  const teamBefore = teamTextsFor(jobId, since).length, customer = textsTo(c.phone, since).length;
  // Staff press Send again on the card (the existing button's function).
  const { sendTeamNotice } = await import("./instinct/bookingTeamNotice");
  const again = await sendTeamNotice(db as any, taskId, "retry", { id: "staging-check", name: "Staging check" } as any) as any;
  const teamAfter = teamTextsFor(jobId, since).length;
  return [
    check("Quo refused the team text", "3 times (the gate's 3 tries), then gave up", refused, refused === 3),
    check("AI handling", "open: the task stays with staff", outcome, outcome === "open"),
    check("card shows the failure", "team text \"failed\" with the reason, and \"was not texted … use Send again\" under what is left to do",
      `${record.teamNotice?.status ?? "?"}; ${remaining.join(" | ") || "nothing left to do"}`,
      record.teamNotice?.status === "failed" && remaining.some(r => /was not texted: OpenPhone API returned 429/.test(r) && /Send again/.test(r))),
    check("team text before Send again", "none (nothing was sent)", teamBefore, teamBefore === 0),
    check("customer confirmation", "1 text (the change itself was made)", customer, customer === 1),
    check("Send again", "team text sent, card shows sent", `${again?.teamNotice?.status ?? "?"}; team texts now ${teamAfter}`, again?.teamNotice?.status === "sent" && teamAfter === 1),
  ];
}
