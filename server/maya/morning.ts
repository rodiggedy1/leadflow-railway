/**
 * The morning update (owner-approved 2026-12-19): "what if i want the agent to check in every morning with a morning update
 * of things i need it to take responsibility for", "i want the morning update to be on the home page", "i want it to actual
 * be an audio ... that gives an update of everything and actually speaks", "elevenlabs is fine we already use it".
 *
 * - Duties: the owner tells an AI teammate in its chat what it's responsible for (the my_duties tool). The lists are one
 *   app_settings row (no table change), like the pay % history.
 * - Every morning at 7:00 AM New York time (the scheduled job in server/internalCron.ts), or when someone presses Refresh
 *   on Home, each teammate with duties checks them with its read-only lookups (nothing is changed or sent), writes its
 *   update and posts it in its chat. When something needs fixing it lists the steps as a plan (./plans) that waits for
 *   the person's OK, like any plan.
 * - The voice: ElevenLabs text to speech (the same voices and settings the AI phone calls use through Vapi; here the app
 *   asks ElevenLabs directly, with ELEVENLABS_API_KEY). The clip is stored like chat attachments (server/storage.ts).
 *   Without the key, or if ElevenLabs fails, there is no clip and Home reads the update with the browser's voice.
 * - Once a day: the last run is one app_settings row, claimed with a compare-and-set update, so a redeploy or a second
 *   server around 7:00 never runs it twice.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq, gte, like } from "drizzle-orm";
import { appSettings, opsChatMessages } from "../../drizzle/schema";
import { BOARD_TEAM_ROSTER } from "../../shared/boardTeams";
import { morningSpeech, sayDatesAndTimes } from "../../shared/morningVoice";
import { chosenModel, MAYA_TEAMMATE, postMayaMessage, realTags, runMayaTurn, taggablePeople, withOwnInstructions, type ChatRow, type MayaClient, type MayaPostDeps, type MayaTools, type SystemPrompt, type Teammate } from "./chat";
import { activePlanFor, cleanSteps, newPlan, planBody, savePlan } from "./plans";
import { documentsMedia, type DocumentStore, type StoredDocument } from "./documents";
import { CARD_PICK_SCHEMA, cleanCardPicks, MAX_CARDS, type CardPick } from "./meetingCards";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** When the scheduled check runs (New York time); the cron line in server/internalCron.ts says the same. */
export const MORNING_TIME_LABEL = "7:00 AM";
export const MORNING_CRON = "0 0 7 * * *";
export const DUTIES_SETTING = "agentMorningDuties";
export const RUN_SETTING = "agentMorningLastRun";
/** A run that hasn't finished after this long is treated as stopped (a restart mid-run), so Refresh can start again. */
const RUN_STALE_MS = 20 * 60_000;
/** How many teammates check at the same time. */
const AT_ONCE = 3;
/** The lookups a teammate may use in the morning check (the same read-only tools as in its chat). */
export const MORNING_LOOKUPS = ["find_customer", "read_customer", "upcoming_visits", "schedule_for_day", "get_price", "open_tasks", "find_team_member", "find_team", "team_availability", "payments_check", "quality_check", "sales_check", "hr_check", "ratings"];

export type Duty = { text: string; by: string; at: number };
export type DutyAgent = { name: string; channel: string; role: string; place: string; forPerson: string; duties: Duty[] };
export type MorningCheck = { text: string; ok: boolean; note?: string };
export type MorningReport = {
  date: string; name: string; channel: string; role: string; forPerson: string;
  status: "needs_attention" | "on_track"; title: string; intro: string; spoken: string; checks: MorningCheck[];
  /** The full write-up under the list (owner-approved 2026-12-20); older updates have none. */
  details?: string;
  /** The fix they offered with the update (owner-approved 2026-12-20), so the meeting voice knows it; older updates have none. */
  offer?: { question: string; steps: string[] };
  /** The customers, cleanings and leads the update is about, shown as live cards in the morning meeting (owner-approved
   * 2026-12-20, ./meetingCards); older updates have none. */
  cards?: CardPick[];
  /** The clip says who they are first and signs off last (owner-approved 2026-12-20, shared/morningVoice); older clips don't. */
  introduced?: boolean;
  audioUrl: string | null; seconds: number | null; at: number;
};
export type RunResult = { ok: boolean; reason?: string; messageId?: number };
/** Maya's spoken opening for the morning meeting (owner-approved 2026-12-20), written after everyone's update. */
export type MeetingOpening = { text: string; audioUrl: string | null; seconds: number | null; at: number };
/** scheduledOn: the New York date the 7:00 AM run last ran, so a Refresh (any time) never stops that day's 7:00 AM run. */
export type RunState = { date: string; trigger: "schedule" | "refresh"; startedAt: number; finishedAt: number | null; results: Record<string, RunResult>; scheduledOn?: string | null;
  opening?: MeetingOpening | null };

// ── Dates ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** YYYY-MM-DD in New York. */
export function easternDate(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The start of that New York day, as a time (midnight there; DST-safe within the hour). */
export function easternDayStart(ms: number): number {
  const date = easternDate(ms);
  for (const offset of [5, 4]) {
    const start = Date.parse(`${date}T0${offset}:00:00Z`);
    if (easternDate(start) === date && easternDate(start - 60 * 60_000) !== date) return start;
  }
  return Date.parse(`${date}T05:00:00Z`);
}

function longDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric" });
}

// ── Duties ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export function dutyKey(teammate: Pick<Teammate, "name" | "channel">): string {
  return `${teammate.channel}:${teammate.name}`;
}

