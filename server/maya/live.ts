/**
 * Maya in Command Chat, wired to the live app: the database, the salesperson's proven Claude call (same client, model,
 * effort and token limit), Instinct's reading rules and company knowledge, the live chat update and phone notification.
 * Started in the background after a Command Chat message is saved; never throws.
 */
import { answerAsMaya, answerThreadJoin, boardChatTeammates, continueAfterCall, MAYA_TEAMMATE, mayaSwitchOn, readChatRow, SHARED_INSTRUCTIONS_START, splitTeammateInstructions, withOwnInstructions, type MayaDeps, type SystemParts, type Teammate } from "./chat";
import { armTimer, fireDueTimers, fireTimer, timerWakeNote, type TimerRow, type TimerWake } from "./timers";
import { createMayaTools } from "./tools";
import { startAgentTyping, startAgentWorking } from "../chatTyping";
import { dutiesFor, dutiesInstructions, elevenLabsSpeech, mp3Seconds, startMorningUpdates, voiceFor, type MorningDeps } from "./morning";
import { pagesLine } from "./pageAccess";
import { recentBoardActivity } from "./boardMemory";
import { felixSwitch, mayStartAlone } from "./felixPause";

/** Maya's instructions (or a board teammate's: Maya's with their own name, job, chat and voice), then how to read
 * Instinct's records and Instinct's rules, then the company knowledge. In two parts (owner-approved 2026-12-29, AI cost
 * change 1, ./chat SystemParts): `shared` never names a teammate, a chat or a time, so it is the same for all of them;
 * put anything that differs between teammates in `own`. */
export async function mayaSystemPrompt(teammate: Teammate = MAYA_TEAMMATE): Promise<SystemParts> {
  const [{ AGENT_CONTEXT_INSTRUCTIONS, instinctReadingRules, instinctKnowledge }, rules, { AGENT_PERSONAS }, { TABLE_ANSWERS_NOTE }] = await Promise.all([
    import("../boardAgentContext"), import("../instinct/smsBookingQuoteGeneration"), import("../boardAgentLines"), import("./leanAnswer")]);
  const [readingRules, knowledge] = await Promise.all([instinctReadingRules(null), instinctKnowledge().catch(() => null)]);
  const instructions = splitTeammateInstructions(teammate, AGENT_PERSONAS[teammate.name] ?? null);
  const shared = [
    SHARED_INSTRUCTIONS_START, ...instructions.shared, TABLE_ANSWERS_NOTE, "",
    "=== CUSTOMER RECORDS (read_customer) ===",
    AGENT_CONTEXT_INSTRUCTIONS,
    "", "=== HOW INSTINCT READS THESE RECORDS AND MAKES BOOKING CHANGES ===",
    `Read a customer's records the same way Instinct does. Where these rules talk about the CURRENT incomingMessage, for you that is the team's request in the chat you are in (YOUR ROLE names it). Where they describe bookingAction, that is the format of your change_booking tool's bookingAction; replyText, task and the other answer fields are Instinct's, not yours: you act with your tools and answer the team in the chat.`,
    readingRules,
    "", rules.SMS_BOOK_AGAIN_INSTRUCTIONS,
    ...(knowledge ? ["", "=== COMPANY KNOWLEDGE AND HOW INSTINCT WRITES TO CUSTOMERS ===",
      "This is the prompt Instinct uses to text customers. Use it for what you know about the company, and write your texts to customers (text_customer) the same way.",
      knowledge] : []),
  ].join("\n");
  const own = [
    "=== YOUR ROLE ===", ...instructions.own,
    // Pages by board (owner-approved 2026-12-21, ./pageAccess).
    pagesLine(teammate.channel),
    `The CURRENT incomingMessage in Instinct's rules is, for you, the team's request in ${teammate.place}.`,
  ].join("\n");
  return { shared, own };
}

/** Called after a Command Chat or board message is saved (opsChat.sendMessage): Maya in Command Chat, a board's AI
 * teammates on their board. */
export async function answerCommandMessage(messageId: number): Promise<void> {
  try {
    const live = await liveMayaDeps();
    if (!live) return;
    await answerAsMaya(live.db, messageId, live.deps);
  } catch (error) {
    console.error(`[Maya] message ${messageId} stopped:`, error instanceof Error ? error.message : error);
  }
}

