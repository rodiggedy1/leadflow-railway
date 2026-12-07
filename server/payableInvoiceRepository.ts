import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { InvoiceError, invoiceDate, invoiceBalance, invoiceIssueSchema, invoicePeriodSchema, safeSum, selectedBalance, type InvoiceAttempt, type InvoiceClient, type InvoiceService, type PayableInvoice } from "../shared/payableInvoice";
import { invoiceExistingMarkPaidSchema, invoiceExistingSearchSchema, type InvoiceExistingMarkPaidInput, type InvoiceExistingSearchInput, type InvoiceExistingSearchResult } from "../shared/payableInvoice";
import { invoiceExistingReviewHash } from "./payableInvoiceExistingReview";
import type { InvoiceIssueInput, InvoiceRepository } from "./payableInvoiceService";
import { extractUSDigits, normalizePhone } from "./utils/phone";
import { invoiceReviewHash } from "./payableInvoiceReview";
import { invoiceOccurrence, observedCollectionReason, PRIOR_PAYMENT_REVIEW_REASON, validServiceStatus } from "./payableInvoiceCollectionPolicy";
import { parseVisitNotes, VISIT_PAYMENT_NOTES_LIKE } from "./visitPaymentNotes";
import { NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";

/** Billing contact snapshots and stable owned visit IDs identify new invoices.
 * Account zero is an invoice-owned snapshot, never a portal account identity.
 * Native first-date projections alias only when a single verified projection exists.
 * Invoice-line occurrence uniqueness is the durable new-invoice collection claim.
 * Native booking locks coordinate with collectors using the same booking lock/claim.
 * External/manual payments without an exact source binding require human review,
 * not fabricated unpaid status. No source writes or provider calls occur here.
 */
type SqlClient = Pool | PoolConnection;
type Row = RowDataPacket & Record<string, unknown>;
type ContactInput = { phone?: string; email?: string };
const MAX_ROWS = 1000;
const INVOICE_COLUMNS = "id, number, accountId, clientName, clientPhone, clientEmail, periodFrom, periodTo, dueDate, currency, status, activeAttemptId, requestId, payloadHash, reviewHash, tokenHash, tokenExpiresAt";
const ATTEMPT_COLUMNS = "id, invoiceId, requestId, selectedLineIds, amountCents, currency, state, sessionId, sessionUrl, paymentId, createdAtMs, paidAtMs, refundedCents";
const normalizedEmail = (value: unknown): string => typeof value === "string" ? value.trim().toLowerCase() : "";
const fail = (code: string, message: string, status = 409): never => { throw new InvoiceError(code, status, message); };
function integer(value: unknown): number {
  if (value == null || (typeof value !== "number" && typeof value !== "string") || value === "") return fail("CORRUPT_SNAPSHOT", "Invoice storage needs review.");
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n) || n < 0) return fail("CORRUPT_SNAPSHOT", "Invoice storage needs review.");
  return n;
}
function text(value: unknown): string { return value == null ? "" : String(value); }
function idsJson(value: unknown): number[] {
  let parsed: unknown;
  try { parsed = typeof value === "string" ? JSON.parse(value) : value; } catch { return fail("CORRUPT_SNAPSHOT", "Payment selection needs review."); }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > MAX_ROWS || parsed.some(v => typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) || new Set(parsed).size !== parsed.length) return fail("CORRUPT_SNAPSHOT", "Payment selection needs review.");
  return parsed as number[];
}
function canonicalIds(ids: number[]): number[] {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_ROWS || ids.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== ids.length) return fail("INVALID_SELECTION", "Select each service only once.", 400);
  return ids.slice().sort((a, b) => a - b);
}
function uuid(value: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) fail("INVALID_REQUEST", "A valid request UUID is required.", 400);
}
async function rows(db: SqlClient, sql: string, values: (string | number | null)[] = []): Promise<Row[]> {
  const [result] = await db.execute<RowDataPacket[]>(sql, values);
  return result as Row[];
}
async function change(db: SqlClient, sql: string, values: (string | number | null)[]): Promise<ResultSetHeader> {
  const [result] = await db.execute<ResultSetHeader>(sql, values);
  return result;
}
function bounded<T>(result: T[]): T[] {
  if (result.length > MAX_ROWS) fail("PERIOD_TOO_LARGE", "More than 1,000 records require review. Use a smaller service period.");
  return result;
}
function clientFrom(row: Row): InvoiceClient {
  const phone = normalizePhone(text(row.customerPhone));
  if (!phone || integer(row.id) <= 0) return fail("CLIENT_IDENTITY_MISMATCH", "Customer identity needs review.");
  return { id: integer(row.id), name: text(row.customerName), phone, email: normalizedEmail(row.customerEmail) || null };
}
function contactClient(phoneInput: string = "", emailInput: string = ""): InvoiceClient {
  const phone = normalizePhone(phoneInput);
  const email = normalizedEmail(emailInput);
  if (phoneInput.length > 40 || emailInput.length > 320 || (phoneInput.trim() && !phone) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || (!phone && !email)) return fail("INVALID_CUSTOMER", "Enter a valid phone or email.", 400);
  return { id: 0, name: (email || phone || "").slice(0, 255), phone: phone || "", email: email || null };
}
function snapshotClient(row: Row): InvoiceClient {
  if (integer(row.accountId) > 0) return clientFrom({ ...row, id: row.accountId, customerName: row.clientName, customerPhone: row.clientPhone, customerEmail: row.clientEmail } as Row);
  return { ...contactClient(text(row.clientPhone), text(row.clientEmail)), name: text(row.clientName) };
}
function attemptFrom(row: Row): InvoiceAttempt {
  if (!["pending", "session_open", "paid", "expired"].includes(text(row.state)) || row.currency !== "usd") return fail("CORRUPT_SNAPSHOT", "Payment storage needs review.");
  const amountCents = integer(row.amountCents);
  if (amountCents < 50 || (row.state === "paid" && (!row.paymentId || !row.sessionId || row.paidAtMs == null))) return fail("CORRUPT_SNAPSHOT", "Payment storage needs review.");
  safeSum([amountCents]);
  return { id: text(row.id), invoiceId: integer(row.invoiceId), requestId: text(row.requestId), lineIds: idsJson(row.selectedLineIds), amountCents, currency: "usd", state: row.state as InvoiceAttempt["state"], sessionId: row.sessionId == null ? null : text(row.sessionId), sessionUrl: row.sessionUrl == null ? null : text(row.sessionUrl), createdAt: integer(row.createdAtMs) };
}

export class MysqlInvoiceRepository implements InvoiceRepository {
  constructor(private readonly pool: () => Promise<Pool>) {}

  private async transaction<T>(fn: (tx: PoolConnection) => Promise<T>): Promise<T> {
    const tx = await (await this.pool()).getConnection();
    try { await tx.beginTransaction(); const result = await fn(tx); await tx.commit(); return result; }
    catch (error) { await tx.rollback(); throw error; }
    finally { tx.release(); }
  }

  async lookup(phoneInput: string, emailInput: string, from: string, to: string) {
    return this.contactServices(phoneInput, emailInput, from, to);
  }

  async contactServices(phoneInput: string, emailInput: string, from: string, to: string): Promise<{ client: InvoiceClient; services: InvoiceService[] }> {
    return this.readContactServices(await this.pool(), phoneInput, emailInput, from, to);
  }

  private async readContactServices(db: SqlClient, phoneInput: string, emailInput: string, from: string, to: string, current = false): Promise<{ client: InvoiceClient; services: InvoiceService[] }> {
    const client = contactClient(phoneInput, emailInput);
    const services = await this.readServices(db, client, from, to, current, true);
    return { client, services };
  }

  async services(clientId: number, from: string, to: string) {
    const db = await this.pool();
    const accounts = await rows(db, "SELECT id, customerName, customerPhone, customerEmail FROM customer_portal_accounts WHERE id = ? LIMIT 1", [clientId]);
    if (accounts.length !== 1) return fail("CLIENT_NOT_FOUND", "Customer account unavailable.", 404);
    const client = clientFrom(accounts[0]);
    if (!client.email) return fail("CLIENT_IDENTITY_MISMATCH", "Customer email must be reviewed before billing.");
    return { client, services: await this.readServices(db, client, from, to) };
  }

