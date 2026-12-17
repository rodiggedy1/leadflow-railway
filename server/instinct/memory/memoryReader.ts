/**
 * Instinct Memory — the background reader (owner-approved Step 2, 2026-12-17).
 *
 * Every 5 minutes (internalCron.ts; never when PREVIEW_MODE or CRON_DISABLED is set) and from the Settings "Run now"
 * button. Does nothing unless the owner switched it on. Each run: closes items whose end date passed, finds people with
 * new messages, calls, notes or booking changes, asks the AI what is worth remembering (one call per person per run, at
 * most 40 items per call), checks every proposal (memoryRules.checkProposals) and stores what passes.
 * It never sends, books, changes or charges anything, and stops for the day at the daily AI-call limit.
 */
import { checkProposals, estimateCostUsd, type Proposals } from "./memoryRules";
import { buildExtractionMessage, callMemoryModel, isTimeout, MEMORY_ANSWER_SCHEMA, MEMORY_INSTRUCTIONS, MemoryModelError, type MemoryModelCall, type ModelUsage } from "./memoryExtractor";
import {
  applyUpdates, easternDate, expirePassedRecords, insertRecords, listActiveRecords, readMemorySettings, readProgress, saveProgress, writeMemoryState,
  type DayUsage, type Executor, type LastRun, type MemoryState,
} from "./memoryStore";
import { advance, discoverSubjects, LATE_ARRIVAL_MS, MAX_CANDIDATES, loadSubjectItems, nextChunk, type ReadPoint } from "./memorySources";

export const MAX_SUBJECTS_PER_RUN = 25;
/** People looked at per run (most need no AI call because nothing new was said). */
export const MAX_EXAMINED_PER_RUN = 150;
/** A run stops starting new AI calls after this long, so runs never pile up (they start every 5 minutes). */
export const RUN_TIME_BUDGET_MS = 3 * 60 * 1000;
/** After this many failed calls in a row for the same messages, those messages are skipped. */
export const MAX_ATTEMPTS = 3;

export interface ReaderDeps { callModel?: MemoryModelCall; now?: () => number; force?: boolean }
export interface RunResult extends LastRun { skipped: string | null }

let running = false;
let runStartedAtMs: number | null = null;
export const isMemoryReaderRunning = () => running;
/** When the current run started (for the elapsed time in Settings); null when no run is going. */
export const memoryReaderStartedAtMs = () => running ? runStartedAtMs : null;

const emptyDay = (): DayUsage => ({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, stored: 0, failed: 0, timedOut: 0 });