/** Add teammate (owner-approved 2026-12-23): the added teammate answers the thread's latest message. */
export async function answerThreadJoinLive(lineId: number): Promise<void> {
  try {
    const live = await liveMayaDeps();
    if (!live) return;
    await answerThreadJoin(live.db, lineId, live.deps);
  } catch (error) {
    console.error(`[Maya] thread join ${lineId} stopped:`, error instanceof Error ? error.message : error);
  }
}

/** The teammates' chat setup in the live app (shared by their chat answers and their timers). */
async function liveMayaDeps(): Promise<{ db: NonNullable<Awaited<ReturnType<typeof import("../db").getDb>>>; deps: MayaDeps } | null> {
  const [{ getDb }, { createSalesAgentClient, SALES_AGENT_MODEL }, { broadcastOpsUpdate }, { sendPushToAll }] = await Promise.all([
    import("../db"), import("../instinct/salesAgent/agent"), import("../sseBroadcast"), import("../webPush")]);
  const db = await getDb();
  if (!db) return null;
  const deps: MayaDeps = {
    switchOn: () => mayaSwitchOn(),
    client: () => {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) return null;
      return createSalesAgentClient(apiKey);
    },
    model: SALES_AGENT_MODEL,
    // AI cost Phase 3 (owner-approved 2026-12-31): each job's model from Settings → AI models (Sonnet 5.6 unless changed).
    models: async (key) => (await import("../aiModels")).choiceFor(key),
    // Their morning duties too (owner-approved 2026-12-20), so they can be asked about them, or for a summary, any time.
    system: async (teammate) => {
      const [base, duties] = await Promise.all([mayaSystemPrompt(teammate), dutiesFor(db, teammate).catch(() => null)]);
      const section = dutiesInstructions(duties);
      return section ? withOwnInstructions(base, section) : base;
    },
    // A call in a running plan wakes the teammate when it ends (owner-approved 2026-12-19, ./plans).
    tools: (message, teammate) => createMayaTools(db, message, { teammate, post: { broadcast: deps.broadcast, push: deps.push },
      continueAfterCall: async (note) => { await continueAfterCall(db, message, teammate, deps, note); } }),
    broadcast: (event, data) => broadcastOpsUpdate(event as never, data as never),
    push: (input) => sendPushToAll(input as never),
    // Timers (owner-approved 2026-12-20, ./timers): each one starts in the app once the reply that holds it is posted.
    armTimers: (replyId, timers) => {
      for (const timer of timers) {
        armTimer(timer.dueAt, Date.now(), () => { void fireTimer(db, replyId, timer.id, Date.now(), timerWake(db, deps), timerRefresh(deps)); });
      }
    },    // "Typing" while they work on an answer (owner-approved 2026-12-20, ../chatTyping).
    typing: startAgentTyping,
    // Working on a card: their photo at the top of the board (owner-approved 2026-12-23, ../chatTyping).
    working: startAgentWorking,
    // Board memory (owner-approved 2026-12-21, ./boardMemory): the board's recent main chat and cards, read before answering.
    boardContext: (message, teammate, rows, focus) => recentBoardActivity(db, { channel: teammate.channel, place: teammate.place, beforeId: message.id,
      skipIds: rows.map((row) => row.id), nowMs: Date.now(), ...(focus ? { focus } : {}) }),
  };
  return { db, deps };
}

/** The teammate who set a timer (the author of the reply it is saved on), in the chat it was set in. */
export function timerTeammate(row: Pick<TimerRow, "channel" | "authorName">): Teammate | null {
  const channel = row.channel ?? MAYA_TEAMMATE.channel;
  if (channel === MAYA_TEAMMATE.channel) return row.authorName === MAYA_TEAMMATE.name ? MAYA_TEAMMATE : null;
  return boardChatTeammates(channel).find((mate) => mate.name === row.authorName) ?? null;
}

/** The card a teammate's message works on (its agentFollowThrough cardId), else null. */
export function followThroughCardId(metadata: string | null | undefined): number | null {
  try {
    const card = metadata ? (JSON.parse(metadata) as { agentFollowThrough?: { cardId?: unknown } })?.agentFollowThrough?.cardId : null;
    return typeof card === "number" && Number.isInteger(card) && card > 0 ? card : null;
  } catch { return null; }
}