  private async readServices(db: SqlClient, client: { phone: string; email: string | null; id?: number; name?: string }, from: string, to: string, current = false, listing = false): Promise<InvoiceService[]> {
    if (!invoicePeriodSchema.safeParse({ from, to }).success) return fail("INVALID_PERIOD", "Choose a valid service period.", 400);
    const local = extractUSDigits(client.phone);
    if (!local && !listing) return fail("CLIENT_IDENTITY_MISMATCH", "Customer phone needs review.");
    // Billing email owns the service even when its service-contact phone differs.
    // Only email-less services fall back to exact full US phone digits. Both source
    // kinds use date indexes and the same rule; never silently truncate visits.
    const listingContact = (alias: string) => `(LOWER(TRIM(${alias}.customerEmail)) = NULLIF(?, '') OR REGEXP_REPLACE(${alias}.customerPhone, '[^0-9]', '') IN (NULLIF(?, ''), NULLIF(?, '')))`;
    const contactValues = [from, to, client.email || "", local || "", local ? `1${local}` : ""];
    const loadJobs = () => rows(db, `SELECT j.id, j.bookingId, j.jobDate, j.customerPhone, j.customerEmail, j.customerName,
      j.serviceName, j.jobAddress, j.jobTotalCents, j.bookingStatus, j.missingFromLaunch27At,
      b.id AS nativeId, b.requestedLocalDate AS nativeDate, b.customerPhone AS nativePhone,
      b.customerEmail AS nativeEmail, b.status AS nativeStatus, b.firstCleaningTotalCents AS nativeAmount,
      (SELECT COUNT(*) FROM leadflow_jobs c WHERE c.jobDate = b.requestedLocalDate AND c.bookingId = b.id) AS firstProjectionCount,
      (SELECT MIN(p.id) FROM leadflow_jobs p FORCE INDEX (idx_leadflow_jobs_job_date)
        WHERE p.jobDate = b.requestedLocalDate AND p.bookingId = b.id) AS firstProjectionId
      FROM leadflow_jobs j FORCE INDEX (idx_leadflow_jobs_job_date)
      LEFT JOIN bookings b ON b.id = j.bookingId
      WHERE j.jobDate >= ? AND j.jobDate <= ?
        AND ${listing ? listingContact("j") : `(LOWER(TRIM(j.customerEmail)) = ? OR
          (COALESCE(TRIM(j.customerEmail), '') = '' AND REGEXP_REPLACE(j.customerPhone, '[^0-9]', '') IN (?, ?)))`}
      ORDER BY j.id LIMIT 1001${current ? " FOR UPDATE" : ""}`, contactValues);
    const loadBookings = () => rows(db, `SELECT b.id, b.requestedLocalDate, b.customerPhone, b.customerEmail, b.customerName,
      b.serviceName, b.address, b.firstCleaningTotalCents, b.status,
      (SELECT COUNT(*) FROM leadflow_jobs c WHERE c.jobDate = b.requestedLocalDate AND c.bookingId = b.id) AS firstProjectionCount,
      p.id AS firstProjectionId, p.jobTotalCents AS projectionAmount, p.customerPhone AS projectionPhone,
      p.customerEmail AS projectionEmail, p.bookingStatus AS projectionStatus,
      p.missingFromLaunch27At AS projectionMissing
      FROM bookings b FORCE INDEX (idx_bookings_requested_date)
      LEFT JOIN leadflow_jobs p ON p.bookingId = b.id AND p.jobDate = b.requestedLocalDate
      WHERE b.requestedLocalDate >= ? AND b.requestedLocalDate <= ?
        AND ${listing ? listingContact("b") : `(LOWER(TRIM(b.customerEmail)) = ? OR
          (COALESCE(TRIM(b.customerEmail), '') = '' AND REGEXP_REPLACE(b.customerPhone, '[^0-9]', '') IN (?, ?)))`}
        AND (p.id IS NULL OR p.id = (SELECT MIN(j.id) FROM leadflow_jobs j FORCE INDEX (idx_leadflow_jobs_job_date)
          WHERE j.jobDate = b.requestedLocalDate AND j.bookingId = b.id))
      ORDER BY b.id LIMIT 1001${current ? " FOR UPDATE" : ""}`, contactValues);
    // Issue locks native rows in stable primary-key order BEFORE locking jobs or
    // reading profile/hold state, matching the cross-collector booking lock.
    let jobs: Row[], bookings: Row[];
    if (current) { bookings = bounded(await loadBookings()); jobs = bounded(await loadJobs()); }
    else { jobs = bounded(await loadJobs()); bookings = bounded(await loadBookings()); }
    const matches = (phone: unknown, email: unknown) => listing
      ? (!!client.email && normalizedEmail(email) === client.email) || (!!client.phone && normalizePhone(text(phone)) === client.phone)
      : normalizedEmail(email) ? normalizedEmail(email) === client.email : normalizePhone(text(phone)) === client.phone;
    const blockedStatus = (status: unknown) => !validServiceStatus(status);
    const result: InvoiceService[] = [];
    const seen = new Set<string>();
    const append = (id: string, occurrenceKey: string, date: string, description: string, address: string, amountRaw: unknown, status: string, identityOK: boolean, unavailable: boolean, ambiguity: boolean = false) => {
      const amount = amountRaw == null || amountRaw === "" ? NaN : Number(amountRaw);
      const amountOK = invoiceDate.safeParse(date).success && Number.isSafeInteger(amount) && amount > 0 && amount <= 99_999_999;
      const eligible = identityOK && !unavailable && !ambiguity && amountOK;
      if (seen.has(occurrenceKey)) return fail("AMBIGUOUS_SERVICE", "Multiple source rows claim the same service identity.");
      seen.add(occurrenceKey);
      result.push({ id, occurrenceKey, date, description, address, paidCents: 0, paymentSource: null, amountCents: amountOK ? amount : 0, status, eligible,
        reason: ambiguity ? "Multiple or conflicting native first-service projections require review." : !identityOK ? "Customer email/phone conflict: review required." : unavailable ? "Cancelled, unavailable, or missing source visit." : !amountOK ? "A positive verified service amount is required." : PRIOR_PAYMENT_REVIEW_REASON });
    };
    // Native row is the canonical first-visit snapshot, even without a projection.
    for (const b of bookings) {
      const key = `booking:${integer(b.id)}:first:${text(b.requestedLocalDate)}`;
      const projection = b.firstProjectionId != null;
      append(key, key, text(b.requestedLocalDate), text(b.serviceName), text(b.address), b.firstCleaningTotalCents, text(b.status), matches(b.customerPhone, b.customerEmail) && (!projection || matches(b.projectionPhone, b.projectionEmail)), blockedStatus(b.status) || (projection && (blockedStatus(b.projectionStatus) || b.projectionMissing != null)), Number(b.firstProjectionCount) > 1 || (projection && Number(b.projectionAmount) !== Number(b.firstCleaningTotalCents)));
    }
    for (const j of jobs) {
      const first = j.nativeId != null && j.jobDate === j.nativeDate && j.firstProjectionId != null && integer(j.id) === integer(j.firstProjectionId);
      if (first && Number(j.firstProjectionCount) === 1 && Number(j.jobTotalCents) === Number(j.nativeAmount) && matches(j.customerPhone, j.customerEmail) && matches(j.nativePhone, j.nativeEmail) && validServiceStatus(j.bookingStatus) && j.missingFromLaunch27At == null && result.some(s => s.occurrenceKey === `booking:${integer(j.nativeId)}:first:${text(j.jobDate)}`)) continue;
      const key = `job:${integer(j.id)}`;
      // A dangling explicit booking association cannot prove account ownership.
      const linked = j.bookingId != null;
      const identityOK = matches(j.customerPhone, j.customerEmail) && (!linked || (j.nativeId != null && matches(j.nativePhone, j.nativeEmail)));
      append(key.startsWith("booking:") ? key : `job:${integer(j.id)}`, key, text(j.jobDate), text(j.serviceName), text(j.jobAddress), j.jobTotalCents, text(j.bookingStatus), identityOK, blockedStatus(j.bookingStatus) || j.missingFromLaunch27At != null || (linked && blockedStatus(j.nativeStatus)), j.nativeId != null && j.jobDate === j.nativeDate && (Number(j.firstProjectionCount) > 1 || Number(j.jobTotalCents) !== Number(j.nativeAmount)));
    }
    const nativeReasons = new Map<number, string | null>();
    for (const b of bookings) nativeReasons.set(integer(b.id), await this.nativeCollectionReason(db, integer(b.id), current));
    for (const service of result) {
      const source = invoiceOccurrence(service.occurrenceKey);
      const job = source.kind === "job" ? jobs.find(j => integer(j.id) === source.id) : null;
      // Native profile payments cover its first service, not unrelated later visits.
      const nativeId = source.kind === "booking" ? source.id : job?.nativeId != null && job.jobDate === job.nativeDate ? integer(job.nativeId) : null;
      if (nativeId != null) {
        if (!nativeReasons.has(nativeId)) nativeReasons.set(nativeId, await this.nativeCollectionReason(db, nativeId, current));
        const reason = nativeReasons.get(nativeId);
        if (reason) { service.eligible = false; service.reason = reason; if (reason.startsWith("A captured")) { service.paidCents = service.amountCents; service.paymentSource = "stripe"; } }
      }
    }
    // Per-appointment card payments (owner-approved 2026-12-02): an appointment with a card pre-authorization or charge is
    // never invoiced. The card side checks invoices under the same booking → appointment locks.
    // Owner (2026-12-07): the appointment created with the booking also takes per-appointment card payments, so its
    // booking line follows that appointment's card payment too (no double billing).
    const jobServices = result.filter(service => service.occurrenceKey.startsWith("job:"));
    const bookingServices = result.filter(service => service.occurrenceKey.startsWith("booking:"));
    if (jobServices.length || bookingServices.length) {
      const cardRows = await rows(db, `SELECT notes, status FROM payment_authorizations WHERE notes LIKE ? AND status IN ('pending_card', 'authorized', 'captured') ORDER BY id${current ? " FOR UPDATE" : ""}`, [VISIT_PAYMENT_NOTES_LIKE]);
      const cardByJob = new Map<number, string>();
      for (const row of cardRows) { const parsed = parseVisitNotes(text(row.notes)); if (parsed) cardByJob.set(parsed.jobId, text(row.status)); }
      const createdJobByBooking = new Map<number, number>();
      if (bookingServices.length && cardByJob.size) {
        const ids = bookingServices.map(service => invoiceOccurrence(service.occurrenceKey).id);
        const created = await rows(db, `SELECT id, bookingId FROM leadflow_jobs WHERE origin = ? AND bookingId IN (${ids.map(() => "?").join(", ")}) ORDER BY id`, [NATIVE_BOOKING_OPERATIONAL_ORIGIN, ...ids]);
        for (const row of created) if (!createdJobByBooking.has(integer(row.bookingId))) createdJobByBooking.set(integer(row.bookingId), integer(row.id));
      }
      for (const service of [...jobServices, ...bookingServices]) {
        const source = invoiceOccurrence(service.occurrenceKey);
        const jobId = source.kind === "job" ? source.id : createdJobByBooking.get(source.id);
        const status = jobId == null ? undefined : cardByJob.get(jobId);
        if (!status) continue;
        service.eligible = false;
        if (status === "captured") { service.paidCents = service.amountCents; service.paymentSource = "stripe"; service.reason = "Already charged to the customer's card for this appointment."; }
        else service.reason = "A card pre-authorization exists for this appointment. Charge or release it in the booking first.";
      }
    }
    for (const service of result) {
      const manual = await rows(db, `SELECT occurrenceKey, sourceServiceId, accountId, serviceDate, amountCents, requestId, payloadHash, reviewHash, recordedByAgentId, recordedAtMs FROM payable_invoice_manual_payments WHERE occurrenceKey = ?${current ? " FOR UPDATE" : ""}`, [service.occurrenceKey]);
      if (manual.length) {
        const mark = manual[0];
        if (manual.length !== 1 || (client.id != null && client.id > 0 && integer(mark.accountId) !== client.id) || mark.sourceServiceId !== service.id || mark.serviceDate !== service.date || integer(mark.amountCents) !== service.amountCents) return fail("MANUAL_PAYMENT_CONFLICT", "A recorded manual payment no longer matches the service/account snapshot.");
        service.paidCents = service.amountCents;
        service.paymentSource = "manual";
        if (service.eligible) service.reason = "Already paid — explicitly recorded by an agent before invoice creation.";
      }
    }
    for (const service of result) {
      const ownedLines = await rows(db, "SELECT l.sourceServiceId, l.serviceDate, l.amountCents, l.paidCents, l.manualPaidCents, i.accountId, i.status FROM payable_invoice_lines l INNER JOIN payable_invoices i ON i.id = l.invoiceId WHERE l.occurrenceKey = ?", [service.occurrenceKey]);
      if (ownedLines.length) {
        const line = ownedLines[0];
        if (ownedLines.length !== 1 || (client.id != null && client.id > 0 && integer(line.accountId) !== client.id) || line.sourceServiceId !== service.id || line.serviceDate !== service.date || integer(line.amountCents) !== service.amountCents) return fail("INVALID_SNAPSHOT", "An existing invoice claim conflicts with this service/account.");
        const paid = integer(line.paidCents);
        if (paid > service.amountCents) return fail("CORRUPT_SNAPSHOT", "Existing invoice payment amounts need review.");
        if (paid > 0) { service.paidCents = paid; service.paymentSource = integer(line.manualPaidCents ?? 0) === paid ? "manual" : "stripe"; }
        // The retained invoice owns this occurrence whether paid, open or void.
        const sourceEligible = service.eligible;
        service.eligible = false;
        if (sourceEligible) service.reason = line.status === "payment_review" ? "An existing invoice payment adjustment needs review." : paid === service.amountCents ? "Already paid on the existing invoice." : "This service already belongs to an existing invoice.";
      }
    }
    result.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    if (listing && client.id === 0) {
      for (const service of result) {
        const source = invoiceOccurrence(service.occurrenceKey);
        const row = source.kind === "booking" ? bookings.find(b => integer(b.id) === source.id) : jobs.find(j => integer(j.id) === source.id);
        const name = text(row?.customerName).trim();
        if (name) { client.name = name.slice(0, 255); break; }
      }
    }
    return result;
  }