export async function runMemoryReader(db: Executor, deps: ReaderDeps = {}): Promise<RunResult> {
  const clock = deps.now ?? Date.now;
  const startMs = clock();
  const blank: RunResult = { atMs: startMs, subjects: 0, calls: 0, stored: 0, updated: 0, rejected: 0, expired: 0, failed: 0, timedOut: 0, note: null, skipped: null };
  if (running) return { ...blank, skipped: "already running" };
  running = true;
  runStartedAtMs = startMs;
  try {
    const settings = await readMemorySettings(db);
    if (!settings.enabled && !deps.force) return { ...blank, skipped: "switched off" };
    if (settings.state.startedAtMs === null || settings.state.startFromMs === null) return { ...blank, skipped: "not started (switch it on in Settings)" };
    const startFromMs: number = settings.state.startFromMs;
    const callModel = deps.callModel ?? callMemoryModel;
    const state: MemoryState = { ...settings.state, usage: { ...settings.state.usage } };
    const today = easternDate(startMs);
    const day: DayUsage = { ...emptyDay(), ...(state.usage[today] ?? {}) };
    day.timedOut = day.timedOut ?? 0;
    const result: RunResult = { ...blank };

    result.expired = await expirePassedRecords(db, startMs);
    const sweepFrom: number = state.sweepFromMs ?? startFromMs;
    const candidates = await discoverSubjects(db, sweepFrom - LATE_ARRIVAL_MS);
    const progress = await readProgress(db, candidates.map(c => c.subjectKey));

    // The sweep point moves forward only past people who are fully read, in order.
    let sweepTo = sweepFrom;
    let contiguous = true;
    let stoppedEarly = false;
    let examined = 0;
    for (const candidate of candidates) {
      if (examined++ >= MAX_EXAMINED_PER_RUN || result.subjects >= MAX_SUBJECTS_PER_RUN || clock() - startMs > RUN_TIME_BUDGET_MS) { stoppedEarly = true; break; }
      if (day.calls >= settings.dailyLimit) { stoppedEarly = true; result.note = `Daily limit of ${settings.dailyLimit} AI calls reached; continues tomorrow.`; break; }
      const known = progress.get(candidate.subjectKey);
      const point: ReadPoint = known ? { upToMs: known.textsUpToMs, seenRefs: known.seenRefs } : { upToMs: startFromMs, seenRefs: {} };
      const items = await loadSubjectItems(db, candidate.subjectKey, point.upToMs - LATE_ARRIVAL_MS);
      const chunk = nextChunk(items, point);
      if (!chunk) {
        if (contiguous) sweepTo = Math.max(sweepTo, candidate.lastMs);
        continue;
      }
      result.subjects += 1;
      const attempts = known?.attempts ?? 0;
      if (attempts >= MAX_ATTEMPTS) {
        // These messages failed three times: skip them so one bad message never blocks the person for good.
        await saveProgress(db, { subjectKey: candidate.subjectKey, subjectKind: items.subject.kind, ...toProgress(advance(point, chunk.fresh)), attempts: 0,
          lastError: `skipped ${chunk.fresh.length} item(s) after ${MAX_ATTEMPTS} failed tries` }, clock());
        result.failed += 1;
        if (chunk.hasMore) contiguous = false; else if (contiguous) sweepTo = Math.max(sweepTo, candidate.lastMs);
        continue;
      }

      const active = await listActiveRecords(db, candidate.subjectKey);
      const { text, newItems, laterItems } = buildExtractionMessage({ subject: items.subject, nowMs: clock(), active, context: chunk.context, fresh: chunk.fresh, later: chunk.later });
      let proposals: Proposals | null = null;
      let usage: ModelUsage | null = null;
      let model = settings.model;
      let error: string | null = null;
      let timedOut = false;
      try {
        const answer = await callModel({ model: settings.model, system: MEMORY_INSTRUCTIONS, message: text, schema: MEMORY_ANSWER_SCHEMA });
        proposals = answer.proposals; usage = answer.usage; model = answer.model || settings.model;
      } catch (e) {
        error = e instanceof MemoryModelError ? `${e.code}${e.message && e.message !== e.code ? `: ${e.message}` : ""}` : "unexpected error";
        timedOut = isTimeout(e);
        usage = (e as any)?.usage ?? null;
      }
      day.calls += 1; result.calls += 1;
      if (usage) {
        day.inputTokens += usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
        day.outputTokens += usage.outputTokens;
        day.costUsd = Math.round((day.costUsd + estimateCostUsd(model, usage)) * 1e6) / 1e6;
      }
      if (!proposals) {
        day.failed += 1; result.failed += 1; contiguous = false;
        // Timed-out calls are counted on their own; the same messages are read again next run (never treated as "nothing to store").
        if (timedOut) { day.timedOut = (day.timedOut ?? 0) + 1; result.timedOut = (result.timedOut ?? 0) + 1; }
        await saveProgress(db, { subjectKey: candidate.subjectKey, subjectKind: items.subject.kind, ...toProgress(point), attempts: attempts + 1, lastError: error }, clock());
        if (error?.startsWith("MISSING_API_KEY")) { result.note = "No AI key on this server; nothing was read."; break; }
        continue;
      }
      const checked = checkProposals({ subject: items.subject, proposals, newItems, laterItems, active, nowMs: clock() });
      const stored = await insertRecords(db, checked.records, clock());
      const updated = await applyUpdates(db, candidate.subjectKey, checked.updates, clock());
      await saveProgress(db, { subjectKey: candidate.subjectKey, subjectKind: items.subject.kind, ...toProgress(advance(point, chunk.fresh)), attempts: 0, lastError: null }, clock());
      day.stored += stored; result.stored += stored; result.updated += updated; result.rejected += checked.rejected.length;
      if (checked.rejected.length) {
        try { console.info(`[instinct-memory] refused ${checked.rejected.length}: ${JSON.stringify(checked.rejected.map(r => r.reason))}`); } catch { /* never matters */ }
      }
      if (chunk.hasMore) contiguous = false;
      else if (contiguous) sweepTo = Math.max(sweepTo, candidate.lastMs);
    }
    if (contiguous && !stoppedEarly && candidates.length < MAX_CANDIDATES) sweepTo = Math.max(sweepTo, startMs);

    state.sweepFromMs = sweepTo;
    state.usage[today] = day;
    state.lastRun = { atMs: startMs, subjects: result.subjects, calls: result.calls, stored: result.stored, updated: result.updated, rejected: result.rejected,
      expired: result.expired, failed: result.failed, timedOut: result.timedOut ?? 0, note: result.note };
    // Re-read so a catch-up or switch-off pressed during the run is not overwritten (only the reader's own fields change).
    const latest = await readMemorySettings(db);
    const merged: MemoryState = { ...latest.state, usage: { ...latest.state.usage, [today]: day }, lastRun: state.lastRun,
      sweepFromMs: latest.state.sweepFromMs !== null && latest.state.sweepFromMs < sweepFrom ? latest.state.sweepFromMs : sweepTo };
    await writeMemoryState(db, merged);
    try { console.info(`[instinct-memory] run ${JSON.stringify(state.lastRun)}`); } catch { /* never matters */ }
    return result;
  } finally {
    running = false;
    runStartedAtMs = null;
  }
}

function toProgress(point: ReadPoint) { return { textsUpToMs: point.upToMs, seenRefs: point.seenRefs }; }