/** The teammates' setup for working on cards: the card-only tools, and who to ask. */
async function withCardTools(db: Parameters<typeof continueAfterCall>[0], deps: MayaDeps): Promise<import("./followThrough").FollowThroughDeps> {
  const [{ createCardTools }, { refreshNativeOperations }, { staffToAsk }] = await Promise.all([import("./followThroughTools"), import("../nativeOperationsRefresh"), import("./askPeople")]);
  return {
    ...deps,
    cardTools: (card, teammate) => createCardTools(db, card, teammate, {
      refreshBooking: async (bookingId) => { await refreshNativeOperations({ bookingIds: [bookingId] }, "booking change", { upcomingOnly: true }); },
    }),
    // Ask first (owner, 2026-12-27): the staff online now, else the owner.
    askPeople: () => staffToAsk(db, Date.now()),
  };
}

/** When a timer is up: the teammate is woken in the conversation that asked for it, with what to check and do. */
export function timerWake(db: Parameters<typeof continueAfterCall>[0], deps: MayaDeps): TimerWake {
  return async (row, timer) => {
    const [{ askFirstTools, cardPermissionNote, FOLLOW_THROUGH_AGENTS, lookForReminder, reopenUnanswered }, { personToTell, staffToAsk }, { cardIsOpen, unansweredBy }, { handoffTeammate }, { customerCheckNote }, { cardCustomerPhone }] = await Promise.all([
      import("./followThrough"), import("./askPeople"), import("./cardFollowUp"), import("./handoffs"), import("./cardDuty"), import("./cardAdmin")]);
    const cardId = followThroughCardId(row.metadata);
    let card = await readChatRow(db, cardId ?? row.threadParentId);
    const onCard = Boolean(card?.quickAction && card.quickAction in FOLLOW_THROUGH_AGENTS);
    // On a card in Command Chat any teammate can have set it, not only Maya (owner-approved 2026-12-30: theirs never ran).
    const teammate = timerTeammate(row) ?? (onCard ? handoffTeammate(row.authorName) : null);
    if (!teammate) return "failed";
    const request = await readChatRow(db, timer.requestId) ?? await readChatRow(db, row.id);
    if (!request) return "failed";
    // LeadFlow's own check on the customer's answer: the card is closed by now, so there is nothing to check and no AI call.
    // Unless a message that asked them something closed it and they never answered: then it opens again (owner, 2026-12-30).
    if (timer.waitFor && (!card || !cardIsOpen(card))) {
      if (!card || !timer.closedAt || !await deps.switchOn() || !await reopenUnanswered(db, card.id, timer)) return "answered";
      card = await readChatRow(db, card.id);
    }
    // Felix on his own (owner, 2026-12-30, ./felixPause): while it's off, his timers end here, before any AI call. LeadFlow's own
    // check above (re-opening a card whose question went unanswered) still runs.
    if (!mayStartAlone(teammate.name, await felixSwitch())) return "paused";
    if (card && onCard && cardIsOpen(card)) {
      if (!await deps.switchOn()) return "skipped";
      const tell = await personToTell(db, request, Date.now());
      const ended = await lookForReminder(db, await withCardTools(db, deps), { cardId: card.id, anchorId: row.id, teammate, reminder: { check: timer.check, tell, person: Boolean(tell) && tell === request.authorName, ...(timer.waitFor ? { waitFor: timer.waitFor } : {}),
        note: [timerWakeNote(timer, row.body, tell), ...(timer.waitFor === "customer" ? [customerCheckNote(await unansweredBy(db, cardCustomerPhone(card.metadata)).catch(() => null))] : []),
          // Owner-approved 2027-01-01: a check that finds nothing new posts nothing; one a person asked for always answers them.
          ...(Boolean(tell) && tell === request.authorName ? [] : ["If nothing changed since your last message on this card, finish with nothing_new true: nothing is posted."])].join("\n\n") } });
      if (ended !== "skipped") return ended === "failed" ? "failed" : "answered";
    }
    // A timer set while working a card (owner, 2026-12-27): the same ask-first rule as on the card.
    if (cardId) {
      const kind = card?.quickAction ?? null;
      const people = await staffToAsk(db, Date.now());
      return continueAfterCall(db, request, teammate, { ...deps, tools: async (message, mate) => askFirstTools(await deps.tools(message, mate), kind) },
        `${timerWakeNote(timer, row.body, await personToTell(db, request, Date.now()))}\n\n${cardPermissionNote(kind, people)}`);
    }
    return continueAfterCall(db, request, teammate, deps, timerWakeNote(timer, row.body));
  };
}

