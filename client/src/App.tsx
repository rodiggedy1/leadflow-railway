import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch, useLocation } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { lazy, Suspense, useEffect } from "react";
import LeadAssignmentWatcher from "./components/LeadAssignmentWatcher";
import { usePollingInstrumentation } from "@/hooks/usePollingInstrumentation";
import ReviewWorkspaceNav from "./components/ReviewWorkspaceNav";
import OriginalDashboardWorkspaceNav from "./components/OriginalDashboardWorkspaceNav";
import "./pages/review-typography.css";
import AdminPageGuard from "./components/AdminPageGuard";
import AdminSignInGate from "./components/AdminSignInGate";
import { ADMIN_LANDING_PATH } from "./lib/adminSignIn";
import PublicBookingHeader from "./components/PublicBookingHeader";
import "./components/public-booking-cohesion.css";
import { BoardCommandPage, BoardRoomPage } from "./baseboard/boardNav";
import {
  SidebarBookingsPage, SidebarCallsPage, SidebarCustomersPage, SidebarEmailsPage, SidebarHomePage, SidebarInboxPage, SidebarInvoicesPage,
  SidebarLeadsPage, SidebarMetricsPage, SidebarPayrollPage, SidebarSchedulePage, SidebarTasksPage, SidebarThreadsPage, SidebarMoneyDeskPage,
} from "./baseboard/boardNav";

