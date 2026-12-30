// One job, one card (owner-approved 2026-12-30, "Build all five fixes", fix 5). The same request arriving again another way or
// another day (a text on Monday, an email on Wednesday, a call) made a second card, so two teammates worked one job and one of
// the cards stayed open for good. Now the teammate who picks up a card is shown the same customer's other open task cards and
// says when it is the very same job: the newer card is then closed into the older one.
// - The AI decides, by meaning, in the turn it has anyway. The code only offers cards of the same customer, by phone and email.
// - Nothing is lost: the older card gets the newer message in its thread, and the steps it didn't have yet.
// - Left alone: a different request (new day, new card: owner, 2026-12-27), a cleaner's phone (they text about many customers),
//   booking changes (./changeParts has its own rule), changed-elsewhere and declined-payment cards, and a newer card that a
//   person has, that someone is on, or that has a reminder waiting.
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { bookings, opsChatMessages } from "../../drizzle/schema";
import { bookingActionKey } from "../../shared/claudeBookingActions";
import { CLAUDE_CUSTOMER_TASK_ACTION, changeFlagOf, changePartIds, isLaunch27ChangeTask, isPaymentRecoveryTask, type CustomerTask, type TaskActor } from "../../shared/claudeCustomerTasks";
import { easternTime, timersFromMetadata } from "../maya/timers";
import { addToOpenTask, createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;
const LOOK_BACK_DAYS = 60, SHOWN = 8;
const rowsOf = (result: unknown): Record<string, any>[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : (result as Record<string, any>[]) ?? []);
const phoneOf = (value: unknown) => { const digits = String(value ?? "").replace(/\D/g, ""); return digits.length >= 10 ? digits.slice(-10) : null; };
const emailOf = (value: unknown) => (typeof value === "string" && value.includes("@") ? value.trim().toLowerCase() : null);
const short = (text: string, max: number) => { const plain = text.replace(/\s+/g, " ").trim(); return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain; };
const byPerson = (task: CustomerTask) => (task.owner && !/^[a-z]+-ai$/.test(task.owner.id) ? task.owner.name : null);

const emailsOn = (task: CustomerTask) => ("email" in task ? [emailOf(task.email.fromEmail), emailOf(task.email.replyToEmail)] : []).flatMap((email) => email ?? []);
/** How it came in. */
const cameBy = (task: CustomerTask) => ("email" in task ? "email" : "call" in task ? "call" : /^(maya-chat:|board-ai:)/.test(task.sourceMessageId) ? "added here" : "text");
/** Cards with a rule of their own: never the same job as another card. */
const ownRule = (task: CustomerTask) => isLaunch27ChangeTask(task) || isPaymentRecoveryTask(task);

/** The customer's phones and emails, also the ones only their bookings have. */
async function whoIsIt(db: Db, task: CustomerTask): Promise<{ phones: Set<string>; emails: Set<string> }> {
  const phones = new Set([phoneOf(task.customerPhone)].flatMap((phone) => phone ?? [])), emails = new Set(emailsOn(task));
  const forms = Array.from(phones).flatMap((phone) => [`+1${phone}`, phone, `1${phone}`]);
  const found = [
    ...(forms.length ? await db.select({ phone: bookings.customerPhone, email: bookings.customerEmail }).from(bookings).where(inArray(bookings.customerPhone, forms)) : []),
    ...(emails.size ? await db.select({ phone: bookings.customerPhone, email: bookings.customerEmail }).from(bookings).where(inArray(sql`LOWER(${bookings.customerEmail})`, Array.from(emails))) : []),
  ] as Array<{ phone: string; email: string }>;
  for (const row of found) {
    const phone = phoneOf(row.phone), email = emailOf(row.email);
    if (phone) phones.add(phone);
    if (email) emails.add(email);
  }
  return { phones, emails };
}

export type OtherCard = { task: CustomerTask; lastSaid: string | null };
/** The same customer's other open task cards, oldest first. */
export async function otherOpenCards(db: Db, cardId: number, now = Date.now()): Promise<OtherCard[]> {
  const { parseTask } = createClaudeCustomerTaskPersistence();
  const open = rowsOf(await db.execute(sql`SELECT * FROM ops_chat_messages WHERE quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} AND channel = 'command'
    AND metadata NOT LIKE ${'%"status":"done"%'} ORDER BY id`)).flatMap((row) => { try { return [parseTask(row)]; } catch { return []; } });
  const mine = open.find((task) => task.id === cardId);
  if (!mine || ownRule(mine) || open.length < 2) return [];
  const { phones, emails } = await whoIsIt(db, mine);
  // A cleaner or team phone texts about a different customer each job (owner, 2026-12-27).
  const own = phoneOf(mine.customerPhone);
  if (own && rowsOf(await db.execute(sql`SELECT id FROM cleaner_profiles WHERE RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) = ${own} LIMIT 1`)).length) return [];
  const others = open.filter((task) => task.id !== cardId && !ownRule(task) && now - task.receivedAt < LOOK_BACK_DAYS * 86_400_000
    && (phones.has(phoneOf(task.customerPhone) ?? "-") || emailsOn(task).some((email) => emails.has(email)))).slice(-SHOWN);
  if (!others.length) return [];
  const said = await db.select({ cardId: opsChatMessages.threadParentId, body: opsChatMessages.body, authorName: opsChatMessages.authorName }).from(opsChatMessages)
    .where(inArray(opsChatMessages.threadParentId, others.map((task) => task.id))).orderBy(opsChatMessages.id) as Array<{ cardId: number; body: string; authorName: string }>;
  const last = new Map(said.filter((row) => row.body !== "On it…").map((row) => [row.cardId, `${row.authorName}: ${short(row.body, 300)}`] as const));
  return others.map((task) => ({ task, lastSaid: last.get(task.id) ?? null }));
}

/** What the teammate reads about them (null: there are none). */
export function otherCardsNote(cards: readonly OtherCard[]): string | null {
  if (!cards.length) return null;
  return [
    "THIS CUSTOMER'S OTHER OPEN CARDS:",
    ...cards.map(({ task, lastSaid }) => [`- Card ${task.id} (${cameBy(task)}, ${easternTime(task.receivedAt)}${byPerson(task) ? `, ${byPerson(task)} has it` : ""}): "${short(task.title, 120)}". They asked: "${short(task.sourceText, 400)}"`,
      `  Steps: ${task.items.map((item) => `${item.completedBy ? "(done)" : "(open)"} ${short(item.title, 120)}`).join("; ")}.${lastSaid ? ` Last said on it: ${lastSaid}` : ""}`].join("\n")),
    "ONE JOB, ONE CARD: when this card asks for the very same thing as one of those, don't do or ask it again here. Call finish_card with same_job_as set to that card's id, and in also_needed the ids of steps on the newer card that the older one doesn't have. LeadFlow then closes the newer card into the older one, with the message on it, and the work goes on there.",
    "The same customer is not the same job. Another cleaning, date or address, a new question, or any doubt: leave same_job_as out, keep both cards, and work this one as usual.",
  ].join("\n");
}

export type Joined = { kept: number; closed: number };
/** Closes the newer of two cards into the older one. Returns why not, when it can't be. */
export async function joinSameJob(db: Db, input: { cardId: number; otherId: number; alsoNeeded: readonly string[]; teammate: { name: string; actor: TaskActor } }, now = Date.now()): Promise<Joined | string> {
  const { parseTask, taskRow, saveTask } = createClaudeCustomerTaskPersistence();
  if (!(await otherOpenCards(db, input.cardId, now)).some(({ task }) => task.id === input.otherId)) return `Card ${input.otherId} is not another open card of this customer.`;
  return db.transaction(async (tx: Db): Promise<Joined | string> => {
    // Locked in one order, so two teammates joining the same two cards never wait on each other.
    const older = parseTask(await taskRow(tx, Math.min(input.cardId, input.otherId))), newer = parseTask(await taskRow(tx, Math.max(input.cardId, input.otherId)));
    if (older.status === "done" || newer.status === "done") return "One of the two cards was closed meanwhile.";
    const person = byPerson(newer);
    if (person) return `${person} has the newer card (${newer.id}), so it stays open.`;
    if (changePartIds(newer).length || newer.items.some((item) => changeFlagOf(item.id))
      || rowsOf(await tx.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${bookingActionKey(newer.id)}`)).length) return `The newer card (${newer.id}) has a booking change on it, so it stays its own card.`;
    const thread = await tx.select({ metadata: opsChatMessages.metadata }).from(opsChatMessages)
      .where(and(eq(opsChatMessages.threadParentId, newer.id), like(opsChatMessages.metadata, "%\"agent%"))) as Array<{ metadata: string | null }>;
    if (thread.some((row) => timersFromMetadata(row.metadata).some((timer) => timer.status === "waiting"))) return `A reminder is still waiting on the newer card (${newer.id}), so it stays open.`;
    const working = (metadata: string | null) => { try { return JSON.parse(metadata ?? "")?.agentFollowThrough?.state === "working"; } catch { return false; } };
    if (newer.id !== input.cardId && thread.some((row) => working(row.metadata))) return `Someone is on the newer card (${newer.id}) right now.`;

    const extra = newer.items.filter((item) => input.alsoNeeded.includes(item.id) && !item.completedBy);
    const from = "email" in newer ? ` by email (${newer.email.fromEmail}, "${short(newer.email.subject, 120)}")` : "call" in newer ? " on a call" : cameBy(newer) === "text" ? " by text" : "";
    const quote = "call" in newer ? newer.items.map((item) => item.evidenceQuote).join(" … ") : newer.sourceText, owner = byPerson(older);
    await tx.insert(opsChatMessages).values({ channel: "command", authorName: input.teammate.name, authorRole: "agent", threadParentId: older.id, metadata: JSON.stringify({ sameJob: { closed: newer.id } }),
      body: `${owner ? `@${owner} ` : ""}The same request came in again${from}, ${easternTime(newer.receivedAt)}: "${short(quote, 1500)}"\nI closed that second card, so it's all on this one.${extra.length ? ` New here: ${extra.map((item) => short(item.title, 200)).join("; ")}.` : ""}` });
    if (extra.length) await addToOpenTask(tx, older, { key: `same-job:${newer.id}`, sourceMessageId: newer.sourceMessageId, text: quote, items: extra.map((item) => ({ title: item.title })), itemPrefix: "joined" }, now);
    // Back to the bottom of the board, where new things appear.
    else await tx.update(opsChatMessages).set({ createdAt: new Date(now) }).where(eq(opsChatMessages.id, older.id));

    const { actor } = input.teammate;
    for (const item of newer.items) {
      if (item.completedBy) continue;
      item.completedBy = actor;
      item.completedAt = now;
      newer.activity.push({ action: "item_completed", actor, at: now, note: item.id });
    }
    Object.assign(newer, { owner: actor, claimedAt: newer.claimedAt ?? now, status: "done", completedAt: now, completedBy: actor, completionNote: `Same job as card #${older.id}, which stays open until it's done.` });
    newer.activity.push({ action: "completed", actor, at: now, note: newer.completionNote });
    await saveTask(tx, newer);
    console.info(`[SameJob] ${input.teammate.name} closed card ${newer.id} into card ${older.id}`);
    return { kept: older.id, closed: newer.id };
  });
}
