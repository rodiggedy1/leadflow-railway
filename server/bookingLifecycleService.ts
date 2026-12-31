import { TRPCError } from "@trpc/server";
import { and, desc, eq, gt, inArray, type SQL } from "drizzle-orm";
import {
  bookingAssignments,
  bookings,
  cleanerPortalJobProgress,
  leadflowJobs,
  type LeadflowJob,
} from "../drizzle/schema";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { getDb } from "./db";
import { portalCompletedJobIds } from "./completedVisitLock";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type TransactionClient = Parameters<Parameters<Db["transaction"]>[0]>[0];

type BookingRow = typeof bookings.$inferSelect;

/**
 * Whole-booking edits change only visits that have not happened yet (owner, 2026-11-30): today or later and still
 * active. Completed, cancelled/skipped, moved and earlier visits keep their team, notes, price and status (payroll,
 * leaderboards and history read them).
 */
const OPEN_VISIT_STATUSES = ["assigned", "unassigned"];
const easternDate = (now: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
export const isOpenVisit = (row: { jobDate: string; bookingStatus?: string | null }, today: string) =>
  row.jobDate >= today && OPEN_VISIT_STATUSES.includes((row.bookingStatus ?? "assigned").trim().toLowerCase());

type OperationalAssignment = {
  teamId: number;
  teamName: string;
};

export const NATIVE_BOOKING_OPERATIONAL_ORIGIN = "native_booking";

export function nativeBookingFrequency(recurrence: string): string {
  if (recurrence === "weekly") return "Weekly";
  if (recurrence === "biweekly") return "Bi-weekly";
  if (recurrence === "triweekly") return "Tri-weekly";
  if (recurrence === "fourweekly") return "Four-weekly";
  if (recurrence === "monthly") return "Monthly";
  return "One time";
}

export function nativeBookingServiceDateTime(booking: BookingRow): string {
  return new Date(
    businessLocalDateTimeToUtcMs(
      booking.requestedLocalDate,
      booking.requestedLocalTime,
      booking.requestedTimeZone,
    ),
  ).toISOString();
}

export function nativeBookingExtras(booking: Pick<BookingRow, "extras">): string {
  return JSON.stringify(booking.extras.map((extra) => extra.id));
}

export function nativeBookingCustomerNotes(
  booking: Pick<BookingRow, "specialRequestNotes" | "companyNotes">,
  companyNotes = booking.companyNotes,
): string | null {
  const notes = [...booking.specialRequestNotes, companyNotes?.trim() ?? ""].filter(Boolean);
  return notes.length > 0 ? notes.join("\n") : null;
}

export function nativeBookingHasCard(paymentStatus: string): 0 | 1 {
  return paymentStatus === "card_on_file" || paymentStatus === "authorized" || paymentStatus === "captured" ? 1 : 0;
}

export async function syncNativeBookingPaymentState(
  tx: TransactionClient,
  input: {
    bookingId: number;
    paymentStatus: string;
    paymentBrand?: string | null;
    paymentLast4?: string | null;
    stripePaymentIntentId?: string | null;
  },
): Promise<void> {
  const now = new Date();
  await tx
    .update(bookings)
    .set({
      paymentStatus: input.paymentStatus as BookingRow["paymentStatus"],
      updatedAt: now,
    })
    .where(eq(bookings.id, input.bookingId));

  const operationalUpdate: Partial<LeadflowJob> & { updatedAt: Date } = {
    hasStripeCard: nativeBookingHasCard(input.paymentStatus),
    updatedAt: now,
  };
  if (input.paymentBrand !== undefined) operationalUpdate.paymentBrand = input.paymentBrand;
  if (input.paymentLast4 !== undefined) operationalUpdate.paymentLast4 = input.paymentLast4;

  await tx
    .update(leadflowJobs)
    .set(operationalUpdate)
    .where(eq(leadflowJobs.bookingId, input.bookingId));
}

/** Every booking is a real booking and gets its visit, paid or not (owner, 2026-12-31: "ALL BOOKINGS ARE REAL AND DO NOT
 * DEPEND ON A PAYMENT"). Not a Launch27 migration (which builds its own visits), a past date, or a closed booking. */
const BOOKED_STATUSES = new Set(["needs_attention", "confirmed", "pending_payment"]);
export function placeableWithoutTeam(booking: Pick<BookingRow, "status" | "source" | "bookedByAgentId" | "requestedLocalDate">, today: string): boolean {
  if (booking.source === "launch27_migration" || booking.requestedLocalDate < today) return false;
  return BOOKED_STATUSES.has(booking.status);
}
function unassignedVisitDetails(booking: BookingRow) {
  return {
    customerName: booking.customerName, customerPhone: booking.customerPhone, customerEmail: booking.customerEmail, jobAddress: booking.address,
    serviceName: booking.serviceName, bedrooms: booking.bedrooms, bathrooms: booking.bathrooms, extras: nativeBookingExtras(booking),
    frequency: nativeBookingFrequency(booking.recurrence), customerNotes: nativeBookingCustomerNotes(booking), hasStripeCard: nativeBookingHasCard(booking.paymentStatus),
  };
}

/** Puts a booked booking that has no visit yet on the schedule (owner, 2026-12-01): with its team when one is assigned,
 * otherwise as Unassigned. Never touches a booking that already has any visit. Inside the caller's transaction. */
export async function placeNativeBookingOnSchedule(tx: TransactionClient, bookingId: number, now = new Date()): Promise<boolean> {
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
  if (!booking || !placeableWithoutTeam(booking, easternDate(now))) return false;
  // A locking read: on TiDB a plain read inside the transaction would not see a visit another placement just committed.
  const [existing] = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)).limit(1).for("update");
  if (existing) return false;
  const [assignment] = await tx.select({ teamId: bookingAssignments.teamId, teamName: bookingAssignments.teamName }).from(bookingAssignments)
    .where(and(eq(bookingAssignments.bookingId, bookingId), eq(bookingAssignments.status, "assigned"))).orderBy(desc(bookingAssignments.assignedAt), desc(bookingAssignments.id)).limit(1);
  await syncNativeBookingOperationalProjection(tx, booking, assignment?.teamId != null && assignment.teamName ? { teamId: assignment.teamId, teamName: assignment.teamName } : null);
  const [placed] = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)).limit(1);
  return Boolean(placed);
}
/** A customer changed their booking on its booking link before paying (owner, 2026-12-31: an unpaid booking is a real
 * booking with its visit). Its one visit follows the new details (date, time, address, service, price), keeping its team;
 * with no visit yet it is placed. A started, finished or past visit, or a booking with several visits, is left as it is.
 * Inside the caller's transaction. True when a visit was placed or changed. */
