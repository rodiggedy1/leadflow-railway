/**
 * Maya's line on the board (owner, 2026-12-18): "need an ai to write maya's line man, the agents are supposed to be smart
 * not stupid. they are an extension of instinct that will get smarter over time as they focus on their particular roles".
 *
 * A small AI writes the one or two sentences that introduce each task card on the Baseboard boards, the way a teammate
 * would: what came in, what has already been done, and what is still needed from the team.
 *
 * It reads the task and the conversation and asks the AI for one line. It never changes a task, never sends anything and
 * never touches Instinct or task creation. Until a line is ready the board shows only the agent's name and time, never a
 * canned line and never "typing…" (owner, 2026-12-18).
 *
 * Written once (owner-approved 2026-12-19: "conversations preserve history, while cards reflect current reality"): each
 * card's line is written the first time the card is shown, from what is known then, and saved in board_agent_lines (the
 * only table this file writes, migration 0091) with the agent, the card and the card's own time. It is never written
 * again: not when the card is claimed, a step is done, the status changes, nor after a release or restart.
 *
 * Instinct's context (owner, 2026-12-19, "give her instinct's everything" / "Build all 12"): every line is written with what
 * Instinct reads before it answers the customer (server/boardAgentContext.ts), read by Instinct's own code, read only.
 *
 * Card redesign (owner-approved 2026-12-18): every agent on the boards writes its own line (Felix, Mabel, Rafael, Madison…)
 * for every card it posts (payments, Launch27, lockouts, calls, alerts, leads), each in its own voice (AGENT_PERSONAS,
 * with the owner-approved mockup lines as examples). Same model, limits, cache and read-only rules as Maya's line.
 */
import { runInitialLeadDraftOn } from "./instinct/claudeAgentClient";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { CLAUDE_CUSTOMER_TASK_ACTION, customerTaskSchema, type CustomerTask } from "../shared/claudeCustomerTasks";
import { agentRequest, agentRequestMessageId } from "../shared/agentRequest";
import { phoneInDetails } from "./boardCustomerPicture";
import { agentSystemPrompt, contextFacts, instinctKnowledge, instinctReadingRules, readAgentContext, type AgentContext } from "./boardAgentContext";

/** A line the AI could not write is tried again a minute later; the board keeps waiting for it (owner: no limits). */
const RETRY_MS = 60_000;

type LineJob = { key: string; kind: "task" | "card" | "note"; id: number; status: string; agent: string; subject?: string;
  /** Note cards only: whose conversation it is and when the card was posted (owner-approved 2026-12-18: the customer picture). */
  phone?: string | null; since?: number | null };
const lines = new Map<string, string>();
const pending = new Map<string, LineJob>();
const inFlight = new Set<string>();
const retryAfter = new Map<string, number>();

const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : result?.rows ?? []);
/** Owner, 2026-12-18: the agents see everything, nothing is cut short (no character limits on what the AI reads). */
const plain = (value: string | null | undefined) => (value ? value.replace(/\s+/g, " ").trim() : "");
const envelopeSchema = z.object({ taskId: z.number().int().positive(), task: customerTaskSchema }).passthrough();

/** Which card a line belongs to: only the card itself, never what it shows (owner-approved 2026-12-19: a line is never
 * rewritten when the card's facts, status, owner or completion change). Task and message cards are their message;
 * cards with no message of their own are named by the board (escalation, "which board", lead moment). */
