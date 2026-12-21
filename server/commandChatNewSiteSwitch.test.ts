// "Switch to new site" button and 30-minute reminder popup on Command Chat (owner-approved 2026-12-21). Offline checks.
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The vitest server config compiles JSX with the classic transform; make React visible before the component is imported.
(globalThis as any).React = React;

const root = path.resolve(import.meta.dirname, "..");
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), "utf8");

describe("Switch to new site on Command Chat", async () => {
  const mod = await import("../client/src/components/NewSiteSwitch");

  it("goes to the new site's MIB Command board", () => {
    expect(mod.NEW_SITE_PATH).toBe("/admin/boards/mib-command");
    expect(read("client/src/baseboard/boardNav.ts")).toContain('export const COMMAND_BOARD_PATH = "/admin/boards/mib-command";');
    const button = renderToStaticMarkup(React.createElement(mod.NewSiteSwitchButton));
    expect(button).toContain('href="/admin/boards/mib-command"');
    expect(button).toContain("Switch to new site");
  });

  it("shows the reminder a couple of minutes after opening, then 30 minutes after Not now", () => {
    expect(mod.NEW_SITE_FIRST_DELAY_MS).toBe(2 * 60_000);
    expect(mod.NEW_SITE_REMIND_EVERY_MS).toBe(30 * 60_000);
    const now = 1_000_000;
    expect(mod.newSitePromptDueAt(now, null)).toBe(now + 2 * 60_000);
    expect(mod.newSitePromptDueAt(now, now + 30 * 60_000)).toBe(now + 30 * 60_000);
    // A reminder time that has already passed (the page was closed) shows again a couple of minutes after opening.
    expect(mod.newSitePromptDueAt(now, now - 1)).toBe(now + 2 * 60_000);
  });

  it("the popup has Not now and Switch now, and nothing shows before the reminder is due", () => {
    const popup = renderToStaticMarkup(React.createElement(mod.NewSiteSwitchPrompt, { onLater: () => {} }));
    expect(popup).toContain("Try the new site");
    expect(popup).toContain("Not now");
    expect(popup).toContain("Switch now");
    expect(popup).toContain('href="/admin/boards/mib-command"');
    expect(popup).toContain('role="dialog"');
    expect(renderToStaticMarkup(React.createElement(mod.NewSiteSwitchPopup))).toBe("");
  });

  it("appears only on the Command Chat page: after sign-in, never on the new site's board", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    const signIn = page.indexOf("if (!agentMe) return <LoginGate");
    const boardReturn = page.indexOf('if (layout === "board") return');
    const popup = page.indexOf("<NewSiteSwitchPopup />");
    const button = page.indexOf("<NewSiteSwitchButton />");
    expect(signIn).toBeGreaterThan(0);
    expect(boardReturn).toBeGreaterThan(signIn);
    expect(popup).toBeGreaterThan(boardReturn);
    expect(button).toBeGreaterThan(boardReturn);
    expect(page.split("<NewSiteSwitchPopup />")).toHaveLength(2);
    expect(page.split("<NewSiteSwitchButton />")).toHaveLength(2);
    for (const file of ["client/src/pages/BaseboardBoard.tsx", "client/src/pages/BaseboardRoom.tsx", "client/src/baseboard/CommandBoardLayout.tsx"])
      expect(read(file)).not.toContain("NewSiteSwitch");
  });

  it("stores only the next reminder time in this browser and calls no server", () => {
    const source = read("client/src/components/NewSiteSwitch.tsx");
    expect(source).toContain("localStorage");
    expect(source).not.toMatch(/trpc|fetch\(/);
  });
});
