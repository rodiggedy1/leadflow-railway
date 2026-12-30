// Baseboard Schedule (owner, 2026-12-17): the prototype's Schedule page (Baseboard v33.2: Schedule and Day Board tabs)
// with every function of the live schedule (/admin/schedule, LeadflowScheduleCRMExactLive.tsx) and the live Day Board
// (/admin/day-board, DayBoardExactLive.tsx). The data requests, buttons and actions are the same ones those pages use,
// and the customer drawer, team manager, calls panel, raise-issue dialog, route map, smart cards and Day Board drawer are
// their own components; only the layout and colours change. The checklist is in docs/claude/baseboard/PARITY.md and
// server/baseboardScheduleParity.test.ts fails if a function goes missing. The old pages are unchanged.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertCircle, AlertTriangle, Bell, Bot, ChevronDown, ChevronLeft, ChevronRight, Lock, MapPin, Navigation, Phone, RotateCcw, Search, Settings2, ShieldAlert, Sparkles, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import AdminPageGuard from "@/components/AdminPageGuard";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import { trpc } from "@/lib/trpc";
import { useOpsStream } from "@/hooks/useOpsStream";
import { triggerTestChime, useNewReplyNotifier } from "@/hooks/useNewReplyNotifier";
import LeadflowScheduleCallLogPanel from "@/components/LeadflowScheduleCallLogPanel";
import LeadflowScheduleIssueDialog from "@/components/LeadflowScheduleIssueDialog";
import { LeadflowScheduleMap } from "@/components/LeadflowScheduleMap";
import { SmartCard, SmartTags, SpotlightBar, TeamRiskBadge, useDaySmarts, type SmartCardInfo } from "@/components/ScheduleSmartCards";
import type { SpotlightKey } from "@shared/scheduleCardSignals";
import {
  ClientDrawer, TeamModal, addDays, customerName, dayLabel, driveLabel, frequency, service, timeLabel, todayStr,
  type Job, type Team,
} from "@/pages/LeadflowScheduleCRMExactLive";
import { DetailDrawer, LiveTimelineBoard, formatDateLabel, serviceTime, statusConfig, type LiveJob, type LiveStatus } from "@/pages/DayBoardExactLive";
import {
  DAY_BOARD_ACTIVE_STATUSES, DAY_BOARD_ISSUE_STATUSES, DAY_BOARD_STATUS_FILTERS, dayBoardLane, dayBoardStatusMatches,
  scheduleInitials, scheduleTabFromSearch, scheduleTeamVisible, type DayBoardStatusFilter, type ScheduleTab,
} from "@/baseboard/scheduleBoard";
import "@/baseboard/baseboard-schedule.css";

type Filter = "all" | "new" | "recurring" | "move";
type ScheduleBookingWithoutVisit = { bookingId: number; publicBookingNumber: string; customerName: string; address: string; serviceName: string; time: string; status: string; placeable: boolean };

/** A Booking CRM booking for this day that has no Schedule appointment yet (owner, 2026-12-30): shown, never hidden. */
function BookingWithoutVisitCard({ booking, placing, onPlace }: { booking: ScheduleBookingWithoutVisit; placing: boolean; onPlace: () => void }) {
  const [hour, minute] = booking.time.split(":").map(Number);
  const time = Number.isFinite(hour) && Number.isFinite(minute) ? `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}` : booking.time;
  return <article className="bb-sched-job is-conflict" data-booking-without-visit={booking.bookingId}>
    <div className="bb-sched-jobtop"><span className="bb-sched-avatar">{scheduleInitials(booking.customerName)}</span><span className="bb-sched-jobname">{booking.customerName}</span><strong>{time}</strong><span className="bb-sched-tag">{booking.publicBookingNumber}</span></div>
    <p>{booking.serviceName}</p>
    <small><MapPin size={11} />{booking.address || "Address unavailable"}</small>
    <span className="bb-sched-conflict"><AlertTriangle size={12} />{booking.placeable ? "Not on the schedule yet" : booking.status === "pending_payment" ? "Not on the schedule yet — waiting for the customer's payment" : "Not on the schedule yet — open it in Bookings"}</span>
    {booking.placeable && <div className="bb-sched-jobfoot"><span className="bb-sched-spacer" /><button type="button" disabled={placing} onClick={onPlace}>{placing ? "Putting on schedule…" : "Put on schedule ›"}</button></div>}
  </article>;
}

