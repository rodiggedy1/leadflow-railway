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
    expect(page).toContain("trpc.leadflowSchedule.getSchedule.useQuery");
    expect(page).toContain('className="ccc-live-sms-team-schedule"');
    expect(page).toContain("team.launch27TeamId === teamIdentity.launch27TeamId");
    expect(page).toContain("job.assignment?.teamId === activeScheduleTeam.id");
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
    expect(page).not.toContain("clientProfile");
    expect(page).not.toContain("leadflowJobs.customerProfile");
    expect(page).toContain("{!isTeamConversation && conversation.id > 0 && <InstinctCustomerCard sessionId={conversation.id} />}");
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
