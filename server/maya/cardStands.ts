/**
 * Where a card stands, written by code for a teammate who comes back to it or is asked to help on it (owner-approved
 * 2027-01-01: "On reassessments and hand-offs, preserve the card's objective, relevant previous findings, completed actions,
 * outstanding steps and what the AI is waiting for. Reducing preloaded customer information must not cause Maya to repeat
 * investigations or lose continuity."). Read from what LeadFlow saved on the card's own messages; no AI call. Pure.
 */
import { isCallItem } from "../../shared/cardSends";
import { isAiRow, objectOf, type CardThreadRow } from "./cardNews";

const MAX_ACTIONS = 15, MAX_SENT = 6, MAX_FINDINGS = 3;
const clip = (text: unknown, max: number) => { const plain = String(text ?? "").replace(/\s+/g, " ").trim(); return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain; };
const WAITING: Record<string, string> = { customer: "the customer's answer", approval: "a person's OK on what is on the card", staff: "a person here to do or decide something", date: "a certain day" };
/** Lookups and bookkeeping: not work done on the card. */
const NOT_WORK = new Set(["finish_card", "claim_task", "same_job", "my_timers"]);

export type CardStandsInput = {
  /** The card's title and request, as it was opened. */
  objective: string;
  rows: readonly CardThreadRow[];
  steps: ReadonlyArray<{ id: string; title: string; done: boolean }>;
  /** The card's appointment, when known (./cardAppointment). */
  appointment?: { date: string; time: string | null } | null;
  when: (ms: number) => string;
};

/** The note (null: nothing was done on the card yet, so there is nothing to carry over). */
export function cardStandsNote(input: CardStandsInput): string | null {
  const { rows, when } = input;
  const findings: string[] = [], done: string[] = [], sent: string[] = [], waiting: string[] = [];
  let waitingFor: { for: string; until?: number } | null = null, waitingAt = -1;
  for (const row of rows) {
    const meta = objectOf(row.metadata), work = meta.agentFollowThrough;
    if (isAiRow(row) && work && work.state !== "working" && typeof work.summary === "string" && work.summary.trim()) findings.push(`${when(row.at)}, ${row.authorName}: ${clip(work.summary, 300)}`);
    if (work && !work.handoff && work.state !== "failed" && Number(work.at) >= waitingAt) { waitingAt = Number(work.at); waitingFor = work.waitingFor && typeof work.waitingFor.for === "string" ? work.waitingFor : null; }
    for (const action of Array.isArray(meta.mayaActions) ? meta.mayaActions : []) {
      if (!action || typeof action.tool !== "string" || NOT_WORK.has(action.tool) || typeof action.summary !== "string") continue;
      done.push(`${when(Number(action.at) || row.at)}, ${row.authorName}: ${action.ok === false ? "tried, didn't work: " : ""}${clip(action.summary, 240)}${typeof action.sent === "string" && action.sent.trim() ? ` ("${clip(action.sent, 300)}")` : ""}`);
    }
    const send = meta.cardSend;
    for (const item of Array.isArray(send?.items) ? send.items : []) {
      if (!item || typeof item.text !== "string") continue;
      const what = `${isCallItem(item) ? "a call" : item.subject ? "an email" : "a text"} to ${clip(item.to, 80)}: "${clip(item.text, 300)}"`;
      if (item.sentAt) sent.push(`${when(Number(item.sentAt))}, ${send.by ? `${send.by} sent ` : ""}${what}`);
      else if (send.state === "waiting") waiting.push(`${row.authorName}'s ${what}`);
    }
  }
  const open = input.steps.filter((step) => !step.done).map((step) => `${step.id} "${step.title}"`);
  const closed = input.steps.filter((step) => step.done).map((step) => `${step.id} "${step.title}"`);
  if (!findings.length && !done.length && !sent.length && !waiting.length && !closed.length && !waitingFor) return null;
  return [
    "WHERE THIS CARD STANDS (LeadFlow's own record of the work on it so far; build on it, don't redo it):",
    `- What the card is for: ${clip(input.objective, 400)}`,
    ...(input.appointment ? [`- The appointment it is about: ${input.appointment.date}${input.appointment.time ? ` ${input.appointment.time}` : ""}`] : []),
    ...(findings.length ? ["- Found and said so far:", ...findings.slice(-MAX_FINDINGS).map((line) => `  - ${line}`)] : []),
    ...(done.length ? [`- Done so far${done.length > MAX_ACTIONS ? ` (the last ${MAX_ACTIONS})` : ""}:`, ...done.slice(-MAX_ACTIONS).map((line) => `  - ${line}`)] : []),
    ...(sent.length ? ["- Already sent from this card (don't send again):", ...sent.slice(-MAX_SENT).map((line) => `  - ${line}`)] : []),
    ...(waiting.length ? ["- Waiting on the card for a click:", ...waiting.map((line) => `  - ${line}`)] : []),
    ...(closed.length ? [`- Steps done: ${closed.join(", ")}`] : []),
    ...(open.length ? [`- Steps still open: ${open.join(", ")}`] : []),
    ...(waitingFor ? [`- Waiting for: ${WAITING[waitingFor.for] ?? waitingFor.for}${typeof waitingFor.until === "number" ? ` (next check ${when(waitingFor.until)})` : ""}`] : []),
    "What you already read or did on this card stays true unless something new says otherwise: read again only what the new question needs.",
  ].join("\n");
}
