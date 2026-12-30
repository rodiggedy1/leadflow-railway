// Done cards (owner-approved demo "Done cards", 2026-12-23): what an AI teammate did on a card, step by step, read only
// from what is already saved (the booking change record, the teammate's saved actions, the task). Display only: nothing
// here changes a task, a booking or a card.
import { formatArrivalWindow, formatBookingTime, type BookingActionRecord } from "@shared/claudeBookingActions";

export type DoneStepKind = "done" | "closing" | "wait" | "you";
export type DoneStep = {
  text: string;
  /** A quote or a short detail under the step. */
  detail?: string | null;
  /** A moved appointment: shown as "Thu, Dec 24 · 8:30 AM → 12:30 PM". */
  change?: { day: string; from: string; to: string } | null;
  at: number | null;
  kind: DoneStepKind;
  /** Which teammate did it, when several worked on the card (agents asking each other, owner-approved 2026-12-23). */
  by?: string | null;
};

/** An AI teammate's id on tasks and records (Maya "maya-ai", a board teammate "<name>-ai", Instinct's own "leadflow-ai"). */
export function isAgentActorId(id: string | null | undefined): boolean {
  return typeof id === "string" && /^[a-z]+-ai$/.test(id);
}

const shortDay = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })
  .format(new Date(`${date}T12:00:00.000Z`));
const monthDay = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" })
  .format(new Date(`${date}T12:00:00.000Z`));
const clock = (time: string | null, window: { start: string; end: string } | null) =>
  window ? formatArrivalWindow(window) : time ? formatBookingTime(time) : null;

/** "took 48 sec" / "took 4 min"; nothing for an hour or more (the times on the steps say enough). */
export function tookText(fromMs: number | null | undefined, toMs: number | null | undefined): string | null {
  if (typeof fromMs !== "number" || typeof toMs !== "number" || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) return null;
  const seconds = Math.round((toMs - fromMs) / 1000);
  if (seconds < 60) return `took ${Math.max(seconds, 1)} sec`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `took ${minutes} min` : null;
}

/** The card's new title once the change is made and checked ("Moved Dana's Dec 24 cleaning to 12:30 PM"). Null otherwise. */
export function bookingChangeHeadline(record: BookingActionRecord, first: string): string | null {
  const execution = record.execution;
  if (!execution || (record.status !== "verified" && record.status !== "closed")) return null;
  const who = first ? `${first}'s` : "the";
  const before = monthDay(execution.previous.date);
  const expected = execution.expected;
  switch (record.request.type) {
    case "reschedule_visit": {
      if (!expected.date) return null;
      const at = clock(expected.time, expected.arrivalWindow);
      return expected.date === execution.previous.date
        ? `Moved ${who} ${before} cleaning${at ? ` to ${at}` : ""}`
        : `Moved ${who} ${before} cleaning to ${shortDay(expected.date)}${at ? ` at ${at}` : ""}`;
    }
    case "cancel_visit": return `Cancelled ${who} ${before} cleaning`;
    case "skip_visit": return `Skipped ${who} ${before} cleaning`;
    case "update_instructions": return execution.change?.extras ? `Updated the extras on ${who} ${before} cleaning` : `Saved the notes on ${who} ${before} cleaning`;
    case "reassign_team": return `Changed the team on ${who} ${before} cleaning`;
    case "book_again": return expected.date ? `Booked ${who} new cleaning for ${shortDay(expected.date)}` : null;
  }
  return null;
}