// Route-level code splitting — each page loads only when its route is visited.
const Home = lazy(() => import("./pages/Home"));
const AdminSignIn = lazy(() => import("./pages/AdminSignIn"));
const Book = lazy(() => import("./pages/Book"));
const BookWidget = lazy(() => import("./pages/BookWidget"));
const BookNow = lazy(() => import("./pages/BookNow"));
const CustomerBookingLinkReview = lazy(() => import("./pages/CustomerBookingLinkReview"));
const InternalBookingReview = lazy(() => import("./pages/InternalBookingReview"));
const CustomerBookingLinkLive = lazy(() => import("./pages/CustomerBookingLinkLive"));
const CustomerBookingLinksAdmin = lazy(() => import("./pages/CustomerBookingLinksAdmin"));
const SpeedPage = lazy(() => import("./pages/SpeedPage"));
const CustomerPortal = lazy(() => import("./pages/CustomerPortal"));
const AdminDashboard = lazy(() => import("./pages/AdminDashboard"));
const AgentDashboard = lazy(() => import("./pages/AgentDashboard"));
const ReactivationCampaigns = lazy(() => import("./pages/ReactivationCampaigns"));
const CompletedJobs = lazy(() => import("./pages/CompletedJobs"));
const AlwaysOnCampaign = lazy(() => import("./pages/AlwaysOnCampaign"));
const SyncHealthPage = lazy(() => import("./pages/SyncHealthPage"));
const CampaignApprovalPage = lazy(() => import("./pages/CampaignApprovalPage"));
const AllCalls = lazy(() => import("./pages/AllCalls"));
const RevenueAttribution = lazy(() => import("./pages/RevenueAttribution"));
const CleanerDashboard = lazy(() => import("./pages/CleanerDashboard"));
const CleanerPortal = lazy(() => import("./pages/CleanerPortal"));
const JobTracker = lazy(() => import("./pages/JobTracker"));
const SettingsExactLive = lazy(() => import("./pages/SettingsExactLive"));
const CommandCenter = lazy(() => import("./pages/CommandCenter"));
const TrackerFlow = lazy(() => import("./pages/TrackerFlow"));
const FieldManagement = lazy(() => import("./pages/FieldManagement"));
const ReactivationEngine = lazy(() => import("./pages/ReactivationEngine"));
const CleanerAuthCallback = lazy(() => import("./pages/CleanerAuthCallback"));
const TeamLeaderboard = lazy(() => import("./pages/TeamLeaderboard"));
const AdminTeamLeaderboard = lazy(() => import("./pages/AdminTeamLeaderboard"));
const LiveCallAssist = lazy(() => import("./pages/LiveCallAssist"));
const ReviewTracker = lazy(() => import("./pages/ReviewTracker"));
const SseTest = lazy(() => import("./pages/SseTest"));
const HiringAdminLive = lazy(() => import("./pages/HiringAdminLive"));
const Apply = lazy(() => import("./pages/Apply"));
const ApplicantPortal = lazy(() => import("./pages/ApplicantPortal"));
const AIInterview = lazy(() => import("./pages/AIInterview"));
const HiringStatus = lazy(() => import("./pages/HiringStatus"));
const TeamPay = lazy(() => import("./pages/TeamPay"));
const TeamAvailability = lazy(() => import("./pages/TeamAvailability"));
const ConfirmationCalls = lazy(() => import("./pages/ConfirmationCalls"));
const MissedCalls = lazy(() => import("./pages/MissedCalls"));
const PayrollSummary = lazy(() => import("./pages/PayrollSummary"));
const PayrollSummaryExactLive = lazy(() => import("./pages/PayrollSummaryExactLive"));
const Performance = lazy(() => import("./pages/Performance"));
const Metrics = SidebarMetricsPage; // smooth pages: loads ahead of time (boardNav.ts)
// Baseboard Home (owner, 2026-12-17): the prototype's daily briefing. /admin/dashboard is unchanged.
const BaseboardHome = SidebarHomePage; // smooth pages: loads ahead of time (boardNav.ts)
// Baseboard Leads (owner, 2026-12-17): the prototype's Leads page with the Command Chat Leads column's functions.
// /admin/leads (the old Leads CRM page) and Command Chat are unchanged.
const BaseboardLeads = SidebarLeadsPage; // smooth pages: loads ahead of time (boardNav.ts)
// Smooth boards (owner-approved 2026-12-20): the two board pages load ahead of time and switch without the loading spinner.
const BaseboardBoard = BoardCommandPage;
const BaseboardRoom = BoardRoomPage;
const BaseboardCalls = SidebarCallsPage; // smooth pages: loads ahead of time (boardNav.ts)
const BaseboardEmails = SidebarEmailsPage; // smooth pages: loads ahead of time (boardNav.ts)
const BaseboardSchedule = SidebarSchedulePage; // smooth pages: loads ahead of time (boardNav.ts)
const BaseboardBookings = SidebarBookingsPage; // smooth pages: loads ahead of time (boardNav.ts)
// Threads page (owner-approved 2026-12-24): every thread on Command Chat and the boards in one list.
const BaseboardThreads = SidebarThreadsPage; // smooth pages: loads ahead of time (boardNav.ts)
// Money Desk page (owner, 2026-12-28): the cohort studio, in the left nav after Threads.
const BaseboardMoneyDesk = SidebarMoneyDeskPage;
// Baseboard Payroll (owner, 2026-12-17): the prototype's Payroll page with the live Payroll Summary's functions.
// /admin/payroll-summary-live and /admin/payroll-summary are unchanged.
const BaseboardPayroll = SidebarPayrollPage; // smooth pages: loads ahead of time (boardNav.ts)
// Baseboard Invoices (owner, 2026-12-17): prototype design + Group invoice popup; /admin/invoices/collect and /admin/invoices are unchanged.
const BaseboardInvoices = SidebarInvoicesPage; // smooth pages: loads ahead of time (boardNav.ts)
// Baseboard Tasks and Customers (owner, 2026-12-18): the utility bar's Tasks and Customers buttons open these.
// Command Chat's Tasks tab and /admin/customer-profile are unchanged.
const BaseboardTasks = SidebarTasksPage; // smooth pages: loads ahead of time (boardNav.ts)
const BaseboardCustomers = SidebarCustomersPage; // smooth pages: loads ahead of time (boardNav.ts)
const LeadNurturing = lazy(() => import("./pages/LeadNurturing"));
const EmailInbox = lazy(() => import("./pages/EmailInbox"));
const SenderPoliciesPage = lazy(() => import("./pages/SenderPoliciesPage"));
const CleanerCalls = lazy(() => import("./pages/CleanerCalls"));
const CardAuth = lazy(() => import("./pages/CardAuth"));
const BookingPaymentLink = lazy(() => import("./pages/BookingPaymentLink"));
const CashAppPay = lazy(() => import("./pages/CashAppPay"));
const CashAppPayments = lazy(() => import("./pages/CashAppPayments"));
const CleanerPortalV2 = lazy(() => import("./pages/CleanerPortalConnected"));
const SmsCampaigns = lazy(() => import("./pages/SmsCampaigns"));
const IconPicker = lazy(() => import("./pages/IconPicker"));
const ReadinessDashboard = lazy(() => import("./pages/ReadinessDashboard"));
const MadisonDebugPanel = lazy(() => import("./pages/MadisonDebugPanel"));
const MadisonDebrief = lazy(() => import("./pages/MadisonDebrief"));
const MadisonFocus = lazy(() => import("./pages/MadisonFocus"));
const MadisonGoldenTest = lazy(() => import("./pages/MadisonGoldenTest"));
const RevenueAgent = lazy(() => import("./pages/RevenueAgent"));
const WelcomePage = lazy(() => import("./pages/WelcomePage"));
const NativeBookings = lazy(() => import("./pages/NativeBookings"));
const QuotesWorkspace = lazy(() => import("./pages/QuotesWorkspace"));
const CsInbox2 = lazy(() => import("./components/CsInbox2"));
const TeamExactLive = lazy(() => import("./pages/TeamExactLive"));
const DayBoardExactLive = lazy(() => import("./pages/DayBoardExactLive"));
// Baseboard Inbox replaces the SMS board on /admin/sms. The previous page (./pages/SmsExactLive) stays in the repo for rollback.
const Inbox = SidebarInboxPage; // smooth pages: loads ahead of time (boardNav.ts)
const EmailsExactLive = lazy(() => import("./pages/EmailsExactLive"));
const LeadflowScheduleCRMExactLive = lazy(() => import("./pages/LeadflowScheduleCRMExactLive"));
const LeadsCRMExactLive = lazy(() => import("./pages/LeadsCRMExactLive"));
const CommandChatExactLive = lazy(() => import("./pages/CommandChatExactLive"));
const CustomerProfileExactLive = lazy(() => import("./pages/CustomerProfileExactLive"));
const ConfirmationCallsExactLive = lazy(() => import("./pages/ConfirmationCallsExactLive"));
const AiCallsExactLive = lazy(() => import("./pages/AiCallsExactLive"));
const AiCallerLive = lazy(() => import("./pages/AiCallerLive"));
const InvoicesExactLive = lazy(() => import("./pages/InvoicesExactLive"));
const InvoiceCollection = lazy(() => import("./pages/InvoiceCollection").then(module => ({ default: module.InvoiceCollectionPage })));
const CustomerInvoice = lazy(() => import("./pages/InvoiceCollection").then(module => ({ default: module.CustomerInvoicePage })));
// The customer's photo page after a cleaning (owner-approved 2026-12-31): public, opened from a signed link.
const PhotoPage = lazy(() => import("./pages/PhotoPage"));
const PaymentsExactLive = lazy(() => import("./pages/PaymentsExactLive"));
const OperationsDashboardExactLive = lazy(() => import("./pages/OperationsDashboardExactLive"));
const AiTeamReview = lazy(() => import("./pages/AiTeamReview"));
const AiActionsControlCenter = lazy(() => import("./pages/AiActionsControlCenter"));
const LiveTextMonitor = lazy(() => import("./pages/LiveTextMonitor"));
const AiHandlingAudit = lazy(() => import("./pages/AiHandlingAudit"));
const InstinctCustomerIntelligence = lazy(() => import("./pages/InstinctCustomerIntelligence"));
const ReviewResponses = lazy(() => import("./pages/ReviewResponses"));

