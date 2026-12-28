/**
 * Settings → General: "Follow-ups in conversations" (owner-approved 2026-12-13). Off by default. Preview: the AI writes each
 * follow-up but nothing is sent and no staff task is created; each would-be text (or decision) is listed with the AI's
 * reason. On: follow-ups are sent (only to test numbers while any are listed). "Run now" does the same as the 5-minute run.
 * Same look as the "Automatic lead follow-up texts" box above it. Admins only.
 * Existing customers who asked to book (owner-approved 2026-12-27): their own Off / Preview / On, same test numbers; after
 * the last follow-up, a "Waiting on customer" card goes on the board (Preview only lists it).
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";

const MODES = [
  { mode: "off", label: "Off", help: "Nothing is written or sent." },
  { mode: "preview", label: "Preview only", help: "The AI writes each follow-up, but nothing is sent and no task is created. Each one is listed below with the reason." },
  { mode: "on", label: "On", help: "Follow-ups are sent from the main lead line; \"needs a person\" puts the lead on the follow-up list now." },
] as const;
const STEP: Record<string, string> = { c1: "Follow-up 1", c2: "Follow-up 2", c3: "Follow-up 3", cw: "Waiting on customer card" };
const STAGE: Record<string, string> = { before: "before a price", price: "after a price", link: "after a booking link",
  cbefore: "existing customer, asked to book", cprice: "existing customer, after a price", clink: "existing customer, after a booking link" };
const CUSTOMER_MODES = [
  { mode: "off", label: "Off", help: "Existing customers get no follow-ups." },
  { mode: "preview", label: "Preview only", help: "The AI writes each follow-up, but nothing is sent and no card is posted. Each one is listed below with the reason." },
  { mode: "on", label: "On", help: "Follow-ups are sent from the main lead line; after the last one, or when a person must answer, a \"Waiting on customer\" card goes on the board." },
] as const;
const STATUS: Record<string, string> = {
  sending: "Sending…", sent: "Sent", failed: "Didn't send", preview: "Preview", held: "Held (not a test number)", skipped: "Skipped",
  staff: "Handed to staff", stopped: "Not sent (won't help)", waiting: "Waiting: they'll reach out (one check-in later)",
  preview_staff: "Preview: would hand to staff", preview_stop: "Preview: would stop", preview_wait: "Preview: would wait, check in later",
  card: "Card posted", preview_card: "Preview: would post the card",
};
const REASON: Record<string, string> = {
  too_late: "too late", follow_up_set: "a follow-up date is set", "30_day_limit": "6 automatic texts in 30 days", opted_out: "opted out",
  paused: "staff are handling it", ai_error: "the AI didn't answer", send_failed: "the text didn't go through", staff_task_failed: "couldn't create the task",
  ai_unusable: "the AI's answer couldn't be used", card_failed: "couldn't post the card",
};

export default function ConversationFollowUpsSection() {
  const utils = trpc.useUtils();
  const state = trpc.leadBoard.conversationFollowUps.useQuery(undefined, { retry: false });
  const refresh = () => void utils.leadBoard.conversationFollowUps.invalidate();
  const save = trpc.leadBoard.setConversationFollowUps.useMutation({ onSettled: refresh });
  const run = trpc.leadBoard.runConversationFollowUpsNow.useMutation({ onSettled: refresh });
  const [testPhones, setTestPhones] = useState<string | null>(null);
  const settings = state.data?.settings;
  const mode = settings?.mode ?? "off";
  const customerMode = settings?.customerMode ?? "off";
  const phones = testPhones ?? (settings?.testPhones ?? []).join(", ");
  const choose = (next: "off" | "preview" | "on") => {
    if (next === "on" && !window.confirm(phones.trim() ? `Turn on follow-ups in conversations for the test numbers only (${phones})?` : "Turn on follow-ups in conversations for every lead from now on? Texts go out from the main lead line.")) return;
    save.mutate({ mode: next, testPhones: phones });
  };
  const chooseCustomers = (next: "off" | "preview" | "on") => {
    if (next === "on" && !window.confirm(phones.trim() ? `Turn on follow-ups for existing customers for the test numbers only (${phones})?` : "Turn on follow-ups for existing customers who asked to book, from now on? Texts go out from the main lead line.")) return;
    save.mutate({ mode, testPhones: phones, customerMode: next });
  };
  return <section className="settings-card" aria-label="Follow-ups in conversations"><header><div><span>Leads</span><h2>Follow-ups in conversations</h2>
    <p>For leads who texted with us and went quiet after our last text. The AI reads the conversation and continues it (answering an open question, using our price calculator), or hands the lead to staff when we promised to get back to them, or leaves them alone when they said they'll reach out. Up to 3 per silence: before a price 1 hour / next morning / day 3; after a price 2 hours / next morning / day 5; after a booking link 1 hour / next morning / day 3. Every day 9 AM–8 PM ET, one automatic text a day at most, 6 in 30 days. A simple "ok" or "thanks" doesn't start them over. Only silences that start after you turn this on.</p></div><em>{MODES.find(item => item.mode === mode)?.label}</em></header>
    <div className="settings-live-fields">{state.isLoading ? <Loader2 className="settings-live-loader animate-spin" />
      : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div>
      : <><article className="settings-live-field"><div><b>Mode</b><p>{MODES.find(item => item.mode === mode)?.help}{settings?.sinceMs && mode !== "off" ? ` Silences from ${new Date(settings.sinceMs).toLocaleString()}.` : ""}</p></div>
          <div className="settings-lead-text-modes" role="group" aria-label="Follow-ups in conversations mode">{MODES.map(item => <button type="button" key={item.mode} className={`settings-quiet ${mode === item.mode ? "is-active" : ""}`} aria-pressed={mode === item.mode} disabled={save.isPending} onClick={() => choose(item.mode)}>{item.label}</button>)}</div></article>
        <article className="settings-live-field"><div><b>Existing customers</b><p>Customers who asked to book or reschedule a cleaning, and our last text asks them something or sends a link (never after "you're all set" or "have a nice day"). Same timing and limits; stops if they book. {CUSTOMER_MODES.find(item => item.mode === customerMode)?.help}{settings?.customerSinceMs && customerMode !== "off" ? ` Silences from ${new Date(settings.customerSinceMs).toLocaleString()}.` : ""}</p></div>
          <div className="settings-lead-text-modes" role="group" aria-label="Follow-ups for existing customers mode">{CUSTOMER_MODES.map(item => <button type="button" key={item.mode} className={`settings-quiet ${customerMode === item.mode ? "is-active" : ""}`} aria-pressed={customerMode === item.mode} disabled={save.isPending} onClick={() => chooseCustomers(item.mode)}>{item.label}</button>)}</div></article>
        <article className="settings-live-field"><div><b>Test numbers</b><p>While any are listed, only these numbers get real follow-ups (and staff tasks); for other leads they are only listed.</p>
          <input aria-label="Follow-up test phone numbers" placeholder="(215) 555-0101, (215) 555-0102" value={phones} onChange={event => setTestPhones(event.target.value)} /></div>
          <button type="button" className="settings-quiet" disabled={save.isPending || testPhones === null} onClick={() => { save.mutate({ mode, testPhones: phones }); setTestPhones(null); }}>Save numbers</button></article>
        <article className="settings-live-field"><div><b>Run now</b><p>Does the same as the 5-minute run.{run.data ? ` Last run: ${run.data.written} written, ${run.data.sent} sent, ${run.data.previewed} preview, ${run.data.held} held, ${run.data.toStaff} to staff, ${run.data.stopped} stopped, ${run.data.waiting} waiting for them, ${run.data.skipped} skipped, ${run.data.failed} didn't work, ${run.data.cards} customer cards.` : ""}</p></div>
          <button type="button" className="settings-quiet" disabled={(mode === "off" && customerMode === "off") || run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 size={14} className="animate-spin" /> : null}Run now</button></article>
        {(save.error || run.error) && <small role="alert">{(save.error ?? run.error)?.message}</small>}
        <article className="settings-live-field settings-lead-text-log"><div><b>Latest follow-ups</b>
          {state.data?.recent.length ? <ul>{state.data.recent.map(row => <li key={`${row.leadPhone}-${row.step}-${row.createdAtMs}`}>
            <span>{new Date(row.sentAtMs ?? row.createdAtMs).toLocaleString()} · {row.leadName ?? `…${row.leadPhone.slice(-4)}`} · {STEP[row.step] ?? row.step}{row.stage && STAGE[row.stage] ? ` (${STAGE[row.stage]})` : ""} · <b>{STATUS[row.status] ?? row.status}</b>{row.reason && !["preview_mode", "needs_staff", "customer_will_reach_out", "not_needed"].includes(row.reason) ? ` (${REASON[row.reason] ?? row.reason.replace(/_/g, " ")})` : ""}</span>
            {row.body && <q>{row.body}</q>}
            {row.note && <small>Why: {row.note}</small>}</li>)}</ul> : <p>None yet.</p>}</div></article></>}
    </div>
  </section>;
}