export async function followCustomerLinkEdit(tx: TransactionClient, bookingId: number, now = new Date()): Promise<boolean> {
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
  if (!booking || !placeableWithoutTeam(booking, easternDate(now))) return false;
  const visits = await tx.select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus })
    .from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)).for("update");
  if (!visits.length) return placeNativeBookingOnSchedule(tx, bookingId, now);
  if (visits.length !== 1 || !isOpenVisit(visits[0], easternDate(now))) return false;
  const [started] = await tx.select({ id: cleanerPortalJobProgress.id }).from(cleanerPortalJobProgress)
    .where(eq(cleanerPortalJobProgress.leadflowJobId, visits[0].id)).limit(1);
  if (started) return false;
  await tx.update(leadflowJobs).set({ jobDate: booking.requestedLocalDate, serviceDateTime: nativeBookingServiceDateTime(booking),
    ...unassignedVisitDetails(booking), jobTotalCents: booking.firstCleaningTotalCents, updatedAt: now }).where(eq(leadflowJobs.id, visits[0].id));
  return true;
}

/**
 * Owner, 2026-12-03: a booking whose visit can't be picked out by the booking's date (moved to another day, or two visits
 * on that day) is saved instead of refused. Its open visits (today or later, not completed, cancelled or skipped) get the
 * team and the booking's details, exactly as the dated visit and later visits do on the usual path, with two differences:
 * each visit keeps its own date and time, and none is cancelled. The first visit (the ones on the booking's date, else
 * the booking's earliest; every visit of a one-time booking) gets the first-cleaning price, later visits the future-visit
 * price; a booking with a set amount keeps each visit's amount. Past and closed visits are never touched.
 */
