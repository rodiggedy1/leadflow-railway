/**
 * Payments check for the AI teammates (owner-approved 2026-12-20): a read-only lookup over LeadFlow's own payment records,
 * for chat and the morning check. It never calls Stripe and never writes anything. Five checks:
 * - card_holds: today's appointments billed by card in LeadFlow that have no successful hold (or charge);
 * - uncharged: completed cleanings of the two days before today with no charge. More than 3 on one day: that day is
 *   reported as not charged at all (owner: "greater than 3 not charged means the entire day is not charged"), and the
 *   cleanings are still listed (owner, 2026-12-27: "Remove the caps that hide data");
 * - declined: today's and tomorrow's appointments whose latest payment attempt was declined, with how long it's been;
 * - missing_cards: tomorrow's card appointments with no card on file, or a card that expires before the cleaning;
 * - discrepancies (charges of the last 3 days): two charges for one appointment, the same customer charged the same
 *   amount twice within 24 hours, a charge that differs from the appointment's price, and more collected in total than the price (card plus invoice or marked paid).
 * Customers still billed through Launch27 are charged in Launch27, so LeadFlow has no record: they're counted, not checked.
 */
import { and, desc, eq, gte, inArray, like, or, sql } from "drizzle-orm";
import { bookingCashAppPayments, bookingPaymentProfiles, bookings, cleanerJobs, cleanerPortalJobProgress, leadflowJobs, paymentAuthorizations } from "../../drizzle/schema";
import { parseVisitNotes, visitNotesPrefix, withoutStripeIds } from "../visitPaymentNotes";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const PAYMENT_CHECKS = ["card_holds", "uncharged", "declined", "missing_cards", "discrepancies"] as const;
export type PaymentCheck = typeof PAYMENT_CHECKS[number];

const DAY = 24 * 60 * 60 * 1000;
/** Uncharged: more than this many on one day means the whole day wasn't charged (said for the day; each is still listed). */
export const UNCHARGED_LIST_LIMIT = 3;
const INACTIVE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);

export type CardOnFile = { brand: string | null; last4: string; expMonth: number | null; expYear: number | null };
export type PaymentRecord = { id: number; jobId: number | null; status: string; amountCents: number; error: string | null; at: number;
  capturedAt: number | null; phone: string; customer: string | null; fromPaymentsPage: boolean };
/** How an appointment is paid other than its own card payment. */
export type CoveredBy = "invoice_paid" | "invoice_open" | "marked_paid" | "booking_paid" | "booking_hold" | "cash_app" | null;
export type VisitFacts = {
  jobId: number; bookingId: number; bookingNumber: string | null; customer: string; phone: string; date: string; time: string | null;
  priceCents: number; active: boolean; completed: boolean; paymentMethod: string; launch27Billed: boolean;
  coveredBy: CoveredBy; collectedOtherCents: number;
  /** This appointment's card payments (its own and the Payments page's for its Day Board copy), newest first. */
  payments: PaymentRecord[];
  card: CardOnFile | null; bookingDecline: { message: string | null; at: number } | null;
};

export const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const digits = (phone: string) => phone.replace(/\D/g, "").slice(-10);
const cardLabel = (card: CardOnFile) => `${card.brand ?? "card"} •${card.last4}${card.expMonth && card.expYear ? ` (exp ${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)})` : ""}`;
/** A card works through the last day of its expiry month (as the card check on the Migration page). Unknown expiry counts as expired. */
export const cardExpiresBefore = (card: CardOnFile, date: string) => {
  if (!card.expMonth || !card.expYear) return true;
  const [year, month] = date.split("-").map(Number);
  return card.expYear < year || (card.expYear === year && card.expMonth < month);
};
const who = (visit: VisitFacts) => ({ customer: visit.customer, phone: visit.phone, bookingNumber: visit.bookingNumber, date: visit.date,
  ...(visit.time ? { time: visit.time } : {}), price: money(visit.priceCents) });
