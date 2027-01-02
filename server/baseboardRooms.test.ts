// Baseboard boards (owner, 2026-12-18): "put the numbers next to the boards (new messages), and build out the boards,
// for now put three of the ai that we are using as the top pictures for each of the other boards".
// Offline, invented names only, no database: a small fake stands in for it.
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BOARD_ROOM_KEYS, COUNTED_BOARD_CHANNELS, FIRST_VISIT_WINDOW_MS, UNREAD_COUNT_LIMIT, boardUnreadCounts, isBoardRoomKey, unreadStarts } from "./boardRooms";
import { BB_BOARDS } from "../client/src/baseboard/shellModel";
import { BOARD_TEAMS, boardTeam, boardRoom, newestMessageId, roomDayLabel, roomRows, type RoomMessage } from "../client/src/baseboard/boardRoom";

(globalThis as any).React = React;

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

const NOW = Date.now();
const MESSAGES: RoomMessage[] = [
  { id: 11, ts: NOW - 26 * 3600_000, from: "Avery Stone", role: "office", body: "Yesterday's note", threadParentId: null },
  { id: 12, ts: NOW - 20 * 60_000, from: "Jordan Lake", role: "office", body: "First line\nSecond line", threadParentId: null },
  { id: 13, ts: NOW - 19 * 60_000, from: "Jordan Lake", role: "office", body: "Right after", threadParentId: null },
  { id: 14, ts: NOW - 18 * 60_000, from: "Avery Stone", role: "office", body: "A reply in a thread", threadParentId: 12 },
  { id: 15, ts: NOW - 5 * 60_000, from: "Maya", role: "agent", body: "Invented AI note", threadParentId: null },
];

