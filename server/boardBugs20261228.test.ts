// Board bugs (owner, 2026-12-28, approved): 1. board search finds the board's own messages and a click opens the result on
// its board; 2. a task card's thread starts with Maya and the card, never an empty "Instinct" post; 3. @Grant (or another
// board teammate) in a Command Chat task thread gets an answer. Offline, invented names only, nothing sent anywhere.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { readOpenMessage, searchResultLink, searchResultRoom, withoutOpenMessage } from "../client/src/baseboard/boardSearchModel";
import { anyBoardTeammate, taggedThreadTeammates, teammatesToAnswer, type ChatRow, type Teammate } from "./maya/chat";
import { handoffTeammate } from "./maya/handoffs";
import { FOLLOW_THROUGH_STUCK_MS, followThroughByCard, followThroughText } from "../client/src/baseboard/followThroughLine";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("1. board search", () => {
  const hit = (over: Partial<{ id: number; kind: "channel" | "thread" | "dm"; threadParentId: number | null; channel: string | null }>) =>
    ({ id: 7, kind: "channel" as const, threadParentId: null, channel: "command", ...over });
  it("a result on the board you're on stays here; one on another board opens there, on the message or with its thread open", () => {
    expect(searchResultLink(hit({ channel: "schedule" }), "schedule")).toBeNull();
    expect(searchResultLink(hit({ channel: "command" }), "command")).toBeNull();
    expect(searchResultLink(hit({ channel: "command" }), "schedule")).toBe("/admin/boards/mib-command?message=7");
    expect(searchResultLink(hit({ channel: "schedule" }), "command")).toBe("/admin/boards/schedule?message=7");
    expect(searchResultLink(hit({ kind: "thread", threadParentId: 3, channel: "command" }), "schedule")).toBe("/admin/boards/mib-command?thread=3");
    // Private messages open in the side panel wherever you are.
    expect(searchResultLink(hit({ kind: "dm", channel: null }), "schedule")).toBeNull();
    expect(searchResultRoom(hit({ kind: "channel", channel: null }))).toBe("command");
  });
  it("the ?message= link is read once and then taken off the address", () => {
    expect(readOpenMessage("?message=12")).toBe(12);
    expect(readOpenMessage("?message=abc")).toBeNull();
    expect(readOpenMessage("?thread=3")).toBeNull();
    expect(withoutOpenMessage("?message=12&thread=3")).toBe("?thread=3");
    expect(withoutOpenMessage("?message=12")).toBe("");
  });
  it("the server searches the board's channel too, checked against the board list; the page passes the board and opens results there", () => {
    const router = read("server/opsChatRouter.ts");
    expect(router).toContain(".input(z.object({ query: z.string().max(100), board: z.enum(boardRooms.BOARD_ROOM_KEYS).optional() }))");
    const slack = read("server/commandChatSlack.ts");
    expect(slack).toContain("const rooms = Array.from(new Set([COMMAND_CHANNEL, ...(input.board ? [input.board] : [])]));");
    expect(slack).toContain("channel: row.dmThread ? null : row.channel ?? null,");
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("board={roomChannel as BoardRoomChannel | null}");
    expect(page).toContain("const elsewhere = layout === \"board\" ? searchResultLink(result, roomChannel ?? COMMAND_BOARD_KEY) : null;");
    expect(page).toContain("if (elsewhere) { showBoard(elsewhere, navigate); return; }");
    expect(page).toContain("if (!document.getElementById(`ccc-command-message-${messageId}`) && ++tries < 20) { timer = window.setTimeout(attempt, 100); return; }");
    expect(page).toMatch(/focusCommandMessage\(messageId\);\s*window.history.replaceState/);
  });
});

