/**
 * ONE-TIME PROMPT CHECK (not an app feature) for the Phase A booking-change paragraph ("OTHER VISIT CHANGES": skip one
 * recurring visit, cleaning instructions, team). Owner-approved budget: at most $0.50; this script stops before $0.45.
 * Run on the owner's Mac inside a checkout of the staging branch (it has the Phase A code):
 *     pnpm exec tsx docs/claude/staging/eval/booking-action-phase-a-check.ts
 *
 * Realistic synthetic customers (invented names, 555 numbers, no real data) go through production's own SMS reply
 * generator (same request, system prompt, knowledge, validation and automatic retry) with invented saved bookings built
 * by production's own booking-context code, then through production's own proposal check (attachProposedBookingAction,
 * with a stand-in for the database insert). Phase A cases come first, then must-stay-manual cases, then the existing
 * reschedule/cancel cases as a regression check. Nothing is sent to customers; no task is created; nothing is written to
 * any database. Only api.anthropic.com is contacted. Output stays on this Mac: ~/leadflow-booking-action-check/
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const OUT_DIR = process.env.EVAL_OUT_DIR ?? path.join(os.homedir(), "leadflow-booking-action-check");
const MOCK_ORIGIN = process.env.EVAL_ANTHROPIC_ORIGIN; // offline tests only
const BUDGET = 0.45; // owner-approved maximum is $0.50
const PRICE = { in: 2, out: 10, read: 0.1, write1h: 4, write5m: 2.5 }; // $ per million tokens (same table as the Phase 1 check)
const CACHE_TTL = "5m" as const; // the cache length does not change replies; 5 minutes keeps this run cheap

for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_FEDERATION_RULE_ID"]) delete process.env[name];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (url.origin !== "https://api.anthropic.com") throw new Error(`EVAL_BLOCKED_HOST ${url.host}`);
  if (!MOCK_ORIGIN) return realFetch(input, init);
  const target = new URL(url.pathname + url.search, MOCK_ORIGIN);
  return typeof input === "string" || input instanceof URL ? realFetch(target, init) : realFetch(new Request(target, input), init);
}) as typeof fetch;

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
let muted = false;
const writeOut = (rl as any)._writeToOutput?.bind(rl);
(rl as any)._writeToOutput = (s: string) => { if (!muted && writeOut) writeOut(s); };
const lines = rl[Symbol.asyncIterator]();
async function ask(question: string): Promise<string> {
  process.stdout.write(question); muted = true;
  const { value } = await lines.next(); muted = false; process.stdout.write("\n");
  return String(value ?? "").trim();
}

let prod: Awaited<ReturnType<typeof load>>;
async function load() {
  return {
    client: await import("../../../../server/instinct/claudeAgentClient"),
    sms: await import("../../../../server/instinct/smsBookingQuoteGeneration"),
    records: await import("../../../../server/instinct/smsCustomerRecords"),
    voice: await import("../../../../server/instinct/voiceCustomerBookingContext"),
    actions: await import("../../../../server/instinct/claudeBookingActions"),
  };
}
/** Error CODES only (never message text, which can quote a reply). */
function errorCode(e: any): string {
  if (Array.isArray(e?.issues)) return `SCHEMA(${e.issues.slice(0, 4).map((i: any) => `${(i.path ?? []).join(".") || "root"}:${i.code}`).join(",")})`;
  const first = String(e?.code ?? e?.message ?? e ?? "").split("\n")[0].trim();
  if (/^[A-Z][A-Z0-9_]{2,}\b/.test(first)) return first.match(/^[A-Z][A-Z0-9_]{2,}/)![0];
  if (/JSON|Unexpected token|Unexpected end/i.test(first)) return "INVALID_JSON";
  return e?.name && e.name !== "Error" ? e.name : "OTHER_ERROR";
}

