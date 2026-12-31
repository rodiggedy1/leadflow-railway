import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SESSION_MODEL_ID } from "./instinct/claudeAgentClient";

// Read as text (the salesperson folder may only be imported by its approved callers).
const SALES_AGENT_FILE = join("server", "instinct", "salesAgent", "agent.ts");

// Owner-approved 2026-12-24: "put everything on sonnet 5.6".
describe("Sonnet 5.6 everywhere Sonnet ran", () => {
  it("Instinct (texts, board agent lines, translation line) runs on Sonnet 5.6", () => {
    expect(SESSION_MODEL_ID).toBe("claude-sonnet-5-6");
  });

  it("the salesperson, Command Chat teammates (chat, timers, morning update) and the morning meeting run on Sonnet 5.6", () => {
    expect(readFileSync(SALES_AGENT_FILE, "utf8")).toContain('export const SALES_AGENT_MODEL = "claude-sonnet-5-6";');
    const live = readFileSync("server/maya/live.ts", "utf8");
    expect(live.match(/model: SALES_AGENT_MODEL,/g)).toHaveLength(2);
    // AI cost Phase 3 (owner-approved 2026-12-31): the meeting's model is chosen in Settings → AI models; Sonnet 5.6 by default and on any trouble.
    expect(readFileSync("server/maya/meeting.ts", "utf8")).toContain('modelFor("morning").catch(() => SALES_AGENT_MODEL);');
  });

  it("no server code still names Sonnet 5.5 as a model to call", () => {
    for (const file of ["server/instinct/claudeAgentClient.ts", SALES_AGENT_FILE, "server/maya/live.ts", "server/maya/meeting.ts"]) {
      expect(readFileSync(file, "utf8")).not.toMatch(/= "claude-sonnet-5-5"/);
    }
  });
});
