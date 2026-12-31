import { bookingArrivalPreferenceSchema } from "../shared/bookingArrival";
import { TRPCError } from "@trpc/server";
import { nextScheduledVisit, replaceFutureVisitsForNewFrequency } from "./nativeRecurrenceHorizon";
import { getLaunch27MigrationMarker, LAUNCH27_MIGRATION_SOURCE, migratedHomeLabel } from "./launch27MigrationRegistry";
import { launch27BillingSwitch } from "./launch27CardMigration";
import { parseVisitNotes, visitNotesPrefix } from "./visitPaymentNotes";
import { refreshNativeOperations } from "./nativeOperationsRefresh";
import { skipNativeVisit } from "./bookingSkipVisitService";
import { and, asc, desc, eq, gt, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { internalExactBookingRouter } from "./internalExactBookingRouter";
import { bookingsAgentProcedure, router, publicProcedure } from "./_core/trpc";
import { getDb } from "./db";
import { repairAprilPortalLink } from "./aprilPortalLinkRepair";
import { selectNativeDisplayAmounts } from "../shared/nativeBookingManualAmounts";
import { updateNativeBookingManualAmount, updateNativeBookingManualAmountInputSchema } from "./nativeBookingManualAmountService";
import {
  appSettings,
  bookingAssignments,
  bookingFunnelRecords,
  bookingPaymentProfiles,
  bookingSeries,
  bookings,
  customerPortalServiceRequests,
  cleanerProfiles,
  conversationSessions,
  leadflowJobs,
  schedulingTeams,
} from "../drizzle/schema";
import {
  BOOKING_WIDGET_DRAFT_SETTING,
  DEFAULT_BOOKING_WIDGET_DRAFT,
  parseBookingWidgetDraft,
} from "../shared/bookingWidgetConfig";
import {
  bookingGetInputSchema,
  bookingListInputSchema,
  bookingRecurringFrequencySchema,
  bookingServiceIdSchema,
  prepareBookingInputSchema,
} from "../shared/booking";
import { BOOKING_TIME_ZONE } from "../shared/easternTime";
import {
  bookingRescheduleDateSchema,
  bookingRescheduleTimeSchema,
  bookingRescheduleModeSchema,
  isRecurringBookingFrequency,
  bookingDateShiftDays,
  shiftBookingDate,
} from "../shared/bookingReschedule";
import { operationalBookingLocalTime, rescheduleOperationalBooking } from "./bookingRescheduleService";
import {
  NativeBookingIdempotencyConflictError,
  NativeBookingInputError,
  buildPreparedCanonicalBooking,
  prepareNativeBooking,
  type PreparePublicBookingInput,
  type PreparedNativeBooking,
} from "./bookingsService";
import { ENV } from "./_core/env";
import { getOrCreateCustomerPortalMagicLink } from "./customerPortalService";
import {
  calculatePublicBookingPrice,
  getPublicBookingArrivalPreference,
  isPublicBookingPriceSnapshot,
  PUBLIC_BOOKING_PRICED_EXTRAS,
  PUBLIC_BOOKING_POST_BOOKING_UPSELLS,
  PUBLIC_BOOKING_PRICING_VERSION,
} from "../shared/publicBookingPricing";
import { broadcastCleanerPortalJobsChanged } from "./cleanerPortalUpdates";
import { keepingUnassignedVisits, unassignVisit, VisitUnassignError } from "./bookingVisitUnassign";
import { persistCanonicalBooking } from "./canonicalBookingPersistence";
import { cancelCanonicalBooking } from "./bookingCancellationService";
import { recordBookingChangeSafely, snapshotBooking, type ChangeActor } from "./bookingActivityService";
import { CancelReinstateError, cancelByStaff, cancellationPreview, cancelledItems, reinstateByStaff, reinstatePreview } from "./bookingCancelReinstateService";
import {
  applyCanonicalAdditionalServices,
  BookingUpsellInputError,
} from "./bookingUpsellEngine";
import { broadcastOpsUpdate } from "./sseBroadcast";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { getUnifiedBookingDetails } from "./unifiedBookingMetrics";
import { appointmentOf, bookingAppointments, bookingChangeRecords, bookingIdsWithAppointments, changesByJob, nativeJobsOnDate } from "./bookingAppointmentsService";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { updateAppointmentExtras, updateAppointmentExtrasInputSchema } from "./bookingAppointmentExtrasService";
import { BookingCustomerDetailsError, updateBookingCustomerDetails, updateBookingCustomerDetailsInputSchema } from "./bookingCustomerDetailsService";
import {
  APPOINTMENT_INSTRUCTIONS_MAX, BookingNotesError, GENERAL_INSTRUCTIONS_MAX, OFFICE_NOTE_MAX, addAppointmentInstructions, addOfficeNote, bookingNotes,
  changeAppointmentInstructions, changeLaunch27Note, changeOfficeNote, deleteCustomerNote, keepingAppointmentInstructions, saveGeneralInstructions,
} from "./bookingNotesService";
import { sendBookingCompletionNotifications } from "./bookingCompletionNotifications";
import { placeOnScheduleWhenBooked } from "./bookingSchedulePlacement";
import { portalCompletedJobIds } from "./completedVisitLock";
import {
  NATIVE_BOOKING_OPERATIONAL_ORIGIN,
  nativeBookingCustomerNotes,
  nativeBookingExtras,
  nativeBookingFrequency,
  nativeBookingServiceDateTime,
  isOpenVisit,
  syncNativeBookingOperationalProjection,
} from "./bookingLifecycleService";

const PREPARE_WINDOW_MS = 10 * 60_000;
const PREPARE_LIMIT = 20;
const prepareAttempts = new Map<string, { count: number; resetAt: number }>();
const NATIVE_BOOKING_RECURRENCES = [
  "one-time",
  "weekly",
  "biweekly",
  "triweekly", // native bookings only (staff/AI edits); the public /book options are unchanged (owner, 2026-11-30)
  "fourweekly", // every 28 days, same weekday: native bookings only (CRM edits, migration); not on /book or the internal form (owner, 2026-11-30)
  "monthly",
] as const;

const internalPublicBookingInputSchema = z.object({
  idempotencyKey: z.string().uuid(),
  paymentMethod: z.enum(["card", "cashapp", "invoice"]),
  companyNotes: z.string().trim().max(4_000).nullable(),
  additionalServices: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        quantity: z.number().int().min(1).max(50),
      })
    )
    .max(20)
    .default([]),
  booking: z.object({
    surface: z.literal("popup"),
    customer: z.object({
      fullName: z.string().trim().min(2).max(255),
      phone: z.string().trim().min(7).max(40),
      email: z.string().trim().email().max(320),
    }),
    service: z.object({
      serviceId: bookingServiceIdSchema,
      bedrooms: z.number().int().min(0).max(7),
      bathrooms: z.number().int().min(1).max(20),
      extras: z
        .array(
          z.object({
            id: z.string().trim().min(1).max(64),
            quantity: z.number().int().min(1).max(50),
          })
        )
        .max(20),
      specialRequestNotes: z.array(z.string().trim().min(1).max(1_000)).max(20),
    }),
    address: z.string().trim().min(5).max(500),
    requestedSchedule: z.object({
      localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }),
    recurrence: bookingRecurringFrequencySchema,
    acceptedPricing: z.object({
      version: z.literal(PUBLIC_BOOKING_PRICING_VERSION),
      totalCents: z.number().int().min(0).max(10_000_000),
    }),
    pricing: z.object({
      pricingMode: z.enum(["home", "hourly"]),
      serviceId: bookingServiceIdSchema,
      bedrooms: z.number().int().min(0).max(7),
      bathrooms: z.number().int().min(1).max(7),
      homeType: z.enum(["House", "Apartment", "Townhome", "Condo"]),
      condition: z.number().int().min(1).max(10),
      maidCount: z.number().int().min(1).max(4),
      hourCount: z.number().int().min(1).max(8),
      customPriceCents: z.number().int().min(1).max(1_000_000).optional(),
      extras: z
        .array(
          z.object({
            id: z.string().trim().min(1).max(80),
            quantity: z.number().int().min(1).max(50),
          })
        )
        .max(50),
      recurrence: bookingRecurringFrequencySchema,
    }),
  }),
});

async function applyInternalAdditionalServices(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  bookingId: number,
  selections: Array<{ id: string; quantity: number }>
) {
  try {
    return await applyCanonicalAdditionalServices(db, bookingId, selections);
  } catch (error) {
    if (error instanceof BookingUpsellInputError)
      throw new NativeBookingInputError(error.message);
    throw error;
  }
}
function nativeBookingFutureVisitTotalCents(
  booking: typeof bookings.$inferSelect,
  recurrence: (typeof NATIVE_BOOKING_RECURRENCES)[number]
) {
  if (recurrence === "one-time") return null;
  if (isPublicBookingPriceSnapshot(booking.priceSnapshot)) {
    // Tri-weekly and every-4-weeks have no public price: they get the 10% recurring discount, the same as monthly (owner, 2026-11-30).
    return calculatePublicBookingPrice({
      ...booking.priceSnapshot.input,
      recurrence: recurrence === "triweekly" || recurrence === "fourweekly" ? "monthly" : recurrence,
    }).futureVisitTotalCents;
  }
  return booking.futureVisitTotalCents;
}

