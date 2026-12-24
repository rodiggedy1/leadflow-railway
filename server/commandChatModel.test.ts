import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMMAND_CHAT_MODEL } from "./maya/model";
import { SALES_AGENT_MODEL } from "./instinct/salesAgent/agent";
import { SESSION_MODEL_ID } from "./instinct/claudeAgentClient";

// Owner-approved 2026-12-24: Command Chat's AI teammates move to Sonnet 5.6; customer texting stays where it was.
describe("Command Chat teammates' model", () => {
  it("is Sonnet 5.6", () => {
    expect(COMMAND_CHAT_MODEL).toBe("claude-sonnet-5-6");
  });

  it("is used for their chat answers, timers and morning update posts", () => {
    const live = readFileSync("server/maya/live.ts", "utf8");
    expect(live.match(/model: COMMAND_CHAT_MODEL,/g)).toHaveLength(2);
    expect(live).not.toContain("SALES_AGENT_MODEL");
  });

  it("leaves the customer-texting salesperson, Instinct and the morning meeting unchanged", () => {
    expect(SALES_AGENT_MODEL).toBe("claude-sonnet-5-5");
    expect(SESSION_MODEL_ID).toBe("claude-sonnet-5-5");
    const meeting = readFileSync("server/maya/meeting.ts", "utf8");
    expect(meeting).toContain("return { client: createSalesAgentClient(apiKey), model: SALES_AGENT_MODEL };");
    expect(meeting).not.toContain("COMMAND_CHAT_MODEL");
  });
});
