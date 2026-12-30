// Baseboard Schedule — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of the live Schedule page or the live Day Board disappears from the new
// Schedule page, or if the page's data or actions drift from theirs (same server calls, same components).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE = read("client/src/pages/BaseboardSchedule.tsx");
const CRM = read("client/src/pages/LeadflowScheduleCRMExactLive.tsx");
const DB = read("client/src/pages/DayBoardExactLive.tsx");
const SMART = read("client/src/components/ScheduleSmartCards.tsx");
const MAP = read("client/src/components/LeadflowScheduleMap.tsx");
const HISTORY = read("client/src/components/ScheduleClientHistory.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const SCHEDULE_SECTION = PARITY.slice(PARITY.indexOf("## Schedule ("), PARITY.indexOf("## Bookings ("));

const DRAWER = "<ClientDrawer job={selectedJob} teams={teams} onClose={() => setSelectedJob(null)} onRaiseIssue={setIssueJob} />";
const DB_DRAWER = "<DetailDrawer job={selected} close={() => setSelected(null)} unread={unreadJobIds.has(selected.id)} markRead={markRead} />";
const TIMELINE = "<LiveTimelineBoard jobs={shownJobs} date={date} selected={selected} unreadJobIds={unreadJobIds} select={setSelected} />";

/** Each "Kept" or "Added" row of the Schedule section of PARITY.md and the code that proves it is there. */
const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["Jobs for the day grouped by team, in time order, plus the Unassigned list", [[PAGE, "filteredJobs.forEach(job => (result.get(job.assignment?.teamId ?? null) ?? result.get(null))?.push(job));"], [PAGE, "Unassigned ({unassigned.length + shownWithoutVisit.length})"]]],
  ["Previous day, next day and pick a date", [[PAGE, "aria-label=\"Previous day\" onClick={() => setDate(value => addDays(value, -1))}"], [PAGE, "aria-label=\"Next day\" onClick={() => setDate(value => addDays(value, 1))}"], [PAGE, "<input type=\"date\" aria-label=\"Choose date\""]]],
  ["Job and team count for the day", [[PAGE, "{activeJobs.length + bookingsWithoutVisit.length} jobs · {currentTeamCount} teams"]]],
  ["Route filters All, New, Recurring and Move In/Out with counts", [[PAGE, "([\"all\", \"new\", \"recurring\", \"move\"] as Filter[])"], [PAGE, "<b>{counts[value]}</b>"]]],
  ["Smart cards: coloured edge, tags and quick look", [[PAGE, "<SmartCard smart={smart} customerNotes={job.customerNotes}>"], [PAGE, "<SmartTags smart={smart} />"], [SMART, "aria-label=\"Quick look\""]]],
  ["Spotlight filters and the regulars-overdue list", [[PAGE, "<SpotlightBar value={spotlight} counts={smarts.counts} onChange={setSpotlight} />"], [SMART, "<OverdueRegularsButton />"], [SMART, "trpc.leadflowSchedule.overdueRegulars.useQuery("]]],
  ["Team header: off-today note, time-conflict and at-risk badges, drive time", [[PAGE, "team.overrideNote || \"Off today (schedule)\""], [PAGE, "{issues} issue"], [PAGE, "<TeamRiskBadge count={jobs.filter(job => smarts.get(job.id)?.health === \"red\").length} />"], [PAGE, "`${Math.round(teamDrive / 60)}m driving`"]]],
  ["Job card: customer, service, address, time, kind, requested team, time conflict, drive time, lock", [[PAGE, "{service(job)}"], [PAGE, "{job.jobAddress || \"Address unavailable\"}"], [PAGE, "{timeLabel(job.serviceDateTime)}"], [PAGE, "Requested: {job.requestedTeam}"], [PAGE, "Time conflict — review"], [PAGE, "{driveLabel(job.assignment?.driveTimeSecs)}"], [PAGE, "{locked && <Lock"]]],
  ["Route map with team routes; clicking a pin opens the customer", [[PAGE, "<LeadflowScheduleMap light jobs={filteredJobs as never[]} teams={teams as never[]} selectedJobId={selectedJob?.id ?? null} onJobSelect={id => setSelectedJob(jobs.find(job => job.id === id) ?? null)} pinLooks={smarts.byJob} />"], [MAP, "new google.maps.Polyline({"]]],
  ["Customer drawer: profile, this job, notes and checklist, AI memory, last jobs, calls and messages", [[PAGE, DRAWER], [CRM, "<h3><CalendarDays />This Job</h3>"], [CRM, "<h3><FileText />Notes & checklist</h3>"], [CRM, "<h3><Sparkles />AI memory</h3>"], [CRM, "<ScheduleClientHistory profile={profile} />"], [HISTORY, "Recent calls"], [HISTORY, "Recent messages"]]],
  ["Assign, change or override the team from the customer drawer", [[PAGE, DRAWER], [CRM, "trpc.leadflowSchedule.manualAssign.useMutation({"], [CRM, "\"Override booking team\" : job.assignment?.teamName ? \"Change team\" : \"Assign a team\""]]],
  ["Raise issue (AI call) from the customer drawer", [[PAGE, DRAWER], [CRM, "onClick={() => onRaiseIssue(job)}><AlertTriangle />Raise issue</button>"], [PAGE, "<LeadflowScheduleIssueDialog open={Boolean(issueJob)} onClose={() => setIssueJob(null)} leadflowJobId={issueJob.id} jobDate={date} onCallFired={() => setShowCalls(true)} />"]]],
  ["Teams: add a team, archive or restore it (also from a team's name)", [[PAGE, "<TeamModal teams={teams} selectedTeam={selectedTeam}"], [CRM, "trpc.leadflowSchedule.upsertTeam.useMutation("], [CRM, "trpc.leadflowSchedule.archiveTeam.useMutation("], [PAGE, "onTeamSelect={item => { setSelectedTeam(item); setShowTeams(true); }}"]]],
  ["Calls panel with the day's issue count", [[PAGE, "<LeadflowScheduleCallLogPanel open={showCalls} onClose={() => setShowCalls(false)} jobDate={date} />"], [PAGE, "{dayIssues.length > 0 && <span className=\"bb-sched-counter\">{dayIssues.length}</span>}"]]],
  ["Optimize routes and Re-optimize", [[PAGE, "onClick={() => optimize.mutate({ date })}"], [PAGE, "{hasAssignments ? \"Re-optimize\" : \"Optimize routes\"}"]]],
  ["Reset, Rerun Distances and Lock All", [[PAGE, "reset.mutate({ date });"], [PAGE, "rerunDistances.mutate({ date })"], [PAGE, "await lockJob.mutateAsync({ jobId: job.id, date, teamId: job.assignment!.teamId, lockedPosition: job.assignment!.routeOrder ?? 0 });"]]],
  ["Analyze: schedule analysis and its issues", [[PAGE, "trpc.leadflowSchedule.analyzeSchedule.useQuery({ date }, { enabled: showAnalysis, staleTime: 60_000 });"], [PAGE, "analysisData.issues.map("]]],
  ["Find best slot for an address", [[PAGE, "trpc.leadflowSchedule.suggestSlots.useQuery({ address: suggestAddress, date }, { enabled: suggestAddress.length > 5, staleTime: 60_000 });"], [PAGE, "Best slots for {suggestionData.geocodedAddress}"]]],
  ["Weekly team schedule (available or off today)", [[PAGE, "Weekly Team Schedule"], [PAGE, "{team.workScheduleUnavailable ? \"Off today\" : \"Available\"}"]]],
  ["The schedule refreshes by itself when a job changes", [[PAGE, "useOpsStream({ onJobUpdate: () => utils.leadflowSchedule.getSchedule.invalidate({ date }), onBookingFunnelUpdate: () => utils.leadflowSchedule.getSchedule.invalidate({ date }) });"]]],
  ["Team filter (show one team or Unassigned)", [[PAGE, "scheduleTeamVisible(teamFilter, job.assignment?.teamId ?? null)"], [PAGE, "<option value=\"unassigned\">Unassigned</option>"]]],
  ["Timeline by team from 7 AM to 9 PM with the Now line and live status colours", [[PAGE, TIMELINE], [DB, "const BOARD_END_HOUR = 21;"], [DB, "<span>Now</span>"], [DB, "const statusConfig: Record<LiveStatus"]]],
  ["Five-day date row and date picker", [[PAGE, "[-1, 0, 1, 2, 3].map(offset => addDays(date, offset))"], [PAGE, "aria-label=\"Choose service date\""]]],
  ["Counts: Total, Active, Issues, Done and SMS failed", [[PAGE, "[[\"Total\", stats.total, \"#26362b\"], [\"Active\", stats.active, \"#458294\"], [\"Issues\", stats.issues, \"#b67843\"], [\"Done\", stats.done, \"#49845c\"], [\"SMS failed\", stats.smsFailed, \"#b4544f\"]]"]]],
  ["SMS health bar on each job and the SMS activity strip", [[PAGE, TIMELINE], [DB, "className=\"dbr-sms-bar\""], [DB, "<LiveSmsHealthStrip jobs={jobs} />"]]],
  ["Unread customer replies: dot on the job, sound and notice", [[PAGE, "trpc.leadflowJobs.dayBoardUnreadReplies.useQuery({ leadflowJobIds: jobIds }"], [PAGE, "useNewReplyNotifier(unreadJobIds, allJobs);"], [DB, "{unread && <i />}"]]],
  ["Test sound", [[PAGE, "onClick={() => void triggerTestChime()}"]]],
  ["Job drawer: status, start, duration, team, service, SMS steps, ETA and issue note", [[PAGE, DB_DRAWER], [DB, "<span>SMS Steps</span>"], [DB, "Cleaner estimated arrival time"], [DB, "{job.issueNote && <section className=\"dbr-alert is-issue\">"]]],
  ["Job drawer Timeline of texts and calls", [[PAGE, DB_DRAWER], [DB, "className=\"dbr-event-list\""]]],
  ["Job drawer Messages: read and send a text to the customer", [[PAGE, DB_DRAWER], [DB, "trpc.leadflowJobs.dayBoardMessages.useQuery("], [DB, "trpc.leadflowJobs.sendDayBoardMessage.useMutation({"]]],
  ["Removed from Schedule list (cancelled and rescheduled), each one opens", [[PAGE, "Removed from Schedule <b>{removedJobs.length}</b>"], [PAGE, "removedJobs.map(job => <button type=\"button\" key={job.id} onClick={() => setSelected(job)}>"]]],
  ["Refreshes every minute", [[PAGE, "trpc.leadflowJobs.dayBoard.useQuery({ date }, { staleTime: 30_000, refetchInterval: 60_000, refetchIntervalInBackground: false, retry: false, throwOnError: false });"]]],
  ["Close the drawer (✕, Escape or clicking outside)", [[DB, "aria-label=\"Close details\""], [DB, "<div className=\"dbr-drawer-backdrop\" onClick={close} />"], [PAGE, "event.key === \"Escape\" && setSelected(null)"]]],
  ["Status and team filters (the old buttons did nothing)", [[PAGE, "dayBoardStatusMatches(job.jobStatus, statusFilter)"], [PAGE, "laneFilter === \"All teams\" || dayBoardLane(job) === laneFilter"]]],
];

