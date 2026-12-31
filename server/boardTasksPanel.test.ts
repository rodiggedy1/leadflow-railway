// Tasks panel beside Command Chat (owner-approved 2026-12-19, demo "Tasks side panel"; opened from the top-bar Tasks button,
// demo option 6, which replaced the edge tab and the top-bar icon on Command Chat). Offline, invented
// data only. Display only: every action is the existing task queue (claim, conversation opener, task popup).
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { TASK_OVERDUE_AFTER_MS, easternDayKey, phoneKey, splitNeedPersonByDay, splitOpenTasks, taskAiFace, taskDetailLine, taskKindIcon, taskOverdue, taskTabFaces, taskTabSummary, taskTeamName, taskUrgency, taskWho, tasksDoneToday } from "../client/src/baseboard/boardTasksModel";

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

describe("tasks panel redesign model (owner-approved 2026-12-20)", () => {
  const HOUR = 60 * 60 * 1000;
  const NOW = Date.UTC(2026, 11, 20, 17, 0); // Dec 20, 12:00 PM Eastern

  it("overdue = still open and the customer's message is more than a day old; done tasks are never overdue", () => {
    expect(TASK_OVERDUE_AFTER_MS).toBe(24 * HOUR);
    expect(taskOverdue(task({ receivedAt: NOW - 23 * HOUR }), NOW)).toBe(false);
    expect(taskOverdue(task({ receivedAt: NOW - 24 * HOUR }), NOW)).toBe(false);
    expect(taskOverdue(task({ receivedAt: NOW - 25 * HOUR }), NOW)).toBe(true);
    expect(taskOverdue(task({ status: "claimed", receivedAt: NOW - 49 * HOUR }), NOW)).toBe(true);
    expect(taskOverdue(task({ status: "done", receivedAt: NOW - 49 * HOUR }), NOW)).toBe(false);
  });

  it("Today first, then Overdue, keeping urgent-first order inside each group", () => {
    const oldUrgent = task({ title: "Urgent: Team Luz needs an answer", receivedAt: NOW - 30 * HOUR });
    const newPlain = task({ title: "Call back about a quote", receivedAt: NOW - 2 * HOUR });
    const newUrgent = task({ title: "Urgent: caller wants a manager", receivedAt: NOW - HOUR });
    const oldPlain = task({ title: "Refund date", receivedAt: NOW - 50 * HOUR });
    const { needPerson } = splitOpenTasks([newPlain, oldPlain, oldUrgent, newUrgent], () => false);
    const { today, overdue } = splitNeedPersonByDay(needPerson, NOW);
    expect(today.map((t) => t.id)).toEqual([newUrgent.id, newPlain.id]);
    expect(overdue.map((t) => t.id)).toEqual([oldUrgent.id, oldPlain.id]);
  });

  it("Done today: finished on today's Eastern date (not UTC), newest finished first", () => {
    expect(easternDayKey(Date.UTC(2026, 11, 21, 3, 0))).toBe("2026-12-20"); // 10 PM Eastern on Dec 20
    const morning = task({ status: "done", completedAt: Date.UTC(2026, 11, 20, 13, 0) });
    const lateLastNight = task({ status: "done", completedAt: Date.UTC(2026, 11, 20, 4, 30) }); // 11:30 PM Dec 19 Eastern
    const justNow = task({ status: "done", completedAt: NOW - 60_000 });
    const noTime = task({ status: "done", completedAt: null });
    const open = task({ status: "claimed", completedAt: NOW });
    expect(tasksDoneToday([morning, lateLastNight, justNow, noTime, open], NOW).map((t) => t.id)).toEqual([justNow.id, morning.id]);
  });

  it("type icon from the title and to-do items (display only); calls always show the phone", () => {
    const t = (title: string, item = "Reply to them", over: Partial<Record<string, unknown>> = {}) =>
      task({ title, items: [{ id: "i", title: item, evidenceQuote: "q", completedBy: null, completedAt: null }], ...over });
    expect(taskKindIcon(t("Follow up", "Reply to them", { call: { provider: "vapi" } }), null)).toBe("call");
    expect(taskKindIcon(t("Confirm refund date"), null)).toBe("refund");
    expect(taskKindIcon(t("Oven hood fan damage claim"), null)).toBe("damage");
    expect(taskKindIcon(t("Discount for Dec 21 reclean"), null)).toBe("reclean");
    expect(taskKindIcon(t("Waiting-time pay and tip"), "Team Ana")).toBe("team");
    expect(taskKindIcon(t("Card declined for Sam"), null)).toBe("bill");
    expect(taskKindIcon(t("Question from a cleaner"), null)).toBe("team");
    expect(taskKindIcon(t("Move Friday visit", "Reschedule to Monday"), null)).toBe("calendar");
    expect(taskKindIcon(t("Call back a caller"), null)).toBe("call");
    expect(taskKindIcon(t("Parking question", "Answer where to park"), null)).toBe("note");
  });

  it("detail line = the to-do items, hidden when they only repeat the title", () => {
    const repeat = task({ title: "Book the re-clean", items: [{ id: "i", title: "Book the re-clean.", evidenceQuote: "q", completedBy: null, completedAt: null }] });
    expect(taskDetailLine(repeat, "Book the re-clean")).toBe("");
    const two = task({ title: "Urgent: Kitchen complaint", items: [
      { id: "a", title: "Offer a discount.", evidenceQuote: "q", completedBy: null, completedAt: null },
      { id: "b", title: "Book a reclean.", evidenceQuote: "q", completedBy: null, completedAt: null }] });
    expect(taskDetailLine(two, "Kitchen complaint")).toBe("Offer a discount. Book a reclean.");
  });
});