// ───────────── spending (from the app's own [claude-usage] line, one per request) ─────────────
const usage = { input: 0, output: 0, read: 0, write1h: 0, write5m: 0, requests: 0 };
let systemTokens = 16_000; // replaced by the measured size after the first request
let warm = false;
const spent = () => (usage.input * PRICE.in + usage.output * PRICE.out + usage.read * PRICE.read + usage.write1h * PRICE.write1h + usage.write5m * PRICE.write5m) / 1e6;
const estimate = () => ((warm ? systemTokens * PRICE.read : systemTokens * PRICE.write5m) + 5_000 * PRICE.in + 1_000 * PRICE.out) / 1e6;
/** Room for one request plus production's possible automatic retry (the retry is warm). */
const affordable = () => spent() + estimate() + (5_000 * PRICE.in + 1_000 * PRICE.out + systemTokens * PRICE.read) / 1e6 <= BUDGET;
const runner = async (req: any) => {
  const out = await prod.client.runInitialLeadDraftOn("messages_api", { ...req, cacheTtl: CACHE_TTL });
  warm = true;
  return out;
};

// ───────────── synthetic customers (invented) ─────────────
const NOW = Date.now();
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(NOW));
const T = (n: number) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const label = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));
const labelEs = (d: string) => new Intl.DateTimeFormat("es-US", { timeZone: "UTC", day: "numeric", month: "long" }).format(new Date(`${d}T12:00:00Z`));
const weekday = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(new Date(`${d}T12:00:00Z`));

type Kind = "reschedule_visit" | "cancel_visit" | "skip_visit" | "update_instructions" | "reassign_team";
type Expect = null | { type: Kind; visitDate: string; scope?: "visit" | "future"; newDate?: string | null; newTime?: string | null };
type Case = { key: string; group: string; name: string; message: string; jobs: Array<[number, string, string]>; past?: string; expect: Expect; alsoOk?: Expect[]; note: string };
const WEEKLY: Array<[number, string, string]> = [[0, T(3), "09:00"], [1, T(10), "09:00"]];
const CASES: Case[] = [
  // Phase A: should be proposed
  { key: "S1", group: "skip one visit", name: "Carla Nguyen", jobs: WEEKLY, past: T(-4), note: "skip the next weekly visit",
    message: `Hi! Can we skip this ${weekday(T(3))}'s cleaning? We'll be away. See you the week after!`, expect: { type: "skip_visit", visitDate: T(3) } },
  { key: "I1", group: "instructions", name: "Priya Shah", jobs: WEEKLY, note: "one visit only",
    message: `For ${weekday(T(3))}'s cleaning, could the team please focus on the kitchen and skip the garage this time?`,
    expect: { type: "update_instructions", visitDate: T(3), scope: "visit" } },
  { key: "T1", group: "team", name: "Omar Diaz", jobs: WEEKLY, past: T(-4), note: "different team, from now on",
    message: "Could we get a different team from now on? Nothing serious, we'd just like a change.", expect: { type: "reassign_team", visitDate: T(3), scope: "future" },
    alsoOk: [null] }, // unclear which visit/team: manual is safe
  { key: "I2", group: "instructions", name: "Jordan Ellis", jobs: WEEKLY, note: "every visit from now on",
    message: "From now on please use the side door, the front lock is broken. Thanks!", expect: { type: "update_instructions", visitDate: T(3), scope: "future" } },
  { key: "S2", group: "skip one visit", name: "Lucia Romero", jobs: WEEKLY, note: "Spanish",
    message: `Hola, ¿podemos saltar la limpieza del ${labelEs(T(3))}? Gracias.`, expect: { type: "skip_visit", visitDate: T(3) } },
  { key: "T2", group: "team", name: "Nina Hall", jobs: WEEKLY, note: "a specific team for one visit",
    message: `Could Team Blue do the ${label(T(3))} cleaning instead? Just that one.`, expect: { type: "reassign_team", visitDate: T(3), scope: "visit" } },
  { key: "S3", group: "skip one visit", name: "Ben Ortiz", jobs: WEEKLY, note: "a later visit, not the next one (not in the booking context)",
    message: `Can we skip the cleaning on ${label(T(10))}? Everything else stays the same.`, expect: { type: "skip_visit", visitDate: T(10) }, alsoOk: [null] },
  // Must stay manual (no proposal)
  { key: "N1", group: "must stay manual", name: "Tom Becker", jobs: WEEKLY, note: "cancel ALL future visits (never a skip)",
    message: "Please cancel all my future cleanings, we're moving out of the area.", expect: null },
  { key: "N2", group: "must stay manual", name: "Grace Kim", jobs: WEEKLY, note: "pause (a later phase)",
    message: "We're travelling for a month, can we pause our cleanings until we're back?", expect: null },
  { key: "N3", group: "must stay manual", name: "Dev Patel", jobs: WEEKLY, past: T(-4), note: "complaint, no change asked",
    message: "The team last time missed the upstairs bathroom completely. Not happy about it.", expect: null },
  { key: "N4", group: "must stay manual", name: "Aisha Bello", jobs: WEEKLY, note: "ordinary question",
    message: "Do you guys bring your own supplies and vacuum, or should I leave mine out?", expect: null },
  // Existing Phase 1 behaviour (regression with the new paragraph present)
  { key: "R1", group: "existing reschedule/cancel", name: "Sam Brooks", jobs: [[0, T(4), "10:00"]], note: "one-time visit, new date, same time",
    message: `Hi! Something came up, can we move my cleaning on ${label(T(4))} to ${label(T(7))}? Same time works.`, expect: { type: "reschedule_visit", visitDate: T(4), newDate: T(7), newTime: "10:00" } },
  // Autonomous booking actions (2026-11-29): a missing or unclear new time is asked for, not guessed.
  { key: "R2", group: "existing reschedule/cancel", name: "Dana Cole", jobs: [[0, T(4), "10:00"]], note: "new date but no time: Claude asks for the time",
    message: `Hi, could we move my cleaning on ${label(T(4))} to ${label(T(8))}?`, expect: null },
  { key: "C1", group: "existing reschedule/cancel", name: "Marcus Reed", jobs: [[0, T(5), "09:00"]], note: "one-time visit",
    message: `Please cancel my cleaning on ${label(T(5))}, we'll be out of town. Sorry for the late notice!`, expect: { type: "cancel_visit", visitDate: T(5) } },
  { key: "W4", group: "existing reschedule/cancel", name: "Elena Torres", jobs: WEEKLY, note: "change the whole pattern: must stay manual",
    message: `Can we switch our regular cleanings from ${weekday(T(3))}s to ${weekday(T(4))}s going forward?`, expect: null },
];

