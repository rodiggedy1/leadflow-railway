// Same top bar on every Baseboard page (owner, 2026-12-19: "the header on command chat is the same throughout the site.
// should not depend on which page you're on" and "you can click on tasks from any page and get the task bar opening").
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { taskConversationHref } from "../client/src/baseboard/utilityModel";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const SHELL = read("client/src/baseboard/BbShell.tsx");
const UTILITY = read("client/src/baseboard/BbUtility.tsx");
const header = SHELL.slice(SHELL.indexOf('<header className="bb-utility">'), SHELL.indexOf("</header>"));

describe("same top bar on every Baseboard page", () => {
  it("the shell draws the search, Leads, Tasks, AI Calls, team availability, notifications and account menu, in that order, for every page", () => {
    // Command bar (owner-approved 2026-12-22): one search in the middle, your work on the right, no page name.
    const order = ["<CommandSearch ", "<UtilityLeadsButton ", "<UtilityTasksLink ", "<UtilityCallsAndAvailability />", "<UtilityNotifications ", "<OwnerMenu name={myName} compact />"];
    const at = order.map((part) => header.indexOf(part));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // Nothing a page passes can add or remove top-bar icons any more.
    expect(SHELL).not.toContain("utilityExtras");
    expect(UTILITY).toContain('<a className="bb-iconbtn" href={AI_CALLS_HREF} aria-label="Open AI Calls" title="Open AI Calls"><PhoneCall /></a>');
    expect(UTILITY).toContain("<TeamAvailabilityButton />");
  });

  it("no page passes its own top-bar icons", () => {
    const pages = readdirSync(resolve(root, "client/src/pages")).filter((file) => file.endsWith(".tsx"));
    const users = pages.filter((file) => read(`client/src/pages/${file}`).includes("<BbShell") || read(`client/src/pages/${file}`).includes("<CommandBoardLayout"));
    expect(users.length).toBeGreaterThan(10);
    for (const file of users) expect(read(`client/src/pages/${file}`)).not.toMatch(/utilityExtras=/);
  });

  it("the Tasks button opens the tasks panel on every page; the boards keep their own panel", () => {
    expect(SHELL).toContain("<UtilityTasksLink onOpen={() => toggleCardList(\"tasks\")} active={cardList === \"tasks\" || tasksActive} />");
    expect(SHELL).toContain("onOpenAll={() => { setCardList(null); if (!tasksActive) (onOpenTasks ?? toggleOwnTasks)(); }}");
    // Pages other than the boards: the shell opens the same panel, with the same task list and actions.
    expect(SHELL).toContain('<ClaudeCustomerTasksProvider callerId="" onOpenConversation={openTaskConversation}>');
    expect(SHELL).toContain("<BoardTasksPanel onClose={closeOwnTasks} teams={NO_TEAMS} />");
    // One right-hand pane at a time: while tasks are open they take the place of the page's own pane.
    expect(SHELL).toContain("const shownAside = !pageRunsTasks && ownTasksOpen ? (");
    expect(SHELL).toContain(") : aside;");
    expect(SHELL).toContain("{shownAside}");
    expect(SHELL).toContain('${shownAside ? " bb-has-aside" : ""}');
    // The team availability styles load on every page, not only on the boards.
    expect(read("client/src/baseboard/baseboard-utility.css")).toContain(".bb-root .bb-board-utility .ccc-team-availability-button {");
    expect(UTILITY).toContain('import "./baseboard-utility.css";');
    expect(read("client/src/baseboard/baseboard-board.css")).not.toContain(".bb-board-utility");
  });
});

describe("taskConversationHref (open a task's conversation from a page other than Command Chat)", () => {
  const base = { id: 1, customerName: "Invented Person", customerPhone: "+15555550123" } as unknown as CustomerTask;
  it("a text task opens that customer's messages", () => {
    expect(taskConversationHref(base)).toBe("/admin/customers?phone=%2B15555550123&name=Invented+Person&tab=messages");
  });
  it("an email task opens the Emails page; a call task has no conversation to open", () => {
    expect(taskConversationHref({ ...base, email: {} } as unknown as CustomerTask)).toBe("/admin/emails-board");
    expect(taskConversationHref({ ...base, call: {} } as unknown as CustomerTask)).toBeNull();
  });
  it("a text task without a phone number has nothing to open", () => {
    expect(taskConversationHref({ ...base, customerPhone: "" } as unknown as CustomerTask)).toBeNull();
  });
});
