import { sql } from "drizzle-orm";

// Database cost (owner, 2026-12-28): the unanswered-texts badge reads every open customer-service conversation. Same rows
// and columns as the earlier query; the comment hint names the (leadSource, csResolvedAt) index (migration 0109) so TiDB
// reads only those conversations instead of the whole table. Before that index exists the hint is only a warning.

export type OpenCsSession = { id: number; leadName: string | null; leadPhone: string; messageHistory: string; lastCustomerReplyAt: number | null };

type Executor = { execute: (query: ReturnType<typeof sql>) => Promise<unknown> };

export async function readOpenCsSessions(db: Executor): Promise<OpenCsSession[]> {
  const result: any = await db.execute(sql`SELECT /*+ USE_INDEX(conversation_sessions, ix_conversation_sessions_source_resolved) */
    id, leadName, leadPhone, messageHistory, lastCustomerReplyAt FROM conversation_sessions
    WHERE (leadSource = 'cs-inbound' OR leadSource = 'cs-inbound-cleaner' OR leadSource = 'cs_initiated') AND csResolvedAt IS NULL`);
  const rows: any[] = Array.isArray(result) ? (Array.isArray(result[0]) ? result[0] : result) : (result?.rows ?? []);
  return rows.map(row => ({
    id: Number(row.id),
    leadName: row.leadName ?? null,
    leadPhone: String(row.leadPhone ?? ""),
    messageHistory: String(row.messageHistory ?? ""),
    lastCustomerReplyAt: row.lastCustomerReplyAt === null || row.lastCustomerReplyAt === undefined ? null : Number(row.lastCustomerReplyAt),
  }));
}
