import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cleanerPortalPayWeeks, payrollPercentFromCleanerProfile } from "./cleanerPortalReadOnlyRouter";
import { calculateEffectivePayroll } from "./payrollCalculator";

const root = path.resolve(import.meta.dirname, "..");
const page = fs.readFileSync(path.join(root, "client/src/pages/CleanerPortalConnected.tsx"), "utf8");
const listRouter = fs.readFileSync(path.join(root, "server/cleanerPortalReadOnlyRouter.ts"), "utf8");
const progressRouter = fs.readFileSync(path.join(root, "server/cleanerPortalProgressRouter.ts"), "utf8");
const migration = fs.readFileSync(path.join(root, "drizzle/0098_cleaner_portal_job_progress.sql"), "utf8");
const managedMigration = fs.readFileSync(path.join(root, "server/versioned-migrations/0027_create_cleaner_portal_job_progress.sql"), "utf8");
const arrivalSmsMigration = fs.readFileSync(path.join(root, "drizzle/0103_add_cleaner_portal_arrival_sms_guard.sql"), "utf8");
const managedArrivalSmsMigration = fs.readFileSync(path.join(root, "server/versioned-migrations/0034_add_cleaner_portal_arrival_sms_guard.sql"), "utf8");
const managedManifest = JSON.parse(fs.readFileSync(path.join(root, "server/versioned-migrations/manifest.json"), "utf8")) as { migrations: Array<{ id: string; mode?: string; sqlFile: string; postconditionsFile: string; sha256: string }> };
const managedPostconditions = JSON.parse(fs.readFileSync(path.join(root, "server/versioned-migrations/0027_create_cleaner_portal_job_progress.postconditions.json"), "utf8")) as { columns: Array<{ name: string; default?: string }> };
const managedArrivalSmsPostconditions = JSON.parse(fs.readFileSync(path.join(root, "server/versioned-migrations/0034_add_cleaner_portal_arrival_sms_guard.postconditions.json"), "utf8")) as { columns: Array<{ name: string; columnType: string; nullable: boolean }> };
const legacyJobSymbol = ["cleaner", "Jobs"].join("");
const legacyJobTable = ["cleaner", "jobs"].join("_");