describe("2. a task card's thread starts with Maya and the card", () => {
  const page = read("client/src/pages/CommandChatExactLive.tsx");
  it("the root of a task-card thread is drawn by TaskThreadRoot (no 'Instinct' name or face), with Maya and the title if the task isn't found", () => {
    expect(page).toContain("if (root && entry.id !== undefined && entry.quickAction === CLAUDE_CUSTOMER_TASK_ACTION && !deleted) {");
    expect(page).toContain('<section className="bb-thread-root-card"><TaskThreadRoot entry={taskEntry} /></section>');
    expect(page).toContain('const title = firstLine(entry.body).trim() || "A customer task";');
    expect(page).toContain("<BoardDelivered name={BOARD_PERSONAS.maya.name} photo={BOARD_PERSONAS.maya.photo} time={feedTime(entry.ts)} line={card ? null : title}>{card}</BoardDelivered>");
  });
  it("the Threads page gives the thread the task list, so the card draws there too", () => {
    const threads = read("client/src/pages/BaseboardThreads.tsx");
    expect(threads).toMatch(/<ClaudeCustomerTasksProvider callerId="" onOpenConversation=\{openTaskConversation\}>\s*<StandaloneBoardThread /);
  });
  it("the root post has one column (no empty face space)", () => {
    const css = read("client/src/baseboard/thread-posts.css");
    expect(css).toContain(".bb-root .ccc-live-thread-entry.is-task-root,");
    // Maya's face stays small (42px), never the whole width (the "big face" the owner saw).
    expect(css).toContain(".bb-root .ccc-live-thread-entry.is-task-root .bb-delivered-avatar { position: relative; display: grid; place-items: center; width: 42px; height: 42px;");
    expect(css).toContain(".bb-root .ccc-live-thread-entry.is-task-root .bb-delivered-avatar img { position: absolute; inset: 0;");
  });
  it("a real task card in a thread has no dark box behind Maya, and threads show no AI tag (owner, 2026-12-28)", () => {
    const css = read("client/src/baseboard/thread-posts.css");
    expect(css).toContain(".bb-root .ccc-live-thread-entry.is-task-root .cct-card.bb-task-delivered { width: 100%; max-width: 760px; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important;");
    expect(read("client/src/pages/CommandChatExactLive.tsx")).not.toContain('<em className="bb-ai-tag">AI</em>');
    expect(read("client/src/baseboard/AgentDoneMessage.tsx")).not.toContain("bb-ai-tag");
  });
});