  private async nativeCollectionReason(db: SqlClient, bookingId: number, current = false): Promise<string | null> {
    const lock = current ? " FOR UPDATE" : "";
    const native = await rows(db, `SELECT id, paymentStatus FROM bookings WHERE id = ? LIMIT 1${lock}`, [bookingId]);
    if (!native[0]) return "The linked native booking no longer exists.";
    const observations = [native[0]];
    observations.push(...await rows(db, `SELECT id, bookingId, paymentStatus, stripePaymentIntentId, authorizedAt, capturedAt FROM booking_payment_profiles WHERE bookingId = ? ORDER BY id${lock}`, [bookingId]));
    observations.push(...await rows(db, `SELECT a.id, a.status, a.stripePaymentIntentId, a.authorizedAt, a.capturedAt, a.cancelledAt FROM payment_authorizations a INNER JOIN booking_payment_profiles p ON p.id = a.bookingPaymentProfileId WHERE p.bookingId = ? ORDER BY a.id${lock}`, [bookingId]));
    observations.push(...await rows(db, `SELECT id, status, stripePaymentIntentId, paidAt FROM booking_cash_app_payments WHERE bookingId = ? ORDER BY id${lock}`, [bookingId]));
    return observations.map(row => observedCollectionReason({ status: row.status, paymentStatus: row.paymentStatus, capturedAt: row.capturedAt, paidAt: row.paidAt, paymentChargedAt: row.paymentChargedAt, stripePaymentIntentId: row.stripePaymentIntentId, authorizedAt: row.authorizedAt, cancelledAt: row.cancelledAt })).find(reason => reason != null) ?? null;
  }

  private async assertClaims(db: SqlClient, services: Array<{ occurrenceKey: string }>, ownInvoiceId?: number): Promise<void> {
    for (const service of services.slice().sort((a, b) => a.occurrenceKey.localeCompare(b.occurrenceKey))) {
      invoiceOccurrence(service.occurrenceKey);
      // No gap-lock on a missing claim. The unique occurrence index serializes
      // competing insertions; existing own claims remain valid at checkout.
      const claims = await rows(db, "SELECT invoiceId FROM payable_invoice_lines WHERE occurrenceKey = ?", [service.occurrenceKey]);
      if (claims.some(claim => integer(claim.invoiceId) !== ownInvoiceId)) return fail("SOURCE_ALREADY_INVOICED", "This service already belongs to another invoice.");
      if (ownInvoiceId != null && (claims.length !== 1 || integer(claims[0].invoiceId) !== ownInvoiceId)) return fail("INVALID_SNAPSHOT", "Invoice collection ownership needs review.");
    }
  }

  private async verifyInvoiceCollection(tx: PoolConnection, invoice: PayableInvoice, selectedIds?: number[], invoiceRow?: Row): Promise<void> {
    let current: InvoiceService[];
    if (invoice.clientId === 0) {
      if (!invoiceRow || integer(invoiceRow.id) !== invoice.id || integer(invoiceRow.accountId) !== 0) return fail("INVALID_SNAPSHOT", "Invoice billing contacts need review.");
      current = await this.readServices(tx, snapshotClient(invoiceRow), invoice.from, invoice.to, true, true);
    } else {
      const accounts = await rows(tx, "SELECT id, customerName, customerPhone, customerEmail FROM customer_portal_accounts WHERE id = ? LIMIT 1 FOR UPDATE", [invoice.clientId]);
      if (accounts.length !== 1) return fail("CLIENT_NOT_FOUND", "The invoice customer account no longer exists.", 404);
      current = await this.readServices(tx, clientFrom(accounts[0]), invoice.from, invoice.to, true);
    }
    const unpaid = invoice.lines.filter(line => line.paidCents < line.amountCents && (!selectedIds || selectedIds.includes(line.id)));
    await this.assertClaims(tx, invoice.lines, invoice.id);
    for (const line of unpaid) {
      const fresh = current.find(s => s.occurrenceKey === line.occurrenceKey);
      if (!fresh || (!fresh.eligible && fresh.reason !== "This service already belongs to an existing invoice.") || (fresh.paidCents ?? 0) !== 0 || fresh.date !== line.date || fresh.amountCents !== line.amountCents) return fail("SERVICE_REVIEW_REQUIRED", "An invoice service changed, was paid elsewhere, or has an unresolved collection. No new payment was started.");
    }
  }