/** Booking CRM refreshes of the cleaners' field jobs lists still running in the background (see below). */
const bookingRefreshesRunning = new Set<Promise<void>>();

/** Portal refresh, and (Release 2) the operations rows of this booking's visits follow the change straight away. */
async function publishNativeBookingRefresh(bookingId?: number) {
  broadcastCleanerPortalJobsChanged();
  if (!bookingId) return;
  // Today and later days only (owner, 2026-12-11): past appointments are locked, and re-checking past days slowed every save.
  // The save answers at once (owner, 2026-12-11: no waiting on Assign team): the field jobs lists, and the usual
  // new-assignment text, follow a few seconds later in the background. Still one refresh per day at a time (no duplicates);
  // a failure is logged, as before.
  const run: Promise<void> = refreshNativeOperations({ bookingIds: [bookingId] }, "booking change", { upcomingOnly: true })
    .then(() => undefined, error => { console.error("[bookings] field jobs refresh after a booking change failed", error); })
    .finally(() => { bookingRefreshesRunning.delete(run); });
  bookingRefreshesRunning.add(run);
}

/** Tests: waits until every background field jobs refresh started by a Booking CRM save has finished. */
export async function settleBookingRefreshesForTests(): Promise<void> {
  while (bookingRefreshesRunning.size) await Promise.all(Array.from(bookingRefreshesRunning));
}

function requestKey(req: {
  headers: { [key: string]: string | string[] | undefined };
  socket?: { remoteAddress?: string | null };
}): string {
  const forwarded = req.headers["x-forwarded-for"];
  const firstForwarded = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === "string"
      ? forwarded.split(",")[0]
      : "";
  return String(
    firstForwarded || req.socket?.remoteAddress || "unknown"
  ).trim();
}

export function assertBookingPrepareRateLimit(
  key: string,
  nowMs = Date.now()
): void {
  const existing = prepareAttempts.get(key);
  if (!existing || existing.resetAt <= nowMs) {
    prepareAttempts.set(key, { count: 1, resetAt: nowMs + PREPARE_WINDOW_MS });
    return;
  }
  if (existing.count >= PREPARE_LIMIT) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Too many booking attempts. Please try again shortly.",
    });
  }
  existing.count += 1;
}

export function resetBookingPrepareRateLimitForTests(): void {
  prepareAttempts.clear();
}

function isDuplicateEntry(error: unknown): boolean {
  const candidate = error as {
    code?: string;
    errno?: number;
    message?: string;
  };
  return (
    candidate.code === "ER_DUP_ENTRY" ||
    candidate.errno === 1062 ||
    candidate.message?.includes("Duplicate entry") === true
  );
}

async function findBookingByIdempotencyKey(
  db: Awaited<ReturnType<typeof getDb>>,
  idempotencyKey: string
) {
  if (!db) return undefined;
  const rows = await db
    .select({
      id: bookings.id,
      publicBookingNumber: bookings.publicBookingNumber,
      commandHash: bookings.commandHash,
    })
    .from(bookings)
    .where(eq(bookings.idempotencyKey, idempotencyKey))
    .limit(1);
  return rows[0];
}

async function persistPreparedBooking(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  prepared: PreparedNativeBooking,
  options: {
    createAtomicPaymentProfile?: boolean;
    paymentMethod?: "card" | "cashapp" | "invoice";
    funnelSource?: "book-page" | "customer-booking-link" | "internal";
    bookingSource?: PreparedNativeBooking["source"] | "customer-booking-link";
    bookedByAgentId?: number;
    bookedByAgentName?: string;
    companyNotes?: string | null;
  } = {}
) {
  const result = await persistCanonicalBooking(db, prepared, {
    paymentMethod: options.paymentMethod,
    funnelSource: options.funnelSource,
    bookingSource: options.bookingSource,
    bookedByAgentId: options.bookedByAgentId,
    bookedByAgentName: options.bookedByAgentName,
    companyNotes: options.companyNotes,
    initialBookingStatus:
      options.paymentMethod === "card" ? "pending_payment" : "needs_attention",
  });
  return {
    booking: {
      id: result.bookingId,
      publicBookingNumber: result.publicBookingNumber,
      commandHash: result.commandHash,
    },
    created: result.created,
  };
}

type ActiveBookingAssignment = {
  teamId: number | null;
  teamName: string | null;
};

async function activeAssignmentsByBookingId(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  bookingIds: number[]
) {
  if (!bookingIds.length) return new Map<number, ActiveBookingAssignment>();
  const rows = await db
    .select({
      bookingId: bookingAssignments.bookingId,
      teamId: bookingAssignments.teamId,
      teamName: bookingAssignments.teamName,
    })
    .from(bookingAssignments)
    .where(
      and(
        inArray(bookingAssignments.bookingId, bookingIds),
        eq(bookingAssignments.status, "assigned")
      )
    )
    .orderBy(desc(bookingAssignments.assignedAt), desc(bookingAssignments.id));
  const assignments = new Map<number, ActiveBookingAssignment>();
  for (const row of rows) {
    if (!assignments.has(row.bookingId)) {
      assignments.set(row.bookingId, {
        teamId: row.teamId,
        teamName: row.teamName,
      });
    }
  }
  return assignments;
}

function mapAdminBooking(
  row: typeof bookings.$inferSelect,
  assignment?: ActiveBookingAssignment
) {
  const amounts = selectNativeDisplayAmounts(row);
  return {
    id: row.id,
    publicBookingNumber: row.publicBookingNumber,
    status: row.status,
    availabilityStatus: row.availabilityStatus,
    assignmentStatus: row.assignmentStatus,
    assignedTeamId: assignment?.teamId ?? null,
    assignedTeamName: assignment?.teamName ?? null,
    paymentStatus: row.paymentStatus,
    paymentMethod: row.paymentMethod,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    customerEmail: row.customerEmail,
    serviceId: row.serviceId,
    serviceName: row.serviceName,
    homeType: isPublicBookingPriceSnapshot(row.priceSnapshot)
      ? row.priceSnapshot.input.homeType
      : null,
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms,
    extras: row.extras,
    specialRequestNotes: row.specialRequestNotes,
    address: row.address,
    requestedLocalDate: row.requestedLocalDate,
    requestedLocalTime: row.requestedLocalTime,
    arrivalPreference: getPublicBookingArrivalPreference(row.priceSnapshot) ?? null,
    requestedTimeZone: row.requestedTimeZone,
    requestedStartAt: row.requestedStartAt,
    recurrence: row.recurrence,
    recurringIntentStatus: row.recurringIntentStatus,
    pricingVersion: row.pricingVersion,
    ...amounts,
    originalFirstCleaningTotalCents: row.firstCleaningTotalCents,
    originalFutureVisitTotalCents: row.futureVisitTotalCents,
    bookedByAgentId: row.bookedByAgentId,
    bookedByAgentName: row.bookedByAgentName,
    companyNotes: row.companyNotes,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    // Release 2: bookings migrated from Launch27 are still billed there (payments are migrated later).
    billedThroughLaunch27: row.source === LAUNCH27_MIGRATION_SOURCE,
    migratedFromLaunch27At: row.source === LAUNCH27_MIGRATION_SOURCE ? getLaunch27MigrationMarker(row.priceSnapshot)?.migratedAt ?? null : null,
    // Migrated hourly bookings show "Hourly · X cleaners · Y hours" instead of home details (native bookings: always null).
    migratedHomeLabel: row.source === LAUNCH27_MIGRATION_SOURCE ? migratedHomeLabel(row.priceSnapshot) : null,
    // Booked with Reclean in the Booking CRM (owner, 2026-12-16): shown as "Reclean" in the list and the booking.
    reclean: row.source === "reclean",
  };
}


/** Once billing is switched to LeadFlow (Settings → Migration, owner 2026-12-02), migrated bookings no longer show "Billed through Launch27". */
/** Each appointment's latest card payment (hold, charge, pending or failed) for the day list's payment column
 * (owner-approved 2026-12-03; the first appointment too, 2026-12-07). Reads only; if it can't be read, the column shows what it showed before. */