describe("3. @Grant in a Command Chat task thread", () => {
  const row = (id: number, over: Partial<ChatRow>): ChatRow => ({ id, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Pat",
    authorRole: "office", body: "", quickAction: null, replyToId: null, threadParentId: 1, createdAt: new Date(0), metadata: null, ...over });
  const find = (name: string) => handoffTeammate(name) ?? anyBoardTeammate(name);
  const names = (mates: Teammate[]) => mates.map((mate) => [mate.name, mate.channel]);
  it("before: Maya stays quiet and nobody else answered", () => {
    expect(teammatesToAnswer(row(3, { body: "@Grant can you move this to Friday?" }), { threadRows: [row(1, { threadParentId: null, authorName: "Instinct", authorRole: "agent" })] })).toEqual([]);
  });
  it("now: the teammate @'d answers, with their home board (Grant: schedule; Kai and Sofia from their boards); case doesn't matter", () => {
    expect(names(taggedThreadTeammates(row(3, { body: "@Grant can you move this to Friday?" }), find))).toEqual([["Grant", "schedule"]]);
    expect(names(taggedThreadTeammates(row(3, { body: "@grant please" }), find))).toEqual([["Grant", "schedule"]]);
    expect(names(taggedThreadTeammates(row(3, { body: "@Kai and @Sofia take a look" }), find)).sort()).toEqual([["Kai", "schedule"], ["Sofia", "money-desk"]]);
    expect(names(taggedThreadTeammates(row(3, { body: "@Elena is the card on file?" }), find))).toEqual([["Elena", "payments"]]);
  });
  it("not: Maya (her own rules), people only, an AI's or system line, outside a thread, a board's own chat, a private message", () => {
    expect(taggedThreadTeammates(row(3, { body: "@Maya hi" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "@Sam can you check?" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "thanks Grant" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "@Grant ok", authorRole: "agent", authorName: "Felix" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "@Grant ok", authorRole: "system" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "@Grant ok", threadParentId: null }), find)).toEqual([]);
    // A board's thread answers too now (owner, 2026-12-28, "if i mention grant nothing happens"); a channel that is no board does not.
    expect(names(taggedThreadTeammates(row(3, { body: "@Grant ok", channel: "schedule" }), find))).toEqual([["Grant", "schedule"]]);
    expect(taggedThreadTeammates(row(3, { body: "@Grant ok", channel: "not-a-board" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "@Grant ok", channel: null, dmThread: "a::b" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "a@grant.test" }), find)).toEqual([]);
  });
  it("anyBoardTeammate knows board teammates only", () => {
    expect(anyBoardTeammate("Kai")?.channel).toBe("schedule");
    expect(anyBoardTeammate("@Grant")?.name).toBe("Grant");
    expect(anyBoardTeammate("Maya")).toBeNull();
    expect(anyBoardTeammate("Nobody")).toBeNull();
  });
  it("the step runs after the card-thread step; 'Add teammate' on a Command Chat card accepts board teammates, who then answer", () => {
    const chat = read("server/maya/chat.ts");
    // Owner, 2027-01-01: through the one who-is-it-for check; a board teammate named in a thread keeps their home board's tools.
    expect(chat).toContain("if (!mate && message.threadParentId && BOARD_TEAMMATE_NAMES.includes(name)) {");
    expect(chat).toContain("mate = handoffTeammate(name) ?? anyBoardTeammate(name);");
    expect(chat).toContain("? (event.name === MAYA_NAME ? MAYA_TEAMMATE : anyBoardTeammate(event.name))");
    const router = read("server/opsChatRouter.ts");
    expect(router).toContain("const everyBoardMate = Object.values(BOARD_TEAM_ROSTER).flatMap((board) => board.team.map((member) => member.name));");
    expect(router).toContain('? Array.from(new Set(["Maya", ...everyBoardMate]))');
  });
});

describe("stuck \"Maya is on it…\" under a card (owner, 2026-12-28)", () => {
  const T = Date.UTC(2026, 11, 28, 20, 0, 0);
  const onIt = (cardId: number, at: number) => ({ threadParentId: cardId, role: "agent", from: "Maya", ts: at,
    metadata: JSON.stringify({ agentFollowThrough: { cardId, triggerId: cardId, state: "working", at } }) });
  it("a new \"On it…\" still spins; one older than 15 minutes reads couldn't finish, with no spinner", () => {
    const fresh = followThroughByCard([onIt(9, T - 5 * 60_000)], T).get(9)!;
    expect(followThroughText(fresh)).toEqual({ label: "Maya is on it…", tone: "busy" });
    const stuck = followThroughByCard([onIt(9, T - 50 * 60_000)], T).get(9)!;
    expect(stuck.state).toBe("failed");
    expect(followThroughText(stuck)).toEqual({ label: "Maya couldn't finish this one", tone: "warn" });
    expect(FOLLOW_THROUGH_STUCK_MS).toBe(15 * 60_000);
  });
  it("the every-minute check finishes stuck ones first, even with the switch off", () => {
    const source = read("server/maya/followThrough.ts");
    const check = source.slice(source.indexOf("export async function followThroughNewCards"));
    expect(check.indexOf("await finishStuckClaims(db, nowMs, deps);")).toBeGreaterThan(0);
    expect(check.indexOf("await finishStuckClaims(db, nowMs, deps);")).toBeLessThan(check.indexOf("if (!await deps.switchOn()) return 0;"));
  });
});
