/**
 * Maya's line on the board (owner, 2026-12-18): "need an ai to write maya's line man, the agents are supposed to be smart
 * not stupid. they are an extension of instinct that will get smarter over time as they focus on their particular roles".
 *
 * A small AI writes the one or two sentences that introduce each task card on the Baseboard boards, the way a teammate
 * would: what came in, what has already been done, and what is still needed from the team.
 *
 * READ ONLY. It reads the task and the conversation, asks the AI for one line and keeps the answer in memory. It never
 * writes to the database, never changes a task, never sends anything and never touches Instinct or task creation.
 * Lines are kept in memory only: after a restart each card's line is written again the first time it is shown. Until a
 * line is ready (or with no AI key) the card keeps the existing written-in-code line.
 */
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { CLAUDE_CUSTOMER_TASK_ACTION, customerTaskSchema, type CustomerTask } from "../shared/claudeCustomerTasks";

export const BOARD_AGENT_LINE_MODEL = "claude-haiku-5-5";
const CONCURRENCY = 2;
const RETRY_MS = 10 * 60_000;
const MAX_CACHED = 3000;
const MAX_PENDING = 400;
const DAILY_LIMIT = 4000;
/** Older cards keep the written-in-code line: nobody is reading them, so they are not worth an AI call. */
const MAX_AGE_MS = 14 * 24 * 60 * 60_000;
export const MAX_LINE_LENGTH = 300;

type LineJob = { key: string; taskId: number; status: string };
const lines = new Map<string, string>();
const pending = new Map<string, LineJob>();
const inFlight = new Set<string>();
const retryAfter = new Map<string, number>();
let day = { date: "", calls: 0 };

const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : result?.rows ?? []);
const clip = (value: string | null | undefined, length: number) => (value ? value.replace(/\s+/g, " ").trim().slice(0, length) : "");
const etDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ms));
const envelopeSchema = z.object({ taskId: z.number().int().positive(), task: customerTaskSchema }).passthrough();

/** What the card currently shows decides whether the line must be written again: a claim, a finished step or a changed
 * status line gives a new key; nothing else does. */
export function lineKey(task: CustomerTask, status: string): string {
  const state = [task.id, task.status, task.owner?.name ?? null, task.completedBy?.name ?? null, task.reply.status,
    task.items.map((item) => [item.completedBy?.name ?? null]), status.trim()];
  return createHash("sha256").update(JSON.stringify(state)).digest("hex").slice(0, 32);
}

export const LINE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["line"],
  properties: { line: { type: "string" } },
} as const;

export const LINE_INSTRUCTIONS = [
  "You are the AI teammate who posts each new task on the office board at Maids in Black, a home cleaning company.",
  "Write the one short message you post above the task card, in the first person, the way a sharp coworker would tell the team in a group chat.",
  "Say what came in and from whom, what has already been handled, and what is still needed from the team.",
  "If something is still open, say plainly what someone needs to do (for example \"can someone call her back about the key?\").",
  "If everything is handled, just say so; do not invent work.",
  "Only say something was done if the facts mark it done or sent. \"What LeadFlow shows right now\" is the current state and always wins.",
  "Never invent names, times, prices, addresses or promises. Use first names only. No phone numbers, emails, IDs or links.",
  "One or two short sentences, under 200 characters. Casual and clear. No greetings, no sign-off, no em dashes, no hashtags, at most one emoji.",
  "Do not repeat the task title word for word and do not quote the customer's whole message.",
].join("\n");

export function readLineAnswer(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const raw = (value as Record<string, unknown>).line;
  if (typeof raw !== "string") return null;
  const line = clip(raw.replace(/[—–]/g, ","), MAX_LINE_LENGTH);
  return line.length >= 8 ? line : null;
}

const who = (actor: { name: string } | null | undefined) => (actor?.name ? actor.name.split(/\s+/)[0] : null);

/** The facts the AI gets: the task as stored, the latest conversation and the card's current status line. */
export function taskFacts(task: CustomerTask, input: { status: string; isCleaner: boolean; conversation: string[] }): string {
  const channel = "email" in task ? "email" : "call" in task ? "phone call" : task.sessionId === null ? "no conversation (staff task)" : "text message";
  const name = clip(task.customerName, 60) || "someone (name unknown)";
  const facts = [
    `From: ${name}${input.isCleaner ? " (one of our cleaners)" : ""}`,
    `Came in by: ${channel}`,
    `Task title: ${clip(task.title, 160)}`,
    "Steps:",
    ...task.items.map((item) => `- ${clip(item.title, 160)}: ${item.completedBy ? `done by ${who(item.completedBy)}` : "still open"}`),
    `Task: ${task.status === "done" ? `finished by ${who(task.completedBy) ?? "someone"}${task.completionNote ? ` (note: ${clip(task.completionNote, 160)})` : ""}`
      : task.status === "claimed" ? `${who(task.owner) ?? "someone"} is on it` : "nobody has taken it yet"}`,
  ];
  if ("call" in task) facts.push("", `Call transcript (start):\n${clip(task.call.transcript, 1500)}`);
  else facts.push("", `Their message: ${clip(task.sourceText, 800)}`);
  if (!("call" in task) && task.reply.text && task.reply.status === "sent") facts.push(`Our AI already replied: ${clip(task.reply.text, 400)}`);
  if (!("call" in task) && task.reply.text && task.reply.status !== "sent") facts.push("Our AI's reply has not been sent.");
  if (input.conversation.length) facts.push("", "Recent conversation (oldest first):", ...input.conversation);
  facts.push("", `What LeadFlow shows right now: ${clip(input.status, 500)}`);
  return facts.join("\n").slice(0, 7000);
}

