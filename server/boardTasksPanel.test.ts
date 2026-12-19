// Tasks panel beside Command Chat (owner-approved 2026-12-19, demo "Tasks side panel"; opened from the top-bar Tasks button,
// demo option 6, which replaced the edge tab and the top-bar icon on Command Chat). Offline, invented
// data only. Display only: every action is the existing task queue (claim, conversation opener, task popup).
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { phoneKey, splitOpenTasks, taskAiFace, taskTabFaces, taskTabSummary, taskTeamName, taskUrgency, taskWho } from "../client/src/baseboard/boardTasksModel";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const PANEL = read("client/src/baseboard/BoardTasksPanel.tsx");
const LAYOUT = read("client/src/baseboard/CommandBoardLayout.tsx");
const SHELL = read("client/src/baseboard/BbShell.tsx");
const UTILITY = read("client/src/baseboard/BbUtility.tsx");
const CHAT = read("client/src/pages/CommandChatExactLive.tsx");
const CSS = read("client/src/baseboard/baseboard-tasks-panel.css");

const AI = { id: "leadflow-ai", name: "LeadFlow AI" };
let next = 1;
function task(over: Partial<Record<string, unknown>> = {}): CustomerTask {
  const id = next++;
  return {
    id, version: 1, kind: "claude_customer_task", sessionId: 100 + id, customerName: "Jordan Ellis", customerPhone: "+12025550117",
    sourceMessageId: `m-${id}`, sourceText: "The tub in the guest bath wasn't done.", receivedAt: 1_000 + id,
    receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550100", title: "Schedule a re-clean",
    items: [{ id: "i1", title: "Book the re-clean", evidenceQuote: "tub", completedBy: null, completedAt: null }],
    status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
    reply: { text: "Sorry about that!", status: "prepared", providerMessageId: null }, activity: [],
    ...over,
  } as CustomerTask;
}
const handledByAi = (t: CustomerTask) => t.items.every((item) => item.completedBy?.id === AI.id);

