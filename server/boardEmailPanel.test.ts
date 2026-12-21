// Board email panel (owner-approved 2026-12-21). Offline: reads source files only, no database, no network.
// On the new boards (MIB Command + the 8 rooms), "Open the email thread" on task cards and "Open email" in the board's
// Tasks panel open the email in the Emails page's right-side panel and stay on the board. The old Command Chat page
// keeps its old email window.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const panel = read("client/src/baseboard/BoardEmailPanel.tsx");
const live = read("client/src/pages/CommandChatExactLive.tsx");
const layout = read("client/src/baseboard/CommandBoardLayout.tsx");
const emailsPage = read("client/src/pages/BaseboardEmails.tsx");

describe("board email panel", () => {
  it("boards open the new panel; the old Command Chat page keeps the old window", () => {
    expect(live).toContain('import { BoardEmailPanel } from "@/baseboard/BoardEmailPanel";');
    expect(live).toContain('selectedEmailThreadId && layout === "board" ? <BoardEmailPanel threadId={selectedEmailThreadId} onClose={closeEmailThread} />');
    expect(live).toContain('selectedEmailThreadId && layout !== "board" ? <ExactEmailWorkspaceOverlay threadId={selectedEmailThreadId}');
    // Only these two places show an email from the board/page state: never both at once.
    expect(live.match(/<BoardEmailPanel /g)?.length).toBe(1);
    expect(live.match(/<ExactEmailWorkspaceOverlay threadId=/g)?.length).toBe(1);
  });

  it("task cards and the board Tasks panel both use the board's open-task handler", () => {
    expect(layout).toContain("<ClaudeCustomerTasksProvider callerId={props.callerId} onOpenConversation={props.openTask}>");
    expect(live).toMatch(/openTask=\{openSmsDrawerFromTask\}/);
  });

  it("uses the same frame and styles as the Emails page panel", () => {
    expect(panel).toContain('import "./baseboard-emails.css";');
    expect(panel).toContain('className="bb-emails-backdrop"');
    expect(panel).toContain('className="ccc-live-email-workspace-modal bb-emails-drawer"');
    expect(panel).toContain("<CommandChatEmailDetail key={threadId} initialThreadId={threadId} onCloseDetail={onClose} detailOnly />");
    expect(emailsPage).toContain("bb-emails-drawer");
    expect(emailsPage).toContain("bb-emails-backdrop");
  });

  it("closes with X, Escape, or a click outside, and never navigates away", () => {
    expect(panel).toMatch(/event\.key === "Escape"\) onClose\(\)/);
    expect(panel).toContain('window.removeEventListener("keydown", onKey)');
    expect(panel).toContain('onMouseDown={onClose}');
    expect(panel).toContain("onMouseDown={(event) => event.stopPropagation()}");
    expect(panel).toContain("onCloseDetail={onClose}");
    expect(panel).not.toMatch(/navigate|setLocation|window\.location|emails-board/);
  });
});
