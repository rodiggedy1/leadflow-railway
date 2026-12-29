// Saved AI answers (owner-approved 2026-12-29): the same unchanged translation or call summary is paid for once, also after
// a restart. Offline: the table is a stand-in and the AI is scripted.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("./instinct/claudeAgentClient", () => ({ runInitialLeadDraftOn: create }));

import { checkReadOnlySql } from "./maya/dataLookup";
import { MEMORY_ANSWERS, clearSavedAiAnswersMemory, poolStore, questionHash, savedAiAnswer, setSavedAiAnswersStoreForTests } from "./savedAiAnswers";
import { translateSmsToEnglish } from "./smsTranslate";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

function table() {
  const rows = new Map<string, string>();
  return { rows, read: vi.fn(async (kind: string, hash: string) => rows.get(`${kind}:${hash}`) ?? null),
    write: vi.fn(async (kind: string, hash: string, answer: string) => { if (!rows.has(`${kind}:${hash}`)) rows.set(`${kind}:${hash}`, answer); }) };
}
let saved = table();
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => { saved = table(); setSavedAiAnswersStoreForTests(saved); create.mockReset(); warned = vi.spyOn(console, "warn").mockImplementation(() => undefined); });
afterEach(() => { setSavedAiAnswersStoreForTests(null); vi.restoreAllMocks(); });