async function projectWithoutDatedVisit(tx: TransactionClient, booking: BookingRow, assignment: OperationalAssignment,
  rows: Array<{ id: number; jobDate: string; bookingStatus: string | null }>, today: string, now: Date): Promise<void> {
  const onDate = rows.filter(row => row.jobDate === booking.requestedLocalDate);
  const earliest = rows.reduce((date, row) => row.jobDate < date ? row.jobDate : date, rows[0].jobDate);
  const firstIds = new Set((booking.futureVisitTotalCents === null ? rows : onDate.length ? onDate : rows.filter(row => row.jobDate === earliest)).map(row => row.id));
  const shared = {
    teamName: assignment.teamName, teamId: assignment.teamId, extras: nativeBookingExtras(booking),
    frequency: nativeBookingFrequency(booking.recurrence), customerNotes: nativeBookingCustomerNotes(booking),
    hasStripeCard: nativeBookingHasCard(booking.paymentStatus), bookingStatus: "assigned", updatedAt: now,
  };
  for (const row of rows) {
    if (!isOpenVisit(row, today)) continue;
    const first = firstIds.has(row.id);
    const price = booking.manualAmountOverrides != null ? {}
      : { jobTotalCents: first ? booking.firstCleaningTotalCents : booking.futureVisitTotalCents ?? booking.firstCleaningTotalCents };
    await tx.update(leadflowJobs).set(first ? {
      ...shared, ...price, bookingStatus: "assigned", customerName: booking.customerName, customerPhone: booking.customerPhone,
      customerEmail: booking.customerEmail, jobAddress: booking.address, serviceName: booking.serviceName,
      bedrooms: booking.bedrooms, bathrooms: booking.bathrooms,
    } : { ...shared, ...price }).where(eq(leadflowJobs.id, row.id));
  }
}

/**
 * Owner, 2026-12-04: a booking must never show the same cleaning twice. Open visits of the booking on its own date AND at
 * the same time are copies of one cleaning (left by the timing gap fixed above): the original (lowest id) is kept and
 * each extra copy is cancelled, unless a cleaner already started or finished a copy in the portal, in which case that
 * copy is kept instead (and nothing is cancelled if more than one was started). Visits at different times, and past or
 * closed visits, are never touched. Nothing is sent to anyone. Returns the ids it cancelled.
 */
async function cancelDuplicateCopies(tx: TransactionClient, rows: Array<{ id: number; jobDate: string; bookingStatus: string | null; serviceDateTime: string | null }>,
  today: string, now: Date): Promise<Set<number>> {
  const cancelled = new Set<number>();
  const groups = new Map<string, typeof rows>();
  for (const row of rows) if (isOpenVisit(row, today) && row.serviceDateTime) groups.set(row.serviceDateTime, [...(groups.get(row.serviceDateTime) ?? []), row]);
  const copies = Array.from(groups.values()).filter(group => group.length > 1);
  if (!copies.length) return cancelled;
  const ids = copies.flat().map(row => row.id);
  const started = new Set((await tx.select({ id: cleanerPortalJobProgress.leadflowJobId }).from(cleanerPortalJobProgress)
    .where(inArray(cleanerPortalJobProgress.leadflowJobId, ids))).map(row => row.id));
  for (const group of copies) {
    const startedCopies = group.filter(row => started.has(row.id));
    if (startedCopies.length > 1) continue;
    const keep = startedCopies[0] ?? group.reduce((a, b) => (a.id < b.id ? a : b));
    for (const row of group) if (row.id !== keep.id) {
      await tx.update(leadflowJobs).set({ bookingStatus: "cancelled", updatedAt: now }).where(eq(leadflowJobs.id, row.id));
      cancelled.add(row.id);
    }
  }
  return cancelled;
}