/** The line for one card, or null while it is being written (the card keeps its written-in-code line meanwhile). */
export async function boardAgentLine(db: any, input: { taskId: number; status: string }): Promise<{ line: string | null; pending: boolean }> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return { line: null, pending: false };
  const task = await readTask(db, input.taskId);
  if (!task || Date.now() - task.receivedAt > MAX_AGE_MS) return { line: null, pending: false };
  const key = lineKey(task, input.status);
  const saved = lines.get(key);
  if (saved) return { line: saved, pending: false };
  if ((retryAfter.get(key) ?? 0) > Date.now()) return { line: null, pending: false };
  if (!inFlight.has(key) && !pending.has(key)) {
    if (pending.size >= MAX_PENDING) return { line: null, pending: false };
    pending.set(key, { key, taskId: input.taskId, status: input.status });
    void drain(db);
  }
  return { line: null, pending: true };
}

async function readTask(db: any, taskId: number): Promise<CustomerTask | null> {
  const [row] = rowsOf(await db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE id = ${taskId} AND quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} LIMIT 1`));
  if (!row) return null;
  try {
    const parsed = envelopeSchema.safeParse(typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata);
    return parsed.success && parsed.data.task.id === taskId ? parsed.data.task : null;
  } catch { return null; }
}

async function isCleanerPhone(db: any, phone: string | null): Promise<boolean> {
  const ten = (phone ?? "").replace(/\D/g, "").slice(-10);
  if (ten.length !== 10) return false;
  const rows = rowsOf(await db.execute(sql`SELECT id FROM cleaner_profiles WHERE isActive = 1 AND phone IS NOT NULL
    AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) = ${ten} LIMIT 1`));
  return rows.length > 0;
}

async function recentConversation(db: any, task: CustomerTask): Promise<string[]> {
  if (task.sessionId === null) return [];
  const [session] = rowsOf(await db.execute(sql`SELECT messageHistory FROM conversation_sessions WHERE id = ${task.sessionId} LIMIT 1`));
  let history: unknown = session?.messageHistory;
  if (typeof history === "string") { try { history = JSON.parse(history); } catch { history = []; } }
  if (!Array.isArray(history)) return [];
  // Up to a few minutes after the request: what they asked and how we answered, not later conversations.
  const until = task.receivedAt + 15 * 60_000;
  const messages: string[] = [];
  for (const message of history) {
    if (!message || typeof message !== "object") continue;
    const ts = Number((message as any).ts ?? 0);
    if (ts && ts > until) continue;
    const content = clip(typeof (message as any).content === "string" ? (message as any).content : "", 300);
    if (!content) continue;
    const role = (message as any).role === "user" || (message as any).role === "customer" ? "Them" : "Us";
    messages.push(`${role}: ${content}`);
  }
  return messages.slice(-8);
}

async function writeLine(db: any, job: LineJob): Promise<void> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return;
  const task = await readTask(db, job.taskId);
  if (!task || lineKey(task, job.status) !== job.key) return; // changed meanwhile: the next look asks again
  const today = etDate(Date.now());
  if (day.date !== today) day = { date: today, calls: 0 };
  if (day.calls >= DAILY_LIMIT) return;
  day.calls += 1;
  const [isCleaner, conversation] = await Promise.all([
    isCleanerPhone(db, "customerPhone" in task ? task.customerPhone : null),
    recentConversation(db, task),
  ]);
  const sdk = new Anthropic({ apiKey, baseURL: "https://api.anthropic.com", maxRetries: 0, timeout: 30_000 });
  const message = await sdk.messages.create({
    model: BOARD_AGENT_LINE_MODEL,
    max_tokens: 200,
    system: LINE_INSTRUCTIONS,
    output_config: { format: { type: "json_schema", schema: LINE_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: taskFacts(task, { status: job.status, isCleaner, conversation }) }],
  } as any);
  const block = (message.content as Array<{ type: string; text?: string }>).find((part) => part.type === "text");
  let parsed: unknown = null;
  try { parsed = JSON.parse(block?.text ?? ""); } catch { parsed = null; }
  const line = readLineAnswer(parsed);
  if (!line) throw new Error("BOARD_AGENT_LINE_UNREADABLE");
  if (lines.size >= MAX_CACHED) lines.delete(lines.keys().next().value as string);
  lines.set(job.key, line);
}

async function drain(db: any): Promise<void> {
  while (inFlight.size < CONCURRENCY && pending.size) {
    const [key, job] = pending.entries().next().value as [string, LineJob];
    pending.delete(key);
    inFlight.add(key);
    void writeLine(db, job)
      .catch(() => { if (retryAfter.size >= MAX_CACHED) retryAfter.clear(); retryAfter.set(key, Date.now() + RETRY_MS); console.warn("[board-agent-line] could not write a line; the card keeps its usual line"); })
      .finally(() => { inFlight.delete(key); void drain(db); });
  }
}

/** Tests only. */
export function resetBoardAgentLinesForTests() { lines.clear(); pending.clear(); inFlight.clear(); retryAfter.clear(); day = { date: "", calls: 0 }; }
/** Tests only: wait until nothing is being written. */
export async function settleBoardAgentLinesForTests() {
  for (let i = 0; i < 200 && (pending.size || inFlight.size); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}
