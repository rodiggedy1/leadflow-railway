/**
 * A visit the team completed in the team portal is locked like a past visit (owner, 2026-12-13): "nothing changes payroll
 * when the day is past or the job is marked completed". Staff and the AI can no longer cancel it, change its price or
 * extras, or change its team; whole-booking changes leave it as it is (as they leave past visits).
 *
 * Reopen job (Booking CRM) stays the one deliberate way to undo a completion made by mistake. Team portal progress,
 * photos, payments, payroll adjustments and reviews are not affected.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { cleanerPortalJobProgress } from "../drizzle/schema";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;

export const COMPLETED_VISIT_MESSAGE =
  "This visit was completed by the team and can't be changed. If it was marked completed by mistake, reopen it first (Booking CRM → Field management → Reopen job).";

/** The visits among `jobIds` that the team marked completed in the team portal. */
export async function portalCompletedJobIds(q: Q, jobIds: number[]): Promise<Set<number>> {
  const ids = Array.from(new Set(jobIds.filter(id => Number.isSafeInteger(id) && id > 0)));
  if (!ids.length) return new Set();
  const rows = await q.select({ id: cleanerPortalJobProgress.leadflowJobId }).from(cleanerPortalJobProgress)
    .where(and(inArray(cleanerPortalJobProgress.leadflowJobId, ids), eq(cleanerPortalJobProgress.jobStatus, "completed")));
  return new Set(rows.map(row => row.id));
}

/** Refuse a change to any visit the team completed in the portal. */
export async function refusePortalCompleted(q: Q, jobIds: number[]): Promise<void> {
  if ((await portalCompletedJobIds(q, jobIds)).size) throw new TRPCError({ code: "BAD_REQUEST", message: COMPLETED_VISIT_MESSAGE });
}
