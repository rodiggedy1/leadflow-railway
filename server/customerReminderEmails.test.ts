// Reminder emails and My Home changes (owner-approved 2026-12-26): the email, its links, the calendar files, the
// My Home rules and the wiring (morning job, Settings switch, sign-in link pass-through, office card). Offline, invented data.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  arrivalSentence, arrivalShort, calendarIcs, clockLabel, googleCalendarUrl, longDate, newYorkToUtcMs, outlookCalendarUrl, portalMoveTime, shortDate, weekdayName,
} from "../shared/customerReminderCalendar";
import { easternDate, esc, firstName, MY_HOME_URL, reminderEmail, reminderLinks, serviceLine, validEmail, type ReminderVisit } from "./customerReminderEmails";
import { portalVisitMode } from "./customerPortalVisitChange";
import { systemIntro } from "../client/src/baseboard/systemIntro";

const visit = (over: Partial<ReminderVisit> = {}): ReminderVisit => ({
  jobId: 4321, jobDate: "2027-01-08", email: "nora@example.invalid", customerName: "nora Fictional", customerPhone: "+13025550101",
  address: "12 Example St, Testville", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, teamName: "Team Blue (fictional)",
  recurring: true, arrival: { start: "09:00", end: "11:00" }, ...over,
});
const LINK = "https://quote.maidinblack.com/customer-portal/handoff?access=FAKECODE123";
const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("dates, times and calendar files", () => {
  it("writes dates and arrival times the way the email shows them", () => {
    expect(longDate("2027-01-08")).toBe("Friday, January 8");
    expect(weekdayName("2027-01-08")).toBe("Friday");
    expect(shortDate("2027-01-08")).toBe("Jan 8");
    expect(clockLabel("09:00")).toBe("9:00 AM");
    expect(clockLabel("13:30")).toBe("1:30 PM");
    expect(arrivalSentence({ start: "09:00", end: "11:00" })).toBe("Arrival between 9:00 and 11:00 AM");
    expect(arrivalSentence({ start: "10:00", end: null })).toBe("Arrival at 10:00 AM");
    expect(arrivalShort({ start: "09:00", end: "11:00" })).toBe("9-11 AM");
  });
  it("converts New York times to UTC across daylight saving", () => {
    expect(new Date(newYorkToUtcMs("2027-01-08", "09:00")).toISOString()).toBe("2027-01-08T14:00:00.000Z");
    expect(new Date(newYorkToUtcMs("2027-07-08", "09:00")).toISOString()).toBe("2027-07-08T13:00:00.000Z");
  });
  it("Apple (.ics), Google and Outlook calendar entries use the arrival window and address", () => {
    const entry = { jobId: 4321, date: "2027-01-08", arrival: { start: "09:00", end: "11:00" }, address: "12 Example St, Testville" };
    const ics = calendarIcs(entry, Date.parse("2027-01-01T00:00:00Z"));
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("UID:mib-cleaning-4321-20270108");
    expect(ics).toContain("DTSTART:20270108T140000Z");
    expect(ics).toContain("DTEND:20270108T160000Z");
    expect(ics).toContain("SUMMARY:Maids in Black cleaning");
    expect(ics).toContain("LOCATION:12 Example St\\, Testville");
    const google = new URL(googleCalendarUrl(entry));
    expect(google.hostname).toBe("calendar.google.com");
    expect(google.searchParams.get("dates")).toBe("20270108T140000Z/20270108T160000Z");
    const outlook = new URL(outlookCalendarUrl(entry));
    expect(outlook.hostname).toBe("outlook.live.com");
    expect(outlook.searchParams.get("startdt")).toBe("2027-01-08T14:00:00.000Z");
    // No window: one hour from the start time.
    expect(calendarIcs({ ...entry, arrival: { start: "10:00", end: null } }, 0)).toContain("DTEND:20270108T160000Z");
  });
  it("My Home move keeps the cleaning's own time when it is inside the chosen window, else the window's start", () => {
    expect(portalMoveTime("morning", "09:30")).toBe("09:30");
    expect(portalMoveTime("morning", "15:00")).toBe("08:00");
    expect(portalMoveTime("afternoon", null)).toBe("14:00");
    expect(portalMoveTime("evening", "17:00")).toBe("17:00");
  });
  it("Eastern date of a moment", () => {
    expect(easternDate(Date.parse("2027-01-09T03:00:00Z"))).toBe("2027-01-08");
  });
});

