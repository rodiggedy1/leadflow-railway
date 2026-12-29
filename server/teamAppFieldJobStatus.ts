/**
 * Team app status onto the field jobs list (owner-approved 2026-12-06). The team app (On the way, Arrived, Start,
 * Complete) saves its progress in cleaner_portal_job_progress only, while the field automations (check-in reminder,
 * no-show alert, ETA call, mid-job check-in text, completion) read cleaner_jobs. This copies each tap onto the visit's
 * cleaner_jobs row with the same values the retired status route wrote, so those automations see the team's real status.
 * - Field values as the retired route: On the way -> on_the_way + ETA; Arrived and Start -> in_progress (ETA cleared);
 *   Complete -> completed (job and booking status, completedAt). The no-show / late-ETA cards are marked done and kept.
 * - Sends nothing: the team app already texts the customer itself; the retired route's texts are not used.
 * - Never fails the team's tap: problems are logged only.
 */
import { and, eq, inArray } from "drizzle-orm";
import { cleanerJobs, jobAlerts } from "../drizzle/schema";
import { getDb } from "./db";
import type { leadflowJobs } from "../drizzle/schema";

export type TeamAppStatus = "on_the_way" | "arrived" | "in_progress" | "completed";
type Visit = Pick<typeof leadflowJobs.$inferSelect, "id" | "bookingId" | "launch27BookingId" | "jobDate">;

/** Which cleaner_jobs rows belong to this visit: native rows by -visit id; a Launch27-only visit by its Launch27 booking that day. */
function visitRows(visit: Visit) {
  if (visit.bookingId === null && visit.launch27BookingId) {
    return and(eq(cleanerJobs.bookingId, visit.launch27BookingId), eq(cleanerJobs.jobDate, visit.jobDate));
  }
  return eq(cleanerJobs.bookingId, -visit.id);
}

export function fieldJobValues(status: TeamAppStatus, input: { etaTimestamp?: number | null; etaTimeStr?: string | null; now?: Date } = {}) {
  const now = input.now ?? new Date();
  if (status === "on_the_way") {
    return { jobStatus: "on_the_way" as const, etaTimestamp: input.etaTimestamp ?? null, etaTimeStr: input.etaTimeStr ?? null, etaSource: "portal_tap" };
  }
  if (status === "completed") return { jobStatus: "completed" as const, bookingStatus: "completed", completedAt: now };
  return { jobStatus: "in_progress" as const, etaTimestamp: null };
}

export async function mirrorTeamAppStatus(visit: Visit, status: TeamAppStatus, input: { etaTimestamp?: number | null; etaTimeStr?: string | null } = {}): Promise<number> {
  try {
    const db = await getDb();
    if (!db) return 0;
    const where = visitRows(visit);
    let rows = await db.select({ id: cleanerJobs.id }).from(cleanerJobs).where(where);
    if (!rows.length && visit.bookingId !== null) {
      // The list check runs every 5 minutes; if this visit's row is not there yet, add it now (adds rows only, sends nothing).
      const { reconcileNativeFieldJobs } = await import("./nativeOperationsRefresh");
      await reconcileNativeFieldJobs([visit.jobDate], "team app status");
      rows = await db.select({ id: cleanerJobs.id }).from(cleanerJobs).where(where);
    }
    if (!rows.length) return 0;
    const ids = rows.map(row => row.id);
    await db.update(cleanerJobs).set(fieldJobValues(status, input)).where(inArray(cleanerJobs.id, ids));
    if (status === "on_the_way" || status === "arrived" || status === "in_progress") {
      const dismiss = status === "on_the_way" ? ["noshow_alert"] : ["noshow_alert", "stale_eta"];
      // Marked done with the reason and kept (owner-approved 2026-12-29; they used to be deleted).
      const { closeArrivalCardsFor } = await import("./selfClosing");
      await closeArrivalCardsFor(db, ids);
      if (status !== "on_the_way") await db.delete(jobAlerts).where(and(inArray(jobAlerts.cleanerJobId, ids), inArray(jobAlerts.alertType, dismiss)));
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      broadcastOpsUpdate("new_message", { channel: "command" });
    }
    return ids.length;
  } catch (error) {
    console.error(`[TeamAppStatus] Field job update failed for visit ${visit.id} (${status}):`, error);
    return 0;
  }
}
