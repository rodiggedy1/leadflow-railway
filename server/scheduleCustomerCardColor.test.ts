import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const cssPath = "client/src/pages/schedule-crm-exact-live.css";
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), "utf8");
const baselineCommit = "166ab595dfd7730dad3da1b6ba5ab03fc767c918";
const baselineCss = execFileSync("git", ["show", `${baselineCommit}:${cssPath}`], { cwd: root, encoding: "utf8" });

const newColorBlock = `/* All customer cards share the same brown surface, independent of job or interaction state. */
.schedule-crm-exact-live .scr-job-card,
.schedule-crm-exact-live .scr-job-card:hover,
.schedule-crm-exact-live .scr-job-card.is-selected,
.schedule-crm-exact-live .scr-job-card.is-conflict { background: #2b201e; }

`;

const protectedBaselineHashes: Record<string, string> = {
  "client/src/pages/LeadflowScheduleCRMExactLive.tsx": "2b0c38bd4bc1f8b729928d2d9fe6a31a8ec1ec1acfa8a87a82cbc643908bb6c3",
  "client/src/components/LeadflowScheduleMap.tsx": "40fc78dd10c7de5f7d37d3248493d2e2ec449d9495bf56562ceb510c5f9a6886",
  "server/leadflowScheduleRouter.ts": "04dee4e6e8a5716afaa1e762e0f54ba5aeddd7078c5748255aa1fc997a22a605",
  "server/leadflowScheduleAssignmentDefaults.ts": "e1e77768e24889430e528f2dc5ec21329694d45f81edd431be5e0ccdcbec585a",
  "server/leadflowScheduleCallsRouter.ts": "216340489c7e6eec9afacfb94ff006e212e4abab9ef17e5e4c45117af713be61",
  "client/src/pages/schedule-crm-review.css": "59f71a787bf16a65613ed34510191c02c88fef0a870313a7a9061995f6a84ce4",
  "client/src/pages/schedule-card-density.css": "4f8c41a718be0c1bdb2913082e099cfcaca161d3c47a81f3be472e818b2a644f",
  "client/src/pages/schedule-palette-balance.css": "5bd60ecd8d1ac06e17fe229a3467e98ba39622675f630ce29fa50a7657f5c154",
  "client/src/pages/schedule-identity-portraits.css": "b9007109671acdd6ee1742f1c5945c3c526019c9aea26c00889d54a673b096c3",
  "client/src/pages/schedule-leads-cohesion.css": "d11781b01c593d501bcf680ee5821ece83c54c8637e92f57c041a873abfbf255",
};

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
/**
 * Owner-approved later change (2026-12-11, customer drawer shows the old schedule's history, calls and messages):
 * these exact [now, before] edits are put back before the hash check, so every other line stays pinned.
 */