describe("tasks panel model", () => {
  it("urgent = the title starts with Urgent; the tag replaces the word", () => {
    expect(taskUrgency("Urgent: Team Luz needs an answer")).toEqual({ urgent: true, title: "Team Luz needs an answer" });
    expect(taskUrgency("URGENT - call back tonight")).toEqual({ urgent: true, title: "Call back tonight" });
    expect(taskUrgency("Urgent")).toEqual({ urgent: true, title: "Urgent" });
    expect(taskUrgency("Urgently needs nothing")).toEqual({ urgent: false, title: "Urgently needs nothing" });
    expect(taskUrgency("Call back about urgent quote")).toEqual({ urgent: false, title: "Call back about urgent quote" });
  });

  it("matches a task to a cleaning team by the last ten digits of its phone; email tasks never match", () => {
    const teams = new Map([[phoneKey("(202) 555-0142"), "Team Ana"]]);
    expect(phoneKey("+1 202-555-0142")).toBe("2025550142");
    expect(phoneKey("555")).toBe("");
    expect(taskTeamName(task({ customerPhone: "+12025550142" }), teams)).toBe("Team Ana");
    expect(taskTeamName(task({ customerPhone: "+12025550199" }), teams)).toBeNull();
    const email = task({ customerPhone: null, sessionId: null, email: { fromEmail: "a@example.com" } });
    expect(taskTeamName(email, teams)).toBeNull();
  });

  it("AI faces: payments → Mabel, cleaning teams and schedules → Felix, everything else → Maya", () => {
    expect(taskAiFace(task({ title: "Card declined for Sam Ortiz" }), null)).toBe("mabel");
    expect(taskAiFace(task({ sourceMessageId: "payment-recovery:1", title: "Follow up" }), null)).toBe("mabel");
    expect(taskAiFace(task({ title: "Answered a cleaner's question" }), null)).toBe("felix");
    expect(taskAiFace(task({ title: "Confirmed a time" }), "Team Ana")).toBe("felix");
    expect(taskAiFace(task({ title: "Appointment confirmed by text" }), null)).toBe("maya");
  });

  it("who: the AI face when the AI handled it, else the person who claimed (or finished) it, else nobody", () => {
    expect(taskWho(task(), "7", false, null)).toEqual({ kind: "none" });
    expect(taskWho(task({ status: "claimed", owner: { id: "7", name: "Priya Shah" } }), "7", false, null)).toEqual({ kind: "person", id: "7", name: "Priya Shah", mine: true });
    expect(taskWho(task({ status: "claimed", owner: { id: "8", name: "Dana Cole" } }), "7", false, null)).toEqual({ kind: "person", id: "8", name: "Dana Cole", mine: false });
    expect(taskWho(task({ status: "done", owner: { id: "8", name: "Dana Cole" }, completedBy: { id: "9", name: "Marco Diaz" } }), "7", false, null))
      .toEqual({ kind: "person", id: "9", name: "Marco Diaz", mine: false });
    expect(taskWho(task({ status: "claimed", owner: { id: "7", name: "Priya Shah" } }), "", false, null)).toMatchObject({ mine: false });
    expect(taskWho(task({ title: "Answered a cleaner's question" }), "7", true, null)).toEqual({ kind: "ai", face: "felix" });
  });

  it("Open splits into Needs a person (urgent first, order kept) and Handled by the AI team", () => {
    const a = task({ title: "Call back about a move-out quote" });
    const b = task({ title: "Urgent: Team Luz needs an answer" });
    const c = task({ title: "Answered a cleaner's question", items: [{ id: "i", title: "Told them the gate code.", evidenceQuote: "q", completedBy: AI, completedAt: 5 }] });
    const d = task({ title: "Add a missed tub" });
    const { needPerson, handledByAi: ai } = splitOpenTasks([a, b, c, d], handledByAi);
    expect(needPerson.map((t) => t.id)).toEqual([b.id, a.id, d.id]);
    expect(ai.map((t) => t.id)).toEqual([c.id]);
    expect(taskTabSummary([a, b, c, d], [d], handledByAi)).toEqual({ open: 4, urgent: 1, needPerson: 3, mine: 1, handledByAi: 1 });
  });

  it("the edge tab shows up to three different faces and skips unclaimed tasks", () => {
    const faces = taskTabFaces([
      { kind: "none" }, { kind: "person", id: "8", name: "Dana Cole", mine: false }, { kind: "ai", face: "maya" },
      { kind: "person", id: "8", name: "Dana Cole", mine: false }, { kind: "ai", face: "felix" }, { kind: "ai", face: "mabel" },
    ]);
    expect(faces).toEqual([{ kind: "person", id: "8", name: "Dana Cole", mine: false }, { kind: "ai", face: "maya" }, { kind: "ai", face: "felix" }]);
  });
});

