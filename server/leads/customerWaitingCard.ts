/**
 * The "Waiting on customer" card (owner-approved 2026-12-27): posted by the customer follow-ups (conversationFollowUpJob.ts)
 * when an existing customer who asked to book hasn't answered our last follow-up a day later, or when the AI says a person
 * must answer. One card per silence (the job claims it first in lead_followup_texts). The card carries the customer's
 * phone, so it goes to the board that customer's conversation is on (boardRouting.ts; an existing customer starts on the
 * schedule board). Claim / Mark done come with every board card. Sends nothing to anyone.
 */
import { opsChatMessages } from "../../drizzle/schema";

export const WAITING_CARD_ACTION = "customer_waiting";

export interface WaitingCardInput {
  phone: string;
  name: string | null;
  sessionId: number | null;
  anchorMs: number;
  requestAtMs: number;
  body: string;
  staffReason: string | null;
}

interface Inserter { insert(table: any): { values(row: Record<string, unknown>): Promise<unknown> } }

export async function postCustomerWaitingCard(db: Inserter, input: WaitingCardInput, broadcast: (event: string, data: Record<string, unknown>) => void): Promise<void> {
  await db.insert(opsChatMessages).values({
    channel: "command", authorName: "LeadFlow", authorRole: "system", body: input.body, quickAction: WAITING_CARD_ACTION,
    sessionId: input.sessionId,
    metadata: JSON.stringify({ customerPhone: `+1${input.phone}`, customerName: input.name, askedAtMs: input.requestAtMs, silenceAtMs: input.anchorMs, staffReason: input.staffReason }),
  });
  broadcast("new_message", { channel: "command" });
}