type ProjectionRow = { id: number; jobDate: string; jobTotalCents: number | null; bookingStatus: string | null; teamId: number | null;
  teamName: string | null; extras: string | null; customerNotes: string | null; frequency: string | null; hasStripeCard: number | null };
export type PreviousBookingProjection = { booking: BookingRow; assignment: OperationalAssignment | null };
/**
 * Owner, 2026-12-07: a booking save writes only the fields it changed to the upcoming appointments, and never a date, time
 * or (on a recurring booking) a price or extras; "Assign team" gives every upcoming appointment the team, as before.
 * Appointments' own instructions are kept by keepingAppointmentInstructions.
 */
async function writeChangedFields(tx: TransactionClient, booking: BookingRow, previous: PreviousBookingProjection,
  assignment: OperationalAssignment | null, rows: ProjectionRow[], now: Date): Promise<void> {
  const before = previous.booking;
  const oldExtras = nativeBookingExtras(before), newExtras = nativeBookingExtras(booking);
  const oldNotes = nativeBookingCustomerNotes(before), newNotes = nativeBookingCustomerNotes(booking);
  const oldFrequency = nativeBookingFrequency(before.recurrence), newFrequency = nativeBookingFrequency(booking.recurrence);
  const card = nativeBookingHasCard(booking.paymentStatus);
  const oldTeamId = previous.assignment?.teamId ?? null;
  const teamChanged = assignment !== null && (oldTeamId !== assignment.teamId || (previous.assignment?.teamName ?? null) !== assignment.teamName);
  const priced = booking.manualAmountOverrides == null && before.manualAmountOverrides == null;
  const oneTime = before.recurrence === "one-time" && booking.recurrence === "one-time";
  for (const row of rows) {
    const values: Partial<typeof leadflowJobs.$inferInsert> = {};
    // Assign team: every upcoming appointment gets the team, as before (nothing else is reset by it).
    if (teamChanged) Object.assign(values, { teamId: assignment!.teamId, teamName: assignment!.teamName, bookingStatus: "assigned" });
    // Extras: a one-time booking's cleaning follows the booking, as before. A recurring booking's appointments change their
    // extras only through the appointment's own extras save (with its price difference), never through a booking save.
    if (oneTime && newExtras !== oldExtras) values.extras = newExtras;
    // Changed instructions reach every upcoming appointment, as before; keepingAppointmentInstructions puts each
    // appointment's own lines back.
    if (newNotes !== oldNotes) values.customerNotes = newNotes;
    if (newFrequency !== oldFrequency) values.frequency = newFrequency;
    if (Number(row.hasStripeCard) !== card) values.hasStripeCard = card;
    // A booking save never changes a recurring booking's appointment prices: those change only through Edit price ("This
    // appointment" / "This and all future"). A one-time booking's cleaning follows the booking's price, as before.
    if (priced && oneTime && booking.firstCleaningTotalCents !== before.firstCleaningTotalCents)
      values.jobTotalCents = booking.firstCleaningTotalCents;
    if (Object.keys(values).length) await tx.update(leadflowJobs).set({ ...values, updatedAt: now }).where(eq(leadflowJobs.id, row.id));
  }
}