describe("tasks panel wiring", () => {
  it("Command Chat only: the top-bar Tasks button (no edge tab, no second icon) opens the panel; other pages keep the Tasks page link", () => {
    expect(LAYOUT).toContain("const tasksAllowed = !room;");
    expect(LAYOUT).not.toContain("BoardTasksTab");
    expect(PANEL).not.toContain("bb-tp-edge");
    expect(UTILITY).toContain('? <button type="button" className={`bb-tasksbtn${active ? " is-active" : ""}`}');
    expect(UTILITY).toContain('<BbIcon name="tasks" /><span>Tasks</span>{open ? <b>{open > 99 ? "99+" : open}</b> : null}');
    // One tasks control on Command Chat: the shell renders a single UtilityTasksLink, which is either the button or the icon.
    expect(SHELL.match(/<UtilityTasksLink/g)).toHaveLength(1);
    expect(LAYOUT).toContain("onOpenTasks={tasksAllowed ? toggleTasks : undefined} tasksOpen={tasksOpen}");
    expect(SHELL).toContain("<UtilityTasksLink onOpen={onOpenTasks} active={tasksOpen} />");
    expect(UTILITY).toContain(': <a className="bb-iconbtn" href={TASKS_HREF} title="Tasks and approvals" aria-label={label}>{content}</a>;');
    expect(read("client/src/baseboard/shellModel.ts")).toContain('{ key: "tasks", label: "Tasks", href: "/admin/tasks", icon: "tasks" }');
  });

  it("one right-hand pane at a time: tasks while open, else the thread or private message; a new thread closes tasks", () => {
    expect(LAYOUT).toContain("aside={tasksOpen ? (\n        <BoardTasksPanel onClose={closeTasks} teams={teams} />\n      ) : props.sidePanel ? (");
    expect(LAYOUT).toContain("if (hasSidePanel && !hadSidePanel.current) setTasksOpen(false);");
  });

  it("uses the existing task queue and actions; nothing new is saved", () => {
    expect(PANEL).toContain("const queues = useMemo(() => customerTaskQueues(context.tasks, context.callerId)");
    expect(PANEL).toContain("context.actions.claim(task.id, expectedOwnerId)");
    expect(PANEL).toContain("onClick={() => claim(task.owner!.id)}");
    expect(PANEL).toContain("context.onOpenConversation!(task)");
    expect(PANEL).toContain("<CustomerTaskPopup task={popupTask} open onOpenChange=");
    expect(PANEL).toContain("onClick={context.refresh}");
    expect(PANEL).toContain("const aiHandled = (task: CustomerTask) => instinctHandledAt(task) !== null;");
    expect(PANEL).not.toContain("actions.completeItem(");
    expect(PANEL).not.toMatch(/trpc\./);
  });

  it("quick close (owner, 2026-12-19): Looks good closes in one click; Mark done shows only the small confirm box", () => {
    // Unclaimed tasks are claimed to you first; a task the AI claimed is taken over; nothing else changes on the server.
    expect(PANEL).toContain('if (task.status === "unclaimed") await context.actions.claim(task.id);');
    expect(PANEL).toContain("else if (!mine && ownerId) await context.actions.claim(task.id, ownerId);");
    expect(PANEL).toContain("await context.actions.complete(task.id, closeNote);");
    // A teammate's task still needs Take over first: only unclaimed, your own, or an AI-handled task the AI claimed can close.
    expect(PANEL).toContain('&& (task.status === "unclaimed" || mine || (handled && task.status === "claimed" && ownerId === LEADFLOW_AI_ACTOR.id));');
    expect(PANEL).toContain('{handled && canClose ? <button type="button" className="is-primary" disabled={pending} title="Close this task" onClick={looksGood}>');
    expect(PANEL).toContain('onClick={looksGood}');
    expect(PANEL).toContain("const looksGood = () => { setError(\"\"); void close(\"\").catch(() => setError(failed)); };");
    // Mark done: the existing completion box (tick box + optional note), in a small dialog, not the whole task.
    expect(PANEL).toContain("<TaskCompletionConfirm task={task} note={note} pending={pending} error={closeError} allowed={canClose}");
    expect(PANEL).toContain("void close(note.trim()).then(() => setConfirming(false), () => setCloseError(failed));");
  });

  it("faces: customer or team portrait on the left, staff photo or AI face on the right, dashed circle when unclaimed", () => {
    expect(PANEL).toContain("<img src={customerPortraitFor(name || contact || String(task.id))} alt=\"\" />");
    expect(PANEL).toContain("const photo = photoFor(who.name);");
    expect(PANEL).toContain("const persona = BOARD_PERSONAS[who.face];");
    expect(PANEL).toContain('className="bb-tp-unclaimed"');
    expect(PANEL).toContain('{team ? <span className="bb-tp-team">Team</span> : null}');
    expect(PANEL).toContain('{urgent ? <span className="bb-tp-urgent">Urgent</span> : null}');
  });

  it("Command Chat passes the team text numbers", () => {
    expect(CHAT).toContain('.map((conversation) => [phoneKey(conversation.leadPhone), smsConversationName(conversation)] as const)), [teamConversationList]);');
    expect(CHAT).toContain("teamPhones={teamPhones}");
  });

  it("styles: scoped to the Baseboard shell, green Tasks button while open, phone-width overlay", () => {
    const selectors = CSS.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((block) => block.split("{")[0]!.trim())
      .filter((head) => head && !head.startsWith("@") && !/^\d+%$/.test(head)).flatMap((head) => head.split(",").map((part) => part.trim()));
    expect(selectors.length).toBeGreaterThan(30);
    for (const selector of selectors) expect(selector).toMatch(/^\.bb-root[ .]/);
    expect(CSS).toContain(".bb-root .bb-tasksbtn.is-active { border-color: #315a49; background: #315a49; color: #ffffff; }");
    expect(CSS).toContain("@media (max-width: 720px)");
    expect(CSS).not.toContain("bb-tp-edge");
  });
});
