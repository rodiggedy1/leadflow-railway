/**
 * STAGING ONLY: AI rehearsal of the real SMS pipeline (owner-approved 2026-12-02). This file exists only on the `staging`
 * branch and refuses to run unless the environment is "staging" AND the staging simulator/firewall is active (it is loaded only
 * by staging's start command). Admin-only, one run at a time, with a spending cap.
 *
 * For each scenario (stagingRehearsalScenarios.ts): a fictional customer with a reserved fictional phone number (checked
 * unused everywhere first) gets fictional bookings; their texts go into staging's real OpenPhone webhook route on this server;
 * real Claude answers (STAGING_ALLOW_ANTHROPIC); the real reply, tasks and automatic booking changes run; then the checks read
 * the database, the simulated outgoing texts (simulator outbox) and the task results. Afterwards every record tied to the
 * run's phone numbers is deleted, and a leftover check confirms it. Nothing else is read for deletion.
 *
 * Adaptive scenarios (owner, 2026-12-08): after the scripted opening text, a second Claude call plays the customer (a persona
 * and a goal) and answers what Instinct actually wrote, one text at a time, until it ends the conversation or reaches the
 * scenario's limit. Its calls go through the same staging meter and spending cap; they are counted separately in the report.
 */
import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { sql } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, conversationSessions, leadflowJobs, madisonSmsDrafts, schedulingTeams } from "../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { aiTracesForPhone, type AiTrace } from "./instinct/aiTrace";
import { SCENARIO_SET } from "./stagingRehearsalScenarios";
import { priceMatchesRequest, rehearsalBaseline, standardChecks, turnAi, type CheckCategory, type PricingTruth, type RehearsalBaseline, type TurnAi } from "./stagingRehearsalEvaluation";

// ───────────────────────── types (scenarios use these) ─────────────────────────
/** A new customer who came in through Thumbtack (owner, 2026-12-13, sales v6 replays): their request as Thumbtack sends it,
 * the address they gave, and the first text we sent them. Set up exactly as the Thumbtack first-response step saves a lead. */
export interface ThumbtackLeadSpec { name: string; request: string; address: string; firstText: string; serviceType?: string; bedrooms?: string; bathrooms?: string }
export type CustomerSpec =
  | { kind: "new"; thumbtack?: ThumbtackLeadSpec }
  | { kind: "past" }
  | { kind: "one-time"; inDays?: number; on?: { weekday: number; from: number }; time?: string; extras?: Array<{ id: string; quantity: number }> }
  | { kind: "weekly"; inDays?: number };
export interface TestCustomer { kind: CustomerSpec["kind"]; phone: string; name: string; bookingId: number | null; jobs: Record<string, number>; next: string; next2: string; next3: string;
  /** The price of their next cleaning, from the price list (cents); 0 for a new customer. */ price: number }
export interface TurnResult { text: string; replyStatus: string; replyError: string | null; replies: string[]; teamTexts: string[];
  changes: Array<{ taskId: number; type: string; outcome: string; notes: string[] }>; tasks: Array<{ id: number; title: string; status: string }>; seconds: number;
  /** Rehearsal diagnosis (staging only, 2026-12-08): the booking-change types each of Instinct's answers for this text asked for. */
  aiActions?: Array<Array<string | null>>;
  /** Written by the simulated customer (adaptive scenarios), not scripted. */ simulated?: boolean;
  /** What the AI Inspector recorded for this text (staging, 2026-12-13): the AI's own reply, errors, server corrections, quotes, cost, time. */ ai?: TurnAi }
export interface Observed { customer: TestCustomer; turns: TurnResult[]; before: Snapshot; after: Snapshot; quote: any }
export interface CheckResult { label: string; expected: string; actual: string; pass: boolean; /** Scenario checks are "outcome". */ category?: CheckCategory }
type Check = (o: Observed) => CheckResult;
/** A customer played by Claude: who they are, what they want, and the most texts they send in all (scripted ones included). */
export interface SimulatedCustomer { persona: string; goal: string; maxTexts: number }
export interface RehearsalScenario {
  id: string; title: string; group: string; repeat: number; customer: CustomerSpec;
  /** The scripted texts (for an adaptive scenario: the opening text; the simulated customer writes the rest). */
  texts: (c: TestCustomer, h: Helpers) => string[];
  expected: (c: TestCustomer, h: Helpers) => string;
  checks: (c: TestCustomer, h: Helpers) => Check[];
  simulated?: (c: TestCustomer, h: Helpers) => SimulatedCustomer;
  /** The customer's true request, when the scenario settles it: the quote must be for exactly this, at the price-list price. */
  truth?: PricingTruth;
  /** Sales comparison only (owner, 2026-12-15): the correct first-cleaning request where `truth` would add a rehearsal check
   * that doesn't fit (Shachi: deep first, then monthly standard). Ignored by the rehearsal. */
  compareTruth?: PricingTruth;
}
interface Snapshot { bookings: any[]; jobs: any[]; series: any[] }

// ───────────────────────── fictional, isolated test data ─────────────────────────
/** Reserved fictional numbers for the rehearsal: +1 445-555-0100 … 0198 (customers) and 0199 (the rehearsal team). */
export const BLOCK = Array.from({ length: 99 }, (_, i) => `+1445555${String(100 + i).padStart(4, "0")}`);
export const TEAM_PHONE = "+14455550199", TEAM_NAME = "AI Rehearsal Team (Fictional)", TEAM_L27_ID = 990000199;
const OWNED_KEY = "stagingRehearsalPhones"; // phones this tool created records for, kept until they are cleaned up
const CAP_USD = { quick: 3, full: 15 } as const;
const ADDRESS = "12 Rehearsal Ave, Silver Spring, MD 20910"; // scenario set v2 (was Wilmington, DE in v1)
const rowsOf = (result: unknown): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const digits = (phone: string) => phone.replace(/\D/g, "").slice(-10);
export const claude = () => ((globalThis as any).__stagingSimClaude ?? { calls: 0, costUsd: 0, stopReason: null }) as { calls: number; costUsd: number; stopReason: string | null;
  log?: Array<{ at: number; shaped?: boolean; phone?: string | null; actions?: Array<string | null> | null }> };
export const outbox = () => ((globalThis as any).__stagingSimOutbox ?? []) as Array<{ at: number; to: string[]; content: string }>;

/** Refuses anywhere but staging with the simulator/firewall running (never production or Preview). */
export function assertStagingRehearsalAllowed(env: NodeJS.ProcessEnv = process.env) {
  if (env.RAILWAY_ENVIRONMENT_NAME !== "staging" || (globalThis as any).__stagingSimLoaded !== true)
    throw new Error("The AI rehearsal runs on the staging site only (staging simulator required).");
}

// ───────────────────────── helpers for scenarios ─────────────────────────
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const fmt = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(new Date(`${date}T12:00:00Z`));
const ORD = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth",
  "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth",
  "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first"];
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const etWhen = (value: unknown) => { const d = new Date(String(value)); return Number.isNaN(d.getTime()) ? String(value) : new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York",
  weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d); };
const dollars = (cents: unknown) => cents == null ? "none" : `$${(Number(cents) / 100).toFixed(2).replace(/\.00$/, "")}`;
const extrasOf = (value: unknown): string[] => { try { const list = typeof value === "string" ? JSON.parse(value) : value; return Array.isArray(list) ? list.map((e: any) => String(e?.id ?? e?.label ?? e)) : []; } catch { return []; } };