export function cardLineKey(kind: "message" | "note", id: string | number): string {
  const key = `${kind}:${String(id).trim()}`;
  return key.length <= 255 ? key : `${kind}:sha256:${createHash("sha256").update(String(id)).digest("hex")}`;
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
  // Owner, 2026-12-30: "the language of the agents is always \"can someone handle this\" vs \"i'm working on this now\"" and
  // "if it's something they are doing the language should reflect it".
  "When the facts say you are handling this card yourself, say in the first person what you are doing about it now (for example \"I'm moving her cleaning to 12:30 now and I'll text her once it's done.\"). Never ask someone else to do what you are doing.",
  "Only if something is still open that you are not handling, say plainly what someone needs to do (for example \"can someone call her back about the key?\").",
  // Owner, 2026-12-30, on "the automatic change didn't go through. I'm moving it by hand now": "what's this nonsense. write a proper thing."
  "Talk about the customer and the work, never about how LeadFlow works inside: never say a change was or wasn't automatic, didn't go through, is done by hand or by the system, and never repeat a status like \"Not done automatically\". Say what they want and what is happening (for example \"Dana wants today's cleaning pushed from 12:30 to 4:30. Moving it now and I'll text her once it's set.\").",
  "If everything is handled, just say so; do not invent work.",
  "Only say something was done if the facts mark it done or sent. \"What LeadFlow shows right now\" is the current state and always wins.",
  "Never invent names, times, prices, addresses or promises. Use first names only. No phone numbers, emails, IDs or links.",
  "One or two short sentences. Casual and clear. No greetings, no sign-off, no em dashes, no hashtags, at most one emoji.",
  "Do not repeat the task title word for word and do not quote the customer's whole message.",
  // Owner-approved 2026-12-21: a line on Onilda's card asked the team to close Laura's review, another open task.
  "Your line is about this card only. Everything else you are given (other open tasks, other conversations, the customer's history) is background to understand this card: never bring up another task or issue unless it is the same problem this card is about.",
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
    examples: ["Angela's card was declined 😕 Want me to text her a link to update her card?", "Angela's new card went through. All set."] },
  Rafael: { role: "sales lead: new leads, quotes and bookings",
    voice: "Upbeat and quick. Adds urgency when a lead is waiting on us. Celebrates bookings and the person who closed them.",
    examples: ["Nina from Thumbtack texted back about a deep clean next week and she's waiting on us. Can someone jump in? 🙏",
      "Ben called about a move-out clean and we missed it 😬 Jo's calling him back.", "Nina's booked for Tuesday! Nice one, Jo 🎉"] },
  Madison: { role: "the phone agent who answers customer calls",
    voice: "Short, clear call summaries: who called, what they wanted, what was done on the call.",
    examples: ["Ken called to book a standard cleaning. I booked him for Saturday at 10 and texted him the card link."] },
  Bloom: { role: "new inquiries", voice: "Friendly and quick. Says who reached out and what they want.", examples: [] },
  Scarlett: { role: "marketing and campaigns", voice: "Bright and to the point.", examples: [] },
  Amara: { role: "hiring: job applicants and interviews", voice: "Direct and encouraging. Says who applied or who to reach and why now.", examples: [] },
  Diego: { role: "renewal offers, and payroll for the cleaners", voice: "Friendly and practical. Says who is due and what to offer, or who is owed what.", examples: [] },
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
  const line = raw.replace(/[—–]/g, ",").replace(/\s+/g, " ").trim();
  return line ? line : null;
}

const who = (actor: { name: string } | null | undefined) => (actor?.name ? actor.name.split(/\s+/)[0] : null);

