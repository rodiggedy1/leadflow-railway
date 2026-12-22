import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Owner, 2026-12-19: "any postings by agents has their picture" (.claude/skills/agent-posts).
const root = path.resolve(__dirname, "..");
const page = readFileSync(path.join(root, "client/src/pages/CommandChatExactLive.tsx"), "utf8");

describe("every agent post shows the agent's picture", () => {
  it("every AI teammate (Maya and every board teammate) has a picture", async () => {
    const { teammatePhoto } = await import("../client/src/baseboard/boardRoom");
    const { BOARD_TEAM_ROSTER } = await import("../shared/boardTeams");
    const names = [...new Set(["Maya", ...Object.values(BOARD_TEAM_ROSTER).flatMap((board) => board.team.map((member) => member.name))])];
    for (const name of names) expect(teammatePhoto(name), name).toBeTruthy();
    // Staff also post with the role "agent": a person's name is not an AI teammate's.
    expect(teammatePhoto("Ann Example")).toBeNull();
  });

  it("an AI teammate's message uses their picture, in the feed and in threads", () => {
    expect(page).toContain('return message.role === "agent" ? teammatePhoto(message.from) : null;');
    expect(page).toContain("photoUrl = aiPostPhoto(message) ?? photoUrl;");
    expect(page).toContain("photo={aiPostPhoto(thread.parent) ?? photoMap[thread.parent.from] ?? null} root");
    expect(page).toContain("photo={aiPostPhoto(entry) ?? photoMap[entry.from] ?? null}");
  });

  it("an AI teammate's messages in a row are never grouped (each keeps the picture and name)", () => {
    const loop = page.slice(page.indexOf("const groupedIds = new Set<number>();"), page.indexOf("const dividerIds = new Set<string>();"));
    expect(loop).toContain("if (aiPostPhoto(entry.message)) continue;");
    expect(loop.indexOf("if (aiPostPhoto(entry.message)) continue;")).toBeLessThan(loop.indexOf("groupedIds.add(entry.message.id)"));
  });
});
