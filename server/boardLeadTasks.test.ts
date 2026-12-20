// Task cards on a board are posted by that board's lead (owner, 2026-12-20): "the agent from that board should be
// posting the task that way i can engage with them about the task" ... "Board lead". Command Chat keeps its poster.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { boardLead } from "../client/src/baseboard/boardLead";
import { boardTeam } from "../client/src/baseboard/boardRoom";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("board lead posts the board's task cards", () => {
  it("each board's lead is the first of its teammates", () => {
    expect(boardLead("outbound-sales")?.name).toBe("Amara");
    expect(boardLead("office")?.name).toBe("Nia");
    expect(boardLead("sales")?.name).toBe("Rafael");
    expect(boardLead("same-day-operations")?.name).toBe("Maya");
    expect(boardLead("renewals")?.name).toBe("Marcus");
    for (const key of ["announcements", "same-day-operations", "sales", "renewals", "payments", "schedule", "outbound-sales", "office"]) {
      expect(boardLead(key)).toEqual(boardTeam(key)[0]);
      expect(boardLead(key)?.photo).toBeTruthy();
    }
  });
  it("Command Chat and the production page have no board lead, so they keep today's poster", () => {
    expect(boardLead("command")).toBeNull();
    expect(boardLead(null)).toBeNull();
    expect(boardLead(undefined)).toBeNull();
    expect(boardLead("not-a-board")).toBeNull();
  });
  it("the task card prefers the board's lead, then falls back to the old poster", () => {
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toContain("const hereLead = boardLead(useContext(CurrentBoard));");
    expect(tasks).toContain('const announcer = hereLead ?? (bookingLink ? boardTeam("sales")[0] ?? BOARD_PERSONAS.maya : BOARD_PERSONAS.maya);');
    expect(tasks).toContain("<BoardDelivered name={announcer.name} photo={announcer.photo}");
  });
  it("the board feed says which board it is (Command Chat passes none)", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("<CurrentBoard.Provider value={roomChannel}>");
    expect(page).toContain("</CurrentBoard.Provider>");
    expect(page).toContain("const roomChannel = boardKey && boardKey !== COMMAND_BOARD_KEY ? boardKey : null;");
  });
});