/** The teammate's job (Maya's in Command Chat, else from its board). */
export function teammateRole(teammate: Pick<Teammate, "name" | "channel">): string {
  if (teammate.channel === MAYA_TEAMMATE.channel) return MAYA_TEAMMATE.role;
  return BOARD_TEAM_ROSTER[teammate.channel]?.team.find((member) => member.name === teammate.name)?.role ?? "";
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const lastChange = (agent: DutyAgent) => Math.max(0, ...agent.duties.map((duty) => Number(duty.at) || 0));

/** The saved lists. One list per teammate (owner, 2026-12-20: "it should just add to the current one"): lists the same
 * teammate was given in two chats are read as one, under the first one's chat, newer duties after older, no repeats. */
export function parseDuties(raw: string | null | undefined): Record<string, DutyAgent> {
  try {
    const value = JSON.parse(raw || "{}") as { agents?: Record<string, DutyAgent> };
    const agents: Record<string, DutyAgent> = {};
    for (const [key, agent] of Object.entries(value.agents ?? {})) {
      if (!agent || typeof agent.name !== "string" || typeof agent.channel !== "string" || !Array.isArray(agent.duties)) continue;
      const duties = agent.duties.filter((duty) => duty && typeof duty.text === "string" && duty.text.trim());
      const read: DutyAgent = { name: agent.name, channel: agent.channel, role: String(agent.role ?? ""), place: String(agent.place ?? ""),
        forPerson: String(agent.forPerson ?? ""), duties };
      const firstKey = Object.keys(agents).find((other) => sameName(agents[other].name, read.name));
      if (!firstKey) { agents[key] = read; continue; }
      const first = agents[firstKey];
      const merged = [...first.duties, ...read.duties.filter((duty) => !first.duties.some((had) => sameName(had.text, duty.text)))]
        .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
      agents[firstKey] = { ...first, forPerson: lastChange(read) > lastChange(first) ? read.forPerson || first.forPerson : first.forPerson, duties: merged };
    }
    return agents;
  } catch { return {}; }
}

/** This teammate's list (whichever chat it was given in), with its key. */
export function dutyEntryFor(agents: Record<string, DutyAgent>, name: string): { key: string; agent: DutyAgent } | null {
  const key = Object.keys(agents).find((other) => sameName(agents[other].name, name));
  return key ? { key, agent: agents[key] } : null;
}

export type DutyChange = { action: "add"; text: string } | { action: "remove"; number: number };

/** The list after a change, or why it can't be made. `person` is who the updates are for (the person who changed it). */
export function changeDutyList(agents: Record<string, DutyAgent>, teammate: Pick<Teammate, "name" | "channel" | "place">, person: string, change: DutyChange, nowMs: number):
  { ok: true; agents: Record<string, DutyAgent>; agent: DutyAgent } | { ok: false; error: string } {
  // One list per teammate: a duty given in another chat goes onto the list they already have (posted where it started).
  const existing = dutyEntryFor(agents, teammate.name);
  const key = existing?.key ?? dutyKey(teammate);
  const current: DutyAgent = existing?.agent ?? { name: teammate.name, channel: teammate.channel, role: teammateRole(teammate), place: teammate.place, forPerson: person, duties: [] };
  let duties = current.duties.slice();
  if (change.action === "add") {
    const text = change.text.trim().replace(/\s+/g, " ");
    if (!text) return { ok: false, error: "Say what to check every morning." };
    if (duties.some((duty) => duty.text.toLowerCase() === text.toLowerCase())) return { ok: false, error: "That's already on your list." };
    duties.push({ text, by: person, at: nowMs });
  } else {
    if (!Number.isSafeInteger(change.number) || change.number < 1 || change.number > duties.length) {
      return { ok: false, error: duties.length ? `Pick a number from 1 to ${duties.length}.` : "Your list is empty." };
    }
    duties = duties.filter((_, index) => index !== change.number - 1);
  }
  const agent: DutyAgent = { ...current, role: current.role || teammateRole(current), place: current.place || teammate.place, forPerson: person, duties };
  const next = { ...agents };
  if (duties.length) next[key] = agent; else delete next[key];
  return { ok: true, agents: next, agent };
}

async function ensureRow(db: Db, key: string, value: string, label: string, description: string): Promise<void> {
  const { sql } = await import("drizzle-orm");
  await db.insert(appSettings).values({ key, value, label, description, fieldType: "textarea" })
    .onDuplicateKeyUpdate({ set: { key: sql`${appSettings.key}` } });
}

async function readSetting(db: Db, key: string): Promise<string | null> {
  const rows = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  return Array.isArray(rows) && rows[0] ? String(rows[0].value ?? "") : null;
}

/** Every teammate with duties, in the order they were first given some. */
export async function loadDuties(db: Db): Promise<DutyAgent[]> {
  return Object.values(parseDuties(await readSetting(db, DUTIES_SETTING)));
}

/** Changes one teammate's list (in a transaction, so two changes at once don't lose one). */
export async function saveDutyChange(db: Db, teammate: Pick<Teammate, "name" | "channel" | "place">, person: string, change: DutyChange, nowMs: number):
  Promise<{ ok: true; agent: DutyAgent } | { ok: false; error: string }> {
  await ensureRow(db, DUTIES_SETTING, "{}", "AI teammates' morning duties (internal)",
    "What each AI teammate checks every morning, set by asking them in chat. Used by the morning update; not edited by hand.");
  return await db.transaction(async (tx: Db) => {
    const [row] = await tx.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, DUTIES_SETTING)).limit(1).for("update");
    const changed = changeDutyList(parseDuties(row?.value), teammate, person, change, nowMs);
    if (!changed.ok) return changed;
    await tx.update(appSettings).set({ value: JSON.stringify({ agents: changed.agents }) }).where(eq(appSettings.key, DUTIES_SETTING));
    return { ok: true as const, agent: changed.agent };
  });
}