const approvedClientProfileChanges: Record<string, Array<[string, string]>> = {
 "client/src/pages/LeadflowScheduleCRMExactLive.tsx": [
  [
   "  ChevronRight,\n  Crown,\n",
   "  ChevronRight,\n"
  ],
  [
   "import { trpc } from \"@/lib/trpc\";\nimport ScheduleClientHistory from \"@/components/ScheduleClientHistory\";\n",
   "import { trpc } from \"@/lib/trpc\";\n"
  ],
  [
   "  checklistItems?: string | null;\n  jobTotalCents?: number | null;\n",
   "  checklistItems?: string | null;\n"
  ],
  [
   "  });\n  const profileQuery = trpc.leadflowSchedule.clientProfile.useQuery({ jobId: job?.id ?? 0 }, { enabled: Boolean(job), staleTime: 60_000, refetchOnWindowFocus: false });\n",
   "  });\n"
  ],
  [
   "  const name = customerName(job);\n  const profile = profileQuery.data && profileQuery.data.jobId === job.id ? profileQuery.data : null;\n  const history = profile?.history ?? job.clientHistory ?? null;\n  const size = [job.bedrooms ? `${job.bedrooms} bed` : null, job.bathrooms ? `${job.bathrooms} bath` : null].filter(Boolean).join(\" · \");\n",
   "  const name = customerName(job);\n  const history = job.clientHistory;\n"
  ],
  [
   "      <aside className=\"scr-client-drawer\" onClick={event => event.stopPropagation()} aria-label=\"Customer schedule profile\">\n        <header><div className=\"scr-client-identity\"><CustomerPortrait name={name} detail /><div><span className=\"scr-overline\">CLIENT PROFILE</span><h2>{name}{profile?.isVip && <span className=\"scr-vip-badge\"><Crown />VIP</span>}</h2><p><MapPin size={13} />{job.jobAddress || \"Address unavailable\"}</p></div></div><button type=\"button\" aria-label=\"Close customer profile\" onClick={onClose}><X /></button></header>\n",
   "      <aside className=\"scr-client-drawer\" onClick={event => event.stopPropagation()} aria-label=\"Customer schedule profile\">\n        <header><div className=\"scr-client-identity\"><CustomerPortrait name={name} detail /><div><span className=\"scr-overline\">CLIENT PROFILE</span><h2>{name}</h2><p><MapPin size={13} />{job.jobAddress || \"Address unavailable\"}</p></div></div><button type=\"button\" aria-label=\"Close customer profile\" onClick={onClose}><X /></button></header>\n"
  ],
  [
   "          <section className=\"scr-client-stats\"><div><b>{history?.totalBookings ?? \"—\"}</b><span>Cleanings</span></div><div><b>{history ? `$${history.lifetimeValue.toLocaleString()}` : \"—\"}</b><span>Lifetime</span></div><div><b>{history ? `$${history.avgPrice}` : \"—\"}</b><span>Avg / visit</span></div><div><b>{history?.usualTeam || job.assignment?.teamName || \"—\"}</b><span>Usual team</span></div></section>\n          <section><h3><CalendarDays />This Job</h3><div className=\"scr-detail-grid\"><article><label>Service</label><b>{service(job)}</b></article><article><label>Scheduled</label><b>{dateTimeLabel(job.serviceDateTime)}</b></article><article><label>Frequency</label><b>{frequency(job)}</b></article><article><label>Team</label><b>{job.assignment?.teamName || \"Unassigned\"}</b></article>{size && <article><label>Size</label><b>{size}</b></article>}{job.jobTotalCents != null && job.jobTotalCents > 0 && <article><label>Revenue</label><b className=\"scr-revenue\">${(job.jobTotalCents / 100).toLocaleString(\"en-US\", { minimumFractionDigits: job.jobTotalCents % 100 ? 2 : 0, maximumFractionDigits: 2 })}</b></article>}</div></section>\n",
   "          <section className=\"scr-client-stats\"><div><b>{history?.totalBookings ?? \"—\"}</b><span>Cleanings</span></div><div><b>{history ? `$${history.lifetimeValue.toLocaleString()}` : \"—\"}</b><span>Lifetime</span></div><div><b>{history ? `$${history.avgPrice}` : \"—\"}</b><span>Avg / visit</span></div><div><b>{history?.usualTeam || job.assignment?.teamName || \"—\"}</b><span>Usual team</span></div></section>\n          <section><h3><CalendarDays />This Job</h3><div className=\"scr-detail-grid\"><article><label>Service</label><b>{service(job)}</b></article><article><label>Scheduled</label><b>{dateTimeLabel(job.serviceDateTime)}</b></article><article><label>Frequency</label><b>{frequency(job)}</b></article><article><label>Team</label><b>{job.assignment?.teamName || \"Unassigned\"}</b></article></div></section>\n"
  ],
  [
   "          {(job.customerNotes || job.staffNotes || job.adminNotes || checklist.length > 0) && <section><h3><FileText />Notes & checklist</h3>{job.customerNotes && <div className=\"scr-note-card\"><label>Customer notes</label><p>{job.customerNotes}</p></div>}{job.staffNotes && <div className=\"scr-note-card\"><label>Staff notes</label><p>{job.staffNotes}</p></div>}{job.adminNotes && <div className=\"scr-note-card\"><label>Admin notes</label><p>{job.adminNotes}</p></div>}{checklist.length > 0 && <div className=\"scr-checklist\">{checklist.map((item, index) => <span key={`${item.text}-${index}`}>{item.checked ? \"✓\" : \"○\"} {item.text}</span>)}</div>}</section>}\n",
   "          {(job.customerNotes || job.staffNotes || job.adminNotes || checklist.length > 0) && <section><h3><FileText />Notes & checklist</h3>{job.customerNotes && <div className=\"scr-note-card\"><label>Customer notes</label><p>{job.customerNotes}</p></div>}{job.staffNotes && <div className=\"scr-note-card\"><label>Staff notes</label><p>{job.staffNotes}</p></div>}{job.adminNotes && <div className=\"scr-note-card\"><label>Admin notes</label><p>{job.adminNotes}</p></div>}{checklist.length > 0 && <div className=\"scr-checklist\">{checklist.map((item, index) => <span key={`${item.text}-${index}`}>{item.checked ? \"✓\" : \"○\"} {item.text}</span>)}</div>}</section>}\n          {job.recentCalls && job.recentCalls.length > 0 && <section><h3><Phone />Recent calls</h3>{job.recentCalls.map((call, index) => <div className=\"scr-call-card\" key={`${call.step}-${index}`}><b>{call.step.replaceAll(\"_\", \" \")} <i>{call.outcome}</i></b><p>{call.transcript || call.summary || \"No call summary available.\"}</p></div>)}</section>}\n"
  ],
  [
   "          {history?.aiMemoryBullets && history.aiMemoryBullets.length > 0 && <section><h3><Sparkles />AI memory</h3><ul className=\"scr-memory\">{history.aiMemoryBullets.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></section>}\n          {profile ? <ScheduleClientHistory profile={profile} />\n            : profileQuery.isError ? <section><p className=\"scr-profile-state\">Customer history couldn't be loaded. Close and open the customer again.</p></section>\n            : <section><p className=\"scr-profile-state\">Loading customer history…</p></section>}\n",
   "          {history?.aiMemoryBullets && history.aiMemoryBullets.length > 0 && <section><h3><Sparkles />AI memory</h3><ul className=\"scr-memory\">{history.aiMemoryBullets.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></section>}\n"
  ]
 ],
 "server/leadflowScheduleRouter.ts": [
  [
   "import { bookingTeamDefault, readBookingAssignmentsForSchedule } from \"./leadflowScheduleAssignmentDefaults\";\nimport { readScheduleClientProfile } from \"./scheduleClientProfile\";\n",
   "import { bookingTeamDefault, readBookingAssignmentsForSchedule } from \"./leadflowScheduleAssignmentDefaults\";\n"
  ],
  [
   "    }),\n\n  /** The customer drawer's history, calls and messages for one job (owner, 2026-12-11). Reads only. */\n  clientProfile: agentProcedure\n    .input(z.object({ jobId: z.number().int().positive() }))\n    .query(async ({ input }) => readScheduleClientProfile(await requireDb(), input.jobId)),\n",
   "    }),\n"
  ]
 ]
};
/**
 * Owner-approved later change (2026-12-11, smart schedule cards step 1: tags, quick look, Spotlight, team badge and the
 * restyled route map): these [now, before] edits are put back first, then the drawer changes above.
 */
