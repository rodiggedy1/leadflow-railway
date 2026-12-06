/**
 * Completed native LeadFlow visits into completed_jobs (owner-approved 2026-11-30). Review requests, Always-On and the
 * CS client history read completed_jobs, which only Launch27 sync and CSV uploads fill. The existing "Sync completed
 * jobs" button now also adds the date's completed native visits (signed off in the team portal).
 * - One row per customer per day: the existing phone + date duplicate rule applies both ways with Launch27 rows.
 * - No second review request: native sign-off already texts the review link (cleanerPortalSignoffRouter), so these rows
 *   are stored as already sent (status SENT, smsSentAt = completion time) and are never picked by the review batch.
 * - Reactivation: the same rule as Launch27 rows (one-time customers only, 30 days after the visit).
 * Automatic (owner-approved 2026-12-06): the team app's Complete step adds the visit's date right away, and an hourly
 * check adds any completed native visit still missing (catch-up for earlier completions). Runs one at a time, so the
 * phone + date rule cannot be raced into a duplicate. Rows stay "already sent": nothing is texted from them.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { cleanerPortalJobProgress, completedJobBatches, completedJobs, leadflowJobs } from "../drizzle/schema";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const usDigits = (phone: string | null | undefined) => {
  const digits = (phone ?? "").replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? ten : null;
};

// One run at a time in this server (button, nightly run, Complete step, hourly check).
let queue: Promise<unknown> = Promise.resolve();
export function addNativeCompletedVisits(db: Db, date: string): Promise<{ inserted: number; skipped: number }> {
  const run = queue.then(() => addNow(db, date));
  queue = run.catch(() => undefined);
  return run;
}

/** Dates with a completed native visit whose customer has no completed_jobs row that day, each added once. */
export async function reconcileNativeCompletedJobs(db: Db): Promise<{ dates: string[]; inserted: number; skipped: number }> {
  const visits = await db.select({ jobDate: leadflowJobs.jobDate, phone: leadflowJobs.customerPhone }).from(leadflowJobs)
    .innerJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
    .where(and(isNotNull(leadflowJobs.bookingId), eq(cleanerPortalJobProgress.jobStatus, "completed")));
  const wanted = visits.map(v => ({ date: v.jobDate, digits: usDigits(v.phone) })).filter(v => v.digits !== null);
  const allDates = Array.from(new Set(wanted.map(v => v.date)));
  const have = new Set<string>();
  for (let i = 0; i < allDates.length; i += 200) {
    const rows = await db.select({ phone: completedJobs.phone, jobDate: completedJobs.jobDate }).from(completedJobs)
      .where(inArray(completedJobs.jobDate, allDates.slice(i, i + 200)));
    for (const row of rows) { const digits = usDigits(row.phone); if (digits) have.add(`${digits}|${row.jobDate}`); }
  }
  const dates = Array.from(new Set(wanted.filter(v => !have.has(`${v.digits}|${v.date}`)).map(v => v.date))).sort();
  let inserted = 0, skipped = 0;
  for (const date of dates) {
    const result = await addNativeCompletedVisits(db, date);
    inserted += result.inserted; skipped += result.skipped;
  }
  return { dates, inserted, skipped };
}

async function addNow(db: Db, date: string): Promise<{ inserted: number; skipped: number }> {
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