// ── The run (once a day) ─────────────────────────────────────────────────────────────────────────────────────────────

export function parseRunState(raw: string | null | undefined): RunState | null {
  try {
    const value = JSON.parse(raw || "null") as RunState | null;
    return value && typeof value.date === "string" && typeof value.startedAt === "number" ? { ...value, results: value.results ?? {} } : null;
  } catch { return null; }
}

export function runIsGoing(state: RunState | null, nowMs: number): boolean {
  return Boolean(state && state.finishedAt == null && nowMs - state.startedAt < RUN_STALE_MS);
}

/** The day the 7:00 AM run last ran (older saved runs: the run's own day when it was the scheduled one). */
export function lastScheduledDate(state: RunState | null): string | null {
  return state?.scheduledOn ?? (state?.trigger === "schedule" ? state.date : null);
}

/** Whether a run may start: the 7:00 AM one once a day (a Refresh earlier that day doesn't count), Refresh any time
 * nothing is running. */
export function mayStart(state: RunState | null, trigger: RunState["trigger"], date: string, nowMs: number): { ok: true } | { ok: false; reason: string } {
  if (runIsGoing(state, nowMs)) return { ok: false, reason: "The team is already checking." };
  if (trigger === "schedule" && lastScheduledDate(state) === date) return { ok: false, reason: "Today's check already ran." };
  return { ok: true };
}

function affected(result: unknown): number {
  const first = Array.isArray(result) ? result[0] : result;
  return Number((first as { affectedRows?: number })?.affectedRows ?? (result as { rowsAffected?: number })?.rowsAffected ?? 0);
}

/** Claims the run (compare-and-set on the row's value): true for exactly one caller. */
export async function claimRun(db: Db, trigger: RunState["trigger"], nowMs: number): Promise<{ ok: true; state: RunState } | { ok: false; reason: string }> {
  await ensureRow(db, RUN_SETTING, "null", "AI teammates' last morning update (internal)", "When the morning update last ran and how each teammate's check went. Not edited by hand.");
  const old = await readSetting(db, RUN_SETTING);
  const date = easternDate(nowMs);
  const previous = parseRunState(old);
  const allowed = mayStart(previous, trigger, date, nowMs);
  if (!allowed.ok) return allowed;
  const state: RunState = { date, trigger, startedAt: nowMs, finishedAt: null, results: {}, scheduledOn: trigger === "schedule" ? date : lastScheduledDate(previous) };
  const result = await db.update(appSettings).set({ value: JSON.stringify(state) }).where(and(eq(appSettings.key, RUN_SETTING), eq(appSettings.value, old ?? "null")));
  return affected(result) === 1 ? { ok: true, state } : { ok: false, reason: "The team is already checking." };
}

async function writeRunState(db: Db, state: RunState): Promise<void> {
  await db.update(appSettings).set({ value: JSON.stringify(state) }).where(eq(appSettings.key, RUN_SETTING));
}

// ── One teammate's check ─────────────────────────────────────────────────────────────────────────────────────────────

export const MORNING_REPORT_TOOL: Anthropic.Tool = {
  name: "morning_report",
  description: "Send your morning update, once, after checking every duty. It is posted in your chat and played as audio on Home.",
  input_schema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["needs_attention", "on_track"], description: "needs_attention if anything needs a person or a fix; otherwise on_track." },
      title: { type: "string", description: "A short headline for Home, at most 8 words, for example \"2 jobs tomorrow have no team\" or \"All clear today\"." },
      intro: { type: "string", description: "One line for your chat post, in your voice, tagging the person (for example \"Morning @Rohan ☀️ two things need you today.\")." },
      spoken: { type: "string", description: "What you say out loud on Home: 2 to 4 short sentences, first person, warm and natural, to the person by first name, with the specifics (names, times). Start the way a person would in a meeting, with one short line saying what you're about to cover (for example \"I'll walk you through a couple of payment issues.\" or \"Quick one from me, all quiet on payroll.\"). Your name and job are said just before this, so don't repeat them. If you put steps in fixSteps, end with one short offer of that fix with the specifics, for example \"Want me to text the two leads from Friday?\". No lists, emoji or abbreviations. Say dates and times the way people say them out loud (\"December 19th\", \"Tuesday the 22nd\", \"8:30 in the morning\", \"2 in the afternoon\"), never short month names like \"Dec\", 24-hour times like \"14:00\" or dates written in numbers." },
      checks: { type: "array", description: "One line per duty, in order.", items: { type: "object", properties: {
        text: { type: "string", description: "What you found, for example \"Every job today has a team\" or \"2 jobs tomorrow have no team\"." },
        ok: { type: "boolean", description: "true when it's fine, false when it needs attention." },
        note: { type: "string", description: "Optional details, for example \"Casey Lark 10:00 AM · Dana Reyes 1:00 PM\"." },
      }, required: ["text", "ok"] } },
      details: { type: "string", description: "Your full write-up, attached to your chat post as a PDF (the post itself shows your intro and the list): what you found for each duty in full detail, the way you'd answer if they asked you in the chat (customer names, phones, times, teams, what was said, and what needs doing). Plain text with line breaks; short headings and dashes are fine." },
      fixSteps: { type: "array", items: { type: "string" }, description: "Only when something needs fixing and you can do it with your tools once they OK it: the steps, one short line each. Leave out otherwise." },
      fixQuestion: { type: "string", description: "With fixSteps: one line asking for the OK, for example \"Want me to handle these two? OK to go ahead?\"." },
      cards: { type: "array", items: CARD_PICK_SCHEMA, description: `The customers, cleanings and leads your update is about, from your lookups, shown as cards in the morning meeting while your update plays, so they can be opened right away. One entry per card: one record, or a few that belong together (for example the cleanings without a team). At most ${MAX_CARDS}. Leave out when nothing needs attention.` },
    },
    required: ["status", "title", "intro", "spoken", "checks", "details"],
  },
};