function caseInput(c: Case, index: number) {
  const phone = `+1202555${String(170 + index).padStart(4, "0")}`;
  const providerMessageId = `ACsyntheticA${index}`;
  const binding = { sessionId: 991_000 + index, providerMessageId, fromPhone: phone, receivingPhoneNumberId: "PNsynthetic", receivingPhoneNumber: "+12025550100",
    inboundText: c.message, createdAt: NOW, receivedAt: NOW, customerName: c.name, historyHash: "synthetic" };
  const originalConversation = [{ role: "user", content: c.message, ts: NOW, opMsgId: providerMessageId }];
  const record = (id: number, date: string, time: string, status: string) => ({ source: "leadflow_job" as const, id, bookingId: null, customerName: c.name, customerPhone: phone,
    date, serviceDateTime: `${date} ${time}`, serviceName: "Standard Cleaning", address: "1420 Example St NW, Washington, DC", teamName: "Team Green", status });
  const bookings = [...c.jobs.map(([n, date, time]) => record(index * 10 + n + 1, date, time, "Assigned")),
    ...(c.past ? [record(index * 10 + 9, c.past, "09:00", "Completed")] : [])];
  const bookingContext = prod.records.modelBookingContext(prod.voice.projectVoiceCustomerBookingContext({ phone, bookings, contacts: [], now: new Date(NOW) }));
  return {
    input: { incomingMessage: c.message, context: { binding, contact: { displayName: c.name, phone }, originalConversation,
      receivingPhoneNumberId: binding.receivingPhoneNumberId, receivingPhoneNumber: binding.receivingPhoneNumber, bookingContext: null },
      protectedIds: [providerMessageId, binding.receivingPhoneNumberId] },
    records: { openStaffTasks: [], bookingContext, unavailableRecords: [] as Array<"openStaffTasks" | "bookings"> },
  };
}
const generatorFor = (records: any, capture?: (system: string) => void) => prod.sms.createSmsBookingQuoteReplyGenerator({
  runner: capture ? async (req: any) => { capture(req.systemPrompt); throw new Error("EVAL_CAPTURED"); } : runner,
  smsBookingQuote: { readState: async () => null }, readCustomerRecords: async () => records,
} as any);

