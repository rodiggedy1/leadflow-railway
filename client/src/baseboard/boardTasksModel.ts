// Tasks panel beside Command Chat (owner-approved 2026-12-19, demo "Tasks side panel"): pure helpers (no React) for the
// green edge tab and the sliding panel. The tasks, their Open / Mine / Done lists and every action are the existing
// Command Chat task queue (customerTaskQueues, claim, mark done); this file only decides how each task is shown.
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { isPaymentRecoveryTask } from "@shared/claudeCustomerTasks";

/** The AI teammates whose faces mark a task they handled (owner, 2026-12-19: "put as many ai faces as your design"). */
export type TaskAiFace = "maya" | "felix" | "mabel";

/** Owner-approved 2026-12-19: a task is urgent when the AI starts its title with "Urgent" (tasks have no urgency field).
 *  The tag replaces that word, so "Urgent: Team Luz needs an answer" shows the tag and "Team Luz needs an answer". */
export function taskUrgency(title: string): { urgent: boolean; title: string } {
  const match = /^\s*urgent\b[\s:,.\-–—!]*/i.exec(title);
  if (!match) return { urgent: false, title };
  const rest = title.slice(match[0].length).trim();
  return rest ? { urgent: true, title: rest.charAt(0).toUpperCase() + rest.slice(1) } : { urgent: true, title };
}

/** Last ten digits of a phone number, for matching a task to a cleaning team's number. */
export function phoneKey(phone: string | null | undefined): string {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

/** The team a task came from, when its phone is one of the team text conversations (same match as the team texts). */
export function taskTeamName(task: CustomerTask, teams: ReadonlyMap<string, string>): string | null {
  const key = "email" in task ? "" : phoneKey(task.customerPhone);
  return key ? teams.get(key) ?? null : null;
}

/** Which AI teammate's face a handled task shows: payments go to Mabel (invoicing), cleaning-team and schedule work to
 *  Felix (operations), everything else to Maya (customer care). Display only. */
export function taskAiFace(task: CustomerTask, team: string | null): TaskAiFace {
  const text = `${task.title} ${task.items.map((item) => item.title).join(" ")}`;
  if (isPaymentRecoveryTask(task) || /\b(card|payment|pay|paid|charge[ds]?|refund(ed)?|invoice|receipt|tip)\b/i.test(text)) return "mabel";
  if (team || /\b(team|cleaners?|route|schedul\w*|reschedul\w*|arriv\w*|eta|running late|start time)\b/i.test(text)) return "felix";
  return "maya";
}

/** Who the row shows on the right: the AI teammate that handled it, the staff member who claimed or finished it, or nobody. */
export type TaskWho =
  | { kind: "ai"; face: TaskAiFace }
  | { kind: "person"; id: string; name: string; mine: boolean }
  | { kind: "none" };

export function taskWho(task: CustomerTask, callerId: string, aiHandled: boolean, team: string | null): TaskWho {
  if (aiHandled) return { kind: "ai", face: taskAiFace(task, team) };
  const actor = task.status === "done" ? task.completedBy ?? task.owner : task.owner;
  return actor ? { kind: "person", id: actor.id, name: actor.name, mine: Boolean(callerId) && actor.id === callerId } : { kind: "none" };
}

/** The Open list split the way the demo shows it: tasks that need a person (urgent first, then newest), and tasks an AI
 *  teammate already handled (they stay under Open until staff mark them done, exactly as today). */
export function splitOpenTasks<T extends CustomerTask>(open: readonly T[], aiHandled: (task: T) => boolean): { needPerson: T[]; handledByAi: T[] } {
  const needPerson = open.filter((task) => !aiHandled(task));
  const urgentFirst = [...needPerson].sort((a, b) => Number(taskUrgency(b.title).urgent) - Number(taskUrgency(a.title).urgent));
  return { needPerson: urgentFirst, handledByAi: open.filter((task) => aiHandled(task)) };
}

// Panel redesign (owner-approved 2026-12-20, demo "Tasks panel redesign"): Today first, then Overdue, then the AI team;
// a type icon on the left, a muted detail line, Done shows today's finished tasks. Display only, nothing is saved.

/** A task that still needs a person is overdue once the customer's message is more than a day old. */
export const TASK_OVERDUE_AFTER_MS = 24 * 60 * 60 * 1000;

export function taskOverdue(task: Pick<CustomerTask, "status" | "receivedAt">, now: number): boolean {
  return task.status !== "done" && now - task.receivedAt > TASK_OVERDUE_AFTER_MS;
}

/** Needs a person, split into Today (under a day old) and Overdue; the order inside each group is kept (urgent first). */
export function splitNeedPersonByDay<T extends Pick<CustomerTask, "status" | "receivedAt">>(needPerson: readonly T[], now: number): { today: T[]; overdue: T[] } {
  return { today: needPerson.filter((task) => !taskOverdue(task, now)), overdue: needPerson.filter((task) => taskOverdue(task, now)) };
}

/** The Eastern Time calendar day of a moment (YYYY-MM-DD). */
export function easternDayKey(at: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/** Done today: tasks finished on today's Eastern Time date, newest finished first. */
export function tasksDoneToday<T extends Pick<CustomerTask, "status" | "completedAt" | "id">>(done: readonly T[], now: number): T[] {
  const today = easternDayKey(now);
  return done.filter((task) => task.status === "done" && task.completedAt != null && easternDayKey(task.completedAt) === today)
    .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0) || b.id - a.id);
}