/** The longest full write-up kept (owner-approved 2026-12-20: the morning post in full detail). */
export const MORNING_DETAILS_MAX = 8000;
const clip = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

export type CleanReport = { status: MorningReport["status"]; title: string; intro: string; spoken: string; checks: MorningCheck[]; details: string; fixSteps: string[] | null; fixQuestion: string; cards: CardPick[] };

export function cleanReport(input: Record<string, unknown>): { ok: true; report: CleanReport } | { ok: false; error: string } {
  const status = input.status === "needs_attention" ? "needs_attention" : input.status === "on_track" ? "on_track" : null;
  if (!status) return { ok: false, error: "status must be needs_attention or on_track." };
  const title = clip(input.title, 120);
  const intro = clip(input.intro, 400);
  const spoken = clip(input.spoken, 1500);
  if (!title || !intro || !spoken) return { ok: false, error: "title, intro and spoken are all needed." };
  const checks = (Array.isArray(input.checks) ? input.checks : []).flatMap((raw): MorningCheck[] => {
    const check = raw as Record<string, unknown>;
    const text = clip(check?.text, 300);
    if (!text) return [];
    const note = clip(check?.note, 300);
    return [{ text, ok: check.ok !== false, ...(note ? { note } : {}) }];
  });
  if (!checks.length) return { ok: false, error: "Give one check line per duty." };
  let fixSteps: string[] | null = null;
  if (Array.isArray(input.fixSteps) && input.fixSteps.length) {
    const steps = input.fixSteps.length === 1 ? { ok: true as const, steps: [clip(input.fixSteps[0], 300)].filter(Boolean) } : cleanSteps(input.fixSteps);
    if (!steps.ok) return { ok: false, error: steps.error };
    fixSteps = steps.steps.length ? steps.steps : null;
  }
  return { ok: true, report: { status, title, intro, spoken, checks, details: clip(input.details, MORNING_DETAILS_MAX), fixSteps, fixQuestion: clip(input.fixQuestion, 300) || "OK to go ahead?", cards: cleanCardPicks(input.cards) } };
}

/** The PDF's text: the checks, then the write-up. */
export function writeUpText(report: Pick<MorningReport, "intro" | "checks" | "details">): string {
  const checks = report.checks.map((check) => `- ${check.ok ? "On track" : "Needs attention"}: ${check.text}${check.note ? ` (${check.note})` : ""}`);
  return [report.intro, "", "CHECKS:", ...checks, "", "FULL WRITE-UP:", report.details ?? ""].join("\n");
}

/** The chat post's text (the message body; the board shows the same list from the metadata). */
export function reportBody(report: Pick<MorningReport, "intro" | "checks" | "details">): string {
  const list = `${report.intro}\n\n${report.checks.map((check) => `${check.ok ? "✅" : "⚠️"} ${check.text}${check.note ? ` (${check.note})` : ""}`).join("\n")}`;
  return report.details ? `${list}\n\n${report.details}` : list;
}

/**
 * The teammate's duties in its chat instructions (owner-approved 2026-12-20: "make it so i can ask them about any of their
 * duties at any time and ask for a summary at any time"). Empty for a teammate with no duties, so its instructions don't change.
 */
export function dutiesInstructions(agent: DutyAgent | null | undefined): string {
  if (!agent?.duties.length) return "";
  return [
    "=== YOUR MORNING DUTIES ===",
    `${agent.forPerson} made you responsible for these. You check them every morning at ${MORNING_TIME_LABEL} (New York time) and post your update in this chat:`,
    ...agent.duties.map((duty, index) => `${index + 1}. ${duty.text}`),
    "Anyone can ask you about any of these at any time: check it now with your lookups and answer with the details.",
    "When someone asks for your summary, update or check-in, check every duty now with your lookups (only look things up for this: don't change, book or send anything) and reply with a short summary in the chat (for each duty, what needs attention and how many), with the names, phones, times and teams and what needs doing in a report card table (look_up_data, then show_report) when you have them; a PDF with attach_document only if they ask for one. If something needs fixing and you can do it with your tools, offer the steps with plan_steps for their OK.",
    "Calling, texting, booking and changing cleanings are among your tools here: never say you can't do them. Offer them in your plan and do them once it's OK'd.",
  ].join("\n");
}

/** The duties of the teammate on this chat, or null. */
export async function dutiesFor(db: Db, teammate: Pick<Teammate, "name" | "channel">): Promise<DutyAgent | null> {
  const key = dutyKey(teammate);
  return (await loadDuties(db)).find((agent) => dutyKey(agent) === key) ?? null;
}

