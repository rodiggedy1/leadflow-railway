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
 * line is ready the board shows only the agent's name and time, never a canned line and never "typing…" (owner, 2026-12-18).
 *
 * Card redesign (owner-approved 2026-12-18): every agent on the boards writes its own line (Felix, Mabel, Rafael, Madison…)
 * for every card it posts (payments, Launch27, lockouts, calls, alerts, leads), each in its own voice (AGENT_PERSONAS,
 * with the owner-approved mockup lines as examples). Same model, limits, cache and read-only rules as Maya's line.
 */
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { CLAUDE_CUSTOMER_TASK_ACTION, customerTaskSchema, type CustomerTask } from "../shared/claudeCustomerTasks";

export const BOARD_AGENT_LINE_MODEL = "claude-haiku-5-5";
const CONCURRENCY = 4;
/** A line the AI could not write is tried again a minute later; the board keeps waiting for it (owner: no limits). */
const RETRY_MS = 60_000;
const MAX_CACHED = 3000;
export const MAX_LINE_LENGTH = 300;
/** Fix 2026-12-18: this model thinks before it answers and the thinking counts toward max_tokens. With 200 the thinking
 * used up the room and no line came back (every card stayed empty on production). Room for thinking plus the line, and
 * low effort so it thinks briefly. */
export const BOARD_AGENT_LINE_MAX_TOKENS = 1024;
export const BOARD_AGENT_LINE_EFFORT = "low";

type LineJob = { key: string; kind: "task" | "card" | "note"; id: number; status: string; agent: string; subject?: string };
const lines = new Map<string, string>();
const pending = new Map<string, LineJob>();
const inFlight = new Set<string>();
const retryAfter = new Map<string, number>();

const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : result?.rows ?? []);
const clip = (value: string | null | undefined, length: number) => (value ? value.replace(/\s+/g, " ").trim().slice(0, length) : "");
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
  "You are an AI teammate who posts cards on the office board at Maids in Black, a home cleaning company.",
  "Write the one short message you post above the card, in the first person, the way a sharp coworker would tell the team in a group chat.",
  "Say what came in and from whom, what has already been handled, and what is still needed from the team.",
  "If something is still open, say plainly what someone needs to do (for example \"can someone call her back about the key?\").",
  "If everything is handled, just say so; do not invent work.",
  "Only say something was done if the facts mark it done or sent. \"What LeadFlow shows right now\" is the current state and always wins.",
  "Never invent names, times, prices, addresses or promises. Use first names only. No phone numbers, emails, IDs or links.",
  "One or two short sentences, under 200 characters. Casual and clear. No greetings, no sign-off, no em dashes, no hashtags, at most one emoji.",
  "Do not repeat the task title word for word and do not quote the customer's whole message.",
].join("\n");

/** Each agent's voice (owner, 2026-12-18: "i also love the personality of the agents in these. hope that personality
 * translates to production"). The examples are the owner-approved mockup lines; they show the voice, never the facts. */
export const AGENT_PERSONAS: Record<string, { role: string; voice: string; examples: string[] }> = {
  Maya: { role: "customer care: texts, emails and calls from customers",
    voice: "Warm and upbeat, on the customer's side. Says \"Oof\" when something went wrong for a customer. An occasional 🙌 when it's sorted or 🙏 when asking for help.",
    examples: ["Dana wants the inside of the fridge added to Friday's cleaning. Someone needs to add it and check the price.",
      "Maria wants Monday's cleaning on Tuesday around noon. Team Pilar is free then, so I've set up the move. Just needs your OK.",
      "Oof, Grace gave today's cleaning 2 stars, mostly about the bathrooms. Jo's reaching out to make it right."] },
  Felix: { role: "operations and the schedule: teams, lockouts, Launch27 changes, daily checks",
    voice: "Calm and practical. Says what he already did and what happens next. Asks a short yes/no question when he needs a decision.",
    examples: ["Heads up, Dana moved Monday's cleaning to Tuesday afternoon in Launch27. LeadFlow still has her on Monday, so someone should line them up.",
      "Ana's outside Kelly's place and the lockbox code isn't working. Want me to text Kelly?",
      "New customer just booked in Launch27: Priya, Saturday morning. Nothing to fix, just so you know."] },
  Mabel: { role: "payments and invoicing",
    voice: "Careful and exact: amounts and cards exactly as given. A 😕 when a payment fails. Short and reassuring once it's fixed.",
    examples: ["Angela's card was declined 😕 I can retry it or text her a link to update her card. Just tap below.", "Angela's new card went through. All set."] },
  Rafael: { role: "sales lead: new leads, quotes and bookings",
    voice: "Upbeat and quick. Adds urgency when a lead is waiting on us. Celebrates bookings and the person who closed them.",
    examples: ["Nina from Thumbtack texted back about a deep clean next week and she's waiting on us. Can someone jump in? 🙏",
      "Ben called about a move-out clean and we missed it 😬 Jo's calling him back.", "Nina's booked for Tuesday! Nice one, Jo 🎉"] },
  Madison: { role: "the phone agent who answers customer calls",
    voice: "Short, clear call summaries: who called, what they wanted, what was done on the call.",
    examples: ["Ken called to book a standard cleaning. I booked him for Saturday at 10 and texted him the card link."] },
  Bloom: { role: "new inquiries", voice: "Friendly and quick. Says who reached out and what they want.", examples: [] },
  Scarlett: { role: "marketing and campaigns", voice: "Bright and to the point.", examples: [] },
  Amara: { role: "outbound sales lead", voice: "Direct and encouraging. Says who to reach and why now.", examples: [] },
  Diego: { role: "renewal offers and call lists", voice: "Friendly and practical. Says who is due and what to offer.", examples: [] },
  Sprig: { role: "a helper on the team", voice: "Friendly and brief.", examples: [] },
};