const approvedSmartCardChanges: Record<string, Array<[string, string]>> = {
 "client/src/pages/LeadflowScheduleCRMExactLive.tsx": [
  [
   "import { LeadflowScheduleMap } from \"@/components/LeadflowScheduleMap\";\nimport { SmartCard, SmartTags, SpotlightBar, TeamRiskBadge, useDaySmarts, type SmartCardInfo } from \"@/components/ScheduleSmartCards\";\nimport type { SpotlightKey } from \"@shared/scheduleCardSignals\";\nimport \"./operations-crm-review.css\";\n",
   "import { LeadflowScheduleMap } from \"@/components/LeadflowScheduleMap\";\nimport \"./operations-crm-review.css\";\n"
  ],
  [
   "\nfunction LiveJobCard({ job, selected, locked, conflict, onSelect, smart }: { job: Job; selected: boolean; locked: boolean; conflict: boolean; onSelect: () => void; smart?: SmartCardInfo }) {\n  const name = customerName(job);\n",
   "\nfunction LiveJobCard({ job, selected, locked, conflict, onSelect }: { job: Job; selected: boolean; locked: boolean; conflict: boolean; onSelect: () => void }) {\n  const name = customerName(job);\n"
  ],
  [
   "  return (\n    <SmartCard smart={smart} customerNotes={job.customerNotes}>\n    <button className={`scr-job-card ${selected ? \"is-selected\" : \"\"} ${conflict ? \"is-conflict\" : \"\"}`} type=\"button\" onClick={onSelect}>\n",
   "  return (\n    <button className={`scr-job-card ${selected ? \"is-selected\" : \"\"} ${conflict ? \"is-conflict\" : \"\"}`} type=\"button\" onClick={onSelect}>\n"
  ],
  [
   "      <span className=\"scr-job-person\"><CustomerPortrait name={name} /><span className=\"scr-job-person-name\">{name}</span></span>\n      <span className=\"scr-job-context\"><span className=\"scr-job-service\">{service(job)}</span><span className=\"scr-job-address\"><MapPin size={12} />{job.jobAddress || \"Address unavailable\"}</span><SmartTags smart={smart} />{job.requestedTeam && <span className=\"scr-request\">Requested: {job.requestedTeam}</span>}{conflict && <span className=\"scr-conflict\"><AlertTriangle size={12} />Time conflict — review</span>}</span>\n      <span className=\"scr-job-timing\"><span className=\"scr-job-card-top\"><GripVertical size={14} /><time>{timeLabel(job.serviceDateTime)}</time><span className={`scr-job-tag ${tagClass}`}>{kind}</span>{locked && <Lock size={12} />}</span></span>\n",
   "      <span className=\"scr-job-person\"><CustomerPortrait name={name} /><span className=\"scr-job-person-name\">{name}</span></span>\n      <span className=\"scr-job-context\"><span className=\"scr-job-service\">{service(job)}</span><span className=\"scr-job-address\"><MapPin size={12} />{job.jobAddress || \"Address unavailable\"}</span>{job.requestedTeam && <span className=\"scr-request\">Requested: {job.requestedTeam}</span>}{conflict && <span className=\"scr-conflict\"><AlertTriangle size={12} />Time conflict — review</span>}</span>\n      <span className=\"scr-job-timing\"><span className=\"scr-job-card-top\"><GripVertical size={14} /><time>{timeLabel(job.serviceDateTime)}</time><span className={`scr-job-tag ${tagClass}`}>{kind}</span>{locked && <Lock size={12} />}</span></span>\n"
  ],
  [
   "    </button>\n    </SmartCard>\n  );\n",
   "    </button>\n  );\n"
  ],
  [
   "\nfunction TeamRoute({ team, jobs, selectedJobId, lockedJobIds, conflictJobIds, onJobSelect, onTeamSelect, smarts }: { team: Team; jobs: Job[]; selectedJobId: number | null; lockedJobIds: Set<number>; conflictJobIds: Set<number>; onJobSelect: (job: Job) => void; onTeamSelect: (team: Team) => void; smarts: Map<number, SmartCardInfo> }) {\n  const isOff = team.isArchived === 1 || team.workScheduleUnavailable || team.isActive !== 1;\n",
   "\nfunction TeamRoute({ team, jobs, selectedJobId, lockedJobIds, conflictJobIds, onJobSelect, onTeamSelect }: { team: Team; jobs: Job[]; selectedJobId: number | null; lockedJobIds: Set<number>; conflictJobIds: Set<number>; onJobSelect: (job: Job) => void; onTeamSelect: (team: Team) => void }) {\n  const isOff = team.isArchived === 1 || team.workScheduleUnavailable || team.isActive !== 1;\n"
  ],
  [
   "      {isOff && <div className=\"scr-team-banner\"><Calendar size={12} />{team.overrideNote || \"Off today (schedule)\"}</div>}\n      <header><i className=\"scr-team-avatar\" style={{ background: team.color || \"#777b82\" }}>{initials(team.name)}</i><button type=\"button\" onClick={() => onTeamSelect(team)}>{team.name}</button>{conflictJobIds.size > 0 && jobs.some(job => conflictJobIds.has(job.id)) && <span className=\"scr-team-alert\">{jobs.filter(job => conflictJobIds.has(job.id)).length} issue</span>}<TeamRiskBadge count={jobs.filter(job => smarts.get(job.id)?.health === \"red\").length} /><ChevronDown size={14} /></header>\n      <p>{region}</p>\n",
   "      {isOff && <div className=\"scr-team-banner\"><Calendar size={12} />{team.overrideNote || \"Off today (schedule)\"}</div>}\n      <header><i className=\"scr-team-avatar\" style={{ background: team.color || \"#777b82\" }}>{initials(team.name)}</i><button type=\"button\" onClick={() => onTeamSelect(team)}>{team.name}</button>{conflictJobIds.size > 0 && jobs.some(job => conflictJobIds.has(job.id)) && <span className=\"scr-team-alert\">{jobs.filter(job => conflictJobIds.has(job.id)).length} issue</span>}<ChevronDown size={14} /></header>\n      <p>{region}</p>\n"
  ],
  [
   "      <p>{region}</p>\n      <div className=\"scr-team-jobs\">{jobs.length ? jobs.map(job => <LiveJobCard key={job.id} job={job} selected={selectedJobId === job.id} locked={lockedJobIds.has(job.id)} conflict={conflictJobIds.has(job.id)} onSelect={() => onJobSelect(job)} smart={smarts.get(job.id)} />) : <div className=\"scr-empty-team\">No jobs assigned</div>}</div>\n    </section>\n",
   "      <p>{region}</p>\n      <div className=\"scr-team-jobs\">{jobs.length ? jobs.map(job => <LiveJobCard key={job.id} job={job} selected={selectedJobId === job.id} locked={lockedJobIds.has(job.id)} conflict={conflictJobIds.has(job.id)} onSelect={() => onJobSelect(job)} />) : <div className=\"scr-empty-team\">No jobs assigned</div>}</div>\n    </section>\n"
  ],
  [
   "  const [issueJob, setIssueJob] = useState<Job | null>(null);\n  const [spotlight, setSpotlight] = useState<SpotlightKey | null>(null);\n\n",
   "  const [issueJob, setIssueJob] = useState<Job | null>(null);\n\n"
  ],
  [
   "  }, [grouped]);\n  const smarts = useDaySmarts(date, filteredJobs, spotlight);\n\n",
   "  }, [grouped]);\n\n"
  ],
  [
   "      <section className=\"scr-filter-bar\"><span>Filter routes:</span>{([\"all\", \"new\", \"recurring\", \"move\"] as Filter[]).map(value => <button type=\"button\" key={value} className={filter === value ? \"is-active\" : \"\"} onClick={() => setFilter(value)}>{value === \"all\" ? \"All\" : value === \"move\" ? \"Move In/Out\" : value[0].toUpperCase() + value.slice(1)} <b>{counts[value]}</b></button>)}</section>\n      <SpotlightBar value={spotlight} counts={smarts.counts} onChange={setSpotlight} />\n      {showAnalysis && <section className=\"scr-analysis\"><header><span><ShieldAlert />Schedule Analysis</span><button type=\"button\" onClick={() => setShowAnalysis(false)}><X /></button></header>{analysisFetching ? <p><Bot />Analyzing the live schedule…</p> : analysisData ? <><p><Bot />{analysisData.aiSummary || \"Live schedule analysis is ready for review.\"}</p><div>{analysisData.issues.length ? analysisData.issues.map((issue, index) => <article key={`${issue.code}-${index}`}><AlertTriangle /><span><b>{issue.title}</b><small>{issue.detail}</small></span><ChevronDown /></article>) : <article><AlertCircle /><span><b>No issues found</b><small>The selected day has no reported schedule conflicts.</small></span></article>}</div><footer>{analysisData.meta.totalJobs} jobs · {analysisData.meta.assignedJobs} assigned · {analysisData.meta.totalTeams} teams <span>{analysisData.counts.total} issues total</span></footer></> : <p><Bot />Open analysis to inspect the selected live schedule.</p>}</section>}\n",
   "      <section className=\"scr-filter-bar\"><span>Filter routes:</span>{([\"all\", \"new\", \"recurring\", \"move\"] as Filter[]).map(value => <button type=\"button\" key={value} className={filter === value ? \"is-active\" : \"\"} onClick={() => setFilter(value)}>{value === \"all\" ? \"All\" : value === \"move\" ? \"Move In/Out\" : value[0].toUpperCase() + value.slice(1)} <b>{counts[value]}</b></button>)}</section>\n      {showAnalysis && <section className=\"scr-analysis\"><header><span><ShieldAlert />Schedule Analysis</span><button type=\"button\" onClick={() => setShowAnalysis(false)}><X /></button></header>{analysisFetching ? <p><Bot />Analyzing the live schedule…</p> : analysisData ? <><p><Bot />{analysisData.aiSummary || \"Live schedule analysis is ready for review.\"}</p><div>{analysisData.issues.length ? analysisData.issues.map((issue, index) => <article key={`${issue.code}-${index}`}><AlertTriangle /><span><b>{issue.title}</b><small>{issue.detail}</small></span><ChevronDown /></article>) : <article><AlertCircle /><span><b>No issues found</b><small>The selected day has no reported schedule conflicts.</small></span></article>}</div><footer>{analysisData.meta.totalJobs} jobs · {analysisData.meta.assignedJobs} assigned · {analysisData.meta.totalTeams} teams <span>{analysisData.counts.total} issues total</span></footer></> : <p><Bot />Open analysis to inspect the selected live schedule.</p>}</section>}\n"
  ],
  [
   "      {suggestionData && <section className=\"scr-live-slots\"><b>Best slots for {suggestionData.geocodedAddress}</b>{suggestionData.slots.length ? suggestionData.slots.map((slot, index) => <span key={slot.teamId}><i style={{ background: slot.teamColor }} />{slot.teamName}<small>{slot.suggestedTimeMs ? new Date(slot.suggestedTimeMs).toLocaleTimeString([], { hour: \"numeric\", minute: \"2-digit\" }) : \"Time pending\"} · +{Math.round(slot.addedDriveSecs / 60)} min drive</small>{index === 0 && <em>Best fit</em>}</span>) : <p>No available teams for this date.</p>}</section>}\n      <section className=\"scr-schedule-main\">{isLoading ? <div className=\"scr-live-loading\">Loading live schedule…</div> : <div className=\"scr-route-stack\">{teams.filter(team => !team.isArchived || (grouped.get(team.id)?.length ?? 0) > 0).map(team => <TeamRoute key={team.id} team={team} jobs={grouped.get(team.id) || []} selectedJobId={selectedJob?.id ?? null} lockedJobIds={lockedJobIds} conflictJobIds={conflictJobIds} onJobSelect={setSelectedJob} onTeamSelect={team => { setSelectedTeam(team); setShowTeams(true); }} smarts={smarts.byJob} />)}{(grouped.get(null) || []).length > 0 && <section className=\"scr-unassigned\"><header><AlertCircle />Unassigned ({(grouped.get(null) || []).length})</header>{(grouped.get(null) || []).map(job => <LiveJobCard key={job.id} job={job} selected={selectedJob?.id === job.id} locked={lockedJobIds.has(job.id)} conflict={conflictJobIds.has(job.id)} onSelect={() => setSelectedJob(job)} smart={smarts.byJob.get(job.id)} />)}</section>}<section className=\"scr-weekly\"><header><CalendarDays />Weekly Team Schedule <ChevronDown /></header><div>{teams.filter(team => team.isActive === 1 && !team.isArchived).map(team => <span key={team.id}>{team.name}<b>{team.workScheduleUnavailable ? \"Off today\" : \"Available\"}</b></span>)}</div></section></div>}\n        <aside className=\"scr-map-panel\"><header><span><Navigation />Route map</span><b>{currentTeamCount} teams</b></header><div className=\"scr-map-grid schedule-crm-live-map\">{isLoading ? <div className=\"scr-live-map-loading\">Loading route map…</div> : <LeadflowScheduleMap jobs={filteredJobs as never[]} teams={teams as never[]} selectedJobId={selectedJob?.id ?? null} onJobSelect={id => setSelectedJob(jobs.find(job => job.id === id) ?? null)} pinLooks={smarts.byJob} />}</div></aside></section>\n    </section>\n",
   "      {suggestionData && <section className=\"scr-live-slots\"><b>Best slots for {suggestionData.geocodedAddress}</b>{suggestionData.slots.length ? suggestionData.slots.map((slot, index) => <span key={slot.teamId}><i style={{ background: slot.teamColor }} />{slot.teamName}<small>{slot.suggestedTimeMs ? new Date(slot.suggestedTimeMs).toLocaleTimeString([], { hour: \"numeric\", minute: \"2-digit\" }) : \"Time pending\"} · +{Math.round(slot.addedDriveSecs / 60)} min drive</small>{index === 0 && <em>Best fit</em>}</span>) : <p>No available teams for this date.</p>}</section>}\n      <section className=\"scr-schedule-main\">{isLoading ? <div className=\"scr-live-loading\">Loading live schedule…</div> : <div className=\"scr-route-stack\">{teams.filter(team => !team.isArchived || (grouped.get(team.id)?.length ?? 0) > 0).map(team => <TeamRoute key={team.id} team={team} jobs={grouped.get(team.id) || []} selectedJobId={selectedJob?.id ?? null} lockedJobIds={lockedJobIds} conflictJobIds={conflictJobIds} onJobSelect={setSelectedJob} onTeamSelect={team => { setSelectedTeam(team); setShowTeams(true); }} />)}{(grouped.get(null) || []).length > 0 && <section className=\"scr-unassigned\"><header><AlertCircle />Unassigned ({(grouped.get(null) || []).length})</header>{(grouped.get(null) || []).map(job => <LiveJobCard key={job.id} job={job} selected={selectedJob?.id === job.id} locked={lockedJobIds.has(job.id)} conflict={conflictJobIds.has(job.id)} onSelect={() => setSelectedJob(job)} />)}</section>}<section className=\"scr-weekly\"><header><CalendarDays />Weekly Team Schedule <ChevronDown /></header><div>{teams.filter(team => team.isActive === 1 && !team.isArchived).map(team => <span key={team.id}>{team.name}<b>{team.workScheduleUnavailable ? \"Off today\" : \"Available\"}</b></span>)}</div></section></div>}\n        <aside className=\"scr-map-panel\"><header><span><Navigation />Route map</span><b>{currentTeamCount} teams</b></header><div className=\"scr-map-grid schedule-crm-live-map\">{isLoading ? <div className=\"scr-live-map-loading\">Loading route map…</div> : <LeadflowScheduleMap jobs={filteredJobs as never[]} teams={teams as never[]} selectedJobId={selectedJob?.id ?? null} onJobSelect={id => setSelectedJob(jobs.find(job => job.id === id) ?? null)} />}</div></aside></section>\n    </section>\n"
  ]
 ],
 "client/src/components/LeadflowScheduleMap.tsx": [
  [
   "import { useCallback, useEffect, useRef } from \"react\";\nimport { MapView } from \"@/components/Map\";\n",
   "import { useCallback, useRef } from \"react\";\nimport { MapView } from \"@/components/Map\";\n"
  ],
  [
   "    routeOrder: number;\n    driveTimeSecs?: number | null;\n  } | null;\n",
   "    routeOrder: number;\n  } | null;\n"
  ],
  [
   "};\n\n/** Smart cards (owner-approved 2026-12-11): pin fill by the card's health; dimmed when Spotlight hides the card. */\nexport type LeadflowScheduleMapPinLook = { health: \"green\" | \"amber\" | \"red\"; dimmed: boolean };\nconst HEALTH_FILL = { green: \"#3fb27f\", amber: \"#e7a33e\", red: \"#e5484d\" } as const;\nconst LONG_LEG_SECONDS = 30 * 60;\nconst LONG_LEG_RED = \"#e5484d\";\n\nfunction pinIcon(teamColor: string, look: LeadflowScheduleMapPinLook | undefined, isSelected: boolean): google.maps.Symbol {\n  if (!look) return { path: google.maps.SymbolPath.CIRCLE, scale: isSelected ? 18 : 14, fillColor: teamColor, fillOpacity: 1, strokeColor: \"white\", strokeWeight: 2 };\n  return { path: google.maps.SymbolPath.CIRCLE, scale: isSelected ? 17 : 13, fillColor: HEALTH_FILL[look.health], fillOpacity: 1, strokeColor: teamColor, strokeWeight: isSelected ? 5 : 4 };\n}\n\nfunction pinLabelColor(look: LeadflowScheduleMapPinLook | undefined): string {\n  return !look || look.health === \"red\" ? \"white\" : \"#141414\";\n}\n\n/** A small \"42 min\" pill for a long drive, drawn as an image so it reads on the dark map. */\nfunction legLabelIcon(minutes: number): google.maps.Icon {\n  const text = `${minutes} min`;\n  const width = 12 + text.length * 7;\n  const svg = `<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"${width}\" height=\"20\"><rect x=\"0.5\" y=\"0.5\" width=\"${width - 1}\" height=\"19\" rx=\"9.5\" fill=\"#3a1416\" stroke=\"${LONG_LEG_RED}\"/><text x=\"${width / 2}\" y=\"14\" text-anchor=\"middle\" font-family=\"Inter,Arial,sans-serif\" font-size=\"11\" font-weight=\"700\" fill=\"#ffb0b2\">${text}</text></svg>`;\n  return { url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`, anchor: new google.maps.Point(width / 2, 10) };\n}\n\n",
   "};\n\n"
  ],
  [
   "  onJobSelect,\n  pinLooks,\n}: {\n",
   "  onJobSelect,\n}: {\n"
  ],
  [
   "  onJobSelect: (id: number) => void;\n  pinLooks?: Map<number, LeadflowScheduleMapPinLook>;\n}) {\n",
   "  onJobSelect: (id: number) => void;\n}) {\n"
  ],
  [
   "  const infoWindowRef = useRef<google.maps.InfoWindow | null>(null);\n  // Smart cards: the job pins and route legs, so pin colours and Spotlight dimming update without redrawing the map.\n  const pinLooksRef = useRef(pinLooks);\n  pinLooksRef.current = pinLooks;\n  const jobPinsRef = useRef(new Map<number, { marker: google.maps.Marker; teamColor: string; isSelected: boolean; labelText: string }>());\n  const legsRef = useRef<Array<{ jobId: number; line: google.maps.Polyline; label: google.maps.Marker | null }>>([]);\n  const restyle = useCallback(() => {\n    const looks = pinLooksRef.current;\n    jobPinsRef.current.forEach((pin, jobId) => {\n      const look = looks?.get(jobId);\n      pin.marker.setIcon(pinIcon(pin.teamColor, look, pin.isSelected));\n      pin.marker.setLabel({ text: pin.labelText, color: pinLabelColor(look), fontSize: \"11px\", fontWeight: \"bold\" });\n      pin.marker.setOpacity(look?.dimmed ? 0.28 : 1);\n    });\n    legsRef.current.forEach(leg => {\n      const dimmed = Boolean(looks?.get(leg.jobId)?.dimmed);\n      const icons = leg.line.get(\"icons\") as google.maps.IconSequence[] | undefined;\n      if (icons?.[0]?.icon) leg.line.setOptions({ icons: [{ ...icons[0], icon: { ...icons[0].icon, strokeOpacity: dimmed ? 0.2 : 0.9 } }] });\n      leg.label?.setOpacity(dimmed ? 0.3 : 1);\n    });\n  }, []);\n  useEffect(() => { restyle(); }, [pinLooks, restyle]);\n\n",
   "  const infoWindowRef = useRef<google.maps.InfoWindow | null>(null);\n\n"
  ],
  [
   "    polylinesRef.current = [];\n    jobPinsRef.current = new Map();\n    legsRef.current = [];\n\n",
   "    polylinesRef.current = [];\n\n"
  ],
  [
   "      const team = teams.find(candidate => candidate.id === teamId);\n      const home = team?.homeLat && team.homeLng ? new google.maps.LatLng(team.homeLat, team.homeLng) : null;\n      // Stops are kept in route order, and the dashed legs are drawn once every stop of the team is placed, so a\n      // long drive's red leg and minutes always sit between the right two stops.\n      const stops: Array<google.maps.LatLng | null> = teamJobs.map(() => null);\n      let pending = teamJobs.filter(job => Boolean(job.jobAddress)).length;\n      const drawLegs = () => {\n        let previous = home;\n        teamJobs.forEach((job, index) => {\n          const position = stops[index];\n          if (!position) return;\n          if (previous) {\n            const seconds = job.assignment?.driveTimeSecs ?? 0;\n            const isLong = seconds >= LONG_LEG_SECONDS;\n            const legColor = isLong ? LONG_LEG_RED : color;\n            const line = new google.maps.Polyline({\n              path: [previous, position],\n              geodesic: true,\n              strokeOpacity: 0,\n              icons: [{ icon: { path: \"M 0,-1 0,1\", strokeColor: legColor, strokeOpacity: 0.9, strokeWeight: isLong ? 3.5 : 3, scale: 3 }, offset: \"0\", repeat: \"11px\" }],\n              map,\n              zIndex: isLong ? 3 : 2,\n            });\n            polylinesRef.current.push(line);\n            let label: google.maps.Marker | null = null;\n            if (isLong) {\n              const middle = new google.maps.LatLng((previous.lat() + position.lat()) / 2, (previous.lng() + position.lng()) / 2);\n              label = new google.maps.Marker({ position: middle, map, icon: legLabelIcon(Math.round(seconds / 60)), clickable: false, zIndex: 8 });\n              markersRef.current.push(label);\n            }\n            legsRef.current.push({ jobId: job.id, line, label });\n          }\n          previous = position;\n        });\n        restyle();\n      };\n\n",
   "      const team = teams.find(candidate => candidate.id === teamId);\n      const routePoints: google.maps.LatLng[] = [];\n      if (team?.homeLat && team.homeLng) {\n        routePoints.push(new google.maps.LatLng(team.homeLat, team.homeLng));\n      }\n\n"
  ],
  [
   "        geocoder.geocode({ address: job.jobAddress }, (results, status) => {\n          pending -= 1;\n          if (status !== \"OK\" || !results?.[0]) {\n",
   "        geocoder.geocode({ address: job.jobAddress }, (results, status) => {\n          if (status !== \"OK\" || !results?.[0]) {\n"
  ],
  [
   "          if (status !== \"OK\" || !results?.[0]) {\n            if (pending === 0) drawLegs();\n            maybeFitBounds();\n",
   "          if (status !== \"OK\" || !results?.[0]) {\n            maybeFitBounds();\n"
  ],
  [
   "          hasPoints = true;\n          stops[index] = position;\n          const isSelected = job.id === selectedJobId;\n",
   "          hasPoints = true;\n          routePoints.push(position);\n          const isSelected = job.id === selectedJobId;\n"
  ],
  [
   "          const isSelected = job.id === selectedJobId;\n          const look = pinLooksRef.current?.get(job.id);\n          const marker = new google.maps.Marker({\n",
   "          const isSelected = job.id === selectedJobId;\n          const marker = new google.maps.Marker({\n"
  ],
  [
   "              text: String(index + 1),\n              color: pinLabelColor(look),\n              fontSize: \"11px\",\n",
   "              text: String(index + 1),\n              color: \"white\",\n              fontSize: \"11px\",\n"
  ],
  [
   "            },\n            icon: pinIcon(color, look, isSelected),\n            zIndex: isSelected ? 10 : 5,\n",
   "            },\n            icon: {\n              path: google.maps.SymbolPath.CIRCLE,\n              scale: isSelected ? 18 : 14,\n              fillColor: color,\n              fillOpacity: 1,\n              strokeColor: \"white\",\n              strokeWeight: 2,\n            },\n            zIndex: isSelected ? 10 : 5,\n"
  ],
  [
   "          });\n          jobPinsRef.current.set(job.id, { marker, teamColor: color, isSelected, labelText: String(index + 1) });\n          marker.addListener(\"click\", () => {\n",
   "          });\n          marker.addListener(\"click\", () => {\n"
  ],
  [
   "          markersRef.current.push(marker);\n          if (pending === 0) drawLegs();\n          maybeFitBounds();\n",
   "          markersRef.current.push(marker);\n          if (routePoints.length >= 2) {\n            const polyline = new google.maps.Polyline({\n              path: routePoints.slice(-2),\n              geodesic: true,\n              strokeColor: color,\n              strokeOpacity: 0.7,\n              strokeWeight: 3,\n              map,\n            });\n            polylinesRef.current.push(polyline);\n          }\n          maybeFitBounds();\n"
  ],
  [
   "          });\n          const look = pinLooksRef.current?.get(job.id);\n          if (look) {\n            marker.setIcon({ path: google.maps.SymbolPath.CIRCLE, scale: 10, fillColor: HEALTH_FILL[look.health], fillOpacity: 1, strokeColor: \"#9ca3af\", strokeWeight: 3 });\n            marker.setOpacity(look.dimmed ? 0.28 : 1);\n          }\n          markersRef.current.push(marker);\n",
   "          });\n          markersRef.current.push(marker);\n"
  ],
  [
   "    }\n  }, [jobs, onJobSelect, restyle, selectedJobId, teams]);\n\n",
   "    }\n  }, [jobs, onJobSelect, selectedJobId, teams]);\n\n"
  ]
 ],
 "server/leadflowScheduleRouter.ts": [
  [
   "import { readScheduleClientProfile } from \"./scheduleClientProfile\";\nimport { readScheduleDaySignals } from \"./scheduleDaySignals\";\n\n",
   "import { readScheduleClientProfile } from \"./scheduleClientProfile\";\n\n"
  ],
  [
   "    .query(async ({ input }) => readScheduleClientProfile(await requireDb(), input.jobId)),\n\n  /** Smart cards: the facts behind each job card's tags, for the whole day in one lookup (owner, 2026-12-11). Reads only. */\n  daySignals: agentProcedure\n    .input(z.object({ date: dateInput }))\n    .query(async ({ input }) => readScheduleDaySignals(await requireDb(), input.date)),\n\n",
   "    .query(async ({ input }) => readScheduleClientProfile(await requireDb(), input.jobId)),\n\n"
  ]
 ]
};
/** Schedule risk check (owner-approved 2026-12-11): undone first, before the smart-card and client-profile changes. */
const approvedRiskCheckChanges: Record<string, Array<[string, string]>> = {
 "server/leadflowScheduleRouter.ts": [
  [
   "import { adminAgentProcedure, agentProcedure, router } from \"./_core/trpc\";\n",
   "import { agentProcedure, router } from \"./_core/trpc\";\n"
  ],
  [
   "import { readScheduleDaySignals } from \"./scheduleDaySignals\";\nimport { runScheduleRiskCheck } from \"./scheduleRiskCheck\";\n",
   "import { readScheduleDaySignals } from \"./scheduleDaySignals\";\n"
  ],
  [
   "    .query(async ({ input }) => readScheduleDaySignals(await requireDb(), input.date)),\n\n  /** Schedule risk check (owner, 2026-12-11): tests the cancellation-risk signals against the past year. Admins only; reads only. */\n  riskCheck: adminAgentProcedure\n    .mutation(async () => runScheduleRiskCheck(await requireDb())),\n",
   "    .query(async ({ input }) => readScheduleDaySignals(await requireDb(), input.date)),\n"
  ]
 ]
};
/** Smart cards part B (owner-approved 2026-12-11): undone first, before the risk-check, smart-card and client-profile changes. */
const approvedRiskCardChanges: Record<string, Array<[string, string]>> = {
 "server/leadflowScheduleRouter.ts": [
  [
   "import { runScheduleRiskCheck } from \"./scheduleRiskCheck\";\nimport { readOverdueRegulars, readScheduleDayRisk } from \"./scheduleRiskToday\";\n",
   "import { runScheduleRiskCheck } from \"./scheduleRiskCheck\";\n"
  ],
  [
   "  riskCheck: adminAgentProcedure\n    .mutation(async () => runScheduleRiskCheck(await requireDb())),\n\n  /** Smart cards part B (owner, 2026-12-11): the \"may leave\" score for each appointment on the day. Reads only. */\n  dayRisk: agentProcedure\n    .input(z.object({ date: dateInput }))\n    .query(async ({ input }) => readScheduleDayRisk(await requireDb(), input.date)),\n\n  /** Smart cards part B (owner, 2026-12-11): regular customers who are overdue today, with their next appointment. Reads only. */\n  overdueRegulars: agentProcedure\n    .query(async () => readOverdueRegulars(await requireDb())),\n",
   "  riskCheck: adminAgentProcedure\n    .mutation(async () => runScheduleRiskCheck(await requireDb())),\n"
  ]
 ]
};
/** What LeadFlow remembers (owner-approved 2026-12-17): Launch27 team requests and confirmation-call notes. Undone first. */
const approvedVisitMemoryChanges: Record<string, Array<[string, string]>> = {
 "client/src/pages/LeadflowScheduleCRMExactLive.tsx": [
  [
   "import type { SpotlightKey } from \"@shared/scheduleCardSignals\";\nimport { confirmationNotesLine, requestedTeamStatus, type ConfirmationCallNotes } from \"@shared/visitMemory\";\n",
   "import type { SpotlightKey } from \"@shared/scheduleCardSignals\";\n"
  ],
  [
   "\n/** Launch27 team request (owner, 2026-12-17): red with the assigned team when it does not match, as on the old schedule. */\nfunction RequestedTeam({ requested, assigned }: { requested?: string | null; assigned?: string | null }) {\n  const status = requestedTeamStatus(requested, assigned);\n  if (!status) return null;\n  return <span className={`scr-request is-${status}`} title={status === \"mismatch\" ? `Requested ${requested}, assigned to ${assigned}` : `Requested ${requested} in Launch27`}>Requested: {requested}{status === \"mismatch\" && ` · assigned to ${assigned}`}</span>;\n}\n\n/** Confirmation-call notes for this visit (owner, 2026-12-17): display only, never copied anywhere. */\nfunction ConfirmationNotes({ notes }: { notes?: ConfirmationCallNotes | null }) {\n  const line = confirmationNotesLine(notes);\n  return line ? <span className=\"scr-confirm-notes\" title={line}><Phone size={11} />{line}</span> : null;\n}\n\n",
   "\n"
  ],
  [
   "      <span className=\"scr-job-person\"><CustomerPortrait name={name} /><span className=\"scr-job-person-name\">{name}</span></span>\n      <span className=\"scr-job-context\"><span className=\"scr-job-service\">{service(job)}</span><span className=\"scr-job-address\"><MapPin size={12} />{job.jobAddress || \"Address unavailable\"}</span><SmartTags smart={smart} /><RequestedTeam requested={job.requestedTeam} assigned={job.assignment?.teamName} /><ConfirmationNotes notes={smart?.signals?.confirmationNotes} />{conflict && <span className=\"scr-conflict\"><AlertTriangle size={12} />Time conflict — review</span>}</span>\n",
   "      <span className=\"scr-job-person\"><CustomerPortrait name={name} /><span className=\"scr-job-person-name\">{name}</span></span>\n      <span className=\"scr-job-context\"><span className=\"scr-job-service\">{service(job)}</span><span className=\"scr-job-address\"><MapPin size={12} />{job.jobAddress || \"Address unavailable\"}</span><SmartTags smart={smart} />{job.requestedTeam && <span className=\"scr-request\">Requested: {job.requestedTeam}</span>}{conflict && <span className=\"scr-conflict\"><AlertTriangle size={12} />Time conflict — review</span>}</span>\n"
  ],
  [
   "\nfunction ClientDrawer({ job, teams, onClose, onRaiseIssue, smart }: { job: Job | null; teams: Team[]; onClose: () => void; onRaiseIssue: (job: Job) => void; smart?: SmartCardInfo }) {\n",
   "\nfunction ClientDrawer({ job, teams, onClose, onRaiseIssue }: { job: Job | null; teams: Team[]; onClose: () => void; onRaiseIssue: (job: Job) => void }) {\n"
  ],
  [
   "          <section className=\"scr-client-stats\"><div><b>{history?.totalBookings ?? \"—\"}</b><span>Cleanings</span></div><div><b>{history ? `$${history.lifetimeValue.toLocaleString()}` : \"—\"}</b><span>Lifetime</span></div><div><b>{history ? `$${history.avgPrice}` : \"—\"}</b><span>Avg / visit</span></div><div><b>{history?.usualTeam || job.assignment?.teamName || \"—\"}</b><span>Usual team</span></div></section>\n          <section><h3><CalendarDays />This Job</h3><div className=\"scr-detail-grid\"><article><label>Service</label><b>{service(job)}</b></article><article><label>Scheduled</label><b>{dateTimeLabel(job.serviceDateTime)}</b></article><article><label>Frequency</label><b>{frequency(job)}</b></article><article><label>Team</label><b>{job.assignment?.teamName || \"Unassigned\"}</b></article>{job.requestedTeam && <article><label>Requested team</label><b><RequestedTeam requested={job.requestedTeam} assigned={job.assignment?.teamName} /></b></article>}{size && <article><label>Size</label><b>{size}</b></article>}{confirmationNotesLine(smart?.signals?.confirmationNotes) && <article className=\"scr-confirm-notes-article\"><label>Confirmation call</label><b><ConfirmationNotes notes={smart?.signals?.confirmationNotes} /></b></article>}{job.jobTotalCents != null && job.jobTotalCents > 0 && <article><label>Revenue</label><b className=\"scr-revenue\">${(job.jobTotalCents / 100).toLocaleString(\"en-US\", { minimumFractionDigits: job.jobTotalCents % 100 ? 2 : 0, maximumFractionDigits: 2 })}</b></article>}</div></section>\n",
   "          <section className=\"scr-client-stats\"><div><b>{history?.totalBookings ?? \"—\"}</b><span>Cleanings</span></div><div><b>{history ? `$${history.lifetimeValue.toLocaleString()}` : \"—\"}</b><span>Lifetime</span></div><div><b>{history ? `$${history.avgPrice}` : \"—\"}</b><span>Avg / visit</span></div><div><b>{history?.usualTeam || job.assignment?.teamName || \"—\"}</b><span>Usual team</span></div></section>\n          <section><h3><CalendarDays />This Job</h3><div className=\"scr-detail-grid\"><article><label>Service</label><b>{service(job)}</b></article><article><label>Scheduled</label><b>{dateTimeLabel(job.serviceDateTime)}</b></article><article><label>Frequency</label><b>{frequency(job)}</b></article><article><label>Team</label><b>{job.assignment?.teamName || \"Unassigned\"}</b></article>{size && <article><label>Size</label><b>{size}</b></article>}{job.jobTotalCents != null && job.jobTotalCents > 0 && <article><label>Revenue</label><b className=\"scr-revenue\">${(job.jobTotalCents / 100).toLocaleString(\"en-US\", { minimumFractionDigits: job.jobTotalCents % 100 ? 2 : 0, maximumFractionDigits: 2 })}</b></article>}</div></section>\n"
  ],
  [
   "    {issueJob && <LeadflowScheduleIssueDialog open={Boolean(issueJob)} onClose={() => setIssueJob(null)} leadflowJobId={issueJob.id} jobDate={date} onCallFired={() => setShowCalls(true)} />}\n    <ClientDrawer job={selectedJob} teams={teams} onClose={() => setSelectedJob(null)} onRaiseIssue={setIssueJob} smart={selectedJob ? smarts.byJob.get(selectedJob.id) : undefined} />\n",
   "    {issueJob && <LeadflowScheduleIssueDialog open={Boolean(issueJob)} onClose={() => setIssueJob(null)} leadflowJobId={issueJob.id} jobDate={date} onCallFired={() => setShowCalls(true)} />}\n    <ClientDrawer job={selectedJob} teams={teams} onClose={() => setSelectedJob(null)} onRaiseIssue={setIssueJob} />\n"
  ]
 ],
 "server/leadflowScheduleRouter.ts": [
  [
   "import { readScheduleDaySignals } from \"./scheduleDaySignals\";\nimport { launch27RequestedTeams } from \"./visitMemoryService\";\n",
   "import { readScheduleDaySignals } from \"./scheduleDaySignals\";\n"
  ],
  [
   "      const bookingIds = Array.from(new Set(jobs.flatMap(job => job.bookingId == null ? [] : [job.bookingId])));\n      const [assignments, availability, bookingAssignmentsById, requestedTeams] = await Promise.all([\n",
   "      const bookingIds = Array.from(new Set(jobs.flatMap(job => job.bookingId == null ? [] : [job.bookingId])));\n      const [assignments, availability, bookingAssignmentsById] = await Promise.all([\n"
  ],
  [
   "        readBookingAssignmentsForSchedule(db, bookingIds),\n        // The team the customer asked for in Launch27, as the old schedule showed it (owner, 2026-12-17). Reads only.\n        launch27RequestedTeams(db, jobs.map(job => job.launch27BookingId)),\n",
   "        readBookingAssignmentsForSchedule(db, bookingIds),\n"
  ],
  [
   "          isRecurring: Boolean(job.frequency && !/one.?time/i.test(job.frequency)),\n          requestedTeam: job.launch27BookingId != null ? requestedTeams.byBooking.get(job.launch27BookingId) ?? null : null,\n",
   "          isRecurring: Boolean(job.frequency && !/one.?time/i.test(job.frequency)),\n          requestedTeam: null,\n"
  ]
 ],
 "client/src/pages/schedule-palette-balance.css": [
  [
   "}\n\n/* Team requests and confirmation-call notes (owner, 2026-12-17): red when the requested team is not the assigned one. */\n.scr-request.is-mismatch {\n  color: var(--scr-palette-coral, #dc6b5c);\n  font-weight: 600;\n}\n\n.scr-confirm-notes {\n  display: block;\n  min-width: 0;\n  overflow: hidden;\n  color: #9fb8d6;\n  font-size: 10px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scr-confirm-notes svg {\n  width: 11px;\n  height: 11px;\n  margin-right: 4px;\n  vertical-align: -2px;\n}\n\n.scr-detail-grid .scr-confirm-notes-article {\n  grid-column: 1 / -1;\n}\n\n.scr-detail-grid .scr-confirm-notes {\n  font-size: 11px;\n  white-space: normal;\n}\n",
   "}\n"
  ]
 ]
};
const withoutApprovedChanges = (relativePath: string, source: string) => [approvedVisitMemoryChanges, approvedRiskCardChanges, approvedRiskCheckChanges, approvedSmartCardChanges, approvedClientProfileChanges].reduce((current, changes) => (changes[relativePath] ?? []).reduce((text, [now, before]) => {
  expect(text.split(now).length - 1, `${relativePath}: approved change present exactly once`).toBe(1);
  return text.replace(now, () => before);
}, current), source);