/** The request the teammate gets: today's date, its duties and how to answer. */
export function morningRequest(agent: DutyAgent, nowMs: number): string {
  const today = easternDate(nowMs);
  const tomorrow = easternDate(nowMs + 24 * 60 * 60_000);
  return [
    `It's your morning check-in, ${longDay(nowMs)} (today is ${today}, tomorrow is ${tomorrow}, New York time). ${agent.forPerson} asked you to take responsibility for these and check them every morning:`,
    ...agent.duties.map((duty, index) => `${index + 1}. ${duty.text}`),
    "",
    "Check each one now with your lookups. Only look things up: don't change, book or send anything in this check.",
    // AI cost Phase 2 (owner-approved 2026-12-31): the lookups asked for together run together, so the check is usually
    // one step of lookups and then the report.
    "Ask for every lookup you need at once, in one step (they run at the same time); look up more after that only if what came back calls for it.",
    `Then call morning_report once with what you found, with your full write-up in details (every finding with its names, phones, times and teams, and what needs doing). It is posted in your chat for ${agent.forPerson} (the write-up as an attached PDF) and spoken on Home. If something needs fixing and you can fix it with your tools, put the steps in fixSteps: they are shown as your plan and you do them once ${agent.forPerson} OKs it.`,
    // Owner, 2026-12-20: teammates said in the meeting they "don't have the ability to call or text". They do, on their
    // board; only this unattended check is lookups-only. So they offer it, and do it once the person OKs the plan.
    `You can call people, text customers and teams, send card links, change and book cleanings, and handle tasks, notes and reminders: not in this check, but as soon as ${agent.forPerson} OKs your plan. So never say you can't call, text, book or change something. When a duty needs one of those, say what needs doing with the specifics, put it in fixSteps and offer it at the end of spoken.`,
    "Only if a duty needs something none of your tools can look up or do, say so in its check line (ok false) and what you'd need.",
  ].join("\n");
}

/** Each teammate's own ElevenLabs voice (owner, 2026-12-19: "i want each person to have their own voice"): no two share
 * one, each matched to the person in their photo. Maya's is the AI phone calls' English voice; the rest are ElevenLabs'
 * premade voices (every account has them). The same person on two boards (Sofia, Scarlett, ...) keeps one voice. */
/** How fast the teammates talk, in the clips and live in the meeting (owner, 2026-12-20: they were slow at 1.0; ElevenLabs allows 0.7-1.2). */
export const MORNING_VOICE_SPEED = 1.1;

export const AGENT_VOICES: Record<string, string> = {
  Maya: "9FuMHon7Kyk1AGgnR8C2",
  // Women
  Mabel: "XrExE9yKIg1WjnnlVkGX", Vivian: "XB0fDUnXU5powFXDhCwa", Leela: "pFZP5JQG7iQjIQuC4Bku", Scarlett: "cgSgspJ2msm6clMCkdW9",
  Zuri: "Xb7hH8MSUJpSbSDYk0k2", Elena: "FGY2WhTYpPnrIDTdsKH5", Sofia: "EXAVITQu4vr4xnSDxMaL", Amara: "9BWtsMINqrJLrRacOk9x",
  Nia: "SAz9YHcvj6GT2YYXdXww",
  // Men
  Felix: "iP95p4xoKVk53GoZ742B", Bloom: "TX3LPaxmHKxFdv7VOQHJ", Desmond: "JBFqnCBsd6RMkjVDRZzb", Rafael: "cjVigY5qzO86Huf0OWal",
  Marcus: "nPczCjzI2devNBz1zQrb", Diego: "bIHbv24MWmeRgasZH58o", Arjun: "onwK4e9ZLuTAKqWW03F9", Grant: "CwhRBWXzGAHq8TQ4Fs17",
  Kai: "N2lVS1w4EtoT3dr4eOWO",
};
export function voiceFor(name: string): string {
  return AGENT_VOICES[name] ?? AGENT_VOICES.Sofia!;
}

/** The clip's length from its size (ElevenLabs mp3_44100_128 is 128 kbit/s). */
export function mp3Seconds(bytes: number): number {
  return Math.max(1, Math.round((bytes * 8) / 128_000));
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }>;

/** ElevenLabs text to speech, with the voice settings the AI phone calls use. Throws when it can't. */
export async function elevenLabsSpeech(text: string, voiceId: string, options: { apiKey?: string; fetch?: FetchLike } = {}): Promise<Buffer> {
  const apiKey = options.apiKey ?? process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error("ELEVENLABS_API_KEY is not set");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await (options.fetch ?? (fetch as unknown as FetchLike))(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
        body: JSON.stringify({ text, model_id: "eleven_multilingual_v2",
          voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.3, use_speaker_boost: true, speed: MORNING_VOICE_SPEED } }),
        signal: controller.signal,
      });
    if (!response.ok) throw new Error(`ElevenLabs answered ${response.status}: ${(await response.text().catch(() => "")).slice(0, 200)}`);
    const audio = Buffer.from(await response.arrayBuffer());
    if (!audio.byteLength) throw new Error("ElevenLabs sent no audio");
    return audio;
  } finally {
    clearTimeout(timer);
  }
}

export type MorningDeps = MayaPostDeps & {
  /** Makes the write-up's PDF and stores it (./documents); without it, or if it fails, the write-up shows in the post. */
  document?: DocumentStore;
  switchOn(): Promise<boolean>;
  /** Felix on his own (./felixPause; owner, 2026-12-30). Tests pass their own; live reads Settings. */
  felix?(): Promise<import("./felixPause").FelixSwitch>;
  client(): MayaClient | null;
  model: string;
  /** AI cost Phase 3: each job's choice in Settings → AI models (live app). Left out (tests): `model`. */
  models?(key: import("../../shared/aiModels").AiFunctionKey): Promise<import("../../shared/aiModels").AiModelChoice>;
  system(teammate: Teammate): Promise<SystemPrompt>;
  tools(message: ChatRow, teammate: Teammate): Promise<MayaTools>;
  /** The spoken clip, stored: its link and length, or null when there is none (no key, or it failed). */
  speak(text: string, teammate: Teammate, date: string): Promise<{ url: string; seconds: number } | null>;
  nowMs?: () => number;
};

const MORNING_SYSTEM = [
  "=== THE MORNING CHECK-IN ===",
  "This is your morning check-in, not a chat message: nobody is waiting in the chat. Check your duties with your lookups, then call morning_report once. Your chat reply text after that is not posted.",
].join("\n");

