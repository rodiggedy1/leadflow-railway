/**
 * Claim for found leads (owner-approved 2026-12-15). A found lead has a conversation but no Command chat card, so the
 * claim is saved where the chat-card Claim already writes it for the Lead List: conversation_sessions.assignedAgentName
 * (and assignedAgentId). Nothing is sent and no other record changes.
 */
import { sql } from "drizzle-orm";

interface Executor { execute(query: any): Promise<any> }
export type ClaimCaller = { id: string; name: string; isOwner: boolean };

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const affected = (result: any): number => Number((Array.isArray(result) ? result[0] : result)?.affectedRows ?? 0);

/** Same agent lookup as the chat-card Claim: an agent's own id, or the owner's agent row by name. */
async function callerAgentId(db: Executor, caller: ClaimCaller): Promise<number | null> {
  if (!caller.isOwner) {
    const parsed = parseInt(caller.id, 10);
    return Number.isNaN(parsed) ? null : parsed;
  }
  const [agent] = rowsOf(await db.execute(sql`SELECT id FROM agents WHERE name = ${caller.name} LIMIT 1`));
  return agent ? Number(agent.id) : null;
}

export async function claimLeadSession(db: Executor, sessionId: number, caller: ClaimCaller, now = Date.now()):
  Promise<{ success: true; claimedBy: string; claimedAt: number } | { success: false; alreadyClaimedBy: string } | { success: false; notFound: true }> {
  const agentId = await callerAgentId(db, caller);
  // Only an unclaimed lead is claimed (one statement, so two people pressing Claim at once cannot both win).
  const result = await db.execute(sql`UPDATE conversation_sessions
    SET assignedAgentName = ${caller.name}, assignedAgentId = COALESCE(${agentId}, assignedAgentId)
    WHERE id = ${sessionId} AND (assignedAgentName IS NULL OR assignedAgentName = '')`);
  if (affected(result) > 0) return { success: true, claimedBy: caller.name, claimedAt: now };
  const [row] = rowsOf(await db.execute(sql`SELECT assignedAgentName FROM conversation_sessions WHERE id = ${sessionId} LIMIT 1`));
  if (!row) return { success: false, notFound: true };
  return { success: false, alreadyClaimedBy: String(row.assignedAgentName) };
}

export async function unclaimLeadSession(db: Executor, sessionId: number, caller: ClaimCaller):
  Promise<{ success: true } | { success: false; claimedBy: string }> {
  const result = await db.execute(sql`UPDATE conversation_sessions SET assignedAgentId = NULL, assignedAgentName = NULL
    WHERE id = ${sessionId} AND assignedAgentName = ${caller.name}`);
  if (affected(result) > 0) return { success: true };
  const [row] = rowsOf(await db.execute(sql`SELECT assignedAgentName FROM conversation_sessions WHERE id = ${sessionId} LIMIT 1`));
  const holder = typeof row?.assignedAgentName === "string" ? row.assignedAgentName.trim() : "";
  return holder ? { success: false, claimedBy: holder } : { success: true };
}
