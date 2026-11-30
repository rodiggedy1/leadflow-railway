/**
 * Completed native LeadFlow visits into completed_jobs (owner-approved 2026-11-30). Review requests, Always-On and the
 * CS client history read completed_jobs, which only Launch27 sync and CSV uploads fill. The existing "Sync completed
 * jobs" button now also adds the date's completed native visits (signed off in the team portal).
 * - One row per customer per day: the existing phone + date duplicate rule applies both ways with Launch27 rows.
 * - No second review request: native sign-off already texts the review link (cleanerPortalSignoffRouter), so these rows
 *   are stored as already sent (status SENT, smsSentAt = completion time) and are never picked by the review batch.
 * - Reactivation: the same rule as Launch27 rows (one-time customers only, 30 days after the visit).
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { cleanerPortalJobProgress, completedJobBatches, completedJobs, leadflowJobs } from "../drizzle/schema";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const usDigits = (phone: string | null | undefined) => {
  const digits = (phone ?? "").replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? ten : null;
};

export async function addNativeCompletedVisits(db: Db, date: string): Promise<{ inserted: number; skipped: number }> {
  const rows = await db.select({ job: leadflowJobs, completedAt: cleanerPortalJobProgress.updatedAt }).from(leadflowJobs)
    .innerJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
    .where(and(eq(leadflowJobs.jobDate, date), isNotNull(leadflowJobs.bookingId), eq(cleanerPortalJobProgress.jobStatus, "completed")));
  let inserted = 0, skipped = 0, batchId: number | null = null;
  for (const { job, completedAt } of rows) {
    const digits = usDigits(job.customerPhone);
    if (!digits) { skipped++; continue; }
    const phone = `+1${digits}`;
    const [existing] = await db.select({ id: completedJobs.id }).from(completedJobs).where(and(eq(completedJobs.phone, phone), eq(completedJobs.jobDate, date))).limit(1);
    if (existing) { skipped++; continue; }
    if (batchId === null) {
      const [batch] = await db.insert(completedJobBatches).values({ filename: `leadflow-visits-${date}`, jobDate: date, totalCount: rows.length,
        sentCount: 0, positiveCount: 0, negativeCount: 0, reviewConfirmedCount: 0 });
      batchId = Number((batch as unknown as { insertId: number }).insertId);
    }
    const isOneTime = !job.frequency || /one.?time|once/i.test(job.frequency);
    const eligibleAt = new Date(`${date}T12:00:00Z`); eligibleAt.setUTCDate(eligibleAt.getUTCDate() + 30);
    const eligible = isOneTime && eligibleAt <= new Date();
    await db.insert(completedJobs).values({
      batchId, phone, name: job.customerName, firstName: job.customerName.split(/\s+/)[0] || null, email: job.customerEmail ?? null,
      address: job.jobAddress ?? null, serviceType: job.serviceName ?? null, frequency: job.frequency ?? null, launch27BookingId: null,
      bedrooms: job.bedrooms ?? null, bathrooms: job.bathrooms ?? null, lastBookingPrice: Math.round((job.jobTotalCents ?? 0) / 100), jobDate: date,
      status: "SENT", smsSentAt: completedAt ?? new Date(), reviewSkipped: 1,
      reactivationEligible: eligible ? 1 : 0, reactivationEligibleAt: eligible ? new Date() : null,
    } as typeof completedJobs.$inferInsert);
    inserted++;
  }
  return { inserted, skipped };
}