/** The check-in instructions, naming the tools the teammate has on its board but not in this check (owner, 2026-12-20:
 * so it offers to call or text instead of saying it can't). */
export function morningSystem(boardActions: string[]): string {
  if (!boardActions.length) return MORNING_SYSTEM;
  return `${MORNING_SYSTEM}\nOn your board you also have these tools for doing things: ${boardActions.join(", ")}. They aren't available in this check (nothing is sent while nobody is watching); you use them once the person OKs your plan, so offer them in fixSteps instead of saying you can't.`;
}

/** One teammate's check: the AI looks things up and sends morning_report; then the clip is made and the update (and any
 * fix plan) is posted in its chat. */
export async function checkOneTeammate(db: Db, agent: DutyAgent, deps: MorningDeps, date: string): Promise<RunResult & { report?: MorningReport }> {
  const now = deps.nowMs ?? Date.now;
  const teammate: Teammate = { name: agent.name, role: agent.role || teammateRole(agent), channel: agent.channel,
    place: agent.place || (agent.channel === MAYA_TEAMMATE.channel ? MAYA_TEAMMATE.place : `the ${BOARD_TEAM_ROSTER[agent.channel]?.label ?? agent.channel} board`) };
  const who = `[${teammate.name} morning]`;
  const client = deps.client();
  if (!client) return { ok: false, reason: "no Claude key is set" };
  const message: ChatRow = { id: 0, channel: teammate.channel, cleanerJobId: null, dmThread: null, authorName: agent.forPerson, authorRole: "office",
    body: "Morning check-in", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(now()) };
  const [system, tools] = await Promise.all([deps.system(teammate), deps.tools(message, teammate)]);
  let report: CleanReport | null = null;
  const definitions = [...tools.definitions.filter((tool) => MORNING_LOOKUPS.includes(tool.name)), MORNING_REPORT_TOOL];
  const boardActions = tools.definitions.map((tool) => tool.name).filter((name) => !MORNING_LOOKUPS.includes(name));
  const { RUN_TOGETHER } = await import("./tools");
  const pick = await chosenModel(deps, "morning");
  const result = await runMayaTurn({
    client, model: pick.model, ...(pick.escalateTo ? { escalateTo: pick.escalateTo, repeatable: (name: string) => RUN_TOGETHER.has(name) } : {}),
    system: withOwnInstructions(system, morningSystem(boardActions)), tools: definitions,
    conversation: [{ role: "user", content: morningRequest(agent, now()) }],
    usageTag: { source: "morning", kind: "update", agent: teammate.name },
    runTool: async (name, input) => {
      if (name === MORNING_REPORT_TOOL.name) {
        const cleaned = cleanReport(input);
        if (!cleaned.ok) return { output: { error: cleaned.error } };
        report = cleaned.report;
        return { output: { sent: true, next: "Done. Reply with just OK." } };
      }
      if (!MORNING_LOOKUPS.includes(name)) return { output: { error: "Only lookups in the morning check." } };
      return await tools.run(name, input);
    },
    // AI cost Phase 2: the lookups asked for together run together, and the check ends once the report is in (its reply
    // text was never posted, so no AI call is made for it).
    together: (name) => RUN_TOGETHER.has(name),
    finishedMessage: (names) => (report && names.includes(MORNING_REPORT_TOOL.name) ? "OK" : null),
  });
  const sent = report as CleanReport | null;
  if (!sent) return { ok: false, reason: result.ok ? "it sent no morning report" : result.reason };
  let audio: { url: string; seconds: number } | null = null;
  // Out loud: their name and job first and their sign-off last (owner-approved 2026-12-20); the written update is unchanged.
  try { audio = await deps.speak(morningSpeech(teammate.name, teammate.role, sent.spoken), teammate, date); } catch (error) {
    console.warn(`${who} no audio clip:`, error instanceof Error ? error.message : error);
  }
  const people = await taggablePeople(db, message);
  const full: MorningReport = { date, name: teammate.name, channel: teammate.channel, role: teammate.role, forPerson: agent.forPerson,
    status: sent.status, title: sent.title, intro: realTags(sent.intro, people), spoken: sent.spoken, checks: sent.checks,
    ...(sent.details ? { details: realTags(sent.details, people) } : {}),
    ...(sent.fixSteps ? { offer: { question: sent.fixQuestion, steps: sent.fixSteps } } : {}),
    ...(sent.cards.length ? { cards: sent.cards } : {}),
    audioUrl: audio?.url ?? null, seconds: audio?.seconds ?? null, at: now(), introduced: true };
  // The write-up as a PDF attached to the post (owner-approved 2026-12-20: "kill these long messages"): the post shows the
  // intro and the list, and the PDF has the detail. The message text keeps the whole write-up, so the teammate still reads it
  // when someone replies in the thread. If the PDF can't be made, the post shows the write-up as before.
  let pdf: StoredDocument | null = null;
  if (full.details && deps.document) {
    try {
      pdf = await deps.document(`${teammate.name} morning report, ${longDay(now())}`, writeUpText(full), `${teammate.name} · ${teammate.role} · ${teammate.place}`);
    } catch (error) {
      console.warn(`${who} write-up PDF not made:`, error instanceof Error ? error.message : error);
    }
  }
  const { details: _shownDetails, ...withoutDetails } = full;
  const shown = pdf ? { ...withoutDetails, detailsPdf: pdf.name } : full;
  const messageId = await postMayaMessage(db, message, reportBody(full), deps, { agentMorning: shown }, teammate, { quote: false, mediaUrl: pdf ? documentsMedia([pdf]) : null });
  if (sent.fixSteps) {
    const older = await activePlanFor(db, { channel: teammate.channel, threadParentId: null }, teammate.name).catch(() => null);
    if (older) await savePlan(db, older.row, { ...older.plan, state: "replaced" }, deps.broadcast).catch(() => undefined);
    const plan = newPlan(realTags(sent.fixQuestion, people), sent.fixSteps, agent.forPerson, messageId || undefined);
    await postMayaMessage(db, message, planBody(plan), deps, { agentPlan: plan }, teammate, { quote: false });
  }
  return { ok: true, messageId, report: full };
}

