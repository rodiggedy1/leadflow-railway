/**
 * Completed native LeadFlow visits into completed_jobs (owner-approved 2026-11-30). Review requests, Always-On and the
 * CS client history read completed_jobs, which only Launch27 sync and CSV uploads fill. The existing "Sync completed
 * jobs" button now also adds the date's completed native visits (signed off in the team portal).
 * - One row per appointment (owner, 2026-12-06; was one per customer per day): a customer's separate appointments that
 *   day each get a row. A visit counts as already on the list when a row of the same day matches it one-for-one: its
 *   own Launch27 booking ID, or the same phone and the same address (the street number and name), whichever system the
 *   row came from, so the same appointment is never added twice.
 * - No second review request: native sign-off already texts the review link (cleanerPortalSignoffRouter), so these rows
 *   are stored as already sent (status SENT, smsSentAt = completion time) and are never picked by the review batch.
 * - Reactivation: the same rule as Launch27 rows (one-time customers only, 30 days after the visit).
 * Automatic (owner-approved 2026-12-06): the team app's Complete step adds the visit's date right away, and an hourly
 * check adds any completed native visit still missing (catch-up for earlier completions). Runs one at a time, so the
 * matching cannot be raced into a duplicate. Rows stay "already sent": nothing is texted from them.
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

/** Street number and first word of the street ("12b Oak Street, Apt 2" -> "12b oak"); otherwise the letters and digits. */
function addressKey(address: string | null | undefined) {
  const text = (address ?? "").toLowerCase();
  const street = text.match(/^\s*(\d+[a-z]?)\s+([a-z0-9]+)/);
  return street ? `${street[1]} ${street[2]}` : text.replace(/[^a-z0-9]/g, "");
}
type VisitKey = { id: number; date: string; digits: string; address: string; launch27BookingId: string | null };
type RowKey = { date: string | null; digits: string | null; address: string; launch27BookingId: string | null };
/** The visits with no row of their own that day: each row stands for at most one visit (same booking ID, or same phone and address). */
export function visitsNotOnList(visits: VisitKey[], rows: RowKey[]): VisitKey[] {
  const free = rows.map(row => ({ ...row, used: false }));
  const missing: VisitKey[] = [];
  for (const visit of [...visits].sort((a, b) => a.id - b.id)) {
    const sameDay = free.filter(row => !row.used && row.date === visit.date);
    const match = (visit.launch27BookingId ? sameDay.find(row => row.launch27BookingId === visit.launch27BookingId) : undefined)
      ?? sameDay.find(row => row.digits === visit.digits && (row.address === visit.address || !row.address || !visit.address));
    if (match) match.used = true; else missing.push(visit);
  }
  return missing;
}
const visitKey = (job: typeof leadflowJobs.$inferSelect): VisitKey | null => {
  const digits = usDigits(job.customerPhone);
  return digits ? { id: job.id, date: job.jobDate, digits, address: addressKey(job.jobAddress), launch27BookingId: job.launch27BookingId ? String(job.launch27BookingId) : null } : null;
};
async function rowsOn(db: Db, dates: string[]): Promise<RowKey[]> {
  const rows: RowKey[] = [];
  for (let i = 0; i < dates.length; i += 200) {
    for (const row of await db.select({ phone: completedJobs.phone, jobDate: completedJobs.jobDate, address: completedJobs.address, launch27BookingId: completedJobs.launch27BookingId })
      .from(completedJobs).where(inArray(completedJobs.jobDate, dates.slice(i, i + 200)))) {
      rows.push({ date: row.jobDate, digits: usDigits(row.phone), address: addressKey(row.address), launch27BookingId: row.launch27BookingId ?? null });
    }
  }
  return rows;
}

// One run at a time in this server (button, nightly run, Complete step, hourly check).
let queue: Promise<unknown> = Promise.resolve();
export function addNativeCompletedVisits(db: Db, date: string): Promise<{ inserted: number; skipped: number }> {
  const run = queue.then(() => addNow(db, date));
  queue = run.catch(() => undefined);
  return run;
}

/** Dates with a completed native visit not yet on Completed Jobs (same matching as below), each added once. */
export async function reconcileNativeCompletedJobs(db: Db): Promise<{ dates: string[]; inserted: number; skipped: number }> {
  const visits = (await db.select({ job: leadflowJobs }).from(leadflowJobs)
    .innerJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
    .where(and(isNotNull(leadflowJobs.bookingId), eq(cleanerPortalJobProgress.jobStatus, "completed"))))
    .map(({ job }) => visitKey(job)).filter((visit): visit is VisitKey => visit !== null);
  const missing = visitsNotOnList(visits, await rowsOn(db, Array.from(new Set(visits.map(visit => visit.date)))));
  const dates = Array.from(new Set(missing.map(visit => visit.date))).sort();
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
  const keys = rows.map(({ job }) => visitKey(job)).filter((visit): visit is VisitKey => visit !== null);
  const missing = new Set(visitsNotOnList(keys, await rowsOn(db, [date])).map(visit => visit.id));
  let inserted = 0, skipped = 0, batchId: number | null = null;
  for (const { job, completedAt } of rows) {
    if (!missing.has(job.id)) { skipped++; continue; }
    const phone = `+1${usDigits(job.customerPhone)}`;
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