const latest = (visit: VisitFacts) => visit.payments[0] ?? null;
export const isCharged = (visit: VisitFacts) => visit.payments.some((payment) => payment.status === "captured");
export const paidOtherwise = (visit: VisitFacts) => visit.coveredBy === "invoice_paid" || visit.coveredBy === "marked_paid" || visit.coveredBy === "booking_paid" || visit.coveredBy === "cash_app";
/** Billed by card in LeadFlow and not paid another way: the appointments a hold, a charge and a card are expected for. */
export const cardBilled = (visit: VisitFacts) => visit.active && !visit.launch27Billed && visit.paymentMethod === "card" && !visit.coveredBy;

function skipped(visits: VisitFacts[]) {
  const active = visits.filter((visit) => visit.active);
  return {
    billedThroughLaunch27: active.filter((visit) => visit.launch27Billed).length,
    paidOrHeldAnotherWay: active.filter((visit) => !visit.launch27Billed && visit.coveredBy).length,
    notPaidByCard: active.filter((visit) => !visit.launch27Billed && !visit.coveredBy && visit.paymentMethod !== "card").length,
  };
}

function holdProblem(visit: VisitFacts): string | null {
  const last = latest(visit);
  if (!last) return "no hold placed";
  if (last.status === "authorized" || last.status === "captured") return null;
  if (last.status === "failed") return `hold declined${last.error ? `: ${last.error}` : ""}`;
  if (last.status === "pending_card") return "hold not finished (the bank may want the customer to confirm)";
  if (last.status === "cancelled") return "hold was released and not placed again";
  return `hold status: ${last.status}`;
}