/** Steps for a booking change Instinct made by itself (read the text, made the change, checked, told the team, confirmed). */
export function bookingChangeSteps(record: BookingActionRecord, task: { receivedAt: number; status: string; completedAt: number | null;
  completedBy: { id: string; name: string } | null; source?: "text" | "call" | "email" }, first: string, quote: string | null): DoneStep[] {
  const execution = record.execution;
  if (!execution) return [];
  const who = first || "the customer";
  const steps: DoneStep[] = [];
  const source = task.source ?? "text";
  steps.push({ text: source === "call" ? `Listened to ${who}'s call` : source === "email" ? `Read ${who}'s email` : `Read ${who}'s text`,
    detail: quote ? `“${quote}”` : null, at: task.receivedAt, kind: "done" });
  const expected = execution.expected;
  const day = shortDay(execution.previous.date);
  const was = clock(execution.previous.time, null);
  switch (record.request.type) {
    case "reschedule_visit": {
      const to = expected.date ? [expected.date !== execution.previous.date ? shortDay(expected.date) : null, clock(expected.time, expected.arrivalWindow)].filter(Boolean).join(" ") : "";
      steps.push({ text: "Moved the cleaning", change: was && to ? { day, from: was, to } : null, at: execution.at, kind: "done" });
      break;
    }
    case "cancel_visit": steps.push({ text: "Cancelled the cleaning", detail: [day, was].filter(Boolean).join(" · "), at: execution.at, kind: "done" }); break;
    case "skip_visit": steps.push({ text: "Skipped the cleaning", detail: [day, was].filter(Boolean).join(" · "), at: execution.at, kind: "done" }); break;
    case "update_instructions":
      steps.push({ text: execution.change?.extras ? "Updated the extras" : "Saved the notes on the cleaning",
        detail: execution.change?.instructions ? `“${execution.change.instructions}”` : null, at: execution.at, kind: "done" });
      break;
    case "reassign_team": steps.push({ text: "Changed the team", detail: execution.change?.team?.name ?? null, at: execution.at, kind: "done" }); break;
    case "book_again": steps.push({ text: "Booked the new cleaning", detail: expected.date ? [shortDay(expected.date), clock(expected.time, expected.arrivalWindow)].filter(Boolean).join(" · ") : null,
      at: execution.at, kind: "done" }); break;
  }
  const check = record.verification;
  if (check?.outcome === "verified") steps.push({ text: "Checked it saved on the schedule", at: check.checkedAt, kind: "done" });
  else if (check) steps.push({ text: "Couldn't confirm it saved: please check the schedule", at: check.checkedAt, kind: "you" });
  const notice = record.teamNotice;
  if (notice?.status === "sent") steps.push({ text: `Texted ${notice.teamName || "the team"}`, detail: notice.text ? `“${notice.text}”` : null, at: notice.at, kind: "done" });
  else if (notice && (notice.status === "failed" || notice.status === "uncertain")) steps.push({ text: `The text to ${notice.teamName || "the team"} may not have gone out`, at: notice.at, kind: "you" });
  const confirmation = record.confirmation;
  if (confirmation?.status === "sent") steps.push({ text: `Confirmed with ${who}`, detail: `“${confirmation.text}”`, at: confirmation.at, kind: "done" });
  else if (confirmation?.status === "uncertain") steps.push({ text: `The confirmation to ${who} may not have gone out`, at: confirmation.at, kind: "you" });
  else if (confirmation?.status === "ready") steps.push({ text: `${who} hasn't been texted the confirmation yet`, at: null, kind: "you" });
  steps.push(closingStep(task));
  return steps;
}

/** The last line: closed (by whom), or still open until staff press Mark done. */
export function closingStep(task: { status: string; completedAt: number | null; completedBy: { id: string; name: string } | null }): DoneStep {
  if (task.status === "done") {
    const person = task.completedBy && !isAgentActorId(task.completedBy.id) ? firstWords(task.completedBy.name, 1) : null;
    return { text: person ? `${person} closed the task` : "Closed the task", at: task.completedAt, kind: "closing" };
  }
  return { text: "Task still open: Mark done closes it", at: null, kind: "wait" };
}

