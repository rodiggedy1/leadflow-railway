import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const read = (relativePath: string) => readFileSync(resolve(root, relativePath), "utf8");

describe("Command Chat SMS booking context", () => {
  it("uses the existing owned client booking and Schedule contracts", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    const styles = read("client/src/pages/command-chat-exact-live.css");
    const jobsRouter = read("server/leadflowJobsRouter.ts");
    const scheduleRouter = read("server/leadflowScheduleRouter.ts");
    const teamLookupStart = jobsRouter.indexOf("teamIdentityByPhone: opsChatProcedure");
    const teamLookupEnd = jobsRouter.indexOf("customerConversationSession: opsChatProcedure", teamLookupStart);
    const teamLookup = jobsRouter.slice(teamLookupStart, teamLookupEnd);

    expect(page).toContain("trpc.leadflowJobs.teamIdentityByPhone.useQuery");
    // Owner, 2026-12-12: the card lists the team's own appointments (the team portal's rule), not the Schedule placements.
    expect(page).toContain("trpc.leadflowJobs.teamDayRoute.useQuery");
    expect(page).not.toContain("trpc.leadflowSchedule.getSchedule.useQuery");
    expect(page).toContain('className="ccc-live-sms-team-schedule"');
    expect(jobsRouter.slice(jobsRouter.indexOf("teamDayRoute: opsChatProcedure"), teamLookupEnd)).toContain("cleanerPortalJobOwnership(team)");
    expect(styles).toContain(".ccc-live-sms-team-schedule");

    expect(teamLookupStart).toBeGreaterThanOrEqual(0);
    expect(teamLookupEnd).toBeGreaterThan(teamLookupStart);
    expect(teamLookup).toContain("cleanerProfiles.launch27TeamId");
    expect(teamLookup).not.toContain("cleaner" + "Jobs");
    expect(scheduleRouter).toContain("launch27TeamId: team.launch27TeamId");
  });

  it("adds only owned progress status and ETA to each existing team route stop", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    const styles = read("client/src/pages/command-chat-exact-live.css");
    const scheduleRouter = read("server/leadflowScheduleRouter.ts");

    expect(scheduleRouter).toContain("cleanerPortalJobProgress");
    expect(scheduleRouter).toContain("leftJoin(cleanerPortalJobProgress");
    expect(scheduleRouter).toContain("jobStatus: jobStatusById.get(job.id) ?? null");
    expect(scheduleRouter).toContain("etaTimestamp: etaTimestampById.get(job.id) ?? null");
    expect(scheduleRouter).not.toContain("cleaner" + "Jobs");

    expect(page).toContain("function teamRouteStatusLabel");
    expect(page).toContain("function TeamRouteStatusIcon");
    expect(page).toContain("function teamRouteEtaLabel");
    expect(page).toContain('case "on_the_way": return "On the way";');
    expect(page).toContain('case "completed": return "Completed";');
    expect(page).toContain('default: return "Scheduled";');
    expect(page).toContain("teamRouteStatusLabel(job.jobStatus)");
    expect(page).toContain("teamRouteEtaLabel(job.jobStatus, job.etaTimestamp)");
    expect(page).toContain("scheduleTimeLabel(job.serviceDateTime)");
    expect(page).toContain("refetchInterval: 60_000");
    expect(styles).toContain(".ccc-live-sms-job-status");
    expect(styles).toContain(".ccc-live-sms-job-status>svg");
    expect(styles).toContain(".ccc-live-sms-job-status>small");
    expect(styles).toContain("justify-content:flex-end");
    expect(styles).toContain("border:0;border-radius:0;background:transparent");
    expect(styles).toContain("padding-left:0;border-left:0");
  });

  it("the booking lookup behind the old Next booking card is unchanged on the server", () => {
    const jobsRouter = read("server/leadflowJobsRouter.ts");
    const customerProfileStart = jobsRouter.indexOf("customerProfile: opsChatProcedure");
    const customerProfileEnd = jobsRouter.indexOf("teamIdentityByPhone: opsChatProcedure", customerProfileStart);
    const customerProfile = jobsRouter.slice(customerProfileStart, customerProfileEnd);

    expect(customerProfileStart).toBeGreaterThanOrEqual(0);
    expect(customerProfileEnd).toBeGreaterThan(customerProfileStart);
    expect(customerProfile).toContain("leftJoin(cleanerPortalJobProgress");
    expect(customerProfile).toContain("jobStatus: cleanerPortalJobProgress.jobStatus");
    expect(customerProfile).toContain("etaTimestamp: cleanerPortalJobProgress.etaTimestamp");
    expect(customerProfile).toContain("jobStatus: row.jobStatus");
    expect(customerProfile).toContain("etaTimestamp: row.etaTimestamp");
    expect(customerProfile).not.toContain("cleaner" + "Jobs");

  });

  // Owner, 2026-12-02: "What Instinct knows" is the only booking card; Create quote with AI is a dollar icon in the header.
  it("customer conversations show What Instinct knows and no separate Next booking card", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).not.toContain("ccc-live-sms-booking-context");
    expect(page).not.toContain('aria-label="Client\'s next booking"');
    expect(page).not.toContain("clientProfile.upcoming.teamName");
    expect(page).toContain("{!isTeamConversation && conversation.id > 0 && <InstinctCustomerCard sessionId={conversation.id} />}");
  });

  it("on the day of the cleaning only, the header shows the team's live status, the ETA while on the way, and the cleaning time", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    const styles = read("client/src/pages/command-chat-exact-live.css");
    expect(page).toContain("trpc.leadflowJobs.customerProfile.useQuery");
    expect(page).toContain("enabled: !isTeamConversation && Boolean(conversation.leadPhone), staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 60_000");
    expect(page).toContain("const todayVisit = !isTeamConversation && clientProfile?.upcoming?.date === businessDate ? clientProfile.upcoming : null;");
    expect(page).toContain("teamRouteStatusLabel(todayVisit.jobStatus)");
    expect(page).toContain("teamRouteEtaLabel(todayVisit.jobStatus, todayVisit.etaTimestamp)");
    expect(page).toContain("scheduleTimeLabel(todayVisit.serviceDateTime)");
    const header = page.slice(page.indexOf('<header><div>{isTeamConversation ? <span className="ccc-live-sms-drawer-team">'), page.indexOf('<div className="ccc-live-sms-drawer-header-actions">'));
    expect(header).toContain("{todayVisit && todayLine && <small className={`ccc-live-sms-drawer-today ${teamRouteStatusClass(todayVisit.jobStatus)}`}");
    expect(header).toContain("<TeamRouteStatusIcon status={todayVisit.jobStatus} />{todayLine}");
    expect(page).toContain('case "on_the_way": return <CarFront aria-hidden="true" />;');
    expect(styles).toContain(".ccc-live .ccc-live-sms-drawer header small.ccc-live-sms-drawer-today{");
    expect(styles).toContain(".ccc-live .ccc-live-sms-drawer header small.ccc-live-sms-drawer-today.is-on-the-way{color:#9ed8fa}");
  });

  it("Create quote with AI is a dollar icon in the conversation header that opens the same quote assistant", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    const styles = read("client/src/pages/command-chat-exact-live.css");
    const headerActions = page.slice(page.indexOf('<div className="ccc-live-sms-drawer-header-actions">'), page.indexOf("</div></header>", page.indexOf('<div className="ccc-live-sms-drawer-header-actions">')));
    expect(headerActions).toContain('className="ccc-live-sms-drawer-quote"');
    expect(headerActions).toContain("onClick={openQuoteAssistant} disabled={prepareQuoteAssistant.isPending}");
    expect(headerActions).toContain('"Create quote with AI"');
    expect(headerActions).toContain("<CircleDollarSign />");
    expect(headerActions.indexOf("ccc-live-sms-drawer-quote")).toBeLessThan(headerActions.indexOf("ccc-live-sms-drawer-detail"));
    expect(page).not.toContain("ccc-live-sms-quote-assistant-trigger");
    expect(page).toContain("prepareQuoteAssistant.mutate({ conversationContext: smsConversationContext, leadFacts: quoteAssistantLeadFacts(lead) });");
    expect(styles).toContain(".ccc-live .ccc-live-sms-drawer-header-actions .ccc-live-sms-drawer-quote");
    expect(styles).not.toContain(".ccc-live-sms-quote-assistant-trigger");
  });
});