/** The report from the facts (no database; tested on its own). */
export function buildPaymentsReport(input: { today: string; nowMs: number; visits: VisitFacts[]; recentCharges: PaymentRecord[]; checks?: PaymentCheck[] }) {
  const { today, nowMs, visits } = input;
  const tomorrow = addDays(today, 1);
  const wanted = new Set(input.checks?.length ? input.checks : PAYMENT_CHECKS);
  const on = (date: string) => visits.filter((visit) => visit.date === date);
  const report: Record<string, unknown> = { today, note: "From LeadFlow's own payment records (not Stripe). Customers still billed through Launch27 are charged in Launch27, so they're counted, not checked." };

  if (wanted.has("card_holds")) {
    const todays = on(today);
    const expected = todays.filter(cardBilled);
    const problems = expected.flatMap((visit) => { const problem = holdProblem(visit); return problem ? [{ ...who(visit), problem }] : []; });
    report.card_holds = { date: today, appointmentsNeedingAHold: expected.length, holdOrChargeInPlace: expected.length - problems.length, problems, skipped: skipped(todays) };
  }

  if (wanted.has("uncharged")) {
    const days = [addDays(today, -1), addDays(today, -2)].map((date) => {
      const done = on(date).filter((visit) => visit.active && visit.completed);
      const counted = done.filter((visit) => !visit.launch27Billed && visit.paymentMethod === "card" && visit.coveredBy !== "invoice_paid" && visit.coveredBy !== "invoice_open");
      const notCharged = counted.filter((visit) => !isCharged(visit) && !paidOtherwise(visit));
      const totalCents = notCharged.reduce((sum, visit) => sum + visit.priceCents, 0);
      const base = { date, completed: done.length, notCharged: notCharged.length, notChargedTotal: money(totalCents), skipped: skipped(done) };
      // Owner, 2026-12-27: "Remove the caps that hide data" — every row: a whole-day miss lists its cleanings too.
      const list = notCharged.map((visit) => ({ ...who(visit), ...(latest(visit)?.status === "authorized" ? { note: "hold placed, not charged yet" } : {}) }));
      if (notCharged.length > UNCHARGED_LIST_LIMIT) return { ...base, wholeDayNotCharged: true,
        note: `More than ${UNCHARGED_LIST_LIMIT} cleanings weren't charged, so treat the whole day as not charged.`, list };
      return { ...base, list };
    });
    report.uncharged = { days };
  }

  if (wanted.has("declined")) {
    const items = [...on(today), ...on(tomorrow)].filter((visit) => visit.active && !visit.launch27Billed && !paidOtherwise(visit) && !isCharged(visit)).flatMap((visit) => {
      const last = latest(visit);
      const declined = last?.status === "failed" ? { at: last.at, reason: last.error } : !last && visit.bookingDecline ? { at: visit.bookingDecline.at, reason: visit.bookingDecline.message } : null;
      if (!declined) return [];
      return [{ ...who(visit), amount: money(last?.amountCents || visit.priceCents), declinedOn: easternDate(declined.at),
        daysOutstanding: Math.max(0, Math.floor((nowMs - declined.at) / DAY)), ...(declined.reason ? { reason: declined.reason } : {}) }];
    });
    report.declined = { dates: [today, tomorrow], items };
  }

  if (wanted.has("missing_cards")) {
    const tomorrows = on(tomorrow);
    const items = tomorrows.filter(cardBilled).flatMap((visit) => {
      if (!visit.card) return [{ ...who(visit), problem: "no card on file" }];
      if (cardExpiresBefore(visit.card, visit.date)) return [{ ...who(visit), problem: `card expires before the cleaning: ${cardLabel(visit.card)}` }];
      return [];
    });
    report.missing_cards = { date: tomorrow, cardAppointments: tomorrows.filter(cardBilled).length, items, skipped: skipped(tomorrows) };
  }

  if (wanted.has("discrepancies")) {
    const since = nowMs - 3 * DAY;
    const recent = input.recentCharges.filter((charge) => charge.status === "captured" && (charge.capturedAt ?? charge.at) >= since);
    const byJob = new Map(visits.map((visit) => [visit.jobId, visit]));
    const items: Array<Record<string, unknown>> = [];
    const reportedJobs = new Set<number>();
    const reportedCharges = new Set<number>();
    for (const jobId of Array.from(new Set(recent.flatMap((charge) => (charge.jobId ? [charge.jobId] : []))))) {
      const visit = byJob.get(jobId);
      const charges = (visit?.payments ?? recent.filter((charge) => charge.jobId === jobId)).filter((charge) => charge.status === "captured");
      const first = charges[0];
      const base = visit ? who(visit) : { customer: first?.customer ?? null, phone: first?.phone ?? "" };
      if (charges.length > 1) {
        items.push({ kind: "two or more charges for one appointment", ...base, charges: charges.map((charge) => money(charge.amountCents)) });
        charges.forEach((charge) => reportedCharges.add(charge.id)); reportedJobs.add(jobId); continue;
      }
      if (!visit || !first) continue;
      if (first.amountCents !== visit.priceCents) {
        items.push({ kind: "charge differs from the appointment price", ...base, charged: money(first.amountCents) });
        reportedJobs.add(jobId); continue;
      }
      if (visit.collectedOtherCents > 0) {
        items.push({ kind: "collected more than the price", ...base, collected: money(first.amountCents + visit.collectedOtherCents),
          how: `card ${money(first.amountCents)} + ${visit.coveredBy === "marked_paid" ? "marked paid" : "invoice"} ${money(visit.collectedOtherCents)}` });
        reportedJobs.add(jobId);
      }
    }
    // The same customer charged the same amount twice within 24 hours, on different records.
    const sorted = recent.slice().sort((a, b) => (a.capturedAt ?? a.at) - (b.capturedAt ?? b.at));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const [a, b] = [sorted[i], sorted[j]];
        if ((b.capturedAt ?? b.at) - (a.capturedAt ?? a.at) > DAY) break;
        if (digits(a.phone) !== digits(b.phone) || a.amountCents !== b.amountCents || !digits(a.phone)) continue;
        if (reportedCharges.has(a.id) && reportedCharges.has(b.id)) continue;
        items.push({ kind: "possible duplicate charge", customer: a.customer ?? b.customer, phone: a.phone, amount: money(a.amountCents),
          chargedAt: [a, b].map((charge) => new Date(charge.capturedAt ?? charge.at).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) });
        reportedCharges.add(a.id); reportedCharges.add(b.id);
      }
    }
    report.discrepancies = { chargesChecked: recent.length, since: easternDate(since), items };
  }
  return report;
}

// ── Reading the records ──────────────────────────────────────────────────────────────────────────────────────────────

