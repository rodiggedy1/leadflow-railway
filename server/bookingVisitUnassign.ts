/**
 * Unassign one appointment (owner-approved 2026-12-06): staff take the team off ONE upcoming appointment of a LeadFlow
 * booking. The appointment shows Unassigned, leaves the team's app (cleanerPortalOwnership: no team + Unassigned = nobody's)
 * and is not payable to any team (per-visit payroll needs a team). The booking's team and every other appointment are
 * unchanged. Nothing is sent to anyone. No new table or column.
 *
 * An appointment unassigned this way stays Unassigned when the booking's details are saved later (that save re-copies the
 * booking's team onto every upcoming appointment). Choosing a team for the whole booking still fills it, as before.
 */
import { and, eq, inArray } from "drizzle-orm";
import { leadflowJobs } from "../drizzle/schema";
import { COMPLETED_VISIT_MESSAGE, portalCompletedJobIds } from "./completedVisitLock";

type Tx = any;
const OPEN = new Set(["assigned", "unassigned"]);
const statusOf = (value: string | null | undefined) => (value ?? "assigned").trim().toLowerCase();

export class VisitUnassignError extends Error {
  constructor(readonly code: "NOT_FOUND" | "BAD_REQUEST", message: string) { super(message); }
}

/** Inside the caller's transaction. Returns whether anything changed (an appointment already Unassigned is left as is). */
export async function unassignVisit(tx: Tx, input: { bookingId: number; jobId: number; today: string; now?: Date }) {
  const [row] = await tx.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus,
    teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName }).from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
  if (!row || row.bookingId !== input.bookingId) throw new VisitUnassignError("NOT_FOUND", "Appointment not found for this booking.");
  if (row.jobDate < input.today) throw new VisitUnassignError("BAD_REQUEST", "Only today's or an upcoming appointment can be unassigned.");
  if (!OPEN.has(statusOf(row.bookingStatus))) throw new VisitUnassignError("BAD_REQUEST", "This appointment is not scheduled, so it can't be unassigned.");
  if ((await portalCompletedJobIds(tx, [row.id])).size) throw new VisitUnassignError("BAD_REQUEST", COMPLETED_VISIT_MESSAGE);
  if (row.teamId == null && !row.teamName && statusOf(row.bookingStatus) === "unassigned") return { changed: false, date: row.jobDate, previousTeam: null as string | null };
  await tx.update(leadflowJobs).set({ teamId: null, teamName: null, bookingStatus: "unassigned", updatedAt: input.now ?? new Date() })
    .where(and(eq(leadflowJobs.id, row.id), eq(leadflowJobs.bookingStatus, row.bookingStatus)));
  return { changed: true, date: row.jobDate, previousTeam: row.teamName ?? null };
}

/** Upcoming appointments that are Unassigned with no team stay that way through `change` (a booking details save).
 * An appointment the save cancelled stays cancelled. */
export async function keepingUnassignedVisits<T>(tx: Tx, bookingId: number, today: string, change: () => Promise<T>): Promise<T> {
  // A locking read (owner, 2026-12-12): on TiDB a plain read inside the transaction sees the appointments as they were when
  // the save began. A team assigned while the save was waiting for the booking was then put back to Unassigned.
  const rows: Array<{ id: number; jobDate: string; bookingStatus: string; teamId: number | null; teamName: string | null }> = await tx
    .select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus, teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName })
    .from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)).for("update");
  const ids = rows.filter(row => row.jobDate >= today && statusOf(row.bookingStatus) === "unassigned" && row.teamId == null && !row.teamName).map(row => row.id);
  const result = await change();
  if (ids.length) await tx.update(leadflowJobs).set({ teamId: null, teamName: null, bookingStatus: "unassigned", updatedAt: new Date() })
    .where(and(inArray(leadflowJobs.id, ids), inArray(leadflowJobs.bookingStatus, ["assigned", "Assigned", "unassigned", "Unassigned"])));
  return result;
}