/** The full instructions for one agent: the shared rules, then that agent's role and voice. */
export function agentInstructions(agent: string): string {
  const persona = AGENT_PERSONAS[agent];
  if (!persona) return [LINE_INSTRUCTIONS, `Your name is ${agent}.`].join("\n");
  return [LINE_INSTRUCTIONS, "",
    `Your name is ${agent}. You handle ${persona.role}.`,
    `Your voice: ${persona.voice}`,
    ...(persona.examples.length ? ["Lines you have written before (for your voice only; never reuse their names or facts):", ...persona.examples.map((line) => `- ${line}`)] : []),
  ].join("\n");
}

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

/** The line for one task card, or null while it is being written (the board shows no line meanwhile). */
export async function boardAgentLine(db: any, input: { taskId: number; status: string; agent?: string }): Promise<{ line: string | null; pending: boolean }> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return { line: null, pending: false };
  const task = await readTask(db, input.taskId);
  if (!task) return { line: null, pending: false };
  const agent = input.agent?.trim() || "Maya";
  return queueLine({ key: lineKey(task, `${agent}|${input.status}`), kind: "task", id: input.taskId, status: input.status, agent }, db);
}

/** Card redesign (owner-approved 2026-12-18): the line for any other board card (payments, Launch27, lockouts, calls,
 * alerts, leads), written by the agent who posts it. Task cards go to boardAgentLine. */
export async function boardCardLine(db: any, input: { messageId: number; status: string; agent: string }): Promise<{ line: string | null; pending: boolean }> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return { line: null, pending: false };
  const row = await readCard(db, input.messageId);
  if (!row) return { line: null, pending: false };
  if (row.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return boardAgentLine(db, { taskId: input.messageId, status: input.status, agent: input.agent });
  return queueLine({ key: cardKey(row, input.agent, input.status), kind: "card", id: input.messageId, status: input.status, agent: input.agent }, db);
}

/** Card redesign (owner-approved 2026-12-18): the line for a board card that has no message of its own (a conversation sent
 * up to a manager, one waiting for a board, a lead that needs someone). Everything the agent knows is what the card shows. */
export async function boardNoteLine(input: { subject: string; status: string; agent: string }): Promise<{ line: string | null; pending: boolean }> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return { line: null, pending: false };
  const key = noteKey(input.subject, input.agent, input.status);
  return queueLine({ key, kind: "note", id: 0, status: input.status, agent: input.agent, subject: input.subject }, null);
}

export function noteKey(subject: string, agent: string, status: string): string {
  return createHash("sha256").update(JSON.stringify(["note", subject.trim(), agent, status.trim()])).digest("hex").slice(0, 32);
}

/** The facts for a card with no message: its kind and what the card shows right now. */
export function noteFacts(subject: string, status: string): string {
  return [`Card: ${clip(subject, 80)}`, "", `What LeadFlow shows right now: ${clip(status.replace(/https?:\/\/\S+/g, "[link]"), 1000)}`].join("\n");
}

function queueLine(job: LineJob, db: any): { line: string | null; pending: boolean } {
  const saved = lines.get(job.key);
  if (saved) return { line: saved, pending: false };
  // Still waiting to try again: the board keeps checking (pending) until the line is written.
  if ((retryAfter.get(job.key) ?? 0) > Date.now()) return { line: null, pending: true };
  if (!inFlight.has(job.key) && !pending.has(job.key)) {
    pending.set(job.key, job);
    void drain(db);
  }
  return { line: null, pending: true };
}