async function rawRows(db: Db, query: ReturnType<typeof sql>): Promise<any[]> {
  const result = await db.execute(query);
  const rows = Array.isArray(result) ? result[0] : (result as { rows?: unknown[] }).rows;
  return Array.isArray(rows) ? rows : [];
}
const ms = (value: unknown) => value instanceof Date ? value.getTime() : typeof value === "number" ? value : value ? Date.parse(String(value)) : 0;
function paymentOf(row: typeof paymentAuthorizations.$inferSelect, jobId: number | null, fromPaymentsPage: boolean): PaymentRecord {
  return { id: row.id, jobId, status: row.status, amountCents: row.amountCents, error: row.errorMessage ? withoutStripeIds(row.errorMessage) : null,
    at: ms(row.createdAt), capturedAt: row.capturedAt ?? null, phone: row.customerPhone, customer: row.customerName ?? null, fromPaymentsPage };
}

/** Facts for LeadFlow appointments on these dates (plus the given job ids). Reads only. */
export async function loadVisitFacts(db: Db, dates: string[], extraJobIds: number[] = []): Promise<VisitFacts[]> {
  const { launch27BillingSwitch } = await import("../launch27CardMigration");
  const { LAUNCH27_MIGRATION_SOURCE } = await import("../launch27MigrationRegistry");
  const { NATIVE_BOOKING_OPERATIONAL_ORIGIN } = await import("../bookingLifecycleService");
  const { bookingLevelPaymentFor } = await import("../visitPaymentService");
  const wanted = [...(dates.length ? [inArray(leadflowJobs.jobDate, dates)] : []), ...(extraJobIds.length ? [inArray(leadflowJobs.id, extraJobIds)] : [])];
  if (!wanted.length) return [];
  const where = wanted.length > 1 ? or(...wanted) : wanted[0];
  const jobs = await db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime,
    customerName: leadflowJobs.customerName, customerPhone: leadflowJobs.customerPhone, jobTotalCents: leadflowJobs.jobTotalCents, bookingStatus: leadflowJobs.bookingStatus, origin: leadflowJobs.origin })
    .from(leadflowJobs).where(where).orderBy(leadflowJobs.jobDate, leadflowJobs.serviceDateTime, leadflowJobs.id);
  if (!jobs.length) return [];
  const jobIds: number[] = jobs.map((job: { id: number }) => job.id);
  // Appointments imported from Launch27 without a LeadFlow booking are billed in Launch27: counted, not checked.
  const bookingIds = Array.from(new Set(jobs.flatMap((job: { bookingId: number | null }) => (job.bookingId ? [job.bookingId] : [])))) as number[];
  if (!bookingIds.length) bookingIds.push(0);
  const [bookingRows, profiles, progress, cashApp, mirrors, ownPayments, billing] = await Promise.all([
    db.select({ id: bookings.id, source: bookings.source, paymentMethod: bookings.paymentMethod, publicBookingNumber: bookings.publicBookingNumber }).from(bookings).where(inArray(bookings.id, bookingIds)),
    db.select().from(bookingPaymentProfiles).where(inArray(bookingPaymentProfiles.bookingId, bookingIds)),
    db.select({ jobId: cleanerPortalJobProgress.leadflowJobId, status: cleanerPortalJobProgress.jobStatus }).from(cleanerPortalJobProgress).where(inArray(cleanerPortalJobProgress.leadflowJobId, jobIds)),
    db.select({ bookingId: bookingCashAppPayments.bookingId }).from(bookingCashAppPayments).where(and(inArray(bookingCashAppPayments.bookingId, bookingIds), eq(bookingCashAppPayments.status, "paid"))),
    db.select({ id: cleanerJobs.id, bookingId: cleanerJobs.bookingId }).from(cleanerJobs).where(inArray(cleanerJobs.bookingId, jobIds.map((id) => -id))),
    db.select().from(paymentAuthorizations).where(or(...bookingIds.map((bookingId) => like(paymentAuthorizations.notes, `${visitNotesPrefix(bookingId)}%`))))
      .orderBy(desc(paymentAuthorizations.id)),
    launch27BillingSwitch(db),
  ]);
  const mirrorOf = new Map<number, number>((mirrors as Array<{ id: number; bookingId: number }>).map((row) => [row.id, -row.bookingId]));
  const pagePayments = mirrorOf.size ? await db.select().from(paymentAuthorizations)
    .where(inArray(paymentAuthorizations.cleanerJobId, Array.from(mirrorOf.keys()))).orderBy(desc(paymentAuthorizations.id)) : [];
  const keys = jobIds.map((id) => `job:${id}`);
  const [lines, manual] = await Promise.all([
    rawRows(db, sql`SELECT l.occurrenceKey AS k, l.amountCents AS amount, l.paidCents AS paid, i.status AS status FROM payable_invoice_lines l JOIN payable_invoices i ON i.id = l.invoiceId WHERE l.occurrenceKey IN (${sql.join(keys.map((key) => sql`${key}`), sql`, `)}) AND i.status <> 'void'`),
    rawRows(db, sql`SELECT occurrenceKey AS k, amountCents AS amount FROM payable_invoice_manual_payments WHERE occurrenceKey IN (${sql.join(keys.map((key) => sql`${key}`), sql`, `)})`),
  ]);
  const bookingById = new Map((bookingRows as Array<{ id: number; source: string; paymentMethod: string; publicBookingNumber: string }>).map((row) => [row.id, row]));
  const profileByBooking = new Map((profiles as Array<typeof bookingPaymentProfiles.$inferSelect>).map((row) => [row.bookingId, row]));
  const completed = new Set((progress as Array<{ jobId: number; status: string }>).filter((row) => row.status === "completed").map((row) => row.jobId));
  const cashAppPaid = new Set((cashApp as Array<{ bookingId: number }>).map((row) => row.bookingId));
  const payments = new Map<number, PaymentRecord[]>();
  for (const row of ownPayments as Array<typeof paymentAuthorizations.$inferSelect>) {
    const parsed = parseVisitNotes(row.notes);
    if (parsed && jobIds.includes(parsed.jobId)) payments.set(parsed.jobId, [...(payments.get(parsed.jobId) ?? []), paymentOf(row, parsed.jobId, false)]);
  }
  for (const row of pagePayments as Array<typeof paymentAuthorizations.$inferSelect>) {
    if (parseVisitNotes(row.notes)) continue;
    const jobId = mirrorOf.get(row.cleanerJobId ?? 0);
    if (jobId) payments.set(jobId, [...(payments.get(jobId) ?? []), paymentOf(row, jobId, true)]);
  }
  const invoiceByKey = new Map(lines.map((row) => [String(row.k), row]));
  const manualByKey = new Map(manual.map((row) => [String(row.k), Number(row.amount) || 0]));
  const legacy = new Map<number, string | null>();
  const facts: VisitFacts[] = [];
  for (const job of jobs as Array<{ id: number; bookingId: number | null; jobDate: string; serviceDateTime: string | null; customerName: string; customerPhone: string | null; jobTotalCents: number; bookingStatus: string; origin: string | null }>) {
    const booking = job.bookingId ? bookingById.get(job.bookingId) : undefined;
    const profile = job.bookingId ? profileByBooking.get(job.bookingId) : undefined;
    const key = `job:${job.id}`;
    const line = invoiceByKey.get(key);
    let coveredBy: CoveredBy = null;
    let collectedOtherCents = 0;
    if (manualByKey.has(key)) { coveredBy = "marked_paid"; collectedOtherCents = manualByKey.get(key)!; }
    else if (line) {
      const paid = line.status === "paid" || Number(line.paid) >= Number(line.amount);
      coveredBy = paid ? "invoice_paid" : "invoice_open"; collectedOtherCents = Number(line.paid) || 0;
    } else if (job.bookingId && job.origin === NATIVE_BOOKING_OPERATIONAL_ORIGIN) {
      // The appointment created with the booking may be paid from the booking's own payment section (before every
      // appointment had its own payment), by Cash App, on an invoice line or marked paid (the same check the Pre-authorize button uses).
      if (!legacy.has(job.bookingId)) legacy.set(job.bookingId, await bookingLevelPaymentFor(db, job.bookingId).catch(() => null));
      const reason = legacy.get(job.bookingId) ?? "";
      coveredBy = cashAppPaid.has(job.bookingId) ? "cash_app" : /marked paid/i.test(reason) ? "marked_paid" : /already paid/i.test(reason) ? "booking_paid"
        : /hold/i.test(reason) ? "booking_hold" : /invoice/i.test(reason) ? "invoice_open" : null;
    }
    const card = profile && profile.stripePaymentMethodId && profile.cardLast4 && ["card_on_file", "authorized", "captured", "failed", "action_required", "expired", "cancelled"].includes(profile.paymentStatus)
      ? { brand: profile.cardBrand, last4: profile.cardLast4, expMonth: profile.cardExpMonth, expYear: profile.cardExpYear } : null;
    const declinedAtBooking = profile && ["failed", "action_required"].includes(profile.paymentStatus) && job.origin === NATIVE_BOOKING_OPERATIONAL_ORIGIN;
    facts.push({
      jobId: job.id, bookingId: job.bookingId ?? 0, bookingNumber: booking?.publicBookingNumber ?? null, customer: job.customerName, phone: job.customerPhone ?? "",
      date: job.jobDate, time: job.serviceDateTime ? (/\d{1,2}:\d{2}/.exec(job.serviceDateTime)?.[0] ?? null) : null,
      priceCents: job.jobTotalCents, active: !INACTIVE.has(String(job.bookingStatus).trim().toLowerCase()),
      completed: completed.has(job.id) || String(job.bookingStatus).trim().toLowerCase() === "completed",
      paymentMethod: booking?.paymentMethod ?? "card",
      launch27Billed: !job.bookingId || (booking?.source === LAUNCH27_MIGRATION_SOURCE && !billing.on),
      coveredBy, collectedOtherCents, payments: payments.get(job.id) ?? [], card,
      bookingDecline: declinedAtBooking ? { message: profile!.failureMessage ? withoutStripeIds(profile!.failureMessage) : null, at: ms(profile!.updatedAt) } : null,
    });
  }
  return facts;
}

