/**
 * Maya in Command Chat, wired to the live app: the database, the salesperson's proven Claude call (same client, model,
 * effort and token limit), Instinct's reading rules and company knowledge, the live chat update and phone notification.
 * Started in the background after a Command Chat message is saved; never throws.
 */
import { answerAsMaya, MAYA_INSTRUCTIONS, mayaSwitchOn, type MayaDeps } from "./chat";
import { createMayaTools } from "./tools";

/** Maya's instructions: her own, then how to read Instinct's records and Instinct's rules, then the company knowledge. */
export async function mayaSystemPrompt(): Promise<string> {
  const [{ AGENT_CONTEXT_INSTRUCTIONS, instinctReadingRules, instinctKnowledge }, rules] = await Promise.all([
    import("../boardAgentContext"), import("../instinct/smsBookingQuoteGeneration")]);
  const [readingRules, knowledge] = await Promise.all([instinctReadingRules(null), instinctKnowledge().catch(() => null)]);
  return [
    MAYA_INSTRUCTIONS, "",
    "=== CUSTOMER RECORDS (read_customer) ===",
    AGENT_CONTEXT_INSTRUCTIONS,
    "", "=== HOW INSTINCT READS THESE RECORDS AND MAKES BOOKING CHANGES ===",
    "Read a customer's records the same way Instinct does. Where these rules talk about the CURRENT incomingMessage, for you that is the team's request in Command Chat. Where they describe bookingAction, that is the format of your change_booking tool's bookingAction; replyText, task and the other answer fields are Instinct's, not yours: you act with your tools and answer the team in the chat.",
    readingRules,
    "", rules.SMS_BOOK_AGAIN_INSTRUCTIONS,
    ...(knowledge ? ["", "=== COMPANY KNOWLEDGE AND HOW INSTINCT WRITES TO CUSTOMERS ===",
      "This is the prompt Instinct uses to text customers. Use it for what you know about the company, and write your texts to customers (text_customer) the same way.",
      knowledge] : []),
  ].join("\n");
}

/** Called after a Command Chat message is saved (opsChat.sendMessage). */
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
      system: mayaSystemPrompt,
      tools: (message) => createMayaTools(db, message),
      broadcast: (event, data) => broadcastOpsUpdate(event as never, data as never),
      push: (input) => sendPushToAll(input as never),
    };
    await answerAsMaya(db, messageId, deps);
  } catch (error) {
    console.error(`[Maya] message ${messageId} stopped:`, error instanceof Error ? error.message : error);
  }
}