/** The facts the AI gets: the task as stored, the latest conversation and the card's current status line. */
export function taskFacts(task: CustomerTask, input: { status: string; isCleaner: boolean; conversation: string[]; agentReply?: string | null; handling?: string | null }): string {
  const channel = "email" in task ? "email" : "call" in task ? "phone call" : task.sessionId === null ? "no conversation (staff task)" : "text message";
  const name = plain(task.customerName) || "someone (name unknown)";
  // A card an AI teammate made itself while doing what someone asked on a board (owner-approved 2026-12-20): the facts say
  // so, instead of presenting the request as something the customer texted.
  const asked = "call" in task || "email" in task ? null : agentRequest(task);
  const facts = asked ? [
    `Customer: ${name}${input.isCleaner ? " (one of our cleaners)" : ""}`,
    `Came in by: ${plain(asked.asker)} asked ${asked.agent} in ${asked.place}. ${asked.agent} made this card while doing it; it is not a message from the customer.`,
  ] : [
    `From: ${name}${input.isCleaner ? " (one of our cleaners)" : ""}`,
    `Came in by: ${channel}`,
    `Task title: ${plain(task.title)}`,
    "Steps:",
    ...task.items.map((item) => `- ${plain(item.title)}: ${item.completedBy ? `done by ${who(item.completedBy)}` : "still open"}`),
    `Task: ${task.status === "done" ? `finished by ${who(task.completedBy) ?? "someone"}${task.completionNote ? ` (note: ${plain(task.completionNote)})` : ""}`
      : input.handling ? `you (${input.handling}) are handling this yourself right now; nobody else needs to pick it up`
      : task.status === "claimed" ? `${who(task.owner) ?? "someone"} is on it` : "nobody has taken it yet"}`,
  ];
  if ("call" in task) facts.push("", `Call transcript:\n${plain(task.call.transcript)}`);
  else if (asked) {
    facts.push("", `${plain(asked.asker)}'s request to ${asked.agent}: ${plain(asked.request)}`);
    facts.push(input.agentReply ? `${asked.agent}'s answer to ${plain(asked.asker)} after doing it: ${plain(input.agentReply)}` : `${asked.agent} hasn't answered ${plain(asked.asker)} yet.`);
  } else facts.push("", `Their message: ${plain(task.sourceText)}`);
  if (!asked && !("call" in task) && task.reply.text && task.reply.status === "sent") facts.push(`Our AI already replied: ${plain(task.reply.text)}`);
  if (!asked && !("call" in task) && task.reply.text && task.reply.status !== "sent") facts.push("Our AI's reply has not been sent.");
  if (input.conversation.length) facts.push("", "The conversation since this request (oldest first):", ...input.conversation);
  facts.push("", `What LeadFlow shows right now: ${plain(input.status)}`);
  return facts.join("\n");
}

/** The line for one task card, or null while it is being written (the board shows no line meanwhile). */
export async function boardAgentLine(db: any, input: { taskId: number; status: string; agent?: string }): Promise<{ line: string | null; pending: boolean }> {
  const key = cardLineKey("message", input.taskId);
  const saved = await savedLine(db, key);
  if (saved) return saved;
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return { line: null, pending: false };
  const task = await readTask(db, input.taskId);
  if (!task) return { line: null, pending: false };
  // A card an agent made while working (owner-approved 2026-12-20): its line waits for the agent's answer on the board,
  // so it is written knowing what the agent did (texts and calls included). The board keeps checking meanwhile.
  if (await waitingForAgent(db, task)) return { line: null, pending: true };
  const agent = input.agent?.trim() || "Maya";
  return queueLine({ key, kind: "task", id: input.taskId, status: input.status, agent }, db);
}

/** Card redesign (owner-approved 2026-12-18): the line for any other board card (payments, Launch27, lockouts, calls,
 * alerts, leads), written by the agent who posts it. Task cards go to boardAgentLine. */