/** The payments check: reads the records and builds the report. Never calls Stripe; never writes. */
export async function paymentsCheck(db: Db, nowMs: number, checks?: PaymentCheck[]) {
  const today = easternDate(nowMs);
  const wanted = new Set(checks?.length ? checks : PAYMENT_CHECKS);
  const dates = new Set<string>();
  if (wanted.has("card_holds") || wanted.has("declined")) dates.add(today);
  if (wanted.has("declined") || wanted.has("missing_cards")) dates.add(addDays(today, 1));
  if (wanted.has("uncharged")) { dates.add(addDays(today, -1)); dates.add(addDays(today, -2)); }
  let recentCharges: PaymentRecord[] = [];
  const extraJobIds: number[] = [];
  if (wanted.has("discrepancies")) {
    const rows = await db.select().from(paymentAuthorizations)
      .where(and(eq(paymentAuthorizations.status, "captured"), gte(paymentAuthorizations.capturedAt, nowMs - 3 * DAY))).orderBy(desc(paymentAuthorizations.id));
    const mirrorIds = (rows as Array<typeof paymentAuthorizations.$inferSelect>).flatMap((row) => (!parseVisitNotes(row.notes) && row.cleanerJobId ? [row.cleanerJobId] : []));
    const mirrors = mirrorIds.length ? await db.select({ id: cleanerJobs.id, bookingId: cleanerJobs.bookingId }).from(cleanerJobs).where(inArray(cleanerJobs.id, mirrorIds)) : [];
    const mirrorJob = new Map((mirrors as Array<{ id: number; bookingId: number | null }>).flatMap((row) => (row.bookingId && row.bookingId < 0 ? [[row.id, -row.bookingId] as [number, number]] : [])));
    recentCharges = (rows as Array<typeof paymentAuthorizations.$inferSelect>).map((row) => {
      const parsed = parseVisitNotes(row.notes);
      return paymentOf(row, parsed?.jobId ?? mirrorJob.get(row.cleanerJobId ?? 0) ?? null, !parsed);
    });
    extraJobIds.push(...recentCharges.flatMap((charge) => (charge.jobId ? [charge.jobId] : [])));
  }
  const visits = await loadVisitFacts(db, Array.from(dates), Array.from(new Set(extraJobIds)));
  return buildPaymentsReport({ today, nowMs, visits, recentCharges, checks: Array.from(wanted) });
}
