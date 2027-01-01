// Owner, 2026-12-19: "give each agent maya's skills as a baseline and us the ability to @ the agents that are showing on
// that board". Each board's three AI teammates answer on their own board with Maya's tools, rules and limits; Command
// Chat keeps Maya alone. Offline, invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOARD_TEAM_ROSTER, boardTeammates } from "../shared/boardTeams";
import { BOARD_ROOM_KEYS } from "./boardRooms";
import {
  MAYA_FAILED_ACTION, MAYA_FAILED_TEXT, MAYA_INSTRUCTIONS, MAYA_TEAMMATE, boardChatTeammates, conversationTurns, failedText,
  tagsTeammate, teammateInstructions, teammatesToAnswer, type ChatRow,
} from "./maya/chat";
import { BOARD_TEAMS, boardTeam } from "../client/src/baseboard/boardRoom";

const row = (over: Partial<ChatRow>): ChatRow => ({ id: 10, channel: "sales", cleanerJobId: null, dmThread: null, authorName: "Jo",
  authorRole: "office", body: "hi", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date("2026-12-19T15:00:00Z"), ...over });
const ai = (name: string, over: Partial<ChatRow> = {}) => row({ id: 5, authorName: name, authorRole: "agent", body: "On it.", ...over });
const names = (list: Array<{ name: string }>) => list.map((mate) => mate.name);

describe("who is on each board", () => {
  it("every board has its three teammates, and the board pages show exactly the same ones", () => {
    expect(Object.keys(BOARD_TEAM_ROSTER).sort()).toEqual([...BOARD_ROOM_KEYS].sort());
    for (const key of BOARD_ROOM_KEYS) {
      // Owner, 2026-12-21: Maya sits on every board as its manager, after the board's own team.
      // Money Desk (owner-approved 2026-12-25): Rafael and Sofia, then Maya.
      expect(boardTeammates(key)).toHaveLength(key === "same-day-operations" || key === "outbound-sales" || key === "money-desk" ? 3 : 4);
      if (key !== "same-day-operations") expect(boardTeammates(key).at(-1)).toEqual({ name: "Maya", role: "Manager" });
      expect(boardTeam(key).map(({ name, role }) => ({ name, role }))).toEqual(boardTeammates(key).map(({ name, role }) => ({ name, role })));
      expect(BOARD_TEAMS[key].every((member) => member.photo)).toBe(true);
    }
    expect(names(boardChatTeammates("sales"))).toEqual(["Rafael", "Scarlett", "Bloom", "Maya"]);
    // Outbound Sales became Human resources (owner-approved 2026-12-20): two agents, hiring and payroll.
    expect(BOARD_TEAM_ROSTER["outbound-sales"]).toEqual({ label: "Human resources", team: [{ name: "Amara", role: "Hiring" }, { name: "Diego", role: "Payroll" }, { name: "Maya", role: "Manager" }] });
    expect(boardChatTeammates("outbound-sales")[1]).toEqual({ name: "Diego", role: "Payroll", channel: "outbound-sales", place: "the Human resources board" });
    expect(boardChatTeammates("sales")[0]).toEqual({ name: "Rafael", role: "Sales lead", channel: "sales", place: "the Sales board" });
    expect(boardChatTeammates("command")).toEqual([]);
    expect(boardChatTeammates("nowhere")).toEqual([]);
  });
});

