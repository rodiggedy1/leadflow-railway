import { CLAUDE_CUSTOMER_TASK_ACTION } from "@shared/claudeCustomerTasks";

/**
 * Baseboard boards (owner, 2026-12-18), display only.
 * 1. A text the AI already handled shows as the person's own text AND as Maya's card saying what happened
 *    ("Krystle texted that the team is running about 15 minutes late for Jane's cleaning. I already let Jane know 👍").
 *    The extra "Confirmation reply" card is dropped when Maya's task covers the same text (no third copy).
 * 2. "N new since you were away" when you come back to a board.
 */

const digits = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "").slice(-10);

export type TaskRef = { phone: string; sessionId: number | null; receivedAt: number | null; ts: number };

/** The customer/cleaner phone and time of a task card message on the board (null for anything else). */
export function taskRefFromMessage(message: { quickAction: string | null; metadata: string | null; ts: number }): TaskRef | null {
  if (message.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION) return null;
  try {
    const value = JSON.parse(message.metadata ?? "null") as { task?: { customerPhone?: unknown; sessionId?: unknown; receivedAt?: unknown } } | null;
    const task = value?.task;
    const phone = typeof task?.customerPhone === "string" ? digits(task.customerPhone) : "";
    if (phone.length < 10) return null;
    return {
      phone,
      sessionId: typeof task?.sessionId === "number" ? task.sessionId : null,
      receivedAt: typeof task?.receivedAt === "number" && Number.isFinite(task.receivedAt) ? task.receivedAt : null,
      ts: message.ts,
    };
  } catch { return null; }
}

/** How close a task must be to a text to be "about that text". */
const SAME_TEXT_MS = 10 * 60_000;
const TASK_AFTER_MS = 30 * 60_000;

/** Whether one of these task cards is about this text (same phone, made from it or right after it). */
export function coveredByTask(tasks: readonly TaskRef[], text: { phone: string | null | undefined; ts: number }): boolean {
  const phone = digits(text.phone);
  if (phone.length < 10) return false;
  return tasks.some((task) => task.phone === phone && (
    (task.receivedAt !== null && Math.abs(task.receivedAt - text.ts) <= SAME_TEXT_MS)
    || (task.ts >= text.ts - 2 * 60_000 && task.ts <= text.ts + TASK_AFTER_MS)));
}

/**
 * Which confirmation a reply card is about (owner-approved 2026-12-21: "double posting cards based on just one word"):
 * the confirmation call it answers, else the customer's phone and the cleaning's date. null when neither is known.
 */
export function confirmationThreadKey(metadata: string | null | undefined, phone: string | null | undefined, serviceDate: string | null): string | null {
  try {
    const value = JSON.parse(metadata ?? "null") as { confirmationCallId?: unknown } | null;
    if (typeof value?.confirmationCallId === "number" && Number.isFinite(value.confirmationCallId)) return `call:${value.confirmationCallId}`;
  } catch { /* fall back to the phone and date */ }
  const number = digits(phone);
  return number.length >= 10 && serviceDate ? `phone:${number}:${serviceDate}` : null;
}

export type ConfirmationReplyRef = { id: number; ts: number; key: string | null; text: string; closed: boolean };

/**
 * Replies to the same confirmation make one card on the boards: the newest card lists every reply in order and the older
 * cards show only the customer's text. Once a card is claimed or marked done, a later reply starts a new card, so a new
 * reply is never hidden under a handled one. Display only.
 */
