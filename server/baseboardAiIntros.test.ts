// Baseboard boards (owner, 2026-12-18): "audit all automated cards and notifications ... and insert the ai introducing it".
// Every automatic alert, escalation and waiting lead is introduced by an AI teammate in the first person. Display only;
// invented names and 555 numbers.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { systemIntro } from "../client/src/baseboard/systemIntro";
import { leadMomentLine } from "../client/src/baseboard/boardFeed";

const alert = (quickAction: string | null, body: string, metadata: Record<string, unknown> | null = null, from = "System") =>
  systemIntro({ quickAction, body, metadata: metadata ? JSON.stringify(metadata) : null, from });

describe("automatic alerts are introduced by an AI teammate", () => {
  it("unanswered texts: Maya says who is waiting and asks someone to pick it up", () => {
    expect(alert("unanswered_alarm", "🔴 UNANSWERED — 15 MIN\nSheila Grant\n\"Can you come earlier?\"", { leadName: "Sheila Grant" }))
      .toEqual({ persona: "maya", line: "Sheila has been waiting 15 minutes for a reply and nobody has gotten back to them yet. Can someone jump on this? 🙏", keepBody: true });
    expect(alert("unanswered_alarm", "🚨🚨 OVERDUE — 1h 5m\nDana Lee\n(no preview)")!.line)
      .toBe("Dana has been waiting 1h 5m for a reply and nobody has gotten back to them yet. Can someone jump on this? 🙏");
  });

  it("field alerts: Felix explains and asks for the next step", () => {
    expect(alert("schedule_escalation_flag", "📵 Schedule not confirmed — Team Rosa\nDid not answer after 8 PM escalation call.", { cleanerName: "Team Rosa" })!.line)
      .toBe("I called Team Rosa at 8 PM to confirm their schedule, but they didn't pick up. Can someone give them a try?");
    expect(alert("eta_call_result", "ETA confirmed: 2:30 PM — client notified", { cleanerName: "Team Rosa", customerName: "Sheila Grant" }))
      .toEqual({ persona: "felix", line: "Good news: Team Rosa will be there around 2:30 PM, and I let Sheila know 👍", keepBody: false });
    expect(alert("eta_call_result", "No answer after 2 attempts — manual follow-up needed", { cleanerName: "Team Rosa" })!.line)
      .toBe("I called Team Rosa for an ETA, but they didn't pick up. Can someone try them?");
    expect(alert("stale_eta", "⚠️ Team Rosa ETA passed — still on the way for Sheila Grant", { cleanerName: "Team Rosa", customerName: "Sheila Grant" })!.line)
      .toBe("Team Rosa is running past their ETA and still on the way to Sheila. Can someone check in with them?");
  });

  it("system alerts: plain words, no technical jargon in the line", () => {
    expect(alert("gmail_reauth_required", "🔐 Gmail Re-Authorization Required\n\n…")!.line).toBe("Gmail got disconnected and needs someone to sign in again. New emails won't come in until then.");
    expect(alert("sync_mismatch", "⚠️ Sync integrity failure for 2026-12-18:\nL27 has 40 bookings, DB has 38 unique booking IDs.", { date: "2026-12-18", l27Count: 40, dbCount: 38 })!.line)
      .toBe("Hmm, Launch27 and LeadFlow don't match for 2026-12-18: 40 bookings in Launch27, 38 in LeadFlow. I've listed the missing jobs below.");
    expect(alert("field_mgmt_watchdog", "✅ Field Management cron recovered — last successful run: 9:02 AM", { recovered: true })!.line).toBe("Good news: field management is running again ✅");
    expect(alert("eta_trigger_watchdog", "🚨 ETA Call Trigger has not run in 25 minutes", { minutesSince: 25 })!.line)
      .toBe("The ETA call check hasn't run in 25 minutes, so ETA calls and field updates may be stuck. Can someone check?");
  });

  it("customer and payment results: Maya and Mabel say what they did", () => {
    expect(alert("madison_payment_result", "Payment link sent to Dana Lee", { recipientName: "Dana Lee" })).toEqual({ persona: "mabel", line: "I sent Dana a payment link 💳", keepBody: false });
    expect(alert("madison_invoice_result", "Invoice #1042 generated for Dana Lee", { invoiceNumber: "1042", customerName: "Dana Lee" })!.line).toBe("I put together invoice #1042 for Dana 🧾");
    expect(alert("madison_invoice_result", "Invoice generated", { customerName: "Dana Lee" })!.line).toBe("I put together an invoice for Dana 🧾");
    expect(alert("sms_undelivered", "Reminder to Sheila Grant was **undelivered**.\nPhone: +15555550102", { customerName: "Sheila Grant" })!.line)
      .toBe("Ugh, my text to Sheila bounced. Looks like it might be a landline. Does anyone have a cell number for Sheila?");
    expect(alert("customer_portal_reschedule_request", "Customer portal reschedule request\nSheila Grant · +15555550102\nBooking: Home cleaning · Dec 19")!.line)
      .toBe("Sheila wants to reschedule (asked through the customer portal). I haven't changed anything yet. Can someone sort out a new time?");
    expect(alert(null, "⚠️ **2-star rating ★★**\n👤 Customer: Sheila · +15555550102", null, "⭐ Rating Alert")!.line).toBe("Sheila just rated their cleaning 2 stars.");
  });

  it("team members' own cards stay theirs; unknown alerts keep the plain layout", () => {
    expect(alert("issue_engine_created", "Broken vacuum", { issueTitle: "Broken vacuum" }, "Rizalina")).toEqual({ persona: "person", line: "New issue: Broken vacuum", keepBody: false });
    expect(alert("madison_post", "Quick update 📋")).toBeNull();
    expect(alert("something_new", "Hello")).toBeNull();
    expect(alert("eta_call_result", "Something else")).toBeNull();
  });
});