describe("Baseboard Schedule — no lost functions (PARITY.md)", () => {
  it("every Kept and Added function in the checklist is there", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const [source, snippet] of evidence) expect(source, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same functions", () => {
    const rows = [...SCHEDULE_SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
  });

  it("reads the schedule and the Day Board the same way the old pages do", () => {
    for (const call of [
      "trpc.leadflowSchedule.getSchedule.useQuery({ date }, { staleTime: 30_000, refetchOnWindowFocus: false });",
      "trpc.leadflowSchedule.getJobLocks.useQuery({ date });",
      "trpc.leadflowScheduleCalls.getDayIssues.useQuery({ jobDate: date }, { refetchInterval: 30_000 });",
      "trpc.leadflowSchedule.optimizeDay.useMutation(",
      "trpc.leadflowSchedule.resetOptimization.useMutation(",
      "trpc.leadflowSchedule.rerunDistances.useMutation(",
      "trpc.leadflowSchedule.lockJob.useMutation(",
    ]) {
      expect(CRM, call).toContain(call);
      expect(PAGE, call).toContain(call);
    }
    for (const call of [
      "trpc.leadflowJobs.dayBoard.useQuery({ date }, { staleTime: 30_000, refetchInterval: 60_000, refetchIntervalInBackground: false, retry: false, throwOnError: false });",
      "trpc.leadflowJobs.dayBoardUnreadReplies.useQuery({ leadflowJobIds: jobIds }, { enabled: jobIds.length > 0, refetchInterval: 60_000, staleTime: 55_000, retry: false, throwOnError: false });",
      "localStorage.getItem(\"dayboard_last_read\")",
    ]) {
      expect(DB, call).toContain(call);
      expect(PAGE, call).toContain(call);
    }
  });

  it("uses the old pages' own drawers, team manager and timeline, not copies", () => {
    expect(PAGE).toContain("ClientDrawer, TeamModal, addDays, customerName, dayLabel, driveLabel, frequency, service, timeLabel, todayStr,");
    expect(PAGE).toContain('} from "@/pages/LeadflowScheduleCRMExactLive";');
    expect(PAGE).toContain('import { DetailDrawer, LiveTimelineBoard, formatDateLabel, serviceTime, statusConfig, type LiveJob, type LiveStatus } from "@/pages/DayBoardExactLive";');
    for (const name of ["export function ClientDrawer(", "export function TeamModal(", "export function todayStr(", "export function addDays("]) expect(CRM, name).toContain(name);
    for (const name of ["export function DetailDrawer(", "export function LiveTimelineBoard(", "export const statusConfig:"]) expect(DB, name).toContain(name);
    // The drawers keep the old page's own layout rules (that class is display: contents here).
    expect(PAGE).toContain('<div className="schedule-crm-exact-live bb-sched-legacy">');
  });

  it("keeps the old schedule page's night map unless the light map is asked for", () => {
    expect(MAP).toContain("light = false,");
    expect(MAP).toContain("mapOptions={{ mapId: null, styles: SCHEDULE_ROUTE_NIGHT_STYLE }}");
    expect(MAP).toContain("if (light) map.setOptions({ styles: SCHEDULE_ROUTE_LIGHT_STYLE });");
    expect(CRM).toContain("<LeadflowScheduleMap jobs={filteredJobs as never[]}");
    expect(CRM).not.toContain("<LeadflowScheduleMap light");
  });
});
