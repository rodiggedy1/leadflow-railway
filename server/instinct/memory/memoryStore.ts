/**
 * Instinct Memory — settings and the two memory tables (owner-approved Step 2, 2026-12-17; tables from migrations 0088
 * and 0089, used with plain SQL like lead_followup_texts). Nothing here sends, books or charges anything.
 */
import { sql } from "drizzle-orm";
import {
  dueToExpire, MEMORY_MODELS, readDetails, staffChange, type ActiveRecord, type OwedBy, type CheckedUpdate, type MemoryScope, type MemoryStatus, type MemoryType,
  type NewRecord, type SubjectKind,
} from "./memoryRules";
import { DEFAULT_MEMORY_MODEL } from "./memoryExtractor";

export interface Executor { execute(query: any): Promise<any> }

export const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
export const num = (value: unknown): number | null => value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const affected = (result: any): number => Number((Array.isArray(result) ? result[0]?.affectedRows : result?.affectedRows) ?? 0);

// ─── Settings ────────────────────────────────────────────────────────────────────

export const MEMORY_ENABLED_SETTING = "instinctMemoryEnabled";
export const MEMORY_DAILY_LIMIT_SETTING = "instinctMemoryDailyLimit";
export const MEMORY_MODEL_SETTING = "instinctMemoryModel";
export const MEMORY_STATE_SETTING = "instinctMemoryState";
export const DEFAULT_DAILY_LIMIT = 1000;
export const MAX_DAILY_LIMIT = 20_000;

/** timedOut: AI calls that hit the two-minute limit (also counted in failed; those messages are read again next run). */
export interface DayUsage { calls: number; inputTokens: number; outputTokens: number; costUsd: number; stored: number; failed: number; timedOut?: number }
export interface LastRun { atMs: number; subjects: number; calls: number; stored: number; updated: number; rejected: number; expired: number; failed: number; timedOut?: number; note: string | null }
export interface MemoryState {
  /** When the reader was first switched on. */
  startedAtMs: number | null;
  /** People seen for the first time are read from this time on (moved earlier by the one-time catch-up). */
  startFromMs: number | null;
  /** Activity after this time has been looked at; the next run looks from here (minus a short overlap). */
  sweepFromMs: number | null;
  /** Usage per New York date, newest 14 days kept. */
  usage: Record<string, DayUsage>;
  lastRun: LastRun | null;
  catchUp: { atMs: number; days: number; by: string } | null;
}
export interface MemorySettings { enabled: boolean; dailyLimit: number; model: string; state: MemoryState }

export const emptyState = (): MemoryState => ({ startedAtMs: null, startFromMs: null, sweepFromMs: null, usage: {}, lastRun: null, catchUp: null });

export function parseState(raw: unknown): MemoryState {
  let value: any = null;
  try { value = typeof raw === "string" && raw.trim() ? JSON.parse(raw) : null; } catch { value = null; }
  const base = emptyState();
  if (!value || typeof value !== "object") return base;
  return {
    startedAtMs: num(value.startedAtMs), startFromMs: num(value.startFromMs), sweepFromMs: num(value.sweepFromMs),
    usage: value.usage && typeof value.usage === "object" ? value.usage : {},
    lastRun: value.lastRun && typeof value.lastRun === "object" ? value.lastRun : null,
    catchUp: value.catchUp && typeof value.catchUp === "object" ? value.catchUp : null,
  };
}
export function parseDailyLimit(raw: unknown): number {
  const value = num(raw);
  return value === null ? DEFAULT_DAILY_LIMIT : Math.max(0, Math.min(MAX_DAILY_LIMIT, Math.round(value)));
}
export const parseModel = (raw: unknown): string => typeof raw === "string" && (MEMORY_MODELS as string[]).includes(raw) ? raw : DEFAULT_MEMORY_MODEL;

/** The New York calendar date, YYYY-MM-DD. */
export const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

export async function readMemorySettings(db: Executor): Promise<MemorySettings> {
  const rows = rowsOf(await db.execute(sql`SELECT \`key\`, value FROM app_settings
    WHERE \`key\` IN (${MEMORY_ENABLED_SETTING}, ${MEMORY_DAILY_LIMIT_SETTING}, ${MEMORY_MODEL_SETTING}, ${MEMORY_STATE_SETTING})`));
  const value = (key: string) => rows.find(row => row.key === key)?.value ?? null;
  return {
    enabled: value(MEMORY_ENABLED_SETTING) === "true",
    dailyLimit: parseDailyLimit(value(MEMORY_DAILY_LIMIT_SETTING)),
    model: parseModel(value(MEMORY_MODEL_SETTING)),
    state: parseState(value(MEMORY_STATE_SETTING)),
  };
}