async function visitPaymentsForDay(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, bookingIds: number[]): Promise<Map<number, { status: string; amountCents: number }>> {
  const result = new Map<number, { status: string; amountCents: number }>();
  if (!bookingIds.length) return result;
  try {
    const anyOf = sql.join(bookingIds.map(id => sql`notes LIKE ${`${visitNotesPrefix(id)}%`}`), sql` OR `);
    const [rows] = await db.execute(sql`SELECT id, notes, status, amountCents FROM payment_authorizations WHERE (${anyOf}) ORDER BY id`) as unknown as [unknown];
    // Oldest first, so each appointment ends with its latest record. Charge above the hold (owner-approved 2026-12-31): an
    // open hold still shows when a newer full-price charge was declined, as in the appointment's payment panel.
    const rank = (status: string) => status === "authorized" || status === "pending_card" ? 2 : status === "captured" ? 1 : 0;
    for (const row of Array.isArray(rows) ? rows as Array<{ notes: string | null; status: string; amountCents: number }> : []) {
      const parsed = parseVisitNotes(row.notes);
      const shown = parsed ? result.get(parsed.jobId) : undefined;
      if (parsed && bookingIds.includes(parsed.bookingId) && (!shown || rank(String(row.status)) >= rank(shown.status)))
        result.set(parsed.jobId, { status: String(row.status), amountCents: Number(row.amountCents) });
    }
  } catch (error) {
    console.warn("[Bookings] Appointment card payments could not be read for the day list:", (error as Error)?.message);
  }
  return result;
}

async function withLaunch27Billing<T extends { billedThroughLaunch27: boolean }>(db: Parameters<typeof launch27BillingSwitch>[0], mapped: T[]): Promise<T[]> {
  if (!mapped.some(item => item.billedThroughLaunch27) || !(await launch27BillingSwitch(db)).on) return mapped;
  return mapped.map(item => item.billedThroughLaunch27 ? { ...item, billedThroughLaunch27: false } : item);
}

const updateCanonicalBookingDetailsInputSchema = z
  .object({
    bookingId: z.number().int().positive(),
    extras: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(80),
          quantity: z.number().int().min(1).max(50),
        }),
      )
      .max(50)
      .optional(),
    firstCleaningTotalCents: z.number().int().min(0).max(10_000_000).optional(),
    companyNotes: z.string().trim().max(4_000).nullable().optional(),
    requestedLocalDate: bookingRescheduleDateSchema.optional(),
    requestedLocalTime: bookingRescheduleTimeSchema.optional(),
    rescheduleMode: bookingRescheduleModeSchema.optional(),
    recurrence: z.enum(NATIVE_BOOKING_RECURRENCES).optional(),
    // Switching a recurring booking to one-time (owner, 2026-12-07): the upcoming appointment staff chose to keep.
    keepJobId: z.number().int().positive().optional(),
  })
  .refine(
    (value) =>
      value.extras !== undefined ||
      value.firstCleaningTotalCents !== undefined ||
      value.companyNotes !== undefined ||
      value.requestedLocalDate !== undefined ||
      value.requestedLocalTime !== undefined ||
      value.recurrence !== undefined,
    "Choose booking details to update.",
  );

type CanonicalBookingDetailsInput = z.infer<
  typeof updateCanonicalBookingDetailsInputSchema
>;
type BookingTransaction = Parameters<
  Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]
>[0];