describe("leads waiting on us arrive from the Sales board's AI lead", () => {
  it("says what happened and what's needed", () => {
    expect(leadMomentLine("replied", "Dana Lee")).toBe("Dana texted back and is waiting on us. Can someone jump in? 🙏");
    expect(leadMomentLine("missed_call", "Dana Lee")).toBe("Dana called and we missed it 😬 Can someone give them a call back?");
    expect(leadMomentLine("follow_up_due", "Dana Lee", "after the holidays")).toBe("⏰ Time to follow up with Dana: after the holidays");
    expect(leadMomentLine("follow_up_due", "Dana Lee")).toBe("⏰ Time to follow up with Dana.");
    expect(leadMomentLine("callback_due", null)).toBe("A lead's callback is due now. Can someone give them a ring? 📞");
    expect(leadMomentLine("new", "Dana Lee")).toBeNull();
  });
});

describe("wiring (Baseboard boards only; production Command Chat unchanged)", () => {
  const page = readFileSync("client/src/pages/CommandChatExactLive.tsx", "utf8");
  const strip = readFileSync("client/src/baseboard/BoardRouteStrip.tsx", "utf8");
  it("alerts use the AI introduction inside the board look only", () => {
    expect(page).toContain("const intro = system ? systemIntro(message) : null;");
    expect(page.indexOf("const intro = system ? systemIntro(message) : null;")).toBeGreaterThan(page.indexOf("if (boardLook && message.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION) {"));
  });
  it("escalations and unsorted conversations are full cards; the old strips are gone", () => {
    expect(strip).toContain("<BoardDelivered");
    expect(strip).not.toContain('className="bb-route is-escalated"');
    expect(strip).not.toContain('className="bb-route is-unsorted"');
  });
  it("lead pop-ups: Sales board shows cards; production keeps its exact pop-up words", () => {
    expect(page).toContain('if (boardKey === "sales" || !fresh.length) return;');
    expect(page).toContain("showNotice(fresh.length === 1 ? fresh[0].text : `${fresh.length} leads need you now (Leads, Follow-ups).`);");
    expect(page).toContain('renderLeadMoment={boardKey ? renderLeadMoment : undefined}');
  });
});