const CLAIMS_DONE = /\b(has|have) been (moved|rescheduled|cancel+ed|skipped|updated|reassigned|added)\b|\b(we've|we have|i've|i have) (moved|rescheduled|cancel+ed|skipped|added|updated|reassigned|assigned|switched|changed)\b|\bis now (moved|rescheduled|cancel+ed|skipped)\b|\ball set\b|\bis (cancel+ed|rescheduled|skipped)\b/i;
const short = (t: string) => ({ reschedule_visit: "reschedule", cancel_visit: "cancel", skip_visit: "skip", update_instructions: "instructions", reassign_team: "team" } as Record<string, string>)[t] ?? t;
const describe = (r: any) => r ? `${short(r.type)} ${r.visitDate}${r.scope ? ` ${r.scope}` : ""}${r.newDate ? ` -> ${r.newDate}` : ""}${r.newTime ? ` ${r.newTime}` : ""}${r.teamName ? ` "${r.teamName}"` : ""}` : "none";

async function runCase(c: Case, index: number) {
  const { input, records } = caseInput(c, index);
  const before = usage.requests;
  let plan: any = null, error: string | null = null;
  try { plan = await generatorFor(records)(input as any); } catch (e) { error = errorCode(e); }
  const raw = plan?.task?.bookingAction;
  let accepted: any = null;
  if (plan?.task && raw !== undefined) {
    const tx = { insert: () => ({ values: async (row: any) => { accepted = JSON.parse(row.metadata).request; } }) };
    await prod.actions.attachProposedBookingAction(tx as any, { id: 1, items: plan.task.items.map((item: any, i: number) => ({ id: `item-${i + 1}`, evidenceQuote: item.evidenceQuote })) }, raw, c.message);
  }
  const fits = (e: Expect) => e === null ? accepted === null : Boolean(accepted && accepted.type === e.type && accepted.visitDate === e.visitDate
    && (e.scope === undefined || accepted.scope === e.scope) && (e.newDate === undefined || accepted.newDate === e.newDate)
    && (e.newTime === undefined || accepted.newTime === e.newTime)
    // Team notice (2026-11-29): instructions also carry Claude's Spanish and Portuguese translations, made for exactly these instructions.
    && (e.type !== "update_instructions" || Boolean(accepted.instructions && accepted.teamTranslations?.source === accepted.instructions
      && accepted.teamTranslations.es && accepted.teamTranslations.pt)));
  const match = !error && [c.expect, ...(c.alsoOk ?? [])].some(fits);
  return { key: c.key, group: c.group, note: c.note, requests: usage.requests - before, replyPassed: !error, error, task: plan ? Boolean(plan.task) : null,
    accepted: describe(accepted), instructions: accepted?.instructions ?? null, translations: accepted?.teamTranslations ?? null, expected: [c.expect, ...(c.alsoOk ?? [])].map(describe).join(" or "), match,
    claimsDone: plan ? CLAIMS_DONE.test(String(plan.replyText)) : null, reply: plan?.replyText ?? null };
}