describe("who answers on a board", () => {
  it("everyone of the board's three who is tagged", () => {
    expect(names(teammatesToAnswer(row({ body: "@Rafael can you text Dana?" }), {}))).toEqual(["Rafael"]);
    expect(names(teammatesToAnswer(row({ body: "@rafael and @Bloom both look at this" }), {}))).toEqual(["Rafael", "Bloom"]);
    expect(names(teammatesToAnswer(row({ body: "hey @Scarlett", threadParentId: 3 }), {}))).toEqual(["Scarlett"]);
  });
  it("a quote-reply to one of them, or a thread reply after one of them (or in their thread)", () => {
    expect(names(teammatesToAnswer(row({ body: "thanks, and Friday?", replyToId: 5 }), { repliedTo: ai("Bloom") }))).toEqual(["Bloom"]);
    expect(names(teammatesToAnswer(row({ body: "and Friday?", threadParentId: 3 }), { threadParent: row({ id: 3 }), previousInThread: ai("Rafael") }))).toEqual(["Rafael"]);
    // Owner, 2027-01-01 ("Replies to human teammates should not wake Maya"): after a coworker's message, a plain reply is for people.
    expect(names(teammatesToAnswer(row({ body: "ok", threadParentId: 5 }), { threadParent: ai("Scarlett"), previousInThread: row({ id: 8, authorName: "Ana" }) }))).toEqual([]);
  });
  it("only the teammates of that board (Maya, the manager, is on every board); other boards' teammates don't answer there", () => {
    expect(names(teammatesToAnswer(row({ body: "@Maya hi" }), {}))).toEqual(["Maya"]);
    expect(teammatesToAnswer(row({ body: "@Maya hi" }), {})[0]?.role).toBe("Manager");
    expect(teammatesToAnswer(row({ body: "@Felix hi" }), {})).toEqual([]);
    expect(names(teammatesToAnswer(row({ channel: "same-day-operations", body: "@Maya @Felix hi" }), {}))).toEqual(["Maya", "Felix"]);
    expect(teammatesToAnswer(row({ body: "ok", replyToId: 5 }), { repliedTo: ai("Felix") })).toEqual([]);
  });
  it("in Command Chat it's Maya, exactly as before", () => {
    expect(teammatesToAnswer(row({ channel: "command", body: "@Maya hi" }), {})).toEqual([MAYA_TEAMMATE]);
    expect(teammatesToAnswer(row({ channel: "command", body: "@Rafael hi" }), {})).toEqual([]);
  });
  it("stays out of everything else, and an AI message never starts another AI (no loops)", () => {
    expect(teammatesToAnswer(row({ body: "lunch?" }), {})).toEqual([]);
    expect(teammatesToAnswer(row({ body: "ok", replyToId: 4 }), { repliedTo: row({ id: 4, authorName: "Ana" }) })).toEqual([]);
    expect(teammatesToAnswer(row({ body: "ok", replyToId: 5 }), { repliedTo: row({ id: 5, authorName: "Bloom", authorRole: "office" }) })).toEqual([]);
    expect(teammatesToAnswer(ai("Bloom", { body: "@Rafael over to you" }), {})).toEqual([]);
    expect(teammatesToAnswer(row({ body: "@Rafael alert", authorRole: "system" }), {})).toEqual([]);
    expect(teammatesToAnswer(row({ body: "@Rafael hi", cleanerJobId: 7 }), {})).toEqual([]);
    expect(teammatesToAnswer(row({ body: "@Rafael hi", channel: null, dmThread: "jo::rafael" }), {})).toEqual([]);
    expect(teammatesToAnswer(row({ body: "Rafael couldn't answer this one (the AI call failed).", quickAction: MAYA_FAILED_ACTION, authorName: "Rafael", authorRole: "system", replyToId: 5 }), { repliedTo: ai("Rafael") })).toEqual([]);
    expect(teammatesToAnswer(row({ body: "@Rafael hi", channel: "nowhere" }), {})).toEqual([]);
  });
  it("reads @Name as a tag only on its own", () => {
    expect(tagsTeammate("ok @RAFAEL!", "Rafael")).toBe(true);
    expect(tagsTeammate("mail rafael@example.com", "Rafael")).toBe(false);
    expect(tagsTeammate("@Rafaela can you", "Rafael")).toBe(false);
  });
});