/** A teammate's saved action ({ tool, ok, summary }, server/maya/chat.ts). */
export type SavedAction = { tool: string; ok: boolean; summary: string; at?: number | null; by?: string | null; sent?: string | null; /** It was then done after all (server/maya/resumeWork.ts). */ recovered?: boolean };

const HIDDEN_TOOLS = new Set(["claim_task", "complete_task_item", "finish_card", "tick_step", "plan_steps"]);
/** An AI teammate's check in a few plain words (owner, 2026-12-27: the raw check "loses all formatting… should be a
 * card"): the first sentence of what the teammate wrote for themselves, without the bracketed ids, numbers and tool
 * names. The full check stays one click away under Details on the timer card. */
export function timerGist(check: string): string {
  const plain = check.replace(/\s*\([^()]*\)/g, "").replace(/\s+/g, " ").trim();
  const first = /^(.+?[.!?])(?=\s+[A-Z]|$)/.exec(plain)?.[1] ?? plain;
  return first.length > 140 ? `${first.slice(0, 139).trimEnd()}…` : first;
}

const QUOTED = /^(.*?):\s*"([\s\S]*)"$/;
const firstWords = (text: string, words = 2) => text.split(/\s+/).slice(0, words).join(" ");

/** One saved action in plain words, with its time (null for the bookkeeping ones nobody needs to see). */
export function actionStep(action: SavedAction): DoneStep | null {
  const step = actionWords(action);
  return step ? { ...step, ...(action.by ? { by: action.by } : {}), at: typeof action.at === "number" && Number.isFinite(action.at) ? action.at : null } : null;
}