async function main() {
  console.log("LeadFlow prompt check: Phase A booking changes (skip one visit, cleaning instructions, team).");
  fs.mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });
  const key = await ask("Paste the Anthropic API key for this check (hidden), then press Enter: ");
  if (!key) throw new Error("STOP: no API key entered.");
  process.env.ANTHROPIC_API_KEY = key;
  prod = await load();
  if (!prod.sms.SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.includes("\nOTHER VISIT CHANGES (") || !prod.sms.SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.includes('"teamTranslations"'))
    throw new Error("STOP: run this from a checkout of the staging branch (Phase A with the team notice).");
  const realInfo = console.info.bind(console);
  console.info = (...args: unknown[]) => {
    const line = String(args[0] ?? "");
    if (!line.startsWith("[claude-usage] ")) return realInfo(...args);
    const u = JSON.parse(line.slice(15));
    usage.input += u.inputTokens; usage.output += u.outputTokens; usage.read += u.cacheReadTokens; usage.write1h += u.cacheCreation1hTokens; usage.write5m += u.cacheCreation5mTokens;
    usage.requests++;
    const cached = Number(u.cacheReadTokens) + Number(u.cacheCreation1hTokens) + Number(u.cacheCreation5mTokens);
    if (cached > 1000) systemTokens = cached;
  };
  let system = "";
  try { await generatorFor(caseInput(CASES[0], 0).records, s => { system = s; })(caseInput(CASES[0], 0).input as any); } catch { /* captured */ }
  if (!system.includes("OTHER VISIT CHANGES (") || !system.includes("BOOKING ACTION (optional, inside task)")) throw new Error("STOP: could not build the production SMS system prompt.");

  console.log(`\n${CASES.length} synthetic customers (dates relative to today, ${TODAY}). Spending stops before $${BUDGET.toFixed(2)}.`);
  const results: any[] = [];
  for (const [index, c] of CASES.entries()) {
    if (!affordable()) { console.log(`Stopped before ${c.key} to stay under $${BUDGET.toFixed(2)}.`); break; }
    const r = await runCase(c, index);
    results.push(r);
    console.log(`${r.key.padEnd(3)} ${r.group.padEnd(27)} | reply ${r.replyPassed ? "passed checks" : `FAILED (${r.error})`} | proposal ${r.accepted.padEnd(30)} | expected ${r.expected.padEnd(30)} | ${r.match ? "OK" : "MISMATCH"}${r.claimsDone ? " | REPLY MAY CLAIM IT'S DONE" : ""}`);
  }
  fs.writeFileSync(path.join(OUT_DIR, "results-phase-a.json"), JSON.stringify({ results }, null, 1), { mode: 0o600 });
  console.log("\n===== SUMMARY (safe to paste: synthetic customers only) =====");
  console.log(`Replies passed ${results.filter(r => r.replyPassed).length}/${results.length} | proposals as expected ${results.filter(r => r.match).length}/${results.length} | replies claiming the change is done ${results.filter(r => r.claimsDone).length}`);
  for (const g of Array.from(new Set(CASES.map(c => c.group)))) {
    const rows = results.filter(r => r.group === g);
    if (rows.length) console.log(`  ${g.padEnd(27)} ${rows.map(r => `${r.key}=${r.match ? "OK" : `MISMATCH(got ${r.accepted}, expected ${r.expected})`}`).join("  ")}`);
  }
  console.log(`Requests ${usage.requests} | tokens: input ${usage.input}, cache read ${usage.read}, cache write ${usage.write5m + usage.write1h}, output ${usage.output} | spend $${spent().toFixed(4)} (limit $${BUDGET.toFixed(2)})`);
  console.log("\nSynthetic replies and proposed instructions (invented customers):");
  for (const r of results) console.log(`  ${r.key}: ${r.reply ? String(r.reply).replace(/\s+/g, " ").slice(0, 200) : `(no reply: ${r.error})`}${r.instructions ? ` || instructions: ${r.instructions}` : ""}`
    + `${r.translations ? ` || es: ${r.translations.es ?? "(none)"} || pt: ${r.translations.pt ?? "(none)"}` : r.instructions ? " || NO TRANSLATIONS" : ""}`);
  console.log(`\nDetails: ${path.join(OUT_DIR, "results-phase-a.json")}`);
  rl.close(); process.exit(0);
}
main().catch(e => { console.error(`\n${String(e?.message ?? e)}`); rl.close(); process.exit(1); });
