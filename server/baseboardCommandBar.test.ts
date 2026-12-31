// Top bar "Command bar" (owner-approved 2026-12-22, "Build option B" / "Approve top bar"; owner: no page name).
// One search in the middle (texts, customers, boards, pages and, on a board, its messages), Leads / Tasks counters on
// the right, then AI Calls, team availability, notifications and the account menu. Every button opens what it did before.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { counterLabel, goToRows, isSearchShortcut, shortcutHint, shortcutOnPage } from "../client/src/baseboard/commandBarModel";
import { BB_BOARDS } from "../client/src/baseboard/shellModel";

const root = resolve(__dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const SHELL = read("client/src/baseboard/BbShell.tsx");
const UTILITY = read("client/src/baseboard/BbUtility.tsx");
const SEARCH = read("client/src/baseboard/BoardTexts.tsx");
const LAYOUT = read("client/src/baseboard/CommandBoardLayout.tsx");
const CHAT = read("client/src/pages/CommandChatExactLive.tsx");
const SLACK = read("client/src/components/CommandChatSlack.tsx");
const header = SHELL.slice(SHELL.indexOf('<header className="bb-utility">'), SHELL.indexOf("</header>"));

describe("command bar rules", () => {
  it("Go to: every board with nothing typed; matching boards and pages when typing, # ignored, at most 6", () => {
    expect(goToRows("").map((row) => row.href)).toEqual(BB_BOARDS.map((board) => board.href));
    expect(goToRows("  ").every((row) => row.kind === "board")).toBe(true);
    const pay = goToRows("pay");
    expect(pay.map((row) => row.label)).toEqual(expect.arrayContaining(["Payments", "Payroll"]));
    expect(pay.find((row) => row.label === "Payroll")).toMatchObject({ kind: "page", href: "/admin/payroll-board" });
    expect(goToRows("#pay")).toEqual(pay);
    expect(goToRows("a").length).toBeLessThanOrEqual(6);
    expect(goToRows("zzzz")).toEqual([]);
  });

  it("⌘K / Ctrl+K opens the search, but not with Shift or Alt, and not on Bookings (it has its own ⌘K)", () => {
    const key = (over: Partial<KeyboardEvent>) => ({ key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });
    expect(isSearchShortcut(key({ metaKey: true }))).toBe(true);
    expect(isSearchShortcut(key({ ctrlKey: true, key: "K" }))).toBe(true);
    expect(isSearchShortcut(key({}))).toBe(false);
    expect(isSearchShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isSearchShortcut(key({ metaKey: true, altKey: true }))).toBe(false);
    expect(isSearchShortcut(key({ metaKey: true, key: "j" }))).toBe(false);
    expect(shortcutOnPage("bookings")).toBe(false);
    expect(shortcutOnPage("leads")).toBe(true);
    expect(shortcutOnPage(null)).toBe(true);
    expect(shortcutHint("MacIntel")).toBe("⌘K");
    expect(shortcutHint("Win32")).toBe("Ctrl K");
  });

  it("counters read '3 tasks', '1 lead', 'Tasks' when none, 99+ above 99", () => {
    expect(counterLabel(3, "task", "tasks")).toBe("3 tasks");
    expect(counterLabel(1, "lead", "leads")).toBe("1 lead");
    expect(counterLabel(0, "task", "tasks")).toBe("Tasks");
    expect(counterLabel(140, "lead", "leads")).toBe("99+ leads");
  });
});

describe("command bar wiring", () => {
  it("no page name; one search, then Leads, Tasks, AI Calls, availability, notifications and the account menu", () => {
    expect(header).not.toContain("bb-utility-title");
    expect(SHELL).not.toContain("pageTitle");
    expect(header.match(/<CommandSearch /g)).toHaveLength(1);
    expect(SHELL).not.toContain("UtilitySearch");
    expect(UTILITY).not.toContain("UtilitySearch");
    expect(UTILITY).not.toContain("BbSidePanel");
    expect(CHAT).not.toContain('const boardSearch = ');
    expect(CHAT).toContain('const headerTools = <><button type="button" className={`ccc-header-tool-button ${teamSearchOpen ? "is-on" : ""}`} aria-label="Search team chat"');
    // The account circle opens the same menu as before (same OwnerMenu, compact look only).
    expect(SHELL).toContain("<OwnerMenu name={myName} compact />");
    expect(SHELL).toContain("aria-label={`${name || \"Signed in\"}: account menu`}");
  });

  it("on a board, 'Search board messages' opens the same team message search with the words already typed", () => {
    expect(SEARCH).toContain("Search board messages");
    expect(LAYOUT).toContain("onSearchMessages={props.onSearchMessages}");
    expect(CHAT).toContain("const searchBoardMessages = (words: string) => { setTeamSearchWords(words); setTeamSearchOpen(true); };");
    expect(CHAT).toContain("<TeamChatSearchPanel key={teamSearchWords} startWords={teamSearchWords}");
    expect(SLACK).toContain('startWords = ""');
    expect(SLACK).toContain("useState(startWords)");
  });

  it("the search only reads: same read-only lookups, nothing sent or saved", () => {
    expect(SEARCH).toContain("trpc.leads.searchCsInbox.useQuery");
    expect(SEARCH).toContain("trpc.opsChat.searchCustomers.useQuery(");
    expect(SEARCH).not.toMatch(/useMutation|\.mutate\(|mutateAsync/);
    expect(SEARCH).toContain("isSearchShortcut(");
  });

  it("Leads and Tasks counters keep their buttons and panels; a red dot shows when something is urgent", () => {
    expect(UTILITY).toContain('<button type="button" className={`bb-tasksbtn${active ? " is-active" : ""}`}');
    expect(UTILITY).toContain("const urgent = openTasks.some((task) => taskUrgency(task.title ?? \"\").urgent);");
    expect(UTILITY).toContain('<i className={`bb-counter-dot${ringing ? " is-urgent" : ""}`} aria-hidden="true" />');
    expect(SHELL).toContain("<UtilityLeadsButton onOpen={() => toggleCardList(\"leads\")} active={cardList === \"leads\" || leadsOpen}");
    expect(read("client/src/baseboard/BoardLeadsRuntime.tsx")).toContain("extra={<button type=\"button\" onClick={() => { onCloseList(); onOpen(); }}>All leads</button>}");
  });

  it("styles stay inside Baseboard; the top bar keeps its 48px height (panels open below it)", () => {
    const css = read("client/src/baseboard/baseboard-utility.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const heads = Array.from(css.matchAll(/([^{}]+)\{/g)).map((m) => m[1].trim()).filter((h) => !h.startsWith("@") && !/^(from|to|\d+%)/.test(h));
    expect(heads.flatMap((h) => h.split(",").map((s) => s.trim())).filter((s) => !s.startsWith(".bb-root"))).toEqual([]);
    expect(read("client/src/baseboard/baseboard.css")).toMatch(/\.bb-root \.bb-utility \{[^}]*flex: 0 0 48px;/);
  });
});