/**
 * DebriefRedirect — /admin/madison-debrief is now /admin/madison-focus.
 * Preserves bookmarks by redirecting silently.
 */
function DebriefRedirect() {
  const [, navigate] = useLocation();
  useEffect(() => { navigate("/admin/madison-focus"); }, []);
  return null;
}

// Minimal spinner shown while a route chunk is downloading.
function PageLoader() {
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="w-8 h-8 border-4 border-[#E8735A] border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

function ReviewWorkspaceFrame({ children, navActivePath, hideNavigation = false }: { children: React.ReactNode; navActivePath?: string; hideNavigation?: boolean }) {
  return <div className="review-nav-host">{hideNavigation ? null : <ReviewWorkspaceNav activePath={navActivePath ?? "/review/leads-crm"} />}{children}</div>;
}

function AdminHiringAdminExactReviewRoute() {
  return <ReviewWorkspaceFrame navActivePath="/review/hiring-admin"><HiringAdminLive /></ReviewWorkspaceFrame>;
}

function AdminSettingsReviewRoute() {
  return <AdminPageGuard pageId="settings"><ReviewWorkspaceFrame navActivePath="/review/settings"><SettingsExactLive /></ReviewWorkspaceFrame></AdminPageGuard>;
}

/**
 * OpsChatRedirect
 * The retired legacy Command Chat entry point always resolves to the one
 * exact-live Command Chat workspace. It never opens the legacy overlay.
 */
function OpsChatRedirect() {
  const [, navigate] = useLocation();
  useEffect(() => {
    navigate("/admin/command-chat");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function AdminDayBoardExactLiveRoute() {
  return <AdminPageGuard pageId="field-management"><ReviewWorkspaceFrame navActivePath="/review/day-board-crm"><DayBoardExactLive /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AdminScheduleCRMExactRoute() {
  return <AdminPageGuard pageId="field-management"><ReviewWorkspaceFrame navActivePath="/review/schedule-crm"><LeadflowScheduleCRMExactLive /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AdminSmsExactLiveRoute() {
  return <Inbox />;
}

function AdminEmailsExactLiveRoute() {
  return <ReviewWorkspaceFrame navActivePath="/review/emails"><EmailsExactLive /></ReviewWorkspaceFrame>;
}

function AdminCommandChatExactLiveRoute() {
  return <ReviewWorkspaceFrame navActivePath="/review/command-chat-crm"><CommandChatExactLive /></ReviewWorkspaceFrame>;
}

function AdminBookingsCRMExactReviewRoute() {
  return <AdminPageGuard pageId="bookings"><ReviewWorkspaceFrame navActivePath="/review/bookings-crm"><NativeBookings /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AdminQuotesWorkspaceRoute() {
  return <AdminPageGuard pageId="bookings"><ReviewWorkspaceFrame navActivePath="/review/quotes"><QuotesWorkspace /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AdminCustomerProfileExactReviewRoute() {
  return <ReviewWorkspaceFrame navActivePath="/review/customer-profile"><CustomerProfileExactLive /></ReviewWorkspaceFrame>;
}

function AdminConfirmationCallsExactReviewRoute() {
  return <AdminPageGuard pageId="confirmation-calls"><ReviewWorkspaceFrame navActivePath="/review/confirmation-calls"><ConfirmationCallsExactLive /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AdminAiCallsExactReviewRoute() {
  const view = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("view");
  if (view === "configuration") return <ReviewWorkspaceFrame navActivePath="/review/ai-calls-transcript"><AiCallsExactLive /></ReviewWorkspaceFrame>;
  return <ReviewWorkspaceFrame hideNavigation><AiCallerLive /></ReviewWorkspaceFrame>;
}

function AdminInvoicesExactReviewRoute() {
  return <AdminPageGuard pageId="invoices"><ReviewWorkspaceFrame navActivePath="/review/invoices"><InvoicesExactLive /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AdminPaymentsExactReviewRoute() {
  return <AdminPageGuard pageId="payments"><ReviewWorkspaceFrame navActivePath="/review/payments"><PaymentsExactLive /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AiTeamReviewRoute() {
  return <ReviewWorkspaceFrame navActivePath="/review/ai-team"><AiTeamReview /></ReviewWorkspaceFrame>;
}
function AiActionsControlCenterRoute() {
  return <AdminPageGuard pageId="ai-actions"><ReviewWorkspaceFrame navActivePath="/review/ai-actions"><AiActionsControlCenter /></ReviewWorkspaceFrame></AdminPageGuard>;
}
function LiveTextMonitorRoute() {
  return <AdminPageGuard pageId="ai-actions"><ReviewWorkspaceFrame navActivePath="/admin/live-text-monitor"><LiveTextMonitor /></ReviewWorkspaceFrame></AdminPageGuard>;
}
function AiHandlingAuditRoute() {
  return <AdminPageGuard pageId="ai-actions"><ReviewWorkspaceFrame navActivePath="/admin/live-text-monitor"><AiHandlingAudit /></ReviewWorkspaceFrame></AdminPageGuard>;
}
function InstinctCustomerIntelligenceRoute() {
  return <AdminPageGuard pageId="ai-actions"><ReviewWorkspaceFrame navActivePath="/admin/live-text-monitor"><InstinctCustomerIntelligence /></ReviewWorkspaceFrame></AdminPageGuard>;
}
function ReviewResponsesRoute() {
  return <AdminPageGuard pageId="ai-actions"><ReviewWorkspaceFrame navActivePath="/review/ai-actions"><ReviewResponses /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AdminPayrollSummaryExactLiveRoute() {
  return <ReviewWorkspaceFrame navActivePath="/review/payroll-summary"><PayrollSummaryExactLive /></ReviewWorkspaceFrame>;
}

function AdminOperationsDashboardExactLiveRoute() {
  return <div className="review-nav-host odr-original-host"><OriginalDashboardWorkspaceNav /><OperationsDashboardExactLive /></div>;
}

function AdminTeamExactLiveRoute() {
  return <AdminPageGuard pageId="agents"><ReviewWorkspaceFrame navActivePath="/review/team"><TeamExactLive /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function AdminTeamLeaderboardRoute() {
  return <div className="review-nav-host tl-admin-workspace-host"><ReviewWorkspaceNav activePath="/review/reviews-quality" /><AdminTeamLeaderboard /></div>;
}

function AdminLeadsCRMExactLiveRoute() {
  const tab = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("tab");
  if (tab && tab !== "leads") return <AdminDashboard />;
  return <AdminPageGuard pageId="leads"><ReviewWorkspaceFrame navActivePath="/review/leads-crm"><LeadsCRMExactLive /></ReviewWorkspaceFrame></AdminPageGuard>;
}

function PublicBookingRoute() {
  return <div className="public-booking-cohesion approved-book-surface"><PublicBookingHeader /><Book /></div>;
}

// book.maidsinblack.com serves the booking form at its root; every other host keeps Home at "/".
const BOOKING_HOSTNAME = "book.maidsinblack.com";

function RootRoute() {
  return window.location.hostname === BOOKING_HOSTNAME ? <PublicBookingRoute /> : <Home />;
}

// /admin: the Command board for everyone allowed the AI Center; staff whose page permissions leave it out go to their
// first allowed page, exactly as /admin did before (the existing AdminPageGuard).
function AdminEntryRoute() {
  return <AdminPageGuard pageId="command-center"><AdminEntryRedirect /></AdminPageGuard>;
}
function AdminEntryRedirect() {
  useEffect(() => { window.location.replace(ADMIN_LANDING_PATH); }, []);
  return null;
}
// The old Command Chat address opens the Command board (owner, 2026-12-25). Its ?thread= link works there too.
// The old page's code is kept: putting the route line back undoes this.
function OldCommandChatRedirect() {
  useEffect(() => { window.location.replace(`${ADMIN_LANDING_PATH}${window.location.search}${window.location.hash}`); }, []);
  return null;
}

function Router() {
  return (
    <Suspense fallback={<PageLoader />}>
      <AdminSignInGate>
      <Switch>
        <Route path={"/"} component={RootRoute} />
        <Route path={"/book"} component={PublicBookingRoute} />
        <Route path={"/book/widget"} component={BookWidget} />
        <Route path={"/book-now"} component={BookNow} />
        <Route path={"/review/customer-booking-link"} component={CustomerBookingLinkReview} />
        <Route path={"/review/internal-booking"} component={InternalBookingReview} />
        <Route path={"/review/ai-team"} component={AiTeamReviewRoute} />
        <Route path={"/review/ai-actions"} component={AiActionsControlCenterRoute} />
        <Route path={"/book/:token"} component={CustomerBookingLinkLive} />
        <Route path={"/my-home"} component={CustomerPortal} />
        {/* One sign-in page; /admin lands on the Command board (owner, 2026-12-25). */}
        <Route path={"/admin/sign-in"} component={AdminSignIn} />
        <Route path={"/admin"} component={AdminEntryRoute} />
        <Route path={"/admin/dashboard"} component={AdminOperationsDashboardExactLiveRoute} />
        <Route path={"/admin/leads"} component={AdminLeadsCRMExactLiveRoute} />
        <Route path={"/admin/cs-inbox-2"} component={CsInbox2} />
        <Route path={"/admin/sms"} component={AdminSmsExactLiveRoute} />
        <Route path={"/admin/emails"} component={AdminEmailsExactLiveRoute} />
        <Route path={"/admin/command-chat"} component={OldCommandChatRedirect} />
        <Route path={"/admin/daily-action-audit"} component={LiveTextMonitorRoute} />
        <Route path={"/admin/live-text-monitor"} component={LiveTextMonitorRoute} />
        <Route path={"/admin/ai-handling-audit"} component={AiHandlingAuditRoute} />
        <Route path={"/admin/customer-intelligence"} component={InstinctCustomerIntelligenceRoute} />
        <Route path={"/admin/review-responses"} component={ReviewResponsesRoute} />
        <Route path={"/admin/ops-chat"} component={OpsChatRedirect} />
        <Route path={"/agent"} component={AgentDashboard} />
        <Route path={"/admin/campaigns"} component={ReactivationCampaigns} />
        <Route path={"/admin/completed-jobs"} component={CompletedJobs} />
        <Route path={"/admin/always-on"} component={AlwaysOnCampaign} />
        <Route path={"/admin/sync-health"} component={SyncHealthPage} />
        <Route path={"/admin/campaign-approval"} component={CampaignApprovalPage} />
        <Route path={"/admin/calls"} component={AllCalls} />
        <Route path={"/admin/revenue"} component={RevenueAttribution} />
        <Route path={"/admin/revenue-agent"} component={RevenueAgent} />
        <Route path={"/admin/quality"} component={CleanerDashboard} />
        <Route path={"/admin/team-leaderboard"} component={AdminTeamLeaderboardRoute} />
        <Route path={"/cleaner"} component={() => { window.location.replace("/portal-v2"); return null; }} />
        <Route path={"/portal-v2"} component={CleanerPortalV2} />
        <Route path={"/auth/cleaner-callback"} component={CleanerAuthCallback} />
        <Route path={"/team-leaderboard"} component={TeamLeaderboard} />
        <Route path={"/track/:token"} component={JobTracker} />
        <Route path={"/admin/widget-config"} component={AdminSettingsReviewRoute} />
        <Route path={"/admin/bookings"} component={AdminBookingsCRMExactReviewRoute} />
        <Route path={"/admin/quotes"} component={AdminQuotesWorkspaceRoute} />
        <Route path={"/admin/customer-booking-links"} component={CustomerBookingLinksAdmin} />
        <Route path={"/admin/customer-profile"} component={AdminCustomerProfileExactReviewRoute} />
        <Route path={"/admin/settings"} component={AdminSettingsReviewRoute} />
        <Route path={"/admin/speed"} component={SpeedPage} />
        <Route path={"/admin/command-center"} component={CommandCenter} />
        <Route path={"/admin/tracker-flow"} component={TrackerFlow} />
        <Route path={"/admin/field-management"} component={FieldManagement} />
        <Route path={"/admin/schedule"} component={AdminScheduleCRMExactRoute} />
        <Route path={"/admin/day-board"} component={AdminDayBoardExactLiveRoute} />
        <Route path={"/admin/reactivation"} component={ReactivationEngine} />
        <Route path={"/admin/review-tracker"} component={ReviewTracker} />
        <Route path={"/call-assist"} component={LiveCallAssist} />
        <Route path={"/sse-test"} component={SseTest} />
        <Route path={"/admin/hiring"} component={AdminHiringAdminExactReviewRoute} />
        <Route path={"/apply"} component={Apply} />
        <Route path={"/applicant-portal"} component={ApplicantPortal} />
        <Route path={"/interview/:candidateId"} component={AIInterview} />
        <Route path={"/hiring-status/:token"} component={HiringStatus} />
        <Route path={"/admin/team-pay"} component={TeamPay} />
        <Route path={"/admin/team-availability"} component={TeamAvailability} />
        <Route path={"/admin/confirmation-calls"} component={AdminConfirmationCallsExactReviewRoute} />
        <Route path={"/admin/missed-calls"} component={MissedCalls} />
        <Route path={"/admin/payroll-summary"} component={PayrollSummary} />
        <Route path={"/admin/payroll-summary-live"} component={AdminPayrollSummaryExactLiveRoute} />
        <Route path={"/admin/performance"} component={Performance} />
        <Route path={"/admin/metrics"} component={Metrics} />
        <Route path={"/admin/home"} component={BaseboardHome} />
        <Route path={"/admin/leads-board"} component={BaseboardLeads} />
        <Route path={"/admin/boards/mib-command"} component={BaseboardBoard} />
        <Route path={"/admin/boards/:key"} component={BaseboardRoom} />
        <Route path={"/admin/calls-board"} component={BaseboardCalls} />
        <Route path={"/admin/emails-board"} component={BaseboardEmails} />
        <Route path={"/admin/schedule-board"} component={BaseboardSchedule} />
        <Route path={"/admin/bookings-board"} component={BaseboardBookings} />
        <Route path={"/admin/threads"} component={BaseboardThreads} />
        <Route path={"/admin/money-desk"} component={BaseboardMoneyDesk} />
        <Route path={"/admin/payroll-board"} component={BaseboardPayroll} />
        <Route path={"/admin/invoices-board"} component={AdminBaseboardInvoicesRoute} />
        <Route path={"/admin/tasks"} component={BaseboardTasks} />
        <Route path={"/admin/customers"} component={BaseboardCustomers} />
        <Route path={"/admin/lead-nurturing"} component={LeadNurturing} />
        <Route path={"/admin/inbox"} component={EmailInbox} />
        <Route path={"/admin/inbox/sender-policies"} component={SenderPoliciesPage} />
        <Route path={"/admin/ai-calls"} component={AdminAiCallsExactReviewRoute} />
        <Route path={"/admin/cleaner-calls"} component={CleanerCalls} />
        <Route path={"/pay/:token"} component={CardAuth} />
        <Route path={"/add-payment/:token"} component={BookingPaymentLink} />
        <Route path={"/cashapp-pay/:token"} component={CashAppPay} />
        <Route path={"/admin/cashapp-pay"} component={() => <AdminPageGuard pageId="payments"><CashAppPayments /></AdminPageGuard>} />
        <Route path={"/admin/payments"} component={AdminPaymentsExactReviewRoute} />
        <Route path={"/admin/sms-campaigns"} component={SmsCampaigns} />
        <Route path={"/admin/readiness"} component={ReadinessDashboard} />
        <Route path={"/admin/invoices/collect"} component={() => <AdminPageGuard pageId="invoices"><InvoiceCollection /></AdminPageGuard>} />
        <Route path={"/invoice/:token"} component={() => <CustomerInvoice />} />
        <Route path={"/photos/:token"} component={() => <PhotoPage />} />
        <Route path={"/admin/invoices"} component={AdminInvoicesExactReviewRoute} />
        <Route path={"/admin/team"} component={AdminTeamExactLiveRoute} />
        <Route path={"/admin/ai-actions"} component={AiActionsControlCenterRoute} />
        <Route path={"/admin/madison-focus"} component={MadisonFocus} />
        <Route path={"/admin/madison-golden-test"} component={MadisonGoldenTest} />
        <Route path={"/admin/madison-debrief"} component={DebriefRedirect} />
        <Route path={"/madison-debug"} component={MadisonDebugPanel} />
        <Route path={"/welcome/:firstName"} component={WelcomePage} />
        <Route path={"/icon-picker"} component={IconPicker} />
        <Route path={"/404"} component={NotFound} />
        <Route component={NotFound} />
      </Switch>
      </AdminSignInGate>
    </Suspense>
  );
}

// A named route component, so the page (and an open Group invoice popup) is not re-created when the app re-renders.
function AdminBaseboardInvoicesRoute() {
  return <AdminPageGuard pageId="invoices"><BaseboardInvoices /></AdminPageGuard>;
}

function isDayBoardExactLiveRoute(location: string) {
  const isCommandChatWorkspace = location === "/admin/command-chat";
  const isOperationsDashboardWorkspace = location === "/admin/dashboard" || location === "/admin/team-leaderboard";
  const isTeamWorkspace = location === "/admin/team";
  const isHiringWorkspace = location === "/admin/hiring";
  const isSettingsWorkspace = location === "/admin/settings" || location === "/admin/widget-config";
  return location === "/admin/day-board" || location === "/admin/sms" || location === "/admin/emails" || location === "/admin/customer-profile" || location === "/admin/confirmation-calls" || location === "/admin/ai-calls" || location === "/admin/invoices" || location === "/admin/payments" || location === "/admin/payroll-summary-live" || isOperationsDashboardWorkspace || isCommandChatWorkspace || isTeamWorkspace || isHiringWorkspace || isSettingsWorkspace;
}

function PollingInstrumentation() {
  usePollingInstrumentation();
  return null;
}

function DayBoardSafePollingInstrumentation() {
  const [location] = useLocation();
  if (location === "/team-leaderboard") return null;
  if (location.startsWith("/invoice/") || location.startsWith("/photos/") || location === "/admin/invoices/collect" || location === "/admin/invoices-board") return null;
  if (location === "/admin/customer-intelligence") return null;
  if (isDayBoardExactLiveRoute(location)) return null;
  return <PollingInstrumentation />;
}

function DayBoardSafeRuntimeWatchers() {
  const [location] = useLocation();
  if (location === "/team-leaderboard") return null;
  if (location.startsWith("/invoice/") || location.startsWith("/photos/") || location === "/admin/invoices/collect" || location === "/admin/invoices-board") return null;
  if (location === "/admin/customer-intelligence") return null;
  if (isDayBoardExactLiveRoute(location)) return null;
  return <LeadAssignmentWatcher />;
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <TooltipProvider>
          <Toaster />
          <Router />
          <DayBoardSafePollingInstrumentation />
          <DayBoardSafeRuntimeWatchers />
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
