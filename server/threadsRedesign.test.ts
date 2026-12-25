// Threads redesign (owner-approved 2026-12-24 after the demo: "Build it like demo"; "make sure this section is good on
// the real site the list overflows horizontally"). Pure rules plus source checks; screen only, nothing saved is new.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { THREAD_CHANNELS } from "./threadsInbox";
import { boardTone, filterThreads, inTab, pickOpenThread, type ThreadItem } from "../client/src/baseboard/threadsModel";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const item = (parentId: number): ThreadItem => ({
  parentId, channel: "schedule", boardLabel: "Schedule", boardHref: `/admin/boards/schedule?thread=${parentId}`, title: `Thread ${parentId}`, parentFrom: "Jo Park", parentAi: false,
  parentTs: 1, replyCount: 1, lastReply: null, lastActivityTs: 1, participants: ["Jo Park"], unread: false, newCount: 0, inIt: true, following: true, mentioned: false,
  mine: true, waitingOnMe: false, working: null,
});

describe("which thread is open", () => {
  const all = [item(1), item(2), item(3), item(4)];
  const shown = [item(1), item(2), item(3)]; // 4 is hidden by the tab or filter

  it("opens the first thread when nothing is open (no empty 'Pick a thread' screen)", () => {
    expect(pickOpenThread(shown, all, null)).toBe(1);
  });
  it("keeps the open thread while it is in the list", () => {
    expect(pickOpenThread(shown, all, 3)).toBe(3);
  });
  it("moves to the first thread when a tab or filter hides the open one", () => {
    expect(pickOpenThread(shown, all, 4)).toBe(1);
  });
  it("leaves a linked thread that is not in the list at all, so the page can say so", () => {
    expect(pickOpenThread(shown, all, 99)).toBe(99);
  });
  it("nothing to open in an empty list", () => {
    expect(pickOpenThread([], all, null)).toBeNull();
  });
});

describe("read / unread like Slack (no Done)", () => {
  const unread = { ...item(1), unread: true, newCount: 2 };
  const read = item(2);
  it("Unread shows followed threads with new replies; All shows read and unread alike", () => {
    expect(inTab(unread, "unread")).toBe(true);
    expect(inTab(read, "unread")).toBe(false);
    expect(inTab({ ...unread, following: false }, "unread")).toBe(false);
    expect([unread, read].every((thread) => inTab(thread, "all"))).toBe(true);
  });
  it("the open thread stays in Unread after opening it marks it read (it does not vanish under you)", () => {
    expect(filterThreads([unread, read], "unread", "all", "").map((t) => t.parentId)).toEqual([1]);
    expect(filterThreads([unread, read], "unread", "all", "", 2).map((t) => t.parentId)).toEqual([1, 2]);
    expect(filterThreads([unread, read], "unread", "schedule", "", 2).map((t) => t.parentId)).toEqual([1, 2]);
    expect(filterThreads([unread, read], "unread", "sales", "", 2)).toEqual([]);
  });
});

describe("board colours", () => {
  it("every board has its own colour; unknown boards use the Baseboard green", () => {
    const colours = THREAD_CHANNELS.map((channel) => boardTone(channel).color);
    expect(new Set(colours).size).toBe(THREAD_CHANNELS.length);
    expect(boardTone("not-a-board")).toEqual(boardTone("command"));
  });
});

describe("Threads page (source checks)", () => {
  const page = read("client/src/pages/BaseboardThreads.tsx");
  const css = read("client/src/baseboard/threads-page.css").replace(/\/\*[\s\S]*?\*\//g, "");

  it("the Slack way: opening marks read; only Mark unread, on read threads (above the open thread and on each card); no Done", () => {
    expect(page).toContain('{thread.unread ? null : <button type="button" className="th-btn th-read-btn" onClick={onUnread}>Mark unread <kbd>U</kbd></button>}');
    expect(page).toContain('{thread.unread ? null : <button type="button" className="th-quick-read" title="Mark unread (U)" onClick={onUnread}>Mark unread</button>}');
    expect(page).toContain("<ThreadBar thread={open} onFollow={() => toggleFollow(open)} onUnread={() => markUnread(open)} />");
    expect(page).toContain("setRead.mutate({ parentId: thread.parentId, read: false }");
    expect(page).toContain("<ReadMarker parentId={open.parentId} onChanged={refresh} />");
    expect(page).not.toMatch(/setThreadDone|Mark done|>Mark read|"Mark read|Undo|Reopen/);
  });

  it("opens the first thread by itself, except on a phone or after you closed it", () => {
    expect(page).toContain("const pick = pickOpenThread(ordered, threads, openId);");
    expect(page).toContain("if (list.isLoading || !autoOpen.current || narrowScreen()) return;");
    expect(page).toContain('window.matchMedia("(max-width: 720px)")');
    expect(css).toContain("@media (max-width: 720px)");
  });

  it("keys: J / K move, U unread, F follow; not while typing", () => {
    expect(page).toContain('if (key === "j" && rows[index + 1])');
    expect(page).toContain('else if (key === "u" && thread) { event.preventDefault(); unreadIt(thread); }');
    expect(page).toContain('else if (key === "f" && thread) { event.preventDefault(); follow(thread); }');
    expect(page).toContain('target?.closest("textarea, input, select, [contenteditable=\'true\']")');
  });

  it("the ring only moves when the open card's place changes (no render loop on refresh)", () => {
    expect(page).toContain("current.shown && current.top === top && current.height === height ? current : { top, height, shown: true }");
  });

  it("the tabs wrap instead of scrolling sideways, and the list never scrolls sideways", () => {
    expect(css).toMatch(/\.bb-root \.th-tabs \{[^}]*flex-wrap: wrap;/);
    expect(css).not.toMatch(/\.bb-root \.th-tabs \{[^}]*overflow-x: auto/);
    expect(css).toMatch(/\.bb-root \.th-tabs button \{[^}]*white-space: nowrap;/);
    expect(css).toMatch(/\.bb-root \.th-rows \{[^}]*overflow-x: hidden;/);
    expect(css).toMatch(/\.bb-root \.th-bar \{[^}]*flex-wrap: wrap;/);
  });

  it("movement is off for anyone who asks their computer to reduce motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(page).toContain('window.matchMedia("(prefers-reduced-motion: reduce)").matches');
  });

  it("the open thread is still the boards' own thread pane, so replying works as before", () => {
    expect(page).toContain("<StandaloneBoardThread parentId={open.parentId} channel={open.channel}");
    expect(page).toContain("<ReadMarker parentId={open.parentId} onChanged={refresh} />");
  });
});
