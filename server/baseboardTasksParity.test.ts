// Baseboard Tasks — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of Command Chat's Tasks tab disappears from the Tasks page.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE = read("client/src/pages/BaseboardTasks.tsx");
const TASKS = read("client/src/components/ClaudeCustomerTasks.tsx");
const CHAT = read("client/src/pages/CommandChatExactLive.tsx");
const MODEL = read("client/src/baseboard/utilityModel.ts");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const SECTION = PARITY.slice(PARITY.indexOf("## Tasks (`/admin/tasks`)"), PARITY.indexOf("## Customers (`/admin/customers`)"));

const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["The same task list as Command Chat's Tasks tab", [[PAGE, "<ClaudeCustomerTasksProvider callerId={String(agent.id)}"], [CHAT, "<ClaudeCustomerTasksProvider callerId={String(agentMe.id)}"], [PAGE, "const context = useCustomerTasks();"]]],
  ["Open / Mine / Done views (as status filters plus \"Only mine\")", [[PAGE, "customerTaskIsMine(row.task, context.callerId)"], [PAGE, ">Only mine</label>"], [MODEL, "{ key: \"confirmed\", label: \"Confirmed\" }"], [MODEL, "if (task.status === \"done\") return \"completed\";"]]],
  ["Refresh, and the \"could not be refreshed\" message", [[PAGE, "aria-label=\"Refresh tasks\" onClick={context.refresh}"], [PAGE, "Tasks could not be refreshed."], [TASKS, "Tasks could not be refreshed."]]],
  ["Open a task in the task popup: Claim, Take over, Mark done", [[PAGE, "<CustomerTaskPopup task={opened} open"], [TASKS, "export function CustomerTaskPopup("], [TASKS, "{open && <TaskCard task={task} callerId={context.callerId} pending={context.pendingIds.has(task.id)} actions={context.actions} defaultExpanded"], [TASKS, "\"Take over\"}</button>}"], [TASKS, ">Mark done</button>}"]]],
  ["Booking changes: approve, edit or dismiss in the popup", [[PAGE, "trpc.claudeCustomerTasks.bookingActionVersions.useQuery(undefined"], [PAGE, "Open one to approve, edit or dismiss it."], [PAGE, "Review &amp; approve</button>"]]],
  ["Open the customer's conversation from a task", [[PAGE, "onOpenConversation={openTaskConversation}"], [PAGE, "const href = taskConversationHref(task);"], [read("client/src/baseboard/utilityModel.ts"), "customerHref(task.customerPhone, task.customerName || \"Customer\", \"messages\")"]]],
  ["Loading and empty messages", [[PAGE, "Loading tasks…"], [PAGE, "\"No tasks yet.\""], [PAGE, "Nothing waiting for approval."]]],
  ["Approvals tab: tasks with a booking change waiting for staff", [[PAGE, "Approvals · {approvals.length}"], [PAGE, "rows.filter((row) => row.status === \"approval\")"]]],
  ["Date and type (SMS / Phone call / AI call / Email) filters, and the four counts", [[PAGE, "aria-label=\"Task date\""], [PAGE, "aria-label=\"Filter by type\""], [PAGE, "<span>Total tasks</span>"], [PAGE, "<span>Needs attention</span>"]]],
];

describe("Baseboard Tasks — no lost functions (PARITY.md)", () => {
  it("every Kept and Added function in the checklist is there", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const [source, snippet] of evidence) expect(source, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist and PARITY.md list the same functions", () => {
    const rows = [...SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((match) => match[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
  });

  it("writes nothing new: every action is the existing task action", () => {
    expect(PAGE).not.toMatch(/useMutation/);
  });
});