describe("savedAiAnswer", () => {
  it("asks the AI once for the same question, also after a restart", async () => {
    const ask = vi.fn(async () => "Confirmed for Monday.");
    const question = { kind: "schedule_call_summary" as const, question: "calls A", ask };
    expect(await savedAiAnswer(question)).toBe("Confirmed for Monday.");
    expect(await savedAiAnswer(question)).toBe("Confirmed for Monday.");
    expect(saved.read).toHaveBeenCalledTimes(1); // the second look did not even read the table
    clearSavedAiAnswersMemory(); // restart
    expect(await savedAiAnswer(question)).toBe("Confirmed for Monday.");
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("asks again when anything in the question changed, and keeps the kinds apart", async () => {
    let n = 0;
    const ask = vi.fn(async () => `answer ${++n}`);
    expect(await savedAiAnswer({ kind: "schedule_call_summary", question: "calls A", ask })).toBe("answer 1");
    expect(await savedAiAnswer({ kind: "schedule_call_summary", question: "calls A and a new call", ask })).toBe("answer 2");
    expect(await savedAiAnswer({ kind: "text_translation", question: "calls A", ask })).toBe("answer 3");
  });

  it("the same question from two people at the same moment is asked once", async () => {
    const ask = vi.fn(async () => { await new Promise((done) => setTimeout(done, 5)); return "one"; });
    const both = await Promise.all([1, 2].map(() => savedAiAnswer({ kind: "schedule_call_summary", question: "q", ask })));
    expect(both).toEqual(["one", "one"]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("never saves a failure or an unusable answer: the next look asks again", async () => {
    const ask = vi.fn<() => Promise<string | null>>().mockRejectedValueOnce(new Error("AI down")).mockResolvedValueOnce(null).mockResolvedValueOnce("good");
    const question = { kind: "schedule_call_summary" as const, question: "q", ask };
    await expect(savedAiAnswer(question)).rejects.toThrow("AI down"); // the caller sees the error as before
    expect(await savedAiAnswer(question)).toBeNull();
    expect(saved.rows.size).toBe(0);
    expect(await savedAiAnswer(question)).toBe("good");
    expect(saved.rows.size).toBe(1);
  });

  it("without the table, or with the database down, it works as before and logs one line with no saved text", async () => {
    const broken = Object.assign(new Error("INSERT … 'private words'"), { code: "ER_NO_SUCH_TABLE" });
    setSavedAiAnswersStoreForTests({ read: async () => { throw broken; }, write: async () => { throw broken; } });
    const ask = vi.fn(async () => "private words");
    expect(await savedAiAnswer({ kind: "text_translation", question: "a", ask })).toBe("private words");
    expect(await savedAiAnswer({ kind: "text_translation", question: "b", ask })).toBe("private words");
    expect(await savedAiAnswer({ kind: "text_translation", question: "a", ask })).toBe("private words"); // memory still helps
    expect(ask).toHaveBeenCalledTimes(2);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0]!.join(" ")).toBe("[saved-ai-answers] not read: ER_NO_SUCH_TABLE");
  });

  it("memory drops its oldest answers; the table still has them", async () => {
    const ask = vi.fn(async () => "x");
    for (let i = 0; i <= MEMORY_ANSWERS; i++) await savedAiAnswer({ kind: "text_translation", question: `q${i}`, ask });
    expect(saved.rows.size).toBe(MEMORY_ANSWERS + 1);
    await savedAiAnswer({ kind: "text_translation", question: "q0", ask });
    expect(ask).toHaveBeenCalledTimes(MEMORY_ANSWERS + 1);
  });

  it("saves the whole answer under a fingerprint, and never the question", async () => {
    const execute = vi.fn(async () => [[]]);
    const store = poolStore({ execute } as never);
    const long = "ñ".repeat(100_000);
    await store.write("job_notes_translation", questionHash("Llave bajo la maceta"), long);
    const [sql, params] = execute.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/^INSERT IGNORE INTO `ai_saved_answers` \(kind, questionHash, answer, createdAtMs\)/);
    expect(params.slice(0, 3)).toEqual(["job_notes_translation", createHash("sha256").update("Llave bajo la maceta").digest("hex"), long]);
    expect(await store.read("job_notes_translation", "x")).toBeNull();
  });
});

describe("where it is used", () => {
  it("a Spanish text is translated once, also after a restart; so is \"already English\"", async () => {
    create.mockResolvedValueOnce({ finalSmsText: JSON.stringify({ english: "Are you coming today?", alreadyEnglish: false }) })
      .mockResolvedValueOnce({ finalSmsText: JSON.stringify({ english: "", alreadyEnglish: true }) });
    expect(await translateSmsToEnglish("¿Vienen hoy?")).toBe("Are you coming today?");
    expect(await translateSmsToEnglish("José señor")).toBeNull();
    clearSavedAiAnswersMemory();
    expect(await translateSmsToEnglish("¿Vienen hoy?")).toBe("Are you coming today?");
    expect(await translateSmsToEnglish("José señor")).toBeNull();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("the schedule's call summary and the cleaners' checklist and note translations go through it, with the same requests", () => {
    const schedule = read("server/schedulingRouter.ts");
    expect(schedule).toContain('savedAiAnswer({ kind: "schedule_call_summary", question: prompt, ask: async () => {');
    expect(schedule).toContain('await invokeLLM({ messages: [{ role: "user", content: prompt }] })');
    const cleaner = read("server/cleanerRouter.ts");
    for (const kind of ["checklist_translation", "job_notes_translation"]) expect(cleaner).toContain(`savedAiAnswer({ kind: "${kind}", question: \`\${instructions}\\n\\n\${source}\``);
    // Who may open the job, and when its notes unlock, are still checked before anything is translated or read.
    for (const name of ["getChecklistForLanguage", "getNotesForLanguage"]) {
      const code = cleaner.slice(cleaner.indexOf(`${name}: cleanerProcedure`));
      expect(code.indexOf("ctx.cleaner.cleanerId")).toBeLessThan(code.indexOf("savedAiAnswer("));
      expect(code.indexOf("notesOpenForStatus(")).toBeLessThan(code.indexOf("savedAiAnswer("));
    }
  });
});

describe("migration 0113", () => {
  const sql = read("server/versioned-migrations/0113_create_ai_saved_answers.sql");
  const post = JSON.parse(read("server/versioned-migrations/0113_create_ai_saved_answers.postconditions.json"));

  it("creates only ai_saved_answers, if missing", () => {
    const code = sql.replace(/^--.*$/gm, "");
    expect(code.match(/CREATE TABLE IF NOT EXISTS `(\w+)`/g)).toEqual(["CREATE TABLE IF NOT EXISTS `ai_saved_answers`"]);
    expect(code).not.toMatch(/\b(DROP|ALTER|INSERT|UPDATE|DELETE)\b/i);
  });

  it("comes right after 0112 in the list, with the file's hash and matching checks", () => {
    const { migrations } = JSON.parse(read("server/versioned-migrations/manifest.json")) as { migrations: Array<{ id: string }> };
    const at = migrations.findIndex((entry) => entry.id === "0113_create_ai_saved_answers");
    expect(migrations[at - 1]!.id).toBe("0112_create_ai_usage_steps");
    expect(migrations[at]).toEqual({ id: "0113_create_ai_saved_answers", mode: "create-table", sqlFile: "0113_create_ai_saved_answers.sql",
      sha256: createHash("sha256").update(sql).digest("hex"), replayMode: "verified-idempotent", postconditionsFile: "0113_create_ai_saved_answers.postconditions.json" });
    for (const column of post.columns) expect(sql, column.name).toContain(`  ${column.name} ${column.columnType.toUpperCase()} NOT NULL`);
    expect(post.indexes).toEqual([{ name: "PRIMARY", columns: ["kind", "questionHash"], unique: true }]);
  });

  it("the AI teammates can look up what is saved", () => {
    expect(checkReadOnlySql("SELECT kind, COUNT(*) FROM ai_saved_answers GROUP BY kind").ok).toBe(true);
  });
});
