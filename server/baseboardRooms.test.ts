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

  it("returns a number for every board, reading only, and stops counting just past 99", async () => {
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
    // Counts only main messages written by someone else; never writes.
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
  const html = renderToStaticMarkup(React.createElement(BaseboardRoom, { params: { key: "sales" } }));
  const text = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

  it("has the board's name and its own three AI teammates at the top", () => {
    expect(html).toContain('aria-label="Sales board"');
    expect(html).toMatch(/<div class="bb-board-pill"><strong>Sales<\/strong><small>Rafael · Scarlett · Bloom<\/small><\/div>/);
    expect((html.match(/class="bb-roomface"/g) ?? []).length).toBe(3);
    for (const name of ["Rafael", "Scarlett", "Bloom"]) expect(html).toContain(`alt="${name}"`);
    expect(html).toContain('title="Rafael · Sales lead"');
  });

  it("every board has its own team of three; Same day operations keeps Maya, Felix and Mabel", () => {
    const keys = BB_BOARDS.filter((board) => board.key !== "command").map((board) => board.key);
    expect(Object.keys(BOARD_TEAMS).sort()).toEqual([...keys].sort());
    expect(boardTeam("same-day-operations").map((member) => member.name)).toEqual(["Maya", "Felix", "Mabel"]);
    expect(boardTeam("payments").map((member) => member.role)).toContain("Accountant");
    expect(boardTeam("command")).toEqual([]);
    const teams = keys.map((key) => boardTeam(key).map((member) => member.name).sort().join(","));
    expect(new Set(teams).size).toBe(keys.length);
    for (const key of keys) {
      const team = boardTeam(key);
      expect(team, key).toHaveLength(3);
      expect(new Set(team.map((member) => member.name)).size, key).toBe(3);
      for (const member of team) expect(member.photo, `${key} ${member.name}`).toBeTruthy();
      if (key !== "same-day-operations") for (const name of ["Maya", "Felix", "Mabel"]) expect(team.map((member) => member.name), key).not.toContain(name);
    }
    // The same person always has the same picture.
    const photoByName = new Map<string, string>();
    for (const member of Object.values(BOARD_TEAMS).flat()) {
      expect(photoByName.get(member.name) ?? member.photo, member.name).toBe(member.photo);
      photoByName.set(member.name, member.photo);
    }
    expect(photoByName.size).toBe(19);
  });

  it("shows the board's messages from its own channel, with photos where known", () => {
    expect(calls.find((call) => call.name === "opsChat.listChannelMessages")?.input).toEqual({ channel: "sales" });
    expect(text).toContain("Yesterday's note");
    expect(text).toContain("Right after");
    expect(text).toContain("Invented AI note");
    expect(text).not.toContain("A reply in a thread");
    expect(html).toContain('src="https://example.com/avery.jpg"');
    expect(html).toContain('class="bb-roommsg is-grouped"');
  });

  it("is highlighted in the sidebar with its new-message number, and has a typing box", () => {
    expect(html).toMatch(/href="\/admin\/boards\/sales" class="bb-room has-unread is-active" aria-current="page">.*?<span class="bb-room-unread">2<\/span>/);
    expect(html).toMatch(/href="\/admin\/boards\/payments" class="bb-room has-unread">.*?<span class="bb-room-unread">7<\/span>/);
    expect(html).toContain('placeholder="Message Sales"');
    expect(html).toContain('class="bb-roomsend"');
  });

  it("sends with the existing send, marks the board read, and nothing else", () => {
    const page = read("client/src/pages/BaseboardRoom.tsx");
    expect(page).toContain('send.mutate({ channel: room.key, body, authorName: myName || "MIB Team", authorRole: "office" })');
    expect(page).toContain('event.key === "Enter" && !event.shiftKey');
    expect(new Set(mutations)).toEqual(new Set(["agents.logout", "opsChat.markAllActiveThreadsRead", "opsChat.markBoardRead", "opsChat.sendMessage"]));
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