describe("the reminder email", () => {
  it("links open My Home signed in, at that cleaning and action; stop opens the reminders page", () => {
    const links = reminderLinks(LINK, 4321);
    expect(links.reschedule).toBe(`${LINK}&view=reschedule&visit=4321`);
    expect(links.cancel).toBe(`${LINK}&view=cancel&visit=4321`);
    expect(links.calendar).toBe(`${LINK}&view=calendar&visit=4321`);
    expect(links.stop).toBe(`${LINK}&view=reminders`);
    expect(reminderLinks(null, 7).reschedule).toBe("https://quote.maidinblack.com/my-home?view=reschedule&visit=7");
    expect(reminderLinks(null, null)).toEqual({ reschedule: `${MY_HOME_URL}?view=reschedule`, cancel: `${MY_HOME_URL}?view=cancel`,
      calendar: `${MY_HOME_URL}?view=calendar`, stop: `${MY_HOME_URL}?view=reminders` });
  });
  it("3-day email: subject, details, buttons, same-day line, no fees, stop link", () => {
    const mail = reminderEmail(visit(), "3day", reminderLinks(LINK, 4321));
    expect(mail.to).toBe("nora@example.invalid");
    expect(mail.subject).toBe("Reminder: your cleaning is Friday, Jan 8 (9-11 AM)");
    expect(mail.bodyHtml).toContain("Friday, January 8");
    expect(mail.bodyHtml).toContain("Arrival between 9:00 and 11:00 AM");
    expect(mail.bodyHtml).toContain("12 Example St, Testville");
    expect(mail.bodyHtml).toContain("Team Blue (fictional)");
    expect(mail.bodyHtml).toContain("Hi Nora");
    expect(mail.bodyHtml).toContain(esc(`${LINK}&view=reschedule&visit=4321`));
    expect(mail.bodyHtml).toContain(esc(`${LINK}&view=cancel&visit=4321`));
    expect(mail.bodyHtml).toContain(esc(`${LINK}&view=calendar&visit=4321`));
    expect(mail.bodyHtml).toContain(esc(`${LINK}&view=reminders`));
    expect(mail.bodyHtml).toContain("Skip this one");
    expect(mail.bodyHtml).toContain("Changes on the day of your cleaning? Please text us");
    expect(mail.bodyHtml).toContain("202-888-5362");
    expect(mail.bodyHtml).toContain("Stop email reminders");
    expect(mail.bodyHtml).not.toMatch(/\$\s?\d|fee/i);
  });
  it("1-day email and a one-time cleaning say Cancel; subjects are plain ASCII; body is 7-bit", () => {
    const mail = reminderEmail(visit({ recurring: false }), "1day", reminderLinks(LINK, 4321));
    expect(mail.subject).toBe("See you tomorrow, Nora: Friday, 9-11 AM");
    expect(mail.bodyHtml).toContain(">Cancel<");
    expect(mail.bodyHtml).not.toContain("Skip this one");
    for (const m of [mail, reminderEmail(visit({ customerName: "Zoë Ångström", address: "5 Café Lane" }), "3day", reminderLinks(null, 1))]) {
      expect(m.subject).toMatch(/^[\x20-\x7e]+$/);
      expect(m.bodyHtml).toMatch(/^[\x09\x0a\x0d\x20-\x7e]+$/);
    }
  });
  it("escapes customer text and copes with missing name, time, team and size", () => {
    const mail = reminderEmail(visit({ customerName: null, teamName: "Unassigned", arrival: null, bedrooms: null, bathrooms: null, address: "<b>1 Evil St</b>" }), "3day", reminderLinks(null, 9));
    expect(mail.subject).toBe("Reminder: your cleaning is Friday, Jan 8");
    expect(mail.bodyHtml).toContain("Hi there");
    expect(mail.bodyHtml).toContain("&lt;b&gt;1 Evil St&lt;/b&gt;");
    expect(mail.bodyHtml).not.toContain("<b>1 Evil St");
    expect(mail.bodyHtml).not.toContain("Unassigned");
    expect(serviceLine({ serviceName: null, bedrooms: null, bathrooms: null })).toBe("Home cleaning");
    expect(firstName("  ")).toBeNull();
    expect(validEmail("nora@example.invalid")).toBe(true);
    expect(validEmail("not an email")).toBe(false);
  });
});

