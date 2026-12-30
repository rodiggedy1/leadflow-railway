// Owner, 2026-12-19: Maya's picture at the top of Command Chat (same tile as the team, no ring, a small spark) and Maya in
// the tag list, which is restyled for the light board (owner-approved demo). Display only: no server or AI change here.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMMAND_AI_TEAM, mentionOptions } from "../client/src/baseboard/aiTeammates";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const page = read("client/src/pages/CommandChatExactLive.tsx");
const css = read("client/src/baseboard/baseboard-board.css");

describe("who can be tagged", () => {
  const team = ["Avery Stone", "Jordan Lee", "Krystle Hart", "Mark Day"];

  it("Command Chat has Maya, customer care", () => {
    expect(COMMAND_AI_TEAM.map((member) => [member.name, member.role])).toEqual([["Maya", "Customer care"]]);
    expect(COMMAND_AI_TEAM[0].photo).toBeTruthy();
  });

  it("just @: AI team first, then everyone on the team in the same order as before", () => {
    const list = mentionOptions("", team, COMMAND_AI_TEAM);
    expect(list.ai.map((member) => member.name)).toEqual(["Maya"]);
    expect(list.team).toEqual(team);
    expect(list.all).toEqual(["Maya", ...team]);
  });

  it("typing filters both groups by the start of the name, any case", () => {
    expect(mentionOptions("ma", team, COMMAND_AI_TEAM).all).toEqual(["Maya", "Mark Day"]);
    expect(mentionOptions("KR", team, COMMAND_AI_TEAM).all).toEqual(["Krystle Hart"]);
    expect(mentionOptions("zz", team, COMMAND_AI_TEAM).all).toEqual([]);
  });

  it("a staff member also called Maya is not listed twice", () => {
    expect(mentionOptions("may", ["Maya"], COMMAND_AI_TEAM).all).toEqual(["Maya"]);
  });

  it("without AI teammates the list is exactly the old one (other boards, old Command Chat)", () => {
    expect(mentionOptions("", team).all).toEqual(team);
    expect(mentionOptions("j", team).all).toEqual(["Jordan Lee"]);
  });
});

describe("where Maya shows", () => {
  // Owner, 2026-12-19: each board tags its own three AI teammates; Maya stays on Command Chat only.
  it("Maya on the Command Chat board, each board's own teammates on that board, none on the old Command Chat page", () => {
    expect(page).toContain("const commandAiTeam: readonly AiTeammate[] = roomChannel ? boardTeam(roomChannel) : boardKey === COMMAND_BOARD_KEY ? COMMAND_AI_TEAM : NO_AI_TEAM;");
    expect(page).toContain("aiTeam={commandAiTeam}");
  });

  it("top of Command Chat: same tile as the team, a spark instead of a presence dot, a thin line before the team", () => {
    // The tile gains "is-working" while the agent works (owner-approved 2026-12-23, ./workingFaces.test.ts).
    // On a call, the tile says so (owner-approved 2026-12-30, ./liveCallCard.test.ts).
    expect(page).toContain('commandAiTeam.map((member) => { const onCall = commandTypers.calls?.find((call) => call.teammate === member.name); const working = onCall ? "on a call" : workingLabel(member.name, commandTypers.agents, commandTypers.doing); return <span className={`ccc-live-presence-agent bb-ai-face${working ? " is-working" : ""}${onCall ? " is-on-call" : ""}`}');
    expect(page).toContain('<i className="bb-ai-face-spark" aria-hidden="true"><AiSpark /></i>');
    expect(page).toContain('<span className="bb-ai-face-divider" aria-hidden="true" />');
    // No ring on the header tile (owner: "don't like the ring around the image at the top").
    expect(css).not.toMatch(/\.bb-ai-face[^{]*\{[^}]*linear-gradient/);
  });

  it("clicking Maya puts @Maya in the typing box", () => {
    expect(page).toContain("onClick={() => setAiMentionRequest({ name: member.name, at: Date.now() })}");
    expect(page).toContain("const prefix = `@${mentionRequest.name} `;");
  });

  it("@Maya (and on a board, its teammates) is shown blue in messages", () => {
    expect(page).toContain("...commandAiTeam.map((member) => member.name)");
  });
});

describe("the tag list on the boards", () => {
  it("is the light card with groups, roles and a key hint; the old dark list stays for the old Command Chat page", () => {
    expect(page).toContain('className="ccc-live-mention-picker bb-mention-picker"');
    expect(page).toContain('<div className="bb-mention-group">AI team</div>');
    expect(page).toContain('<div className="bb-mention-group">Team</div>');
    expect(page).toContain('<small>{member.role}</small>');
    expect(page).toContain('<div className="bb-mention-keys" aria-hidden="true">');
    expect(page).toContain('<div className="ccc-live-mention-picker" role="listbox" aria-label="Mention a team member">{mentionSuggestions.map(');
  });

  it("names are dark and readable, the selected row is soft green", () => {
    expect(css).toMatch(/\.bb-mention-picker > button > span:not\(\.bb-mention-avatar\) \{[^}]*color: #242522/);
    expect(css).toMatch(/\.bb-mention-picker > button\.active \{[^}]*background: #f5f8f5/);
  });

  it("Enter tags while the list is open on the boards (Tab still works everywhere)", () => {
    expect(page).toContain('if (event.key === "Tab" || (boardLook && event.key === "Enter" && !event.shiftKey)) { event.preventDefault(); selectMention(mentionSuggestions[mentionIndex]); return; }');
  });
});