/** Refreshes the chat that shows the timer (Checking now…, then done). */
function timerRefresh(deps: MayaDeps): (row: TimerRow) => void {
  return (row) => deps.broadcast("new_message", { channel: row.channel ?? MAYA_TEAMMATE.channel, threadParentId: row.threadParentId ?? undefined });
}

/** The every-minute check (scheduled jobs): every teammate timer that is due and still waiting. Never throws. */
export async function fireDueAgentTimersLive(): Promise<number> {
  try {
    const live = await liveMayaDeps();
    if (!live) return 0;
    return await fireDueTimers(live.db, Date.now(), timerWake(live.db, live.deps), timerRefresh(live.deps));
  } catch (error) {
    console.error("[Agent timer] minute check stopped:", error instanceof Error ? error.message : error);
    return 0;
  }
}

/** After the card (owner-approved 2026-12-22, ./followThrough): the every-minute check starts the AI teammate who covers
 * each new card, with the card-only tools (portal reply, email reply, customer details). Never throws. */
export async function followThroughLive(): Promise<number> {
  try {
    const live = await liveMayaDeps();
    if (!live) return 0;
    const { followThroughNewCards } = await import("./followThrough");
    return await followThroughNewCards(live.db, await withCardTools(live.db, live.deps), Date.now());
  } catch (error) {
    console.error("[After the card] minute check stopped:", error instanceof Error ? error.message : error);
    return 0;
  }
}

/**
 * The morning update (owner-approved 2026-12-19, ./morning): the teammates with duties check them with the same AI call,
 * instructions and lookups as in their chat, post in their chat, and the update is spoken with ElevenLabs and stored like
 * chat attachments. Called by the 7:00 AM job and by Home's Refresh.
 */
export async function startMorningUpdatesLive(trigger: "schedule" | "refresh"): Promise<Awaited<ReturnType<typeof startMorningUpdates>>> {
  const [{ getDb }, { createSalesAgentClient, SALES_AGENT_MODEL }, { broadcastOpsUpdate }, { sendPushToAll }] = await Promise.all([
    import("../db"), import("../instinct/salesAgent/agent"), import("../sseBroadcast"), import("../webPush")]);
  const db = await getDb();
  if (!db) return { started: false, reason: "The database isn't available." };
  const deps: MorningDeps = {
    switchOn: () => mayaSwitchOn(),
    client: () => {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      return apiKey ? createSalesAgentClient(apiKey) : null;
    },
    model: SALES_AGENT_MODEL,
    // AI cost Phase 3 (owner-approved 2026-12-31): each job's model from Settings → AI models (Sonnet 5.6 unless changed).
    models: async (key) => (await import("../aiModels")).choiceFor(key),
    system: (teammate) => mayaSystemPrompt(teammate),
    tools: (message, teammate) => createMayaTools(db, message, { teammate, post: { broadcast: deps.broadcast, push: deps.push } }),
    speak: async (text, teammate, date) => {
      if (!process.env.ELEVENLABS_API_KEY) return null;
      const [{ storagePut }] = await Promise.all([import("../storage")]);
      const audio = await elevenLabsSpeech(text, voiceFor(teammate.name));
      const slug = `${teammate.channel}-${teammate.name}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const { url } = await storagePut(`morning-updates/${date}/${slug}-${Date.now()}.mp3`, audio, "audio/mpeg");
      return { url, seconds: mp3Seconds(audio.byteLength) };
    },
    // The write-up as a PDF on the post (owner-approved 2026-12-20), stored like chat files.
    document: async (title, text, byline) => (await import("./documents")).storeDocument(title, text, byline),
    broadcast: (event, data) => broadcastOpsUpdate(event as never, data as never),
    push: (input) => sendPushToAll(input as never),
  };
  return await startMorningUpdates(db, deps, trigger);
}