describe("Schedule customer-card color-only override", () => {
  it("covers normal, hover, selected, and conflict card states with the same scoped brown", () => {
    const css = read(cssPath);
    expect(css.match(new RegExp(newColorBlock.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))).toHaveLength(1);

    const rule = newColorBlock.slice(newColorBlock.indexOf(".schedule-crm-exact-live"));
    const [selectorText, declarationText] = rule.slice(0, -1).split(" {");
    expect(selectorText.split(",\n")).toEqual([
      ".schedule-crm-exact-live .scr-job-card",
      ".schedule-crm-exact-live .scr-job-card:hover",
      ".schedule-crm-exact-live .scr-job-card.is-selected",
      ".schedule-crm-exact-live .scr-job-card.is-conflict",
    ]);
    expect(declarationText.trim()).toBe("background: #2b201e; }");
  });

  it("has no color override properties beyond the one background declaration", () => {
    const rule = newColorBlock.slice(newColorBlock.indexOf(".schedule-crm-exact-live"));
    const declaration = rule.slice(rule.indexOf("{") + 1, rule.lastIndexOf("}"));
    expect(declaration.match(/[\w-]+\s*:/g)).toEqual(["background:"]);
    expect(declaration.trim()).toBe("background: #2b201e;");
  });

  it("removes exactly the new block back to the pinned CSS baseline and preserves protected sources", () => {
    const css = read(cssPath);
    expect(css.replace(newColorBlock, "")).toBe(baselineCss);

    for (const [relativePath, expectedHash] of Object.entries(protectedBaselineHashes)) {
      expect(sha256(withoutApprovedChanges(relativePath, read(relativePath))), relativePath).toBe(expectedHash);
    }
  });
});
