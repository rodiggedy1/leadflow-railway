/**
 * Tool-based sales agent (Phase 2): the database readers behind its tools, bound to ONE conversation.
 * Read-only: each is an existing LeadFlow lookup (SELECT only). The phone number and session come from the conversation,
 * never from Claude. Kept apart from ./tools so the tools' tests run offline without a database.
 */
import type { getDb } from "../../db";
import { normalizePhone } from "../../utils/phone";
import { upcomingVisits } from "../claudeBookingActions";
import { readCustomerCard } from "../customerCard";
import { readThumbtackRequest } from "../smsCustomerRecords";
import type { SalesAgentReaders } from "./tools";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export function databaseSalesAgentReaders(db: Db, phone: string, sessionId: number | null): SalesAgentReaders {
  const normalized = normalizePhone(phone);
  return {
    leadRequest: async () => sessionId === null ? null : readThumbtackRequest(db, sessionId),
    customerCard: async () => normalized ? (await readCustomerCard(db, normalized)) as Record<string, unknown> | null : null,
    upcomingVisits: async () => normalized
      ? (await upcomingVisits(db, normalized, undefined, { includeContinuations: true })) as unknown as Array<Record<string, unknown>>
      : [],
  };
}
