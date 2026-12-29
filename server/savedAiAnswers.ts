/**
 * Saved AI answers (owner-approved 2026-12-29: "We should never pay twice to generate the same unchanged content" and
 * "the new database table for persistent translations and schedule call summaries").
 *
 * The AI's finished answer is saved under a fingerprint of the exact question (instructions and text together). The same
 * question later, also after a restart or for another person, gets the saved answer. Any change to the text or to the
 * instructions is a new question and is asked again. Nothing is ever deleted or shortened.
 *
 * Never in the way: when the table cannot be read or written, the AI is asked exactly as before. A failed or unusable
 * answer is never saved. Rollback: revert the commit; the table can stay (docs/claude/rollback/ai-saved-answers.sql).
 */
import { createHash } from "node:crypto";
import type { Pool } from "mysql2/promise";

export type SavedAiAnswerKind = "text_translation" | "checklist_translation" | "job_notes_translation" | "schedule_call_summary";

/** Answers also kept in memory, so an open page does not read the table each time. The table keeps all of them. */
export const MEMORY_ANSWERS = 2000;
const memory = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

/** The question's fingerprint (SHA-256). The question itself is not stored. */
export function questionHash(question: string): string {
  return createHash("sha256").update(question, "utf8").digest("hex");
}

type Store = {
  read(kind: SavedAiAnswerKind, hash: string): Promise<string | null>;
  write(kind: SavedAiAnswerKind, hash: string, answer: string): Promise<void>;
};

export function poolStore(pool: Pool): Store {
  return {
    async read(kind, hash) {
      const [rows] = await pool.execute("SELECT answer FROM `ai_saved_answers` WHERE kind = ? AND questionHash = ? LIMIT 1", [kind, hash]) as unknown as [Array<{ answer: unknown }>];
      return typeof rows[0]?.answer === "string" ? rows[0].answer : null;
    },
    async write(kind, hash, answer) {
      // The first saved answer stays when two servers ask the same question at once.
      await pool.execute("INSERT IGNORE INTO `ai_saved_answers` (kind, questionHash, answer, createdAtMs) VALUES (?, ?, ?, ?)", [kind, hash, answer, Date.now()]);
    },
  };
}

/** The app's own database connection (unchanged; never opened here). No connection means nothing is saved. */
const appStore = async (): Promise<Store | null> => {
  const { getPool } = await import("./db");
  const pool = getPool();
  return pool ? poolStore(pool) : null;
};
let store: () => Promise<Store | null> = appStore;

/** Tests only: use another store (null = the app's own), and forget what is in memory. */
export function setSavedAiAnswersStoreForTests(next: Store | null): void {
  store = next ? async () => next : appStore;
  clearSavedAiAnswersMemory();
}
/** Tests only: what a restart does. */
export function clearSavedAiAnswersMemory(): void {
  memory.clear();
  inFlight.clear();
  lastWarnMs = 0;
}

/** A missing table or a database problem logs at most one line per 10 minutes. */
const WARN_EVERY_MS = 10 * 60_000;
let lastWarnMs = 0;
function warn(what: string, error: unknown): void {
  if (Date.now() - lastWarnMs < WARN_EVERY_MS) return;
  lastWarnMs = Date.now();
  // The database's error code only: its message can quote the saved text.
  const code = (error as { code?: unknown } | null)?.code;
  console.warn(`[saved-ai-answers] ${what}: ${typeof code === "string" ? code : "unknown error"}`);
}

function remember(key: string, answer: string): void {
  memory.delete(key);
  memory.set(key, answer);
  if (memory.size > MEMORY_ANSWERS) memory.delete(memory.keys().next().value as string);
}

/**
 * The saved answer to this exact question, or a new one from `ask`, saved for next time.
 * - `question` is everything the AI is given (instructions and text).
 * - `ask` returns the answer, or null when there is none worth keeping. When it throws, the error reaches the caller as before.
 * - The same question asked twice at the same moment is asked once.
 */
export async function savedAiAnswer(input: { kind: SavedAiAnswerKind; question: string; ask: () => Promise<string | null> }): Promise<string | null> {
  const hash = questionHash(input.question);
  const key = `${input.kind}:${hash}`;
  const known = memory.get(key);
  if (known !== undefined) {
    remember(key, known);
    return known;
  }
  const pending = inFlight.get(key);
  if (pending) return pending;
  const work = (async () => {
    let table: Store | null = null;
    try {
      table = await store();
      const saved = table ? await table.read(input.kind, hash) : null;
      if (saved !== null) {
        remember(key, saved);
        return saved;
      }
    } catch (error) {
      warn("not read", error);
    }
    const answer = await input.ask();
    if (answer === null) return null;
    remember(key, answer);
    if (table) await table.write(input.kind, hash, answer).catch((error) => warn("not saved", error));
    return answer;
  })();
  inFlight.set(key, work);
  try {
    return await work;
  } finally {
    if (inFlight.get(key) === work) inFlight.delete(key);
  }
}
