// Metrics — Baseboard design (prototype v33.2, owner-approved 2026-12-17).
// Top: the prototype's daily briefing, filled with real data from existing read-only endpoints.
// Below: every section of the previous Metrics page (range buttons, refresh, KPIs, charts, funnel, sources table,
// AI growth alerts, job types, operational health), same queries and same numbers, restyled in Baseboard.
import { useMemo, useState } from "react";
import AdminPageGuard from "@/components/AdminPageGuard";
import { trpc } from "@/lib/trpc";
import {
  Area, AreaChart, Bar, CartesianGrid, Cell, ComposedChart, Legend, Line, LineChart, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { BbShell } from "@/baseboard/BbShell";
import {
  BbActivityRow, BbBigNumber, BbButton, BbCard, BbCountRow, BbEmpty, BbError, BbLinkRow, BbPageIntro, BbProgress,
  BbSegmented, BbSkeleton, BbStatTile, BbValue, BbValueRow, bbChartTheme,
} from "@/baseboard/components";
import {
  BASEBOARD_SAMPLE_FIGURES as SAMPLE, easternIsoDate, easternLongDate, easternTime, eventLabel, firstName, formatCents,
  formatDollars, greetingFor, plural, splitOperations, todaySources,
} from "@/baseboard/metricsToday";
import { COMMAND_CHAT_HREF } from "@/baseboard/shellModel";

// Range label → API range key (unchanged from the previous Metrics page)
const RANGES = ["Today", "7 days", "30 days", "90 days", "12 months"] as const;
type RangeLabel = typeof RANGES[number];
const RANGE_MAP: Record<RangeLabel, string> = { "Today": "today", "7 days": "7d", "30 days": "30d", "90 days": "90d", "12 months": "12m" };

const QUIET = { retry: false, throwOnError: false } as const;
const SAMPLE_TITLE = "Sample figure — not connected to live data yet";

type DashboardOverview = {
  jobs: Array<{ jobStatus: string | null }>;
  metrics: { jobsToday: number; scheduledValueCents: number; newLeads: number; unrespondedLeads: number };
  activities: Array<{ id: number; eventType: string | null; title: string | null; body: string | null; createdAt: string | Date }>;
};

// ── Today (prototype layout) ─────────────────────────────────────────────
// Owner (2026-12-18): Performance comes first on the page. The greeting stays at the top ("intro"); today's cards,
// attention list, AI workforce and latest activity ("today") move below Performance. Both parts read the same
// cached queries, so splitting them adds no requests.
function TodayBriefing({ part }: { part: "intro" | "today" }) {
  const now = new Date();
  const date = easternIsoDate(now);
  const me = trpc.agents.me.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const overviewQuery = trpc.leadflowJobs.dashboardOverview.useQuery({ date }, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const bookingsQuery = trpc.bookings.todayStats.useQuery(undefined, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const todayQuery = trpc.metrics.getOverview.useQuery({ range: "today" }, { ...QUIET, staleTime: 5 * 60_000 });
  const inboxQuery = trpc.leads.getUnansweredCsCount.useQuery(undefined, { ...QUIET, staleTime: 60_000, refetchInterval: 60_000 });

  const overview = overviewQuery.data as DashboardOverview | undefined;
  const metrics = overview?.metrics;
  const ops = splitOperations(overview?.jobs ?? []);
  const bookings = bookingsQuery.data as { bookedCount: number; bookedRevenue: number } | undefined;
  const sources = todaySources(((todayQuery.data as { sources?: Array<{ source: string; leads: number; booked: number }> } | undefined)?.sources) ?? []);
  const unanswered = (inboxQuery.data as { count?: number } | undefined)?.count;
  const name = firstName((me.data as { name?: string } | null | undefined)?.name);
  const opsLoading = overviewQuery.isLoading;
  const opsError = overviewQuery.isError;
  const aiPct = Math.round((SAMPLE.aiHandledAutonomously / SAMPLE.aiActions) * 100);

  if (part === "intro") return (
      <BbPageIntro
        date={`${easternLongDate(now)} · Daily briefing`}
        title={`${greetingFor(now)}${name ? `, ${name}` : ""}.`}
        brief={opsLoading ? <BbSkeleton width={420} /> : opsError ? "Today's schedule could not be loaded. Here's how the business is doing and what needs your attention." : `Your team has ${plural(metrics?.jobsToday ?? 0, "cleaning")} on the schedule today. Here's how the business is doing and what needs your attention.`}
        action={<BbButton href={COMMAND_CHAT_HREF}>♧ Morning meeting</BbButton>}
      />
  );

  return (
    <>
      <div className="bb-section-head">
        <div>
          <h2 className="bb-section-title">Today</h2>
          <p className="bb-brief">Today's schedule, sales and what needs your attention.</p>
        </div>
      </div>

      <div className="bb-grid4">
        <BbStatTile
          href="/admin/schedule"
          label="Scheduled revenue"
          value={<BbValue loading={opsLoading} error={opsError}>{formatCents(metrics?.scheduledValueCents ?? 0)}</BbValue>}
          sub={<BbValue loading={opsLoading} error={opsError}>{plural(metrics?.jobsToday ?? 0, "appointment")} today ↗</BbValue>}
        />
        <BbStatTile
          href="/admin/bookings"
          label="New bookings"
          value={<BbValue loading={bookingsQuery.isLoading} error={bookingsQuery.isError}>{bookings?.bookedCount ?? 0}</BbValue>}
          sub={<BbValue loading={bookingsQuery.isLoading} error={bookingsQuery.isError}>{formatDollars(bookings?.bookedRevenue ?? 0)} booked today ↗</BbValue>}
        />
        <BbStatTile
          href="/admin/leads"
          label="New leads"
          value={<BbValue loading={opsLoading} error={opsError}>{metrics?.newLeads ?? 0}</BbValue>}
          sub={<BbValue loading={opsLoading} error={opsError}>{metrics?.unrespondedLeads ?? 0} awaiting first contact ↗</BbValue>}
        />
        <BbStatTile href={COMMAND_CHAT_HREF} title={SAMPLE_TITLE} label="AI actions *" value={SAMPLE.aiActions} sub={`${SAMPLE.aiHandledAutonomously} handled autonomously ↗`} />
      </div>

      <div className="bb-columns">
        <BbCard title="Today's operations">
          <BbBigNumber size={30} value={<BbValue loading={opsLoading} error={opsError}>{ops.completed} / {ops.total}</BbValue>} label="cleanings completed" />
          <BbProgress
            legend
            segments={[
              { value: ops.completedPct, color: "#71917d", label: `${ops.completed} completed` },
              { value: ops.inProgressPct, color: "#b9c8ba", label: `${ops.inProgress} in progress` },
              { value: 0, color: "#efefec", label: `${ops.upcoming} upcoming` },
            ]}
          />
          <BbLinkRow label="View today's operations" href="/admin/day-board" />
        </BbCard>
        <BbCard title="Needs your attention">
          <BbCountRow label="Unanswered conversations" href="/admin/sms" count={<BbValue loading={inboxQuery.isLoading} error={inboxQuery.isError}>{unanswered ?? 0}</BbValue>} />
          <BbCountRow label="Leads awaiting contact" href="/admin/leads" count={<BbValue loading={opsLoading} error={opsError}>{metrics?.unrespondedLeads ?? 0}</BbValue>} />
          <BbCountRow label="Tasks awaiting review *" title={SAMPLE_TITLE} href={COMMAND_CHAT_HREF} count={SAMPLE.tasksAwaitingReview} />
          <BbCountRow label="Pending approvals *" title={SAMPLE_TITLE} href="/admin/campaign-approval" count={SAMPLE.pendingApprovals} />
        </BbCard>
      </div>

      <div className="bb-columns">
        <BbCard title="Sales today">
          <BbBigNumber value={<BbValue loading={bookingsQuery.isLoading} error={bookingsQuery.isError}>{formatDollars(bookings?.bookedRevenue ?? 0)}</BbValue>} label="new booked revenue" />
          {todayQuery.isLoading ? <BbEmpty><BbSkeleton width={200} /></BbEmpty>
            : todayQuery.isError ? <BbError>Lead sources could not be loaded.</BbError>
            : sources.length === 0 ? <BbEmpty>No new leads yet today.</BbEmpty>
            : sources.map((row) => <BbValueRow key={row.source} href="/admin/leads" label={row.source} value={plural(row.leads, "lead")} />)}
        </BbCard>
        <BbCard title="AI workforce *">
          <BbBigNumber value={`${aiPct}%`} label="autonomous resolution" />
          <BbProgress segments={[{ value: aiPct, color: "#71917d" }]} />
          <small className="bb-note">{SAMPLE.aiHandledAutonomously} of {SAMPLE.aiActions} actions handled without human intervention</small>
          {SAMPLE.aiWorkforceRows.map((row) => <BbValueRow key={row.label} href={COMMAND_CHAT_HREF} title={SAMPLE_TITLE} label={row.label} value={row.value} />)}
        </BbCard>
      </div>

      <BbCard title="Latest activity">
        {opsLoading ? <BbEmpty><BbSkeleton width={260} /></BbEmpty>
          : opsError ? <BbError>Latest activity could not be loaded.</BbError>
          : (overview?.activities ?? []).length === 0 ? <BbEmpty>No activity yet.</BbEmpty>
          : (overview?.activities ?? []).slice(0, 5).map((activity) => (
            <BbActivityRow
              key={activity.id}
              icon={eventLabel(activity.eventType).charAt(0)}
              title={activity.title || eventLabel(activity.eventType)}
              meta={`${eventLabel(activity.eventType)} · ${easternTime(activity.createdAt)}`}
              linkLabel="View ↗"
              href="/admin/dashboard"
            />
          ))}
      </BbCard>
      <div className="bb-footnote">* Sample figures from the Baseboard prototype: AI actions, AI workforce, Tasks awaiting review, Pending approvals and the Tasks badge are not connected to live data yet. All other figures are live.</div>
    </>
  );
}

// ── Performance analytics (all sections of the previous Metrics page) ─────
type AiAlert = { type: string; title: string; summary: string; detail: string };

function AiAlertsCard({ alerts, loading }: { alerts: AiAlert[]; loading: boolean }) {
  const [expanded, setExpanded] = useState<number | null>(null);
  return (
    <BbCard title="AI growth alerts" sub="What changed and what to fix first.">
      {loading ? (
        <div className="bb-stack-gap">{[1, 2, 3].map((i) => <BbSkeleton key={i} width="100%" />)}</div>
      ) : alerts.length === 0 ? (
        <BbEmpty>No alerts available.</BbEmpty>
      ) : (
        alerts.map((alert, i) => (
          <div key={i} className="bb-alert">
            <button type="button" aria-expanded={expanded === i} onClick={() => setExpanded(expanded === i ? null : i)}>
              <span className={`bb-alert-dot${alert.type === "warning" ? " is-warning" : alert.type === "positive" ? " is-positive" : ""}`} aria-hidden="true" />
              <span><strong>{alert.title}</strong><small>{alert.summary}</small></span>
              <span className={`bb-alert-caret${expanded === i ? " is-open" : ""}`} aria-hidden="true">⌄</span>
            </button>
            {expanded === i && <div className="bb-alert-detail">{alert.detail}</div>}
          </div>
        ))
      )}
    </BbCard>
  );
}

function ChartBody({ loading, children }: { loading: boolean; children: React.ReactElement }) {
  return <div className="bb-chart">{loading ? <BbEmpty><BbSkeleton width="60%" /></BbEmpty> : <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>}</div>;
}

const axis = { tickLine: false, axisLine: false, tick: { fill: bbChartTheme.axis, fontSize: 12 } } as const;

function PerformanceAnalytics() {
  const [range, setRange] = useState<RangeLabel>("12 months");
  const [selectedSource, setSelectedSource] = useState("All sources");
  const apiRange = RANGE_MAP[range] ?? "12m";

  const { data, isLoading, refetch, isFetching } = trpc.metrics.getOverview.useQuery(
    { range: apiRange },
    { staleTime: 5 * 60 * 1000, refetchOnMount: "always" }
  );
  const { data: alertsData, isLoading: alertsLoading } = trpc.metrics.getAiAlerts.useQuery(
    { range: apiRange },
    { staleTime: 60 * 60 * 1000, refetchOnMount: "always" }
  );
  const aiAlerts = alertsData?.alerts ?? [];
  const monthly = data?.monthly ?? [];
  const kpis = data?.kpis;
  const quality = data?.quality ?? [];
  const operational = data?.operational;
  const serviceTypeBreakdown = data?.serviceTypeBreakdown ?? [];
  const sources = data?.sources ?? [];
  const funnel = data?.funnel ?? [];
  const latest = monthly[monthly.length - 1];
  const currentMonthName = new Date().toLocaleString("en-US", { month: "long" });
  const totals = useMemo(() => {
    if (!kpis) return { revenue: 0, leads: 0, booked: 0, conversion: 0 };
    return { revenue: kpis.totalRevenue, leads: kpis.totalLeads, booked: kpis.totalBooked, conversion: kpis.convRate };
  }, [kpis]);
  const pieData = serviceTypeBreakdown.length > 0 ? serviceTypeBreakdown : [{ name: "No data", value: 1 }];

  return (
    <>
      <div className="bb-section-head">
        <div>
          <h2 className="bb-section-title">Performance</h2>
          <p className="bb-brief">Revenue, leads, bookings, conversion, source breakdown, quality, and recurring growth.</p>
        </div>
        <BbButton small onClick={() => refetch()} disabled={isFetching}>↻ Refresh</BbButton>
      </div>
      <div className="bb-toolbar">
        <BbSegmented ariaLabel="Date range" options={RANGES} value={range} onChange={setRange} />
        <span className="bb-chip">⏷ {selectedSource}</span>
      </div>

      <div className="bb-grid4">
        <BbStatTile label="Total revenue" value={<BbValue loading={isLoading}>{formatDollars(totals.revenue)}</BbValue>} sub={latest ? `${formatDollars(latest.revenue)} so far in ${currentMonthName}` : " "} />
        <BbStatTile label="Lead volume" value={<BbValue loading={isLoading}>{totals.leads.toLocaleString()}</BbValue>} sub={latest ? `${latest.leads} new leads this month` : " "} />
        <BbStatTile label="Booking conversion" value={<BbValue loading={isLoading}>{`${totals.conversion}%`}</BbValue>} sub={latest ? `${latest.booked} bookings this month` : " "} />
        <BbStatTile label="Avg job value" value={<BbValue loading={isLoading}>{kpis ? formatDollars(kpis.avgJobValue) : "—"}</BbValue>} sub="Includes one-time + recurring" />
      </div>

      <div className="bb-grid-3">
        <BbCard className="bb-span-2" title="Revenue, leads, and bookings over time" sub="The core growth picture: demand, sales efficiency, and revenue expansion." action={<span className="bb-pill">Live data</span>}>
          <ChartBody loading={isLoading}>
            <ComposedChart data={monthly} margin={{ top: 10, right: 20, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={bbChartTheme.grid} />
              <XAxis dataKey="month" {...axis} />
              <YAxis yAxisId="left" {...axis} tickFormatter={(v) => `$${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`} />
              <YAxis yAxisId="right" orientation="right" {...axis} />
              <Tooltip formatter={(value: number, name: string) => name === "revenue" ? formatDollars(value) : value} />
              <Legend />
              <Bar yAxisId="left" dataKey="revenue" radius={[6, 6, 0, 0]} fill={bbChartTheme.tertiary} />
              <Line yAxisId="right" type="monotone" dataKey="leads" strokeWidth={2.5} dot={false} stroke={bbChartTheme.primary} />
              <Line yAxisId="right" type="monotone" dataKey="booked" strokeWidth={2.5} dot={false} stroke={bbChartTheme.secondary} strokeDasharray="5 4" />
            </ComposedChart>
          </ChartBody>
        </BbCard>
        <BbCard title="Sales funnel" sub="Where money is leaking from lead to recurring customer.">
          <div className="bb-chart">
            {isLoading ? <div className="bb-stack-gap">{[1, 2, 3, 4, 5, 6].map((i) => <BbSkeleton key={i} width="100%" />)}</div>
              : funnel.map((item) => (
                <div key={item.step} className="bb-funnel-row">
                  <div><span>{item.step}</span><span>{item.value.toLocaleString()} · {item.pct}%</span></div>
                  <BbProgress segments={[{ value: item.pct, color: bbChartTheme.secondary }]} />
                </div>
              ))}
          </div>
        </BbCard>
      </div>

      <div className="bb-grid-2">
        <BbCard title="Conversion rate over time" sub="Track if sales process is improving or lead quality is falling.">
          <ChartBody loading={isLoading}>
            <LineChart data={monthly}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={bbChartTheme.grid} />
              <XAxis dataKey="month" {...axis} />
              <YAxis {...axis} tickFormatter={(v) => `${v}%`} />
              <Tooltip formatter={(v: number) => `${v}%`} />
              <Line type="monotone" dataKey="conv" strokeWidth={2.5} dot={{ r: 3, fill: bbChartTheme.primary }} stroke={bbChartTheme.primary} />
            </LineChart>
          </ChartBody>
        </BbCard>
        <BbCard title="Recurring customer growth" sub="The compounding metric that stabilizes the business.">
          <ChartBody loading={isLoading}>
            <AreaChart data={monthly}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={bbChartTheme.grid} />
              <XAxis dataKey="month" {...axis} />
              <YAxis {...axis} />
              <Tooltip />
              <Area type="monotone" dataKey="recurring" strokeWidth={2.5} stroke={bbChartTheme.primary} fill={bbChartTheme.secondary} fillOpacity={0.18} />
            </AreaChart>
          </ChartBody>
        </BbCard>
      </div>

      <div className="bb-grid-3">
        <BbCard className="bb-span-2" title="Lead source performance" sub="Compare volume and booking rate by source.">
          {isLoading ? <div className="bb-stack-gap">{[1, 2, 3, 4].map((i) => <BbSkeleton key={i} width="100%" />)}</div>
            : sources.length === 0 ? <BbEmpty>No lead source data for this period.</BbEmpty>
            : (
              <div className="bb-table-wrap">
                <table className="bb-table">
                  <thead><tr><th>Source</th><th>Leads</th><th>Booked</th><th>Conv.</th></tr></thead>
                  <tbody>
                    {sources.map((s) => (
                      <tr key={s.source} onClick={() => setSelectedSource(s.source)} className={selectedSource === s.source ? "is-selected" : undefined}>
                        <td>{s.source}</td>
                        <td>{s.leads}</td>
                        <td>{s.booked}</td>
                        <td>{s.leads > 0 ? Math.round((s.booked / s.leads) * 100) : 0}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </BbCard>
        <AiAlertsCard alerts={aiAlerts} loading={alertsLoading} />
      </div>

      <div className="bb-grid-3">
        <BbCard title="Bookings by job type" sub="Know what drives revenue: standard, deep, move-out, add-ons.">
          <ChartBody loading={isLoading}>
            <PieChart>
              <Pie dataKey="value" data={pieData} outerRadius={95} label={({ name, percent }) => `${name} ${Math.round((percent ?? 0) * 100)}%`}>
                {pieData.map((_, i) => <Cell key={i} fill={bbChartTheme.pie[i % bbChartTheme.pie.length]} />)}
              </Pie>
              <Tooltip />
            </PieChart>
          </ChartBody>
        </BbCard>
        <BbCard className="bb-span-2" title="Operational health" sub="Fulfillment quality metrics from completed jobs.">
          {isLoading ? <div className="bb-stack-gap">{[1, 2, 3].map((i) => <BbSkeleton key={i} width="100%" />)}</div> : (
            <>
              <div className="bb-grid-2" style={{ marginBottom: 0 }}>
                {quality.map((q) => (
                  <div key={q.label} className="bb-quality">
                    <div><span>{q.label}</span><b>{q.value}%</b></div>
                    <BbProgress segments={[{ value: q.value, color: bbChartTheme.secondary }]} />
                  </div>
                ))}
              </div>
              {operational && (
                <div className="bb-grid-2" style={{ marginTop: 16, marginBottom: 0 }}>
                  <div className="bb-stat-soft">
                    <small>Avg response time</small>
                    <strong>
                      {operational.avgResponseSecs > 0
                        ? operational.avgResponseSecs >= 60
                          ? `${Math.floor(operational.avgResponseSecs / 60)}m ${operational.avgResponseSecs % 60}s`
                          : `${operational.avgResponseSecs}s`
                        : "N/A"}
                    </strong>
                  </div>
                  <div className="bb-stat-soft">
                    <small>Close rate after quote</small>
                    <strong>{operational.closeRateAfterQuote}%</strong>
                  </div>
                </div>
              )}
            </>
          )}
        </BbCard>
      </div>
    </>
  );
}

export default function Metrics() {
  return (
    <AdminPageGuard pageId="metrics">
      <BbShell active="metrics">
        <div className="bb-page">
          <TodayBriefing part="intro" />
          <PerformanceAnalytics />
          <TodayBriefing part="today" />
        </div>
      </BbShell>
    </AdminPageGuard>
  );
}
