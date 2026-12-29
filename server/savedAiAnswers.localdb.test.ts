// Saved AI answers (owner-approved 2026-12-29) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a local
// throwaway database (mysql://root@127.0.0.1:<port>/<db>). The table comes from its migration file; the AI is scripted.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mysql from "mysql2/promise";
import { runManagedMigrations } from "./migrations/managedRunner";
import { clearSavedAiAnswersMemory, poolStore, questionHash, savedAiAnswer, setSavedAiAnswersStoreForTests } from "./savedAiAnswers";

const url = process.env.AGENT_PLANS_TEST_DB;
const run = url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url) ? describe : describe.skip;

run("ai_saved_answers on a local database", () => {
  const SCRATCH = "ai_saved_answers_check";
  const ID = "0113_create_ai_saved_answers";
  let admin: mysql.Connection;
  let scratch: mysql.Pool;
  let directory: string;
  const migrate = () => runManagedMigrations({ db: { query: (sql, params) => scratch.query(sql, params as any[]) }, migrationsDirectory: directory,
    logger: { info: () => undefined, error: () => undefined } });

  beforeAll(async () => {
    admin = await mysql.createConnection({ uri: url! });
    await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH}\``);
    await admin.query(`CREATE DATABASE \`${SCRATCH}\``);
    scratch = mysql.createPool({ uri: url!.replace(/\/[^/?]+(\?|$)/, `/${SCRATCH}$1`), connectionLimit: 1 });
    const source = path.resolve(import.meta.dirname, "versioned-migrations");
    directory = await mkdtemp(path.join(os.tmpdir(), "ai-saved-answers-"));
    const manifest = JSON.parse(await readFile(path.join(source, "manifest.json"), "utf8"));
    manifest.migrations = manifest.migrations.filter((entry: { id: string }) => entry.id === ID);
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
    for (const file of [`${ID}.sql`, `${ID}.postconditions.json`]) await writeFile(path.join(directory, file), await readFile(path.join(source, file)));
  });
  afterAll(async () => {
    setSavedAiAnswersStoreForTests(null);
    await scratch?.end();
    if (admin) { await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH}\``); await admin.end(); }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("the release step creates the table once and skips it on every later deploy", async () => {
    expect(await migrate()).toEqual([{ id: ID, outcome: "applied" }]);
    expect(await migrate()).toEqual([{ id: ID, outcome: "skipped" }]);
  });

  it("keeps a whole answer (accents, emoji, long) across a restart, and the first of two saves", async () => {
    setSavedAiAnswersStoreForTests(poolStore(scratch));
    const long = `Señora 🧹 "llave" ${"ñ".repeat(120_000)}`;
    const ask = vi.fn(async () => long);
    const question = { kind: "job_notes_translation" as const, question: "invented notes", ask };
    expect(await savedAiAnswer(question)).toBe(long);
    clearSavedAiAnswersMemory();
    expect(await savedAiAnswer(question)).toBe(long);
    expect(ask).toHaveBeenCalledTimes(1);
    await poolStore(scratch).write("job_notes_translation", questionHash("invented notes"), "second server");
    clearSavedAiAnswersMemory();
    expect(await savedAiAnswer(question)).toBe(long);
    // "" (already English) is an answer too.
    expect(await savedAiAnswer({ kind: "text_translation", question: "hello", ask: async () => "" })).toBe("");
    clearSavedAiAnswersMemory();
    expect(await savedAiAnswer({ kind: "text_translation", question: "hello", ask: async () => { throw new Error("must not ask"); } })).toBe("");
  });

  it("reads one row by its key", async () => {
    const [plan] = await scratch.query("EXPLAIN SELECT answer FROM ai_saved_answers WHERE kind = 'text_translation' AND questionHash = 'x' LIMIT 1") as any;
    expect(JSON.stringify(plan)).toContain("Point_Get");
  });

  it("with the table dropped (database rollback) everything still works", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await scratch.query((await readFile(path.resolve(import.meta.dirname, "../docs/claude/rollback/ai-saved-answers.sql"), "utf8")).replace(/^--.*$/gm, ""));
    clearSavedAiAnswersMemory();
    expect(await savedAiAnswer({ kind: "text_translation", question: "hola", ask: async () => "hello" })).toBe("hello");
  });
});