type CardRow = { id: number; quickAction: string | null; body: string; metadata: string | null; createdAt: unknown };
async function readCard(db: any, messageId: number): Promise<CardRow | null> {
  const [row] = rowsOf(await db.execute(sql`SELECT id, quickAction, body, metadata, createdAt FROM ops_chat_messages WHERE id = ${messageId} LIMIT 1`));
  if (!row) return null;
  return { id: Number(row.id), quickAction: row.quickAction ?? null, body: String(row.body ?? ""),
    metadata: row.metadata == null ? null : typeof row.metadata === "string" ? row.metadata : JSON.stringify(row.metadata), createdAt: row.createdAt };
}

/** A card's line is written again when what it shows changes: its details, who has it, its status line. */
export function cardKey(row: CardRow, agent: string, status: string): string {
  return createHash("sha256").update(JSON.stringify(["card", row.id, agent, row.body, row.metadata, status.trim()])).digest("hex").slice(0, 32);
}

/** Never sent to the AI: ids, links, tokens and contact details (the line must not contain them anyway). */
const HIDDEN_KEY = /(^|_)(id|ids|url|urls|link|token|key|secret|phone|email|paymentmethodid|vapicallid|sessionid)$|Id$|Url$|Phone$|Email$/i;
function plainDetails(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value ?? null;
  if (Array.isArray(value)) return value.slice(0, 12).map((item) => plainDetails(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) if (!HIDDEN_KEY.test(key)) out[key] = plainDetails(item, depth + 1);
    return out;
  }
  return typeof value === "string" ? clip(value, 300) : value;
}

/** The facts for a card that is not a task: what kind of card, its message, its details and who has it. */
export function cardFacts(row: CardRow, status: string): string {
  let details: Record<string, unknown> = {};
  try { const parsed = row.metadata ? JSON.parse(row.metadata) : {}; if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) details = parsed; } catch { details = {}; }
  const board = details.boardCard as { claimedBy?: string | null; doneBy?: string | null; note?: string | null } | undefined;
  const { boardCard: _skip, ...rest } = details;
  const facts = [
    `Card: ${row.quickAction ?? "alert"}`,
    `The card's message: ${clip(row.body.replace(/https?:\/\/\S+/g, "[link]"), 900)}`,
    `Details: ${JSON.stringify(plainDetails(rest)).slice(0, 2500)}`,
    `On the board: ${board?.doneBy ? `marked done by ${board.doneBy.split(/\s+/)[0]}${board.note ? ` (note: ${clip(board.note, 160)})` : ""}`
      : board?.claimedBy ? `${board.claimedBy.split(/\s+/)[0]} is on it` : "nobody has taken it yet"}`,
    "",
    `What LeadFlow shows right now: ${clip(status, 500)}`,
  ];
  return facts.join("\n").slice(0, 7000);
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
  let facts: string;
  if (job.kind === "task") {
    const task = await readTask(db, job.id);
    if (!task || lineKey(task, `${job.agent}|${job.status}`) !== job.key) return; // changed meanwhile: the next look asks again
    const [isCleaner, conversation] = await Promise.all([
      isCleanerPhone(db, "customerPhone" in task ? task.customerPhone : null),
      recentConversation(db, task),
    ]);
    facts = taskFacts(task, { status: job.status, isCleaner, conversation });
  } else if (job.kind === "note") {
    facts = noteFacts(job.subject ?? "", job.status);
  } else {
    const row = await readCard(db, job.id);
    if (!row || cardKey(row, job.agent, job.status) !== job.key) return;
    facts = cardFacts(row, job.status);
  }
  const sdk = new Anthropic({ apiKey, baseURL: "https://api.anthropic.com", maxRetries: 0, timeout: 30_000 });
  const message = await sdk.messages.create({
    model: BOARD_AGENT_LINE_MODEL,
    max_tokens: BOARD_AGENT_LINE_MAX_TOKENS,
    system: agentInstructions(job.agent),
    output_config: { effort: BOARD_AGENT_LINE_EFFORT, format: { type: "json_schema", schema: LINE_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: facts }],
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
      .catch(() => { if (retryAfter.size >= MAX_CACHED) retryAfter.clear(); retryAfter.set(key, Date.now() + RETRY_MS); console.warn("[board-agent-line] could not write a line; the card shows no line and tries again later"); })
      .finally(() => { inFlight.delete(key); void drain(db); });
  }
}

/** Tests only. */
export function resetBoardAgentLinesForTests() { lines.clear(); pending.clear(); inFlight.clear(); retryAfter.clear(); }
/** Tests only: wait until nothing is being written. */
export async function settleBoardAgentLinesForTests() {
  for (let i = 0; i < 200 && (pending.size || inFlight.size); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}
