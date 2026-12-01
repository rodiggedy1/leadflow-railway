/**
 * "What Instinct knows" in the conversation (owner-approved 2026-12-01, option 1): the same booking information and
 * customer card the AI reads with each text, for staff to see in the SMS conversation. It runs the AI's own lookup
 * (createSmsCustomerRecordsReader) for this conversation's phone number, so staff and Instinct always see the same facts.
 * Read-only. null for a conversation whose number has no LeadFlow booking information (for example a new lead).
 */
import { sql } from "drizzle-orm";
import type { getDb } from "../db";
import { createSmsCustomerRecordsReader } from "./smsCustomerRecords";
import { readVoiceCustomerBookingContext } from "./voiceCustomerBookingLookup";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rowsOf = (result: unknown): Array<Record<string, unknown>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, unknown>> : [];
};

export type ConversationCustomerCard = {
  upcomingBooking: Record<string, unknown> | null;
  scheduledVisits: Array<Record<string, unknown>>;
  customerCard: { bookings: Array<Record<string, unknown>>; lastCleaning: { date: string; price: string | null; team: string | null } | null } | null;
  openRequests: Array<{ title: string; status: string }>;
};

export async function conversationCustomerCard(db: Db, sessionId: number): Promise<ConversationCustomerCard | null> {
  const [session] = rowsOf(await db.execute(sql`SELECT leadPhone FROM conversation_sessions WHERE id = ${sessionId} LIMIT 1`));
  const phone = typeof session?.leadPhone === "string" ? session.leadPhone : null;
  if (!phone) return null;
  const records = await createSmsCustomerRecordsReader(db, readVoiceCustomerBookingContext)({ sessionId, fromPhone: phone } as never);
  const context = (records.bookingContext ?? {}) as Record<string, unknown>;
  const card = (context.customerCard ?? null) as ConversationCustomerCard["customerCard"];
  const upcoming = (context.upcomingBooking ?? null) as Record<string, unknown> | null;
  const scheduled = Array.isArray(context.scheduledVisits) ? context.scheduledVisits as Array<Record<string, unknown>> : [];
  if (!card && !upcoming && !scheduled.length) return null;
  return { upcomingBooking: upcoming, scheduledVisits: scheduled, customerCard: card,
    openRequests: (records.openStaffTasks ?? []).map(task => ({ title: task.title, status: task.status })) };
}