describe("tasks panel wiring", () => {
  it("every page (owner, 2026-12-19): the top-bar Tasks button (no edge tab, no second icon) opens the panel", () => {
    expect(LAYOUT).not.toContain("tasksAllowed");
    expect(LAYOUT).not.toContain("BoardTasksTab");
    expect(PANEL).not.toContain("bb-tp-edge");
    expect(UTILITY).toContain('<button type="button" className={`bb-tasksbtn${active ? " is-active" : ""}`}');
    // Command bar (owner, 2026-12-22): a counter pill ("3 tasks", red dot when one is urgent); the number bubble stays for phones.
    expect(UTILITY).toContain('<i className={`bb-counter-dot${urgent ? " is-urgent" : ""}`} aria-hidden="true" /><BbIcon name="tasks" />');
    expect(UTILITY).toContain('<span>{counterLabel(open, "task", "tasks")}</span>{open ? <b>{open > 99 ? "99+" : open}</b> : null}');
    // One tasks control: the shell renders a single UtilityTasksLink, always the button. The boards (Command Chat and the
    // eight department boards) run the panel themselves; every other page lets the shell open it.
    expect(SHELL.match(/<UtilityTasksLink/g)).toHaveLength(1);
    expect(LAYOUT).toContain("onOpenTasks={toggleTasks} tasksOpen={tasksOpen}");
    expect(SHELL).toContain("<UtilityTasksLink onOpen={() => toggleCardList(\"tasks\")} active={cardList === \"tasks\" || tasksActive} />");
    expect(SHELL).toContain("onOpenAll={() => { setCardList(null); if (!tasksActive) (onOpenTasks ?? toggleOwnTasks)(); }}");
    expect(UTILITY).not.toContain('href={TASKS_HREF}');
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

  it("redesign (owner-approved 2026-12-20): type icon on the left, staff photo or AI face on the right, Claim on unclaimed rows", () => {
    expect(PANEL).not.toContain("customerPortraitFor");
    // Card look (owner-approved 2026-12-31): the type icon is the card's face.
    expect(PANEL).toContain('face={<span className={`bb-acard-icon${urgent ? " is-urgent" : ""}`} aria-hidden="true"><KindIcon /></span>}');
    expect(PANEL).toContain("const KindIcon = KIND_ICONS[taskKindIcon(task, team)];");
    // Contact as an icon plus the name; the number or address stays on hover.
    expect(PANEL).toContain('<span className="bb-tp-sub" title={[taskChannel(task), contact].filter(Boolean).join(" · ")}><ChannelIcon task={task} /><span>{name}</span>');
    // Claim on the row: same claim action, only for unclaimed tasks that need a person; Claim stays in the opened row too.
    expect(PANEL).toContain('const rowClaim = task.status === "unclaimed" && !handled;');
    expect(PANEL).toContain('{rowClaim ? <button type="button" disabled={pending || !context.callerId} title="Claim this task" onClick={() => claim()}>');
    expect(PANEL).toContain('done={task.status === "done"}');
    expect(PANEL).toContain('{overdue ? "Overdue · " : ""}{taskAge(task.status === "done" && task.completedAt ? task.completedAt : task.receivedAt, now)}');
    expect(PANEL).toContain('{takeOver ? <button type="button" disabled={pending || !context.callerId} title={`Take over from ${task.owner!.name}`} onClick={() => claim(task.owner!.id)}>');
    expect(PANEL).toContain('{canClose || takeOver ? <button type="button" onClick={onPopup}>Open task</button> : null}');
    expect(PANEL).toContain('{!canClose && !takeOver ? <button type="button" onClick={onPopup}>Open task</button> : null}');
    // Groups: Today first (owner: "i would rather the today at the top still"), then Overdue, then the AI team.
    const today = PANEL.indexOf("Today · needs a person");
    const overdue = PANEL.indexOf('<i className="bb-tp-dot" aria-hidden="true" />Overdue');
    const ai = PANEL.indexOf("Handled by the AI team <span>");
    expect(today).toBeGreaterThan(0);
    expect(overdue).toBeGreaterThan(today);
    expect(ai).toBeGreaterThan(overdue);
    // Done today: today's finished tasks, with the Tasks page link for the rest.
    expect(PANEL).toContain('{ key: "done", label: "Closed today" }');
    expect(PANEL).toContain("const lists: Record<CustomerTaskView, CustomerTask[]> = { open: queues.open, mine: queues.mine, done: doneToday };");
    expect(PANEL).toContain("<a href={TASKS_HREF}>See all on the Tasks page</a>");
    expect(PANEL).toContain("const photo = photoFor(who.name);");
    expect(PANEL).toContain("const persona = BOARD_PERSONAS[who.face];");
    expect(PANEL).toContain('const tag = urgent ? <span className="bb-acard-tag is-urgent">Urgent</span> : team ? <span className="bb-acard-tag is-team">Team</span>');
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
