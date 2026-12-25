// Board private-message links (owner, 2026-12-25: "Fix board DM links"). Offline, invented data only.
// The names under Direct messages and the bell's private-message items open that conversation on the Command board
// (by staff number, never email), instead of jumping to the classic Command Chat page.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BOARD_HREF, buildNotices, dmBoardHref, readOpenDm, withoutOpenDm } from "../client/src/baseboard/utilityModel";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

describe("Board private-message links", () => {
  it("builds a board link by staff number and reads it back", () => {
    expect(BOARD_HREF).toBe("/admin/boards/mib-command");
    expect(dmBoardHref(7)).toBe("/admin/boards/mib-command?dm=7");
    expect(readOpenDm("?dm=7")).toBe(7);
    expect(readOpenDm("?thread=4&dm=12")).toBe(12);
    for (const bad of ["", "?dm=", "?dm=0", "?dm=-3", "?dm=1.5", "?dm=lena%40example.com", "?thread=4"]) expect(readOpenDm(bad)).toBeNull();
  });

  it("takes only the dm number off the address", () => {
    expect(withoutOpenDm("?dm=7")).toBe("");
    expect(withoutOpenDm("?thread=4&dm=7")).toBe("?thread=4");
    expect(withoutOpenDm("?thread=4")).toBe("?thread=4");
    expect(withoutOpenDm("")).toBe("");
  });

  it("bell private-message items link to each person on the board; a fixed link still works", () => {
    const T = Date.UTC(2026, 11, 25, 15, 0);
    const people = [
      { key: "lena@example.com", agentId: 7, name: "Lena Staff", photoUrl: null, unread: 1, lastMessage: { body: "Hi", ts: T, mine: false } },
      { key: "kit@example.com", agentId: 9, name: "Kit Noone", photoUrl: null, unread: 0, lastMessage: { body: "Yo", ts: T - 10, mine: false } },
    ];
    const base = { messages: [], threads: [], people, myNames: ["Rosa Prueba"], lastSeenMentionId: 0, photoFor: () => null };
    const linked = buildNotices({ ...base, dmHref: dmBoardHref });
    expect(linked.map((notice) => notice.href)).toEqual(["/admin/boards/mib-command?dm=7", "/admin/boards/mib-command?dm=9"]);
    expect(linked.every((notice) => !notice.href.includes("@"))).toBe(true);
    expect(buildNotices({ ...base, dmHref: "/admin/command-chat" }).map((notice) => notice.href)).toEqual(["/admin/command-chat", "/admin/command-chat"]);
  });

  it("sidebar names and bell use the board links; the board opens the conversation and cleans the address", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("href={dmBoardHref(person.agentId)}");
    expect(shell).not.toContain("<a key={person.agentId} href={COMMAND_CHAT_HREF}");
    // The Command Chat menu item and the + beside Direct messages still go to the classic page.
    expect(shell).toContain('href={COMMAND_CHAT_HREF}><span className="bb-wsmenu-glyph"');
    expect(shell).toContain('<a className="bb-section-add" href={COMMAND_CHAT_HREF}');
    expect(read("client/src/baseboard/BbUtility.tsx")).toContain("dmHref: dmBoardHref,");
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    const start = page.indexOf("const agentId = readOpenDm(locationSearch);");
    expect(start).toBeGreaterThan(0);
    const effect = page.slice(page.lastIndexOf("useEffect(() => {", start), page.indexOf("}, [locationSearch, layout, directInboxData, openDirectMessage]);", start));
    expect(effect).toContain('if (layout !== "board") return;');
    expect(effect).toContain("directInboxData.find((entry) => entry.agentId === agentId)");
    expect(effect).toContain("openDirectMessage(person.key)");
    expect(effect).toContain("withoutOpenDm(window.location.search)");
  });
});