describe("My Home rules", () => {
  it("changes right away unless it's the day itself; office-only (old system) cleanings stay a request", () => {
    expect(portalVisitMode({ jobDate: "2027-01-08", today: "2027-01-07", native: true })).toBe("instant");
    expect(portalVisitMode({ jobDate: "2027-01-08", today: "2027-01-08", native: true })).toBe("same_day");
    expect(portalVisitMode({ jobDate: "2027-01-07", today: "2027-01-08", native: true })).toBe("same_day");
    expect(portalVisitMode({ jobDate: "2027-01-20", today: "2027-01-08", native: false })).toBe("request");
  });
});

describe("wiring", () => {
  it("the morning job runs at 9 AM New York only when switched on, and records a heartbeat", () => {
    const cron = src("server/internalCron.ts");
    expect(cron).toContain('cron.schedule("0 0 9 * * *"');
    expect(cron).toContain("runReminderEmailsIfEnabled(liveReminderDeps())");
    expect(cron).toContain('recordHeartbeat("reminder-emails"');
  });
  it("Settings has the switch, off by default", () => {
    const settings = src("server/settingsRouter.ts");
    expect(settings).toMatch(/key: REMINDER_EMAILS_SETTING,\s*value: "false"/);
    expect(settings).toContain("setReminderEmails");
    expect(settings).toMatch(/sendTestReminderEmail: adminAgentProcedure/);
    expect(src("client/src/pages/SettingsExactLive.tsx")).toContain("Send me a test email");
    expect(src("client/src/pages/SettingsExactLive.tsx")).toContain('className="settings-quiet" disabled={test.isPending} onClick=');
    expect(src("client/src/pages/settings-live-exact.css")).toMatch(/input\[aria-label="Test email address"\][^{]*\{[^}]*background: #1c1c1f; color: #e6e6ea;/);
    expect(src("client/src/pages/SettingsExactLive.tsx")).toContain("<ReminderEmailsLive />");
  });
  it("the sign-in link passes the email's view and cleaning through to My Home", () => {
    const route = src("server/customerPortalHandoffRoute.ts");
    expect(route).toContain("reschedule");
    expect(route).toContain("reminders");
    expect(src("client/src/pages/CustomerPortal.tsx")).toContain("CustomerPortalVisitAction");
  });
  it("the office card says the change is already done, and goes to the Schedule board", () => {
    const intro = systemIntro({ quickAction: "customer_portal_visit_changed", body: "Customer moved their cleaning in My Home\nNora Fictional · +13025550101\nMoved: …",
      metadata: JSON.stringify({ change: "moved", customerName: "Nora Fictional" }) } as any);
    expect(intro?.line).toBe("Nora moved their cleaning in My Home. It's already on the schedule; here are the details 👇");
    expect(src("server/boardRouting.ts")).toContain('customer_portal_visit_changed: "schedule"');
  });
});