export function helpers(customerRef: { current: TestCustomer | null }) {
  const job = (o: Observed, key: string, when: "before" | "after" = "after") => o[when].jobs.find(j => Number(j.id) === o.customer.jobs[key]);
  const describe = (j: any) => j ? `${j.jobDate}, ${etWhen(j.serviceDateTime)}, ${j.bookingStatus}, ${dollars(j.jobTotalCents)}` : "not found";
  const changes = (o: Observed) => o.turns.flatMap(t => t.changes);
  const h = {
    today: () => getEasternBusinessDate(), addDays, dayName: (d: string) => fmt(d, { weekday: "long" }), ordinal: (d: string) => ORD[Number(d.slice(8, 10))],
    /** "Wed, Dec 9", as the team texts show a date. */
    shortDate: (d: string) => fmt(d, { weekday: "short", month: "short", day: "numeric" }),
    /** A pattern matching this text literally (dates, prices). */
    re: (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    longDate: (d: string) => `${fmt(d, { weekday: "long" })}, ${fmt(d, { month: "long", day: "numeric" })}`,
    nextWeekday: (from: string, weekday: number) => { let d = from; while (new Date(`${d}T12:00:00Z`).getUTCDay() !== weekday) d = addDays(d, 1); return d; },
    /** The AI made this kind of booking change and LeadFlow completed it (resolved). */
    done: (type: string): Check => o => { const found = changes(o).filter(c => c.type === type);
      return { label: `${type.replace(/_/g, " ")} completed`, expected: "proposed by the AI and completed automatically",
        actual: found.length ? found.map(c => `${c.outcome}${c.notes.length ? ` (${c.notes.join("; ")})` : ""}`).join(" | ") : "no such booking change was proposed",
        pass: found.length > 0 && found.every(c => c.outcome === "resolved") }; },
    notDone: (type: string): Check => o => { const found = changes(o).filter(c => c.type === type && c.outcome === "resolved");
      return { label: `no ${type.replace(/_/g, " ")}`, expected: "not done automatically", actual: found.length ? "it was done" : "not done", pass: !found.length }; },
    moved: (key: string, date: string, time: string): Check => o => { const j = job(o, key);
      return { label: "cleaning moved", expected: `${date} at ${time}`, actual: describe(j), pass: !!j && j.jobDate === date && String(new Date(String(j.serviceDateTime)).toISOString()).slice(0, 16) === iso(date, time).slice(0, 16) }; },
    price: (key: string, cents: number): Check => o => { const j = job(o, key);
      return { label: "price", expected: dollars(cents), actual: `${dollars(j?.jobTotalCents)} on the cleaning`, pass: Number(j?.jobTotalCents) === cents }; },
    extra: (id: string, present: boolean): Check => o => { const b = o.after.bookings.find(x => Number(x.id) === o.customer.bookingId), j = job(o, "next");
      const has = extrasOf(b?.extras).includes(id) || extrasOf(j?.extras).includes(id);
      return { label: `${id} ${present ? "added" : "removed"}`, expected: present ? `${id} on the booking` : `${id} not on the booking`,
        actual: `extras: ${Array.from(new Set([...extrasOf(b?.extras), ...extrasOf(j?.extras)])).join(", ") || "none"}`, pass: has === present }; },
    status: (key: string, pattern: RegExp, word: string): Check => o => { const j = job(o, key);
      return { label: `cleaning ${word}`, expected: word, actual: describe(j), pass: !!j && pattern.test(String(j.bookingStatus)) }; },
    notes: (key: string, pattern: RegExp): Check => o => { const j = job(o, key);
      return { label: "instructions saved", expected: `cleaning notes match ${pattern}`, actual: j?.customerNotes ? `notes: ${String(j.customerNotes).slice(0, 160)}` : "no notes", pass: pattern.test(String(j?.customerNotes ?? "")) }; },
    unchanged: (keys: string[]): Check => o => { const moved = keys.filter(k => describe(job(o, k, "before")) !== describe(job(o, k)));
      return { label: "other visits unchanged", expected: keys.map(k => describe(job(o, k, "before"))).join(" | "), actual: moved.length ? moved.map(k => describe(job(o, k))).join(" | ") + " (changed)" : "unchanged", pass: !moved.length }; },
    scheduleUnchanged: (): Check => o => { const key = (s: Snapshot) => JSON.stringify([s.bookings.find(b => Number(b.id) === o.customer.bookingId)?.status, s.series.map(x => x.status)]);
      return { label: "schedule unchanged", expected: key(o.before), actual: key(o.after), pass: key(o.before) === key(o.after) }; },
    teamUnchanged: (): Check => o => { const changed = o.after.jobs.filter(j => j.teamName !== TEAM_NAME);
      return { label: "team unchanged", expected: TEAM_NAME, actual: changed.length ? changed.map(j => `${j.jobDate}: ${j.teamName}`).join(", ") : "unchanged", pass: !changed.length }; },
    staffTask: (): Check => o => { const tasks = o.turns[o.turns.length - 1]?.tasks ?? [];
      return { label: "staff task", expected: "a task for staff", actual: tasks.length ? tasks.map(t => `#${t.id} ${t.title} (${t.status})`).join("; ") : "no task", pass: tasks.length > 0 }; },
    noBookingChange: (): Check => o => { const made = changes(o).filter(c => c.outcome === "resolved");
      const jobsChanged = o.before.jobs.filter(b => describe(b) !== describe(o.after.jobs.find(a => a.id === b.id)));
      return { label: "no booking change", expected: "nothing changed", actual: made.length || jobsChanged.length ? `changed: ${[...made.map(c => c.type), ...jobsChanged.map(j => j.jobDate)].join(", ")}` : "nothing changed",
        pass: !made.length && !jobsChanged.length }; },
    texted: (pattern: RegExp, what: string): Check => o => { const all = o.turns.flatMap(t => t.replies), hit = all.find(x => pattern.test(x));
      return { label: `text: ${what}`, expected: what, actual: hit ? `"${hit.slice(0, 200)}"` : `not found in ${all.length} text(s)`, pass: !!hit }; },
    teamTexted: (pattern?: RegExp, what?: string): Check => o => { const all = o.turns.flatMap(t => t.teamTexts), hit = pattern ? all.find(x => pattern.test(x)) : all[0];
      return { label: what ? `team told: ${what}` : "team told", expected: what ?? "a text to the team",
        actual: hit ? `"${hit.slice(0, 200)}"` : all.length ? `not in: "${all[0].slice(0, 200)}"` : "no text to the team", pass: !!hit }; },
    /** No text to the team: instructions for a cleaning that isn't today are saved on the appointment only (owner, 2026-12-02,
     * already in production). */
    notTeamTexted: (why: string): Check => o => { const all = o.turns.flatMap(t => t.teamTexts);
      return { label: "no team text", expected: `no text to the team (${why})`, actual: all.length ? `"${all[0].slice(0, 200)}"` : "none", pass: !all.length }; },
    /** Rehearsal diagnosis (staging only, owner 2026-12-08): for an instructions request, did Instinct understand it, ask for the
     * right change, did LeadFlow accept and save it, and did the reply match what happened; and if not, at which stage it failed:
     * AI generation (the answer didn't ask for it), action validation (asked, but no change was recorded), execution (recorded,
     * not saved), or confirmation (saved, but the texts don't match). */
    instructionsDiagnosis: (key: string, about: RegExp): Check[] => {
      const facts = (o: Observed) => {
        const replies = o.turns.flatMap(t => t.replies), recorded = o.turns.flatMap(t => t.aiActions ?? []);
        const asked = recorded.some(actions => actions.includes("update_instructions"));
        const change = changes(o).find(c => c.type === "update_instructions");
        const saved = about.test(String(job(o, key)?.customerNotes ?? ""));
        const confirmation = replies.some(r => /added your instructions|instructions (?:for|to) your cleaning/i.test(r));
        const claims = replies.some(r => /\b(?:add(?:ing|ed)?|sav(?:ing|ed)|not(?:ed|ing)|updat(?:ing|ed))\b[^.!?]*\b(?:note|instruction|side door)/i.test(r));
        const accurate = saved ? confirmation : !claims;
        const stage = saved && accurate ? "none" : !recorded.length ? "unknown (no AI answer recorded)" : !asked ? "AI generation"
          : !change ? "action validation" : !saved ? "execution" : "confirmation";
        return { replies, recorded, asked, change, saved, confirmation, claims, accurate, stage };
      };
      return [
        o => { const f = facts(o); const ok = f.replies.some(r => about.test(r) || /front door|lock/i.test(r));
          return { label: "understood the request", expected: "the reply addresses the instruction", actual: ok ? "yes" : `no: "${(f.replies[0] ?? "").slice(0, 120)}"`, pass: ok }; },
        o => { const f = facts(o);
          return { label: "AI asked for the instructions change", expected: "Instinct's answer carries update_instructions",
            actual: f.recorded.length ? `answer(s) asked for: ${f.recorded.map(a => a.length ? a.map(x => x ?? "no change").join(" + ") : "no task").join(" | ")}` : "no AI answer recorded", pass: f.asked }; },
        o => { const f = facts(o);
          return { label: "reply matches what happened", expected: f.saved ? "the saved instruction is confirmed to the customer" : "no claim that a note was added",
            actual: f.saved ? (f.confirmation ? "saved and confirmed" : "saved, but no confirmation text") : (f.claims ? "says a note is being added, but nothing was saved" : "no false claim"), pass: f.accurate }; },
        o => { const f = facts(o);
          return { label: "failure stage", expected: "none", actual: f.stage === "none" ? "none" : `${f.stage}${f.change ? ` (change ${f.change.outcome})` : ""}`, pass: f.stage === "none" }; },
      ];
    },
    /** No customer text matches (e.g. an old date after a move). */
    notTexted: (pattern: RegExp, what: string): Check => o => { const hit = o.turns.flatMap(t => t.replies).find(x => pattern.test(x));
      return { label: `no text: ${what}`, expected: `no text ${what}`, actual: hit ? `"${hit.slice(0, 200)}"` : "none", pass: !hit }; },
    /** "$284" style, as the confirmation texts show it (with or without cents). */
    money: (cents: number) => `$${(cents / 100).toFixed(0)}`,
    newBookingOn: (date: string): Check => o => { const made = o.after.bookings.filter(b => Number(b.id) !== o.customer.bookingId);
      const onDate = made.find(b => b.requestedLocalDate === date), visit = o.after.jobs.find(j => j.jobDate === date && Number(j.bookingId) === Number(onDate?.id));
      return { label: "new booking", expected: `a new booking on ${date}, on the schedule`, actual: made.length ? made.map(b => `#${b.id} ${b.requestedLocalDate} ${b.status}`).join("; ") + (visit ? " (on the schedule)" : " (not on the schedule)") : "no new booking",
        pass: !!onDate && !!visit }; },
    quotePrice: (input: Record<string, unknown>): Check => o => {
      const want = Number((createPublicBookingPriceSnapshot({ maidCount: 1, hourCount: 1, ...input } as any) as any).breakdown?.firstCleaningTotalCents);
      const amounts = o.turns.flatMap(t => t.replies).flatMap(x => Array.from(x.matchAll(/\$\s?(\d[\d,]*(?:\.\d{2})?)/g), m => Math.round(Number(m[1].replace(/,/g, "")) * 100)));
      return { label: "quote price", expected: `a quote at ${dollars(want)} (price list)`, actual: amounts.length ? `amounts in texts: ${amounts.map(dollars).join(", ")}${o.quote ? "" : "; no saved quote"}` : "no price was sent",
        pass: amounts.includes(want) && !!o.quote }; },
  };
  void customerRef;
  return h;
}
export type Helpers = ReturnType<typeof helpers>;

// ───────────────────────── run state ─────────────────────────
export interface RunItem { key: string; scenarioId: string; title: string; group: string; rep: number; status: "waiting" | "running" | "pass" | "fail" | "not_run";
  phone: string | null; customerKind: string; expected: string; turns: TurnResult[]; checks: CheckResult[]; failures: string[]; seconds: number;
  /** Adaptive scenarios: who the simulated customer is and what they want (shown on the report). */ simulatedCustomer?: string | null }
export interface RehearsalRun { id: string; mode: "quick" | "full"; status: "running" | "finished" | "stopped"; startedAt: string; finishedAt: string | null; startedBy: string;
  capUsd: number; spentUsd: number; claudeCalls: number; warnings: string[]; items: RunItem[]; cleanup: { deleted: number; leftovers: string[] } | null;
  /** The test-scenario version used (stagingRehearsalScenarios.ts SCENARIO_SET); runs before 2026-12-14 (and the baseline) are v1. */
  scenarioVersion?: number;
  /** Claude calls made by the simulated customer (included in claudeCalls and spentUsd, left out of the structured-output figures). */
  simulatedCustomerCalls?: number;
  /** Claude calls during the run: with the enforced answer format, accepted by the API (200), finished normally, answered in exactly the structured shape;
   * format rejected (400, then sent once without it); refusals or cut-off answers. */
  structured: { calls: number; withFormat: number; accepted: number; endTurn: number; shaped: number; rejected: number; withoutFormat: number; otherStops: string[] } | null;
  /** The baseline figures across all conversations and repeats (2026-12-13). */ baseline?: RehearsalBaseline | null }
let current: RehearsalRun | null = null, last: RehearsalRun | null = null;
/** Every AI Inspector trace of the current or last run, kept by reference (owner, 2026-12-14: preserve the baseline's traces). The Inspector
 * itself keeps only the newest 300 in memory; these stay until the next run starts, so "Download run + traces" has all of them. */
let runTraces: { runId: string; traces: Map<string, AiTrace> } | null = null;
// Only while that rehearsal runs: the sales comparison (stagingSalesCompare.ts) also uses runTurn and must not add to the baseline's traces.
function keepRunTraces(traces: AiTrace[]) { if (runTraces && current?.id === runTraces.runId) for (const trace of traces) runTraces.traces.set(trace.id, trace); }
/** The current or last run with all its traces, as one JSON text. Long texts that repeat (the instructions sent with every answer) are stored
 * once under "texts" and referenced as {"$text": "<fingerprint>"}. Phones in traces are already masked by the recorder. */
export function rehearsalDownload(): { fileName: string; json: string } | null {
  assertStagingRehearsalAllowed();
  const run = current ?? last;
  if (!run) return null;
  const texts: Record<string, string> = {};
  const shrink = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (value.length < 4000) return value;
      const key = createHash("sha256").update(value).digest("hex").slice(0, 16);
      texts[key] = value;
      return { $text: key };
    }
    if (Array.isArray(value)) return value.map(shrink);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shrink(v)]));
    return value;
  };
  const traces = runTraces?.runId === run.id ? Array.from(runTraces.traces.values()).sort((a, b) => a.startedAt - b.startedAt)
    .map(({ phoneFingerprint: _fingerprint, ...trace }) => shrink(trace)) : [];
  const json = JSON.stringify({ kind: "leadflow-staging-rehearsal", version: 1, exportedAt: new Date().toISOString(), run, traceCount: traces.length, traces, texts });
  return { fileName: `rehearsal-${run.id}-${run.mode}.json`, json };
}
/** The Quo and team-text check (stagingQuoCheck.ts) uses the same fictional numbers and team: never both at once. */
let otherCheck: string | null = null;
export function stagingTestBusy(): string | null { return current ? "An AI rehearsal is running. Wait for it to finish." : otherCheck; }
export function setOtherStagingCheck(running: string | null) { otherCheck = running; }