export async function boardCardLine(db: any, input: { messageId: number; status: string; agent: string }): Promise<{ line: string | null; pending: boolean }> {
  const key = cardLineKey("message", input.messageId);
  const saved = await savedLine(db, key);
  if (saved) return saved;
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return { line: null, pending: false };
  const row = await readCard(db, input.messageId);
  if (!row) return { line: null, pending: false };
  if (row.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return boardAgentLine(db, { taskId: input.messageId, status: input.status, agent: input.agent });
  return queueLine({ key, kind: "card", id: input.messageId, status: input.status, agent: input.agent }, db);
}

/** Card redesign (owner-approved 2026-12-18): the line for a board card that has no message of its own (a conversation sent
 * up to a manager, one waiting for a board, a lead that needs someone). Everything the agent knows is what the card shows. */
export async function boardNoteLine(input: { subject: string; status: string; agent: string; phone?: string | null; since?: number | null; cardId?: string | null }, db: any = null): Promise<{ line: string | null; pending: boolean }> {
  const phone = input.phone?.replace(/\D/g, "").slice(-10) || null;
  // The board names the card (cardId); without one, the card is its kind, agent, customer and time, never what it shows.
  const key = cardLineKey("note", input.cardId?.trim() || JSON.stringify([input.subject.trim(), input.agent, phone, input.since ?? null]));
  const saved = await savedLine(db, key);
  if (saved) return saved;
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return { line: null, pending: false };
  return queueLine({ key, kind: "note", id: 0, status: input.status, agent: input.agent, subject: input.subject, phone, since: input.since ?? null }, db);
}

/** The facts for a card with no message: its kind and what the card shows right now. */
export function noteFacts(subject: string, status: string): string {
  return [`Card: ${plain(subject)}`, "", `What LeadFlow shows right now: ${plain(status)}`].join("\n");
}

/** The card's saved line, if it has one: first from memory, then from board_agent_lines (so a release or restart never
 * writes it again). While the line is being written nothing is read. A failed read counts as no line yet. */
async function savedLine(db: any, key: string): Promise<{ line: string; pending: false } | null> {
  const known = lines.get(key);
  if (known) return { line: known, pending: false };
  if (!db || pending.has(key) || inFlight.has(key)) return null;
  try {
    const [row] = rowsOf(await db.execute(sql`SELECT line FROM board_agent_lines WHERE cardKey = ${key} LIMIT 1`));
    const line = typeof row?.line === "string" && row.line.trim() ? row.line : null;
    if (!line) return null;
    lines.set(key, line);
    return { line, pending: false };
  } catch {
    console.warn("[board-agent-line] could not read saved lines");
    return null;
  }
}

/** Saves a new line once. If the card already has a saved line (written elsewhere meanwhile), that one is kept and shown:
 * one line per card, never a second. If saving fails the line is still shown from memory. */
async function saveLine(db: any, job: LineJob, line: string, postedAt: number | null): Promise<string> {
  if (!db) return line;
  try {
    await db.execute(sql`INSERT INTO board_agent_lines (cardKey, cardKind, agent, line, cardPostedAtMs, createdAtMs)
      VALUES (${job.key}, ${job.kind}, ${job.agent}, ${line}, ${postedAt === null ? null : Math.max(0, Math.round(postedAt))}, ${Date.now()})
      ON DUPLICATE KEY UPDATE id = id`);
    const [row] = rowsOf(await db.execute(sql`SELECT line FROM board_agent_lines WHERE cardKey = ${job.key} LIMIT 1`));
    return typeof row?.line === "string" && row.line.trim() ? row.line : line;
  } catch {
    console.warn("[board-agent-line] could not save a line; it is shown from memory");
    return line;
  }
}

function queueLine(job: LineJob, db: any): { line: string | null; pending: boolean } {
  const known = lines.get(job.key);
  if (known) return { line: known, pending: false };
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

/** Every detail goes to the AI, phone numbers, emails, ids and links included (owner, 2026-12-19: "at some point they will
 * have to call or text a client"). Only whitespace is tidied. */
function plainDetails(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((item) => plainDetails(item));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = plainDetails(item);
    return out;
  }
  return typeof value === "string" ? plain(value) : value;
}

/** The facts for a card that is not a task: what kind of card, its message, its details and who has it. */
export function cardFacts(row: CardRow, status: string): string {
  let details: Record<string, unknown> = {};
  try { const parsed = row.metadata ? JSON.parse(row.metadata) : {}; if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) details = parsed; } catch { details = {}; }
  const board = details.boardCard as { claimedBy?: string | null; doneBy?: string | null; note?: string | null } | undefined;
  const { boardCard: _skip, ...rest } = details;
  const facts = [
    `Card: ${row.quickAction ?? "alert"}`,
    `The card's message: ${plain(row.body)}`,
    `Details: ${JSON.stringify(plainDetails(rest))}`,
    `On the board: ${board?.doneBy ? `marked done by ${board.doneBy.split(/\s+/)[0]}${board.note ? ` (note: ${plain(board.note)})` : ""}`
      : board?.claimedBy ? `${board.claimedBy.split(/\s+/)[0]} is on it` : "nobody has taken it yet"}`,
    ...paymentLinkQuestion(row, details),
    "",
    `What LeadFlow shows right now: ${plain(status)}`,
  ];
  return facts.join("\n");
}

/** Owner, 2026-12-28: on a declined Booking CRM hold or charge that is still waiting for a new card, Mabel asks whether to
 * text the customer the card link (the card's "Yes, text the link" button answers her). Payments-page holds, cards with a
 * new card added and closed cards are unchanged. */