/** Staff routers only: caller retains authorization and owns the transaction. */
export async function updateCanonicalBookingDetails(
  tx: BookingTransaction,
  input: CanonicalBookingDetailsInput,
) {
  const rows = await tx
    .select()
    .from(bookings)
    .where(eq(bookings.id, input.bookingId))
    .limit(1)
    .for("update");
  const booking = rows[0];
  if (!booking)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Booking not found.",
    });

  const existingExtrasById = new Map(
    booking.extras.map((extra) => [extra.id, extra]),
  );
  const seenExtras = new Set<string>();
  const extras = (
    input.extras ??
    booking.extras.map((extra) => ({
      id: extra.id,
      quantity: extra.quantity,
    }))
  )
    .map((selection) => {
      if (seenExtras.has(selection.id))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Each extra can only be selected once.",
        });
      seenExtras.add(selection.id);
      const catalogExtra = PUBLIC_BOOKING_PRICED_EXTRAS[selection.id];
      const existingExtra = existingExtrasById.get(selection.id);
      if (!catalogExtra && !existingExtra)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Unsupported booking extra.",
        });
      const unitPriceCents = catalogExtra
        ? catalogExtra.unitPrice * 100
        : existingExtra!.unitPriceCents;
      return {
        id: selection.id,
        label: catalogExtra?.label ?? existingExtra!.label,
        quantity: selection.quantity,
        unitPriceCents,
        totalCents: unitPriceCents * selection.quantity,
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));

  const firstCleaningTotalCents =
    input.firstCleaningTotalCents ?? booking.firstCleaningTotalCents;
  const companyNotes =
    input.companyNotes === undefined
      ? booking.companyNotes
      : input.companyNotes?.trim() || null;
  const requestedLocalDate =
    input.requestedLocalDate ?? booking.requestedLocalDate;
  const requestedLocalTime =
    input.requestedLocalTime ?? booking.requestedLocalTime;
  const scheduleChanged =
    requestedLocalDate !== booking.requestedLocalDate ||
    requestedLocalTime !== booking.requestedLocalTime;
  const recurrence =
    input.recurrence ??
    (booking.recurrence as (typeof NATIVE_BOOKING_RECURRENCES)[number]);
  const futureVisitTotalCents = scheduleChanged && recurrence === booking.recurrence
    ? booking.futureVisitTotalCents
    : nativeBookingFutureVisitTotalCents(booking, recurrence);
  const extrasChanged = extras.length !== booking.extras.length || extras.some(extra => {
    const existing = existingExtrasById.get(extra.id);
    return !existing || existing.quantity !== extra.quantity;
  });
  const hasCommercialChanges = firstCleaningTotalCents !== booking.firstCleaningTotalCents ||
    companyNotes !== booking.companyNotes || recurrence !== booking.recurrence || extrasChanged;
  // Extras have one way in (owner, 2026-12-07): a recurring booking's extras change on the appointment staff open (its own
  // scope choice and price difference), never through the booking. Only a booking without appointments yet saves them here.
  if (extrasChanged && booking.recurrence !== "one-time") {
    const [appointment] = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id)).limit(1);
    if (appointment) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose the appointment to change: open it from its day, then change its extras." });
  }
  let selectedJobId: number | null = null;
  let commercialFutureJobIds: number[] = [];
  if (
    scheduleChanged &&
    (isRecurringBookingFrequency(booking.recurrence) ||
      isRecurringBookingFrequency(recurrence)) &&
    input.rescheduleMode === undefined
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Choose whether to reschedule this visit or this and subsequent visits.",
    });
  }
  const rescheduleMode = input.rescheduleMode ?? "visit";
  let requestedStartAt = booking.requestedStartAt;
  if (scheduleChanged) {
    try {
      requestedStartAt = businessLocalDateTimeToUtcMs(
        requestedLocalDate,
        requestedLocalTime,
        booking.requestedTimeZone,
      );
    } catch (error) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          error instanceof Error ? error.message : "Invalid booking schedule.",
      });
    }
    const originalOperationalRows = hasCommercialChanges ? await tx
      .select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate })
      .from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id)) : [];
    commercialFutureJobIds = originalOperationalRows
      .filter(row => row.jobDate > booking.requestedLocalDate).map(row => row.id);
    // Exact old occurrence selection, collision preflight and recurrence
    // continuation belong to the shared operational service, in this transaction.
    const rescheduled = await rescheduleOperationalBooking(tx, {
      bookingId: booking.id,
      previousLocalDate: booking.requestedLocalDate,
      previousLocalTime: booking.requestedLocalTime,
      requestedLocalDate,
      requestedLocalTime,
      requestedTimeZone: booking.requestedTimeZone,
      mode: rescheduleMode,
      allowMissingOperationalJob: true,
    });
    selectedJobId = rescheduled.selectedJobId;
    if (hasCommercialChanges && rescheduled.continuationCreated) {
      const originalIds = new Set(originalOperationalRows.map(row => row.id));
      const afterRows = await tx.select({ id: leadflowJobs.id })
        .from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id));
      commercialFutureJobIds.push(...afterRows.filter(row => !originalIds.has(row.id)).map(row => row.id));
    }
  }
  const now = new Date();
  // Switching to one-time (owner, 2026-12-07): the appointment staff chose stays as it is (its date, time and price) and
  // becomes the booking's date; the other upcoming appointments are cancelled. Past and completed appointments are untouched.
  let bookingDate = requestedLocalDate, bookingTime = requestedLocalTime, bookingFirstCents = firstCleaningTotalCents;
  if (input.keepJobId !== undefined) {
    if (recurrence !== "one-time" || booking.recurrence === "one-time" || scheduleChanged)
      throw new TRPCError({ code: "BAD_REQUEST", message: "Choose the appointment to keep only when switching a recurring booking to one-time." });
    const today = getEasternBusinessDate();
    const visits = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id)).for("update");
    const kept = visits.find(visit => visit.id === input.keepJobId);
    if (!kept || !isOpenVisit(kept, today))
      throw new TRPCError({ code: "CONFLICT", message: "That appointment is no longer upcoming. Reload the booking and choose again." });
    bookingDate = kept.jobDate;
    bookingTime = operationalBookingLocalTime(kept.serviceDateTime, booking.requestedTimeZone || BOOKING_TIME_ZONE) ?? booking.requestedLocalTime;
    requestedStartAt = businessLocalDateTimeToUtcMs(bookingDate, bookingTime, booking.requestedTimeZone);
    if (input.firstCleaningTotalCents === undefined && kept.jobTotalCents !== null) bookingFirstCents = kept.jobTotalCents;
    for (const visit of visits) if (visit.id !== kept.id && isOpenVisit(visit, today))
      await tx.update(leadflowJobs).set({ bookingStatus: "cancelled", updatedAt: now }).where(eq(leadflowJobs.id, visit.id));
  }

  await tx
    .update(bookings)
    .set({
      extras,
      firstCleaningTotalCents: bookingFirstCents,
      companyNotes,
      requestedLocalDate: bookingDate,
      requestedLocalTime: bookingTime,
      requestedStartAt,
      recurrence,
      recurringIntentStatus:
        recurrence === "one-time" ? null : "intent_pending",
      futureVisitTotalCents,
      updatedAt: now,
    })
    .where(eq(bookings.id, booking.id));

  const [activeAssignment] = await tx
    .select({
      teamId: bookingAssignments.teamId,
      teamName: bookingAssignments.teamName,
    })
    .from(bookingAssignments)
    .where(
      and(
        eq(bookingAssignments.bookingId, booking.id),
        eq(bookingAssignments.status, "assigned"),
      ),
    )
    .orderBy(desc(bookingAssignments.assignedAt), desc(bookingAssignments.id))
    .limit(1);

  const [series] = await tx
    .select()
    .from(bookingSeries)
    .where(eq(bookingSeries.bookingId, booking.id))
    .limit(1)
    .for("update");
  if (recurrence !== "one-time" && futureVisitTotalCents !== null) {
    const seriesValues = {
      status: "intent_pending",
      frequency: recurrence,
      anchorLocalDate:
        scheduleChanged && rescheduleMode === "subsequent"
          ? shiftBookingDate(
              series?.anchorLocalDate ?? booking.requestedLocalDate,
              bookingDateShiftDays(
                booking.requestedLocalDate,
                requestedLocalDate,
              ),
            )
          : (series?.anchorLocalDate ?? booking.requestedLocalDate),
      anchorLocalTime:
        scheduleChanged && rescheduleMode === "subsequent"
          ? requestedLocalTime
          : (series?.anchorLocalTime ?? booking.requestedLocalTime),
      timeZone: booking.requestedTimeZone,
      firstCleaningTotalCents,
      futureVisitTotalCents,
      updatedAt: now,
    };
    if (series)
      await tx
        .update(bookingSeries)
        .set(seriesValues)
        .where(eq(bookingSeries.id, series.id));
    else
      await tx.insert(bookingSeries).values({
        bookingId: booking.id,
        ...seriesValues,
        createdAt: now,
      });
  } else if (series) {
    await tx
      .update(bookingSeries)
      .set({ status: "cancelled", updatedAt: now })
      .where(eq(bookingSeries.id, series.id));
  }

  const nextBooking = {
    ...booking,
    extras,
    firstCleaningTotalCents: bookingFirstCents,
    companyNotes,
    requestedLocalDate: bookingDate,
    requestedLocalTime: bookingTime,
    requestedStartAt,
    recurrence,
    futureVisitTotalCents,
  };
  // A frequency change keeps the next scheduled visit exactly as it is (owner, 2026-11-30): read it before the update.
  const frequencyChanged = recurrence !== booking.recurrence && recurrence !== "one-time" && booking.recurrence !== "one-time";
  const frequencyAnchor = frequencyChanged ? await nextScheduledVisit(tx as never, booking.id) : null;
  // A schedule-only save must not project its temporary visit date/frequency
  // back into the future cadence. Combined saves project commercial fields only.
  // Instructions added to single appointments are kept when the booking's details are re-copied (owner, 2026-11-30).
  // An appointment staff unassigned stays Unassigned too (owner, 2026-12-06).
  // Only the fields this save changed reach the appointments, and only those still following the booking (owner, 2026-12-07).
  const bookingTeam = activeAssignment && activeAssignment.teamId !== null && activeAssignment.teamName !== null
    ? { teamId: activeAssignment.teamId, teamName: activeAssignment.teamName } : null;
  if (!scheduleChanged || hasCommercialChanges)
    await keepingUnassignedVisits(tx, booking.id, getEasternBusinessDate(), () => keepingAppointmentInstructions(tx as never, booking.id, getEasternBusinessDate(), () => syncNativeBookingOperationalProjection(
      tx,
      nextBooking,
      bookingTeam,
      scheduleChanged ? { commercialOnly: true, selectedJobId, futureJobIds: commercialFutureJobIds } : undefined,
      { booking, assignment: bookingTeam },
    )));
  // A new frequency on a recurring booking: its not-yet-happened future visits move to the new schedule (only while
  // recurring visits are switched on; otherwise unchanged, as before). Owner, 2026-11-30.
  if (frequencyChanged) await replaceFutureVisitsForNewFrequency(tx as never, booking.id, frequencyAnchor);

  return {
    bookingId: booking.id,
    extras,
    firstCleaningTotalCents: bookingFirstCents,
    futureVisitTotalCents,
    companyNotes,
    requestedLocalDate: bookingDate,
    requestedLocalTime: bookingTime,
    recurrence,
  };
}

const notesActor = (ctx: { agent: { agentId: number; agentName: string } }) => ({ id: String(ctx.agent.agentId), name: ctx.agent.agentName });
/** The signed-in staff member (from the server session), for the booking activity history. */
const staffActor = (ctx: { agent: { agentId: number; agentName: string } }): ChangeActor => ({ type: "staff", id: String(ctx.agent.agentId), name: ctx.agent.agentName });
async function cancelCall<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof CancelReinstateError) throw new TRPCError({ code: error.code, message: error.message });
    throw error;
  }
}
async function notesCall<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof BookingNotesError) throw new TRPCError({ code: error.code, message: error.message });
    throw error;
  }
}
/** After instructions change: the Day Board's operations rows and the cleaner portal refresh at once. */
async function notesChanged(bookingId: number) {
  try { await publishNativeBookingRefresh(bookingId); } catch (error) { console.warn("[bookings] notes refresh failed", error); }
}