function ScheduleJobCard({ job, selected, locked, conflict, onSelect, smart }: { job: Job; selected: boolean; locked: boolean; conflict: boolean; onSelect: () => void; smart?: SmartCardInfo }) {
  const name = customerName(job);
  const kind = frequency(job);
  return <SmartCard smart={smart} customerNotes={job.customerNotes}>
    <article className={`bb-sched-job${smart?.health === "red" ? " is-risk" : ""}${selected ? " is-selected" : ""}${conflict ? " is-conflict" : ""}`} onClick={onSelect}>
      <div className="bb-sched-jobtop"><span className="bb-sched-avatar">{scheduleInitials(name)}</span><button type="button" className="bb-sched-jobname" onClick={event => { event.stopPropagation(); onSelect(); }}>{name}</button><strong>{timeLabel(job.serviceDateTime)}</strong><span className="bb-sched-tag">{kind}</span>{locked && <Lock size={12} aria-label="Locked" />}</div>
      <p>{service(job)}</p>
      <small><MapPin size={11} />{job.jobAddress || "Address unavailable"}</small>
      <SmartTags smart={smart} />
      {job.requestedTeam && <span className="bb-sched-request">Requested: {job.requestedTeam}</span>}
      {conflict && <span className="bb-sched-conflict"><AlertTriangle size={12} />Time conflict — review</span>}
      <div className="bb-sched-jobfoot"><span className="bb-sched-tag"><Navigation size={10} />{driveLabel(job.assignment?.driveTimeSecs)}</span><button type="button" onClick={event => { event.stopPropagation(); onSelect(); }}>Details ›</button></div>
    </article>
  </SmartCard>;
}

function ScheduleTeamGroup({ team, jobs, selectedJobId, lockedJobIds, conflictJobIds, onJobSelect, onTeamSelect, smarts }: { team: Team; jobs: Job[]; selectedJobId: number | null; lockedJobIds: Set<number>; conflictJobIds: Set<number>; onJobSelect: (job: Job) => void; onTeamSelect: (team: Team) => void; smarts: Map<number, SmartCardInfo> }) {
  const isOff = team.isArchived === 1 || team.workScheduleUnavailable || team.isActive !== 1;
  const teamDrive = jobs.reduce((sum, job) => sum + (job.assignment?.driveTimeSecs || 0), 0);
  const region = [team.regionTags || "", `${jobs.length} job${jobs.length === 1 ? "" : "s"}`, teamDrive ? `${Math.round(teamDrive / 60)}m driving` : "Route pending"].filter(Boolean).join(" · ");
  const issues = jobs.filter(job => conflictJobIds.has(job.id)).length;
  return <details className={`bb-sched-group${isOff ? " is-off" : ""}`} open>
    <summary><span className="bb-sched-teamdot" style={{ background: team.color || "#777b82" }}>{scheduleInitials(team.name)}</span><div><button type="button" className="bb-sched-teamname" onClick={event => { event.preventDefault(); onTeamSelect(team); }}>{team.name}</button><small>{region}</small></div>{issues > 0 && <span className="bb-sched-issue">{issues} issue</span>}<TeamRiskBadge count={jobs.filter(job => smarts.get(job.id)?.health === "red").length} /><span className="bb-sched-spacer" /><ChevronDown size={14} /></summary>
    {isOff && <div className="bb-sched-off">{team.overrideNote || "Off today (schedule)"}</div>}
    <div className="bb-sched-jobs">{jobs.length ? jobs.map(job => <ScheduleJobCard key={job.id} job={job} selected={selectedJobId === job.id} locked={lockedJobIds.has(job.id)} conflict={conflictJobIds.has(job.id)} onSelect={() => onJobSelect(job)} smart={smarts.get(job.id)} />) : <div className="bb-sched-empty">No jobs assigned</div>}</div>
  </details>;
}