const calls: Array<{ name: string; input: unknown }> = [];
const mutations: string[] = [];
const FIXTURES: Record<string, unknown> = {
  "agents.me": { id: 1, name: "Test Owner", isAdmin: true, pagePermissions: null },
  "opsChat.listChannelMessages": MESSAGES,
  "opsChat.boardUnreadCounts": { sales: 2, payments: 7 },
  "opsChat.directMessageInbox": [{ agentId: 7, key: "k", name: "Avery Stone", photoUrl: "https://example.com/avery.jpg", unread: 0, lastMessage: null }],
};
function fakeTrpc(path: string[] = []): unknown {
  return new Proxy(() => undefined, {
    get(_target, key: string) {
      if (key === "useQuery") {
        return (input: unknown) => {
          const name = path.join(".");
          calls.push({ name, input });
          return { data: FIXTURES[name], isLoading: false, isError: false, isFetching: false, refetch: () => undefined };
        };
      }
      if (key === "useMutation") return () => { mutations.push(path.join(".")); return { mutate: () => undefined, isPending: false }; };
      if (key === "useUtils" || key === "useContext") return () => fakeTrpc([]);
      return fakeTrpc([...path, key]);
    },
  });
}
vi.mock("@/lib/trpc", () => ({ trpc: fakeTrpc() }));
vi.mock("@/components/AdminPageGuard", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

describe("board list and server", () => {
  it("the server's eight boards are the sidebar's eight boards, in the same order", () => {
    expect([...BOARD_ROOM_KEYS]).toEqual(BB_BOARDS.filter((board) => board.key !== "command").map((board) => board.key));
    expect([...COUNTED_BOARD_CHANNELS]).toEqual(BB_BOARDS.map((board) => board.key));
    expect(isBoardRoomKey("sales")).toBe(true);
    expect(isBoardRoomKey("command")).toBe(false);
    expect(isBoardRoomKey("urgent")).toBe(false);
  });

  it("counting starts after the last message seen, or covers the last day on a first visit", () => {
    const starts = unreadStarts([{ channel: "sales", lastReadMessageId: 40 }, { channel: "command", lastReadMessageId: 900 }], 1_000_000_000);
    expect(starts.sales).toEqual({ afterId: 40 });
    expect(starts.command).toEqual({ afterId: 900 });
    expect(starts.office).toEqual({ since: new Date(1_000_000_000 - FIRST_VISIT_WINDOW_MS) });
    expect(Object.keys(starts)).toEqual([...COUNTED_BOARD_CHANNELS]);
  });

  it("returns a number for every board and stops counting just past 99 (falls back to per-channel numbers if routing can't be read)", async () => {
    const limits: number[] = [];
    let selects = 0;
    let call = 0;
    const db = {
      select: () => {
        selects += 1;
        const first = selects === 1;
        const chain = {
          from: () => chain,
          where: () => (first ? Promise.resolve([{ channel: "sales", lastReadMessageId: 5 }]) : chain),
          limit: (n: number) => { limits.push(n); call += 1; return Promise.resolve(Array.from({ length: call === 1 ? 250 : call - 1 }, (_, i) => ({ id: i }))); },
        };
        return chain;
      },
      insert: () => { throw new Error("must not write"); },
      update: () => { throw new Error("must not write"); },
      delete: () => { throw new Error("must not write"); },
    };
    const identity = { key: "test@example.com", legacyKey: "test", agentId: 1, name: "Test Owner", names: ["Test Owner"], canModerate: true } as any;
    const counts = await boardUnreadCounts(db, identity, 1_000_000_000);
    expect(Object.keys(counts).sort()).toEqual([...COUNTED_BOARD_CHANNELS].sort());
    expect(limits).toEqual(Array(COUNTED_BOARD_CHANNELS.length).fill(UNREAD_COUNT_LIMIT + 1));
    expect(Math.max(...Object.values(counts))).toBeLessThanOrEqual(250);
  });

  it("adds two procedures and leaves the existing ones alone", () => {
    const router = read("server/opsChatRouter.ts");
    const source = read("server/boardRooms.ts");
    expect(router).toContain("boardUnreadCounts: opsChatProcedure.query(");
    expect(router).toContain("channel: z.enum(boardRooms.BOARD_ROOM_KEYS)");
    expect(router).toContain("slackChat.markChannelRead(db, identity, { lastMessageId: input.lastMessageId }, input.channel)");
    // Unchanged: Command Chat's own read marker and the old per-channel counts.
    expect(router).toContain("return slackChat.markChannelRead(db, identity, input);");
    expect(router).toContain('const channels = ["urgent", "dispatch", "general", "cleaners"] as const;');
    // Counts only main messages written by someone else; writes nothing itself (routing saves first boards, see boardRouting.test.ts).
    expect(source).toContain("isNull(opsChatMessages.threadParentId)");
    expect(source).toContain("notInArray(sql`LOWER(${opsChatMessages.authorName})`, myNames)");
    expect(source).not.toMatch(/\.(insert|update|delete)\(/);
  });
});

describe("board page helpers", () => {
  it("finds the eight boards by address, not Command Chat or unknown ones", () => {
    expect(boardRoom("sales")?.label).toBe("Sales");
    expect(boardRoom("same-day-operations")?.label).toBe("Same day operations");
    expect(boardRoom("command")).toBeNull();
    expect(boardRoom("nope")).toBeNull();
    expect(boardRoom(undefined)).toBeNull();
  });

  it("shows main messages oldest first with day lines, groups quick follow-ups, keeps thread replies out", () => {
    const rows = roomRows(MESSAGES, NOW);
    const days = rows.filter((row) => row.kind === "day").map((row) => row.kind === "day" && row.label);
    expect(days).toEqual([roomDayLabel(NOW - 26 * 3600_000, NOW), "Today"]);
    expect(rows[0]!.kind).toBe("day");
    const messages = rows.filter((row) => row.kind === "message");
    expect(messages.map((row) => row.kind === "message" && row.message.id)).toEqual([11, 12, 13, 15]);
    expect(messages.map((row) => row.kind === "message" && row.grouped)).toEqual([false, false, true, false]);
    expect(newestMessageId(MESSAGES)).toBe(15);
    expect(newestMessageId([])).toBe(0);
  });

  it("labels days as Today, Yesterday, or the date", () => {
    const now = new Date(2026, 11, 18, 15, 0).getTime();
    expect(roomDayLabel(new Date(2026, 11, 18, 8, 0).getTime(), now)).toBe("Today");
    expect(roomDayLabel(new Date(2026, 11, 17, 23, 0).getTime(), now)).toBe("Yesterday");
    expect(roomDayLabel(new Date(2026, 11, 15, 9, 0).getTime(), now)).toBe("Tuesday, Dec 15");
  });
});

describe("board page", async () => {
  const { default: BaseboardRoom } = await import("../client/src/pages/BaseboardRoom");
  const page = read("client/src/pages/BaseboardRoom.tsx");
  const layout = read("client/src/baseboard/CommandBoardLayout.tsx");
  const chat = read("client/src/pages/CommandChatExactLive.tsx");

  it("each board is the Command Chat board page with its own key (board routing, owner-approved 2026-12-18)", () => {
    expect(page).toContain('return <CommandChatExactLive key={room.key} layout="board" board={room.key} />;');
    expect(chat).toContain('const boardKey = layout === "board" ? (board ?? COMMAND_BOARD_KEY) : null;');
  });

  it("has the board's name and its own three AI teammates at the top", () => {
    expect(layout).toContain('aria-label={room ? `${room.label} board` : "MIB Command board"}');
    // Since 2026-12-23 the tile also lights up while that agent works (server/workingFaces.test.ts).
    expect(layout).toContain('<span key={member.name} className={`bb-roomface${doing ? " is-working" : ""}`} title={doing ? `${member.name} · ${doing}` : `${member.name} · ${member.role}`}');
    expect(layout).toContain('<img src={member.photo} alt={member.name} />');
    expect(layout).toContain('<strong>{room.label}</strong>');
    expect(layout).toContain('<small>{team.map((member) => member.name).join(" · ")}</small>');
    expect(layout).toContain('activeBoard={room?.key ?? "command"}');
  });

  it("every board has its own team of three (Human resources has two); Same day operations keeps Maya, Felix and Mabel", () => {
    const keys = BB_BOARDS.filter((board) => board.key !== "command").map((board) => board.key);
    expect(Object.keys(BOARD_TEAMS).sort()).toEqual([...keys].sort());
    expect(boardTeam("same-day-operations").map((member) => member.name)).toEqual(["Maya", "Felix", "Mabel"]);
    expect(boardTeam("payments").map((member) => member.role)).toContain("Accountant");
    expect(boardTeam("command")).toEqual([]);
    // Owner, 2026-12-21: Maya sits on every board as its manager, after the board's own team.
    expect(boardTeam("outbound-sales").map(({ name, role }) => `${name}: ${role}`)).toEqual(["Amara: Hiring", "Diego: Payroll", "Maya: Manager"]);
    const teams = keys.map((key) => boardTeam(key).map((member) => member.name).sort().join(","));
    expect(new Set(teams).size).toBe(keys.length);
    for (const key of keys) {
      const team = boardTeam(key);
      // Outbound Sales became Human resources with two agents (owner-approved 2026-12-20). Money Desk has Rafael and Sofia
      // (owner-approved 2026-12-25).
      const size = key === "same-day-operations" || key === "outbound-sales" || key === "money-desk" ? 3 : 4;
      expect(team, key).toHaveLength(size);
      expect(new Set(team.map((member) => member.name)).size, key).toBe(size);
      for (const member of team) expect(member.photo, `${key} ${member.name}`).toBeTruthy();
      if (key !== "same-day-operations") for (const name of ["Felix", "Mabel"]) expect(team.map((member) => member.name), key).not.toContain(name);
      if (key !== "same-day-operations") expect(team.at(-1)?.name, key).toBe("Maya");
    }
    // The same person always has the same picture.
    const photoByName = new Map<string, string>();
    for (const member of Object.values(BOARD_TEAMS).flat()) {
      expect(photoByName.get(member.name) ?? member.photo, member.name).toBe(member.photo);
      photoByName.set(member.name, member.photo);
    }
    expect(photoByName.size).toBe(19);
  });

  it("shows the board's own team chat next to its cards, and types and sends into the board's own channel", () => {
    expect(chat).toContain('{ channel: roomChannel ?? "command" },\n    { enabled: isAuthenticated && Boolean(roomChannel), refetchInterval: liveBoard ? LIVE_BOARD_SAFETY_CHECK_MS : 8_000');
    expect(chat).toContain('channelKey={roomChannel ?? "command"}');
    expect(chat).toContain("{...(roomChannel ? { placeholder: roomPlaceholder(boardLabel(roomChannel)) } : {})}");
    expect(chat).toContain("channel: channelKey,\n      body: localMessage.body,");
    expect(chat).toContain("const typing = useTypingSender(channelKey);");
    expect(chat).toContain('const commandTypers = useTypers(roomChannel ?? "command", backgroundReady);');
  });

  it("marks the board read (its sidebar number) instead of Command Chat's position", () => {
    expect(chat).toContain("markBoardReadAsync({ channel: roomChannel as Parameters<typeof markBoardReadAsync>[0][\"channel\"], lastMessageId: latestRootId })");
    expect(chat).toContain(": markCommandReadAsync({ lastMessageId: latestRootId });");
  });

  it("an unknown board says so instead of breaking", () => {
    const missing = renderToStaticMarkup(React.createElement(BaseboardRoom, { params: { key: "nope" } }));
    expect(missing).toContain("That board doesn");
  });

  it("is routed after Command Chat's own board, and its styles stay inside the board", () => {
    const app = read("client/src/App.tsx");
    const mib = app.indexOf('<Route path={"/admin/boards/mib-command"} component={BaseboardBoard} />');
    const rooms = app.indexOf('<Route path={"/admin/boards/:key"} component={BaseboardRoom} />');
    expect(mib).toBeGreaterThan(0);
    expect(rooms).toBeGreaterThan(mib);
    expect(read("client/src/baseboard/BbShell.tsx")).toContain("trpc.opsChat.boardUnreadCounts.useQuery(");
    const css = read("client/src/baseboard/baseboard-room.css").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const rule of css.split("}").map((part) => part.split("{")[0]!.trim()).filter((selector) => selector && !selector.startsWith("@"))) {
      for (const selector of rule.split(",")) expect(selector.trim(), selector).toMatch(/^\.bb-root \.bb-room/);
    }
  });
});