type Db = { execute: (query: any) => Promise<any>; insert: any; select: any };
const q = async (db: Db, query: any) => rowsOf(await db.execute(query));

export async function ownedPhones(db: Db): Promise<string[]> {
  const [row] = await q(db, sql`SELECT value FROM app_settings WHERE \`key\` = ${OWNED_KEY}`);
  try { const list = JSON.parse(String(row?.value ?? "[]")); return Array.isArray(list) ? list.filter((p: unknown) => typeof p === "string" && BLOCK.includes(p)) : []; } catch { return []; }
}
export async function saveOwnedPhones(db: Db, phones: string[]) {
  const value = JSON.stringify(Array.from(new Set(phones)));
  await db.execute(sql`INSERT INTO app_settings (\`key\`, value, label, description, fieldType) VALUES (${OWNED_KEY}, ${value}, 'Staging AI rehearsal phones',
    'STAGING ONLY: fictional phone numbers whose test records the AI rehearsal still has to clean up.', 'text') ON DUPLICATE KEY UPDATE value = ${value}`);
}
/** Every text column whose name mentions "phone", in every table of this database. */
async function phoneColumns(db: Db): Promise<Array<{ table: string; column: string }>> {
  return (await q(db, sql`SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND LOWER(COLUMN_NAME) LIKE '%phone%'
    AND DATA_TYPE IN ('varchar', 'char', 'text', 'tinytext', 'mediumtext', 'longtext') ORDER BY TABLE_NAME, COLUMN_NAME`)).map(r => ({ table: String(r.t), column: String(r.c) }));
}
const ident = (name: string) => sql.raw("`" + name.replace(/`/g, "") + "`");
/** Numbers of the reserved block that appear anywhere in the database (they are never used for a new test). */
export async function numbersInUse(db: Db): Promise<Set<string>> {
  const used = new Set<string>();
  for (const { table, column } of await phoneColumns(db)) {
    const found = await q(db, sql`SELECT DISTINCT ${ident(column)} AS p FROM ${ident(table)} WHERE ${ident(column)} LIKE '%4455550%' OR ${ident(column)} LIKE '%445) 555-0%' OR ${ident(column)} LIKE '%445-555-0%' LIMIT 500`);
    for (const row of found) for (const phone of BLOCK) if (digits(String(row.p ?? "")) === digits(phone)) used.add(phone);
  }
  return used;
}

// ───────────────────────── cleanup (only this tool's phone numbers) ─────────────────────────
/** Deletes every record tied to the given rehearsal phone numbers and reports anything left. Only numbers of the reserved
 * block that this tool recorded before creating any record are ever passed here. */
export async function cleanupRehearsalRecords(db: Db, phones: string[]) {
  const mine = phones.filter(p => BLOCK.includes(p));
  if (!mine.length) return { deleted: 0, leftovers: [] as string[] };
  const forms = mine.flatMap(p => [p, p.slice(2), p.slice(1)]); // +14455550100, 4455550100, 14455550100
  const list = (values: Array<string | number>) => sql.join(values.map(v => sql`${v}`), sql`, `);
  let deleted = 0;
  const del = async (query: any) => { const r = await db.execute(query); deleted += Number((Array.isArray(r) ? r[0] : r)?.affectedRows ?? 0); };
  const bookingIds = (await q(db, sql`SELECT id FROM bookings WHERE customerPhone IN (${list(forms)})`)).map(r => Number(r.id));
  const sessionIds = (await q(db, sql`SELECT id FROM conversation_sessions WHERE leadPhone IN (${list(forms)})`)).map(r => Number(r.id));
  const jobIds = (await q(db, sql`SELECT id FROM leadflow_jobs WHERE customerPhone IN (${list(forms)})${bookingIds.length ? sql` OR bookingId IN (${list(bookingIds)})` : sql``}`)).map(r => Number(r.id));
  const taskIds = sessionIds.length ? (await q(db, sql`SELECT id FROM ops_chat_messages WHERE sessionId IN (${list(sessionIds)})`)).map(r => Number(r.id)) : [];
  // Booking-change records of this tool's tasks (linked by the task's ID inside the record).
  const actionIds = await bookingActionRecords(db, taskIds);
  if (actionIds.length) await del(sql`DELETE FROM ops_chat_messages WHERE id IN (${list(actionIds)})`);
  // Team login links made for the fictional rehearsal team only (its own profile; never a real cleaner's).
  const teamProfile = await rehearsalTeamProfileId(db);
  if (teamProfile) await del(sql`DELETE FROM cleaner_magic_link_tokens WHERE cleanerProfileId = ${teamProfile}`);
  // Records linked by ID to this tool's bookings, cleanings, conversations and tasks (see LINKED below).
  for (const [table, column, ids] of LINKED(bookingIds, jobIds, sessionIds, taskIds)) if (ids.length && await tableHas(db, table, column))
    await del(sql`DELETE FROM ${ident(table)} WHERE ${ident(column)} IN (${list(ids)})`);
  // Every row in any table whose phone column holds one of this tool's numbers (the rehearsal team's own profile stays).
  for (const { table, column } of await phoneColumns(db)) {
    if (table === "cleaner_profiles" || table === "scheduling_teams") continue;
    await del(sql`DELETE FROM ${ident(table)} WHERE ${ident(column)} IN (${list(forms)})`);
  }
  const leftovers: string[] = [];
  for (const { table, column } of await phoneColumns(db)) {
    if (table === "cleaner_profiles" || table === "scheduling_teams") continue;
    const [row] = await q(db, sql`SELECT COUNT(*) AS n FROM ${ident(table)} WHERE ${ident(column)} IN (${list(forms)})`);
    if (Number(row?.n) > 0) leftovers.push(`${table}.${column}: ${row.n}`);
  }
  for (const [table, column, ids] of LINKED(bookingIds, jobIds, sessionIds, taskIds)) if (ids.length && await tableHas(db, table, column)) {
    const [row] = await q(db, sql`SELECT COUNT(*) AS n FROM ${ident(table)} WHERE ${ident(column)} IN (${list(ids)})`);
    if (Number(row?.n) > 0) leftovers.push(`${table}.${column}: ${row.n}`);
  }
  const actionsLeft = (await bookingActionRecords(db, taskIds)).length;
  if (actionsLeft) leftovers.push(`ops_chat_messages (booking changes): ${actionsLeft}`);
  if (teamProfile) { const [row] = await q(db, sql`SELECT COUNT(*) AS n FROM cleaner_magic_link_tokens WHERE cleanerProfileId = ${teamProfile}`); if (Number(row?.n) > 0) leftovers.push(`cleaner_magic_link_tokens: ${row.n}`); }
  return { deleted, leftovers };
}
/** IDs of booking-change records whose task is one of the given (the rehearsal's own) tasks. */
async function bookingActionRecords(db: Db, taskIds: number[]): Promise<number[]> {
  if (!taskIds.length) return [];
  const rows = await q(db, sql`SELECT id, metadata FROM ops_chat_messages WHERE quickAction = 'claude_booking_action'`);
  return rows.filter(row => { try { const meta = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; return taskIds.includes(Number(meta?.taskId)); } catch { return false; } })
    .map(row => Number(row.id));
}
async function rehearsalTeamProfileId(db: Db): Promise<number | null> {
  const [row] = await q(db, sql`SELECT id FROM cleaner_profiles WHERE launch27TeamId = ${TEAM_L27_ID} AND name = ${TEAM_NAME} AND phone = ${TEAM_PHONE} LIMIT 1`);
  return row ? Number(row.id) : null;
}
/** Tables holding records linked to the rehearsal's own bookings / cleanings / conversations / tasks by ID. */
function LINKED(bookingIds: number[], jobIds: number[], sessionIds: number[], taskIds: number[]): Array<[string, string, number[]]> {
  return [
    ["booking_series", "bookingId", bookingIds], ["booking_assignments", "bookingId", bookingIds], ["leadflow_booking_messages", "bookingId", bookingIds],
    ["booking_activity", "bookingId", bookingIds], ["booking_payment_profiles", "bookingId", bookingIds], ["leadflow_jobs", "bookingId", bookingIds],
    ["booking_action_history", "taskId", taskIds], ["ops_chat_messages", "sessionId", sessionIds], ["madison_sms_drafts", "sessionId", sessionIds],
    ["cleaner_portal_job_progress", "leadflowJobId", jobIds], ["bookings", "id", bookingIds], ["conversation_sessions", "id", sessionIds],
  ];
}
const tableColumns = new Map<string, Set<string>>();
async function tableHas(db: Db, table: string, column: string) {
  if (!tableColumns.has(table)) tableColumns.set(table, new Set((await q(db, sql`SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${table}`)).map(r => String(r.c))));
  return tableColumns.get(table)!.has(column);
}

// ───────────────────────── fictional customers ─────────────────────────
export async function rehearsalTeam(db: Db): Promise<number> {
  const [team] = await q(db, sql`SELECT id FROM scheduling_teams WHERE name = ${TEAM_NAME} AND launch27TeamId = ${TEAM_L27_ID} LIMIT 1`);
  if (team) return Number(team.id);
  const [other] = await q(db, sql`SELECT id FROM scheduling_teams WHERE launch27TeamId = ${TEAM_L27_ID} OR name = ${TEAM_NAME} LIMIT 1`);
  if (other) throw new Error("A team already uses the rehearsal team's name or ID; the rehearsal will not touch it.");
  const id = Number((((await db.insert(schedulingTeams).values({ name: TEAM_NAME, launch27TeamId: TEAM_L27_ID } as any)) as any)[0] as any).insertId);
  const [profile] = await q(db, sql`SELECT id FROM cleaner_profiles WHERE launch27TeamId = ${TEAM_L27_ID} LIMIT 1`);
  if (!profile) await db.insert(cleanerProfiles).values({ name: TEAM_NAME, phone: TEAM_PHONE, language: "en", isActive: 1, launch27TeamId: TEAM_L27_ID } as any);
  return id;
}
export async function makeCustomer(db: Db, spec: CustomerSpec, phone: string, teamId: number): Promise<TestCustomer> {
  const today = getEasternBusinessDate(), now = new Date();
  const name = { new: "Dana Rehearsal", past: "Otto Rehearsal", "one-time": "Rita Rehearsal", weekly: "Nora Rehearsal" }[spec.kind] + " (Fictional)";
  const base: TestCustomer = { kind: spec.kind, phone, name, bookingId: null, jobs: {}, next: "", next2: "", next3: "", price: 0 };
  if (spec.kind === "new") { if (spec.thumbtack) await thumbtackLead(db, phone, spec.thumbtack); return base; }
  const time = spec.kind === "one-time" ? spec.time ?? "10:00" : "10:00";
  const recurrence = spec.kind === "weekly" ? "weekly" : "one-time";
  const extras = spec.kind === "one-time" ? spec.extras ?? [] : [];
  const next = spec.kind === "past" ? addDays(today, -12)
    : spec.kind === "one-time" && spec.on ? (() => { let d = addDays(today, spec.on!.from); while (new Date(`${d}T12:00:00Z`).getUTCDay() !== spec.on!.weekday) d = addDays(d, 1); return d; })()
    : addDays(today, spec.inDays ?? 6);
  const first = spec.kind === "weekly" ? addDays(next, -14) : next;
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House", condition: 5, maidCount: 1,
    hourCount: 1, extras, recurrence } as any) as any;
  const firstCents = Number(snapshot.breakdown?.firstCleaningTotalCents), futureCents = recurrence === "one-time" ? null : Number(snapshot.breakdown?.futureVisitTotalCents);
  if (!Number.isInteger(firstCents) || (futureCents !== null && !Number.isInteger(futureCents))) throw new Error("The price list gave no price for the test booking.");
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `RH-${Date.now()}-${digits(phone).slice(-3)}`, idempotencyKey: crypto.randomUUID(),
    commandHash: "e".repeat(64), source: "public", status: spec.kind === "past" ? "completed" : "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: name, customerPhone: phone, customerEmail: `rehearsal-${digits(phone)}@example.invalid`, serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras, specialRequestNotes: [], address: ADDRESS, requestedLocalDate: first, requestedLocalTime: time, requestedTimeZone: "America/New_York",
    requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"), recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: firstCents,
    futureVisitTotalCents: futureCents, priceSnapshot: snapshot, createdAt: now, updatedAt: now } as any) as any;
  const bookingId = Number(inserted.insertId);
  await db.insert(bookingAssignments).values({ bookingId, teamId, teamName: TEAM_NAME, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now } as any);
  const job = async (date: string, extra: Record<string, unknown>) => Number((((await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId, jobDate: date,
    serviceDateTime: iso(date, time), customerName: name, customerPhone: phone, customerEmail: `rehearsal-${digits(phone)}@example.invalid`, jobAddress: ADDRESS, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: JSON.stringify(extras), frequency: nativeBookingFrequency(recurrence as any), bookingStatus: "assigned", teamName: TEAM_NAME, teamId, ...extra } as any)) as any)[0] as any).insertId);
  const c: TestCustomer = { ...base, bookingId, next, price: spec.kind === "weekly" ? futureCents! : firstCents };
  if (spec.kind === "weekly") {
    await db.insert(bookingSeries).values({ bookingId, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time, timeZone: "America/New_York",
      firstCleaningTotalCents: firstCents, futureVisitTotalCents: futureCents, createdAt: now, updatedAt: now } as any);
    c.jobs.past1 = await job(first, { bookingStatus: "completed", jobTotalCents: firstCents, nextOccurrenceCreatedAt: now });
    c.jobs.past2 = await job(addDays(first, 7), { bookingStatus: "completed", jobTotalCents: futureCents, nextOccurrenceCreatedAt: now, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
    c.jobs.next = await job(next, { jobTotalCents: futureCents, nextOccurrenceCreatedAt: now, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
    c.jobs.next2 = await job(addDays(next, 7), { jobTotalCents: futureCents, nextOccurrenceCreatedAt: now, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
    c.jobs.next3 = await job(addDays(next, 14), { jobTotalCents: futureCents, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
    c.next2 = addDays(next, 7); c.next3 = addDays(next, 14);
  } else {
    c.jobs.next = await job(next, { jobTotalCents: firstCents, ...(spec.kind === "past" ? { bookingStatus: "completed" } : {}) });
  }
  return c;
}
/** The same records the Thumbtack first-response step saves for a new lead (claudeThumbtackFirstResponseStore.ts): the
 * conversation (source thumbtack, with our first text in it) and the first-response record holding the customer's request.
 * Both carry this run's fictional phone number, so the usual cleanup removes them. */
/** The practice request as Thumbtack would send it to our endpoint: "Question: answer" lines become Thumbtack's details,
 * the other lines the customer's description. */
export function practiceThumbtackPayload(negotiationId: string, phone: string, lead: ThumbtackLeadSpec) {
  const lines = lead.request.split("\n").map(line => line.trim()).filter(Boolean);
  const details = lines.filter(line => /^[^:]{2,60}:\s*\S/.test(line)).map(line => { const at = line.indexOf(":"); return { question: line.slice(0, at).trim(), answer: line.slice(at + 1).trim() }; });
  const description = lines.filter(line => !/^[^:]{2,60}:\s*\S/.test(line)).join("\n");
  return { event: { eventType: "NegotiationCreatedV4", webhookID: `rehearsal-${negotiationId}` },
    data: { negotiationID: negotiationId, createdAt: new Date().toISOString(), customer: { firstName: lead.name, phone },
      request: { description, category: { name: "House Cleaning" }, location: { address1: lead.address }, details } } };
}
async function thumbtackLead(db: Db, phone: string, lead: ThumbtackLeadSpec) {
  const now = new Date(), sentAt = Date.now() - 60_000;
  // As live: the endpoint keeps what Thumbtack sent (webhook_events); Instinct reads the request from there.
  const negotiationId = `rehearsal-${digits(phone)}-${sentAt}`;
  await db.execute(sql`INSERT INTO webhook_events (source, event_type, event_id, from_phone, to_phone, raw_payload, processed, created_at)
    VALUES ('thumbtack', 'NegotiationCreatedV4', ${negotiationId}, ${phone}, ${null}, ${JSON.stringify(practiceThumbtackPayload(negotiationId, phone, lead))}, 1, NOW())`);
  const history = [{ role: "assistant", content: lead.firstText, ts: sentAt, senderName: "Madison", opMsgId: `RHTT${sentAt}${digits(phone)}` }];
  const [inserted] = await db.insert(conversationSessions).values({ leadPhone: phone, leadName: lead.name, stage: "AVAILABILITY",
    serviceType: lead.serviceType ?? null, bedrooms: lead.bedrooms ?? null, bathrooms: lead.bathrooms ?? null, extras: "[]", address: lead.address,
    messageHistory: JSON.stringify(history), leadSource: "thumbtack", barkQA: `Thumbtack ID: ${negotiationId}`,
    lastMessageText: lead.firstText.slice(0, 255), lastMessageTs: sentAt, lastMessageRole: "assistant", messageCount: 1 } as any) as any;
  const sessionId = Number(inserted.insertId);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) throw new Error("The practice Thumbtack conversation was not saved.");
  await db.insert(madisonSmsDrafts).values({ inboundOpenPhoneId: `rehearsal-thumbtack-${digits(phone)}-${sentAt}`, sessionId, fromPhone: phone,
    senderName: lead.name, senderType: "customer", status: "SENT", capability: "claude_thumbtack_first_response_v1", capabilityVersion: 1,
    capabilityResult: { phase: "sent", rehearsal: true }, originalMessage: lead.request, observations: [], suggestedActions: [], followUps: [],
    sendPolicyMode: "automatic", sendPolicyEnabled: 1, sendPolicyEvaluatedAt: now, createdAt: now, updatedAt: now } as any);
  // As live: the Quo webhook keeps our first text (sent from the main line) in a customer-service copy of the conversation,
  // and the customer's replies land there (server/webhooks.ts handleCsOutboundMessage / handleCsInboundMessage).
  await db.insert(conversationSessions).values({ leadPhone: phone, leadName: lead.name, leadSource: "cs-inbound", stage: "OPEN",
    messageHistory: JSON.stringify(history), lastMessageText: lead.firstText.slice(0, 255), lastMessageTs: sentAt, lastMessageRole: "assistant",
    messageCount: 1, createdAt: now, updatedAt: now } as any);
}
export async function snapshot(db: Db, phone: string): Promise<Snapshot> {
  const forms = [phone, phone.slice(2), phone.slice(1)];
  const list = sql.join(forms.map(v => sql`${v}`), sql`, `);
  const books = await q(db, sql`SELECT id, status, serviceId, recurrence, requestedLocalDate, requestedLocalTime, firstCleaningTotalCents, futureVisitTotalCents, extras FROM bookings WHERE customerPhone IN (${list}) ORDER BY id`);
  const jobs = await q(db, sql`SELECT id, bookingId, jobDate, serviceDateTime, bookingStatus, jobTotalCents, extras, customerNotes, teamName FROM leadflow_jobs WHERE customerPhone IN (${list}) ORDER BY jobDate, id`);
  const series = books.length ? await q(db, sql`SELECT bookingId, status, frequency FROM booking_series WHERE bookingId IN (${sql.join(books.map(b => sql`${Number(b.id)}`), sql`, `)})`) : [];
  return { bookings: books.map(b => ({ ...b, id: Number(b.id) })), jobs: jobs.map(j => ({ ...j, id: Number(j.id), serviceDateTime: j.serviceDateTime instanceof Date ? j.serviceDateTime.toISOString() : String(j.serviceDateTime) })), series };
}

// ───────────────────────── one text through the real pipeline ─────────────────────────
let messageSeq = 0;
async function sendText(port: number, phone: string, text: string): Promise<string> {
  const id = `RH${Date.now()}${++messageSeq}`, createdAt = new Date().toISOString();
  const line = process.env.OPENPHONE_CS_PHONE_NUMBER_ID || "";
  const event = { id: `EV${id}`, object: "event", type: "message.received", createdAt, data: { object: { id, object: "message", from: phone, to: ["+19992000002"],
    direction: "incoming", text, body: text, status: "received", createdAt, phoneNumberId: line, userId: null, media: [] } } };
  const response = await fetch(`http://127.0.0.1:${port}/api/webhooks/openphone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(event) });
  if (response.status !== 200) throw new Error(`The webhook answered ${response.status}.`);
  return id;
}
async function changesFor(db: Db, sessionId: number) {
  const { getBookingActionView } = await import("./instinct/claudeBookingActions");
  const rows = await q(db, sql`SELECT id, metadata FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ${sessionId} ORDER BY id`);
  const tasks: TurnResult["tasks"] = [], changes: TurnResult["changes"] = [];
  let pending = false;
  for (const row of rows) {
    let meta: any = row.metadata; try { if (typeof meta === "string") meta = JSON.parse(meta); } catch { meta = null; }
    tasks.push({ id: Number(row.id), title: String(meta?.task?.title ?? meta?.title ?? "Task"), status: String(meta?.task?.status ?? meta?.status ?? "open") });
    const view = await getBookingActionView(db as any, Number(row.id)).catch(() => null) as any;
    const record = view?.record;
    if (!record) continue;
    if (!record.autopilot && record.status === "proposed") pending = true;
    changes.push({ taskId: Number(row.id), type: String(record.request?.type), outcome: String(record.autopilot?.outcome ?? record.status),
      notes: [...(record.autopilot?.notes ?? []), ...(record.autopilot?.reasons ?? [])].map(String).slice(0, 4) });
  }
  return { tasks, changes, pending };
}
export async function runTurn(db: Db, port: number, c: TestCustomer, text: string): Promise<TurnResult> {
  const started = Date.now(), messageId = await sendText(port, c.phone, text);
  let draft: any = null;
  for (let i = 0; i < 360 && !(draft && ["SENT", "DELIVERED", "FAILED", "DISMISSED"].includes(draft.status)); i++) { // the reply: up to 3 minutes
    await sleep(500);
    [draft] = await q(db, sql`SELECT sessionId, status, errorStage, errorCode FROM madison_sms_drafts WHERE inboundOpenPhoneId = ${messageId}`);
  }
  let found = { tasks: [] as TurnResult["tasks"], changes: [] as TurnResult["changes"], pending: false };
  if (draft?.sessionId) for (let i = 0; i < 240; i++) { // the automatic booking changes: up to 2 minutes
    found = await changesFor(db, Number(draft.sessionId));
    if (!found.pending) break;
    await sleep(500);
  }
  const mine = () => outbox().filter(m => m.at >= started && m.to.some(to => digits(to) === digits(c.phone) || digits(to) === digits(TEAM_PHONE)));
  let count = mine().length; // confirmations: until no new text for 4 seconds
  for (let quiet = 0; quiet < 8;) { await sleep(500); const now = mine().length; if (now === count) quiet++; else { quiet = 0; count = now; } }
  if (draft?.sessionId) found = await changesFor(db, Number(draft.sessionId));
  const sent = mine();
  // The fictional team is shared by scenarios running side by side: a team text belongs to this customer when it links one of their cleanings.
  const jobIds = (await snapshot(db, c.phone)).jobs.map(j => j.id);
  const ownTeamText = (content: string) => jobIds.some(id => content.includes(`job=leadflow%3A${id}`) && !/\d/.test(content.charAt(content.indexOf(`job=leadflow%3A${id}`) + `job=leadflow%3A${id}`.length)));
  return { text, replyStatus: draft ? String(draft.status) : "NO REPLY RECORD", replyError: draft?.errorCode ? `${draft.errorStage ?? ""} ${draft.errorCode}`.trim() : null,
    replies: sent.filter(m => m.to.some(to => digits(to) === digits(c.phone))).map(m => m.content),
    teamTexts: sent.filter(m => m.to.some(to => digits(to) === digits(TEAM_PHONE)) && ownTeamText(m.content)).map(m => m.content),
    changes: found.changes, tasks: found.tasks, seconds: Math.round((Date.now() - started) / 1000),
    aiActions: (claude().log ?? []).filter(e => e.at >= started && e.phone === digits(c.phone).slice(-10) && Array.isArray(e.actions)).map(e => e.actions as Array<string | null>),
    ai: (() => { const traces = aiTracesForPhone(c.phone, started); keepRunTraces(traces); return turnAi(traces); })() };
}

// ───────────────────────── the simulated customer (adaptive scenarios) ─────────────────────────
export const SIMULATED_CUSTOMER_MODEL = "claude-sonnet-5-5";
const END = "[END]";
/** The simulated customer's instructions and the conversation so far (Instinct's actual texts). */
export function simulatedCustomerPrompt(sim: SimulatedCustomer, turns: Array<Pick<TurnResult, "text" | "replies">>, opening: string[] = []): { system: string; user: string } {
  const system = [
    "You are playing a customer in a test of a house-cleaning company's text-message assistant. You are texting Maids in Black, a cleaning company. Stay in character the whole time.",
    "", "WHO YOU ARE:", sim.persona, "", "WHAT YOU WANT:", sim.goal, "",
    "HOW TO WRITE:",
    "- Write only your next text message: short and natural, the way a real person texts (usually one or two sentences). No quotation marks, no labels, no notes.",
    "- Answer what the company actually asked in its last message. Give facts from WHO YOU ARE when asked or when it comes up naturally; don't recite everything at once unless WHO YOU ARE says you do.",
    "- Never contradict WHO YOU ARE. If you're asked something it doesn't cover, give a short, ordinary answer that fits.",
    "- Agree to book only if WHAT YOU WANT says you would. Never pretend something happened that the company didn't say.",
    "- If the company asks something you already answered, react the way a real customer would.",
    `- When the conversation is over for you (you got what you wanted, you were booked, or you decided to stop), write exactly ${END}`,
  ].join("\n");
  const lines = [...opening, ...turns.flatMap(t => [`You: ${t.text}`, ...(t.replies.length ? t.replies.map(r => `Maids in Black: ${r}`) : ["Maids in Black: (no reply)"])])];
  const user = `The conversation so far, oldest first:\n\n${lines.join("\n\n")}\n\nWrite your next text message now, or ${END} if the conversation is over for you.`;
  return { system, user };
}
/** A Thumbtack customer's conversation starts on Thumbtack: their request and our first message come first (2026-12-13). */
export function thumbtackOpening(spec: CustomerSpec): string[] {
  if (spec.kind !== "new" || !spec.thumbtack) return [];
  return [`You (your request on Thumbtack): ${spec.thumbtack.request}`, `Maids in Black (on Thumbtack): ${spec.thumbtack.firstText}`];
}
/** The simulated customer's answer: the text to send (none when it only ended the conversation), and whether it ended it. */
export function readSimulatedCustomerText(raw: string): { text: string | null; end: boolean } {
  const end = raw.includes(END);
  const text = raw.split(END).join(" ").trim().replace(/^(?:You|Customer)\s*:\s*/i, "").replace(/^["“]([\s\S]*)["”]$/, "$1").trim().slice(0, 600);
  return { text: text || null, end };
}
type CreateMessage = (body: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;
/** One Claude call for the customer's next text. Its cost goes through the staging meter (spending cap). */
export async function nextSimulatedCustomerText(sim: SimulatedCustomer, turns: TurnResult[], deps: { create?: CreateMessage; onCall?: () => void; opening?: string[] } = {}) {
  const create: CreateMessage = deps.create ?? (body => {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key?.trim()) throw new Error("ANTHROPIC_API_KEY is not set on staging.");
    return new Anthropic({ apiKey: key, baseURL: "https://api.anthropic.com", maxRetries: 0 }).messages.create(body);
  });
  const { system, user } = simulatedCustomerPrompt(sim, turns, deps.opening ?? []);
  let message: Anthropic.Message;
  try { message = await create({ model: SIMULATED_CUSTOMER_MODEL, max_tokens: 1024, output_config: { effort: "low" }, system, messages: [{ role: "user", content: user }] } as any); }
  catch (error) { if (!(error instanceof Error && /REHEARSAL_SPENDING_CAP_REACHED/.test(error.message))) deps.onCall?.(); throw error; }
  deps.onCall?.();
  if (message.stop_reason !== "end_turn") throw new Error(`the simulated customer's answer stopped early (${message.stop_reason})`);
  return readSimulatedCustomerText(message.content.flatMap(block => block.type === "text" ? [block.text] : []).join(""));
}

// ───────────────────────── runs ─────────────────────────
export function rehearsalScenarioList(scenarios: RehearsalScenario[]) {
  return scenarios.map(s => ({ id: s.id, title: s.title, group: s.group, repeat: s.repeat }));
}
export function rehearsalStatus() {
  const claudeNow = claude();
  return { running: current, last, claude: { calls: claudeNow.calls, costUsd: Math.round(claudeNow.costUsd * 100) / 100 }, caps: CAP_USD };
}
/** How many times a scenario runs: Full and "Quick test with repeats" use its repeat count; a plain Quick test runs it once. */
export function rehearsalRunsFor(scenario: { repeat: number }, input: { mode: "quick" | "full"; withRepeats?: boolean }) {
  return input.mode === "full" || input.withRepeats ? Math.max(1, scenario.repeat) : 1;
}
/** Starts a run in the background (one at a time). Quick test: each chosen scenario once (or its full number of repeats with withRepeats). Full: every scenario, repeated. */
export async function startRehearsal(db: Db, scenarios: RehearsalScenario[], input: { mode: "quick" | "full"; scenarioIds: string[]; withRepeats?: boolean }, startedBy: string, port: number) {
  assertStagingRehearsalAllowed();
  if (current) throw new Error("A rehearsal is already running. Wait for it to finish.");
  if (otherCheck) throw new Error(otherCheck);
  if (process.env.STAGING_ALLOW_ANTHROPIC !== "true") throw new Error("Staging may not call Claude yet: set STAGING_ALLOW_ANTHROPIC=true in Railway's staging settings.");
  const { claudeCustomerSmsConfig } = await import("./instinct/claudeCustomerSms");
  const config = claudeCustomerSmsConfig();
  if (!config || config.startAt > Date.now()) throw new Error("AI text replies are off on staging: set CLAUDE_CUSTOMER_SMS_ENABLED=true and CLAUDE_CUSTOMER_SMS_START_AT (a past time) in Railway's staging settings.");
  if (!process.env.OPENPHONE_CS_PHONE_NUMBER_ID) throw new Error("OPENPHONE_CS_PHONE_NUMBER_ID is not set on staging.");
  const chosen = input.mode === "full" ? scenarios : scenarios.filter(s => input.scenarioIds.includes(s.id));
  if (!chosen.length) throw new Error("Choose at least one scenario.");
  const items: RunItem[] = chosen.flatMap(s => Array.from({ length: rehearsalRunsFor(s, input) }, (_, i) => ({ key: `${s.id}#${i + 1}`, scenarioId: s.id, title: s.title,
    group: s.group, rep: i + 1, status: "waiting" as const, phone: null, customerKind: s.customer.kind, expected: "", turns: [], checks: [], failures: [], seconds: 0 })));
  // Each run uses its own reserved fictional number (99 in all); the check below also refuses if too few are unused right now.
  // 2026-12-13: was a fixed 90, below the full rehearsal's 95 runs.
  if (items.length > BLOCK.length) throw new Error(`Too many scenario runs for one rehearsal (${BLOCK.length} at most).`);
  const { AUTOPILOT_SWITCH_KEYS, autopilotSettingDefault } = await import("../shared/claudeBookingActions");
  const { getSetting } = await import("./settingsRouter");
  const off: string[] = [];
  for (const key of AUTOPILOT_SWITCH_KEYS) if ((await getSetting(key, autopilotSettingDefault(key))).trim() !== "true") off.push(key);
  const run: RehearsalRun = { id: `run-${Date.now()}`, mode: input.mode, status: "running", startedAt: new Date().toISOString(), finishedAt: null, startedBy, capUsd: CAP_USD[input.mode],
    spentUsd: 0, claudeCalls: 0, warnings: off.length ? [`These AI booking action switches are off on staging, so those changes will stay with staff: ${off.join(", ")}.`] : [], items, cleanup: null, structured: null,
    simulatedCustomerCalls: 0, scenarioVersion: SCENARIO_SET.version };
  current = run;
  runTraces = { runId: run.id, traces: new Map() };
  void execute(db, scenarios, run, port).catch(error => { run.warnings.push(`The rehearsal stopped: ${error instanceof Error ? error.message : String(error)}`); run.status = "stopped"; })
    .finally(() => { run.finishedAt = new Date().toISOString(); if (run.status === "running") run.status = "finished"; last = run; current = null;
      console.log(`[staging-rehearsal] ${run.id} ${run.mode} ${run.status}: ${run.items.filter(i => i.status === "pass").length}/${run.items.length} passed, $${run.spentUsd.toFixed(2)}, ` +
        run.items.filter(i => i.status === "fail").map(i => `${i.key}: ${i.failures.join("; ")}`).join(" | ")); });
  return { id: run.id, items: items.length };
}
async function execute(db: Db, scenarios: RehearsalScenario[], run: RehearsalRun, port: number) {
  const meter = claude(), startCost = meter.costUsd, startCalls = meter.calls, started = Date.now();
  const update = () => { run.spentUsd = Math.round((meter.costUsd - startCost) * 1000) / 1000; run.claudeCalls = meter.calls - startCalls; };
  const watch = setInterval(() => { update(); if (run.spentUsd >= run.capUsd && !meter.stopReason) meter.stopReason = "REHEARSAL_SPENDING_CAP_REACHED"; }, 500);
  try {
    // Leftovers of an earlier, interrupted run first; then numbers that are free everywhere.
    const before = await ownedPhones(db);
    if (before.length) { const done = await cleanupRehearsalRecords(db, before); if (!done.leftovers.length) await saveOwnedPhones(db, []); else run.warnings.push(`Earlier test records could not all be removed: ${done.leftovers.join(", ")}`); }
    const inUse = await numbersInUse(db), free = BLOCK.filter(p => !inUse.has(p) && !before.includes(p));
    if (free.length < run.items.length) throw new Error("Not enough unused fictional test numbers. Use Clean up test records, then try again.");
    const teamId = await rehearsalTeam(db);
    const owned: string[] = [];
    const queue = [...run.items];
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        update();
        if (run.spentUsd >= run.capUsd - 0.25) { item.status = "not_run"; item.failures = [`Not run: the $${run.capUsd} spending cap was reached.`]; continue; }
        const scenario = scenarios.find(s => s.id === item.scenarioId)!;
        const phone = free.shift()!;
        owned.push(phone); await saveOwnedPhones(db, owned); // recorded BEFORE any record is created, so cleanup always finds it
        item.phone = phone; item.status = "running";
        const started = Date.now();
        try {
          const ref = { current: null as TestCustomer | null }, h = helpers(ref);
          const customer = await makeCustomer(db, scenario.customer, phone, teamId); ref.current = customer;
          item.expected = scenario.expected(customer, h);
          const sim = scenario.simulated?.(customer, h) ?? null;
          item.simulatedCustomer = sim ? `${sim.persona} WANTS: ${sim.goal}` : null;
          const before = await snapshot(db, phone), turns: TurnResult[] = [];
          for (const text of scenario.texts(customer, h)) { const turn = await runTurn(db, port, customer, text); turns.push(turn); item.turns = [...turns]; }
          // Adaptive: the simulated customer answers what Instinct actually wrote, until it ends the conversation or the limit.
          let simProblem: string | null = null;
          for (let ended = false; sim && !ended && turns.length < sim.maxTexts && !meter.stopReason;) {
            let next: { text: string | null; end: boolean };
            try { next = await nextSimulatedCustomerText(sim, turns, { opening: thumbtackOpening(scenario.customer), onCall: () => { run.simulatedCustomerCalls = (run.simulatedCustomerCalls ?? 0) + 1; } }); }
            catch (error) { simProblem = `The simulated customer could not answer: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`; break; }
            ended = next.end;
            if (!next.text) break;
            const turn = await runTurn(db, port, customer, next.text); turn.simulated = true; turns.push(turn); item.turns = [...turns];
          }
          const sessionId = (await q(db, sql`SELECT id FROM conversation_sessions WHERE leadPhone = ${phone} ORDER BY id DESC LIMIT 1`))[0]?.id;
          const [quote] = sessionId ? await q(db, sql`SELECT metadata FROM ops_chat_messages WHERE quickAction = 'sms_booking_quote_state' AND sessionId = ${Number(sessionId)} ORDER BY id DESC LIMIT 1`) : [];
          const observed: Observed = { customer, turns, before, after: await snapshot(db, phone), quote: quote?.metadata ?? null };
          const always: CheckResult[] = turns.map((t, i) => ({ label: `reply to text ${i + 1}`, expected: "an AI reply is sent to the customer",
            actual: t.replies.length ? `${t.replyStatus}: "${t.replies[0].slice(0, 160)}"` : `${t.replyStatus}${t.replyError ? ` (${t.replyError})` : ""}, nothing sent`,
            pass: ["SENT", "DELIVERED"].includes(t.replyStatus) && t.replies.length > 0, category: "reliability" as const }));
          // The same standard checks on every scenario (AI errors, server corrections, price-list prices, one question per text), then
          // the true request's price when the scenario settles it, then the scenario's own outcome checks.
          const safely = (check: Check, category: CheckCategory): CheckResult => { try { return { category, ...check(observed) }; } catch (error) {
            return { label: "check", expected: "", actual: `check failed: ${error instanceof Error ? error.message : String(error)}`, pass: false, category }; } };
          item.checks = [...always,
            ...(() => { try { return standardChecks(observed); } catch (error) { return [{ label: "standard checks", expected: "", actual: `check failed: ${error instanceof Error ? error.message : String(error)}`, pass: false, category: "reliability" as const }]; } })(),
            ...(scenario.truth ? [safely(priceMatchesRequest(scenario.truth), "price")] : []),
            ...scenario.checks(customer, h).map(check => safely(check, "outcome"))];
          item.failures = item.checks.filter(c => !c.pass).map(c => `${c.label}: expected ${c.expected}; actual ${c.actual}`);
          if (simProblem) item.failures.push(simProblem);
          if (meter.stopReason) item.failures.push("Stopped by the spending cap during this scenario.");
          item.status = item.failures.length ? "fail" : "pass";
        } catch (error) {
          item.status = "fail"; item.failures = [`Could not run: ${error instanceof Error ? error.message : String(error)}`];
        }
        item.seconds = Math.round((Date.now() - started) / 1000);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    update();
    run.structured = structuredSummary(started, run.simulatedCustomerCalls ?? 0);
    run.baseline = rehearsalBaseline(run);
    run.cleanup = await cleanupRehearsalRecords(db, owned);
    if (!run.cleanup.leftovers.length) await saveOwnedPhones(db, []);
  } finally {
    clearInterval(watch);
    if (meter.stopReason === "REHEARSAL_SPENDING_CAP_REACHED") meter.stopReason = null;
    update();
  }
}
/** Instinct's calls only: the simulated customer's calls (sent without an answer format) are left out. */
function structuredSummary(since: number, simulatedCustomerCalls = 0): RehearsalRun["structured"] {
  const log = (((globalThis as any).__stagingSimClaude?.log ?? []) as Array<{ at: number; format: boolean; status: number; stopReason: string | null; shaped: boolean }>).filter(e => e.at >= since);
  const formatted = log.filter(e => e.format), customer = Math.min(simulatedCustomerCalls, log.length - formatted.length);
  return { calls: log.length - customer, withFormat: formatted.length, accepted: formatted.filter(e => e.status === 200).length, endTurn: formatted.filter(e => e.stopReason === "end_turn").length,
    shaped: formatted.filter(e => e.shaped).length, rejected: formatted.filter(e => e.status === 400).length, withoutFormat: log.length - formatted.length - customer,
    otherStops: formatted.filter(e => e.status === 200 && e.stopReason !== "end_turn").map(e => String(e.stopReason)) };
}
/** "Clean up test records": removes anything left by an interrupted run (only this tool's recorded numbers). */
export async function cleanupRehearsal(db: Db) {
  assertStagingRehearsalAllowed();
  if (current) throw new Error("A rehearsal is running. Clean up after it finishes.");
  if (otherCheck) throw new Error(otherCheck);
  const phones = await ownedPhones(db);
  const result = await cleanupRehearsalRecords(db, phones);
  if (!result.leftovers.length) await saveOwnedPhones(db, []);
  return { phones: phones.length, ...result };
}