  async assertCollectionReady(selected: InvoiceService[] | PayableInvoice): Promise<void> {
    const db = await this.pool();
    if (Array.isArray(selected)) {
      if (!selected.length || selected.some(s => !s.eligible || !validServiceStatus(s.status) || !Number.isSafeInteger(s.amountCents) || s.amountCents <= 0)) return fail("SERVICE_REVIEW_REQUIRED", "Selected service identity, amount or payment state needs review.");
      await this.assertClaims(db, selected);
      for (const service of selected) {
        const source = invoiceOccurrence(service.occurrenceKey);
        if (source.kind === "booking") {
          const reason = await this.nativeCollectionReason(db, source.id);
          if (reason) return fail("PRIOR_PAYMENT_EXISTS", reason);
        }
      }
      return;
    }
    await this.transaction(async tx => {
      const found = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE id = ? LIMIT 1 FOR UPDATE`, [selected.id]);
      if (!found[0]) return fail("NOT_FOUND", "Invoice unavailable.", 404);
      const invoice = await this.invoiceView(tx, found[0]);
      if (invoice.clientId !== selected.clientId) return fail("INVALID_SNAPSHOT", "Invoice identity needs review.");
      if (invoice.status === "void" || invoice.status === "payment_review") return fail("PAYMENT_REVIEW_REQUIRED", "This invoice is not available for collection.");
      await this.verifyInvoiceCollection(tx, invoice, undefined, found[0]);
    });
  }

  async adminById(id: number): Promise<PayableInvoice | null> {
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return this.transaction(async tx => {
      const found = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE id = ? LIMIT 1 FOR UPDATE`, [id]);
      return found[0] ? this.invoiceView(tx, found[0]) : null;
    });
  }

  async adminInvoice(id: number): Promise<{ invoice: PayableInvoice; client: InvoiceClient; requestId: string }> {
    if (!Number.isSafeInteger(id) || id <= 0) return fail("NOT_FOUND", "Invoice unavailable.", 404);
    return this.transaction(async tx => {
      const found = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE id = ? LIMIT 1 FOR UPDATE`, [id]);
      if (!found[0]) return fail("NOT_FOUND", "Invoice unavailable.", 404);
      const row = found[0];
      const client = snapshotClient(row);
      return { invoice: await this.invoiceView(tx, row), client, requestId: text(row.requestId) };
    });
  }

  async recordAdjustment(paymentId: string, refundedCents: number): Promise<void> {
    if (!/^pi_[A-Za-z0-9_]+$/.test(paymentId) || paymentId.length > 255 || !Number.isSafeInteger(refundedCents) || refundedCents < 0) return fail("PAYMENT_IDENTITY_MISMATCH", "Refund identity or amount is invalid.");
    await this.transaction(async tx => {
      const identity = await rows(tx, "SELECT id FROM payable_invoice_attempts WHERE paymentId = ? LIMIT 1", [paymentId]);
      if (!identity[0]) return fail("NOT_FOUND", "No stored invoice payment matches this adjustment.", 404);
      const { invoiceRow, attemptRow } = await this.lockedAttempt(tx, text(identity[0].id));
      const attempt = attemptFrom(attemptRow);
      if (attempt.state !== "paid" || attemptRow.paymentId !== paymentId || refundedCents > attempt.amountCents) return fail("PAYMENT_IDENTITY_MISMATCH", "Adjustment does not match a recorded paid invoice attempt.");
      const previous = integer(attemptRow.refundedCents ?? 0);
      if (refundedCents <= previous) return; // late/replayed events never reduce evidence
      await change(tx, "UPDATE payable_invoice_attempts SET refundedCents = ? WHERE id = ? AND invoiceId = ? AND paymentId = ? AND state = 'paid' AND refundedCents < ?", [refundedCents, attempt.id, attempt.invoiceId, paymentId, refundedCents]);
      await change(tx, "UPDATE payable_invoices SET status = 'payment_review', paidAtMs = NULL WHERE id = ?", [integer(invoiceRow.id)]);
      // Permanent line claims and paid allocations are deliberately untouched.
    });
  }

  private async invoiceView(db: PoolConnection, row: Row): Promise<PayableInvoice> {
    if (row.currency !== "usd" || !["open", "partially_paid", "paid", "void", "payment_review"].includes(text(row.status))) return fail("CORRUPT_SNAPSHOT", "Invoice storage needs review.");
    const id = integer(row.id);
    // Locking reads are CURRENT reads even if lockedAttempt's identity read
    // established an older REPEATABLE READ snapshot before waiting on invoice.
    const lineRows = bounded(await rows(db, "SELECT id, occurrenceKey, serviceDate, description, address, amountCents, paidCents, manualPaidCents FROM payable_invoice_lines WHERE invoiceId = ? ORDER BY serviceDate, id LIMIT 1001 FOR UPDATE", [id]));
    const lines = lineRows.map(line => ({ id: integer(line.id), occurrenceKey: text(line.occurrenceKey), date: text(line.serviceDate), description: text(line.description), address: text(line.address), amountCents: integer(line.amountCents), paidCents: integer(line.paidCents), manualPaidCents: integer(line.manualPaidCents ?? 0) }));
    if (!lines.length || lines.some(line => line.paidCents > line.amountCents || line.manualPaidCents > line.paidCents || (line.manualPaidCents !== 0 && line.manualPaidCents !== line.amountCents) || line.amountCents === 0)) return fail("CORRUPT_SNAPSHOT", "Invoice line amounts need review.");
    safeSum(lines.map(line => line.amountCents));
    const allocations = bounded(await rows(db, "SELECT a.attemptId, a.lineId, a.paymentId, a.amountCents, a.paidAtMs, t.refundedCents FROM payable_invoice_allocations a INNER JOIN payable_invoice_attempts t ON t.id = a.attemptId AND t.invoiceId = a.invoiceId WHERE a.invoiceId = ? ORDER BY a.paidAtMs, a.attemptId, a.lineId LIMIT 1001 FOR UPDATE", [id]));
    const receipts = new Map<string, { paymentId: string; amountCents: number; paidAt: string; lineIds: number[]; refundedCents: number }>();
    const allocated = new Map<number, number>();
    for (const allocation of allocations) {
      const key = text(allocation.attemptId);
      const existing = receipts.get(key) ?? { paymentId: text(allocation.paymentId), amountCents: 0, paidAt: new Date(integer(allocation.paidAtMs)).toISOString(), lineIds: [], refundedCents: integer(allocation.refundedCents ?? 0) };
      if (existing.paymentId !== text(allocation.paymentId) || !lines.some(line => line.id === integer(allocation.lineId))) return fail("CORRUPT_SNAPSHOT", "Payment allocations need review.");
      const lineId = integer(allocation.lineId);
      if (allocated.has(lineId) || integer(allocation.amountCents) === 0) return fail("CORRUPT_SNAPSHOT", "Payment allocation needs review.");
      allocated.set(lineId, integer(allocation.amountCents));
      existing.amountCents = safeSum([existing.amountCents, integer(allocation.amountCents)]);
      existing.lineIds.push(integer(allocation.lineId));
      receipts.set(key, existing);
    }
    if (Array.from(receipts.values()).some(receipt => receipt.refundedCents > receipt.amountCents)) return fail("CORRUPT_SNAPSHOT", "Refund evidence exceeds the payment amount.");
    if (lines.some(line => line.paidCents !== line.manualPaidCents + (allocated.get(line.id) ?? 0))) return fail("CORRUPT_SNAPSHOT", "Paid line and receipt allocations disagree.");
    const balance = invoiceBalance(lines);
    const paidTotal = safeSum(lines.map(line => line.paidCents));
    if ((row.status === "paid" && balance !== 0) || (row.status === "open" && paidTotal !== 0) || (row.status === "partially_paid" && (paidTotal === 0 || balance === 0))) return fail("CORRUPT_SNAPSHOT", "Invoice status and balances disagree.");
    return { id, number: text(row.number), clientId: integer(row.accountId), clientName: text(row.clientName), from: text(row.periodFrom), to: text(row.periodTo), dueDate: text(row.dueDate), currency: "usd", status: row.status as PayableInvoice["status"], activeAttemptId: row.activeAttemptId == null ? null : text(row.activeAttemptId), lines, receipts: Array.from(receipts.values()) };
  }

  private verifyReplay(row: Row, tokenHash: string, payloadHash: string): void {
    if (row.payloadHash !== payloadHash || row.tokenHash !== tokenHash) fail("IDEMPOTENCY_CONFLICT", "This request UUID was already used for a different invoice.");
  }

  private async verifyIssueReplay(db: SqlClient, row: Row, input: InvoiceIssueInput & ContactInput, tokenHash: string): Promise<void> {
    const lines = await rows(db, "SELECT sourceServiceId FROM payable_invoice_lines WHERE invoiceId = ? ORDER BY sourceServiceId FOR UPDATE", [integer(row.id)]);
    let contactsMatch = true;
    if (input.clientId === 0) {
      const contact = contactClient(input.phone, input.email);
      contactsMatch = text(row.clientPhone) === contact.phone && normalizedEmail(row.clientEmail) === (contact.email || "");
    }
    if (!contactsMatch || row.tokenHash !== tokenHash || integer(row.accountId) !== input.clientId || row.requestId !== input.requestId || row.periodFrom !== input.from || row.periodTo !== input.to || row.dueDate !== input.dueDate || row.reviewHash !== input.reviewHash || JSON.stringify(lines.map(line => text(line.sourceServiceId)).sort()) !== JSON.stringify(input.serviceIds.slice().sort())) return fail("IDEMPOTENCY_CONFLICT", "This issuance request was already saved with a different client, period or selection.");
  }

  async replayIssue(input: InvoiceIssueInput & ContactInput, tokenHash: string): Promise<PayableInvoice | null> {
    return this.transaction(async tx => {
      const found = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE requestId = ? LIMIT 1 FOR UPDATE`, [input.requestId]);
      if (!found[0]) return null;
      const row = found[0];
      await this.verifyIssueReplay(tx, row, input, tokenHash);
      return this.invoiceView(tx, row);
    });
  }

  async issue(input: InvoiceIssueInput & ContactInput, client: InvoiceClient, services: InvoiceService[], tokenHash: string, payloadHash: string): Promise<PayableInvoice> {
    invoiceIssueSchema.parse(input);
    const contact = input.clientId === 0 ? contactClient(input.phone, input.email) : null;
    const invalidIdentity = contact ? client.phone !== contact.phone || client.email !== contact.email : normalizePhone(client.phone) !== client.phone || !client.email;
    if (client.id !== input.clientId || invalidIdentity || services.length !== input.serviceIds.length || new Set(input.serviceIds).size !== input.serviceIds.length || new Set(services.map(s => s.id)).size !== services.length || new Set(services.map(s => s.occurrenceKey)).size !== services.length || services.some(s => !s.eligible || !input.serviceIds.includes(s.id) || s.date < input.from || s.date > input.to)) return fail("INVALID_SNAPSHOT", "Selected service ownership and amounts need review.");
    const expectedHash = createHash("sha256").update(JSON.stringify({ clientId: input.clientId, ...(input.clientId === 0 ? { billing: [client.phone, client.email, client.name] } : {}), from: input.from, to: input.to, dueDate: input.dueDate, services: services.slice().sort((a, b) => a.id.localeCompare(b.id)).map(s => [s.occurrenceKey, s.date, s.amountCents, s.paidCents ?? 0]) })).digest("hex");
    if (!/^[a-f0-9]{64}$/.test(tokenHash) || payloadHash !== expectedHash || safeSum(services.map(s => s.amountCents)) < 50) return fail("INVALID_SNAPSHOT", "Invoice snapshot is invalid.");
    try {
      return await this.transaction(async tx => {
        // No missing-row gap lock: concurrent inserts serialize through the
        // persistent unique request key instead of deadlocking shared gap locks.
        const existing = await rows(tx, "SELECT id FROM payable_invoices WHERE requestId = ? LIMIT 1", [input.requestId]);
        if (existing[0]) {
          const locked = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE id = ? LIMIT 1 FOR UPDATE`, [integer(existing[0].id)]);
          if (!locked[0]) return fail("CORRUPT_SNAPSHOT", "Stored invoice disappeared and needs review.");
          this.verifyReplay(locked[0], tokenHash, payloadHash);
          if (input.clientId === 0) await this.verifyIssueReplay(tx, locked[0], input, tokenHash);
          return this.invoiceView(tx, locked[0]);
        }
        let currentClient: InvoiceClient, currentServices: InvoiceService[];
        if (contact) {
          const current = await this.readContactServices(tx, contact.phone, contact.email || "", input.from, input.to, true);
          currentClient = current.client; currentServices = current.services;
          if (currentClient.name !== client.name) return fail("REVIEW_CHANGED", "Billing name changed after review. Refresh before issuing.");
        } else {
          const accounts = await rows(tx, "SELECT id, customerName, customerPhone, customerEmail FROM customer_portal_accounts WHERE id = ? LIMIT 1 FOR UPDATE", [client.id]);
          if (accounts.length !== 1) return fail("CLIENT_NOT_FOUND", "Customer account no longer exists.", 404);
          currentClient = clientFrom(accounts[0]);
          if (currentClient.phone !== client.phone || currentClient.email !== client.email) return fail("CLIENT_IDENTITY_MISMATCH", "Customer identity changed after review.");
          currentServices = await this.readServices(tx, currentClient, input.from, input.to, true);
        }
        if (invoiceReviewHash(currentClient, currentServices, input.from, input.to) !== input.reviewHash) return fail("REVIEW_CHANGED", "Services changed since the explicit unpaid review. Refresh before issuing.");
        for (const selected of services) {
          const fresh = currentServices.find(s => s.id === selected.id);
          if (!fresh || !fresh.eligible || fresh.occurrenceKey !== selected.occurrenceKey || fresh.date !== selected.date || fresh.amountCents !== selected.amountCents || fresh.status !== selected.status || fresh.description !== selected.description || fresh.address !== selected.address || (fresh.paidCents ?? 0) !== (selected.paidCents ?? 0) || fresh.paymentSource !== selected.paymentSource) return fail("SERVICE_REVIEW_REQUIRED", "The reviewed service changed or has an existing payment. Refresh and review before issuing.");
        }
        await this.assertClaims(tx, services);
        const number = `INV-${randomUUID()}`;
        const createdAt = Date.now();
        const paidTotal = safeSum(services.map(s => s.paidCents ?? 0));
        const total = safeSum(services.map(s => s.amountCents));
        const initialStatus = paidTotal === total ? "paid" : paidTotal > 0 ? "partially_paid" : "open";
        const inserted = await change(tx, `INSERT INTO payable_invoices (number, accountId, clientName, clientPhone, clientEmail, periodFrom, periodTo, dueDate, currency, status, requestId, payloadHash, reviewHash, tokenHash, tokenExpiresAt, createdAtMs, paidAtMs)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'usd', ?, ?, ?, ?, ?, ?, ?, ?)`, [number, client.id, client.name, client.phone, contact ? client.email || "" : client.email, input.from, input.to, input.dueDate, initialStatus, input.requestId, payloadHash, input.reviewHash, tokenHash, createdAt + 90 * 24 * 60 * 60 * 1000, createdAt, initialStatus === "paid" ? createdAt : null]);
        const invoiceId = integer(inserted.insertId);
        for (const service of services.slice().sort((a, b) => a.occurrenceKey.localeCompare(b.occurrenceKey))) {
          if (service.amountCents <= 0 || !/^(job:\d+|booking:\d+:first:\d{4}-\d{2}-\d{2})$/.test(service.occurrenceKey) || service.id.length > 100 || service.occurrenceKey.length > 100 || service.description.length > 500 || service.address.length > 500) return fail("INVALID_SNAPSHOT", "Service snapshot exceeds supported bounds.");
          await change(tx, "INSERT INTO payable_invoice_lines (invoiceId, sourceServiceId, occurrenceKey, serviceDate, description, address, amountCents, paidCents, manualPaidCents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [invoiceId, service.id, service.occurrenceKey, service.date, service.description, service.address, service.amountCents, service.paidCents ?? 0, service.paymentSource === "manual" ? service.paidCents ?? 0 : 0]);
        }
        const persisted = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE id = ? LIMIT 1`, [invoiceId]);
        return this.invoiceView(tx, persisted[0]);
      });
    } catch (error) {
      if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
      return this.transaction(async tx => {
        const existing = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE requestId = ? LIMIT 1 FOR UPDATE`, [input.requestId]);
        if (!existing[0]) return fail("SOURCE_ALREADY_INVOICED", "A selected visit already belongs to another invoice. Review instead of issuing twice.");
        this.verifyReplay(existing[0], tokenHash, payloadHash);
        if (input.clientId === 0) await this.verifyIssueReplay(tx, existing[0], input, tokenHash);
        return this.invoiceView(tx, existing[0]);
      });
    }
  }

  async markAlreadyPaid(input: { clientId: number; phone?: string; email?: string; from: string; to: string; serviceIds: string[]; requestId: string; reviewHash: string }, agentId: number): Promise<void> {
    uuid(input.requestId);
    if (!Number.isSafeInteger(agentId) || agentId <= 0 || !Number.isSafeInteger(input.clientId) || input.clientId < 0 || !/^[a-f0-9]{64}$/.test(input.reviewHash) || !invoicePeriodSchema.safeParse(input).success || !input.serviceIds.length || input.serviceIds.length > MAX_ROWS || new Set(input.serviceIds).size !== input.serviceIds.length) return fail("INVALID_REQUEST", "Explicit current service review and agent identity are required.", 400);
    if (input.clientId === 0) contactClient(input.phone, input.email);
    return this.transaction(async tx => {
      let client: InvoiceClient, current: InvoiceService[];
      if (input.clientId === 0) {
        const contact = await this.readContactServices(tx, input.phone || "", input.email || "", input.from, input.to, true);
        client = contact.client; current = contact.services;
      } else {
        const accounts = await rows(tx, "SELECT id, customerName, customerPhone, customerEmail FROM customer_portal_accounts WHERE id = ? LIMIT 1 FOR UPDATE", [input.clientId]);
        if (accounts.length !== 1) return fail("CLIENT_NOT_FOUND", "Customer account not found.", 404);
        client = clientFrom(accounts[0]);
        current = await this.readServices(tx, client, input.from, input.to, true);
      }
      const selected = input.serviceIds.map(id => current.find(s => s.id === id));
      if (selected.some(s => !s || !s.eligible)) return fail("SERVICE_REVIEW_REQUIRED", "Only exact owned services without an existing collection may be marked already paid.");
      const services = selected as InvoiceService[];
      const payloadHash = createHash("sha256").update(JSON.stringify({ clientId: input.clientId, ...(input.clientId === 0 ? { phone: client.phone, email: client.email } : {}), from: input.from, to: input.to, reviewHash: input.reviewHash, services: services.slice().sort((a, b) => a.id.localeCompare(b.id)).map(s => [s.id, s.occurrenceKey, s.date, s.amountCents]) })).digest("hex");
      const replay = await rows(tx, "SELECT occurrenceKey, payloadHash FROM payable_invoice_manual_payments WHERE requestId = ? ORDER BY occurrenceKey FOR UPDATE", [input.requestId]);
      if (replay.length) {
        const keys = services.map(s => s.occurrenceKey).sort();
        if (replay.length !== keys.length || replay.some((r, i) => r.occurrenceKey !== keys[i] || r.payloadHash !== payloadHash)) return fail("IDEMPOTENCY_CONFLICT", "This manual-payment request was already used with another snapshot.");
        return;
      }
      await this.assertClaims(tx, services);
      if (services.some(s => (s.paidCents ?? 0) !== 0)) return fail("MANUAL_PAYMENT_CONFLICT", "A selected service is already marked paid; no payment was overwritten.");
      // Current review hashes are checked against the exact pre-mark snapshot.
      const review = invoiceReviewHash(client, current, input.from, input.to);
      if (review !== input.reviewHash) return fail("REVIEW_CHANGED", "Refresh and review the current services before marking them paid.");
      for (const service of services.slice().sort((a, b) => a.occurrenceKey.localeCompare(b.occurrenceKey))) {
        await change(tx, "INSERT INTO payable_invoice_manual_payments (occurrenceKey, sourceServiceId, accountId, serviceDate, amountCents, requestId, payloadHash, reviewHash, recordedByAgentId, recordedAtMs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [service.occurrenceKey, service.id, client.id, service.date, service.amountCents, input.requestId, payloadHash, input.reviewHash, agentId, Date.now()]);
        service.paidCents = service.amountCents; service.paymentSource = "manual"; service.reason = "Already paid — explicitly recorded by an agent before invoice creation.";
      }
      return;
    });
  }

  async byToken(tokenHash: string): Promise<PayableInvoice | null> {
    if (!/^[a-f0-9]{64}$/.test(tokenHash)) return null;
    return this.transaction(async tx => {
      const found = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE tokenHash = ? AND tokenExpiresAt > ? LIMIT 1 FOR UPDATE`, [tokenHash, Date.now()]);
      return found[0] ? this.invoiceView(tx, found[0]) : null;
    });
  }

  async reserve(invoiceId: number, requestId: string, lineIds: number[]): Promise<InvoiceAttempt> {
    uuid(requestId);
    const ids = canonicalIds(lineIds);
    return this.transaction(async tx => {
      const invoiceRows = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE id = ? LIMIT 1 FOR UPDATE`, [invoiceId]);
      if (!invoiceRows[0]) return fail("NOT_FOUND", "Invoice unavailable.", 404);
      const existing = await rows(tx, `SELECT ${ATTEMPT_COLUMNS} FROM payable_invoice_attempts WHERE invoiceId = ? AND requestId = ? LIMIT 1 FOR UPDATE`, [invoiceId, requestId]);
      if (existing[0]) {
        const previous = attemptFrom(existing[0]);
        if (JSON.stringify(previous.lineIds) !== JSON.stringify(ids)) return fail("IDEMPOTENCY_CONFLICT", "This checkout UUID has a different selection.");
        // Paid replay must return its immutable attempt, before balance checks.
        if (previous.state === "expired") return fail("PAYMENT_REVIEW_REQUIRED", "This retained payment attempt needs review.");
        if (previous.state !== "paid" && invoiceRows[0].activeAttemptId !== previous.id) return fail("PAYMENT_REVIEW_REQUIRED", "Payment ownership needs review.");
        return previous;
      }
      if (invoiceRows[0].activeAttemptId != null) return fail("CHECKOUT_IN_PROGRESS", "Another checkout is unresolved for this invoice. Review or resume it before starting another.");
      const invoice = await this.invoiceView(tx, invoiceRows[0]);
      const amount = selectedBalance(invoice, ids);
      // Selection represents complete unpaid lines, not arbitrary partial cents.
      if (ids.some(id => invoice.lines.find(line => line.id === id)!.paidCents !== 0)) return fail("PAYMENT_REVIEW_REQUIRED", "A partially allocated service needs review.");
      const id = randomUUID();
      const createdAt = Date.now();
      await change(tx, "INSERT INTO payable_invoice_attempts (id, invoiceId, requestId, selectedLineIds, amountCents, currency, state, createdAtMs) VALUES (?, ?, ?, ?, ?, 'usd', 'pending', ?)", [id, invoiceId, requestId, JSON.stringify(ids), amount, createdAt]);
      const updated = await change(tx, "UPDATE payable_invoices SET activeAttemptId = ? WHERE id = ? AND activeAttemptId IS NULL AND status IN ('open', 'partially_paid')", [id, invoiceId]);
      if (updated.affectedRows !== 1) return fail("CHECKOUT_IN_PROGRESS", "Invoice payment ownership changed.");
      return { id, invoiceId, requestId, lineIds: ids, amountCents: amount, currency: "usd", state: "pending", sessionId: null, sessionUrl: null, createdAt };
    });
  }

  async attempt(id: string): Promise<InvoiceAttempt | null> {
    const found = await rows(await this.pool(), `SELECT ${ATTEMPT_COLUMNS} FROM payable_invoice_attempts WHERE id = ? LIMIT 1`, [id]);
    return found[0] ? attemptFrom(found[0]) : null;
  }

  private async lockedAttempt(tx: PoolConnection, id: string): Promise<{ invoiceRow: Row; attemptRow: Row }> {
    // Read identity only; every writer locks invoice FIRST, then attempt.
    const identity = await rows(tx, "SELECT invoiceId FROM payable_invoice_attempts WHERE id = ? LIMIT 1", [id]);
    if (!identity[0]) return fail("NOT_FOUND", "Payment attempt unavailable.", 404);
    const invoiceRows = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE id = ? LIMIT 1 FOR UPDATE`, [integer(identity[0].invoiceId)]);
    const attempts = await rows(tx, `SELECT ${ATTEMPT_COLUMNS} FROM payable_invoice_attempts WHERE id = ? LIMIT 1 FOR UPDATE`, [id]);
    if (!invoiceRows[0] || !attempts[0] || integer(attempts[0].invoiceId) !== integer(invoiceRows[0].id)) return fail("PAYMENT_IDENTITY_MISMATCH", "Payment ownership needs review.");
    return { invoiceRow: invoiceRows[0], attemptRow: attempts[0] };
  }

  async attachSession(attemptId: string, sessionId: string, url: string): Promise<void> {
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId) || sessionId.length > 255 || url.length > 2048 || !/^https:\/\/checkout\.stripe\.com\//.test(url)) return fail("PAYMENT_IDENTITY_MISMATCH", "Invalid checkout binding.");
    await this.transaction(async tx => {
      const { invoiceRow, attemptRow } = await this.lockedAttempt(tx, attemptId);
      const attempt = attemptFrom(attemptRow);
      if (attempt.sessionId != null && (attempt.sessionId !== sessionId || (attempt.sessionUrl != null && attempt.sessionUrl !== url))) return fail("PAYMENT_IDENTITY_MISMATCH", "This payment attempt is bound to another checkout.");
      if (attempt.state !== "paid" && (invoiceRow.activeAttemptId !== attemptId || !["pending", "session_open"].includes(attempt.state))) return fail("PAYMENT_REVIEW_REQUIRED", "This checkout needs review.");
      await change(tx, "UPDATE payable_invoice_attempts SET sessionId = ?, sessionUrl = ?, state = CASE WHEN state = 'paid' THEN 'paid' ELSE 'session_open' END WHERE id = ? AND invoiceId = ?", [sessionId, url, attemptId, attempt.invoiceId]);
    });
  }

  /** Caller MUST first retrieve and verify the matching provider session is expired. */
  async expire(attemptId: string, sessionId: string): Promise<void> {
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId) || sessionId.length > 255) return fail("PAYMENT_IDENTITY_MISMATCH", "Invalid checkout binding.");
    await this.transaction(async tx => {
      const { invoiceRow, attemptRow } = await this.lockedAttempt(tx, attemptId);
      const attempt = attemptFrom(attemptRow);
      if (attempt.sessionId !== sessionId) return fail("PAYMENT_IDENTITY_MISMATCH", "Expiration does not match the stored checkout session.");
      if (attempt.state === "paid") return fail("ALREADY_PAID", "A paid payment attempt cannot be expired.");
      if (attempt.state !== "expired" && invoiceRow.activeAttemptId !== attemptId) return fail("PAYMENT_REVIEW_REQUIRED", "Payment reservation ownership needs review.");
      if (attempt.state !== "expired") await change(tx, "UPDATE payable_invoice_attempts SET state = 'expired' WHERE id = ? AND invoiceId = ? AND state IN ('pending', 'session_open')", [attemptId, attempt.invoiceId]);
      // Idempotent expired replay must never clear a newer attempt's reservation.
      await change(tx, "UPDATE payable_invoices SET activeAttemptId = NULL WHERE id = ? AND activeAttemptId = ?", [attempt.invoiceId, attemptId]);
    });
  }

  async settle(attemptId: string, sessionId: string, paymentId: string, amountCents: number): Promise<void> {
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId) || sessionId.length > 255 || !/^pi_[A-Za-z0-9_]+$/.test(paymentId) || paymentId.length > 255 || !Number.isSafeInteger(amountCents)) return fail("PAYMENT_IDENTITY_MISMATCH", "Payment references or amount need review.");
    await this.transaction(async tx => {
      const { invoiceRow, attemptRow } = await this.lockedAttempt(tx, attemptId);
      const attempt = attemptFrom(attemptRow);
      if (attempt.amountCents !== amountCents || (attempt.sessionId != null && attempt.sessionId !== sessionId)) return fail("PAYMENT_IDENTITY_MISMATCH", "Payment amount or session mismatch.");
      if (attempt.state === "paid") {
        if (attemptRow.paymentId !== paymentId || attempt.sessionId !== sessionId) return fail("PAYMENT_IDENTITY_MISMATCH", "Paid replay does not match the stored payment.");
        return;
      }
      if (invoiceRow.activeAttemptId !== attempt.id || !["pending", "session_open"].includes(attempt.state)) return fail("PAYMENT_REVIEW_REQUIRED", "Payment reservation is not active.");
      const invoice = await this.invoiceView(tx, invoiceRow);
      const ids = canonicalIds(attempt.lineIds);
      if (selectedBalance(invoice, ids) !== amountCents || ids.some(id => invoice.lines.find(line => line.id === id)!.paidCents !== 0)) return fail("PAYMENT_IDENTITY_MISMATCH", "Selected service balances do not match this payment.");
      const paidAt = Date.now();
      for (const id of ids) {
        const line = invoice.lines.find(candidate => candidate.id === id)!;
        const changed = await change(tx, "UPDATE payable_invoice_lines SET paidCents = paidCents + ? WHERE id = ? AND invoiceId = ? AND paidCents = 0 AND amountCents = ?", [line.amountCents, id, invoice.id, line.amountCents]);
        if (changed.affectedRows !== 1) return fail("PAYMENT_IDENTITY_MISMATCH", "Selected service allocation changed.");
        await change(tx, "INSERT INTO payable_invoice_allocations (invoiceId, attemptId, lineId, paymentId, amountCents, paidAtMs) VALUES (?, ?, ?, ?, ?, ?)", [invoice.id, attemptId, id, paymentId, line.amountCents, paidAt]);
        line.paidCents = line.amountCents;
      }
      await change(tx, "UPDATE payable_invoice_attempts SET state = 'paid', sessionId = ?, paymentId = ?, paidAtMs = ? WHERE id = ? AND invoiceId = ?", [sessionId, paymentId, paidAt, attemptId, invoice.id]);
      const paid = invoiceBalance(invoice.lines) === 0;
      const review = invoice.status === "payment_review";
      const updated = await change(tx, "UPDATE payable_invoices SET activeAttemptId = NULL, status = ?, paidAtMs = ? WHERE id = ? AND activeAttemptId = ?", [review ? "payment_review" : paid ? "paid" : "partially_paid", !review && paid ? paidAt : null, invoice.id, attemptId]);
      if (updated.affectedRows !== 1) return fail("PAYMENT_IDENTITY_MISMATCH", "Invoice payment ownership changed.");
    });
  }

  async listExisting(input: InvoiceExistingSearchInput): Promise<InvoiceExistingSearchResult> {
    const parsed = invoiceExistingSearchSchema.safeParse(input);
    if (!parsed.success) return fail("INVALID_REQUEST", "Enter a valid invoice search and cursor.", 400);
    const { search, beforeId } = parsed.data;
    const conditions: string[] = [], values: (string | number | null)[] = [];
    if (beforeId != null) { conditions.push("i.id < ?"); values.push(beforeId); }
    if (search) {
      // A dedicated LIKE escape character also makes literal backslashes safe.
      const literal = `%${search.replace(/[!%_]/g, character => `!${character}`)}%`;
      const phone = extractUSDigits(search);
      conditions.push("(LOWER(i.clientName) LIKE LOWER(?) ESCAPE '!' OR LOWER(i.number) LIKE LOWER(?) ESCAPE '!' OR LOWER(TRIM(i.clientEmail)) = NULLIF(?, '') OR REGEXP_REPLACE(i.clientPhone, '[^0-9]', '') IN (NULLIF(?, ''), NULLIF(?, '')))");
      values.push(literal, literal, normalizedEmail(search), phone || "", phone ? `1${phone}` : "");
    }
    // Page headers BEFORE joining lines: one aggregate query, not 51 detail reads.
    // No issuance secrets, contacts, provider URLs or legacy invoices are returned.
    const found = await rows(await this.pool(), `SELECT h.id, h.number, h.clientName, h.periodFrom, h.periodTo, h.dueDate, h.currency, h.status,
      COUNT(l.id) AS lineCount, COALESCE(SUM(l.amountCents), 0) AS amountCents, COALESCE(SUM(l.paidCents), 0) AS paidCents,
      COALESCE(SUM(CASE WHEN l.amountCents <= 0 OR l.amountCents > 99999999 OR l.paidCents > l.amountCents OR l.manualPaidCents > l.paidCents OR (l.manualPaidCents <> 0 AND l.manualPaidCents <> l.amountCents) THEN 1 ELSE 0 END), 0) AS invalidLines
      FROM (SELECT i.id, i.number, i.clientName, i.periodFrom, i.periodTo, i.dueDate, i.currency, i.status FROM payable_invoices i
        ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""} ORDER BY i.id DESC LIMIT 51) h
      LEFT JOIN payable_invoice_lines l ON l.invoiceId = h.id
      GROUP BY h.id, h.number, h.clientName, h.periodFrom, h.periodTo, h.dueDate, h.currency, h.status ORDER BY h.id DESC`, values);
    if (found.length > 51) return fail("CORRUPT_SNAPSHOT", "Invoice search bounds need review.");
    const summaries = found.map(row => {
      const count = integer(row.lineCount), amountCents = safeSum([integer(row.amountCents)]), paidCents = safeSum([integer(row.paidCents)]);
      if (integer(row.id) <= 0 || count === 0 || count > MAX_ROWS || integer(row.invalidLines) !== 0 || amountCents === 0 || paidCents > amountCents || row.currency !== "usd" || !["open", "partially_paid", "paid", "void", "payment_review"].includes(text(row.status)) || (row.status === "open" && paidCents !== 0) || (row.status === "paid" && paidCents !== amountCents) || (row.status === "partially_paid" && (paidCents === 0 || paidCents === amountCents))) return fail("CORRUPT_SNAPSHOT", "Saved invoice amounts or status need review.");
      return { id: integer(row.id), number: text(row.number), clientName: text(row.clientName), from: text(row.periodFrom), to: text(row.periodTo), dueDate: text(row.dueDate), status: row.status as PayableInvoice["status"], amountCents, paidCents, balanceCents: amountCents - paidCents };
    });
    const invoices = summaries.slice(0, 50);
    return { invoices, nextBeforeId: summaries.length === 51 ? invoices[49].id : null };
  }

  async markInvoicePaid(invoiceId: number, input: InvoiceExistingMarkPaidInput, agentId: number): Promise<void> {
    const parsed = invoiceExistingMarkPaidSchema.safeParse(input);
    if (!parsed.success || !Number.isSafeInteger(invoiceId) || invoiceId <= 0 || !Number.isSafeInteger(agentId) || agentId <= 0) return fail("INVALID_REQUEST", "Explicit saved-invoice review and agent identity are required.", 400);
    const request = parsed.data, ids = canonicalIds(request.lineIds);
    return this.transaction(async tx => {
      // Match checkout: invoice header first, then current line/allocation reads.
      const found = await rows(tx, `SELECT ${INVOICE_COLUMNS} FROM payable_invoices WHERE id = ? LIMIT 1 FOR UPDATE`, [invoiceId]);
      if (!found[0]) return fail("NOT_FOUND", "Invoice unavailable.", 404);
      const row = found[0], invoice = await this.invoiceView(tx, row), client = snapshotClient(row);
      // Request history precedes status/review guards: exact replay remains valid
      // after this mark or a later unrelated card payment changes the invoice.
      const replay = bounded(await rows(tx, "SELECT occurrenceKey, sourceServiceId, accountId, serviceDate, amountCents, requestId, payloadHash, reviewHash, recordedByAgentId, recordedAtMs FROM payable_invoice_manual_payments WHERE requestId = ? ORDER BY occurrenceKey LIMIT 1001 FOR UPDATE", [request.requestId]));
      const selected = ids.map(id => invoice.lines.find(line => line.id === id));
      if (selected.some(line => !line)) return fail(replay.length ? "IDEMPOTENCY_CONFLICT" : "INVALID_SELECTION", "Selected services do not belong to this saved invoice.", replay.length ? 409 : 400);
      const lines = selected as PayableInvoice["lines"];
      const bindings = await rows(tx, `SELECT id, invoiceId, sourceServiceId, occurrenceKey, serviceDate, amountCents FROM payable_invoice_lines WHERE invoiceId = ? AND id IN (${ids.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, [invoiceId, ...ids]);
      if (bindings.length !== ids.length || new Set(lines.map(line => line.occurrenceKey)).size !== lines.length) return fail("INVALID_SNAPSHOT", "Selected invoice ownership needs review.");
      for (const line of lines) {
        invoiceOccurrence(line.occurrenceKey);
        const binding = bindings.find(candidate => integer(candidate.id) === line.id);
        if (!binding || integer(binding.invoiceId) !== invoiceId || binding.occurrenceKey !== line.occurrenceKey || binding.serviceDate !== line.date || integer(binding.amountCents) !== line.amountCents || !text(binding.sourceServiceId)) return fail("INVALID_SNAPSHOT", "Selected source snapshot changed.");
      }
      const payloadHash = createHash("sha256").update(JSON.stringify({ namespace: "existing-invoice-manual-v1", invoiceId, lineIds: ids, reviewHash: request.reviewHash,
        identity: [invoice.number, invoice.clientId, invoice.clientName, client.phone, client.email, invoice.from, invoice.to, invoice.dueDate, invoice.currency, row.requestId, row.payloadHash, row.reviewHash],
        lines: bindings.map(binding => [integer(binding.id), binding.sourceServiceId, binding.occurrenceKey, binding.serviceDate, integer(binding.amountCents)]),
      })).digest("hex");
      if (replay.length) {
        if (replay.length !== lines.length || replay.some(mark => {
          const line = lines.find(line => line.occurrenceKey === mark.occurrenceKey), binding = bindings.find(binding => binding.occurrenceKey === mark.occurrenceKey);
          return !line || !binding || mark.requestId !== request.requestId || mark.payloadHash !== payloadHash || mark.reviewHash !== request.reviewHash || integer(mark.accountId) !== invoice.clientId || mark.sourceServiceId !== binding.sourceServiceId || mark.serviceDate !== line.date || integer(mark.amountCents) !== line.amountCents || line.paidCents !== line.amountCents || (line.manualPaidCents ?? 0) !== line.amountCents;
        })) return fail("IDEMPOTENCY_CONFLICT", "This manual-payment UUID was already used with a different saved invoice or selection.");
        await this.assertClaims(tx, lines, invoiceId);
        return;
      }
      if (invoice.status === "void") return fail("INVOICE_VOID", "This invoice is no longer payable.");
      if (invoice.status === "payment_review") return fail("PAYMENT_REVIEW_REQUIRED", "This invoice payment adjustment needs review.");
      if (invoice.status === "paid" || lines.some(line => line.paidCents !== 0 || (line.manualPaidCents ?? 0) !== 0)) return fail("BALANCE_CHANGED", "A selected service is already paid or partially allocated. Refresh the invoice.");
      if (invoice.activeAttemptId != null) return fail("CHECKOUT_IN_PROGRESS", "An unresolved checkout owns this invoice. No manual payment was recorded.");
      const unresolved = await rows(tx, "SELECT id FROM payable_invoice_attempts WHERE invoiceId = ? AND state IN ('pending', 'session_open') ORDER BY id LIMIT 1 FOR UPDATE", [invoiceId]);
      if (unresolved.length) return fail("CHECKOUT_IN_PROGRESS", "An unresolved invoice payment needs review.");
      if (invoiceExistingReviewHash(invoice, client) !== request.reviewHash) return fail("REVIEW_CHANGED", "The saved invoice changed since review. Refresh before marking paid.");
      await this.verifyInvoiceCollection(tx, invoice, ids, row);
      const recordedAt = Date.now();
      for (const line of lines.slice().sort((a, b) => a.occurrenceKey.localeCompare(b.occurrenceKey))) {
        const binding = bindings.find(binding => integer(binding.id) === line.id)!;
        const inserted = await change(tx, "INSERT INTO payable_invoice_manual_payments (occurrenceKey, sourceServiceId, accountId, serviceDate, amountCents, requestId, payloadHash, reviewHash, recordedByAgentId, recordedAtMs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [line.occurrenceKey, text(binding.sourceServiceId), invoice.clientId, line.date, line.amountCents, request.requestId, payloadHash, request.reviewHash, agentId, recordedAt]);
        if (inserted.affectedRows !== 1) return fail("MANUAL_PAYMENT_CONFLICT", "The manual-payment audit record was not saved.");
        const updated = await change(tx, "UPDATE payable_invoice_lines SET paidCents = paidCents + ?, manualPaidCents = manualPaidCents + ? WHERE invoiceId = ? AND id = ? AND paidCents = 0 AND manualPaidCents = 0 AND amountCents = ? AND sourceServiceId = ? AND occurrenceKey = ? AND serviceDate = ?", [line.amountCents, line.amountCents, invoiceId, line.id, line.amountCents, text(binding.sourceServiceId), line.occurrenceKey, line.date]);
        if (updated.affectedRows !== 1) return fail("BALANCE_CHANGED", "A selected service allocation changed. No manual payment was committed.");
        line.paidCents = line.amountCents; line.manualPaidCents = line.amountCents;
      }
      const paid = invoiceBalance(invoice.lines) === 0;
      const updated = await change(tx, "UPDATE payable_invoices SET status = ?, paidAtMs = ? WHERE id = ? AND activeAttemptId IS NULL AND status IN ('open', 'partially_paid')", [paid ? "paid" : "partially_paid", paid ? recordedAt : null, invoiceId]);
      if (updated.affectedRows !== 1) return fail("BALANCE_CHANGED", "Invoice payment ownership changed. No manual payment was committed.");
    });
  }
}