// ── Maya opens the meeting (owner-approved 2026-12-20: "i need a better meeting intro from maya ... a good natural human
// intro to introduce a morning meeting") ──────────────────────────────────────────────────────────────────────────

export const MEETING_OPENING_TOOL: Anthropic.Tool = {
  name: "meeting_opening",
  description: "Send what you say out loud to open this morning's meeting, once.",
  input_schema: {
    type: "object",
    properties: {
      spoken: { type: "string", description: "2 to 4 short sentences, about 15 seconds out loud, first person, warm and natural." },
    },
    required: ["spoken"],
  },
};

const OPENING_SYSTEM = [
  "You are Maya, the AI teammate who runs customer care at Maids in Black, a home cleaning company. Every morning you open the office's meeting with the AI team; each teammate then gives their recorded update when the person calls on them.",
  "Open it the way a good colleague opens a team meeting: greet the person by first name, set the scene in a sentence (how many updates there are and how the day looks overall), point to the one or two areas that need them most by the teammate's name (not the details: the teammates give those), and hand the meeting over: they can call on whoever they like, or say go and you'll take it in order.",
  "2 to 4 short sentences, about 15 seconds out loud. Plain spoken English: no lists, emoji, abbreviations or headings. Say dates and times the way people say them out loud (\"December 19th\", \"Tuesday the 22nd\", \"8:30 in the morning\", \"2 in the afternoon\"), never short month names like \"Dec\", 24-hour times like \"14:00\" or dates written in numbers. Don't read out anyone's update, don't call on anyone yourself, and don't introduce your job. Sound like a person, not a script, and word it your own way each day.",
  "For tone only (don't copy it): \"Morning, Rohan, thanks for jumping on. We've got six updates today. Mostly a steady one, but Amara and Diego each have a couple of things that need you, so they're probably worth hearing first. Call on whoever you like, or just say go and we'll take it in order.\"",
  "Call meeting_opening once with what you say.",
].join("\n");

/** What Maya is told about this morning's updates. */
export function openingRequest(person: string, reports: ReadonlyArray<Pick<MorningReport, "name" | "role" | "status" | "title">>, missed: readonly string[], nowMs: number): string {
  return [
    `It's ${longDay(nowMs)}. ${person} is opening the morning meeting now. The updates, in the order they show:`,
    ...reports.map((report) => `- ${report.name}${report.role ? ` (${report.role})` : ""}: ${report.status === "needs_attention" ? "needs attention" : "on track"}, "${report.title}"`),
    ...(missed.length ? [`No update today from: ${missed.join(", ")}.`] : []),
  ].join("\n");
}

/** Maya's opening, spoken; null when the AI can't write it (the meeting then starts with the first update, as before). */
export async function writeMeetingOpening(deps: Pick<MorningDeps, "client" | "model" | "models" | "speak" | "nowMs">, person: string,
  reports: MorningReport[], missed: string[], date: string): Promise<MeetingOpening | null> {
  const now = deps.nowMs ?? Date.now;
  const client = deps.client();
  if (!client || !reports.length) return null;
  let spoken = "";
  const result = await runMayaTurn({
    client, model: (await chosenModel(deps, "morning")).model, system: OPENING_SYSTEM, tools: [MEETING_OPENING_TOOL],
    conversation: [{ role: "user", content: openingRequest(person, reports, missed, now()) }],
    usageTag: { source: "morning", kind: "meeting_opening", agent: MAYA_TEAMMATE.name },
    runTool: async (name, input) => {
      if (name !== MEETING_OPENING_TOOL.name) return { output: { error: "Only meeting_opening here." } };
      const text = sayDatesAndTimes(clip(input.spoken, 800));
      if (!text) return { output: { error: "spoken is needed." } };
      spoken = text;
      return { output: { sent: true, next: "Done. Reply with just OK." } };
    },
    // AI cost Phase 2: the opening is in once meeting_opening is saved (the reply text after it was never used).
    finishedMessage: (names) => (spoken && names.includes(MEETING_OPENING_TOOL.name) ? "OK" : null),
    maxSteps: 2,
  });
  if (!spoken) {
    console.warn("[Morning] no meeting opening:", result.ok ? "Maya sent none" : result.reason);
    return null;
  }
  let audio: { url: string; seconds: number } | null = null;
  try { audio = await deps.speak(spoken, MAYA_TEAMMATE, date); } catch (error) {
    console.warn("[Morning] no audio for the meeting opening:", error instanceof Error ? error.message : error);
  }
  return { text: spoken, audioUrl: audio?.url ?? null, seconds: audio?.seconds ?? null, at: now() };
}

export type MorningRunSummary = { checked: number; failed: number };

/** Starts everyone's check (the 7:00 AM job or Refresh): answers as soon as the run is claimed (or why it can't start);
 * `done` ends when every teammate has checked. Never throws. */