/** The small picture on the left of a row. Tasks have no type, so it is read from the title and to-do items (display only). */
export type TaskKindIcon = "call" | "refund" | "damage" | "reclean" | "bill" | "team" | "calendar" | "note";
export function taskKindIcon(task: CustomerTask, team: string | null): TaskKindIcon {
  if ("call" in task) return "call";
  const text = `${task.title} ${task.items.map((item) => item.title).join(" ")}`;
  if (/\brefund\w*/i.test(text)) return "refund";
  if (/\b(damag\w*|broke|broken|scratch\w*|stain\w*|claim)\b/i.test(text)) return "damage";
  if (/\bre-?clean\w*/i.test(text)) return "reclean";
  if (team) return "team";
  if (isPaymentRecoveryTask(task) || /\b(card|payment|charge[ds]?|invoice|bill\w*|credit|declin\w*|discount|price)\b/i.test(text)) return "bill";
  if (/\b(cleaners?|payroll|team)\b/i.test(text)) return "team";
  if (/\b(reschedul\w*|schedul\w*|cancel\w*|appointment|booking|book|move|date)\b/i.test(text)) return "calendar";
  if (/\b(call|callback|voicemail)\b/i.test(text)) return "call";
  return "note";
}

/** The muted line under the title: the to-do items, unless they only repeat the title. */
export function taskDetailLine(task: Pick<CustomerTask, "title" | "items">, title: string): string {
  const detail = task.items.map((item) => item.title.trim()).filter(Boolean).join(" ");
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return plain(detail) === plain(title) || plain(detail) === plain(task.title) ? "" : detail;
}

/** The numbers on the edge tab and in its hover card. */
export function taskTabSummary<T extends CustomerTask>(open: readonly T[], mine: readonly T[], aiHandled: (task: T) => boolean) {
  const { needPerson, handledByAi } = splitOpenTasks(open, aiHandled);
  return {
    open: open.length,
    urgent: needPerson.filter((task) => taskUrgency(task.title).urgent).length,
    needPerson: needPerson.length,
    mine: mine.length,
    handledByAi: handledByAi.length,
  };
}

/** Up to three different faces for the edge tab: whoever is working on the open tasks (staff who claimed them, and the
 *  AI teammates who handled them), in list order. */
export type TaskFace = Exclude<TaskWho, { kind: "none" }>;
export function taskTabFaces(whos: readonly TaskWho[], limit = 3): TaskFace[] {
  const seen = new Set<string>();
  const out: TaskFace[] = [];
  for (const who of whos) {
    if (who.kind === "none") continue;
    const key = who.kind === "ai" ? `ai:${who.face}` : `p:${who.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(who);
    if (out.length >= limit) break;
  }
  return out;
}

// Closed today (owner-approved demo "Done cards", 2026-12-23): everything closed today, by people and by AI teammates,
// with an AI tag on the teammates' ones and a filter. Display only.
export type ClosedFilter = "all" | "ai" | "people";
/** Closed by an AI teammate (Maya "maya-ai", a board teammate "<name>-ai", Instinct "leadflow-ai"). */
export function closedByAgent(task: Pick<CustomerTask, "status" | "completedBy">): boolean {
  return task.status === "done" && typeof task.completedBy?.id === "string" && /^[a-z]+-ai$/.test(task.completedBy.id);
}
export function filterClosed<T extends Pick<CustomerTask, "status" | "completedBy">>(list: readonly T[], filter: ClosedFilter): T[] {
  return filter === "all" ? [...list] : list.filter((task) => closedByAgent(task) === (filter === "ai"));
}

/** The Tasks button's cards (owner-approved 2026-12-31, "Build the card look"): the latest `limit` open tasks, plus every
 *  task already shown while the list is open (a finished one stays as a slim Done line, it never disappears). Newest first,
 *  the same order as the tasks panel's queue. */
export function taskCardsShown(tasks: readonly CustomerTask[], seen: ReadonlySet<number>, limit = 10): CustomerTask[] {
  const newest = [...tasks].sort((left, right) => right.receivedAt - left.receivedAt || right.id - left.id);
  const ids = new Set([...newest.filter((task) => task.status !== "done").slice(0, limit).map((task) => task.id), ...Array.from(seen)]);
  return newest.filter((task) => ids.has(task.id));
}