export function confirmationReplyThreads(refs: readonly ConfirmationReplyRef[]): { folded: Set<number>; replies: Map<number, string[]> } {
  const folded = new Set<number>();
  const replies = new Map<number, string[]>();
  const open = new Map<string, ConfirmationReplyRef[]>();
  const groups: ConfirmationReplyRef[][] = [];
  for (const ref of [...refs].sort((a, b) => a.ts - b.ts || a.id - b.id)) {
    if (!ref.key) continue;
    const group = open.get(ref.key);
    if (group && !group[group.length - 1]!.closed) group.push(ref);
    else { const fresh = [ref]; open.set(ref.key, fresh); groups.push(fresh); }
  }
  for (const group of groups) {
    if (group.length < 2) continue;
    const newest = group[group.length - 1]!;
    for (const ref of group.slice(0, -1)) folded.add(ref.id);
    replies.set(newest.id, group.map((ref) => ref.text));
  }
  return { folded, replies };
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name.trim();
/** "Jane Doe at 12 Oak St" → "Jane Doe" (the handled-work notes name the place this way). */
const personAt = (place: string) => place.split(" at ")[0]!.trim();
const possessive = (name: string) => `${name}${/s$/i.test(name) ? "'" : "'s"}`;

export type HandledLine = { line: string; needsStaff: boolean };

/**
 * Maya's line for a card the AI made from a cleaner's text or a customer's YES (server/instinct/instinctHandledWork.ts and
 * cleanerNotices.ts write the title and the notes this reads). null when the card isn't one of those.
 */
export function handledWorkLine(task: { title: string; items: ReadonlyArray<{ title: string; completedAt?: number | null; done?: boolean }> }, who: string): HandledLine | null {
  const title = task.title.trim();
  const needsStaff = /— needs staff$/.test(title);
  const base = title.replace(/\s*— needs staff$/, "");
  const notes = task.items.map((item) => item.title.trim());
  const first = firstName(who);
  const known = ["Cleaner running late: customer texted", "Cleaner arrived: customer texted", "Answered a cleaner's question",
    "Team availability from a cleaner's text", "Appointment confirmed by text", "Appointment confirmed by phone", "Team can't get in"];
  if (!known.includes(base)) return null;
  if (needsStaff) {
    const open = task.items.find((item) => item.done === false || (item.done === undefined && !item.completedAt))?.title.trim() ?? notes[0] ?? "";
    const how = base === "Appointment confirmed by phone" ? "called" : "texted";
    return { line: `${first} ${how} and I need a hand with one thing: ${open.replace(/\.$/, "")}. Can someone take it?`, needsStaff: true };
  }
  for (const note of notes) {
    let match = note.match(/^Texted (.+?) that the team is running about (\d+) minutes behind/);
    if (match) {
      const customer = personAt(match[1]!);
      return { line: `${first} texted that the team is running about ${match[2]} minutes late for ${possessive(customer)} cleaning. I already let ${firstName(customer)} know 👍`, needsStaff: false };
    }
    match = note.match(/^(.+?): the customer already got the "running late" text/);
    if (match) {
      const customer = personAt(match[1]!);
      return { line: `${first} texted that the team is running late for ${possessive(customer)} cleaning. ${firstName(customer)} already got a heads-up a few minutes ago, so I didn't text again.`, needsStaff: false };
    }
    match = note.match(/^(.+?): the team is already marked arrived/);
    if (match) {
      const customer = personAt(match[1]!);
      return { line: `${first} texted about running late, but the team was already marked arrived at ${possessive(customer)}, so I didn't text ${firstName(customer)}.`, needsStaff: false };
    }
    match = note.match(/^Marked .+? arrived at (.+?) and texted the customer that the team has arrived/) ?? note.match(/^Marked .+? arrived at (.+?)\. The customer already got/);
    if (match) {
      const customer = personAt(match[1]!);
      return { line: `${first} texted that the team made it to ${possessive(customer)}. I marked them arrived and let ${firstName(customer)} know 👍`, needsStaff: false };
    }
    match = note.match(/^(.+?) was already marked arrived in the cleaner app/);
    if (match) {
      const customer = personAt(match[1]!);
      return { line: `${first} texted that the team made it to ${possessive(customer)}. They were already marked arrived, so ${firstName(customer)} wasn't texted again.`, needsStaff: false };
    }
    match = note.match(/^Marked (.+?) (off|available) on the schedule: (.+?)\.$/);
    if (match) return { line: `${first} texted that ${match[1]} ${match[2] === "off" ? "is off" : "is available again"} ${match[3]}. I put it on the schedule 👍`, needsStaff: false };
    match = note.match(/^Set (.+?)'s? earliest start to (.+?) on the schedule: (.+?)\.$/);
    if (match) return { line: `${first} texted that ${match[1]} can't start before ${match[2]} (${match[3]}). I put it on the schedule 👍`, needsStaff: false };
    match = note.match(/^(?:Already recorded|Recorded) as confirmed on the Confirmation Calls page: cleaning (.+?) \(\d{4}-\d{2}-\d{2}\)\.$/);
    if (match) {
      const when = /^(today|tomorrow)\b/i.test(match[1]!) ? match[1]! : `on ${match[1]}`;
      const how = base === "Appointment confirmed by phone" ? "confirmed on the phone for" : "texted YES to confirm";
      return { line: `${first} ${how} the cleaning ${when} ✅ I marked it confirmed.`, needsStaff: false };
    }
  }
  if (base === "Answered a cleaner's question") return { line: `${first} had a question about today's jobs, so I answered from the cleaner app 👍`, needsStaff: false };
  return null;
}

/** "3 new since you were away" (the notice at the top of a board). */
export function awayLabel(count: number): string {
  return `${count === 1 ? "1 new message" : `${count} new messages`} since you were away`;
}

/** How long you must be away (tab hidden or another window) before the notice can come back. */
export const AWAY_MS = 60_000;