function actionWords(action: SavedAction): DoneStep | null {
  if (!action || typeof action.tool !== "string" || typeof action.summary !== "string" || HIDDEN_TOOLS.has(action.tool) || action.recovered) return null;
  const summary = action.summary.trim();
  // Asking a teammate: "Asked Grant" with what they asked; an ask that wasn't sent (a limit) isn't something they did.
  if (action.tool === "ask_teammate") {
    if (!action.ok) return null;
    const ask = /^Asked (.*?):\s*([\s\S]*)$/.exec(summary);
    return { text: ask ? `Asked ${ask[1]}` : summary, detail: ask?.[2] ? `“${ask[2]}”` : null, at: null, kind: "done" };
  }
  if (!action.ok) return { text: `Didn't work: ${summary}`, at: null, kind: "you" };
  const quoted = QUOTED.exec(summary);
  switch (action.tool) {
    case "complete_task": return { text: "Closed the task", at: null, kind: "closing" };
    case "text_customer": case "email_customer": case "text_team":
      return quoted ? { text: quoted[1]!, detail: `“${quoted[2]}”`, at: null, kind: "done" } : { text: summary, at: null, kind: "done" };
    case "add_note": return { text: "Added a note on the booking", detail: quoted ? `“${quoted[2]}”` : null, at: null, kind: "done" };
    case "reply_in_portal": return { text: "Answered in the portal", detail: quoted ? `“${quoted[2]}”` : null, at: null, kind: "done" };
    case "reply_by_email": return { text: quoted ? quoted[1]! : "Answered by email", detail: quoted ? `“${quoted[2]}”` : null, at: null, kind: "done" };
    case "set_timer": {
      const timer = /^Timer: check at (.*?): "([\s\S]*)"$/.exec(summary);
      return { text: timer ? `Set a reminder to check back ${timer[1]}` : "Set a reminder to check back", detail: timer ? timerGist(timer[2]!) : null, at: null, kind: "wait" };
    }
    case "set_reminder": return { text: "Set a reminder", detail: quoted ? quoted[2] : null, at: null, kind: "done" };
    case "send_payment_link": return { text: summary.replace(/ for booking \d+/, ""), at: null, kind: "done" };
    case "get_eta": return { text: "Asked the team for their arrival time", detail: summary.replace(/^Get ETA:\s*/, ""), at: null, kind: "done" };
    case "call_person": return { text: summary.replace(/^Calling/, "Called").replace(/ \(staging pretend call\)$/, ""), at: null, kind: "done" };
    case "create_task": {
      const made = /^Created task #\d+ "([\s\S]*)"$/.exec(summary);
      return { text: "Made a task for staff", detail: made ? made[1] : null, at: null, kind: "you" };
    }
    case "change_booking": {
      const change = /^Task #\d+ "([\s\S]*)": (.*)$/.exec(summary);
      if (!change) return { text: summary, at: null, kind: "done" };
      return change[2] === "resolved" ? { text: "Made the booking change", detail: change[1], at: null, kind: "done" }
        : { text: "Booking change left for staff", detail: change[1], at: null, kind: "you" };
    }
    case "book_cleaning": return { text: summary.replace(/^Booked #\S+/, "Booked the cleaning").replace(/;\s*/, " · "), at: null, kind: summary.includes("NOT sent") ? "you" : "done" };
    case "update_customer_details": return { text: "Updated the customer's details", at: null, kind: "done" };
  }
  return { text: summary.length > 140 ? `${summary.slice(0, 137)}…` : summary, at: null, kind: "done" };
}

/** Every saved action in plain words, in order; repeats collapsed; "Closed the task" moved last. */
export function followThroughSteps(actions: readonly SavedAction[] | null | undefined, finishedAt: number | null, summary: string | null): DoneStep[] {
  const steps: DoneStep[] = [];
  let closing: DoneStep | null = null;
  for (const action of Array.isArray(actions) ? actions : []) {
    const step = actionStep(action);
    if (!step) continue;
    if (step.kind === "closing") { closing = step; continue; }
    const last = steps[steps.length - 1];
    if (last && last.text === step.text && last.detail === step.detail && (last.by ?? null) === (step.by ?? null)) continue;
    steps.push(step);
  }
  // Only lookups (Grant comparing a Launch27 change, for example): the teammate's own one line is what they did.
  if (!steps.length && summary) steps.push({ text: summary, at: null, kind: "done" });
  if (closing) steps.push({ ...closing, at: closing.at ?? finishedAt });
  else if (steps.length) steps[steps.length - 1] = { ...steps[steps.length - 1]!, at: steps[steps.length - 1]!.at ?? finishedAt };
  return steps;
}

/** The short word the teammate says when the card is finished (their personality, owner-approved demo). */
export function doneWord(name: string): string {
  const words: Record<string, string> = { Maya: "Sorted!", Grant: "Checks out.", Felix: "Back on track.", Elena: "All squared away.", Marcus: "Taken care of.",
    Bloom: "On it, done!", Amara: "Done and dusted." };
  return words[firstWords(name, 1)] ?? "Done!";
}

/** Plays the finish once per card on this browser, whenever it finished (owner, 2026-12-29: "all cards"). */
export const DONE_MOMENT_WINDOW_MS = 12 * 60 * 60 * 1000;
export function shouldCelebrate(doneAt: number | null, nowMs: number, seen: ReadonlySet<string>, key: string): boolean {
  return typeof doneAt === "number" && Number.isFinite(doneAt) && nowMs - doneAt > -60_000 && !seen.has(key);
}

/** What the task card needs to show the done card (null: keep the card as it is). */
export type TaskReceipt = {
  agent: string; state: "closed" | "handled" | "you"; title: string; steps: DoneStep[];
  startedAt: number; closedAt: number | null; closer: string | null;
  /** Every teammate who worked on it, in order (just the one, usually). */
  team: string[];
};
type ReceiptTask = {
  title: string; status: string; receivedAt: number; completedAt: number | null; completedBy: { id: string; name: string } | null;
  items: ReadonlyArray<{ title: string; completedAt: number | null }>;
};
type ReceiptFollowThrough = { name: string; state: string; summary: string | null; at: number; startedAt: number; actions: SavedAction[]; team?: string[] };

/**
 * Whether an AI teammate did this task's work, and what the card says about it. Only the AI's own work counts: a booking
 * change Instinct made by itself, a teammate's follow-through, Instinct handling it without a change, or a teammate
 * closing the task. A task only a person worked on keeps its usual card.
 */
export function taskReceipt(task: ReceiptTask, input: {
  /** The board teammate who delivered the card (Maya by default). */
  announcer: string;
  record: BookingActionRecord | null;
  /** The card's other booking changes (one request, one card; owner-approved 2026-12-29). */
  otherRecords?: readonly BookingActionRecord[];
  followThrough: ReceiptFollowThrough | null;
  /** Instinct handled it without a booking change (null otherwise). */
  handledAt: number | null;
  first: string; quote: string | null; source: "text" | "call" | "email";
}): TaskReceipt | null {
  const { record, followThrough, handledAt } = input;
  const made = [record, ...(input.otherRecords ?? [])].filter((one): one is BookingActionRecord => Boolean(one?.execution && one.status !== "proposed"));
  const byInstinct = made.some(one => one.autopilot?.outcome === "resolved");
  const agentClosed = task.status === "done" && isAgentActorId(task.completedBy?.id);
  const followed = followThrough && ["handled", "checked", "needs_you"].includes(followThrough.state) ? followThrough : null;
  if (!byInstinct && !followed && handledAt === null && !agentClosed) return null;
  // The booking change is made but the customer asked for more: the card is not finished until every part is done.
  if (byInstinct && !followed && task.status !== "done" && task.items.some(item => item.completedAt === null)) return null;
  const agentName = followed?.name ?? (agentClosed && task.completedBy && task.completedBy.id !== "leadflow-ai" ? task.completedBy.name : input.announcer);
  const done = task.status === "done";
  const state: TaskReceipt["state"] = done ? "closed" : followed?.state === "needs_you" ? "you" : "handled";
  const closer = done && task.completedBy && !isAgentActorId(task.completedBy.id) ? firstWords(task.completedBy.name, 1) : null;
  let steps: DoneStep[];
  if (byInstinct) {
    steps = made.flatMap((one, index) => bookingChangeSteps(one, { ...task, source: input.source }, input.first, input.quote).slice(index ? 1 : 0, -1));
    if (followed) steps.push(...followThroughSteps(followed.actions, followed.at, followed.summary).filter(step => step.kind !== "closing"));
    steps.push(state === "you" ? { text: followed?.summary || "Something is left for you", at: followed?.at ?? null, kind: "you" } : closingStep(task));
  } else {
    const who = input.first || "the customer";
    steps = [{ text: input.source === "call" ? `Listened to ${who}'s call` : input.source === "email" ? `Read ${who}'s email` : `Read ${who}'s text`,
      detail: input.quote ? `“${input.quote}”` : null, at: task.receivedAt, kind: "done" }];
    if (followed) steps.push(...followThroughSteps(followed.actions, followed.at, followed.summary).filter(step => step.kind !== "closing"));
    else if (handledAt !== null) steps.push(...task.items.map((item): DoneStep => ({ text: item.title, at: item.completedAt ?? handledAt, kind: "done" })));
    if (state === "you") { if (followed?.summary) steps.push({ text: followed.summary, at: followed.at, kind: "you" }); }
    else steps.push(closingStep(task));
  }
  const headline = made.length === 1 && byInstinct ? bookingChangeHeadline(made[0]!, input.first) : null;
  const summary = followed && followed.state !== "needs_you" && followed.summary && followed.summary.length <= 90 ? followed.summary : null;
  return { agent: agentName, state, title: state === "you" ? task.title : headline ?? summary ?? task.title, steps,
    startedAt: task.receivedAt, closedAt: done ? task.completedAt : null, closer,
    team: followed?.team && followed.team.length > 1 ? followed.team : [agentName] };
}
