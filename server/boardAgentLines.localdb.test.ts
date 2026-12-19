// Saved agent lines on a REAL local TiDB (invented data only). Runs only when BOARD_LINES_TEST_DB points at a local
// throwaway database (mysql://root@127.0.0.1:<port>/<db>); the test creates board_agent_lines from migration 0091 itself
// (twice, to prove the replay is harmless). The AI is a test double: nothing leaves this machine.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));

import { boardNoteLine, resetBoardAgentLinesForTests, settleBoardAgentLinesForTests } from "./boardAgentLines";

const url = process.env.BOARD_LINES_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const answer = (line: string) => ({ id: "msg_invented", model: "test", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
  content: [{ type: "text", text: JSON.stringify({ line }) }] });
const card = { subject: "Needs a manager", agent: "Maya", phone: null, since: Date.now() - 60_000, cardId: "escalation:phone:+15555550101:1" };

run("board_agent_lines on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DROP TABLE IF EXISTS board_agent_lines");
    const ddl = readFileSync("server/versioned-migrations/0091_create_board_agent_lines.sql", "utf8");
    await pool.query(ddl);
    await pool.query(ddl);
  });
  beforeEach(async () => { await settleBoardAgentLinesForTests(); resetBoardAgentLinesForTests(); create.mockReset(); vi.stubEnv("ANTHROPIC_API_KEY", "test-key-invented"); });
  afterAll(async () => { vi.unstubAllEnvs(); await pool?.end(); });

  it("saves one line with its agent, card and time; after a restart it is read back, never written again", async () => {
    create.mockResolvedValue(answer("Ada wants a manager about today's cleaning."));
    expect(await boardNoteLine({ ...card, status: "First look." }, db)).toEqual({ line: null, pending: true });
    await settleBoardAgentLinesForTests();
    const [rows]: any = await pool.query("SELECT * FROM board_agent_lines");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ cardKey: "note:escalation:phone:+15555550101:1", cardKind: "note", agent: "Maya",
      line: "Ada wants a manager about today's cleaning." });
    expect(Number(rows[0].cardPostedAtMs)).toBe(card.since);
    expect(Number(rows[0].createdAtMs)).toBeGreaterThan(card.since);
    resetBoardAgentLinesForTests(); // restart
    create.mockResolvedValue(answer("Must never appear."));
    expect(await boardNoteLine({ ...card, status: "Resolved later, status changed." }, db)).toEqual({ line: "Ada wants a manager about today's cleaning.", pending: false });
    await settleBoardAgentLinesForTests();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("a second save for the same card is ignored by the table: one row, the first line kept", async () => {
    await pool.query("DELETE FROM board_agent_lines");
    create.mockResolvedValue(answer("Server A's line."));
    await boardNoteLine({ ...card, status: "x" }, db); await settleBoardAgentLinesForTests();
    resetBoardAgentLinesForTests();
    // Another server that never saw the saved row (simulated by inserting the same card again directly).
    await pool.query(`INSERT INTO board_agent_lines (cardKey, cardKind, agent, line, cardPostedAtMs, createdAtMs) VALUES (?, 'note', 'Maya', 'Server B', NULL, 1)
      ON DUPLICATE KEY UPDATE id = id`, ["note:escalation:phone:+15555550101:1"]);
    const [rows]: any = await pool.query("SELECT line FROM board_agent_lines");
    expect(rows).toEqual([{ line: "Server A's line." }]);
  });
});