export function paymentLinkQuestion(row: Pick<CardRow, "quickAction">, details: Record<string, unknown>): string[] {
  if (row.quickAction !== "payment_recovery") return [];
  const target = details.target as { kind?: unknown } | undefined;
  if (target?.kind !== "visit" || details.resolution || details.newCard) return [];
  return ["", "Your question: end the line by asking whether we should text the customer a link to update their card (a person answers with the card's button). Do not ask whether someone can reach or call them."];
}

async function readTask(db: any, taskId: number): Promise<CustomerTask | null> {
  const [row] = rowsOf(await db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE id = ${taskId} AND quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} LIMIT 1`));
  if (!row) return null;
  try {
    const parsed = envelopeSchema.safeParse(typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata);
    return parsed.success && parsed.data.task.id === taskId ? parsed.data.task : null;
  } catch { return null; }
}

/** The agent writing the line when that agent works this card itself (../maya/followThrough picks it up: nobody has claimed
 * it, or an AI teammate has), else null (owner, 2026-12-30: "if it's something they are doing the language should reflect it"). */
export async function handledBy(task: CustomerTask, agent: string, db?: any): Promise<string | null> {
  if (task.status === "done") return null;
  const { followThroughTeammate, taskNeedsFollowThrough } = await import("./maya/followThrough");
  // The teammate this card goes to (owner-approved 2027-01-01: Instinct's tasks go to the teammate whose work they are,
  // ./maya/taskRouting); as before when that can't be read.
  const working = db ? await (await import("./maya/taskRouting")).workingTeammateName(db, task.id).catch(() => null) : null;
  if ((working ?? followThroughTeammate(CLAUDE_CUSTOMER_TASK_ACTION)?.name) !== agent) return null;
  const aiOwner = task.status === "claimed" && /^[a-z]+-ai$/.test(task.owner?.id ?? "") && task.owner?.name === agent;
  return aiOwner || taskNeedsFollowThrough({ task } as Record<string, unknown>) ? agent : null;
}

/** How long a card an agent made waits for the agent's answer before its line is written without it. */
export const AGENT_REPLY_WAIT_MS = 5 * 60_000;

/** The agent's answer on the board to the request it made the card for (its first message after the request), or null. */
async function agentReply(db: any, task: CustomerTask): Promise<string | null> {
  const asked = "call" in task || "email" in task ? null : agentRequest(task);
  const requestId = asked ? agentRequestMessageId(task.sourceMessageId) : null;
  if (!asked || requestId === null) return null;
  const [row] = rowsOf(await db.execute(sql`SELECT body FROM ops_chat_messages WHERE id > ${requestId} AND authorName = ${asked.agent}
    AND authorRole = 'agent' ORDER BY (replyToId = ${requestId}) DESC, id ASC LIMIT 1`));
  return row?.body ? String(row.body) : null;
}

async function waitingForAgent(db: any, task: CustomerTask): Promise<boolean> {
  if ("call" in task || "email" in task || !agentRequest(task)) return false;
  if (Date.now() - task.receivedAt > AGENT_REPLY_WAIT_MS) return false;
  return (await agentReply(db, task)) === null;
}

async function isCleanerPhone(db: any, phone: string | null): Promise<boolean> {
  const ten = (phone ?? "").replace(/\D/g, "").slice(-10);
  if (ten.length !== 10) return false;
  const rows = rowsOf(await db.execute(sql`SELECT id FROM cleaner_profiles WHERE isActive = 1 AND phone IS NOT NULL
    AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) = ${ten} LIMIT 1`));
  return rows.length > 0;
}

const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : new Date(String(value)).getTime();
  return Number.isFinite(ms) ? ms : null;
};

async function writeLine(db: any, job: LineJob): Promise<void> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return;
  let facts: string;
  let postedAt: number | null;
  let where: { sessionId?: number | null; phone?: string | null };
  if (job.kind === "task") {
    const task = await readTask(db, job.id);
    if (!task) return;
    postedAt = task.receivedAt;
    const phone = "customerPhone" in task ? task.customerPhone : null;
    const isCleaner = await isCleanerPhone(db, phone);
    // The conversation comes with Instinct's context below (owner, 2026-12-19: "give her instinct's everything").
    facts = taskFacts(task, { status: job.status, isCleaner, conversation: [], agentReply: await agentReply(db, task).catch(() => null), handling: await handledBy(task, job.agent, db) });
    where = { sessionId: task.sessionId, phone };
  } else if (job.kind === "note") {
    postedAt = job.since ?? null;
    facts = noteFacts(job.subject ?? "", job.status);
    where = { phone: job.phone ?? null };
  } else {
    const row = await readCard(db, job.id);
    if (!row) return;
    postedAt = msOf(row.createdAt);
    facts = cardFacts(row, job.status);
    let details: any = null;
    try { details = row.metadata ? JSON.parse(row.metadata) : null; } catch { details = null; }
    const sessionId = Number(details?.sessionId);
    where = { sessionId: Number.isSafeInteger(sessionId) && sessionId > 0 ? sessionId : null, phone: phoneInDetails(details) };
  }
  // Instinct's context (owner, 2026-12-19, "Build all 12"): read by Instinct's own code, read only. A failed read leaves it
  // out and never blocks the line.
  const nowMs = Date.now();
  let context: AgentContext;
  try { context = await readAgentContext(db, { ...where, nowMs }); }
  catch { console.warn("[board-agent-line] Instinct's context unavailable; the line is written without it"); context = await readAgentContext(null, { nowMs }); }
  // Whitespace only; nothing is hidden (phone numbers, emails, ids and links included).
  context = { ...context, payload: plainDetails(context.payload) as Record<string, unknown> };
  facts = [facts, "", ...contextFacts(context, { nowMs, postedAt })].join("\n");
  let knowledge: string | null = null;
  try { knowledge = await instinctKnowledge(); } catch { console.warn("[board-agent-line] company knowledge unavailable; the line is written without it"); }
  // The part every line shares comes first and is stored once; this card's rules and the agent's own voice come last
  // (AI cost, owner-approved 2026-12-29).
  const [sharedReadingRules, readingRules] = await Promise.all([instinctReadingRules(null), instinctReadingRules(context.records)]);
  const { systemPrompt, sharedSystemChars } = agentSystemPrompt({ lineRules: LINE_INSTRUCTIONS,
    whoYouAre: agentInstructions(job.agent).slice(LINE_INSTRUCTIONS.length).trim(), sharedReadingRules,
    cardReadingRules: readingRules.slice(sharedReadingRules.length).trim(), knowledge });
  // Fix 2026-12-18 (owner: "reuse what we already have"): no line ever came back on production from this file's own call
  // (claude-haiku-5-5), while the salesperson AI works there. The line is now written by the salesperson's own call,
  // unchanged (server/instinct/claudeAgentClient.ts: same model, settings, answer format and error handling).
  const result = await runInitialLeadDraftOn("messages_api", {
    systemPrompt,
    sharedSystemChars,
    userPrompt: facts,
    outputSchema: LINE_SCHEMA as unknown as Record<string, unknown>,
    // The instructions now carry the company knowledge, as Instinct's do: cached for an hour, like Instinct's texts.
    cacheTtl: "1h",
    usageKind: "card_introduction",
  });
  let parsed: unknown = null;
  try { parsed = JSON.parse(result.finalSmsText); } catch { parsed = null; }
  const line = readLineAnswer(parsed);
  if (!line) throw new Error("BOARD_AGENT_LINE_UNREADABLE");
  lines.set(job.key, await saveLine(db, job, line, postedAt));
  retryAfter.delete(job.key);
}

async function drain(db: any): Promise<void> {
  // Every waiting line is written straight away (owner, 2026-12-18: no limits).
  while (pending.size) {
    const [key, job] = pending.entries().next().value as [string, LineJob];
    pending.delete(key);
    inFlight.add(key);
    void writeLine(db, job)
      .catch(() => { retryAfter.set(key, Date.now() + RETRY_MS); console.warn("[board-agent-line] could not write a line; the card shows no line and tries again later"); })
      .finally(() => { inFlight.delete(key); void drain(db); });
  }
}

/** Tests only. */
export function resetBoardAgentLinesForTests() { lines.clear(); pending.clear(); inFlight.clear(); retryAfter.clear(); }
/** Tests only: wait until nothing is being written. */
export async function settleBoardAgentLinesForTests() {
  for (let i = 0; i < 2000 && (pending.size || inFlight.size); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}