async function writeSetting(db: Executor, key: string, value: string, label: string): Promise<void> {
  await db.execute(sql`INSERT INTO app_settings (\`key\`, value, label, description, fieldType)
    VALUES (${key}, ${value}, ${label}, ${"Instinct memory reader (Settings → General)."}, ${"text"})
    ON DUPLICATE KEY UPDATE value = VALUES(value)`);
}

export async function writeMemoryState(db: Executor, state: MemoryState): Promise<void> {
  const days = Object.keys(state.usage).sort().slice(-14);
  const trimmed: MemoryState = { ...state, usage: Object.fromEntries(days.map(day => [day, state.usage[day]])) };
  await writeSetting(db, MEMORY_STATE_SETTING, JSON.stringify(trimmed), "Instinct memory: progress (automatic)");
}

/**
 * Saves the switch, the daily limit and the model. The first time it is switched on, reading starts from that moment
 * (nothing older is read unless the one-time catch-up is used). Switching it off and on again resumes where it stopped.
 */
export async function saveMemorySettings(db: Executor, input: { enabled: boolean; dailyLimit: number; model: string }, now = Date.now()): Promise<MemorySettings> {
  const current = await readMemorySettings(db);
  if (input.enabled && current.state.startedAtMs === null) {
    await writeMemoryState(db, { ...current.state, startedAtMs: now, startFromMs: now, sweepFromMs: now });
  }
  await writeSetting(db, MEMORY_ENABLED_SETTING, input.enabled ? "true" : "false", "Instinct memory: reader on");
  await writeSetting(db, MEMORY_DAILY_LIMIT_SETTING, String(parseDailyLimit(input.dailyLimit)), "Instinct memory: AI calls per day");
  await writeSetting(db, MEMORY_MODEL_SETTING, parseModel(input.model), "Instinct memory: AI model");
  return readMemorySettings(db);
}

/** One-time catch-up: people not read yet are read from N days back instead of from the switch-on time. */
export async function startCatchUp(db: Executor, days: number, by: string, now = Date.now()): Promise<MemoryState> {
  const settings = await readMemorySettings(db);
  if (settings.state.startedAtMs === null) throw new Error("Switch the memory reader on first.");
  const safeDays = Math.max(1, Math.min(90, Math.round(days)));
  const from = now - safeDays * 86_400_000;
  const state: MemoryState = {
    ...settings.state,
    startFromMs: Math.min(settings.state.startFromMs ?? now, from),
    sweepFromMs: Math.min(settings.state.sweepFromMs ?? now, from),
    catchUp: { atMs: now, days: safeDays, by: by.slice(0, 128) },
  };
  await writeMemoryState(db, state);
  return state;
}

// ─── Progress per person ─────────────────────────────────────────────────────────

export interface Progress { subjectKey: string; subjectKind: SubjectKind; textsUpToMs: number; seenRefs: Record<string, number>; attempts: number; lastError: string | null }

export async function readProgress(db: Executor, subjectKeys: string[]): Promise<Map<string, Progress>> {
  const map = new Map<string, Progress>();
  if (!subjectKeys.length) return map;
  const rows = rowsOf(await db.execute(sql`SELECT subjectKey, subjectKind, textsUpToMs, seenRefs, attempts, lastError FROM instinct_memory_progress
    WHERE subjectKey IN (${sql.join(subjectKeys.map(key => sql`${key}`), sql`, `)})`));
  for (const row of rows) {
    let seen: Record<string, number> = {};
    try { const parsed = row.seenRefs ? JSON.parse(String(row.seenRefs)) : {}; if (parsed && typeof parsed === "object") seen = parsed; } catch { seen = {}; }
    map.set(String(row.subjectKey), { subjectKey: String(row.subjectKey), subjectKind: row.subjectKind === "cleaner" ? "cleaner" : "customer",
      textsUpToMs: num(row.textsUpToMs) ?? 0, seenRefs: seen, attempts: num(row.attempts) ?? 0, lastError: row.lastError ?? null });
  }
  return map;
}

