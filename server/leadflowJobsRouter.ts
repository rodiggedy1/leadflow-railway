import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { activityLog, bookingAssignments, cleanerPortalJobPhotos, cleanerPortalJobProgress, cleanerPortalJobSignoffs, cleanerProfiles, conversationSessions, jobGeoCache, leadflowBookingMessages, leadflowJobPayrollAdjustments, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { agentPageProcedure, agentProcedure, bookingsAgentProcedure, opsChatProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { sharedRead } from "./commandChatInboxShared";
import { importLaunch27JobsForDate, importNextThirtyDaysOfLaunch27Jobs, LEADFLOW_JOB_ORIGIN_LAUNCH27, refreshImportedLaunch27JobDetails } from "./leadflowJobsService";
import { broadcastCleanerPortalJobsChanged } from "./cleanerPortalUpdates";
import { refreshNativeOperations } from "./nativeOperationsRefresh";
import { leadflowCallMatrixRouter } from "./leadflowCallMatrixRouter";
import { teamLeaderboardEvidenceRouter } from "./teamLeaderboardEvidenceRouter";
import { teamLeaderboardPublicationRouter } from "./teamLeaderboardPublicationRouter";
import { sendSms } from "./openphone";
import { calculateEffectivePayroll } from "./payrollCalculator";
import { loadPayPercentHistory, payPercentOn } from "./payPercentHistory";
import { refusePortalCompleted } from "./completedVisitLock";
import { summarizeDashboardServices, summarizeDashboardSources } from "./dashboardAnalyticsPresentation";
import { bookingRescheduleDateSchema, bookingRescheduleModeSchema, bookingRescheduleTimeSchema } from "../shared/bookingReschedule";
import { operationalBookingLocalTime, rescheduleOperationalBooking } from "./bookingRescheduleService";
import { withLaunch27StaffNotes } from "./leadflowLaunch27VisitNotes";
import { isPastVisitDate, PAST_VISIT_MESSAGE } from "./pastVisitLock";
import { cleanerPortalJobOwnership, findCleanerPortalTeam } from "./cleanerPortalOwnership";
import { portalJobState, removePortalPhoto, reopenPortalJob } from "./portalJobCorrectionService";

const listInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  query: z.string().trim().max(255).optional(),
});

const updateInput = z.object({
  jobId: z.number().int().positive(),
  jobDate: bookingRescheduleDateSchema.optional(),
  jobTime: bookingRescheduleTimeSchema.optional(),
  rescheduleMode: bookingRescheduleModeSchema.optional(),
  frequency: z.enum(["One time", "Weekly", "Bi-weekly", "Tri-weekly", "Four-weekly", "Monthly"]).optional(),
  // Where staff moved the appointment, for its activity history (owner, 2026-12-07: Booking CRM moves one appointment too).
  source: z.enum(["day_board", "booking_crm"]).optional(),
}).refine((value) => value.jobDate !== undefined || value.jobTime !== undefined || value.frequency !== undefined, "Choose a date, time, or frequency to update.");
const bookingPhotoReferenceInput = z.object({
  bookingKey: z.string().regex(/^(leadflow|booking|funnel|portal):\d+$/, "Invalid booking reference."),
});

function parseBookingPhotoReference(bookingKey: string) {
  const [source, idValue] = bookingKey.split(":");
  const sourceId = Number.parseInt(idValue, 10);
  if (!source || !Number.isSafeInteger(sourceId) || sourceId < 1) throw new Error("Invalid booking reference.");
  return { source, sourceId };
}

async function resolveOperationalJobId(
  db: Db,
  source: string,
  sourceId: number,
  serviceDate?: string,
) {
  if (source === "leadflow") return sourceId;
  if (source !== "booking") return null;
  const rows = await db
    .select({ id: leadflowJobs.id })
    .from(leadflowJobs)
    .where(and(
      eq(leadflowJobs.bookingId, sourceId),
      serviceDate ? eq(leadflowJobs.jobDate, serviceDate) : undefined,
      ne(leadflowJobs.bookingStatus, "cancelled"),
      ne(leadflowJobs.bookingStatus, "rescheduled"),
      ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
    ))
    .orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.id))
    .limit(1);
  return rows[0]?.id ?? null;
}

const dayBoardInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const dayBoardJobIdsInput = z.object({
  leadflowJobIds: z.array(z.number().int().positive()).max(500),
  since: z.number().int().positive().optional(),
});

const dayBoardMessageInput = z.object({
  leadflowJobId: z.number().int().positive(),
  body: z.string().trim().min(1).max(1_600),
});
const smsPhoneInput = z.object({ phone: z.string().trim().min(7).max(30) });
const smsPhonesInput = z.object({ phones: z.array(z.string()).max(100) });
const dayBoardProcedure = agentPageProcedure("field-management");

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

const PAYROLL_INACTIVE_BOOKING_STATUSES = new Set(["cancelled", "rescheduled", "missing_from_launch27"]);
/**
 * Native visits dated on or after this day (the first Sunday of the pay week the rule was approved in, 2026-11-30) are
 * paid to the team on the visit itself, not the booking's default team. Earlier visits keep the previous rule, so past
 * pay weeks are never recalculated.
 */
export const PER_VISIT_TEAM_PAYROLL_FROM = "2026-11-29";
const payrollBookingInput = z.object({
  jobId: z.number().int().positive(),
  source: z.enum(["booking", "leadflow"]).default("leadflow"),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

function payrollPercent(payPercent: string | null): number {
  const parsed = Number.parseFloat(payPercent ?? "0");
  if (!Number.isFinite(parsed)) return 0;
  return parsed > 0 && parsed <= 1 ? parsed * 100 : parsed;
}

async function bookingPayrollPayoutSummary(
  db: Db,
  source: "booking" | "leadflow",
  recordId: number,
  serviceDate?: string,
) {
  if (source === "booking" && serviceDate === undefined) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Native booking payout requires the selected service date.",
    });
  }
  const operationalJobId = await resolveOperationalJobId(db, source, recordId, serviceDate);
  if (operationalJobId === null) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Active booking payroll record not found." });
  }
  const rows = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, operationalJobId)).limit(1);
  const job = rows[0];
  if (!job || PAYROLL_INACTIVE_BOOKING_STATUSES.has(job.bookingStatus.toLowerCase())) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Active booking payroll record not found." });
  }
  if (job.teamId == null) {
    return {
      leadflowJobId: job.id,
      assignedTeamName: job.teamName,
      canAdjust: false,
      unavailableReason: "This booking does not have an assigned cleaner team.",
      basePayCents: null,
      adjustmentCents: 0,
      finalPayCents: null,
      adjustments: [],
    };
  }

  if (job.bookingId !== null && job.jobDate >= PER_VISIT_TEAM_PAYROLL_FROM) {
    // From PER_VISIT_TEAM_PAYROLL_FROM the visit's own team is paid (owner, 2026-11-30); a visit marked unassigned earns no pay.
    if (job.bookingStatus.trim().toLowerCase() === "unassigned") {
      return {
        leadflowJobId: job.id,
        assignedTeamName: job.teamName,
        canAdjust: false,
        unavailableReason: "This appointment is unassigned.",
        basePayCents: null,
        adjustmentCents: 0,
        finalPayCents: null,
        adjustments: [],
      };
    }
  } else if (job.bookingId !== null) {
    const activeAssignments = await db
      .select({ id: bookingAssignments.id })
      .from(bookingAssignments)
      .where(and(
        eq(bookingAssignments.bookingId, job.bookingId),
        eq(bookingAssignments.teamId, job.teamId),
        eq(bookingAssignments.status, "assigned"),
      ))
      .limit(1);
    if (activeAssignments.length === 0) {
      return {
        leadflowJobId: job.id,
        assignedTeamName: job.teamName,
        canAdjust: false,
        unavailableReason: "This native booking no longer has an active assignment to the stored team.",
        basePayCents: null,
        adjustmentCents: 0,
        finalPayCents: null,
        adjustments: [],
      };
    }
  }

  const payrollTeamRows = job.bookingId === null
    ? [{ launch27TeamId: job.teamId }]
    : await db.select({ launch27TeamId: schedulingTeams.launch27TeamId })
        .from(schedulingTeams)
        .where(eq(schedulingTeams.id, job.teamId))
        .limit(1);
  const payrollTeamId = payrollTeamRows[0]?.launch27TeamId ?? null;
  if (payrollTeamId === null) {
    return {
      leadflowJobId: job.id,
      assignedTeamName: job.teamName,
      canAdjust: false,
      unavailableReason: "The booking-assigned team does not have a payroll profile.",
      basePayCents: null,
      adjustmentCents: 0,
      finalPayCents: null,
      adjustments: [],
    };
  }

  const cleaners = await db.select({ id: cleanerProfiles.id, payPercent: cleanerProfiles.payPercent })
    .from(cleanerProfiles)
    .where(eq(cleanerProfiles.launch27TeamId, payrollTeamId))
    .limit(1);
  const cleaner = cleaners[0];
  if (!cleaner) {
    return {
      leadflowJobId: job.id,
      assignedTeamName: job.teamName,
      canAdjust: false,
      unavailableReason: "The booking-assigned team does not have a Cleaner Portal payout profile.",
      basePayCents: null,
      adjustmentCents: 0,
      finalPayCents: null,
      adjustments: [],
    };
  }

  const adjustments = await db.select({
    id: leadflowJobPayrollAdjustments.id,
    amountCents: leadflowJobPayrollAdjustments.amountCents,
    reason: leadflowJobPayrollAdjustments.reason,
    createdByAgentName: leadflowJobPayrollAdjustments.createdByAgentName,
    createdAt: leadflowJobPayrollAdjustments.createdAt,
  })
    .from(leadflowJobPayrollAdjustments)
    .where(eq(leadflowJobPayrollAdjustments.leadflowJobId, job.id))
    .orderBy(desc(leadflowJobPayrollAdjustments.createdAt), desc(leadflowJobPayrollAdjustments.id));
  const adjustmentCents = adjustments.reduce((sum, adjustment) => sum + adjustment.amountCents, 0);
  const basePayCents = Math.round(calculateEffectivePayroll({
    jobDate: job.jobDate,
    jobRevenue: job.jobTotalCents / 100,
    // The % that applied on the job's date (owner, 2026-12-13).
    payPercent: payrollPercent(payPercentOn(await loadPayPercentHistory(db), cleaner.id, cleaner.payPercent, job.jobDate)),
  }).finalPay * 100);

  return {
    leadflowJobId: job.id,
    assignedTeamName: job.teamName,
    canAdjust: true,
    unavailableReason: null,
    basePayCents,
    adjustmentCents,
    finalPayCents: basePayCents + adjustmentCents,
    adjustments,
  };
}