/** The Schedule tab: the live schedule's data, buttons and actions (LeadflowScheduleCRMExactLive) in the prototype layout. */
function ScheduleRoutesTab({ date, setDate, tabs }: { date: string; setDate: (update: (value: string) => string) => void; tabs: ReactNode }) {
  const utils = trpc.useUtils();
  const [filter, setFilter] = useState<Filter>("all");
  const [teamFilter, setTeamFilter] = useState("all");
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [selectedTeam, setSelectedTeam] = useState<Team | null>(null);
  const [showTeams, setShowTeams] = useState(false);
  const [showCalls, setShowCalls] = useState(false);
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [suggestion, setSuggestion] = useState("");
  const [suggestAddress, setSuggestAddress] = useState("");
  const [issueJob, setIssueJob] = useState<Job | null>(null);
  const [spotlight, setSpotlight] = useState<SpotlightKey | null>(null);

  // Same requests as the live schedule page.
  const { data, isLoading } = trpc.leadflowSchedule.getSchedule.useQuery({ date }, { staleTime: 30_000, refetchOnWindowFocus: false });
  // Schedule = Booking CRM (owner, 2026-12-30): Booking CRM's bookings for this day that have no appointment yet.
  const { data: bookingsWithoutVisitData } = trpc.leadflowSchedule.bookingsWithoutVisit.useQuery({ date });
  // Every 30 seconds the day is read again, so a booking the AI makes or moves shows even if a live update was missed.
  useEffect(() => { const timer = window.setInterval(() => { void utils.leadflowSchedule.getSchedule.invalidate({ date }); void utils.leadflowSchedule.bookingsWithoutVisit.invalidate({ date }); }, 30_000); return () => window.clearInterval(timer); }, [date, utils]);
  const { data: jobLocks = [] } = trpc.leadflowSchedule.getJobLocks.useQuery({ date });
  const { data: analysisData, isFetching: analysisFetching } = trpc.leadflowSchedule.analyzeSchedule.useQuery({ date }, { enabled: showAnalysis, staleTime: 60_000 });
  const { data: dayIssues = [] } = trpc.leadflowScheduleCalls.getDayIssues.useQuery({ jobDate: date }, { refetchInterval: 30_000 });
  const { data: suggestionData, isFetching: suggestionFetching } = trpc.leadflowSchedule.suggestSlots.useQuery({ address: suggestAddress, date }, { enabled: suggestAddress.length > 5, staleTime: 60_000 });
  // Booking changes (staff, Instinct, a teammate) show straight away too (owner, 2026-12-25).
  useOpsStream({ onJobUpdate: () => utils.leadflowSchedule.getSchedule.invalidate({ date }), onBookingFunnelUpdate: () => utils.leadflowSchedule.getSchedule.invalidate({ date }) });

  const optimize = trpc.leadflowSchedule.optimizeDay.useMutation({ onSuccess: () => { utils.leadflowSchedule.getSchedule.invalidate({ date }); utils.leadflowSchedule.getJobLocks.invalidate({ date }); toast.success("Routes optimized"); }, onError: error => toast.error(error.message) });
  const reset = trpc.leadflowSchedule.resetOptimization.useMutation({ onSuccess: () => { utils.leadflowSchedule.getSchedule.invalidate({ date }); utils.leadflowSchedule.getJobLocks.invalidate({ date }); toast.success("Owned assignments and locks cleared"); }, onError: error => toast.error(error.message) });
  const rerunDistances = trpc.leadflowSchedule.rerunDistances.useMutation({ onSuccess: result => { utils.leadflowSchedule.getSchedule.invalidate({ date }); toast.success(result.message); }, onError: error => toast.error(error.message) });
  const lockJob = trpc.leadflowSchedule.lockJob.useMutation({ onSuccess: () => utils.leadflowSchedule.getJobLocks.invalidate({ date }), onError: error => toast.error(error.message) });
  // Booking CRM's bookings for this day that have no appointment yet: shown in Unassigned and counted (owner, 2026-12-30).
  const bookingsWithoutVisit = (bookingsWithoutVisitData ?? []) as ScheduleBookingWithoutVisit[];
  const placeBooking = trpc.settings.placeUnscheduledBookings.useMutation({
    onSuccess: result => { utils.leadflowSchedule.getSchedule.invalidate({ date }); utils.leadflowSchedule.bookingsWithoutVisit.invalidate({ date }); if (result.placed.length) toast.success("Put on the schedule"); else toast.error("This booking can't be placed — open it in Bookings"); },
    onError: error => toast.error(error.message),
  });

  const jobs = (data?.jobs ?? []) as Job[];
  const teams = (data?.teams ?? []) as Team[];
  const lockedJobIds = useMemo(() => new Set(jobLocks.map(lock => lock.leadflowJobId)), [jobLocks]);
  const activeJobs = useMemo(() => jobs.filter(job => job.bookingStatus !== "cancelled"), [jobs]);
  const filteredJobs = useMemo(() => activeJobs.filter(job => (filter === "all" || (filter === "new" && job.isNewClient) || (filter === "recurring" && job.isRecurring) || (filter === "move" && job.isMoveInOut)) && scheduleTeamVisible(teamFilter, job.assignment?.teamId ?? null)), [activeJobs, filter, teamFilter]);
  const counts = useMemo(() => ({ all: activeJobs.length + bookingsWithoutVisit.length, new: activeJobs.filter(job => job.isNewClient).length, recurring: activeJobs.filter(job => job.isRecurring).length, move: activeJobs.filter(job => job.isMoveInOut).length }), [activeJobs, bookingsWithoutVisit.length]);
  const grouped = useMemo(() => {
    const result = new Map<number | null, Job[]>();
    teams.forEach(team => result.set(team.id, []));
    result.set(null, []);
    // A job whose team is not in the list (the team was deleted) goes to Unassigned instead of disappearing.
    filteredJobs.forEach(job => (result.get(job.assignment?.teamId ?? null) ?? result.get(null))?.push(job));
    result.forEach(group => group.sort((a, b) => (a.serviceDateTime ? new Date(a.serviceDateTime).getTime() : Infinity) - (b.serviceDateTime ? new Date(b.serviceDateTime).getTime() : Infinity) || (a.assignment?.routeOrder ?? 999) - (b.assignment?.routeOrder ?? 999)));
    return result;
  }, [filteredJobs, teams]);
  // Same time-conflict rule as the live schedule page.
  const conflictJobIds = useMemo(() => {
    const conflicts = new Set<number>();
    grouped.forEach(group => group.forEach((job, index) => group.slice(index + 1).forEach(other => {
      if (!job.serviceDateTime || !other.serviceDateTime) return;
      const jobStart = new Date(job.serviceDateTime).getTime();
      const otherStart = new Date(other.serviceDateTime).getTime();
      const jobLength = Math.max(2, Number(job.serviceType?.match(/(\d+)\s*bed/i)?.[1] || 0)) * 3_600_000;
      const otherLength = Math.max(2, Number(other.serviceType?.match(/(\d+)\s*bed/i)?.[1] || 0)) * 3_600_000;
      if (jobStart < otherStart + otherLength && otherStart < jobStart + jobLength) { conflicts.add(job.id); conflicts.add(other.id); }
    })));
    return conflicts;
  }, [grouped]);
  const smarts = useDaySmarts(date, filteredJobs, spotlight);

  useEffect(() => { setSelectedJob(null); setShowAnalysis(false); }, [date]);
  const hasAssignments = Boolean(data?.hasAssignments);
  const assignedUnlocked = activeJobs.filter(job => job.assignment?.source !== "booking_default" && job.assignment?.teamId && !lockedJobIds.has(job.id));
  const currentTeamCount = teams.filter(team => team.isActive === 1 && !team.isArchived).length;
  const unassigned = grouped.get(null) || [];
  // Shown with the "All" route filter and the All / Unassigned team choice (they have no team yet).
  const shownWithoutVisit = filter === "all" && scheduleTeamVisible(teamFilter, null) ? bookingsWithoutVisit : [];
  const visibleTeams = teams.filter(team => (!team.isArchived || (grouped.get(team.id)?.length ?? 0) > 0) && scheduleTeamVisible(teamFilter, team.id));

  return <>
    <div className="bb-sched-head">
      <div><h1>Schedule</h1><div className="bb-sched-muted">Route planning, team availability and day-of assignments.</div></div>
      <div className="bb-sched-actions">
        <button type="button" onClick={() => setShowTeams(true)}><Settings2 size={14} />Teams</button>
        <button type="button" onClick={() => setShowCalls(true)}><Phone size={14} />Calls{dayIssues.length > 0 && <span className="bb-sched-counter">{dayIssues.length}</span>}</button>
        <button type="button" className="bb-sched-primary" disabled={optimize.isPending || activeJobs.length === 0} onClick={() => optimize.mutate({ date })}><Sparkles size={14} />{hasAssignments ? "Re-optimize" : "Optimize routes"}</button>
        <button type="button" className={showAnalysis ? "is-on" : ""} onClick={() => setShowAnalysis(value => !value)}><ShieldAlert size={14} />Analyze</button>
      </div>
    </div>
    {tabs}
    <div className="bb-sched-tools">
      <button type="button" aria-label="Previous day" onClick={() => setDate(value => addDays(value, -1))}><ChevronLeft size={14} /></button>
      <input type="date" aria-label="Choose date" value={date} onChange={event => { if (event.target.value) { const next = event.target.value; setDate(() => next); } }} />
      <button type="button" aria-label="Next day" onClick={() => setDate(value => addDays(value, 1))}><ChevronRight size={14} /></button>
      <button type="button" onClick={() => setDate(() => todayStr())}>Today</button>
      <span className="bb-sched-count">{dayLabel(date)} · {activeJobs.length + bookingsWithoutVisit.length} jobs · {currentTeamCount} teams</span>
      <span className="bb-sched-spacer" />
      {hasAssignments && <button type="button" disabled={reset.isPending || optimize.isPending} onClick={() => { if (window.confirm("Clear owned assignments and locks for this day? Jobs will remain unassigned until you assign or optimize them.")) reset.mutate({ date }); }}><RotateCcw size={13} />Reset</button>}
      {hasAssignments && <button type="button" disabled={rerunDistances.isPending || optimize.isPending} onClick={() => rerunDistances.mutate({ date })}><MapPin size={13} />Rerun Distances</button>}
      {assignedUnlocked.length > 0 && <button type="button" disabled={lockJob.isPending} onClick={async () => { for (const job of assignedUnlocked) await lockJob.mutateAsync({ jobId: job.id, date, teamId: job.assignment!.teamId, lockedPosition: job.assignment!.routeOrder ?? 0 }); toast.success(`Locked ${assignedUnlocked.length} job${assignedUnlocked.length === 1 ? "" : "s"}`); }}><Lock size={13} />Lock All</button>}
      <select aria-label="Team" value={teamFilter} onChange={event => setTeamFilter(event.target.value)}><option value="all">All teams</option>{teams.map(team => <option key={team.id} value={String(team.id)}>{team.name}</option>)}<option value="unassigned">Unassigned</option></select>
    </div>
    <div className="bb-sched-tools bb-sched-filters"><span>Filter routes:</span>{(["all", "new", "recurring", "move"] as Filter[]).map(value => <button type="button" key={value} className={filter === value ? "is-on" : ""} onClick={() => setFilter(value)}>{value === "all" ? "All" : value === "move" ? "Move In/Out" : value[0].toUpperCase() + value.slice(1)} <b>{counts[value]}</b></button>)}</div>
    <div className="bb-sched-spot"><SpotlightBar value={spotlight} counts={smarts.counts} onChange={setSpotlight} /></div>
    {showAnalysis && <section className="bb-sched-analysis"><header><span><ShieldAlert size={14} />Schedule Analysis</span><button type="button" aria-label="Close analysis" onClick={() => setShowAnalysis(false)}><X size={14} /></button></header>{analysisFetching ? <p><Bot size={14} />Analyzing the live schedule…</p> : analysisData ? <><p><Bot size={14} />{analysisData.aiSummary || "Live schedule analysis is ready for review."}</p><div>{analysisData.issues.length ? analysisData.issues.map((issue, index) => <article key={`${issue.code}-${index}`}><AlertTriangle size={14} /><span><b>{issue.title}</b><small>{issue.detail}</small></span></article>) : <article><AlertCircle size={14} /><span><b>No issues found</b><small>The selected day has no reported schedule conflicts.</small></span></article>}</div><footer>{analysisData.meta.totalJobs} jobs · {analysisData.meta.assignedJobs} assigned · {analysisData.meta.totalTeams} teams <span>{analysisData.counts.total} issues total</span></footer></> : <p><Bot size={14} />Open analysis to inspect the selected live schedule.</p>}</section>}
    <div className="bb-sched-find"><b><MapPin size={14} />Find best slot</b><input value={suggestion} onChange={event => setSuggestion(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && suggestion.trim()) setSuggestAddress(suggestion.trim()); }} placeholder="Enter customer address…" /><button type="button" disabled={!suggestion.trim() || suggestionFetching} onClick={() => setSuggestAddress(suggestion.trim())}><Search size={13} />{suggestionFetching ? "Searching…" : "Search"}</button></div>
    {suggestionData && <div className="bb-sched-slots"><b>Best slots for {suggestionData.geocodedAddress}</b>{suggestionData.slots.length ? suggestionData.slots.map((slot, index) => <span key={slot.teamId}><i style={{ background: slot.teamColor }} />{slot.teamName}<small>{slot.suggestedTimeMs ? new Date(slot.suggestedTimeMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Time pending"} · +{Math.round(slot.addedDriveSecs / 60)} min drive</small>{index === 0 && <em>Best fit</em>}</span>) : <p>No available teams for this date.</p>}</div>}
    <div className="bb-sched-workspace">
      <div className="bb-sched-list">{isLoading ? <BbLoadingRows label="Loading live schedule…" /> : <>
        {visibleTeams.map(team => <ScheduleTeamGroup key={team.id} team={team} jobs={grouped.get(team.id) || []} selectedJobId={selectedJob?.id ?? null} lockedJobIds={lockedJobIds} conflictJobIds={conflictJobIds} onJobSelect={setSelectedJob} onTeamSelect={item => { setSelectedTeam(item); setShowTeams(true); }} smarts={smarts.byJob} />)}
        {(unassigned.length > 0 || shownWithoutVisit.length > 0) && <details className="bb-sched-group bb-sched-unassigned" open><summary><span className="bb-sched-teamdot"><AlertCircle size={13} /></span><div><b>Unassigned ({unassigned.length + shownWithoutVisit.length})</b><small>Choose a team in the customer drawer, or optimize routes</small></div><span className="bb-sched-spacer" /><ChevronDown size={14} /></summary><div className="bb-sched-jobs">{shownWithoutVisit.map(booking => <BookingWithoutVisitCard key={`booking-${booking.bookingId}`} booking={booking} placing={placeBooking.isPending && placeBooking.variables?.bookingIds[0] === booking.bookingId} onPlace={() => placeBooking.mutate({ bookingIds: [booking.bookingId] })} />)}{unassigned.map(job => <ScheduleJobCard key={job.id} job={job} selected={selectedJob?.id === job.id} locked={lockedJobIds.has(job.id)} conflict={conflictJobIds.has(job.id)} onSelect={() => setSelectedJob(job)} smart={smarts.byJob.get(job.id)} />)}</div></details>}
        {!visibleTeams.length && !unassigned.length && !shownWithoutVisit.length && <div className="bb-sched-empty">No matching appointments</div>}
        <details className="bb-sched-group bb-sched-weekly"><summary><div><b>Weekly Team Schedule</b><small>Who is available on {dayLabel(date)}</small></div><span className="bb-sched-spacer" /><ChevronDown size={14} /></summary><div className="bb-sched-weeklist">{teams.filter(team => team.isActive === 1 && !team.isArchived).map(team => <span key={team.id}>{team.name}<b className={team.workScheduleUnavailable ? "is-off" : ""}>{team.workScheduleUnavailable ? "Off today" : "Available"}</b></span>)}</div></details>
      </>}</div>
      <div className="bb-sched-map">
        <div className="bb-sched-mapbar"><b><Navigation size={13} />Route map</b><span>{currentTeamCount} teams</span></div>
        {isLoading ? <div className="bb-sched-empty">Loading route map…</div> : <LeadflowScheduleMap light jobs={filteredJobs as never[]} teams={teams as never[]} selectedJobId={selectedJob?.id ?? null} onJobSelect={id => setSelectedJob(jobs.find(job => job.id === id) ?? null)} pinLooks={smarts.byJob} />}
      </div>
    </div>
    {/* The old schedule's class (display: contents here) keeps the drawer's and team manager's own layout rules. */}
    <div className="schedule-crm-exact-live bb-sched-legacy">
    {showTeams && <TeamModal teams={teams} selectedTeam={selectedTeam} onClose={() => { setShowTeams(false); setSelectedTeam(null); }} onChanged={() => { utils.leadflowSchedule.getTeams.invalidate(); utils.leadflowSchedule.getSchedule.invalidate({ date }); }} />}
    {showCalls && <LeadflowScheduleCallLogPanel open={showCalls} onClose={() => setShowCalls(false)} jobDate={date} />}
    {issueJob && <LeadflowScheduleIssueDialog open={Boolean(issueJob)} onClose={() => setIssueJob(null)} leadflowJobId={issueJob.id} jobDate={date} onCallFired={() => setShowCalls(true)} />}
    <ClientDrawer job={selectedJob} teams={teams} onClose={() => setSelectedJob(null)} onRaiseIssue={setIssueJob} />
    </div>
  </>;
}

/** The Day Board tab: the live Day Board's data, counts, timeline, removed list and drawer in the prototype layout. */
function ScheduleDayBoardTab({ date, setDate, tabs }: { date: string; setDate: (update: (value: string) => string) => void; tabs: ReactNode }) {
  const [selected, setSelected] = useState<LiveJob | null>(null);
  const [statusFilter, setStatusFilter] = useState<DayBoardStatusFilter>("All statuses");
  const [laneFilter, setLaneFilter] = useState("All teams");
  // Same key the Day Board uses, so "read" replies stay read on both pages.
  const [lastRead, setLastRead] = useState<Record<number, number>>(() => { try { return JSON.parse(localStorage.getItem("dayboard_last_read") ?? "{}"); } catch { return {}; } });
  const { data: jobs, isLoading, isFetching } = trpc.leadflowJobs.dayBoard.useQuery({ date }, { staleTime: 30_000, refetchInterval: 60_000, refetchIntervalInBackground: false, retry: false, throwOnError: false });
  const allJobs = (jobs ?? []) as LiveJob[];
  const activeJobs = useMemo(() => allJobs.filter(job => job.bookingStatus !== "rescheduled" && job.bookingStatus !== "cancelled"), [allJobs]);
  const removedJobs = useMemo(() => allJobs.filter(job => job.bookingStatus === "rescheduled" || job.bookingStatus === "cancelled"), [allJobs]);
  const jobIds = useMemo(() => allJobs.map(job => job.id), [allJobs]);
  const { data: unreadReplies } = trpc.leadflowJobs.dayBoardUnreadReplies.useQuery({ leadflowJobIds: jobIds }, { enabled: jobIds.length > 0, refetchInterval: 60_000, staleTime: 55_000, retry: false, throwOnError: false });
  const unreadJobIds = useMemo(() => new Set((unreadReplies ?? []).filter(reply => reply.latestReplyAt > (lastRead[reply.leadflowJobId] ?? 0)).map(reply => reply.leadflowJobId)), [lastRead, unreadReplies]);
  useNewReplyNotifier(unreadJobIds, allJobs);
  useEffect(() => { const handler = (event: KeyboardEvent) => event.key === "Escape" && setSelected(null); window.addEventListener("keydown", handler); return () => window.removeEventListener("keydown", handler); }, []);
  useEffect(() => { setSelected(null); }, [date]);
  const lanes = useMemo(() => Array.from(new Set(activeJobs.map(dayBoardLane))).sort(), [activeJobs]);
  const laneJobs = useMemo(() => activeJobs.filter(job => laneFilter === "All teams" || dayBoardLane(job) === laneFilter), [activeJobs, laneFilter]);
  const shownJobs = useMemo(() => laneJobs.filter(job => dayBoardStatusMatches(job.jobStatus, statusFilter)), [laneJobs, statusFilter]);
  // Same counts as the Day Board (for the chosen team).
  const stats = useMemo(() => ({
    total: laneJobs.length,
    active: laneJobs.filter(job => DAY_BOARD_ACTIVE_STATUSES.includes(job.jobStatus ?? "")).length,
    issues: laneJobs.filter(job => DAY_BOARD_ISSUE_STATUSES.includes(job.jobStatus ?? "")).length,
    done: laneJobs.filter(job => job.jobStatus === "completed").length,
    smsFailed: laneJobs.reduce((count, job) => count + job.timeline.filter(event => event.status === "failed").length, 0),
  }), [laneJobs]);
  const dateRail = useMemo(() => [-1, 0, 1, 2, 3].map(offset => addDays(date, offset)), [date]);
  const markRead = useCallback((jobId: number) => setLastRead(previous => { const next = { ...previous, [jobId]: Date.now() }; try { localStorage.setItem("dayboard_last_read", JSON.stringify(next)); } catch {} return next; }), []);
  const counts: Array<[string, string | number, string]> = [["Total", stats.total, "#26362b"], ["Active", stats.active, "#458294"], ["Issues", stats.issues, "#b67843"], ["Done", stats.done, "#49845c"], ["SMS failed", stats.smsFailed, "#b4544f"]];

  return <>
    <div className="bb-sched-head">
      <div><h1>Schedule</h1><div className="bb-sched-muted">Monitor every team and appointment throughout the day.</div></div>
    </div>
    {tabs}
    <div className="bb-sched-dbtools">
      <button type="button" aria-label="Previous day" onClick={() => setDate(value => addDays(value, -1))}><ChevronLeft size={14} /></button>
      {dateRail.map(item => <button type="button" key={item} className={item === date ? "is-on" : ""} onClick={() => setDate(() => item)}>{formatDateLabel(item)}</button>)}
      <button type="button" aria-label="Next day" onClick={() => setDate(value => addDays(value, 1))}><ChevronRight size={14} /></button>
      <input type="date" aria-label="Choose service date" value={date} onChange={event => { if (event.target.value) { const next = event.target.value; setDate(() => next); } }} />
      <span className="bb-sched-spacer" />
      <select aria-label="Status" value={statusFilter} onChange={event => setStatusFilter(event.target.value as DayBoardStatusFilter)}>{DAY_BOARD_STATUS_FILTERS.map(item => <option key={item}>{item}</option>)}</select>
      <select aria-label="Team" value={laneFilter} onChange={event => setLaneFilter(event.target.value)}><option>All teams</option>{lanes.map(item => <option key={item}>{item}</option>)}</select>
      <button type="button" onClick={() => void triggerTestChime()}><Bell size={13} />Test sound</button>
    </div>
    <div className="bb-sched-dbstats">{counts.map(([label, value, color]) => <div className="bb-sched-dbstat" key={label}><small>{label}</small><b style={{ color }}>{isLoading ? "—" : value}</b></div>)}<div className="bb-sched-dbzone">{formatDateLabel(date)} · Eastern time{isFetching ? " · Updating…" : ""}</div></div>
    <div className="bb-sched-board">{isLoading ? <BbLoadingRows label="Loading Day Board…" /> : activeJobs.length === 0 ? <div className="bb-sched-empty">No jobs on {formatDateLabel(date)}.</div> : shownJobs.length === 0 ? <div className="bb-sched-empty">No appointments match your filters.</div> : <LiveTimelineBoard jobs={shownJobs} date={date} selected={selected} unreadJobIds={unreadJobIds} select={setSelected} />}</div>
    {removedJobs.length > 0 && <section className="bb-sched-removed"><header><XCircle size={13} />Removed from Schedule <b>{removedJobs.length}</b></header>{removedJobs.map(job => <button type="button" key={job.id} onClick={() => setSelected(job)}><div><strong>{job.customerName ?? "Client"}</strong><span>{(job.jobAddress ?? "—").split(",")[0]}</span></div><time>{serviceTime(job)}</time><span>{job.cleanerName?.split(" ")[0] ?? job.teamName ?? "—"}</span><b className={job.bookingStatus === "rescheduled" ? "is-rescheduled" : ""}>{job.bookingStatus === "rescheduled" ? "Rescheduled" : "Cancelled"}</b><ChevronRight size={13} /></button>)}</section>}
    <footer className="bb-sched-legend">{(Object.keys(statusConfig) as LiveStatus[]).map(status => <span key={status}><i style={{ background: statusConfig[status].color }} />{statusConfig[status].label}</span>)}<em><i />SMS health bar</em></footer>
    {selected && <DetailDrawer job={selected} close={() => setSelected(null)} unread={unreadJobIds.has(selected.id)} markRead={markRead} />}
  </>;
}

function ScheduleTabs({ tab, onTab }: { tab: ScheduleTab; onTab: (tab: ScheduleTab) => void }) {
  return <div className="bb-sched-tabs" role="tablist">{([["schedule", "Schedule"], ["day-board", "Day Board"]] as Array<[ScheduleTab, string]>).map(([key, label]) => <button type="button" role="tab" aria-selected={tab === key} key={key} className={tab === key ? "is-on" : ""} onClick={() => onTab(key)}>{label}</button>)}</div>;
}

export function BaseboardSchedulePage() {
  const [tab, setTab] = useState<ScheduleTab>(() => scheduleTabFromSearch(typeof window === "undefined" ? "" : window.location.search));
  const [date, setDateValue] = useState(todayStr);
  const setDate = useCallback((update: (value: string) => string) => setDateValue(value => update(value)), []);
  const chooseTab = useCallback((next: ScheduleTab) => {
    setTab(next);
    try { window.history.replaceState(window.history.state, "", next === "day-board" ? `${window.location.pathname}?tab=day-board` : window.location.pathname); } catch {}
  }, []);
  const tabs = <ScheduleTabs tab={tab} onTab={chooseTab} />;
  return <BbShell active="schedule">
    <div className={`bb-sched${tab === "day-board" ? " bb-sched-is-board" : ""}`}>
      {tab === "schedule" ? <ScheduleRoutesTab date={date} setDate={setDate} tabs={tabs} /> : <ScheduleDayBoardTab date={date} setDate={setDate} tabs={tabs} />}
    </div>
  </BbShell>;
}

export default function BaseboardSchedule() {
  return <AdminPageGuard pageId="field-management"><BaseboardSchedulePage /></AdminPageGuard>;
}