describe("what they're told and how they answer", () => {
  const rafael = boardChatTeammates("sales")[0];
  it("Maya in Command Chat keeps her instructions word for word", () => {
    expect(teammateInstructions(MAYA_TEAMMATE, { role: "anything", voice: "anything" })).toBe(MAYA_INSTRUCTIONS);
  });
  it("a teammate gets Maya's rules with their own name, job, board and voice", () => {
    const text = teammateInstructions(rafael, { role: "sales: new customers and quotes", voice: "Confident and quick." });
    const lines = text.split("\n");
    expect(lines[0]).toBe("You are Rafael, an AI teammate at Maids in Black, a home cleaning company. You handle sales: new customers and quotes.");
    expect(lines[1]).toContain("You are on the Sales board");
    expect(lines.slice(2, -1)).toEqual(MAYA_INSTRUCTIONS.split("\n").slice(2, -1));
    // Owner-approved 2026-12-20: they offer the fix they can do, and do it only on a yes.
    expect(text).toContain("you could fix it with your tools, end by offering that one thing in a short question with the specifics");
    expect(MAYA_INSTRUCTIONS).toContain("Do it only once they say yes (a yes to your offer counts as being told to).");
    expect(lines[lines.length - 1]).toBe("Your voice: Confident and quick.");
    expect(text).not.toMatch(/\bMaya\b/);
  });
  it("Maya on a board she manages is told so, with that board's teammates; on Same day operations she isn't", () => {
    // Owner, 2026-12-21 ("Maya just being on every board sort of like the manager").
    const maya = boardChatTeammates("schedule").find((mate) => mate.name === "Maya")!;
    const lines = teammateInstructions(maya, { role: "customer care", voice: "Warm." }).split("\n");
    expect(lines[0]).toBe("You are Maya, an AI teammate at Maids in Black, a home cleaning company. You handle customer care.");
    expect(lines[1]).toContain("You are on the Schedule board");
    expect(lines[2]).toBe("You are also the manager on this board: you oversee the work of its AI teammates (Grant, Kai, Sofia) and can be asked about anything on it.");
    expect(lines.slice(3, -1)).toEqual(MAYA_INSTRUCTIONS.split("\n").slice(2, -1));
    const sameDay = boardChatTeammates("same-day-operations").find((mate) => mate.name === "Maya")!;
    expect(teammateInstructions(sameDay, { role: "customer care", voice: "Warm." })).not.toContain("manager on this board");
    expect(teammateInstructions(rafael, null)).not.toContain("manager on this board");
  });
  it("without a written persona: their board job and a plain friendly voice", () => {
    const text = teammateInstructions(boardChatTeammates("payments")[0], null);
    expect(text).toContain("You are Elena, an AI teammate at Maids in Black, a home cleaning company. Your job: Finance lead.");
    expect(text.endsWith("Your voice: Friendly, clear and to the point.")).toBe(true);
  });
  it("their own messages are theirs; everyone else's (Maya and other teammates too) carry name and time", () => {
    const turns = conversationTurns([row({ id: 1, body: "@Rafael price for 2 bed?" }), ai("Rafael", { id: 2, body: "$180." }), ai("Bloom", { id: 3, body: "I can follow up." })], rafael);
    expect(turns.map((turn) => turn.role)).toEqual(["user", "assistant", "user"]);
    expect(turns[2].content).toMatch(/^Bloom \(.+\): I can follow up\.$/);
    expect(conversationTurns([ai("Rafael", { id: 2 })], rafael)[0].content).toBe("[the Sales board: you started this thread; the replies follow.]");
    expect(conversationTurns([row({ channel: "command", authorName: "Maya", authorRole: "agent", body: "x" })])[0].content).toBe("[Command Chat: you started this thread; the replies follow.]");
  });
  it("the failure note names them (Maya's is unchanged)", () => {
    expect(failedText(MAYA_TEAMMATE)).toBe(MAYA_FAILED_TEXT);
    expect(failedText(rafael)).toBe("Rafael couldn't answer this one (the AI call failed).");
  });
});

describe("wiring", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  it("sending on any of the eight boards can start them, like Command Chat", () => {
    const router = read("./opsChatRouter.ts");
    const send = router.slice(router.indexOf("sendMessage: opsChatProcedure"), router.indexOf("return { success: true, messageId: newMessageId"));
    expect(send).toContain('const aiChat = input.channel === "command" || (boardRooms.BOARD_ROOM_KEYS as readonly string[]).includes(input.channel ?? "");');
    expect(send).toContain('(input.body.includes("@") || input.replyToId || input.threadParentId)');
  });
  it("one switch for Maya and the board teammates; each answers in turn when several are tagged", () => {
    const chat = read("./maya/chat.ts");
    const answer = chat.slice(chat.indexOf("export async function answerAsMaya"));
    expect(answer.indexOf("teammatesToAnswer(")).toBeLessThan(answer.indexOf("deps.switchOn()"));
    expect(answer).toContain("for (const teammate of teammates) {");
    expect(read("./settingsRouter.ts")).toContain('label: "AI: Maya and the board teammates answer in chat"');
  });
  it("their persona comes from the board personas where written", () => {
    expect(read("./maya/live.ts")).toContain("splitTeammateInstructions(teammate, AGENT_PERSONAS[teammate.name] ?? null)");
  });
  it("the board's @ list and clickable faces are that board's teammates", () => {
    const page = read("../client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("roomChannel ? boardTeam(roomChannel)");
    expect(page).toContain("onAskTeammate={(name) => setAiMentionRequest({ name, at: Date.now() })}");
    expect(read("../client/src/baseboard/CommandBoardLayout.tsx")).toContain('<button type="button" aria-label={`Ask ${member.name}`} onClick={() => props.onAskTeammate?.(member.name)}>');
  });
});