describe("isolated ETA Cleaner Portal contract", () => {
  it("keeps every working job list read on the frozen read-only source", () => {
    for (const procedure of ["getMyJobsToday", "getMyJobsWeek", "getMyTeamSchedule", "getMyEarnings"]) {
      expect(page).toContain(`trpc.cleanerPortalReadOnly.${procedure}`);
    }
    expect(page).toContain("trpc.cleanerPortalAvailability.submitWeeklySchedule");
    for (const legacyProcedure of ["getMyJobsToday", "getMyJobsWeek", "getMyTeamSchedule", "myJobsRange", "getChecklistForLanguage", "getNotesForLanguage", "getProxyNumber", "toggleChecklistItem", "updateJobStatus", "uploadPhoto", "saveSignature", "saveNotHome", "markComplete", "submitWeeklySchedule"]) {
      expect(page).not.toContain(`trpc.cleaner.${legacyProcedure}`);
    }
  });

  it("reads every verified imported job from LeadFlow and overlays only its persisted Cleaner Portal progress on refresh", () => {
    const ownedJobListHelper = listRouter.slice(listRouter.indexOf("async function listOwnedImportedJobs"), listRouter.indexOf("export const cleanerPortalReadOnlyRouter"));
    const frozenJobListProcedures = listRouter.slice(listRouter.indexOf("getMyJobsToday:"), listRouter.indexOf("getMyEarnings:"));
    expect(ownedJobListHelper).toContain("cleanerPortalJobOwnership");
    expect(ownedJobListHelper).toContain("ACTIVE_LEADFLOW_FILTER");
    expect(ownedJobListHelper).toContain(".leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))");
    expect(listRouter).toContain("ne(leadflowJobs.bookingStatus, \"cancelled\")");
    expect(listRouter).toContain("ne(leadflowJobs.bookingStatus, \"rescheduled\")");
    expect(frozenJobListProcedures).toContain("listOwnedImportedJobs");
    expect(listRouter).toContain('jobStatus: progress?.jobStatus ?? "assigned"');
    for (const forbidden of [legacyJobSymbol, legacyJobTable, "bookingAssignments", "storagePut", "sendSms"]) {
      expect(ownedJobListHelper).not.toContain(forbidden);
      expect(frozenJobListProcedures).not.toContain(forbidden);
    }
  });

  it("uses the established effective-payroll calculator and actual ET Sunday-to-Saturday pay weeks for isolated earnings", () => {
    expect(listRouter).toContain("calculateEffectivePayroll");
    expect(listRouter).toContain("getPayWeekStart");
    expect(listRouter).toContain("getMyEarnings");
    expect(listRouter).not.toContain(legacyJobSymbol);
    expect(listRouter).not.toContain(legacyJobTable);
    expect(page).toContain("trpc.cleanerPortalReadOnly.getMyEarnings.useQuery");
    expect(page).toContain("Current pay week");
    expect(page).toContain("Previous pay week");
    expect(page).toContain("formatPayWeekDate(currentPayWeek.start)");
    expect(page).toContain("formatPayWeekDate(previousPayWeek.start)");
    expect(page).toContain('setSelectedPayWeek("current")');
    expect(page).toContain('setSelectedPayWeek("previous")');
    expect(page).toContain("Pay-week jobs");
    expect(page).toContain("Team payment");
    expect(page).toContain("formatMoney(job.basePay)");

    expect(cleanerPortalPayWeeks(new Date("2026-09-06T16:00:00.000Z"))).toEqual({
      currentStart: "2026-09-06",
      currentEnd: "2026-09-12",
      previousStart: "2026-08-30",
      previousEnd: "2026-09-05",
    });
    expect(payrollPercentFromCleanerProfile("0.6")).toBe(60);
    expect(payrollPercentFromCleanerProfile("55")).toBe(55);
    expect(calculateEffectivePayroll({ jobDate: "2026-09-06", jobRevenue: 100, payPercent: payrollPercentFromCleanerProfile("0.6") }).finalPay).toBe(52.2);
  });

  it("makes a data-load failure visible rather than rendering it as an empty job list", () => {
    expect(page).toContain("if (todayQuery.isError)");
    expect(page).toContain("Your assigned jobs could not be loaded. Please try again.");
    expect(page).toContain("todayQuery.refetch()");
  });

  it("saves availability through stable cleaner-team ownership without legacy job resolution", () => {
    const availabilityRouter = fs.readFileSync(path.join(root, "server/cleanerPortalAvailabilityRouter.ts"), "utf8");
    expect(availabilityRouter).toContain("cleanerProfiles.launch27TeamId");
    expect(availabilityRouter).toContain("schedulingTeams.launch27TeamId");
    expect(availabilityRouter).toContain("teamWorkSchedule");
    expect(availabilityRouter).toContain("teamAvailabilityCheckins");
    expect(availabilityRouter).toContain("onDuplicateKeyUpdate");
    expect(availabilityRouter).not.toContain(legacyJobSymbol);
    expect(availabilityRouter).not.toContain(legacyJobTable);
  });

  it("keeps the existing portal layout while enabling the isolated progress and restored photo controls", () => {
    expect(page).toContain('className="cp-topbar"');
    expect(page).toContain('className="cp-shell"');
    expect(page).toContain('className="cp-drawer"');
    expect(page).toContain("trpc.cleanerPortalProgress.getForJob.useQuery");
    expect(page).toContain("trpc.cleanerPortalProgress.setEta.useMutation");
    expect(page).toContain("trpc.cleanerPortalProgress.markArrived.useMutation");
    expect(page).toContain("trpc.cleanerPortalProgress.startJob.useMutation");
    expect(page).toContain("gets a text with your arrival time. The street address unlocks right after.");
    expect(page).toContain("This will record your arrival and message the client.");
    expect(page).toContain("Select visit-condition and finished-result images from your photo library.");
    expect(page).toContain("trpc.cleanerPortalPhotos.getForJob.useQuery");
    expect(page).toContain("trpc.cleanerPortalPhotos.uploadPhoto.useMutation");
    expect(page).toContain("trpc.cleanerPortalSignoff.getForJob.useQuery");
    expect(page).toContain("trpc.cleanerPortalSignoff.saveSignature.useMutation");
    expect(page).toContain("trpc.cleanerPortalSignoff.saveNotHome.useMutation");
    expect(page).toContain("Customer was not home");
    expect(page).not.toContain("cleanerJobId");
    expect(page).not.toContain("completedJobId");
  });

  it("returns synchronized customer and staff notes to cleaners while preserving their separate labels in the job drawer", () => {
    expect(listRouter).toContain("customerNotes: job.customerNotes ?? null");
    expect(listRouter).toContain("staffNotes: job.staffNotes ?? null");
    expect(page).toContain("<b>Customer:</b>");
    expect(page).toContain("<b>Staff:</b>");
  });

  it("re-checks team-owned imported jobs and preserves prior progress timestamps on every write", () => {
    expect(progressRouter).toContain("parseLeadflowJobId");
      expect(progressRouter).toContain("cleanerPortalJobOwnership");
    expect(progressRouter).toContain("ne(leadflowJobs.bookingStatus, \"cancelled\")");
    expect(progressRouter).toContain("ne(leadflowJobs.bookingStatus, \"rescheduled\")");
    expect(progressRouter).toContain("existing?.etaTimestamp");
    expect(progressRouter).toContain("existing?.arrivedAt");
    expect(progressRouter).toContain("existing?.startedAt");
    expect(progressRouter).toContain("[10, 20, 30, 45, 60, 75, 90, 120]");
    for (const forbidden of [legacyJobSymbol, legacyJobTable, "jobStatusHistory", "opsChatMessages", "jobAlerts", "sendClientOnTheWaySms", "sendArrivedCheckin"]) {
      expect(progressRouter).not.toContain(forbidden);
    }
  });

  it("claims the customer arrival SMS once per imported job before sending, including under concurrent repeat requests", () => {
    expect(progressRouter).toContain("isNull(cleanerPortalJobProgress.arrivalSmsClaimedAt)");
    expect(progressRouter).toContain("return claimed === 1");
    expect(progressRouter).toContain("notificationAlreadySent: true");
    expect(progressRouter).toContain("arrivalSmsSentAt: input.success ? new Date() : null");
    expect(progressRouter).toContain("arrivalSmsMessageId: input.messageId");
    expect(page).toContain("Arrival already recorded; the client was not messaged again.");
  });

  it("suppresses only repeated Cleaner Portal ETA texts while retaining one customer update for each genuinely changed ETA", () => {
    expect(progressRouter).toContain("ne(cleanerPortalJobProgress.etaSmsClaimedMinutes, input.minutes)");
    expect(progressRouter).toContain("return claimed === 1");
    expect(progressRouter).toContain("etaSmsSentMinutes: input.success ? input.minutes : null");
    expect(page).toContain("This ETA was already recorded; the client was not messaged again.");
  });

  it("uses one additive isolated progress migration with no data-changing statement", () => {
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS `cleaner_portal_job_progress`");
    expect(migration).toContain("UNIQUE KEY `uq_cleaner_portal_job_progress_job` (`leadflowJobId`)");
    expect(migration).toContain("KEY `idx_cleaner_portal_job_progress_team` (`teamId`)");
    expect(migration).not.toMatch(/^\s*(DELETE|UPDATE|INSERT|DROP|TRUNCATE)\b/im);
  });

  it("registers the ETA progress table in the production-managed migration manifest", () => {
    const entry = managedManifest.migrations.find(migrationEntry => migrationEntry.id === "0027_create_cleaner_portal_job_progress");
    expect(entry).toMatchObject({ mode: "create-table", sqlFile: "0027_create_cleaner_portal_job_progress.sql", postconditionsFile: "0027_create_cleaner_portal_job_progress.postconditions.json" });
    expect(managedMigration).toContain("CREATE TABLE IF NOT EXISTS `cleaner_portal_job_progress`");
    expect(managedMigration).not.toMatch(/^\s*(DELETE|UPDATE|INSERT|DROP|TRUNCATE)\b/im);
    expect(entry?.sha256).toBe(createHash("sha256").update(managedMigration).digest("hex"));
    expect(managedPostconditions.columns.find(column => column.name === "createdAt")?.default).toBe("current_timestamp(3)");
    expect(managedPostconditions.columns.find(column => column.name === "updatedAt")?.default).toBe("current_timestamp(3)");
  });

  it("adds only the durable arrival-SMS delivery fields through matching additive migrations", () => {
    for (const field of ["arrivalSmsClaimedAt", "arrivalSmsSentAt", "arrivalSmsMessageId", "arrivalSmsError", "etaSmsClaimedMinutes", "etaSmsSentMinutes", "etaSmsMessageId", "etaSmsError"]) {
      expect(arrivalSmsMigration).toContain(`ADD COLUMN IF NOT EXISTS \`${field}\``);
      expect(managedArrivalSmsMigration).toContain(`ADD COLUMN IF NOT EXISTS \`${field}\``);
    }
    expect(arrivalSmsMigration).not.toMatch(/^\s*(DELETE|UPDATE|INSERT|DROP|TRUNCATE)\b/im);
    const entry = managedManifest.migrations.find(migrationEntry => migrationEntry.id === "0034_add_cleaner_portal_arrival_sms_guard");
    expect(entry).toMatchObject({ mode: "additive-columns-existing-table", sqlFile: "0034_add_cleaner_portal_arrival_sms_guard.sql", postconditionsFile: "0034_add_cleaner_portal_arrival_sms_guard.postconditions.json" });
    expect(entry?.sha256).toBe(createHash("sha256").update(managedArrivalSmsMigration).digest("hex"));
    expect(managedArrivalSmsPostconditions.columns).toEqual([
      { name: "arrivalSmsClaimedAt", columnType: "datetime(3)", nullable: true },
      { name: "arrivalSmsSentAt", columnType: "datetime(3)", nullable: true },
      { name: "arrivalSmsMessageId", columnType: "varchar(128)", nullable: true },
      { name: "arrivalSmsError", columnType: "text", nullable: true },
      { name: "etaSmsClaimedMinutes", columnType: "int", nullable: true },
      { name: "etaSmsSentMinutes", columnType: "int", nullable: true },
      { name: "etaSmsMessageId", columnType: "varchar(128)", nullable: true },
      { name: "etaSmsError", columnType: "text", nullable: true },
    ]);
  });
});
