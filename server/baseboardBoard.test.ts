// Baseboard #mib-command board (owner, 2026-12-18): route, sidebar link, the board pill's people line, and styles kept
// inside the board. Offline, no data; invented names only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BB_BOARDS } from "../client/src/baseboard/shellModel";
import { BOARD_NAME, COMMAND_BOARD_HREF, boardPeopleLabel } from "../client/src/baseboard/commandBoard";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const APP = read("client/src/App.tsx");
const SHELL = read("client/src/baseboard/BbShell.tsx");
const CSS = read("client/src/baseboard/baseboard-board.css");
const THREADS = read("client/src/components/AllThreadsPanel.tsx");
const CHAT = read("client/src/pages/CommandChatExactLive.tsx");

const selectorsOf = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "").split("}")
  .map((block) => block.split("{")[0]).join(",").split(",").map((part) => part.trim()).filter(Boolean);

describe("Baseboard #mib-command board", () => {
  it("has its own page and route; Command Chat keeps its route", () => {
    expect(COMMAND_BOARD_HREF).toBe("/admin/boards/mib-command");
    // Smooth boards (owner, 2026-12-20): the board page loads through boardNav so it can be fetched ahead of a click.
    expect(APP).toContain("const BaseboardBoard = BoardCommandPage;");
    expect(read("client/src/baseboard/boardNav.ts")).toContain("export const BoardCommandPage = preloadableLazy(() => import(\"@/pages/BaseboardBoard\"));");
    expect(APP).toContain("<Route path={\"/admin/boards/mib-command\"} component={BaseboardBoard} />");
    expect(APP).toMatch(/path=\{?"\/admin\/command-chat"/);
  });

  it("the sidebar's Command Chat board (was mib-command) opens the board; the other boards open their own rooms", () => {
    expect(BB_BOARDS.find((board) => board.key === "command")?.href).toBe(COMMAND_BOARD_HREF);
    for (const board of BB_BOARDS.filter((item) => item.key !== "command")) expect(board.href, board.key).toBe(`/admin/boards/${board.key}`);
    expect(BB_BOARDS.find((board) => board.key === "command")?.label).toBe(BOARD_NAME);
    expect(BOARD_NAME).toBe("Command Chat");
    expect(SHELL).toContain("href={board.href}");
    expect(SHELL).toContain("aria-current={board.key === activeBoard ? \"page\" : undefined}");
  });

  // Owner, 2026-12-25: Money Desk is a board, "AFTER SALES".
  it("boards list is the owner's list, in order (owner, 2026-12-18; Marketing then changed to Payments)", () => {
    expect(BB_BOARDS.map((board) => board.label)).toEqual([
      "Command Chat", "Announcements", "Same day operations", "Sales", "Money Desk", "Renewals", "Payments", "Schedule", "Human resources", "Quality control",
    ]);
    expect(new Set(BB_BOARDS.map((board) => board.key)).size).toBe(BB_BOARDS.length);
  });

  it("the people line counts everyone and who is here (online or on a call)", () => {
    expect(boardPeopleLabel([])).toBe("0 people · 0 online");
    expect(boardPeopleLabel([{ presence: "online" }])).toBe("1 person · 1 online");
    expect(boardPeopleLabel([{ presence: "online" }, { presence: "on-call" }, { presence: "away" }, { presence: "offline" }])).toBe("4 people · 2 online");
  });

  it("keeps every team face (none hidden), so each person's performance stays one click away", () => {
    expect(CSS).not.toMatch(/presence-agent:nth-child/);
  });

  it("keeps its styles inside the board: every rule is under .bb-root or the board's own threads-panel class", () => {
    const selectors = selectorsOf(CSS);
    expect(selectors.length).toBeGreaterThan(100);
    for (const selector of selectors) expect(selector).toMatch(/^(\.bb-root[ .]|\.bb-board-threads[ .])/);
    for (const selector of selectors.filter((item) => item.startsWith(".bb-root"))) expect(selector).toMatch(/^\.bb-root( \.bb-board| \.bb-feed:has\(> \.bb-board\)|\.bb-board-overlays)/);
  });

  it("the threads panel's extra class is optional and only the board passes it", () => {
    expect(THREADS).toContain("className?: string;");
    expect(THREADS).toContain("${className ? ` ${className}` : \"\"}");
    expect(CHAT).toContain("<AllThreadsPanel className={layout === \"board\" ? \"bb-board-threads\" : undefined}");
  });
});