function payrollWeekEnd(weekStart: string) {
  const end = new Date(`${weekStart}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  return end.toISOString().slice(0, 10);
}

function payrollServiceTime(value: string | null) {
  if (!value) return "";
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "America/New_York",
    });
  }
  return value;
}

function payrollServiceLabel(job: typeof leadflowJobs.$inferSelect) {
  return [
    job.serviceName,
    job.bedrooms === null ? null : job.bedrooms === 0 ? "Studio" : `${job.bedrooms} bed`,
    job.bathrooms === null ? null : `${job.bathrooms} bath`,
  ].filter(Boolean).join(" • ");
}

/**
 * Read-only payroll projection for the dark Payroll Summary. It deliberately
 * follows the same LeadFlow job, team-profile, and adjustment-ledger inputs as
 * the Cleaner Portal; no legacy payroll source is consulted.
 */
export async function leadflowPayrollProjection(db: Db, weekStart: string, requestedTeamId?: number) {
  const weekEnd = payrollWeekEnd(weekStart);
  const activeBookingFilter = and(
    gte(leadflowJobs.jobDate, weekStart),
    lte(leadflowJobs.jobDate, weekEnd),
    ne(leadflowJobs.bookingStatus, "cancelled"),
    ne(leadflowJobs.bookingStatus, "rescheduled"),
    ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
  );
  // Imported jobs store a Launch27 team ID; native jobs store scheduling_teams.id.
  // Native visits before PER_VISIT_TEAM_PAYROLL_FROM: unchanged rule (an active booking assignment to the stored team).
  // From then on (owner, 2026-11-30): each visit is paid to the team on the visit; a visit marked unassigned earns no pay.
  const assignmentFilter = or(
    isNull(leadflowJobs.bookingId),
    and(sql`${leadflowJobs.jobDate} < ${PER_VISIT_TEAM_PAYROLL_FROM}`, sql`EXISTS (
      SELECT 1 FROM ${bookingAssignments} AS active_assignment
      WHERE active_assignment.bookingId = ${leadflowJobs.bookingId}
        AND active_assignment.teamId = ${leadflowJobs.teamId}
        AND active_assignment.status = 'assigned'
    )`),
    and(gte(leadflowJobs.jobDate, PER_VISIT_TEAM_PAYROLL_FROM), isNotNull(leadflowJobs.teamId),
      sql`LOWER(TRIM(${leadflowJobs.bookingStatus})) <> 'unassigned'`),
  );
  const whereClause = and(
    activeBookingFilter,
    assignmentFilter,
    requestedTeamId === undefined ? undefined : eq(cleanerProfiles.launch27TeamId, requestedTeamId),
  );

  const rows = await db.select({
    job: leadflowJobs,
    cleanerProfileId: cleanerProfiles.id,
    payrollTeamId: cleanerProfiles.launch27TeamId,
    payPercent: cleanerProfiles.payPercent,
  }).from(leadflowJobs)
    .leftJoin(schedulingTeams, and(
      isNotNull(leadflowJobs.bookingId), eq(schedulingTeams.id, leadflowJobs.teamId),
    ))
    .leftJoin(cleanerProfiles, or(
      and(isNull(leadflowJobs.bookingId), eq(cleanerProfiles.launch27TeamId, leadflowJobs.teamId)),
      and(isNotNull(leadflowJobs.bookingId), eq(cleanerProfiles.launch27TeamId, schedulingTeams.launch27TeamId)),
    ))
    .where(whereClause)
    .orderBy(asc(leadflowJobs.jobDate), asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id));

  const jobIds = rows.map((row) => row.job.id);
  const adjustments = jobIds.length
    ? await db.select({
      leadflowJobId: leadflowJobPayrollAdjustments.leadflowJobId,
      amountCents: leadflowJobPayrollAdjustments.amountCents,
    }).from(leadflowJobPayrollAdjustments)
      .where(inArray(leadflowJobPayrollAdjustments.leadflowJobId, jobIds))
    : [];
  const adjustmentCentsByJob = new Map<number, number>();
  for (const adjustment of adjustments) {
    adjustmentCentsByJob.set(
      adjustment.leadflowJobId,
      (adjustmentCentsByJob.get(adjustment.leadflowJobId) ?? 0) + adjustment.amountCents,
    );
  }

  const payableRows = rows.filter((row) => row.job.teamId !== null && row.cleanerProfileId !== null && row.payrollTeamId !== null);
  const payHistory = payableRows.length ? await loadPayPercentHistory(db) : new Map();
  const jobs = payableRows.map((row) => {
    const adjustmentCents = adjustmentCentsByJob.get(row.job.id) ?? 0;
    const payroll = calculateEffectivePayroll({
      jobDate: row.job.jobDate,
      jobRevenue: row.job.jobTotalCents / 100,
      // The % that applied on the job's date: a later pay % change never reaches back (owner, 2026-12-13).
      payPercent: payrollPercent(payPercentOn(payHistory, row.cleanerProfileId, row.payPercent, row.job.jobDate)),
      manualAdjustment: adjustmentCents / 100,
    });
    return {
      id: row.job.id,
      // Canonical Portal/Launch27 team identity groups imported and native visits together.
      teamId: row.payrollTeamId!,
      teamName: row.job.teamName?.trim() || `Team ${row.job.teamId}`,
      jobDate: row.job.jobDate,
      time: payrollServiceTime(row.job.serviceDateTime),
      customer: row.job.customerName || "Customer",
      address: row.job.jobAddress ?? "",
      service: payrollServiceLabel(row.job),
      status: row.job.bookingStatus,
      payrollMode: payroll.payrollMode,
      jobRevenue: payroll.jobRevenue,
      operationalCost: payroll.operationalCost,
      netJobAmount: payroll.netJobAmount,
      payoutPct: payroll.payPercent,
      basePay: payroll.basePay,
      manualAdj: payroll.manualAdjustment,
      finalPay: payroll.finalPay,
    };
  });

  return { jobs, weekStart, weekEnd };
}

const DAY_BOARD_STATUS_LABELS: Record<string, string> = {
  on_the_way: "On the Way",
  arrived: "Arrived",
  in_progress: "In Progress",
  completed: "Completed",
};

function dayBoardStatus(bookingStatus: string, progressStatus: string | null) {
  return progressStatus ?? (bookingStatus === "completed" ? "completed" : "assigned");
}

function easternBusinessDate() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

function normalizedPhone(phone: string) {
  return phone.replace(/[^\d]/g, "").slice(-10);
}

function normalizeAddress(address: string): string {
  return address.toLowerCase().replace(/[.,#-]/g, "").replace(/\s+/g, " ").trim();
}

function easternOffsetMs(utcDate: Date): number {
  const et = utcDate.toLocaleString("en-US", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hour12: false,
  });
  const [datePart, timePart] = et.split(", ");
  const [month, day, year] = datePart.split("/");
  return new Date(`${year}-${month}-${day}T${timePart}Z`).getTime() - utcDate.getTime();
}

function easternDayBounds(date: string) {
  const startUtc = new Date(`${date}T00:00:00.000Z`);
  const endUtc = new Date(`${date}T23:59:59.999Z`);
  return {
    start: new Date(startUtc.getTime() - easternOffsetMs(startUtc)),
    end: new Date(endUtc.getTime() - easternOffsetMs(endUtc)),
  };
}

function dateBefore(date: string, days: number) {
  const result = new Date(`${date}T12:00:00`);
  result.setDate(result.getDate() - days);
  return result.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

export const leadflowJobsRouter = router({
  callMatrix: leadflowCallMatrixRouter,
  teamEvidence: teamLeaderboardEvidenceRouter,
  leaderboard: teamLeaderboardPublicationRouter,

  /**
   * Read-only Operations Dashboard projection. The page needs live daily
   * scheduling, field-progress, lead, activity, and review signals, so this
   * procedure returns only those existing LeadFlow-owned records. It makes no
   * booking, team, lead, message, notification, or assignment mutations.
   */
  dashboardOverview: agentProcedure.input(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  // Database cost (owner, 2026-12-28): one shared copy per date for every open board and tab (the numbers do not depend on
  // who asks; the access check above still runs for each request). Fresh for at most 15 seconds, rebuilt at once after any
  // new text, call, board signal or staff change.
  })).query(({ input }) => sharedRead("board", `leadflowJobs.dashboardOverview:${input.date}`, async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");

    const { start, end } = easternDayBounds(input.date);
    const trendStart = dateBefore(input.date, 29);
    const trendStartBound = easternDayBounds(trendStart).start;
    const previousTrendStart = dateBefore(input.date, 59);
    const previousTrendEndDate = dateBefore(input.date, 30);
    const previousTrendStartBound = easternDayBounds(previousTrendStart).start;
    const previousTrendEnd = new Date(trendStartBound.getTime() - 1);
    const nonLeadSourceFilter = sql`(${conversationSessions.leadSource} IS NULL OR ${conversationSessions.leadSource} NOT IN ('cs-inbound','cs-inbound-cleaner','cs_initiated','hiring_interview','review'))`;
    const [todayRows, trendRows, previousTrendRows, activityRows, sourceRows, previousSourceRows, newLeadRows, activeSessions] = await Promise.all([
      db.select({
        id: leadflowJobs.id,
        customerName: leadflowJobs.customerName,
        jobAddress: leadflowJobs.jobAddress,
        serviceName: leadflowJobs.serviceName,
        serviceDateTime: leadflowJobs.serviceDateTime,
        bookingStatus: leadflowJobs.bookingStatus,
        teamName: leadflowJobs.teamName,
        jobTotalCents: leadflowJobs.jobTotalCents,
        customerRating: leadflowJobs.customerRating,
        progressStatus: cleanerPortalJobProgress.jobStatus,
      }).from(leadflowJobs)
        .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
        .where(and(eq(leadflowJobs.jobDate, input.date), ne(leadflowJobs.bookingStatus, "missing_from_launch27")))
        .orderBy(asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id)),
      db.select({ jobDate: leadflowJobs.jobDate, jobTotalCents: leadflowJobs.jobTotalCents, serviceName: leadflowJobs.serviceName })
        .from(leadflowJobs)
        .where(and(
          gte(leadflowJobs.jobDate, trendStart),
          lte(leadflowJobs.jobDate, input.date),
          ne(leadflowJobs.bookingStatus, "cancelled"),
          ne(leadflowJobs.bookingStatus, "rescheduled"),
          ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
        )),
      db.select({ jobTotalCents: leadflowJobs.jobTotalCents })
        .from(leadflowJobs)
        .where(and(
          gte(leadflowJobs.jobDate, previousTrendStart),
          lte(leadflowJobs.jobDate, previousTrendEndDate),
          ne(leadflowJobs.bookingStatus, "cancelled"),
          ne(leadflowJobs.bookingStatus, "rescheduled"),
          ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
        )),
      db.select({
        id: activityLog.id,
        eventType: activityLog.eventType,
        title: activityLog.title,
        body: activityLog.body,
        createdAt: activityLog.createdAt,
        readAt: activityLog.readAt,
      }).from(activityLog).orderBy(desc(activityLog.createdAt)).limit(5),
      db.select({
        leadSource: conversationSessions.leadSource,
        utmSource: conversationSessions.utmSource,
        gclid: conversationSessions.gclid,
        count: sql<number>`count(*)`,
      })
        .from(conversationSessions)
        .where(and(gte(conversationSessions.createdAt, trendStartBound), lte(conversationSessions.createdAt, end), nonLeadSourceFilter))
        .groupBy(conversationSessions.leadSource, conversationSessions.utmSource, conversationSessions.gclid),
      db.select({
        leadSource: conversationSessions.leadSource,
        utmSource: conversationSessions.utmSource,
        gclid: conversationSessions.gclid,
        count: sql<number>`count(*)`,
      })
        .from(conversationSessions)
        .where(and(gte(conversationSessions.createdAt, previousTrendStartBound), lte(conversationSessions.createdAt, previousTrendEnd), nonLeadSourceFilter))
        .groupBy(conversationSessions.leadSource, conversationSessions.utmSource, conversationSessions.gclid),
      db.select({ count: sql<number>`count(*)` })
        .from(conversationSessions)
        .where(and(gte(conversationSessions.createdAt, start), lte(conversationSessions.createdAt, end), nonLeadSourceFilter)),
      db.select({
        messageHistory: conversationSessions.messageHistory,
        respondedAt: conversationSessions.respondedAt,
      }).from(conversationSessions)
        .where(and(
          sql`${conversationSessions.stage} NOT IN ('BOOKED','COMPLETED','CLOSED','LOST','COLD')`,
          nonLeadSourceFilter,
        ))
        .limit(500),
    ]);

    const addressKeys = todayRows.map(row => row.jobAddress ? normalizeAddress(row.jobAddress) : null)
      .filter((value): value is string => Boolean(value));
    const geoRows = addressKeys.length
      ? await db.select({ addressKey: jobGeoCache.addressKey, lat: jobGeoCache.lat, lng: jobGeoCache.lng })
        .from(jobGeoCache).where(inArray(jobGeoCache.addressKey, addressKeys))
      : [];
    const geoByAddress = new Map(geoRows.map(row => [row.addressKey, row]));
    const activeJobs = todayRows.filter(row => row.bookingStatus !== "cancelled" && row.bookingStatus !== "rescheduled").map(row => {
      const jobStatus = row.progressStatus ?? (row.bookingStatus === "completed" ? "completed" : "assigned");
      const geo = row.jobAddress ? geoByAddress.get(normalizeAddress(row.jobAddress)) : null;
      return {
        id: row.id,
        customerName: row.customerName || "Customer",
        address: row.jobAddress,
        serviceName: row.serviceName,
        serviceDateTime: row.serviceDateTime,
        bookingStatus: row.bookingStatus,
        jobStatus,
        teamName: row.teamName,
        jobTotalCents: row.jobTotalCents ?? 0,
        customerRating: row.customerRating,
        latitude: geo?.lat ?? null,
        longitude: geo?.lng ?? null,
      };
    });

    let unrespondedLeads = 0;
    const now = Date.now();
    for (const session of activeSessions) {
      try {
        const history: Array<{ role: string; ts?: number }> = JSON.parse(session.messageHistory ?? "[]");
        const last = history.at(-1);
        if (!last || (last.role !== "user" && last.role !== "customer")) continue;
        if (session.respondedAt && last.ts && last.ts <= session.respondedAt) continue;
        if (last.ts && now - last.ts > 60 * 60 * 1000) unrespondedLeads += 1;
      } catch {
        // Invalid historical message JSON is excluded rather than guessed.
      }
    }

    const trendDates = Array.from({ length: 30 }, (_, index) => dateBefore(input.date, 29 - index));
    const trendCents = new Map<string, number>();
    for (const row of trendRows) trendCents.set(row.jobDate, (trendCents.get(row.jobDate) ?? 0) + (row.jobTotalCents ?? 0));
    const completedJobs = activeJobs.filter(job => job.jobStatus === "completed").length;
    const reviewQueue = activeJobs.filter(job => job.jobStatus === "completed" && job.customerRating === null).length;
    const activeTeamNames = new Set(activeJobs
      .filter(job => ["on_the_way", "arrived", "in_progress", "running_late", "wrapping_up"].includes(job.jobStatus))
      .map(job => job.teamName?.trim())
      .filter((name): name is string => Boolean(name)));
    const routeExceptions = activeJobs.filter(job => ["running_late", "issue_at_property", "no_show"].includes(job.jobStatus)).length;

    return {
      date: input.date,
      jobs: activeJobs,
      metrics: {
        jobsToday: activeJobs.length,
        completedJobs,
        remainingJobs: activeJobs.length - completedJobs,
        scheduledValueCents: activeJobs.reduce((total, job) => total + job.jobTotalCents, 0),
        activeTeams: activeTeamNames.size,
        routeExceptions,
        reviewQueue,
        newLeads: Number(newLeadRows[0]?.count ?? 0),
        unrespondedLeads,
      },
      activities: activityRows,
      sources: summarizeDashboardSources(
        sourceRows.map(row => ({ ...row, count: Number(row.count) })),
        previousSourceRows.map(row => ({ ...row, count: Number(row.count) })),
      ),
      revenueTrend: trendDates.map(date => ({ date, totalCents: trendCents.get(date) ?? 0 })),
      previousRevenueTotalCents: previousTrendRows.reduce((sum, row) => sum + (row.jobTotalCents ?? 0), 0),
      serviceMix: summarizeDashboardServices(trendRows.map(row => ({ serviceName: row.serviceName, count: 1 }))),
    };
  })),

  /**
   * Read-only Day Board projection of LeadFlow-owned jobs and explicit Cleaner
   * Portal progress. No status is inferred from time; every non-neutral state
   * is either persisted portal progress or the imported booking completion.
   */
  dayBoard: dayBoardProcedure.input(dayBoardInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");

    const jobs = await db.select({
      id: leadflowJobs.id,
      customerName: leadflowJobs.customerName,
      customerPhone: leadflowJobs.customerPhone,
      jobAddress: leadflowJobs.jobAddress,
      serviceDateTime: leadflowJobs.serviceDateTime,
      serviceName: leadflowJobs.serviceName,
      bedrooms: leadflowJobs.bedrooms,
      bathrooms: leadflowJobs.bathrooms,
      bookingStatus: leadflowJobs.bookingStatus,
      teamName: leadflowJobs.teamName,
      updatedAt: leadflowJobs.updatedAt,
      progressStatus: cleanerPortalJobProgress.jobStatus,
      etaTimestamp: cleanerPortalJobProgress.etaTimestamp,
      etaTimeStr: cleanerPortalJobProgress.etaTimeStr,
      progressCreatedAt: cleanerPortalJobProgress.createdAt,
      progressUpdatedAt: cleanerPortalJobProgress.updatedAt,
    }).from(leadflowJobs)
      .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
      .where(and(
        eq(leadflowJobs.jobDate, input.date),
        ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
      ))
      .orderBy(asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id));

    if (!jobs.length) return [];

    const jobIds = jobs.map(job => job.id);
    const messages = await db.select({
      id: leadflowBookingMessages.id,
      leadflowJobId: leadflowBookingMessages.leadflowJobId,
      senderRole: leadflowBookingMessages.senderRole,
      body: leadflowBookingMessages.body,
      notificationStatus: leadflowBookingMessages.notificationStatus,
      notificationError: leadflowBookingMessages.notificationError,
      createdAt: leadflowBookingMessages.createdAt,
    }).from(leadflowBookingMessages)
      .where(inArray(leadflowBookingMessages.leadflowJobId, jobIds))
      .orderBy(asc(leadflowBookingMessages.createdAt), asc(leadflowBookingMessages.id));

    const messagesByJob = new Map<number, typeof messages>();
    for (const message of messages) {
      messagesByJob.set(message.leadflowJobId, [...(messagesByJob.get(message.leadflowJobId) ?? []), message]);
    }

    return jobs.map(job => {
      const jobMessages = messagesByJob.get(job.id) ?? [];
      const status = dayBoardStatus(job.bookingStatus, job.progressStatus);
      const timeline = [
        ...(job.progressStatus && job.progressUpdatedAt ? [{
          id: `progress-${job.id}`,
          type: "status_change" as const,
          status: "status_change" as const,
          timestamp: job.progressUpdatedAt,
          label: DAY_BOARD_STATUS_LABELS[status] ?? status,
          detail: job.etaTimeStr ? `ETA ${job.etaTimeStr}` : undefined,
          success: true,
          step: status,
        }] : []),
        ...jobMessages.map(message => ({
          id: `message-${message.id}`,
          type: (message.senderRole === "customer" ? "sms_client" : "sms_cleaner") as "sms_client" | "sms_cleaner",
          status: (message.notificationStatus === "failed" ? "failed" : "sent") as "failed" | "sent",
          timestamp: message.createdAt,
          label: message.senderRole === "customer" ? "Customer Message" : message.senderRole === "cleaner" ? "Cleaner Message" : "Office Message",
          detail: message.body,
          recipient: message.senderRole,
          success: message.notificationStatus !== "failed",
          errorDetail: message.notificationError ?? undefined,
          step: "booking_message",
        })),
      ].sort((first, second) => first.timestamp.getTime() - second.timestamp.getTime());

      const messageCount = jobMessages.length;
      const deliveredCount = jobMessages.filter(message => message.notificationStatus !== "failed").length;
      return {
        id: job.id,
        cleanerName: null,
        teamName: job.teamName,
        customerName: job.customerName,
        customerPhone: job.customerPhone,
        cleanerPhone: null,
        jobAddress: job.jobAddress,
        serviceDateTime: job.serviceDateTime,
        serviceType: job.serviceName,
        bedrooms: job.bedrooms,
        bathrooms: job.bathrooms,
        jobStatus: status,
        delayMinutes: null,
        issueNote: null,
        etaTimestamp: job.etaTimestamp,
        updatedAt: job.progressUpdatedAt ?? job.updatedAt,
        stepsFired: messageCount,
        stepsSuccess: deliveredCount,
        totalSteps: messageCount,
        timeline,
        bookingStatus: job.bookingStatus,
      };
    });
  }),

  /**
   * "Today's jobs" card under Maya's reply (owner, 2026-12-26; server/todaysJobsCard.ts): today's jobs and where each team
   * is from the team-app taps. Read-only, with the Day Board's own permission.
   */
  todaysJobsCard: dayBoardProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { readTodaysJobs } = await import("./todaysJobsCard");
    return readTodaysJobs(db, Date.now());
  }),

  dayBoardMessages: dayBoardProcedure.input(z.object({ leadflowJobId: z.number().int().positive() })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    return db.select({
      id: leadflowBookingMessages.id,
      senderRole: leadflowBookingMessages.senderRole,
      body: leadflowBookingMessages.body,
      notificationStatus: leadflowBookingMessages.notificationStatus,
      notificationError: leadflowBookingMessages.notificationError,
      createdAt: leadflowBookingMessages.createdAt,
    }).from(leadflowBookingMessages)
      .where(eq(leadflowBookingMessages.leadflowJobId, input.leadflowJobId))
      .orderBy(asc(leadflowBookingMessages.createdAt), asc(leadflowBookingMessages.id));
  }),

  dayBoardUnreadReplies: dayBoardProcedure.input(dayBoardJobIdsInput).query(async ({ input }) => {
    if (!input.leadflowJobIds.length) return [];
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const since = new Date(input.since ?? Date.now() - 24 * 60 * 60 * 1000);
    const rows = await db.select({
      leadflowJobId: leadflowBookingMessages.leadflowJobId,
      createdAt: leadflowBookingMessages.createdAt,
    }).from(leadflowBookingMessages)
      .where(and(
        inArray(leadflowBookingMessages.leadflowJobId, input.leadflowJobIds),
        eq(leadflowBookingMessages.senderRole, "customer"),
        gte(leadflowBookingMessages.createdAt, since),
      ))
      .orderBy(desc(leadflowBookingMessages.createdAt));

    const latestByJob = new Map<number, number>();
    for (const row of rows) {
      const latest = row.createdAt.getTime();
      if (!latestByJob.has(row.leadflowJobId)) latestByJob.set(row.leadflowJobId, latest);
    }
    return Array.from(latestByJob.entries()).map(([leadflowJobId, latestReplyAt]) => ({ leadflowJobId, latestReplyAt }));
  }),

  sendDayBoardMessage: dayBoardProcedure.input(dayBoardMessageInput).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const jobs = await db.select({
      id: leadflowJobs.id,
      customerPhone: leadflowJobs.customerPhone,
    }).from(leadflowJobs).where(and(
      eq(leadflowJobs.id, input.leadflowJobId),
      ne(leadflowJobs.bookingStatus, "cancelled"),
      ne(leadflowJobs.bookingStatus, "rescheduled"),
      ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
    )).limit(1);
    const job = jobs[0];
    if (!job) throw new Error("Booking not found.");
    if (!job.customerPhone) throw new Error("This booking has no customer phone number.");

    const now = new Date();
    const inserted = await db.insert(leadflowBookingMessages).values({
      leadflowJobId: job.id,
      senderRole: "office",
      body: input.body,
      notificationStatus: "pending",
      createdAt: now,
    });
    const messageId = Number(inserted[0].insertId);
    const result = await sendSms({ to: job.customerPhone, content: input.body });
    await db.update(leadflowBookingMessages).set(result.success
      ? { notificationStatus: "sent", notificationMessageId: result.messageId ?? null, notificationError: null, notificationSentAt: new Date() }
      : { notificationStatus: "failed", notificationError: result.error ?? "SMS send failed" },
    ).where(eq(leadflowBookingMessages.id, messageId));

    if (!result.success) throw new Error(result.error ?? "SMS send failed");
    return { success: true, id: messageId };
  }),

  /**
   * Read-only customer context for the SMS workspace. Every booking field is
   * sourced from LeadFlow-owned jobs and explicit portal progress.
   */
  smsCustomerContext: opsChatProcedure.input(smsPhoneInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const phone = normalizedPhone(input.phone);
    if (phone.length !== 10) return null;

    const rows = await db.select({
      id: leadflowJobs.id,
      jobDate: leadflowJobs.jobDate,
      customerName: leadflowJobs.customerName,
      customerPhone: leadflowJobs.customerPhone,
      jobAddress: leadflowJobs.jobAddress,
      serviceDateTime: leadflowJobs.serviceDateTime,
      serviceName: leadflowJobs.serviceName,
      bookingStatus: leadflowJobs.bookingStatus,
      teamName: leadflowJobs.teamName,
      frequency: leadflowJobs.frequency,
      bedrooms: leadflowJobs.bedrooms,
      bathrooms: leadflowJobs.bathrooms,
      jobTotalCents: leadflowJobs.jobTotalCents,
      launch27BookingId: leadflowJobs.launch27BookingId,
      progressStatus: cleanerPortalJobProgress.jobStatus,
    }).from(leadflowJobs)
      .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
      .where(and(
        sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phone}`,
        ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
      ))
      .orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.serviceDateTime), desc(leadflowJobs.id))
      .limit(50);

    const today = easternBusinessDate();
    const todayRow = rows.find(row => row.jobDate === today) ?? null;
    const recentJobs = rows.slice(0, 6).map(row => ({
      date: row.jobDate,
      address: row.jobAddress,
      serviceType: row.serviceName,
      status: row.progressStatus ?? row.bookingStatus ?? "scheduled",
      price: row.jobTotalCents ? Math.round(row.jobTotalCents / 100) : null,
      source: "leadflow" as const,
      bookingId: row.launch27BookingId ? String(row.launch27BookingId) : null,
    }));
    const averagePrice = rows.length
      ? Math.round(rows.reduce((total, row) => total + (row.jobTotalCents ?? 0), 0) / rows.length / 100)
      : null;

    return {
      name: rows[0]?.customerName ?? null,
      phone: `+1${phone}`,
      address: rows[0]?.jobAddress ?? null,
      frequency: rows[0]?.frequency ?? null,
      totalBookings: rows.length,
      firstBookingDate: rows.length ? rows[rows.length - 1].jobDate : null,
      lastBookingDate: rows[0]?.jobDate ?? null,
      avgPrice: averagePrice,
      todayJob: todayRow ? {
        id: todayRow.id,
        customerName: todayRow.customerName,
        jobAddress: todayRow.jobAddress,
        serviceDateTime: todayRow.serviceDateTime,
        jobDate: todayRow.jobDate,
        serviceType: todayRow.serviceName,
        jobStatus: todayRow.progressStatus,
        bookingStatus: todayRow.bookingStatus,
        issueNote: null,
        delayMinutes: null,
        teamName: todayRow.teamName,
        bookingId: todayRow.launch27BookingId,
        bedrooms: todayRow.bedrooms,
        bathrooms: todayRow.bathrooms,
      } : null,
      recentJobs,
    };
  }),

  /** Read-only owned-job schedule for the selected SMS team conversation. */
  smsTeamTodayJobs: opsChatProcedure.input(z.object({ cleanerProfileId: z.number().int().positive() })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const profiles = await db.select({ launch27TeamId: cleanerProfiles.launch27TeamId })
      .from(cleanerProfiles)
      .where(and(eq(cleanerProfiles.id, input.cleanerProfileId), eq(cleanerProfiles.isActive, 1)))
      .limit(1);
    const teamId = profiles[0]?.launch27TeamId;
    if (!teamId) return [];

    const jobs = await db.select({
      id: leadflowJobs.id,
      jobDate: leadflowJobs.jobDate,
      serviceDateTime: leadflowJobs.serviceDateTime,
      customerName: leadflowJobs.customerName,
      jobAddress: leadflowJobs.jobAddress,
      serviceType: leadflowJobs.serviceName,
      bookingStatus: leadflowJobs.bookingStatus,
      bedrooms: leadflowJobs.bedrooms,
      bathrooms: leadflowJobs.bathrooms,
      customerNotes: leadflowJobs.customerNotes,
      customerPhone: leadflowJobs.customerPhone,
      bookingId: leadflowJobs.launch27BookingId,
      jobStatus: cleanerPortalJobProgress.jobStatus,
    }).from(leadflowJobs)
      .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
      .where(and(
        eq(leadflowJobs.teamId, teamId),
        eq(leadflowJobs.jobDate, easternBusinessDate()),
        ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
      ))
      .orderBy(asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id));

    return jobs.map(job => ({
      ...job,
      staffNotes: null,
      adminNotes: null,
      checklistItems: null,
      issueNote: null,
      delayMinutes: null,
    }));
  }),

  /** Read-only name resolution for SMS cards from profiles and LeadFlow-owned jobs. */
  smsResolveNames: opsChatProcedure.input(smsPhonesInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const phones = Array.from(new Set(input.phones.map(normalizedPhone).filter(phone => phone.length === 10)));
    if (!phones.length) return {} as Record<string, string>;

    const result: Record<string, string> = {};
    const profiles = await db.select({ phone: cleanerProfiles.phone, name: cleanerProfiles.name })
      .from(cleanerProfiles)
      .where(inArray(sql`RIGHT(REGEXP_REPLACE(${cleanerProfiles.phone}, '[^0-9]', ''), 10)`, phones));
    for (const profile of profiles) {
      const phone = normalizedPhone(profile.phone ?? "");
      if (phone && profile.name) result[phone] = profile.name;
    }

    const jobRows = await db.select({ customerPhone: leadflowJobs.customerPhone, customerName: leadflowJobs.customerName })
      .from(leadflowJobs)
      .where(and(
        inArray(sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10)`, phones),
        ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
      ))
      .orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.serviceDateTime), desc(leadflowJobs.id));
    for (const job of jobRows) {
      const phone = normalizedPhone(job.customerPhone ?? "");
      if (phone && job.customerName && !result[phone]) result[phone] = job.customerName;
    }
    return result;
  }),

  customerProfile: opsChatProcedure.input(z.object({ phone: z.string().trim().min(7).max(30) })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const phone = input.phone.replace(/[^\d]/g, "").slice(-10);
    if (phone.length !== 10) return { name: null, email: null, upcoming: null, history: [], payment: null };

    const rows = await db.select({
      id: leadflowJobs.id,
      jobDate: leadflowJobs.jobDate,
      customerName: leadflowJobs.customerName,
      customerEmail: leadflowJobs.customerEmail,
      serviceName: leadflowJobs.serviceName,
      serviceDateTime: leadflowJobs.serviceDateTime,
      jobAddress: leadflowJobs.jobAddress,
      bookingStatus: leadflowJobs.bookingStatus,
      teamName: leadflowJobs.teamName,
      jobStatus: cleanerPortalJobProgress.jobStatus,
      etaTimestamp: cleanerPortalJobProgress.etaTimestamp,
      jobTotalCents: leadflowJobs.jobTotalCents,
      frequency: leadflowJobs.frequency,
      bedrooms: leadflowJobs.bedrooms,
      bathrooms: leadflowJobs.bathrooms,
      customerNotes: leadflowJobs.customerNotes,
      hasStripeCard: leadflowJobs.hasStripeCard,
      paymentBrand: leadflowJobs.paymentBrand,
      paymentLast4: leadflowJobs.paymentLast4,
    }).from(leadflowJobs)
      .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
      .where(sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phone}`)
      .orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.id))
      .limit(50);

    const history = rows.map((row) => ({
      id: row.id,
      date: row.jobDate,
      serviceName: row.serviceName,
      serviceDateTime: row.serviceDateTime,
      address: row.jobAddress,
      status: row.bookingStatus,
      teamName: row.teamName,
      jobStatus: row.jobStatus,
      etaTimestamp: row.etaTimestamp,
      priceCents: row.jobTotalCents,
      frequency: row.frequency,
      bedrooms: row.bedrooms,
      bathrooms: row.bathrooms,
      notes: row.customerNotes,
      paymentBrand: row.paymentBrand,
      paymentLast4: row.paymentLast4,
      hasStripeCard: Boolean(row.hasStripeCard),
    }));
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const upcoming = history.filter((record) => record.date >= today && !/cancelled/i.test(record.status)).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
    const payment = history.find((record) => record.hasStripeCard || record.paymentBrand || record.paymentLast4) ?? null;

    return {
      name: rows[0]?.customerName ?? null,
      email: rows.find((row) => row.customerEmail)?.customerEmail ?? null,
      upcoming,
      history,
      payment: payment ? { hasStripeCard: payment.hasStripeCard, brand: payment.paymentBrand, last4: payment.paymentLast4 } : null,
    };
  }),

  teamIdentityByPhone: opsChatProcedure.input(smsPhoneInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const phone = normalizedPhone(input.phone);
    if (phone.length !== 10) return null;

    const rows = await db.select({
      id: cleanerProfiles.id,
      name: cleanerProfiles.name,
      launch27TeamId: cleanerProfiles.launch27TeamId,
    }).from(cleanerProfiles)
      .where(and(
        eq(cleanerProfiles.isActive, 1),
        sql`RIGHT(REGEXP_REPLACE(${cleanerProfiles.phone}, '[^0-9]', ''), 10) = ${phone}`,
      ))
      .limit(1);

    return rows[0] ?? null;
  }),

  // A team's own appointments for one day, for the "Today's schedule" card on the team's text conversation in Command Chat
  // (owner, 2026-12-12): the same rule as the team's portal — each appointment's own team; an Unassigned appointment is
  // nobody's, never the booking's default team. Cancelled, rescheduled and removed jobs are left out, as on the Schedule.
  // Reads only.
  teamDayRoute: opsChatProcedure.input(z.object({
    cleanerProfileId: z.number().int().positive(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const team = await findCleanerPortalTeam(db, input.cleanerProfileId);
    if (!team || team.schedulingTeamId === null) return null;
    const [schedulingTeam] = await db.select({ name: schedulingTeams.name }).from(schedulingTeams)
      .where(eq(schedulingTeams.id, team.schedulingTeamId)).limit(1);
    const jobs = await db.select({
      id: leadflowJobs.id,
      serviceDateTime: leadflowJobs.serviceDateTime,
      customerName: leadflowJobs.customerName,
      jobStatus: cleanerPortalJobProgress.jobStatus,
      etaTimestamp: cleanerPortalJobProgress.etaTimestamp,
    }).from(leadflowJobs)
      .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
      .where(and(
        eq(leadflowJobs.jobDate, input.date),
        sql`${leadflowJobs.bookingStatus} NOT IN ('cancelled', 'rescheduled', 'missing_from_launch27')`,
        cleanerPortalJobOwnership(team),
      ))
      .orderBy(asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id));
    return { teamName: schedulingTeam?.name ?? null, jobs };
  }),

  customerConversationSession: opsChatProcedure.input(z.object({ phone: z.string().trim().min(7).max(30) })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const phone = input.phone.replace(/[^\d]/g, "").slice(-10);
    if (phone.length !== 10) return { sessionId: null };

    const sessions = await db.select({ sessionId: conversationSessions.id })
      .from(conversationSessions)
      .where(and(
        sql`RIGHT(REGEXP_REPLACE(${conversationSessions.leadPhone}, '[^0-9]', ''), 10) = ${phone}`,
        or(
          eq(conversationSessions.leadSource, "cs-inbound"),
          eq(conversationSessions.leadSource, "cs-inbound-cleaner"),
          eq(conversationSessions.leadSource, "cs_initiated")
        )
      ))
      .orderBy(desc(conversationSessions.updatedAt), desc(conversationSessions.id))
      .limit(1);

    return { sessionId: sessions[0]?.sessionId ?? null };
  }),

  customerDirectory: opsChatProcedure.input(z.object({ query: z.string().trim().max(80).default("") })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const rows = await db.select({
      customerName: leadflowJobs.customerName,
      customerPhone: leadflowJobs.customerPhone,
      customerEmail: leadflowJobs.customerEmail,
      jobDate: leadflowJobs.jobDate,
      serviceName: leadflowJobs.serviceName,
      jobAddress: leadflowJobs.jobAddress,
      bookingStatus: leadflowJobs.bookingStatus,
      teamName: leadflowJobs.teamName,
      frequency: leadflowJobs.frequency,
    }).from(leadflowJobs)
      .orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.id))
      .limit(500);

    const query = input.query.toLowerCase();
    const customers = new Map<string, {
      name: string;
      phone: string;
      email: string | null;
      lastServiceDate: string;
      serviceName: string | null;
      address: string | null;
      status: string;
      teamName: string | null;
      frequency: string | null;
    }>();

    for (const row of rows) {
      const phone = (row.customerPhone ?? "").replace(/[^\d]/g, "").slice(-10);
      if (phone.length !== 10) continue;
      const name = row.customerName?.trim() || "Customer";
      const searchable = `${name} ${phone} ${row.customerEmail ?? ""} ${row.jobAddress ?? ""}`.toLowerCase();
      if (query && !searchable.includes(query)) continue;
      const existing = customers.get(phone);
      if (existing) continue;
      customers.set(phone, {
        name,
        phone,
        email: row.customerEmail,
        lastServiceDate: row.jobDate,
        serviceName: row.serviceName,
        address: row.jobAddress,
        status: row.bookingStatus,
        teamName: row.teamName,
        frequency: row.frequency,
      });
    }

    return { customers: Array.from(customers.values()).slice(0, 80) };
  }),

  list: bookingsAgentProcedure.input(listInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const search = input.query?.toLowerCase();
    const rows = await db
      .select()
      .from(leadflowJobs)
      .where(eq(leadflowJobs.jobDate, input.date))
      .orderBy(asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id));
    const filtered = rows.filter((row) => !search || `${row.customerName} ${row.customerPhone ?? ""} ${row.customerEmail ?? ""} ${row.jobAddress ?? ""} ${row.launch27BookingId ?? ""}`.toLowerCase().includes(search));
    return withLaunch27StaffNotes(db, filtered);
  }),

  staffPhotos: bookingsAgentProcedure.input(bookingPhotoReferenceInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { source, sourceId } = parseBookingPhotoReference(input.bookingKey);
    const operationalJobId = await resolveOperationalJobId(db, source, sourceId);
    if (operationalJobId === null) return [];
    return db
      .select({
        id: cleanerPortalJobPhotos.id,
        photoUrl: cleanerPortalJobPhotos.photoUrl,
        thumbnailUrl: cleanerPortalJobPhotos.thumbnailUrl,
        filename: cleanerPortalJobPhotos.filename,
        photoType: cleanerPortalJobPhotos.photoType,
        createdAt: cleanerPortalJobPhotos.createdAt,
      })
      .from(cleanerPortalJobPhotos)
      .where(eq(cleanerPortalJobPhotos.leadflowJobId, operationalJobId))
      .orderBy(asc(cleanerPortalJobPhotos.createdAt), asc(cleanerPortalJobPhotos.id));
  }),

  // The customer's photo page (owner-approved 2026-12-31): a link for the cleaning whose photos the drawer shows. Signed, not
  // stored: making it writes nothing and sends nothing.
  staffPhotoPageLink: bookingsAgentProcedure.input(bookingPhotoReferenceInput).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { source, sourceId } = parseBookingPhotoReference(input.bookingKey);
    const operationalJobId = await resolveOperationalJobId(db, source, sourceId);
    if (operationalJobId === null) throw new TRPCError({ code: "NOT_FOUND", message: "This booking has no cleaning for a photo link yet." });
    const { photoPageLinkFor } = await import("./photoPage");
    return photoPageLinkFor(operationalJobId);
  }),
  staffSignoff: bookingsAgentProcedure.input(bookingPhotoReferenceInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { source, sourceId } = parseBookingPhotoReference(input.bookingKey);
    const operationalJobId = await resolveOperationalJobId(db, source, sourceId);
    if (operationalJobId === null) return null;
    const rows = await db.select({
      signatureUrl: cleanerPortalJobSignoffs.signatureUrl,
      customerResponse: cleanerPortalJobSignoffs.customerResponse,
      customerNotes: cleanerPortalJobSignoffs.customerNotes,
      customerNotHome: cleanerPortalJobSignoffs.customerNotHome,
      signedOffAt: cleanerPortalJobSignoffs.signedOffAt,
    }).from(cleanerPortalJobSignoffs).where(eq(cleanerPortalJobSignoffs.leadflowJobId, operationalJobId)).limit(1);
    return rows[0] ?? null;
  }),

  // Team portal corrections (owner, 2026-12-13): the portal state of the appointment whose photos the drawer shows, Reopen job and
  // Remove photo. Each is recorded on the booking's Activity tab and sends nothing.
  staffPortalState: bookingsAgentProcedure.input(bookingPhotoReferenceInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { source, sourceId } = parseBookingPhotoReference(input.bookingKey);
    const operationalJobId = await resolveOperationalJobId(db, source, sourceId);
    if (operationalJobId === null) return null;
    return portalJobState(db, operationalJobId);
  }),

  staffReopenPortalJob: bookingsAgentProcedure.input(bookingPhotoReferenceInput.extend({ leadflowJobId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { source, sourceId } = parseBookingPhotoReference(input.bookingKey);
    const operationalJobId = await resolveOperationalJobId(db, source, sourceId);
    // The appointment the screen showed must still be the one this booking resolves to.
    if (operationalJobId === null || operationalJobId !== input.leadflowJobId) throw new TRPCError({ code: "CONFLICT", message: "This appointment changed. Refresh and try again." });
    const result = await reopenPortalJob(db, { jobId: operationalJobId, actor: { id: String(ctx.agent.agentId), name: ctx.agent.agentName } });
    broadcastCleanerPortalJobsChanged();
    return result;
  }),

  staffRemovePortalPhoto: bookingsAgentProcedure.input(bookingPhotoReferenceInput.extend({ photoId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { source, sourceId } = parseBookingPhotoReference(input.bookingKey);
    const operationalJobId = await resolveOperationalJobId(db, source, sourceId);
    if (operationalJobId === null) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment not found." });
    const result = await removePortalPhoto(db, { jobId: operationalJobId, photoId: input.photoId, actor: { id: String(ctx.agent.agentId), name: ctx.agent.agentName } });
    broadcastCleanerPortalJobsChanged();
    return result;
  }),

  staffMessages: bookingsAgentProcedure.input(bookingPhotoReferenceInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { source, sourceId } = parseBookingPhotoReference(input.bookingKey);
    const operationalJobId = await resolveOperationalJobId(db, source, sourceId);
    if (operationalJobId === null) return [];
    return db.select({
      id: leadflowBookingMessages.id,
      senderRole: leadflowBookingMessages.senderRole,
      body: leadflowBookingMessages.body,
      notificationStatus: leadflowBookingMessages.notificationStatus,
      notificationError: leadflowBookingMessages.notificationError,
      createdAt: leadflowBookingMessages.createdAt,
    }).from(leadflowBookingMessages).where(eq(leadflowBookingMessages.leadflowJobId, operationalJobId)).orderBy(asc(leadflowBookingMessages.createdAt), asc(leadflowBookingMessages.id));
  }),

  /**
   * Dark Payroll Summary's read-only LeadFlow payroll projection. The rows are
   * grouped only by the booking-assigned team with a Cleaner Portal profile, so
   * every displayed final pay exactly matches that team's Cleaner Portal payout.
   */
  getPayrollSummary: agentProcedure.input(z.object({
    weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const projection = await leadflowPayrollProjection(db, input.weekStart);
    const grouped = new Map<number, typeof projection.jobs>();
    for (const job of projection.jobs) {
      grouped.set(job.teamId, [...(grouped.get(job.teamId) ?? []), job]);
    }
    const rows = Array.from(grouped.values()).map((jobs) => {
      const first = jobs[0]!;
      return {
        teamId: first.teamId,
        teamName: first.teamName,
        jobs: jobs.length,
        payrollMode: first.payrollMode,
        jobRevenue: Math.round(jobs.reduce((sum, job) => sum + job.jobRevenue, 0) * 100) / 100,
        operationalCost: Math.round(jobs.reduce((sum, job) => sum + job.operationalCost, 0) * 100) / 100,
        netJobAmount: Math.round(jobs.reduce((sum, job) => sum + job.netJobAmount, 0) * 100) / 100,
        basePay: Math.round(jobs.reduce((sum, job) => sum + job.basePay, 0) * 100) / 100,
        manualAdj: Math.round(jobs.reduce((sum, job) => sum + job.manualAdj, 0) * 100) / 100,
        payoutPct: first.payoutPct,
        finalPay: Math.round(jobs.reduce((sum, job) => sum + job.finalPay, 0) * 100) / 100,
      };
    }).sort((left, right) => left.teamName.localeCompare(right.teamName));
    return {
      source: "leadflow" as const,
      rows,
      weekStart: projection.weekStart,
      weekEnd: projection.weekEnd,
    };
  }),

  /** Read-only job-level detail for one row in the LeadFlow dark Payroll Summary. */
  getPayrollTeamDetail: agentProcedure.input(z.object({
    weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    teamId: z.number().int().positive(),
  })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const projection = await leadflowPayrollProjection(db, input.weekStart, input.teamId);
    const jobs = projection.jobs;
    const teamName = jobs[0]?.teamName;
    if (!teamName) throw new TRPCError({ code: "NOT_FOUND", message: "No payable LeadFlow bookings were found for this team and pay week." });
    return {
      source: "leadflow" as const,
      teamId: input.teamId,
      teamName,
      weekStart: projection.weekStart,
      weekEnd: projection.weekEnd,
      jobs,
      totalFinalPay: Math.round(jobs.reduce((sum, job) => sum + job.finalPay, 0) * 100) / 100,
    };
  }),

  getPayrollPayoutSummary: agentProcedure.input(payrollBookingInput).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    return bookingPayrollPayoutSummary(db, input.source, input.jobId, input.serviceDate);
  }),

  setPayrollFinalPayout: agentProcedure.input(payrollBookingInput.extend({
    targetFinalPayCents: z.number().int().min(0),
    reason: z.string().trim().min(3).max(500),
  })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const summary = await bookingPayrollPayoutSummary(db, input.source, input.jobId, input.serviceDate);
    if (!summary.canAdjust || summary.finalPayCents == null) {
      throw new TRPCError({ code: "BAD_REQUEST", message: summary.unavailableReason ?? "This payroll adjustment is unavailable." });
    }
    const amountCents = input.targetFinalPayCents - summary.finalPayCents;
    if (amountCents === 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "The final payout already matches that amount." });
    }
    if (Math.abs(amountCents) > 100_000) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "A final payout can change by at most $1,000 at a time." });
    }
    await db.insert(leadflowJobPayrollAdjustments).values({
      leadflowJobId: summary.leadflowJobId,
      amountCents,
      reason: input.reason,
      createdByAgentId: ctx.agent.agentId,
      createdByAgentName: ctx.agent.agentName,
    });
    broadcastCleanerPortalJobsChanged();
    return bookingPayrollPayoutSummary(db, input.source, input.jobId, input.serviceDate);
  }),

  importNextThirtyDays: bookingsAgentProcedure.mutation(async () => {
    const result = await importNextThirtyDaysOfLaunch27Jobs();
    if (result.totals.created + result.totals.updated > 0) broadcastCleanerPortalJobsChanged();
    return result;
  }),

  syncDate: bookingsAgentProcedure.input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).mutation(async ({ input }) => {
    const result = await importLaunch27JobsForDate(input.date, { markMissing: true, mergeExistingDuplicates: true });
    if (result.created + result.updated + result.sourceMissing > 0) broadcastCleanerPortalJobsChanged();
    return result;
  }),

  importStatus: bookingsAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const existing = await db.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27)).limit(1);
    return { completed: existing.length > 0 };
  }),

  refreshImportedDetails: bookingsAgentProcedure.mutation(async () => {
    const result = await refreshImportedLaunch27JobDetails();
    if (result.refreshed > 0) broadcastCleanerPortalJobsChanged();
    return result;
  }),

  cancel: bookingsAgentProcedure.input(z.object({ jobId: z.number().int().positive() })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const existing = await db.select({ id: leadflowJobs.id, bookingStatus: leadflowJobs.bookingStatus, bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate }).from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1);
    const job = existing[0];
    if (!job) throw new Error("LeadFlow job not found.");
    if (job.bookingStatus.toLowerCase() === "cancelled") return { id: job.id, bookingStatus: "cancelled" };
    // Past visits are locked (owner, 2026-12-10), completed or not.
    if (isPastVisitDate(job.jobDate)) throw new TRPCError({ code: "BAD_REQUEST", message: PAST_VISIT_MESSAGE });
    // A visit the team completed is locked too (owner, 2026-12-13).
    await refusePortalCompleted(db, [job.id]);
    const { recordBookingChangeSafely, snapshotBooking } = await import("./bookingActivityService");
    const before = job.bookingId ? await snapshotBooking(db, job.bookingId) : null;
    await db.update(leadflowJobs).set({
      bookingStatus: "cancelled",
      nextOccurrenceCreatedAt: new Date(),
    }).where(eq(leadflowJobs.id, job.id));
    // Activity history (owner, 2026-11-30): a LeadFlow booking's appointment cancelled on the Day Board, by whom.
    if (job.bookingId) await recordBookingChangeSafely(db, { bookingId: job.bookingId, source: "day_board_cancel", scope: "visit", jobId: job.id,
      actor: { type: "staff", id: String(ctx.agent.agentId), name: ctx.agent.agentName }, before, after: await snapshotBooking(db, job.bookingId) });
    broadcastCleanerPortalJobsChanged();
    await refreshNativeOperations({ visitIds: [job.id] }, "Day Board cancel"); // a native visit's operations row leaves (Release 2)
    return { id: job.id, bookingStatus: "cancelled" };
  }),

  update: bookingsAgentProcedure.input(updateInput).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const result = await db.transaction(async (tx) => {
      const existing = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
      const job = existing[0];
      if (!job) throw new Error("LeadFlow job not found.");
      const activity = job.bookingId ? await import("./bookingActivityService") : null;
      const before = activity && job.bookingId ? await activity.snapshotBooking(tx, job.bookingId) : null;
      const jobDate = input.jobDate ?? job.jobDate;
      const oldTime = operationalBookingLocalTime(job.serviceDateTime);
      const jobTime = input.jobTime ?? oldTime;
      const scheduleChanged = jobDate !== job.jobDate || (input.jobTime !== undefined && input.jobTime !== oldTime);
      if (scheduleChanged) {
        if (!jobTime) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a booking time before rescheduling this visit." });
        await rescheduleOperationalBooking(tx, {
          jobId: job.id, previousLocalDate: job.jobDate,
          requestedLocalDate: jobDate, requestedLocalTime: jobTime,
          mode: input.rescheduleMode,
        });
      }
      // Past visits are locked (owner, 2026-12-10): their frequency is not changed either.
      if (input.frequency && input.frequency !== job.frequency && isPastVisitDate(job.jobDate)) throw new TRPCError({ code: "BAD_REQUEST", message: PAST_VISIT_MESSAGE });
      if (input.frequency) await tx.update(leadflowJobs).set({ frequency: input.frequency }).where(eq(leadflowJobs.id, job.id));
      // Activity history (owner, 2026-11-30): a LeadFlow booking's appointment changed on the Day Board, in this transaction.
      if (activity && job.bookingId) await activity.recordBookingChangeSafely(tx, { bookingId: job.bookingId, source: input.source ?? "day_board", jobId: job.id,
        scope: input.rescheduleMode === "subsequent" ? "schedule" : "visit", actor: { type: "staff", id: String(ctx.agent.agentId), name: ctx.agent.agentName },
        before, after: await activity.snapshotBooking(tx, job.bookingId) });
      return { id: job.id, jobDate, jobTime, frequency: input.frequency ?? job.frequency };
    });
    broadcastCleanerPortalJobsChanged();
    await refreshNativeOperations({ visitIds: [result.id] }, "Day Board change"); // a moved native visit's operations row moves (Release 2)
    return result;
  }),
});