export const bookingsRouter = router({
  internalExact: internalExactBookingRouter,
  todayStats: bookingsAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) return { bookedCount: 0, bookedRevenue: 0, bookingDetails: [] };
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: BOOKING_TIME_ZONE }).format(new Date());
    const tomorrowDate = new Date(`${today}T00:00:00.000Z`);
    tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
    const tomorrow = tomorrowDate.toISOString().slice(0, 10);
    const startOfToday = new Date(
      businessLocalDateTimeToUtcMs(today, "00:00", BOOKING_TIME_ZONE)
    );
    const startOfTomorrow = new Date(
      businessLocalDateTimeToUtcMs(tomorrow, "00:00", BOOKING_TIME_ZONE)
    );
    const bookingDetails = await getUnifiedBookingDetails(db, startOfToday, startOfTomorrow);
      return {
        bookedCount: bookingDetails.length,
        bookedRevenue: bookingDetails.reduce((sum, row) => sum + Math.round(Number(row.totalCents ?? 0) / 100), 0),
        bookingDetails: bookingDetails.map(({ customerName, bookedByAgentName, totalCents }) => ({ customerName, bookedByAgentName, totalCents })),
      };
  }),
  getPublicWidgetConfig: publicProcedure.query(async () => {
    const db = await getDb();
    if (!db) return DEFAULT_BOOKING_WIDGET_DRAFT;
    const rows = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, BOOKING_WIDGET_DRAFT_SETTING.key))
      .limit(1);
    return parseBookingWidgetDraft(rows[0]?.value);
  }),

  prepare: publicProcedure
    .input(prepareBookingInputSchema)
    .mutation(async ({ ctx, input }) => {
      assertBookingPrepareRateLimit(requestKey(ctx.req));
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      try {
        return await prepareNativeBooking(input, {
          nowMs: Date.now(),
          timeZone: BOOKING_TIME_ZONE,
          persist: prepared => persistPreparedBooking(db, prepared),
        });
      } catch (error) {
        if (error instanceof NativeBookingIdempotencyConflictError) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "IDEMPOTENCY_CONFLICT",
          });
        }
        if (
          error instanceof NativeBookingInputError ||
          error instanceof RangeError
        ) {
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        }
        throw error;
      }
    }),

  createInternal: bookingsAgentProcedure
    .input(internalPublicBookingInputSchema)
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      try {
        const preparedInput: PreparePublicBookingInput = {
          ...input.booking,
          idempotencyKey: input.idempotencyKey,
        };
        const built = buildPreparedCanonicalBooking(preparedInput, {
          nowMs: Date.now(),
          timeZone: BOOKING_TIME_ZONE,
        });
        if (built.type === "price_changed") {
          throw new NativeBookingInputError(
            `The booking price changed. Current total is $${(built.totalCents / 100).toFixed(2)}.`
          );
        }
        const persisted = await persistPreparedBooking(db, built.prepared, {
          createAtomicPaymentProfile: true,
          paymentMethod: input.paymentMethod,
          funnelSource: "internal",
          bookingSource: "popup",
          bookedByAgentId: ctx.agent.agentId,
          bookedByAgentName: ctx.agent.agentName,
          companyNotes: input.companyNotes,
        });
        const additionalServices = await applyInternalAdditionalServices(
          db,
          persisted.booking.id,
          input.additionalServices
        );
        placeOnScheduleWhenBooked(persisted.booking.id); // owner, 2026-12-01: booked = on the schedule
        void sendBookingCompletionNotifications(persisted.booking.id).catch(error =>
          console.error("[BookingsRouter] Booking notifications failed:", error)
        );
        await publishNativeBookingRefresh(persisted.booking.id);
        return {
          bookingId: persisted.booking.id,
          publicBookingNumber: persisted.booking.publicBookingNumber,
          created: persisted.created,
          paymentMethod: input.paymentMethod,
          totalCents:
            additionalServices?.totalCents ??
            built.prepared.firstCleaningTotalCents,
        };
      } catch (error) {
        if (error instanceof NativeBookingIdempotencyConflictError)
          throw new TRPCError({
            code: "CONFLICT",
            message: "IDEMPOTENCY_CONFLICT",
          });
        if (
          error instanceof NativeBookingInputError ||
          error instanceof RangeError
        )
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw error;
      }
    }),

  list: bookingsAgentProcedure
    .input(bookingListInputSchema.optional())
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      const conditions = [
        input?.date ? eq(bookings.requestedLocalDate, input.date) : undefined,
        input?.status ? eq(bookings.status, input.status) : undefined,
      ].filter(Boolean) as ReturnType<typeof eq>[];
      const query = db.select().from(bookings);
      const rows = conditions.length
        ? await query
            .where(and(...conditions))
            .orderBy(asc(bookings.requestedLocalTime), desc(bookings.createdAt))
            .limit(input?.limit ?? 200)
        : await query
            .orderBy(
              asc(bookings.requestedLocalDate),
              asc(bookings.requestedLocalTime),
              desc(bookings.createdAt)
            )
            .limit(input?.limit ?? 200);
      const search = input?.query?.trim().toLowerCase();
      const assignments = await activeAssignmentsByBookingId(
        db,
        rows.map(row => row.id)
      );
      return withLaunch27Billing(db, rows
        .filter(
          row =>
            !search ||
            `${row.customerName} ${row.customerPhone} ${row.customerEmail} ${row.address} ${row.publicBookingNumber}`
              .toLowerCase()
              .includes(search)
        )
        .map(row => mapAdminBooking(row, assignments.get(row.id))));
    }),

  /** Booking CRM search (owner-approved 2026-12-01, read-only): every booking on every date, LeadFlow and Launch27,
   * by name, phone in any format, email, address or booking number; at most 20 results, each with the appointment to open. */
  /** Book again (owner-approved 2026-12-01): the popup's starting values (details, kept price, team, saved card). Read-only. */
  bookAgainDraft: bookingsAgentProcedure
    // The source: a LeadFlow booking, or (owner, 2026-12-31: imports act the same) a Launch27 import with no LeadFlow booking; exactly one.
    .input(z.object({ bookingId: z.number().int().positive().optional(), launch27JobId: z.number().int().positive().optional() })
      .refine(input => (input.bookingId === undefined) !== (input.launch27JobId === undefined), { message: "Choose the booking or the Launch27 visit to book again." }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const { bookAgainDraft, bookAgainDraftFromLaunch27 } = await import("./bookAgainService");
      return input.bookingId !== undefined
        ? bookAgainDraft(db, input.bookingId, getEasternBusinessDate())
        : bookAgainDraftFromLaunch27(db, input.launch27JobId!, getEasternBusinessDate());
    }),
  /** Book again: one new booking from the confirmed popup, with the saved card attached (nothing charged), then the usual
   * booking confirmation to the customer. The same request twice creates one booking. */
  bookAgain: bookingsAgentProcedure
    .input(z.object({
      sourceBookingId: z.number().int().positive().optional(),
      sourceLaunch27JobId: z.number().int().positive().optional(),
      idempotencyKey: z.string().uuid(),
      requestedLocalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      details: z.object({
        serviceId: z.enum(["standard", "deep", "moveout"]), pricingMode: z.enum(["home", "hourly"]),
        bedrooms: z.number().int().min(0).max(7), bathrooms: z.number().int().min(1).max(7),
        homeType: z.enum(["House", "Apartment", "Townhome", "Condo"]), condition: z.number().int().min(1).max(10),
        maidCount: z.number().int().min(1).max(4), hourCount: z.number().int().min(1).max(8),
        extras: z.record(z.string().max(80), z.number().int().min(0).max(50)),
        frequency: z.enum(["one-time", "weekly", "biweekly", "monthly"]),
        arrivalPreference: bookingArrivalPreferenceSchema.nullable(),
        requestedLocalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        address: z.string().trim().min(1).max(500),
        specialRequestNotes: z.array(z.string().max(1000)).max(20),
      }).strict(),
      priceCents: z.number().int().min(1).max(1_000_000).nullable(),
      expectedTotalCents: z.number().int().min(0).max(10_000_000),
      // Reclean (owner, 2026-12-16): its price ($0 or edited), set with Edit price once the booking is made.
      reclean: z.object({ priceCents: z.number().int().min(0).max(1_000_000) }).strict().optional(),
    }).strict()
      .refine(input => (input.sourceBookingId === undefined) !== (input.sourceLaunch27JobId === undefined), { message: "Choose the booking or the Launch27 visit to book again." }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      if (input.requestedLocalDate < getEasternBusinessDate()) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose today or a later date." });
      const { bookAgain } = await import("./bookAgainService");
      let result;
      try { result = await bookAgain(db, input, { agentId: ctx.agent.agentId, agentName: ctx.agent.agentName }); }
      catch (error) {
        if (error instanceof NativeBookingInputError || error instanceof RangeError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw error;
      }
      if (result.created) {
        broadcastCleanerPortalJobsChanged();
        broadcastOpsUpdate("booking_funnel_update");
        try { await publishNativeBookingRefresh(result.bookingId); } catch (error) { console.warn("[bookings] book again refresh failed", error); }
        placeOnScheduleWhenBooked(result.bookingId); // owner, 2026-12-01: booked = on the schedule
        // Reclean (owner, 2026-12-16): no automatic booking confirmation (it would show the regular price); staff tell the customer.
        if (!input.reclean) void sendBookingCompletionNotifications(result.bookingId).catch(error => console.error("[BookAgain] Booking completion notifications failed:", error));
      }
      return result;
    }),
  search: bookingsAgentProcedure
    .input(z.object({ query: z.string().trim().min(2).max(100) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const { searchBookings } = await import("./bookingSearchService");
      return { results: await searchBookings(db, input.query, getEasternBusinessDate()) };
    }),

  /** Booking CRM (read-only): this booking's appointments, i.e. its Day Board visit records, with the booking changes
   * that touched each one. Loaded only when a booking is opened. */
  appointments: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const [booking] = await db.select({ id: bookings.id, requestedLocalDate: bookings.requestedLocalDate, requestedTimeZone: bookings.requestedTimeZone })
        .from(bookings).where(eq(bookings.id, input.bookingId)).limit(1);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
      return { today: getEasternBusinessDate(), appointments: await bookingAppointments(db, booking, getEasternBusinessDate()) };
    }),
  /** Booking CRM day list (read-only, one request per day shown): the native appointments on this date (the Day
   * Board's rows), each with its booking; and which bookings dated this day have appointment records (those are
   * listed on their appointments' actual dates instead of the booking's original date). */
  dayAppointments: bookingsAgentProcedure
    .input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), query: z.string().trim().max(200).optional() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const today = getEasternBusinessDate();
      const jobs = await nativeJobsOnDate(db, input.date);
      const ids = Array.from(new Set(jobs.map(job => job.bookingId!)));
      const bookingRows = ids.length ? await db.select().from(bookings).where(inArray(bookings.id, ids)) : [];
      const byId = new Map(bookingRows.map(row => [row.id, row]));
      const dated = await db.select({ id: bookings.id }).from(bookings).where(eq(bookings.requestedLocalDate, input.date)).limit(500);
      // One step at a time on one connection (no burst of parallel queries per request).
      const assignments = await activeAssignmentsByBookingId(db, bookingRows.map(row => row.id));
      const records = await bookingChangeRecords(db, bookingRows.map(row => row.id));
      const withAppointments = await bookingIdsWithAppointments(db, dated.map(row => row.id));
      const changes = changesByJob(records);
      const search = input.query?.trim().toLowerCase();
      const appointments = jobs.flatMap(job => {
        const row = byId.get(job.bookingId!);
        if (!row) return [];
        if (search && !`${row.customerName} ${row.customerPhone} ${row.customerEmail} ${row.address} ${row.publicBookingNumber}`.toLowerCase().includes(search)) return [];
        // A cancelled booking's appointments are marked so the day list hides them by default, as before; staff can
        // show them with the Filters option (owner, 2026-11-29).
        const bookingCancelled = ["cancelled", "canceled"].includes(row.status.toLowerCase());
        return [{ ...appointmentOf(job, row, changes.get(job.id) ?? [], today), bookingCancelled, booking: mapAdminBooking(row, assignments.get(row.id)) }];
      });
      const billed = await withLaunch27Billing(db, appointments.map(item => item.booking));
      const visitPayments = await visitPaymentsForDay(db, bookingRows.map(row => row.id));
      return { appointments: appointments.map((item, index) => ({ ...item, booking: billed[index],
        // Each appointment's own card payment, the booking's first visit included (owner, 2026-12-07).
        payment: visitPayments.get(item.jobId) ?? null })), bookingIdsWithAppointments: withAppointments };
    }),

  standardTimeCounts: bookingsAgentProcedure
    .input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      const [nativeBookings, operationalJobs] = await Promise.all([
        db
          .select({ bookingId: bookings.id, time: bookings.requestedLocalTime })
          .from(bookings)
          .where(
            and(
              eq(bookings.requestedLocalDate, input.date),
              sql`${bookings.status} NOT IN ('cancelled', 'expired')`
            )
          ),
        db
          .select({
            id: leadflowJobs.id,
            bookingId: leadflowJobs.bookingId,
            serviceDateTime: leadflowJobs.serviceDateTime,
          })
          .from(leadflowJobs)
          .where(
            and(
              eq(leadflowJobs.jobDate, input.date),
              sql`${leadflowJobs.bookingStatus} NOT IN ('cancelled', 'canceled', 'rescheduled', 'missing_from_launch27')`
            )
          ),
      ]);

      // Native bookings can also have a LeadFlow operational projection. Keep
      // one occupancy record per booking and prefer the schedule-facing job
      // timestamp when it exists. Imported jobs remain independently countable.
      const occupancy = new Map<string, string>();
      for (const row of nativeBookings) {
        occupancy.set(`booking:${row.bookingId}`, row.time);
      }
      const easternTimeFormatter = new Intl.DateTimeFormat("en-GB", {
        timeZone: BOOKING_TIME_ZONE,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
      for (const row of operationalJobs) {
        if (!row.serviceDateTime) continue;
        const parsed = new Date(row.serviceDateTime);
        if (Number.isNaN(parsed.getTime())) continue;
        const time = easternTimeFormatter.format(parsed);
        occupancy.set(
          row.bookingId === null ? `job:${row.id}` : `booking:${row.bookingId}`,
          time
        );
      }

      const counts = new Map<string, number>();
      for (const time of occupancy.values()) {
        counts.set(time, (counts.get(time) ?? 0) + 1);
      }
      return Array.from(counts, ([time, count]) => ({ time, count }));
    }),

  get: bookingsAgentProcedure
    .input(bookingGetInputSchema)
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      const rows = await db
        .select()
        .from(bookings)
        .where(eq(bookings.id, input.id))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Booking not found.",
        });
      const assignments = await activeAssignmentsByBookingId(db, [rows[0].id]);
      return (await withLaunch27Billing(db, [mapAdminBooking(rows[0], assignments.get(rows[0].id))]))[0];
    }),
  teams: bookingsAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db)
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Booking service unavailable.",
      });
    return db
      .select({ id: schedulingTeams.id, name: schedulingTeams.name })
      .from(schedulingTeams)
      .where(
        and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0))
      )
      .orderBy(asc(schedulingTeams.name));
  }),
  repairAprilPortalLink: bookingsAgentProcedure
    .input(z.object({ confirmation: z.literal("LINK_APRIL_300002_TO_41996") }).strict())
    .mutation(async ({ ctx }) => {
      if (!ctx.agent.isAdmin) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Admin approval is required for April's account repair." });
      }
      const db = await getDb();
      if (!db) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      }
      return repairAprilPortalLink(db);
    }),
  teamPortalProfile: bookingsAgentProcedure
    .input(z.object({
      source: z.enum(["booking", "leadflow"]),
      id: z.number().int().positive(),
      // The appointment the drawer shows (owner, 2026-12-12): its own team's portal, never the booking's default team.
      jobId: z.number().int().positive().optional(),
    }).strict())
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      let launch27TeamId: number | null = null;
      let teamName: string | null = null;
      let nativeTeamId: number | null = null;
      if (input.source === "booking") {
        const [booking] = await db.select({ id: bookings.id }).from(bookings)
          .where(eq(bookings.id, input.id)).limit(1);
        if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
        let assignment: { teamId: number | null; teamName: string | null } | undefined;
        if (input.jobId !== undefined) {
          const [visit] = await db.select({ bookingId: leadflowJobs.bookingId, teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName })
            .from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1);
          if (!visit || visit.bookingId !== booking.id) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment not found for this booking." });
          if (visit.teamId === null) throw new TRPCError({ code: "NOT_FOUND", message: "This appointment is unassigned." });
          assignment = visit;
        } else assignment = (await activeAssignmentsByBookingId(db, [booking.id])).get(booking.id);
        if (assignment?.teamId !== null && assignment?.teamId !== undefined) {
          const [team] = await db.select({ launch27TeamId: schedulingTeams.launch27TeamId })
            .from(schedulingTeams).where(eq(schedulingTeams.id, assignment.teamId)).limit(1);
          launch27TeamId = team?.launch27TeamId ?? null;
          teamName = assignment.teamName;
          nativeTeamId = assignment.teamId;
        }
      } else {
        const [job] = await db.select({ bookingId: leadflowJobs.bookingId, teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName })
          .from(leadflowJobs).where(eq(leadflowJobs.id, input.id)).limit(1);
        if (!job || job.bookingId !== null) throw new TRPCError({ code: "NOT_FOUND", message: "Imported booking not found." });
        launch27TeamId = job.teamId;
        teamName = job.teamName;
      }
      if (launch27TeamId === null || !Number.isInteger(launch27TeamId) || launch27TeamId <= 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "The assigned team does not have a linked portal account." });
      }
      const profiles = await db.select({ id: cleanerProfiles.id, isActive: cleanerProfiles.isActive })
        .from(cleanerProfiles).where(eq(cleanerProfiles.launch27TeamId, launch27TeamId)).limit(2);
      if (profiles.length !== 1 || profiles[0].isActive !== 1) {
        throw new TRPCError({ code: "CONFLICT", message: "The assigned team's active portal account could not be verified." });
      }
      if (nativeTeamId !== null) {
        const linkedTeams = await db.select({ id: schedulingTeams.id }).from(schedulingTeams)
          .where(eq(schedulingTeams.launch27TeamId, launch27TeamId)).limit(2);
        if (linkedTeams.length !== 1 || linkedTeams[0].id !== nativeTeamId) {
          throw new TRPCError({ code: "CONFLICT", message: "The assigned team's portal mapping could not be verified." });
        }
      }
      return { cleanerProfileId: profiles[0].id, source: input.source, id: input.id, ...(input.jobId !== undefined ? { jobId: input.jobId } : {}), teamName };
    }),
  assignTeam: bookingsAgentProcedure
    .input(
      z.object({
        bookingId: z.number().int().positive(),
        teamId: z.number().int().positive(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      const assignment = await db.transaction(async tx => {
        const bookingRows = await tx
          .select()
          .from(bookings)
          .where(eq(bookings.id, input.bookingId))
          .limit(1)
          .for("update");
        const booking = bookingRows[0];
        if (!booking)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Booking not found.",
          });
        const teamRows = await tx
          .select({ id: schedulingTeams.id, name: schedulingTeams.name })
          .from(schedulingTeams)
          .where(
            and(
              eq(schedulingTeams.id, input.teamId),
              eq(schedulingTeams.isActive, 1),
              eq(schedulingTeams.isArchived, 0)
            )
          )
          .limit(1);
        const team = teamRows[0];
        if (!team)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Active team not found.",
          });

        const now = new Date();
        await tx
          .update(bookingAssignments)
          .set({ status: "unassigned", unassignedAt: now, updatedAt: now })
          .where(
            and(
              eq(bookingAssignments.bookingId, input.bookingId),
              eq(bookingAssignments.status, "assigned")
            )
          );
        await tx.insert(bookingAssignments).values({
          bookingId: input.bookingId,
          teamId: team.id,
          teamName: team.name,
          status: "assigned",
          assignedByAgentId: ctx.agent.agentId,
          assignedAt: now,
          createdAt: now,
          updatedAt: now,
        });
        await tx
          .update(bookings)
          .set({ assignmentStatus: "assigned", updatedAt: now })
          .where(eq(bookings.id, input.bookingId));
        await keepingAppointmentInstructions(tx as never, booking.id, getEasternBusinessDate(), () => syncNativeBookingOperationalProjection(tx, booking, {
          teamId: team.id,
          teamName: team.name,
        // Every upcoming appointment gets the team, as before; nothing else (date, time, price) is reset (owner, 2026-12-07).
        }, undefined, { booking, assignment: null }));
        // Upcoming appointments that were waiting without a team (e.g. the next appointment after a cancelled first one,
        // owner 2026-11-30) and now carry this team are assigned too, so the team sees them. Nothing else changes.
        const waiting = (await tx.select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate }).from(leadflowJobs)
          .where(and(eq(leadflowJobs.bookingId, booking.id), eq(leadflowJobs.bookingStatus, "unassigned"), eq(leadflowJobs.teamId, team.id))))
          .filter(row => row.jobDate >= getEasternBusinessDate());
        // A visit the team completed in the portal is left as it is (owner, 2026-12-13).
        const completedInPortal = await portalCompletedJobIds(tx, waiting.map(row => row.id));
        for (const row of waiting.filter(row => !completedInPortal.has(row.id))) await tx.update(leadflowJobs).set({ bookingStatus: "assigned", updatedAt: new Date() })
          .where(and(eq(leadflowJobs.id, row.id), eq(leadflowJobs.bookingStatus, "unassigned")));
        return {
          bookingId: input.bookingId,
          teamId: team.id,
          teamName: team.name,
          assignmentStatus: "assigned" as const,
        };
      });
      await publishNativeBookingRefresh(input.bookingId);
      return assignment;
    }),
  // ───────────── Notes (owner-approved 2026-11-30): general instructions, one appointment's instructions, office notes ─────────────
  // Each saved on its own (never with prices or extras), recorded with the staff member and time. Office notes are staff only.
  notes: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      return notesCall(() => bookingNotes(db, input.bookingId, getEasternBusinessDate()));
    }),
  /** Booking activity history (owner, 2026-11-30): staff only, read-only. */
  activity: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const { bookingActivity } = await import("./bookingActivityService");
      const result = await bookingActivity(db, input.bookingId);
      if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
      return result;
    }),
  saveGeneralInstructions: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), text: z.string().max(GENERAL_INSTRUCTIONS_MAX), expectedText: z.string().max(GENERAL_INSTRUCTIONS_MAX).nullable(), append: z.boolean().optional() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const result = await notesCall(() => db.transaction(tx => saveGeneralInstructions(tx, { ...input, actor: notesActor(ctx), today: getEasternBusinessDate() })));
      if (result.changed) await notesChanged(input.bookingId);
      return result;
    }),
  addAppointmentInstructions: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), jobId: z.number().int().positive(), text: z.string().min(1).max(APPOINTMENT_INSTRUCTIONS_MAX) }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const result = await notesCall(() => db.transaction(tx => addAppointmentInstructions(tx, { ...input, actor: notesActor(ctx), today: getEasternBusinessDate() })));
      await notesChanged(input.bookingId);
      return result;
    }),
  addOfficeNote: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), text: z.string().min(1).max(OFFICE_NOTE_MAX) }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      // Staff only: nothing to refresh for cleaners or customers.
      return notesCall(() => db.transaction(tx => addOfficeNote(tx, { ...input, actor: notesActor(ctx) })));
    }),
  /** Edit or delete one note (owner, 2026-12-12): `text` is the new text, null deletes. General notes use saveGeneralInstructions. */
  changeNote: bookingsAgentProcedure
    .input(z.discriminatedUnion("type", [
      z.object({ type: z.literal("appointment"), bookingId: z.number().int().positive(), jobId: z.number().int().positive(), source: z.enum(["staff", "ai"]), at: z.number().finite(),
        expectedText: z.string().max(APPOINTMENT_INSTRUCTIONS_MAX * 4), text: z.string().max(APPOINTMENT_INSTRUCTIONS_MAX).nullable() }).strict(),
      z.object({ type: z.literal("staff"), bookingId: z.number().int().positive(), at: z.number().finite(),
        expectedText: z.string().max(OFFICE_NOTE_MAX), text: z.string().max(OFFICE_NOTE_MAX).nullable() }).strict(),
      z.object({ type: z.literal("customer"), bookingId: z.number().int().positive(), expectedText: z.string().min(1).max(1_000) }).strict(),
      z.object({ type: z.literal("launch27"), bookingId: z.number().int().positive(), expectedText: z.string().min(1).max(70_000),
        text: z.string().max(GENERAL_INSTRUCTIONS_MAX).nullable() }).strict(),
    ]))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const actor = notesActor(ctx), today = getEasternBusinessDate();
      const result = await notesCall(() => db.transaction<{ changed: boolean; at: number }>(tx =>
        input.type === "appointment" ? changeAppointmentInstructions(tx, { ...input, actor, today })
          : input.type === "staff" ? changeOfficeNote(tx, { ...input, actor })
          : input.type === "customer" ? deleteCustomerNote(tx, { ...input, actor, today })
          : changeLaunch27Note(tx, { ...input, actor })));
      // Staff notes are private: nothing for cleaners to refresh. Every other change reaches the cleaner portal at once.
      if (result.changed && input.type !== "staff") await notesChanged(input.bookingId);
      return { changed: result.changed, at: result.at };
    }),
  updateAdditionalServices: bookingsAgentProcedure
    .input(
      z.object({
        bookingId: z.number().int().positive(),
        additionalServices: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(80),
              quantity: z.number().int().min(1).max(50),
            })
          )
          .max(20),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      try {
        const before = await snapshotBooking(db, input.bookingId);
        const result = (
          (await applyInternalAdditionalServices(
            db,
            input.bookingId,
            input.additionalServices
          )) ?? { totalCents: 0, extras: [] }
        );
        await recordBookingChangeSafely(db, { bookingId: input.bookingId, source: "booking_crm_extras", actor: staffActor(ctx), scope: "booking", jobId: null,
          before, after: await snapshotBooking(db, input.bookingId) });
        return result;
      } catch (error) {
        if (error instanceof NativeBookingInputError)
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw error;
      }
    }),

  updateDetails: bookingsAgentProcedure
    .input(updateCanonicalBookingDetailsInputSchema)
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      const updatedBooking = await db.transaction(async tx => {
        const before = await snapshotBooking(tx, input.bookingId);
        const result = await updateCanonicalBookingDetails(tx, input);
        // Activity history (owner, 2026-11-30): what changed, by the signed-in staff member, in the same transaction.
        const scheduleChange = input.requestedLocalDate !== undefined || input.requestedLocalTime !== undefined;
        const canonical = before ? Array.from(before.visits.entries()).find(([, visit]) => visit.date === before.booking.requestedLocalDate)?.[0] ?? null : null;
        await recordBookingChangeSafely(tx, { bookingId: input.bookingId, source: "booking_crm", actor: staffActor(ctx),
          scope: scheduleChange ? (input.rescheduleMode === "subsequent" ? "schedule" : "visit") : input.recurrence !== undefined ? "schedule" : "booking",
          jobId: canonical, before, after: await snapshotBooking(tx, input.bookingId) });
        return result;
      });
      await publishNativeBookingRefresh(input.bookingId);
      return updatedBooking;
    }),
  /** "Edit details" (owner, 2026-12-16): customer name, address and email on the booking and its upcoming open appointments.
   * Past and completed appointments keep theirs. Recorded in the activity history; nothing is sent to anyone. */
  updateCustomerDetails: bookingsAgentProcedure
    .input(updateBookingCustomerDetailsInputSchema)
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      try {
        const saved = await db.transaction(async tx => {
          const before = await snapshotBooking(tx, input.bookingId);
          const result = await updateBookingCustomerDetails(tx, input, getEasternBusinessDate());
          if (result.changed) await recordBookingChangeSafely(tx, { bookingId: input.bookingId, source: "booking_crm", actor: staffActor(ctx),
            scope: "booking", jobId: null, before, after: await snapshotBooking(tx, input.bookingId) });
          return result;
        });
        if (saved.changed) await publishNativeBookingRefresh(input.bookingId);
        return saved;
      } catch (error) {
        if (error instanceof BookingCustomerDetailsError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw error;
      }
    }),
  /** Extras on one appointment, or this and future appointments (owner, 2026-12-07). Recorded in the activity history. */
  updateAppointmentExtras: bookingsAgentProcedure
    .input(updateAppointmentExtrasInputSchema)
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const saved = await db.transaction(async tx => {
        const before = await snapshotBooking(tx, input.bookingId);
        const result = await updateAppointmentExtras(tx as never, input, { id: String(ctx.agent.agentId), name: ctx.agent.agentName }, getEasternBusinessDate());
        await recordBookingChangeSafely(tx, { bookingId: input.bookingId, source: "booking_crm_extras", actor: staffActor(ctx),
          scope: input.scope === "future" ? "schedule" : "visit", jobId: input.jobId, before, after: await snapshotBooking(tx, input.bookingId) });
        return result;
      });
      await publishNativeBookingRefresh(input.bookingId);
      return saved;
    }),
  updateManualAmount: bookingsAgentProcedure
    .input(updateNativeBookingManualAmountInputSchema)
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      // A visit the team completed in the portal is locked (owner, 2026-12-13): refused when chosen, left as is otherwise.
      const updated = await db.transaction(async tx => updateNativeBookingManualAmount(tx, input, {
        id: String(ctx.agent.agentId),
        name: ctx.agent.agentName,
      }, { portalCompletedJobIds: await portalCompletedJobIds(tx, (await tx.select({ id: leadflowJobs.id }).from(leadflowJobs)
        .where(eq(leadflowJobs.bookingId, input.bookingId))).map(row => row.id)) }));
      await publishNativeBookingRefresh(input.bookingId);
      return updated;
    }),
  cancel: bookingsAgentProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      const rows = await db
        .select({ id: bookings.id })
        .from(bookings)
        .where(eq(bookings.id, input.id))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Booking not found.",
        });
      const before = await snapshotBooking(db, input.id);
      const cancelled = await cancelCanonicalBooking(db, input.id);
      if (!cancelled)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Booking not found.",
        });
      await recordBookingChangeSafely(db, { bookingId: input.id, source: "booking_crm_cancel", actor: staffActor(ctx), scope: "booking", jobId: null,
        before, after: await snapshotBooking(db, input.id) });
      await publishNativeBookingRefresh(input.id);
      return cancelled;
    }),
  /** Take the team off ONE upcoming appointment (owner-approved 2026-12-06). Nothing is sent; other appointments unchanged. */
  unassignAppointment: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), jobId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const result = await db.transaction(async tx => {
        const before = await snapshotBooking(tx, input.bookingId);
        const outcome = await unassignVisit(tx, { bookingId: input.bookingId, jobId: input.jobId, today: getEasternBusinessDate() })
          .catch(error => { if (error instanceof VisitUnassignError) throw new TRPCError({ code: error.code, message: error.message }); throw error; });
        if (outcome.changed) await recordBookingChangeSafely(tx, { bookingId: input.bookingId, source: "booking_crm", actor: staffActor(ctx), scope: "visit",
          jobId: input.jobId, before, after: await snapshotBooking(tx, input.bookingId) });
        return outcome;
      });
      await publishNativeBookingRefresh(input.bookingId); // team app and operations rows follow straight away
      return result;
    }),
  /** Skip ONE visit of a recurring booking; the schedule continues (owner-approved 2026-11-30). */
  skipAppointment: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), jobId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const result = await skipNativeVisit(db, { bookingId: input.bookingId, jobId: input.jobId, actorAgentId: ctx.agent.agentId });
      // Who skipped it and when (owner, 2026-11-30): recorded for the Cancelled tab and the booking's history. Record only.
      try {
        const { recordStaffSkip } = await import("./bookingCancelReinstateService");
        await recordStaffSkip(db, { bookingId: input.bookingId, jobId: input.jobId, actor: notesActor(ctx), result });
      } catch (error) { console.warn("[bookings] skip record failed", error); }
      await publishNativeBookingRefresh(input.bookingId);
      return result;
    }),
  // ───────────── Cancel with confirmation, Cancelled tab, reinstate (owner-approved 2026-11-30) ─────────────
  // Staff only. Nothing is charged, refunded, released or pre-authorized; payments needing attention are only flagged.
  cancellationPreview: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), jobId: z.number().int().positive().nullable() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      return cancelCall(() => cancellationPreview(db, { ...input, today: getEasternBusinessDate() }));
    }),
  cancelByStaff: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), jobId: z.number().int().positive().nullable(), scope: z.enum(["visit", "future"]), reason: z.string().max(500).nullable() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const result = await cancelCall(() => db.transaction(tx => cancelByStaff(tx, { ...input, actor: notesActor(ctx), today: getEasternBusinessDate() })));
      await publishNativeBookingRefresh(input.bookingId);
      return result;
    }),
  reinstatePreview: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), jobId: z.number().int().positive().nullable() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      return cancelCall(() => reinstatePreview(db, { ...input, today: getEasternBusinessDate() }));
    }),
  reinstate: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), mode: z.enum(["appointment", "schedule"]), jobIds: z.array(z.number().int().positive()).max(400),
      date: bookingRescheduleDateSchema, time: bookingRescheduleTimeSchema, teamId: z.number().int().positive().nullable(), reason: z.string().max(500).nullable() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      let team: { id: number; name: string } | null = null;
      if (input.teamId !== null) {
        const [row] = await db.select({ id: schedulingTeams.id, name: schedulingTeams.name }).from(schedulingTeams).where(eq(schedulingTeams.id, input.teamId)).limit(1);
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found." });
        team = row;
      }
      const result = await cancelCall(() => db.transaction(tx => reinstateByStaff(tx, { ...input, team, actor: notesActor(ctx), today: getEasternBusinessDate() })));
      await publishNativeBookingRefresh(input.bookingId);
      return result;
    }),
  cancelledList: bookingsAgentProcedure
    .input(z.object({ from: bookingRescheduleDateSchema.optional() }).optional())
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      const today = getEasternBusinessDate();
      const from = input?.from ?? new Date(Date.parse(`${today}T12:00:00Z`) - 60 * 86_400_000).toISOString().slice(0, 10);
      return { today, from, items: await cancelledItems(db, { from }) };
    }),
  staffRequests: bookingsAgentProcedure
    .input(z.object({ limit: z.number().int().min(1).max(200).default(200) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      return db
        .select()
        .from(customerPortalServiceRequests)
        .orderBy(desc(customerPortalServiceRequests.createdAt))
        .limit(input.limit);
    }),
  updateStaffRequestSchedule: bookingsAgentProcedure
    .input(z.object({
      id: z.number().int().positive(),
      requestedLocalDate: bookingRescheduleDateSchema,
      requestedLocalTime: bookingRescheduleTimeSchema,
      rescheduleMode: bookingRescheduleModeSchema.optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
      // Service requests have no canonical booking/series link. Never infer one
      // from customer identity or manufacture subsequent operational visits.
      const result = await db.update(customerPortalServiceRequests).set({
        requestedLocalDate: input.requestedLocalDate,
        requestedLocalTime: input.requestedLocalTime,
        updatedAt: new Date(),
      }).where(eq(customerPortalServiceRequests.id, input.id));
      const affected = Number((result as { affectedRows?: number }).affectedRows ??
        (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows ?? 0);
      if (affected !== 1) throw new TRPCError({ code: "NOT_FOUND", message: "Service request not found." });
      broadcastOpsUpdate("booking_funnel_update");
      return { id: input.id, requestedLocalDate: input.requestedLocalDate, requestedLocalTime: input.requestedLocalTime };
    }),
  cancelStaffRequest: bookingsAgentProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      const rows = await db
        .select({ id: customerPortalServiceRequests.id })
        .from(customerPortalServiceRequests)
        .where(eq(customerPortalServiceRequests.id, input.id))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Service request not found.",
        });
      await db
        .update(customerPortalServiceRequests)
        .set({ status: "cancelled", updatedAt: new Date() })
        .where(eq(customerPortalServiceRequests.id, input.id));
      return { id: input.id, status: "cancelled" as const };
    }),
  staffMagicLink: bookingsAgentProcedure
    .input(
      z.object({
        customerName: z.string().trim().min(1).max(250),
        customerPhone: z.string().trim().min(1).max(40),
        customerEmail: z.string().trim().max(320).nullable().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Booking service unavailable.",
        });
      const url = await getOrCreateCustomerPortalMagicLink(db, input);
      return { url };
    }),
});
