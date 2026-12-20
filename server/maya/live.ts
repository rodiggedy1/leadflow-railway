/**
 * Maya in Command Chat, wired to the live app: the database, the salesperson's proven Claude call (same client, model,
 * effort and token limit), Instinct's reading rules and company knowledge, the live chat update and phone notification.
 * Started in the background after a Command Chat message is saved; never throws.
 */
import { answerAsMaya, continueAfterCall, MAYA_TEAMMATE, mayaSwitchOn, teammateInstructions, type MayaDeps, type Teammate } from "./chat";
import { createMayaTools } from "./tools";
import { dutiesFor, dutiesInstructions, elevenLabsSpeech, mp3Seconds, startMorningUpdates, voiceFor, type MorningDeps } from "./morning";

/** Maya's instructions (or a board teammate's: Maya's with their own name, job, chat and voice), then how to read
 * Instinct's records and Instinct's rules, then the company knowledge. */
export async function mayaSystemPrompt(teammate: Teammate = MAYA_TEAMMATE): Promise<string> {
  const [{ AGENT_CONTEXT_INSTRUCTIONS, instinctReadingRules, instinctKnowledge }, rules, { AGENT_PERSONAS }] = await Promise.all([
    import("../boardAgentContext"), import("../instinct/smsBookingQuoteGeneration"), import("../boardAgentLines")]);
  const [readingRules, knowledge] = await Promise.all([instinctReadingRules(null), instinctKnowledge().catch(() => null)]);
  return [
    teammateInstructions(teammate, AGENT_PERSONAS[teammate.name] ?? null), "",
    "=== CUSTOMER RECORDS (read_customer) ===",
    AGENT_CONTEXT_INSTRUCTIONS,
    "", "=== HOW INSTINCT READS THESE RECORDS AND MAKES BOOKING CHANGES ===",
    `Read a customer's records the same way Instinct does. Where these rules talk about the CURRENT incomingMessage, for you that is the team's request in ${teammate.place}. Where they describe bookingAction, that is the format of your change_booking tool's bookingAction; replyText, task and the other answer fields are Instinct's, not yours: you act with your tools and answer the team in the chat.`,
    readingRules,
    "", rules.SMS_BOOK_AGAIN_INSTRUCTIONS,
    ...(knowledge ? ["", "=== COMPANY KNOWLEDGE AND HOW INSTINCT WRITES TO CUSTOMERS ===",
      "This is the prompt Instinct uses to text customers. Use it for what you know about the company, and write your texts to customers (text_customer) the same way.",
      knowledge] : []),
  ].join("\n");
}

/** Called after a Command Chat or board message is saved (opsChat.sendMessage): Maya in Command Chat, a board's AI
 * teammates on their board. */
export async function answerCommandMessage(messageId: number): Promise<void> {
  try {
    const [{ getDb }, { createSalesAgentClient, SALES_AGENT_MODEL }, { broadcastOpsUpdate }, { sendPushToAll }] = await Promise.all([
      import("../db"), import("../instinct/salesAgent/agent"), import("../sseBroadcast"), import("../webPush")]);
    const db = await getDb();
    if (!db) return;
    const deps: MayaDeps = {
      switchOn: () => mayaSwitchOn(),
      client: () => {
        const apiKey = process.env.ANTHROPIC_API_KEY;
        if (!apiKey) return null;
        return createSalesAgentClient(apiKey);
      },
      model: SALES_AGENT_MODEL,
      // Their morning duties too (owner-approved 2026-12-20), so they can be asked about them, or for a summary, any time.
      system: async (teammate) => {
        const [base, duties] = await Promise.all([mayaSystemPrompt(teammate), dutiesFor(db, teammate).catch(() => null)]);
        const section = dutiesInstructions(duties);
        return section ? `${base}\n\n${section}` : base;
      },
      // A call in a running plan wakes the teammate when it ends (owner-approved 2026-12-19, ./plans).
      tools: (message, teammate) => createMayaTools(db, message, { teammate, post: { broadcast: deps.broadcast, push: deps.push },
        continueAfterCall: async (note) => { await continueAfterCall(db, message, teammate, deps, note); } }),
      broadcast: (event, data) => broadcastOpsUpdate(event as never, data as never),
      push: (input) => sendPushToAll(input as never),
    };
    await answerAsMaya(db, messageId, deps);
  } catch (error) {
    console.error(`[Maya] message ${messageId} stopped:`, error instanceof Error ? error.message : error);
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