/** Saved after each AI call. Calls, notes and changes already read are kept for 30 days (texts use the time mark). */
export async function saveProgress(db: Executor, progress: Progress, now = Date.now()): Promise<void> {
  const cutoff = now - 30 * 86_400_000;
  const seen = Object.fromEntries(Object.entries(progress.seenRefs).filter(([, at]) => at >= cutoff));
  await db.execute(sql`INSERT INTO instinct_memory_progress (subjectKey, subjectKind, textsUpToMs, seenRefs, attempts, lastError, lastRunAtMs, createdAtMs, updatedAtMs)
    VALUES (${progress.subjectKey}, ${progress.subjectKind}, ${Math.max(0, Math.round(progress.textsUpToMs))}, ${JSON.stringify(seen)}, ${progress.attempts},
      ${progress.lastError ? progress.lastError.slice(0, 255) : null}, ${now}, ${now}, ${now})
    ON DUPLICATE KEY UPDATE subjectKind = VALUES(subjectKind), textsUpToMs = VALUES(textsUpToMs), seenRefs = VALUES(seenRefs), attempts = VALUES(attempts),
      lastError = VALUES(lastError), lastRunAtMs = VALUES(lastRunAtMs), updatedAtMs = VALUES(updatedAtMs)`);
}

// ─── Memory items ────────────────────────────────────────────────────────────────

export async function listActiveRecords(db: Executor, subjectKey: string): Promise<ActiveRecord[]> {
  const rows = rowsOf(await db.execute(sql`SELECT id, memoryType, scopeKind, statement, evidenceQuote, visitDate, dueAtMs, validUntilMs, status
    FROM instinct_memory_records WHERE subjectKey = ${subjectKey} AND status = 'active' ORDER BY saidAtMs DESC, id DESC LIMIT 80`));
  return rows.map(row => ({ id: Number(row.id), memoryType: row.memoryType as MemoryType, scopeKind: row.scopeKind as MemoryScope, statement: String(row.statement),
    evidenceQuote: String(row.evidenceQuote), visitDate: row.visitDate ?? null, dueAtMs: num(row.dueAtMs), validUntilMs: num(row.validUntilMs), status: "active" as MemoryStatus }));
}

/** Stores checked items. The same item read twice (same person, message, type and wording) is stored once. */
export async function insertRecords(db: Executor, records: NewRecord[], now = Date.now()): Promise<number> {
  let stored = 0;
  for (const r of records) {
    const result = await db.execute(sql`INSERT IGNORE INTO instinct_memory_records (recordKey, subjectKind, subjectKey, scopeKind, bookingId, visitDate, addressText,
        memoryType, statement, details, evidenceQuote, sourceKind, sourceRef, saidBy, saidByName, saidAtMs, authority, status, statusReason, statusEvidence, statusChangedAtMs,
        statusChangedBy, supersedesId, dueAtMs, validUntilMs, confidence, extractorVersion, createdAtMs, updatedAtMs)
      VALUES (${r.recordKey}, ${r.subjectKind}, ${r.subjectKey}, ${r.scopeKind}, ${r.bookingId}, ${r.visitDate}, ${r.addressText}, ${r.memoryType}, ${r.statement},
        ${r.details}, ${r.evidenceQuote}, ${r.sourceKind}, ${r.sourceRef}, ${r.saidBy}, ${r.saidByName}, ${Math.round(r.saidAtMs)}, ${r.authority}, ${r.status},
        ${r.statusReason}, ${r.statusEvidence ?? null}, ${r.status === "active" ? null : now}, ${r.status === "active" ? null : "memory reader"}, ${r.supersedesId}, ${r.dueAtMs === null ? null : Math.round(r.dueAtMs)},
        ${r.validUntilMs === null ? null : Math.round(r.validUntilMs)}, ${r.confidence}, ${r.extractorVersion}, ${now}, ${now})`);
    stored += affected(result) > 0 ? 1 : 0;
  }
  return stored;
}

/** Applies the AI's checked updates. Only items still open for this person change; anything else is left alone. */
export async function applyUpdates(db: Executor, subjectKey: string, updates: CheckedUpdate[], now = Date.now()): Promise<number> {
  let changed = 0;
  for (const u of updates) {
    const result = await db.execute(sql`UPDATE instinct_memory_records SET status = ${u.status}, statusReason = ${u.reason}, statusEvidence = ${u.evidence},
        statusChangedAtMs = ${now}, statusChangedBy = ${"memory reader"}, updatedAtMs = ${now}
      WHERE id = ${u.recordId} AND subjectKey = ${subjectKey} AND status = 'active'`);
    changed += affected(result) > 0 ? 1 : 0;
  }
  return changed;
}

