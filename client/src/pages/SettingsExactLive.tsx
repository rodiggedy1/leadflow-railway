import { useEffect, useMemo, useState } from "react";
import {
  Bell,
  Building2,
  Check,
  CheckCircle2,
  CircleDollarSign,
  FileText,
  Link,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquare,
  Pencil,
  Phone,
  PhoneCall,
  Plus,
  RefreshCw,
  Save,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  ToggleLeft,
  ToggleRight,
  Trash2,
  TrendingDown,
  TrendingUp,
  Zap,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { AI_FUNCTIONS, AI_MODEL_CHOICE_LABELS, aiFunction, type AiFunctionGroup, type AiModelChoice } from "@shared/aiModels";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import BookingWidgetConfigPanel from "@/components/BookingWidgetConfigPanel";
import MessageFlowPanel from "@/components/MessageFlowPanel";
import Launch27MigrationPanel from "@/components/Launch27MigrationPanel";
import TeamPhonesPanel from "@/components/TeamPhonesPanel";
import ScheduleRiskCheckSection from "@/components/ScheduleRiskCheckSection";
import ConversationFollowUpsSection from "@/components/ConversationFollowUpsSection";
import LeadReviewSection from "@/components/LeadReviewSection";
import "./settings-review.css";
import "./settings-live-exact.css";

type SettingsTab = "form" | "widget" | "booking" | "email" | "reactivation" | "general" | "pay" | "responses" | "migration" | "teamPhones";
type SettingRow = { key: string; value: string; label: string; description: string | null; fieldType: string };
type FlowId = "A" | "B" | "C" | "split";
type CustomRuleDraft = { id?: number; label: string; type: "bonus" | "deduction"; amount: string; description: string };

const TABS: Array<{ id: SettingsTab; label: string; icon: typeof Settings }> = [
  { id: "form", label: "Form SMS", icon: FileText },
  { id: "widget", label: "Widget SMS", icon: MessageCircle },
  { id: "booking", label: "Booking Widget", icon: Sparkles },
  { id: "email", label: "Email Leads", icon: Mail },
  { id: "reactivation", label: "Reactivation", icon: RefreshCw },
  { id: "general", label: "General", icon: Settings },
  { id: "pay", label: "Pay Rules", icon: CircleDollarSign },
  { id: "responses", label: "Responses", icon: MessageSquare },
  { id: "migration", label: "Launch27 migration", icon: Building2 },
  { id: "teamPhones", label: "Team phones", icon: Phone },
];

const FORM_FLOWS: Array<{ id: Exclude<FlowId, "C">; title: string; copy: string; tone: string }> = [
  { id: "A", title: "Flow A — Madison", copy: "Price-forward conversation that begins with a warm introduction and immediate next-step question.", tone: "blue" },
  { id: "B", title: "Flow B — Jade", copy: "Service-first conversation that gathers the preferred day before presenting the next step.", tone: "coral" },
  { id: "split", title: "A/B Test (50/50)", copy: "Each eligible new lead is randomly assigned Flow A or Flow B.", tone: "violet" },
];

const WIDGET_FLOWS: Array<{ id: FlowId; title: string; copy: string; tone: string }> = [
  ...FORM_FLOWS.slice(0, 2),
  { id: "C", title: "Flow C — Enriched Quote", copy: "Collects service details, add-ons, and date before sending a personalized quote link.", tone: "blue" },
  FORM_FLOWS[2],
];

const formTemplateKeys: Record<FlowId, string[]> = {
  A: ["flowA_sms1", "flowA_sms2", "flowA_sms3", "flowA_sms4", "flowA_sms5", "flowA_sms6", "flowA_sms6_later"],
  B: ["flowB_sms1", "flowB_sms2", "flowB_sms3", "flowB_sms4", "flowB_sms5", "flowB_sms5_later"],
  C: ["flowC_sms1", "flowC_sms2", "flowC_sms3", "flowC_sms4"],
  split: ["flowA_sms1", "flowA_sms2", "flowA_sms3", "flowA_sms4", "flowA_sms5", "flowA_sms6", "flowA_sms6_later", "flowB_sms1", "flowB_sms2", "flowB_sms3", "flowB_sms4", "flowB_sms5", "flowB_sms5_later"],
};

const widgetTemplateKeys: Record<FlowId, string[]> = {
  A: ["widgetFlowA_sms1", ...formTemplateKeys.A],
  B: ["widgetFlowB_sms1", ...formTemplateKeys.B],
  C: ["widgetFlowC_sms1", "widgetFlowC_sms2", "widgetFlowC_sms3", "widgetFlowC_sms4"],
  split: ["widgetFlowA_sms1", ...formTemplateKeys.A, "widgetFlowB_sms1", ...formTemplateKeys.B],
};

const emailTemplateKeys = ["emailFlowA_sms1", ...formTemplateKeys.A.slice(1)];
const generalGroups = [
  { title: "Customer Tracker", keys: ["trackerSmsEnabled", "trackerSmsTemplate"] },
  { title: "Reviews & Ratings", keys: ["googleReviewUrl", "autoGoogleReviewOnFiveStar", "googleReviewSmsTemplate"] },
  { title: "Business Info", keys: ["businessName", "businessPhone"] },
  { title: "Call Notifications", keys: ["callAlertEnabled", "callAlertPhone"] },
];
const knownServices = ["Window Cleaning", "Carpet Cleaning", "Junk Removal", "Office Cleaning", "Post-Construction Cleaning", "Move-In / Move-Out Cleaning", "Deep Cleaning", "Standard Cleaning"];

function initialTab(): SettingsTab {
  if (window.location.pathname === "/admin/widget-config") return "booking";
  const requested = new URLSearchParams(window.location.search).get("tab");
  return TABS.some((tab) => tab.id === requested) ? requested as SettingsTab : "form";
}

function previewValue(value: string) {
  return value
    .replaceAll("{firstName}", "Taylor")
    .replaceAll("{bedrooms}", "3")
    .replaceAll("{bathrooms}", "2")
    .replaceAll("{serviceType}", "Standard Cleaning")
    .replaceAll("{price}", "180")
    .replaceAll("{day}", "Thursday")
    .replaceAll("{slot}", "Thursday at 9 AM")
    .replaceAll("{slot1}", "Thursday at 9 AM")
    .replaceAll("{slot2}", "Saturday at 10 AM")
    .replaceAll("{timePref}", "Morning")
    .replaceAll("{address}", "123 Main St, Washington, DC")
    .replaceAll("{reviewLink}", "https://share.google/example");
}

function FlowSelector({ flows, selected, onSelect, saving, locked = false }: { flows: Array<{ id: FlowId; title: string; copy: string; tone: string }>; selected: FlowId; onSelect: (flow: FlowId) => void; saving: boolean; locked?: boolean }) {
  return <div className="settings-flow-grid">
    {flows.map((flow) => <button key={flow.id} type="button" disabled={locked || saving} className={`settings-flow is-${flow.tone} ${selected === flow.id ? "is-active" : ""}`} onClick={() => onSelect(flow.id)}>
      <strong>{flow.title}</strong><p>{flow.copy}</p>{selected === flow.id && <i><Check size={12} />{locked ? "Fixed flow" : "Selected"}</i>}
    </button>)}
  </div>;
}

function TemplateEditor({ rows, drafts, onDraft, onSave, savingKey }: { rows: SettingRow[]; drafts: Record<string, string>; onDraft: (key: string, value: string) => void; onSave: (key: string) => void; savingKey: string | null }) {
  if (!rows.length) return <div className="settings-live-empty">No message templates are available for this flow.</div>;
  return <section className="settings-card settings-templates"><header><div><span>Message templates</span><h2>Conversation scripts</h2><p>These are the saved production scripts. Edits are held locally until the individual Save button is selected.</p></div></header>{rows.map((row, index) => {
    const value = drafts[row.key] ?? row.value;
    const dirty = value !== row.value;
    return <section className="settings-template" key={row.key}><div><b>SMS {index + 1} · {row.label.replace(/^.*?SMS \d+(?:: )?/, "")}</b><small>{row.description ?? "Saved message template"}</small></div><textarea value={value} onChange={(event) => onDraft(row.key, event.target.value)} rows={3} /><button type="button" disabled={!dirty || savingKey === row.key} onClick={() => onSave(row.key)}>{savingKey === row.key ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}{savingKey === row.key ? "Saving" : "Save"}</button></section>;
  })}</section>;
}

/** Autonomous booking actions (owner-approved 2026-11-29): one master switch and one per action, all off by default. */
function AutopilotSwitchesLive() {
  const utils = trpc.useUtils();
  const switches = trpc.settings.autopilotSwitches.useQuery(undefined, { retry: false });
  const save = trpc.settings.setAutopilotSwitch.useMutation({ onSettled: () => void utils.settings.autopilotSwitches.invalidate() });
  return <section className="settings-card" aria-label="AI booking actions"><header><div><span>Automation</span><h2>AI booking actions</h2>
    <p>When switched on, LeadFlow AI completes these booking changes by itself and closes resolved tasks. Anything unclear or failed stays open for staff. Launch27 bookings and team changes always stay with staff.</p></div></header>
    <div className="settings-live-fields">{switches.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : switches.isError ? <div className="settings-live-empty">Only admin staff can view or change these switches.</div>
      : (switches.data?.switches ?? []).map(row => <article key={row.key} className="settings-live-field"><div><b>{row.label}</b>{row.description && <p>{row.description}</p>}</div>
        <button type="button" className={`settings-toggle ${row.enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={row.enabled}
          onClick={() => save.mutate({ key: row.key, enabled: !row.enabled })}>{row.enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{row.enabled ? "Enabled" : "Disabled"}</span></button></article>)}</div>
  </section>;
}

/** Rolling native recurring visits (owner-approved 2026-11-30): off by default; "Run now" does the same as the nightly run. */
function NativeRecurrenceLive() {
  const utils = trpc.useUtils();
  const state = trpc.settings.nativeRecurrence.useQuery(undefined, { retry: false });
  const save = trpc.settings.setNativeRecurrence.useMutation({ onSettled: () => void utils.settings.nativeRecurrence.invalidate() });
  const run = trpc.settings.runNativeRecurrenceNow.useMutation({ onSettled: () => void utils.settings.nativeRecurrence.invalidate() });
  const enabled = state.data?.enabled ?? false;
  const last = state.data?.lastRun as null | { at: number; by: string; horizonEnd: string; bookingsChecked: number; visitsCreated: number; stoppedCount?: number; errors: number;
    stopped: Array<{ publicBookingNumber: string; reason: string }> };
  return <section className="settings-card" aria-label="Recurring visits"><header><div><span>Scheduling</span><h2>Recurring visits</h2>
    <p>Keeps every active recurring LeadFlow booking scheduled 90 days ahead, every night. Skipped, cancelled and moved visits are never brought back; completed visits, prices and payments are never changed; nothing is sent.</p></div></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <><article className="settings-live-field"><div><b>Keep 90 days scheduled</b><p>Off until you turn it on.</p></div>
        <button type="button" className={`settings-toggle ${enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={enabled}
          onClick={() => save.mutate({ enabled: !enabled })}>{enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{enabled ? "Enabled" : "Disabled"}</span></button></article>
        <article className="settings-live-field"><div><b>Last run</b>{last ? <p>{new Date(last.at).toLocaleString()} ({last.by}): {last.bookingsChecked} bookings checked, {last.visitsCreated} visits added up to {last.horizonEnd}{(last.stoppedCount ?? last.stopped.length) ? `, ${last.stoppedCount ?? last.stopped.length} need staff` : ""}{last.errors ? `, ${last.errors} errors` : ""}.</p> : <p>Not run yet.</p>}
          {last?.stopped?.length ? <ul>{last.stopped.slice(0, 10).map(row => <li key={`${row.publicBookingNumber}-${row.reason}`}>{row.publicBookingNumber}: {row.reason}</li>)}</ul> : null}</div>
          <button type="button" className="settings-quiet" disabled={!enabled || run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 size={14} className="animate-spin" /> : null}Run now</button></article>
        {run.error && <small role="alert">{run.error.message}</small>}</>}
      {!state.isError && <UnscheduledBookingsLive />}</div>
  </section>;
}

/** Cleaning reminder emails (owner-approved 2026-12-26): one on/off switch, off by default, admin staff only. */
function ReminderEmailsLive() {
  const utils = trpc.useUtils();
  const state = trpc.settings.reminderEmails.useQuery(undefined, { retry: false });
  const save = trpc.settings.setReminderEmails.useMutation({ onSettled: () => void utils.settings.reminderEmails.invalidate() });
  const enabled = state.data?.enabled ?? false;
  const last = state.data?.lastRun as null | { at: number; sent: number; failed: number; optedOut: number; already: number; changed: number; skipped: number };
  const [testTo, setTestTo] = useState("");
  const [testKind, setTestKind] = useState<"3day" | "1day">("3day");
  const [testHint, setTestHint] = useState(false);
  const test = trpc.settings.sendTestReminderEmail.useMutation();
  const sent = test.data;
  return <section className="settings-card" aria-label="Reminder emails"><header><div><span>Customers</span><h2>Reminder emails</h2>
    <p>Every morning at 9 AM, customers whose cleaning is 3 days away or tomorrow get a reminder email with buttons to reschedule, skip or cancel, and add it to their calendar in My Home. Each cleaning gets each email once. Customers can stop them from the email.</p></div></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <><article className="settings-live-field"><div><b>Send reminder emails</b><p>Off until you turn it on.</p></div>
        <button type="button" className={`settings-toggle ${enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={enabled}
          onClick={() => save.mutate({ enabled: !enabled })}>{enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{enabled ? "Enabled" : "Disabled"}</span></button></article>
        <article className="settings-live-field"><div><b>Last run</b><p>{last ? `${new Date(last.at).toLocaleString()}: ${last.sent} sent, ${last.failed} failed, ${last.optedOut} stopped by the customer, ${last.skipped} with no email on file.` : "Not run yet."}</p></div></article>
        <article className="settings-live-field"><div><b>Send me a test email</b>
          <p>{sent ? (sent.sample
            ? `Sent to ${sent.to}: a sample cleaning on ${sent.jobDate}. That address has no upcoming cleaning, so the buttons open the My Home sign-in page.`
            : `Sent to ${sent.to}: its cleaning on ${sent.jobDate}. The buttons open that customer's My Home.`)
            : "Sends the real reminder email to one address now, even while reminders are off. If the address has an upcoming cleaning, the email is for that cleaning; otherwise it shows a sample cleaning."}</p>
          <input aria-label="Test email address" type="email" placeholder="you@example.com" value={testTo} onChange={event => setTestTo(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter" && testTo.trim() && !test.isPending) test.mutate({ to: testTo.trim(), kind: testKind }); }} />
          <select aria-label="Which reminder" value={testKind} onChange={event => setTestKind(event.target.value as "3day" | "1day")}>
            <option value="3day">3 days before</option><option value="1day">1 day before</option></select></div>
          <button type="button" className="settings-quiet" disabled={test.isPending} onClick={() => testTo.trim() ? test.mutate({ to: testTo.trim(), kind: testKind }) : setTestHint(true)}>{test.isPending ? "Sending..." : "Send test"}</button></article>
        {testHint && !testTo.trim() ? <small role="alert">Type the email address to send the test to.</small> : null}
        {(save.error || test.error) && <small role="alert">{(save.error ?? test.error)?.message}</small>}</>}</div>
  </section>;
}

/** The new salesperson for new customers' texts (owner-approved 2026-12-15): one on/off switch, off by default, admin staff only.
 * Test numbers (owner-approved 2026-12-15): while any are listed, it answers only those numbers. */
export function SalesAgentSwitchLive() {
  const utils = trpc.useUtils();
  const state = trpc.settings.salesAgentSwitch.useQuery(undefined, { retry: false });
  const save = trpc.settings.setSalesAgentSwitch.useMutation({ onSettled: () => void utils.settings.salesAgentSwitch.invalidate() });
  const savePhones = trpc.settings.setSalesAgentTestPhones.useMutation({ onSettled: () => void utils.settings.salesAgentSwitch.invalidate() });
  const saveModel = trpc.settings.setSalesAgentModel.useMutation({ onSettled: () => void utils.settings.salesAgentSwitch.invalidate() });
  const [testPhones, setTestPhones] = useState<string | null>(null);
  const enabled = state.data?.enabled ?? false;
  const phones = testPhones ?? state.data?.testPhones ?? "";
  const opus = state.data?.model === "opus";
  return <section className="settings-card" aria-label="AI salesperson"><header><div><span>Automation</span><h2>AI salesperson</h2>
    <p>On: texts from new customers (no LeadFlow or Launch27 booking, no customer account, not a team member) are answered by the new AI salesperson: prices, questions, booking and the payment link. Everyone else, and anyone the AI is paused for, stays with the existing AI. Off: the existing AI answers everyone, as before.</p></div></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <article className="settings-live-field"><div><b>AI: new salesperson for new customers</b><p>Off until you turn it on. Takes effect from the next text.</p></div>
        <button type="button" className={`settings-toggle ${enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={enabled}
          onClick={() => save.mutate({ enabled: !enabled })}>{enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{enabled ? "Enabled" : "Disabled"}</span></button></article>}
      {!state.isLoading && !state.isError && <article className="settings-live-field"><div><b>Test numbers only</b>
        <p>{state.data?.testPhones ? `Only these numbers get the AI salesperson: ${state.data.testPhones}. Everyone else stays with the existing AI.` : "Empty: every new customer gets the AI salesperson while it's on. List numbers to try it on your own phone first."}</p>
        <input aria-label="AI salesperson test phone numbers" placeholder="(215) 555-0101, (215) 555-0102" value={phones} onChange={event => setTestPhones(event.target.value)} /></div>
        <button type="button" className="settings-quiet" disabled={savePhones.isPending || testPhones === null} onClick={() => { savePhones.mutate({ testPhones: phones }); setTestPhones(null); }}>Save numbers</button></article>}
      {!state.isLoading && !state.isError && <article className="settings-live-field"><div><b>Use Opus 5.6</b>
        <p>{opus ? "On: the AI salesperson's replies are written by Opus 5.6 (costs about 2x Sonnet). Everything else stays on Sonnet 5.6." : "Off: the AI salesperson uses Sonnet 5.6, as usual. Turn on to try Opus 5.6 for its replies (costs about 2x). Takes effect from the next text."}</p></div>
        <button type="button" className={`settings-toggle ${opus ? "is-on" : ""}`} disabled={saveModel.isPending} aria-pressed={opus}
          onClick={() => saveModel.mutate({ model: opus ? "sonnet" : "opus" })}>{opus ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{opus ? "Opus 5.6" : "Sonnet 5.6"}</span></button></article>}
      {(save.error || savePhones.error || saveModel.error) && <small role="alert">{(save.error ?? savePhones.error ?? saveModel.error)?.message}</small>}</div>
  </section>;
}

const AI_GROUP_TITLES: Record<AiFunctionGroup, string> = { texts: "Customer texts, emails and calls", teammates: "Maya and the board teammates", background: "Background jobs" };
const AI_PRICE_NOTE: Record<AiModelChoice, string> = {
  sonnet: "$2 in / $10 out per million tokens",
  haiku: "$0.10 in / $0.50 out per million tokens ($0.50 / $2.50 when one request is over 100K tokens)",
  opus: "$4 in / $20 out per million tokens",
  haiku_check: "Haiku's price for checks that find nothing new; Sonnet's when there's work",
  haiku_works: "Haiku's price for routine work; Sonnet's for the hard cases it hands over",
};

/** AI models (AI cost Phase 3, owner-approved 2026-12-31): which model does each AI job. Takes effect from the next AI call;
 * choose Sonnet 5.6 to go back. Admin staff only. */
export function AiModelsLive() {
  const utils = trpc.useUtils();
  const state = trpc.settings.aiModels.useQuery(undefined, { retry: false });
  const save = trpc.settings.setAiModel.useMutation({ onSettled: () => void utils.settings.aiModels.invalidate() });
  const groups: AiFunctionGroup[] = ["texts", "teammates", "background"];
  return <section className="settings-card" aria-label="AI models"><header><div><span>Automation</span><h2>AI models</h2>
    <p>Which AI model does each job. Sonnet 5.6 does everything that decides, acts or writes to people unless you change it. If a cheaper model can't finish a job, Sonnet 5.6 takes it over. A change takes effect from the next AI call (within 30 seconds), with no redeploy; choose Sonnet 5.6 to go back. The AI salesperson's model is in its own box.</p></div></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : groups.map((group) => <div key={group} data-ai-model-group={group}><b>{AI_GROUP_TITLES[group]}</b>
        {AI_FUNCTIONS.filter((fn) => fn.group === group).map((fn) => {
          const choice = (state.data?.choices as Record<string, AiModelChoice> | undefined)?.[fn.key] ?? fn.defaultChoice;
          return <article key={fn.key} className="settings-live-field"><div><b>{fn.label}</b>
            <p>{fn.detail} {choice === fn.defaultChoice ? "(the default)" : `Default: ${AI_MODEL_CHOICE_LABELS[fn.defaultChoice]}.`} {AI_PRICE_NOTE[choice]}.</p></div>
            <select aria-label={`AI model: ${fn.label}`} value={choice} disabled={save.isPending}
              onChange={(event) => save.mutate({ key: fn.key, choice: event.target.value as AiModelChoice })}>
              {aiFunction(fn.key).choices.map((option) => <option key={option} value={option}>{AI_MODEL_CHOICE_LABELS[option]}</option>)}</select></article>;
        })}</div>)}
      {save.error && <small role="alert">{save.error.message}</small>}</div>
  </section>;
}

/** Maya in Command Chat (owner-approved 2026-12-19): one on/off switch, on by default, admin staff only. */
export function MayaSwitchLive() {
  const utils = trpc.useUtils();
  const state = trpc.settings.mayaSwitch.useQuery(undefined, { retry: false });
  const save = trpc.settings.setMayaSwitch.useMutation({ onSettled: () => void utils.settings.mayaSwitch.invalidate() });
  const enabled = state.data?.enabled ?? true;
  return <section className="settings-card" aria-label="Maya and the board teammates"><header><div><span>Automation</span><h2>Maya and the board teammates</h2>
    <p>On: when anyone tags @Maya in Command Chat, or one of a board's AI teammates on that board (or replies to them), they answer and do what was asked: look things up, text customers, change or book cleanings, send payment links, start Get ETA, handle tasks and add notes. They never charge cards or give refunds. Off: tagging them does nothing.</p></div></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <article className="settings-live-field"><div><b>AI: Maya and the board teammates answer in chat</b><p>On unless you turn it off. Takes effect from the next message.</p></div>
        <button type="button" className={`settings-toggle ${enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={enabled}
          onClick={() => save.mutate({ enabled: !enabled })}>{enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{enabled ? "Enabled" : "Disabled"}</span></button></article>}
      {save.error && <small role="alert">{save.error.message}</small>}</div>
  </section>;
}

/** Live board updates (owner-approved 2027-01-02): one on/off switch, on unless turned off, admin staff only. */
export function LiveBoardUpdatesLive() {
  const utils = trpc.useUtils();
  const state = trpc.settings.liveBoardUpdates.useQuery(undefined, { retry: false });
  const save = trpc.settings.setLiveBoardUpdates.useMutation({ onSettled: () => { void utils.settings.liveBoardUpdates.invalidate(); void utils.opsChat.liveBoardUpdates.invalidate(); } });
  const enabled = state.data?.enabled ?? true;
  return <section className="settings-card" aria-label="Live board updates"><header><div><span>Speed</span><h2>Live board updates</h2>
    <p>On: boards catch up on what they missed after a connection drop instead of reloading everything, download only what changed, show Claim and Mark done at once (and go back with a note if the save fails), redraw only the cards that changed, and check in full every 2 minutes. Off: boards work exactly as before.</p></div></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <article className="settings-live-field"><div><b>Boards: live board updates</b><p>On unless you turn it off. Open boards pick it up within 5 minutes, or at once after a reload.</p></div>
        <button type="button" className={`settings-toggle ${enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={enabled}
          onClick={() => save.mutate({ enabled: !enabled })}>{enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{enabled ? "Enabled" : "Disabled"}</span></button></article>}
      {save.error && <small role="alert">{save.error.message}</small>}</div>
  </section>;
}

/** Felix on his own (owner, 2026-12-30): off from the release on; one switch turns his own work back on. Admin staff only. */
export function FelixOnOwnLive() {
  const utils = trpc.useUtils();
  const state = trpc.settings.felixOnOwn.useQuery(undefined, { retry: false });
  const save = trpc.settings.setFelixOnOwn.useMutation({ onSettled: () => void utils.settings.felixOnOwn.invalidate() });
  const enabled = state.data?.enabled ?? false;
  return <section className="settings-card" aria-label="Felix on his own"><header><div><span>Automation</span><h2>Felix on his own</h2>
    <p>Off: Felix only answers when someone tags or replies to him. LeadFlow doesn't start him on new cards, check-backs, timers, hand-offs from other teammates or the 7:00 AM check, and nobody else takes that work. His cards, alerts and texts to the office still come as usual and close themselves the usual way. On: Felix works on his own as before, on cards made from then on.</p></div></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <article className="settings-live-field"><div><b>AI: Felix works on his own</b><p>Off until you turn it on. Takes effect within a minute.</p></div>
        <button type="button" className={`settings-toggle ${enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={enabled}
          onClick={() => save.mutate({ enabled: !enabled })}>{enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{enabled ? "Enabled" : "Disabled"}</span></button></article>}
      {save.error && <small role="alert">{save.error.message}</small>}</div>
  </section>;
}

/** Urgent same-day texts (owner-approved 2026-12-18): when a team can't get in, LeadFlow texts the customer on its own and
 * checks back with the team; calls only after someone presses "Yes, call …". Off by default; test numbers limit it. Admin only. */
function UrgentSameDayTextsLive() {
  const utils = trpc.useUtils();
  const state = trpc.lockoutCase.settings.useQuery(undefined, { retry: false });
  const save = trpc.lockoutCase.setEnabled.useMutation({ onSettled: () => void utils.lockoutCase.settings.invalidate() });
  const savePhones = trpc.lockoutCase.setTestPhones.useMutation({ onSettled: () => void utils.lockoutCase.settings.invalidate() });
  const tryIt = trpc.lockoutCase.stagingStart.useMutation();
  const [testPhones, setTestPhones] = useState<string | null>(null);
  const enabled = state.data?.enabled ?? false;
  const phones = testPhones ?? state.data?.testPhones ?? "";
  return <section className="settings-card" aria-label="Urgent same-day texts"><header><div><span>Automation</span><h2>Urgent same-day texts</h2>
    <p>On: when a team texts that they can't get in, LeadFlow texts the customer right away, checks back with the team after 5 minutes and asks you in Command Chat before calling anyone. Off: the Command Chat card asks you before anything is sent. Nobody who opted out, or whose texts staff are handling, is texted on its own.</p></div></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <article className="settings-live-field"><div><b>AI texts on its own for urgent same-day problems</b><p>Off until you turn it on.</p></div>
        <button type="button" className={`settings-toggle ${enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={enabled}
          onClick={() => save.mutate({ enabled: !enabled })}>{enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{enabled ? "Enabled" : "Disabled"}</span></button></article>}
      {!state.isLoading && !state.isError && <article className="settings-live-field"><div><b>Test numbers only</b>
        <p>{state.data?.testPhones ? `LeadFlow texts on its own only these numbers: ${state.data.testPhones}. For everyone else the card asks you first.` : "Empty: LeadFlow texts any customer or team on its own while it's on. List your own phones (customer and team) to try it first."}</p>
        <input aria-label="Urgent same-day texts test phone numbers" placeholder="(215) 555-0101, (215) 555-0102" value={phones} onChange={event => setTestPhones(event.target.value)} /></div>
        <button type="button" className="settings-quiet" disabled={savePhones.isPending || testPhones === null} onClick={() => { savePhones.mutate({ testPhones: phones }); setTestPhones(null); }}>Save numbers</button></article>}
      {state.data?.stagingTools && <article className="settings-live-field"><div><b>Try a lockout (staging only)</b>
        <p>{tryIt.data?.messageId ? "Done: the lockout card is on the Same Day Operations board, with test buttons." : "Adds an invented lockout (Team Rosa at Emily Carter's) to the Same Day Operations board. Nothing is really sent or called."}</p></div>
        <button type="button" className="settings-quiet" disabled={tryIt.isPending} onClick={() => tryIt.mutate()}>{tryIt.isPending ? <Loader2 size={14} className="animate-spin" /> : null}Try a lockout</button></article>}
      {(save.error || savePhones.error || tryIt.error) && <small role="alert">{(save.error ?? savePhones.error ?? tryIt.error)?.message}</small>}</div>
  </section>;
}

/** Automatic lead follow-up texts (Leads Phase B1, owner-approved 2026-12-13): Off by default; Preview logs what would be sent
 * without sending; On sends (only to test numbers when any are listed). "Run now" does the same as the 5-minute run. */
const LEAD_TEXT_MODES = [
  { mode: "off", label: "Off", help: "Nothing is sent." },
  { mode: "preview", label: "Preview only", help: "Nothing is sent. Each text that would go out is listed below." },
  { mode: "on", label: "On", help: "Texts are sent from the main lead line." },
] as const;
const LEAD_TEXT_STEP = { t1: "Text 1", t2: "Text 2", offer: "Offer", last: "Last text" } as const;
const LEAD_TEXT_STATUS = { sending: "Sent", sent: "Sent", failed: "Didn't send", preview: "Preview", held: "Held (not a test number)", skipped: "Skipped" } as const;

function LeadFollowUpTextsLive() {
  const utils = trpc.useUtils();
  const state = trpc.leadBoard.followUpTexts.useQuery(undefined, { retry: false });
  const refresh = () => void utils.leadBoard.followUpTexts.invalidate();
  const save = trpc.leadBoard.setFollowUpTexts.useMutation({ onSettled: refresh });
  const run = trpc.leadBoard.runFollowUpTextsNow.useMutation({ onSettled: refresh });
  const [testPhones, setTestPhones] = useState<string | null>(null);
  const settings = state.data?.settings;
  const mode = settings?.mode ?? "off";
  const phones = testPhones ?? (settings?.testPhones ?? []).join(", ");
  const choose = (next: "off" | "preview" | "on") => {
    if (next === "on" && !window.confirm(phones.trim() ? `Turn on automatic lead texts for the test numbers only (${phones})?` : "Turn on automatic lead texts for every new lead from now on? Texts go out from the main lead line.")) return;
    save.mutate({ mode: next, testPhones: phones });
  };
  return <section className="settings-card" aria-label="Automatic lead follow-up texts"><header><div><span>Leads</span><h2>Automatic lead follow-up texts</h2>
    <p>Four texts from Madison over 7 days, between the office's calls: after the first unanswered call, day 1, the $20/$30 offer (day 2 or day 5), and a last text on day 7. Mon–Sat 8 AM–7 PM ET, one a day at most, never within 3 hours of another text. They stop as soon as the lead replies, calls, books, says not interested, talks with us or texts STOP. Only leads that arrive after you turn this on get texts.</p></div><em>{LEAD_TEXT_MODES.find(item => item.mode === mode)?.label}</em></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <><article className="settings-live-field"><div><b>Mode</b><p>{LEAD_TEXT_MODES.find(item => item.mode === mode)?.help}{settings?.sinceMs && mode !== "off" ? ` Leads from ${new Date(settings.sinceMs).toLocaleString()}.` : ""}</p></div>
          <div className="settings-lead-text-modes" role="group" aria-label="Automatic lead texts mode">{LEAD_TEXT_MODES.map(item => <button type="button" key={item.mode} className={`settings-quiet ${mode === item.mode ? "is-active" : ""}`} aria-pressed={mode === item.mode} disabled={save.isPending} onClick={() => choose(item.mode)}>{item.label}</button>)}</div></article>
        <article className="settings-live-field"><div><b>Test numbers</b><p>While any are listed, only these numbers get real texts; other leads are logged as held.</p>
          <input aria-label="Test phone numbers" placeholder="(215) 555-0101, (215) 555-0102" value={phones} onChange={event => setTestPhones(event.target.value)} /></div>
          <button type="button" className="settings-quiet" disabled={save.isPending || testPhones === null} onClick={() => { save.mutate({ mode, testPhones: phones }); setTestPhones(null); }}>Save numbers</button></article>
        <article className="settings-live-field"><div><b>Run now</b><p>Does the same as the 5-minute run.{run.data ? ` Last run: ${run.data.sent} sent, ${run.data.previewed} preview, ${run.data.held} held, ${run.data.skipped} skipped, ${run.data.failed} didn't send.` : ""}</p></div>
          <button type="button" className="settings-quiet" disabled={mode === "off" || run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 size={14} className="animate-spin" /> : null}Run now</button></article>
        {(save.error || run.error) && <small role="alert">{(save.error ?? run.error)?.message}</small>}
        <article className="settings-live-field settings-lead-text-log"><div><b>Latest automatic texts</b>
          {state.data?.recent.length ? <ul>{state.data.recent.map(row => <li key={`${row.leadPhone}-${row.step}-${row.createdAtMs}`}>
            <span>{new Date(row.sentAtMs ?? row.createdAtMs).toLocaleString()} · {row.leadName ?? `…${row.leadPhone.slice(-4)}`} · {LEAD_TEXT_STEP[row.step]} · <b>{LEAD_TEXT_STATUS[row.status]}</b>{row.reason && row.status === "skipped" ? ` (${row.reason.replace(/_/g, " ")})` : ""}{row.error ? ` (${row.error})` : ""}</span>
            {row.body && <q>{row.body}</q>}</li>)}</ul> : <p>None yet.</p>}</div></article></>}
    </div>
  </section>;
}

/** One-time catch-up (owner, 2026-12-01): booked bookings that have no appointment yet are listed; confirm to put them on the schedule. */
function UnscheduledBookingsLive() {
  const utils = trpc.useUtils();
  const state = trpc.settings.unscheduledBookings.useQuery(undefined, { retry: false });
  const place = trpc.settings.placeUnscheduledBookings.useMutation({ onSettled: () => void utils.settings.unscheduledBookings.invalidate() });
  const rows = state.data?.bookings ?? [];
  const last = state.data?.lastRun ?? null;
  const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  const confirm = () => {
    if (window.confirm(`Put ${rows.length} booking${rows.length === 1 ? "" : "s"} on the schedule? Nothing is sent to customers or teams.`))
      place.mutate({ bookingIds: rows.map(row => row.bookingId) });
  };
  return <article className="settings-live-field" aria-label="Bookings not on the schedule"><div><b>Bookings not on the schedule</b>
    {state.isLoading ? <p>Checking…</p> : rows.length
      ? <><p>{rows.length} booked booking{rows.length === 1 ? " has" : "s have"} no appointment yet (no team was assigned). They go on the schedule as Unassigned, or with their team.</p>
        <ul>{rows.slice(0, 50).map(row => <li key={row.bookingId}>{row.customerName} · {row.publicBookingNumber} · {day(row.date)} {row.time}{row.teamName ? ` · ${row.teamName}` : ""}</li>)}</ul>
        {rows.length > 50 && <p>…and {rows.length - 50} more.</p>}</>
      : <p>Every booked booking is on the schedule.</p>}
    {last && <p>Last done {new Date(last.at).toLocaleString()} ({last.by}): {last.placed.length} put on the schedule{last.skipped ? `, ${last.skipped} skipped` : ""}.</p>}
    {place.error && <small role="alert">{place.error.message}</small>}</div>
    {rows.length > 0 && <button type="button" className="settings-quiet" disabled={place.isPending} onClick={confirm}>{place.isPending ? <Loader2 size={14} className="animate-spin" /> : null}Put on the schedule</button>}
  </article>;
}

function GeneralSettingField({ row, draft, onDraft, onSave, saving }: { row: SettingRow; draft: string; onDraft: (value: string) => void; onSave: (value: string) => void; saving: boolean }) {
  const isToggle = row.fieldType === "toggle";
  const dirty = draft !== row.value;
  return <article className="settings-live-field"><div><b>{row.label}</b>{row.description && <p>{row.description}</p>}</div>{isToggle ? <button type="button" className={`settings-toggle ${draft === "true" ? "is-on" : ""}`} disabled={saving} aria-pressed={draft === "true"} onClick={() => onSave(draft === "true" ? "false" : "true")}>{draft === "true" ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{draft === "true" ? "Enabled" : "Disabled"}</span></button> : <div className="settings-live-input"><textarea rows={row.fieldType === "textarea" ? 4 : undefined} value={draft} onChange={(event) => onDraft(event.target.value)} />{dirty && <button type="button" className="settings-save" disabled={saving} onClick={() => onSave(draft)}>{saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}Save</button>}</div>}</article>;
}

function ResponseTemplatesLive() {
  const utils = trpc.useUtils();
  const { data: templates = [], isLoading } = trpc.responseTemplates.list.useQuery();
  const create = trpc.responseTemplates.create.useMutation({ onSuccess: () => { utils.responseTemplates.list.invalidate(); setEditor(null); toast.success("Response template created"); } });
  const update = trpc.responseTemplates.update.useMutation({ onSuccess: () => { utils.responseTemplates.list.invalidate(); setEditor(null); toast.success("Response template saved"); } });
  const remove = trpc.responseTemplates.delete.useMutation({ onSuccess: () => { utils.responseTemplates.list.invalidate(); toast.success("Response template deleted"); } });
  const [editor, setEditor] = useState<{ id?: number; title: string; category: string; description: string; message: string; sortOrder: number } | null>(null);
  const save = () => {
    if (!editor || !editor.title.trim() || !editor.category.trim() || !editor.message.trim()) return toast.error("Title, category, and message are required");
    if (editor.id) update.mutate(editor as Required<typeof editor>);
    else create.mutate({ title: editor.title, category: editor.category, description: editor.description, message: editor.message, sortOrder: editor.sortOrder });
  };
  return <section className="settings-single"><section className="settings-card"><header><div><span>Reusable messaging</span><h2>Response templates</h2><p>Saved response templates used by the lead and customer-service composers.</p></div><button type="button" className="settings-quiet" onClick={() => setEditor({ title: "", category: "", description: "", message: "", sortOrder: 0 })}><Plus size={14} />New template</button></header><div className="settings-response-list">{isLoading ? <Loader2 className="settings-live-loader animate-spin" /> : templates.length ? templates.map((template) => <article key={template.id}><span><MessageSquare size={16} /></span><div><i>{template.category}</i><b>{template.title}</b>{template.description && <p>{template.description}</p>}<p className="settings-live-message-preview">{template.message}</p></div><button type="button" onClick={() => setEditor(template)}><Pencil size={14} />Edit</button><button type="button" aria-label={`Delete ${template.title}`} onClick={() => { if (window.confirm(`Delete ${template.title}?`)) remove.mutate({ id: template.id }); }}><Trash2 size={14} /></button></article>) : <div className="settings-live-empty">No response templates have been configured.</div>}</div></section><Dialog open={!!editor} onOpenChange={(open) => !open && setEditor(null)}><DialogContent className="max-w-lg"><DialogHeader><DialogTitle>{editor?.id ? "Edit response template" : "New response template"}</DialogTitle></DialogHeader>{editor && <div className="settings-live-dialog"><label>Title<Input value={editor.title} onChange={(event) => setEditor({ ...editor, title: event.target.value })} /></label><label>Category<Input value={editor.category} onChange={(event) => setEditor({ ...editor, category: event.target.value })} /></label><label>Description<Input value={editor.description} onChange={(event) => setEditor({ ...editor, description: event.target.value })} /></label><label>Message<Textarea rows={6} value={editor.message} onChange={(event) => setEditor({ ...editor, message: event.target.value })} /></label></div>}<DialogFooter><Button variant="outline" onClick={() => setEditor(null)}>Cancel</Button><Button onClick={save} disabled={create.isPending || update.isPending}>{create.isPending || update.isPending ? "Saving…" : "Save"}</Button></DialogFooter></DialogContent></Dialog></section>;
}

function OpenPhoneMappingLive() {
  const sync = trpc.opsChat.syncOpenPhoneUsers.useMutation();
  const assign = trpc.opsChat.setAgentOpenPhoneUserId.useMutation();
  const [result, setResult] = useState<{ matched: Array<{ agentId: number; agentName: string; opUserId: string; opName: string }>; unmatched: Array<{ opUserId: string; opName: string; opEmail: string }>; agentRows: Array<{ id: number; name: string }> } | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const refresh = async () => {
    try { const next = await sync.mutateAsync(); setResult(next); toast.success(`OpenPhone mapping checked: ${next.matched.length} matched.`); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Unable to sync OpenPhone users"); }
  };
  const saveAssignment = async (userId: string) => {
    const agentId = Number(choices[userId]);
    if (!agentId) return;
    try {
      await assign.mutateAsync({ agentId, openPhoneUserId: userId });
      setResult((current) => current ? { ...current, unmatched: current.unmatched.filter((person) => person.opUserId !== userId) } : current);
      toast.success("OpenPhone user assigned");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Unable to assign OpenPhone user"); }
  };
  return <section className="settings-card settings-live-openphone"><header><div><span>Team communications</span><h2>OpenPhone agent mapping</h2><p>Sync the existing OpenPhone team and map any unmatched users to the appropriate LeadFlow agent.</p></div><button type="button" className="settings-quiet" disabled={sync.isPending} onClick={() => void refresh()}>{sync.isPending ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}{sync.isPending ? "Syncing" : "Sync users"}</button></header>{result && <div className="settings-live-openphone-result">{result.matched.length > 0 && <p><CheckCircle2 size={14} />{result.matched.length} user{result.matched.length === 1 ? "" : "s"} matched.</p>}{result.unmatched.map((person) => <div key={person.opUserId}><span>{person.opName || person.opEmail}</span><select value={choices[person.opUserId] ?? ""} onChange={(event) => setChoices((current) => ({ ...current, [person.opUserId]: event.target.value }))}><option value="">Assign agent…</option>{result.agentRows.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select><button type="button" className="settings-save" disabled={!choices[person.opUserId] || assign.isPending} onClick={() => void saveAssignment(person.opUserId)}>Assign</button></div>)}</div>}</section>;
}

function PayRulesLive() {
  const utils = trpc.useUtils();
  const { data: rules, isLoading, refetch } = trpc.settings.getPayRules.useQuery();
  const updateRules = trpc.settings.updatePayRules.useMutation();
  const { data: customRules = [] } = trpc.settings.listCustomPayRules.useQuery();
  const refreshCustomRules = () => utils.settings.listCustomPayRules.invalidate();
  const create = trpc.settings.createCustomPayRule.useMutation({ onSuccess: () => { void refreshCustomRules(); setRuleDraft(null); toast.success("Custom rule created"); } });
  const update = trpc.settings.updateCustomPayRule.useMutation({ onSuccess: () => { void refreshCustomRules(); setRuleDraft(null); toast.success("Custom rule saved"); } });
  const remove = trpc.settings.deleteCustomPayRule.useMutation({ onSuccess: () => { void refreshCustomRules(); toast.success("Custom rule deleted"); } });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [ruleDraft, setRuleDraft] = useState<CustomRuleDraft | null>(null);
  const fields = rules ? [
    ["fiveStarBonus", "Five-star rating bonus", "Bonus after a five-star review", "bonus"], ["photoBonus", "Completion photo bonus", "Bonus after a required completion photo", "bonus"], ["streakBonus", "Streak bonus", "Bonus when the current streak reaches its target", "bonus"], ["streakTarget", "Streak target", "Jobs required for the current streak bonus", "neutral"], ["lowRatingDeduction", "Low-rating deduction", "Deduction after a rating of three stars or fewer", "deduction"], ["noPhotoPenalty", "No-photo penalty", "Deduction when a required completion photo is missing", "deduction"], ["recleanPenalty", "Reclean / poor-service penalty", "Deduction for a recorded reclean", "deduction"],
  ] as const : [];
  const saved = (key: keyof NonNullable<typeof rules>) => edits[key] ?? String(rules?.[key] ?? "");
  const save = async () => {
    if (!rules) return;
    const next = {
      fiveStarBonus: Number(saved("fiveStarBonus")), lowRatingDeduction: Number(saved("lowRatingDeduction")), photoBonus: Number(saved("photoBonus")), noPhotoPenalty: Number(saved("noPhotoPenalty")), streakBonus: Number(saved("streakBonus")), streakTarget: Number(saved("streakTarget")), recleanPenalty: Number(saved("recleanPenalty")),
    };
    if (Object.values(next).some((value) => !Number.isFinite(value) || value < 0) || !Number.isInteger(next.streakTarget) || next.streakTarget < 1) return toast.error("Enter valid non-negative amounts and a whole-number streak target of at least one.");
    await updateRules.mutateAsync(next); await refetch(); setEdits({}); toast.success("Pay rules saved");
  };
  const saveCustom = () => {
    if (!ruleDraft || !ruleDraft.label.trim() || Number(ruleDraft.amount) <= 0) return toast.error("Enter a rule name and a positive amount.");
    const input = { label: ruleDraft.label.trim(), type: ruleDraft.type, amount: Number(ruleDraft.amount), description: ruleDraft.description || undefined };
    if (ruleDraft.id) update.mutate({ id: ruleDraft.id, ...input }); else create.mutate(input);
  };
  return <section className="settings-single"><section className="settings-card"><header><div><span>Compensation controls</span><h2>Pay Rules</h2><p>These saved values are used for future rating and payroll calculations.</p></div><em>Live</em></header><div className="settings-pay-list">{isLoading ? <Loader2 className="settings-live-loader animate-spin" /> : fields.map(([key, label, description, type]) => <article key={key}><span className={`settings-live-pay-tone is-${type}`}>{type === "bonus" ? <TrendingUp size={14} /> : type === "deduction" ? <TrendingDown size={14} /> : <Zap size={14} />}</span><div><b>{label}</b><small>{description}</small></div><label>{key === "streakTarget" ? "" : "$"}<input type="number" min={key === "streakTarget" ? 1 : 0} step={key === "streakTarget" ? 1 : 0.5} value={saved(key)} onChange={(event) => setEdits((current) => ({ ...current, [key]: event.target.value }))} />{key === "streakTarget" ? "jobs" : ""}</label></article>)}</div><footer><button type="button" className="settings-save" disabled={!Object.keys(edits).length || updateRules.isPending} onClick={save}>{updateRules.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}Save pay rules</button></footer></section><section className="settings-card settings-live-custom-rules"><header><div><span>Additional compensation</span><h2>Custom bonuses & deductions</h2><p>Production custom rules are editable here without changing the review-shell layout.</p></div><button type="button" className="settings-quiet" onClick={() => setRuleDraft({ label: "", type: "bonus", amount: "", description: "" })}><Plus size={14} />Add rule</button></header><div className="settings-pay-list">{customRules.map((rule) => <article key={rule.id} className={!rule.isActive ? "is-inactive" : ""}><button type="button" className={`settings-toggle ${rule.isActive ? "is-on" : ""}`} aria-pressed={!!rule.isActive} onClick={() => update.mutate({ id: rule.id, isActive: !rule.isActive })}>{rule.isActive ? <ToggleRight size={25} /> : <ToggleLeft size={25} />}</button><div><b>{rule.label}</b><small>{rule.description || "No description"}</small></div><label>{rule.type === "bonus" ? "+" : "-"}${Number(rule.amount).toFixed(2)}</label><button type="button" onClick={() => setRuleDraft({ id: rule.id, label: rule.label, type: rule.type as "bonus" | "deduction", amount: String(rule.amount), description: rule.description || "" })}><Pencil size={14} /></button><button type="button" onClick={() => { if (window.confirm(`Delete ${rule.label}?`)) remove.mutate({ id: rule.id }); }}><Trash2 size={14} /></button></article>)}{!customRules.length && <div className="settings-live-empty">No custom pay rules have been configured.</div>}</div></section><Dialog open={!!ruleDraft} onOpenChange={(open) => !open && setRuleDraft(null)}><DialogContent className="max-w-md"><DialogHeader><DialogTitle>{ruleDraft?.id ? "Edit custom pay rule" : "Add custom pay rule"}</DialogTitle></DialogHeader>{ruleDraft && <div className="settings-live-dialog"><label>Rule name<Input value={ruleDraft.label} onChange={(event) => setRuleDraft({ ...ruleDraft, label: event.target.value })} /></label><label>Type<select value={ruleDraft.type} onChange={(event) => setRuleDraft({ ...ruleDraft, type: event.target.value as "bonus" | "deduction" })}><option value="bonus">Bonus</option><option value="deduction">Deduction</option></select></label><label>Amount<Input type="number" min="0.01" step="0.50" value={ruleDraft.amount} onChange={(event) => setRuleDraft({ ...ruleDraft, amount: event.target.value })} /></label><label>Description<Input value={ruleDraft.description} onChange={(event) => setRuleDraft({ ...ruleDraft, description: event.target.value })} /></label></div>}<DialogFooter><Button variant="outline" onClick={() => setRuleDraft(null)}>Cancel</Button><Button onClick={saveCustom} disabled={create.isPending || update.isPending}>{create.isPending || update.isPending ? "Saving…" : "Save rule"}</Button></DialogFooter></DialogContent></Dialog></section>;
}

export default function SettingsExactLive() {
  const { data: data, isLoading, refetch } = trpc.settings.getAll.useQuery();
  const update = trpc.settings.update.useMutation();
  const { data: bookingDraft, refetch: refetchBookingDraft } = trpc.settings.getBookingWidgetDraft.useQuery();
  const updateBookingDraft = trpc.settings.updateBookingWidgetDraft.useMutation();
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [notice, setNotice] = useState("Live Settings workspace · production values load here; no change is made until you save a control.");
  const rows = useMemo(() => data ?? [] as SettingRow[], [data]);
  const byKey = useMemo(() => Object.fromEntries(rows.map((row) => [row.key, row])) as Record<string, SettingRow>, [rows]);
  const current = (key: string) => drafts[key] ?? byKey[key]?.value ?? "";
  const activeFlowKey = activeTab === "widget" ? "widgetSmsFlow" : byKey.formSmsFlow ? "formSmsFlow" : "smsFlow";
  const flowValue = activeTab === "email" ? "A" : current(activeFlowKey);
  const selectedFlow: FlowId = (activeTab === "form" && flowValue === "C" ? "B" : (["A", "B", "C", "split"].includes(flowValue) ? flowValue : "B")) as FlowId;
  const availableFlows = activeTab === "widget" ? WIDGET_FLOWS : FORM_FLOWS;
  const templateKeys = activeTab === "widget"
    ? [...widgetTemplateKeys.C, "widgetFlowB_sms1", "widgetFlowA_sms1", ...formTemplateKeys.B, ...formTemplateKeys.A]
    : activeTab === "email"
      ? emailTemplateKeys
      : [...formTemplateKeys.C, ...formTemplateKeys.B, ...formTemplateKeys.A];
  const templateRows = templateKeys.map((key) => byKey[key]).filter((row): row is SettingRow => Boolean(row));
  const previewTemplateKeys = activeTab === "widget" ? widgetTemplateKeys[selectedFlow] : activeTab === "email" ? emailTemplateKeys : formTemplateKeys[selectedFlow];
  const previewTemplateRows = previewTemplateKeys.map((key) => byKey[key]).filter((row): row is SettingRow => Boolean(row));
  const saveSetting = async (key: string, value = current(key), label?: string) => {
    if (!byKey[key]) return;
    setSavingKey(key);
    try { await update.mutateAsync({ key, value }); await refetch(); setDrafts((entries) => { const next = { ...entries }; delete next[key]; return next; }); setNotice(`${label ?? byKey[key].label} saved.`); toast.success("Setting saved"); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Unable to save setting"); }
    finally { setSavingKey(null); }
  };
  const saveBooking = async (value: string) => { await updateBookingDraft.mutateAsync({ value }); await refetchBookingDraft(); setNotice("Booking Widget configuration saved."); toast.success("Booking Widget configuration saved"); };
  const selectFlow = (flow: FlowId) => { if (activeTab !== "email") setDrafts((entries) => ({ ...entries, [activeFlowKey]: flow })); };
  const silenced = current("silenced_services").split(",").map((item) => item.trim()).filter(Boolean);
  const toggleSilenced = (service: string) => { const next = silenced.includes(service) ? silenced.filter((item) => item !== service) : [...silenced, service]; void saveSetting("silenced_services", next.join(","), "Service screening"); };
  const health = useHealth();
  return <main className="settings-review settings-live ops-review" data-live-settings-shell="true"><header className="ops-utility"><label><SlidersHorizontal size={17} /><input aria-label="Search settings" placeholder="Search settings…" onChange={() => setNotice("Search is available in the Settings workspace.")} /><kbd>⌘ K</kbd></label><div><button type="button" aria-label="Settings notifications" onClick={() => setNotice("Settings notifications checked.")}><Bell size={18} /><i /></button><span>RG</span></div></header><div className="settings-shell"><section className="settings-head"><div><span>Configuration · Live workspace</span><h1><Settings size={27} />Settings</h1><p>Manage message flows, widget presentation, business preferences, and operational templates in one workspace.</p></div><p><Sparkles size={14} />{notice}</p></section><nav className="settings-tabs" aria-label="Settings sections">{TABS.map((tab) => { const Icon = tab.icon; return <button type="button" key={tab.id} className={activeTab === tab.id ? "is-active" : ""} onClick={() => { setActiveTab(tab.id); window.history.replaceState({}, "", tab.id === "booking" ? "/admin/widget-config" : `/admin/settings?tab=${tab.id}`); }}><Icon size={14} />{tab.label}</button>; })}</nav>{isLoading ? <section className="settings-card settings-live-loading"><Loader2 className="animate-spin" />Loading settings…</section> : <>{["form", "widget", "email"].includes(activeTab) && <section className="settings-grid"><div className="settings-column"><section className="settings-card"><header><div><span>{activeTab === "form" ? "Quote flow" : activeTab === "widget" ? "Widget flow" : "Email-lead flow"}</span><h2>{activeTab === "email" ? "Email lead conversation flow" : activeTab === "widget" ? "Widget SMS conversation flow" : "Form SMS conversation flow"}</h2><p>{activeTab === "email" ? "Email leads use the production Madison flow. Edit the saved scripts below." : "Choose the active production flow, then edit its saved conversation scripts below."}</p></div><em>{activeTab === "email" ? "Flow A" : "Live"}</em></header><FlowSelector flows={availableFlows} selected={selectedFlow} onSelect={selectFlow} saving={savingKey === activeFlowKey} locked={activeTab === "email"} /><footer>{activeTab !== "email" && <button type="button" className="settings-save" disabled={savingKey === activeFlowKey} onClick={() => void saveSetting(activeFlowKey, selectedFlow, "Conversation flow")}>{savingKey === activeFlowKey ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}Save flow setting</button>}<small>{activeTab === "email" ? "Email leads are locked to Flow A." : "A flow change applies to eligible new leads."}</small></footer></section><TemplateEditor rows={templateRows} drafts={drafts} onDraft={(key, value) => setDrafts((entries) => ({ ...entries, [key]: value }))} onSave={(key) => void saveSetting(key)} savingKey={savingKey} /></div><aside className="settings-preview"><header><span>Live template preview</span><h2>{activeTab === "email" ? "Flow A — Madison" : (availableFlows.find((flow) => flow.id === selectedFlow)?.title ?? "Selected flow")}</h2><p>Preview values are examples; saved templates are used for live conversations.</p></header><div className="settings-thread">{previewTemplateRows.slice(0, 3).map((row, index) => <div key={row.key}><small>SMS {index + 1}</small><p>{previewValue(current(row.key))}</p>{index < 2 && <><small>Lead</small><p className="is-lead">{index === 0 ? "Thursday afternoon works for me." : "That sounds good."}</p></>}</div>)}</div><footer><MessageSquare size={14} />Edits update this preview before you save</footer></aside></section>}{activeTab === "booking" && <section className="settings-single"><section className="settings-card settings-live-booking"><header><div><span>Booking conversion</span><h2>Booking Widget</h2><p>Configure the live booking experience, prompts, services, questions, and checkout flow.</p></div><em>Live</em></header><div className="settings-live-embed"><BookingWidgetConfigPanel savedValue={bookingDraft?.value} onSave={saveBooking} /></div></section></section>}{activeTab === "reactivation" && <section className="settings-single"><section className="settings-card settings-live-reactivation"><header><div><span>Reactivation</span><h2>Reactivation message flow</h2><p>Manage the production template sequence used by the reactivation workflow.</p></div><em>Live</em></header><div className="settings-live-embed"><MessageFlowPanel flowType="reactivation" sampleVars={{ "[Name]": "Taylor", "[LastPrice]": "180", "[Discount]": "10", "[DiscountedPrice]": "162" }} /></div></section></section>}{activeTab === "general" && <section className="settings-general-grid"><section className="settings-card"><header><div><span>Business preferences</span><h2>General</h2><p>Saved customer-facing business information and operational preferences.</p></div></header><div className="settings-live-fields">{generalGroups.flatMap((group) => group.keys.map((key) => byKey[key] ? <GeneralSettingField key={key} row={byKey[key]} draft={current(key)} saving={savingKey === key} onDraft={(value) => setDrafts((entries) => ({ ...entries, [key]: value }))} onSave={(value) => void saveSetting(key, value)} /> : null))}</div></section><section className="settings-column"><SalesAgentSwitchLive /><AiModelsLive /><AutopilotSwitchesLive /><MayaSwitchLive /><FelixOnOwnLive /><UrgentSameDayTextsLive /><LiveBoardUpdatesLive /><NativeRecurrenceLive /><ReminderEmailsLive /><LeadFollowUpTextsLive /><ConversationFollowUpsSection /><LeadReviewSection /><ScheduleRiskCheckSection /><section className="settings-card"><header><div><span>Service screening</span><h2>Silenced service types</h2><p>Checked services are suppressed according to the saved production setting.</p></div></header><div className="settings-service-list">{knownServices.map((service) => <label key={service}><input type="checkbox" checked={silenced.includes(service)} disabled={savingKey === "silenced_services"} onChange={() => toggleSilenced(service)} /><span>{service}</span>{silenced.includes(service) && <i>Suppressed</i>}</label>)}</div></section><section className="settings-card settings-live-health"><header><div><span>Deployment</span><h2>Current environment</h2><p>Read-only deployment information from the running application.</p></div></header><div>{health.loading ? <Loader2 className="animate-spin" size={16} /> : <><b>{health.commit ?? "Unknown revision"}</b><small>{health.time ? new Date(health.time).toLocaleString() : "Deployment time unavailable"}</small></>}</div></section><OpenPhoneMappingLive /></section></section>}{activeTab === "pay" && <PayRulesLive />}{activeTab === "responses" && <ResponseTemplatesLive />}{activeTab === "migration" && <Launch27MigrationPanel />}{activeTab === "teamPhones" && <TeamPhonesPanel />}</>}</div></main>;
}

function useHealth() {
  const [health, setHealth] = useState<{ commit?: string; time?: string; loading: boolean }>({ loading: true });
  useEffect(() => { let mounted = true; fetch("/api/health").then((response) => response.ok ? response.json() : null).then((data) => { if (mounted) setHealth({ commit: data?.commit, time: data?.time, loading: false }); }).catch(() => { if (mounted) setHealth({ loading: false }); }); return () => { mounted = false; }; }, []);
  return health;
}
