import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const read = (relativePath: string) => readFileSync(path.join(root, relativePath), "utf8");

describe("visible Cleaner Portal Tomorrow view", () => {
  it("uses an isolated read-only exact-tomorrow query with the authenticated cleaner's team ownership", () => {
    const router = read("server/cleanerPortalReadOnlyRouter.ts");
    const tomorrowProcedure = router.slice(router.indexOf("  getMyJobsTomorrow:"), router.indexOf("  getMyJobsWeek:"));
    const jobProjection = router.slice(router.indexOf("function portalJob("), router.indexOf("async function listOwnedImportedJobs"));
    expect(tomorrowProcedure).toContain("const tomorrow = etDate(1)");
    expect(tomorrowProcedure).toContain("listOwnedImportedJobs(ctx.cleaner.cleanerId, tomorrow, tomorrow)");
    expect(tomorrowProcedure).toContain("portalJob(job, cleaner.payPercent, progress, index + 1, jobs.length)");
    expect(jobProjection).toContain("bedrooms: job.bedrooms");
    expect(tomorrowProcedure).not.toMatch(/db\.(insert|update|delete)/);
  });

  it("renders a selectable Tomorrow tab and labels every Tomorrow card with its weekday and date", () => {
    const page = read("client/src/pages/CleanerPortalConnected.tsx");
    const styles = read("client/src/pages/cleaner-portal-connected.css");
    expect(page).toContain('const [routeDay, setRouteDay] = useState<"today" | "tomorrow">("today")');
    expect(page).toContain("trpc.cleanerPortalReadOnly.getMyJobsTomorrow.useQuery");
    expect(page).toContain('role="tablist" aria-label="Job day"');
    expect(page).toContain('onClick={() => setRouteDay("tomorrow")}');
    expect(page).toContain("Tomorrow <span>· {formatPortalDayAndDate(tomorrowDate, true)}</span>");
    expect(page).toContain('tomorrowLabel={viewingTomorrow ? formatPortalDayAndDate(job.jobDate) : undefined}');
    expect(page).toContain('Tomorrow · {tomorrowLabel}');
    expect(styles).toContain(".cp-job-card--tomorrow");
    expect(styles).toContain(".cp-job-card__tomorrow-label");
  });

  it("opens a read-only details drawer for Tomorrow while keeping current-day workflow actions unavailable", () => {
    const page = read("client/src/pages/CleanerPortalConnected.tsx");
    expect(page).toContain("!isTomorrow && !complete");
    // One-action cards (owner, 2026-12-26): tapping a Tomorrow card opens the read-only details; it has no workflow buttons.
    expect(page).toContain("const open = isTomorrow ? onViewTomorrowDetails : onOpen;");
    expect(page).toContain("{!isTomorrow && !complete && <div className=\"cp-jc__actions\"");
    expect(page).toContain("const [tomorrowDetailsJob, setTomorrowDetailsJob]");
    expect(page).toContain("<TomorrowJobDetailsDrawer job={withCurrentVisitDetails(tomorrowDetailsJob, tomorrowQuery.data as PortalJob[] | undefined)}");
    expect(page).toContain('onViewTomorrowDetails={viewingTomorrow ? () => setTomorrowDetailsJob(job) : undefined}');
    expect(page).toContain("!viewingTomorrow && leaveJob");
    const tomorrowDrawer = page.slice(page.indexOf("function TomorrowJobDetailsDrawer"), page.indexOf("function JobDrawer"));
    expect(tomorrowDrawer).toContain("Service address");
    expect(tomorrowDrawer).toContain("Booking status");
    expect(tomorrowDrawer).toContain("<StatusPill job={job} />");
    expect(tomorrowDrawer).toContain("Service scope");
    expect(tomorrowDrawer).toContain("job.bedrooms !== null");
    expect(tomorrowDrawer).toContain("bedroom{job.bedrooms === 1 ? \"\" : \"s\"}");
    expect(tomorrowDrawer).toContain("Visit notes");
    expect(tomorrowDrawer).toContain("Directions");
    for (const disallowedAction of ["Contact client", "Set ETA", "I’ve arrived", "Start job", "Before & after photos", "Customer sign-off", "useMutation", "useQuery"]) {
      expect(tomorrowDrawer).not.toContain(disallowedAction);
    }
  });

  it("renders stored bedroom and bathroom counts in the actionable Today detail drawer", () => {
    const page = read("client/src/pages/CleanerPortalConnected.tsx");
    const todayDrawer = page.slice(page.indexOf("function JobDrawer"), page.indexOf("function AvailabilityDialog"));
    expect(todayDrawer).toContain("displayedJob.bedrooms !== null");
    expect(todayDrawer).toContain("bedroom{displayedJob.bedrooms === 1 ? \"\" : \"s\"}");
    expect(todayDrawer).toContain("bathroom{displayedJob.bathrooms === 1 ? \"\" : \"s\"}");
  });

  it("gives completed cards a visible banner and distinct color treatment without changing their available actions", () => {
    const page = read("client/src/pages/CleanerPortalConnected.tsx");
    const styles = read("client/src/pages/cleaner-portal-connected.css");
    // One-action cards (owner, 2026-12-26): a finished job shows a Done chip, is faded, and still opens when tapped.
    expect(page).toContain('if (jobIsComplete(job)) return { label: "Done", kind: "done" };');
    expect(page).toContain('complete ? "Completed" : statusLabel(job.jobStatus)');
    expect(page).toContain('<article className={`cp-jc${complete ? " is-done" : ""}');
    expect(styles).toContain(".cp-jc.is-done{opacity:.62}");
    expect(styles).toContain(".cp-jc__chip--done");
    expect(page).toContain("onClick={open}");
  });
});