export async function syncNativeBookingOperationalProjection(
  tx: TransactionClient,
  booking: BookingRow,
  assignment: OperationalAssignment | null,
  options?: { commercialOnly: boolean; selectedJobId: number | null; futureJobIds: number[] },
  previous?: PreviousBookingProjection,
): Promise<void> {
  const now = new Date();
  const today = easternDate(now);
  // A locking read (owner, 2026-12-04): on TiDB a plain read inside the transaction does not see a visit that the booking's
  // placement on the schedule committed a moment earlier, and the save then added a second visit on the same day.
  const currentRows = await tx
    .select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate, jobTotalCents: leadflowJobs.jobTotalCents, bookingStatus: leadflowJobs.bookingStatus, teamId: leadflowJobs.teamId, serviceDateTime: leadflowJobs.serviceDateTime,
      teamName: leadflowJobs.teamName, extras: leadflowJobs.extras, customerNotes: leadflowJobs.customerNotes, frequency: leadflowJobs.frequency, hasStripeCard: leadflowJobs.hasStripeCard })
    .from(leadflowJobs)
    .where(eq(leadflowJobs.bookingId, booking.id))
    .for("update");

  let matchingRows = currentRows.filter((row) => row.jobDate === booking.requestedLocalDate);
  if (!options?.commercialOnly && matchingRows.length > 1) {
    const cancelled = await cancelDuplicateCopies(tx, matchingRows, today, now);
    if (cancelled.size) {
      currentRows.forEach(row => { if (cancelled.has(row.id)) row.bookingStatus = "cancelled"; });
      matchingRows = matchingRows.filter(row => !cancelled.has(row.id));
    }
  }
  // A visit the team completed in the portal is locked like a past visit (owner, 2026-12-13): a booking save, Assign team or
  // cancellation leaves it as it is. It is treated as no longer open here (its stored status is not changed).
  if (!options?.commercialOnly) {
    const portalCompleted = await portalCompletedJobIds(tx, currentRows.map(row => row.id));
    currentRows.forEach(row => { if (portalCompleted.has(row.id)) row.bookingStatus = "completed"; });
  }
  // Owner, 2026-12-03 (no more "cannot be selected safely" refusals): when the booking's visit can't be picked out by the
  // booking's date (it was moved to another day, or two visits share that day), the save goes ahead without guessing a
  // date: see projectWithoutDatedVisit. A date + price save uses the visit it just moved.
  const unclear = matchingRows.length > 1 || (matchingRows.length === 0 && currentRows.length > 0);
  const current = !unclear ? matchingRows[0]
    : options?.commercialOnly ? currentRows.find(row => row.id === options.selectedJobId) : undefined;

  if (options?.commercialOnly) {
    if ((current?.id ?? null) !== options.selectedJobId) {
      throw new TRPCError({ code: "CONFLICT", message: "The rescheduled operational visit changed before commercial projection." });
    }
    // Operational rescheduling already selected/moved the old occurrence.
    // Future IDs retain the original boundary even when this visit crosses them.
    if (previous) {
      const futureIds = new Set(options.futureJobIds);
      await writeChangedFields(tx, booking, previous, null,
        currentRows.filter(row => row.id === current?.id || (futureIds.has(row.id) && row.id !== current?.id)), now);
      return;
    }
    if (booking.manualAmountOverrides != null) {
      options.futureJobIds.forEach((id) => {
        const rows = currentRows.filter((row) => row.id === id);
        if (rows.length !== 1 || id === current?.id) {
          throw new TRPCError({ code: "CONFLICT", message: "The exact future operational visit cannot be selected safely for amount projection." });
        }
      });
      if (new Set(options.futureJobIds).size !== options.futureJobIds.length) {
        throw new TRPCError({ code: "CONFLICT", message: "The exact future operational visit cannot be selected safely for amount projection." });
      }
      if (current) await tx.update(leadflowJobs).set({
        extras: nativeBookingExtras(booking),
        customerNotes: nativeBookingCustomerNotes(booking),
        updatedAt: now,
      }).where(eq(leadflowJobs.id, current.id));
      if (options.futureJobIds.length) await tx.update(leadflowJobs).set({
        extras: nativeBookingExtras(booking),
        customerNotes: nativeBookingCustomerNotes(booking),
        updatedAt: now,
      }).where(and(eq(leadflowJobs.bookingId, booking.id), inArray(leadflowJobs.id, options.futureJobIds)));
      return;
    }
    if (current) await tx.update(leadflowJobs).set({
      extras: nativeBookingExtras(booking),
      customerNotes: nativeBookingCustomerNotes(booking),
      jobTotalCents: booking.firstCleaningTotalCents,
      updatedAt: now,
    }).where(eq(leadflowJobs.id, current.id));
    if (options.futureJobIds.length) await tx.update(leadflowJobs).set({
      extras: nativeBookingExtras(booking),
      customerNotes: nativeBookingCustomerNotes(booking),
      jobTotalCents: booking.futureVisitTotalCents ?? booking.firstCleaningTotalCents,
      updatedAt: now,
    }).where(and(eq(leadflowJobs.bookingId, booking.id), inArray(leadflowJobs.id, options.futureJobIds)));
    return;
  }

  // Writes only the open visits among `concerned` (the rows `where` selects). When all of them are open, the query is
  // exactly the one used before; otherwise each open visit is written on its own and the others are left untouched.
  const writeOpenVisits = async (values: Partial<typeof leadflowJobs.$inferInsert>, concerned: typeof currentRows, where: SQL | undefined) => {
    const open = concerned.filter(row => isOpenVisit(row, today));
    if (open.length === concerned.length) { await tx.update(leadflowJobs).set(values).where(where); return; }
    for (const row of open) await tx.update(leadflowJobs).set(values).where(eq(leadflowJobs.id, row.id));
  };
  const laterRows = currentRows.filter(row => row.jobDate > booking.requestedLocalDate);
  const laterWhere = and(eq(leadflowJobs.bookingId, booking.id), gt(leadflowJobs.jobDate, booking.requestedLocalDate));

  // One rule for a cancelled booking, team or not (owner, 2026-12-10): its open visits are (or stay) Cancelled and nothing
  // else is copied onto them; past and completed visits are never touched; no visit is created for it.
  if (booking.status === "cancelled") {
    await writeOpenVisits({ bookingStatus: "cancelled", updatedAt: now }, currentRows, eq(leadflowJobs.bookingId, booking.id));
    return;
  }

  if (!assignment) {
    // Assignment is per visit (owner, 2026-12-03): a visit with its own team stays Assigned when a booking without a
    // booking-wide team is saved. Only visits without a team are marked Unassigned.
    const keepsTeam = (row: typeof currentRows[number]) => booking.status !== "cancelled" && row.teamId != null;
    if (!currentRows.some(keepsTeam)) await writeOpenVisits({
      bookingStatus: booking.status === "cancelled" ? "cancelled" : "unassigned",
      updatedAt: now,
    }, currentRows, eq(leadflowJobs.bookingId, booking.id));
    else for (const row of currentRows) if (isOpenVisit(row, today)) await tx.update(leadflowJobs)
      .set({ bookingStatus: keepsTeam(row) ? "assigned" : "unassigned", updatedAt: now }).where(eq(leadflowJobs.id, row.id));
    // Having a team changes nothing about a save (owner, 2026-12-10): the booking's changed fields (a one-time booking's
    // extras and price, instructions, frequency, card) reach its upcoming visits exactly as they do when a team is assigned.
    // Before, a booking without a team kept its visit on the old extras and price.
    if (previous && currentRows.length && booking.status !== "cancelled") {
      await writeChangedFields(tx, booking, previous, null, currentRows.filter(row => isOpenVisit(row, today)), now);
      if (booking.futureVisitTotalCents === null && !unclear) for (const row of currentRows)
        if (row.jobDate > booking.requestedLocalDate && isOpenVisit(row, today)) await tx.update(leadflowJobs).set({ bookingStatus: "cancelled", updatedAt: now }).where(eq(leadflowJobs.id, row.id));
    }
    // Every booking is on the schedule from the moment it is booked, with or without a team (owner, 2026-12-01): a booked
    // booking without any visit gets its appointment as Unassigned. Assigning a team later fills in the team (and the
    // booking's current details) on this same visit. Visits that exist keep the status-only rule above.
    if (!currentRows.length && booking.status !== "cancelled" && placeableWithoutTeam(booking, today)) await tx.insert(leadflowJobs).values({
      origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, launch27BookingId: null, bookingSeriesId: null, bookingStatus: "unassigned",
      bookingId: booking.id, jobDate: booking.requestedLocalDate, serviceDateTime: nativeBookingServiceDateTime(booking),
      ...unassignedVisitDetails(booking), teamName: null, teamId: null, jobTotalCents: booking.firstCleaningTotalCents,
    });
    return;
  }

  if (previous && currentRows.length) {
    await writeChangedFields(tx, booking, previous, assignment, currentRows.filter(row => isOpenVisit(row, today)), now);
    // A one-time booking keeps no appointments after its own date (as before; when no single visit is on that date,
    // nothing is cancelled, as before).
    if (booking.futureVisitTotalCents === null && !unclear) for (const row of currentRows)
      if (row.jobDate > booking.requestedLocalDate && isOpenVisit(row, today)) await tx.update(leadflowJobs).set({ bookingStatus: "cancelled", updatedAt: now }).where(eq(leadflowJobs.id, row.id));
    return;
  }
  if (unclear) { await projectWithoutDatedVisit(tx, booking, assignment, currentRows, today, now); return; }

  const operationalJob = {
    bookingId: booking.id,
    jobDate: booking.requestedLocalDate,
    serviceDateTime: nativeBookingServiceDateTime(booking),
    customerName: booking.customerName,
    customerPhone: booking.customerPhone,
    customerEmail: booking.customerEmail,
    jobAddress: booking.address,
    serviceName: booking.serviceName,
    bedrooms: booking.bedrooms,
    bathrooms: booking.bathrooms,
    extras: nativeBookingExtras(booking),
    frequency: nativeBookingFrequency(booking.recurrence),
    teamName: assignment.teamName,
    teamId: assignment.teamId,
    customerNotes: nativeBookingCustomerNotes(booking),
    jobTotalCents: booking.firstCleaningTotalCents,
    hasStripeCard: nativeBookingHasCard(booking.paymentStatus),
  };

  if (booking.manualAmountOverrides != null) {
    operationalJob.jobTotalCents = current
      ? current.jobTotalCents
      : booking.firstCleaningTotalCents;
  }

  if (current) {
    if (isOpenVisit(current, today)) await tx
      .update(leadflowJobs)
      .set({ ...operationalJob, bookingStatus: "assigned", updatedAt: now })
      .where(eq(leadflowJobs.id, current.id));
  } else {
    // One rule for when a booking gets its visit, team or not (see placeableWithoutTeam): paid or not, it gets it now.
    if (!placeableWithoutTeam(booking, today)) return;
    await tx.insert(leadflowJobs).values({
      origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN,
      launch27BookingId: null,
      bookingSeriesId: null,
      bookingStatus: "assigned",
      ...operationalJob,
    });
  }

  if (booking.manualAmountOverrides == null) {
    await writeOpenVisits({
      teamName: assignment.teamName,
      teamId: assignment.teamId,
      // A visit that gets a team is Assigned (owner, 2026-12-03), as when a single visit's team is changed.
      bookingStatus: "assigned",
      extras: operationalJob.extras,
      frequency: operationalJob.frequency,
      customerNotes: operationalJob.customerNotes,
      jobTotalCents: booking.futureVisitTotalCents ?? operationalJob.jobTotalCents,
      hasStripeCard: operationalJob.hasStripeCard,
      updatedAt: now,
    }, laterRows, laterWhere);
  } else {
    await writeOpenVisits({
      teamName: assignment.teamName,
      teamId: assignment.teamId,
      // A visit that gets a team is Assigned (owner, 2026-12-03), as when a single visit's team is changed.
      bookingStatus: "assigned",
      extras: operationalJob.extras,
      frequency: operationalJob.frequency,
      customerNotes: operationalJob.customerNotes,
      hasStripeCard: operationalJob.hasStripeCard,
      updatedAt: now,
    }, laterRows, laterWhere);
  }

  if (booking.futureVisitTotalCents === null) {
    await writeOpenVisits({ bookingStatus: "cancelled", updatedAt: now }, laterRows, laterWhere);
  }
}