export async function startMorningUpdates(db: Db, deps: MorningDeps, trigger: RunState["trigger"]):
  Promise<{ started: false; reason: string } | { started: true; done: Promise<MorningRunSummary> }> {
  const now = deps.nowMs ?? Date.now;
  try {
    if (!await deps.switchOn()) return { started: false, reason: "The AI teammates are switched off in Settings." };
    let agents = await loadDuties(db);
    // Felix on his own off (owner, 2026-12-30, ./felixPause): the 7:00 AM check runs without him; a person's Refresh still asks him.
    if (trigger === "schedule") {
      const { felixSwitch, mayStartAlone } = await import("./felixPause");
      const felix = await (deps.felix ?? felixSwitch)().catch(() => ({ on: false, since: null }));
      const all = agents.length;
      agents = agents.filter((agent) => mayStartAlone(agent.name, felix));
      if (all && !agents.length) return { started: false, reason: "Felix's own work is paused in Settings." };
    }
    if (!agents.length) return { started: false, reason: "No AI teammate has duties yet." };
    const claim = await claimRun(db, trigger, now());
    if (!claim.ok) return { started: false, reason: claim.reason };
    const state = claim.state;
    let saving = Promise.resolve();
    const record = (key: string, result: RunResult) => {
      state.results[key] = result;
      saving = saving.then(() => writeRunState(db, state)).catch(() => undefined);
    };
    const queue = agents.slice();
    const reports = new Map<string, MorningReport>();
    const worker = async () => {
      for (let agent = queue.shift(); agent; agent = queue.shift()) {
        const key = dutyKey(agent);
        try {
          const result = await checkOneTeammate(db, agent, deps, state.date);
          if (result.report) reports.set(key, result.report);
          record(key, { ok: result.ok, ...(result.reason ? { reason: result.reason } : {}), ...(result.messageId ? { messageId: result.messageId } : {}) });
          if (!result.ok) console.warn(`[Morning] ${agent.name} on #${agent.channel} could not check: ${result.reason}`);
        } catch (error) {
          const reason = error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
          console.error(`[Morning] ${agent.name} on #${agent.channel} stopped:`, reason);
          record(key, { ok: false, reason });
        }
      }
    };
    const done = (async (): Promise<MorningRunSummary> => {
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, agents.length) }, worker));
      await saving;
      // Then Maya writes and records her opening for the meeting (never stops the run).
      const ordered = agents.flatMap((agent) => reports.get(dutyKey(agent)) ?? []);
      const missed = agents.filter((agent) => !reports.has(dutyKey(agent))).map((agent) => agent.name);
      state.opening = await writeMeetingOpening(deps, agents[0]?.forPerson || "the office", ordered, missed, state.date).catch((error) => {
        console.warn("[Morning] meeting opening stopped:", error instanceof Error ? error.message : error);
        return null;
      });
      state.finishedAt = now();
      await writeRunState(db, state).catch((error) => console.error("[Morning] last run not saved:", error));
      const results = Object.values(state.results);
      return { checked: results.filter((result) => result.ok).length, failed: results.filter((result) => !result.ok).length };
    })().catch((error) => {
      console.error("[Morning] run stopped:", error instanceof Error ? error.message : error);
      return { checked: 0, failed: agents.length };
    });
    return { started: true, done };
  } catch (error) {
    console.error("[Morning] run could not start:", error instanceof Error ? error.message : error);
    return { started: false, reason: "The check couldn't start." };
  }
}

// ── What Home shows ──────────────────────────────────────────────────────────────────────────────────────────────────

export type HomeAgent = { key: string; name: string; role: string; channel: string; forPerson: string; duties: string[];
  report: MorningReport | null; result: RunResult | null; messageId: number | null };
export type MorningToday = { date: string; time: string; running: boolean; ranAt: number | null; agents: HomeAgent[];
  /** Maya's opening for today's meeting, once today's run has written it. */
  opening: MeetingOpening | null };

export function reportFromMetadata(metadata: string | null | undefined): MorningReport | null {
  try {
    const report = (JSON.parse(metadata || "null") as { agentMorning?: MorningReport } | null)?.agentMorning;
    return report && typeof report.name === "string" && Array.isArray(report.checks) ? report : null;
  } catch { return null; }
}

/** Today's updates (New York day) for everyone with duties, newest per teammate. */
export async function morningToday(db: Db, nowMs: number): Promise<MorningToday> {
  const date = easternDate(nowMs);
  const [agents, stateRaw, rows] = await Promise.all([
    loadDuties(db), readSetting(db, RUN_SETTING),
    db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata }).from(opsChatMessages)
      .where(and(eq(opsChatMessages.authorRole, "agent"), gte(opsChatMessages.createdAt, new Date(easternDayStart(nowMs))), like(opsChatMessages.metadata, '%"agentMorning"%')))
      .orderBy(desc(opsChatMessages.id)).limit(200),
  ]);
  const state = parseRunState(stateRaw);
  const reports = new Map<string, { report: MorningReport; id: number }>();
  for (const row of Array.isArray(rows) ? rows as Array<{ id: number; metadata: string | null }> : []) {
    const report = reportFromMetadata(row.metadata);
    if (!report || report.date !== date) continue;
    const key = dutyKey(report);
    if (!reports.has(key)) reports.set(key, { report, id: row.id });
  }
  const today = state?.date === date ? state : null;
  return {
    date, time: MORNING_TIME_LABEL, running: runIsGoing(state, nowMs), ranAt: today?.finishedAt ?? null, opening: today?.opening ?? null,
    agents: agents.map((agent) => {
      const key = dutyKey(agent);
      const found = reports.get(key);
      return { key, name: agent.name, role: agent.role || teammateRole(agent), channel: agent.channel, forPerson: agent.forPerson,
        duties: agent.duties.map((duty) => duty.text), report: found?.report ?? null, result: today?.results[key] ?? null, messageId: found?.id ?? null };
    }),
  };
}