/** Items whose end date has passed are closed as expired (no AI involved). Promises never expire by themselves. */
export async function expirePassedRecords(db: Executor, now = Date.now()): Promise<number> {
  const result = await db.execute(sql`UPDATE instinct_memory_records SET status = 'expired', statusReason = ${"end date passed"}, statusChangedAtMs = ${now},
      statusChangedBy = ${"memory reader"}, updatedAtMs = ${now}
    WHERE status = 'active' AND validUntilMs IS NOT NULL AND validUntilMs < ${now} AND memoryType NOT IN ('commitment', 'obligation')`);
  return affected(result);
}

export interface MemoryRecordView {
  id: number; subjectKind: SubjectKind; subjectKey: string; memoryType: MemoryType; scopeKind: MemoryScope; visitDate: string | null; addressText: string | null;
  statement: string; aboutOther: string | null; temporary: boolean; owedBy: OwedBy | null; evidenceQuote: string; sourceKind: string; saidBy: string;
  saidByName: string | null; saidAtMs: number; status: MemoryStatus; statusReason: string | null; statusEvidence: string | null; statusChangedAtMs: number | null; statusChangedBy: string | null; dueAtMs: number | null;
  validUntilMs: number | null; confidence: number | null; supersedesId: number | null;
}

function recordView(row: any): MemoryRecordView {
  const { aboutOther, temporary, owedBy } = readDetails(row.details);
  return {
    id: Number(row.id), subjectKind: row.subjectKind, subjectKey: String(row.subjectKey), memoryType: row.memoryType, scopeKind: row.scopeKind,
    visitDate: row.visitDate ?? null, addressText: row.addressText ?? null, statement: String(row.statement), aboutOther, temporary, owedBy, evidenceQuote: String(row.evidenceQuote),
    sourceKind: String(row.sourceKind), saidBy: String(row.saidBy), saidByName: row.saidByName ?? null, saidAtMs: num(row.saidAtMs) ?? 0, status: row.status,
    statusReason: row.statusReason ?? null, statusEvidence: row.statusEvidence ?? null, statusChangedAtMs: num(row.statusChangedAtMs), statusChangedBy: row.statusChangedBy ?? null, dueAtMs: num(row.dueAtMs),
    validUntilMs: num(row.validUntilMs), confidence: num(row.confidence), supersedesId: num(row.supersedesId),
  };
}

/** What the panel shows: open items first, then the most recent closed ones. */
export async function listRecordsForSubject(db: Executor, subjectKey: string, closedLimit = 30): Promise<{ open: MemoryRecordView[]; closed: MemoryRecordView[] }> {
  const open = rowsOf(await db.execute(sql`SELECT * FROM instinct_memory_records WHERE subjectKey = ${subjectKey} AND status = 'active'
    ORDER BY saidAtMs DESC, id DESC LIMIT 200`)).map(recordView);
  const closed = rowsOf(await db.execute(sql`SELECT * FROM instinct_memory_records WHERE subjectKey = ${subjectKey} AND status <> 'active'
    ORDER BY COALESCE(statusChangedAtMs, updatedAtMs) DESC, id DESC LIMIT ${Math.max(1, Math.min(200, closedLimit))}`)).map(recordView);
  return { open, closed };
}

/** Staff Done / Wrong buttons. Records who pressed it. */
export async function staffSetRecordStatus(db: Executor, input: { id: number; action: "done" | "wrong"; by: string }, now = Date.now()): Promise<MemoryRecordView> {
  const row = rowsOf(await db.execute(sql`SELECT * FROM instinct_memory_records WHERE id = ${input.id} LIMIT 1`))[0];
  if (!row) throw new Error("This memory item no longer exists.");
  const change = staffChange(input.action, { status: String(row.status), memoryType: String(row.memoryType) });
  if ("error" in change) throw new Error(change.error);
  await db.execute(sql`UPDATE instinct_memory_records SET status = ${change.status}, statusReason = ${change.reason}, statusEvidence = NULL,
      statusChangedAtMs = ${now}, statusChangedBy = ${input.by.slice(0, 128) || "staff"}, updatedAtMs = ${now}
    WHERE id = ${input.id} AND status = ${String(row.status)}`);
  return recordView(rowsOf(await db.execute(sql`SELECT * FROM instinct_memory_records WHERE id = ${input.id} LIMIT 1`))[0]);
}

export { dueToExpire };
