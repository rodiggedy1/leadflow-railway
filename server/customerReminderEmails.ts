/**
 * Reminder emails (owner-approved 2026-12-26, "Approved"): "customers got used to 3 day and 1 day reminders. need it again".
 *
 * - Every morning at 9 AM New York time (server/internalCron.ts), while the Settings switch is on (off by default), each
 *   upcoming cleaning 3 days away and 1 day away gets one email, to the email on the cleaning (or on its LeadFlow booking).
 *   Only that exact day is used, so a cleaning booked less than 3 days ahead never gets the 3-day email.
 * - Each cleaning is checked again right before its email goes out (still upcoming, same date, same email).
 * - Each reminder is claimed once in customer_reminder_emails (migration 0100) before it is sent: never twice, even after a
 *   restart or when two runs overlap. A failed or uncertain send is recorded and never retried, so no one gets two emails.
 * - Addresses in customer_email_reminder_optouts (migration 0101, "Stop email reminders" in My Home) get no reminder emails.
 * - The buttons open My Home through the customer's existing one-year sign-in link (the same link the texts use), straight
 *   to Reschedule, Skip/Cancel, Add to calendar or Stop email reminders for that cleaning.
 * - Sent from the connected Gmail inbox with the existing send step (replies come back to that inbox). No fees are mentioned.
 * Only this file reads or writes the two tables.
 */
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPublicBookingArrivalPreference } from "../shared/publicBookingPricing";
import { isRecurringBookingFrequency } from "../shared/bookingReschedule";
import {
  addDays, arrivalSentence, arrivalShort, longDate, MIB_OFFICE_PHONE, MIB_OFFICE_SMS_LINK, shortDate, validArrival, weekdayName, type Arrival,
} from "../shared/customerReminderCalendar";

export const REMINDER_EMAILS_SETTING = "customerReminderEmails";
export const REMINDER_EMAILS_LAST_RUN_SETTING = "customerReminderEmailsLastRun";
export const MY_HOME_URL = "https://quote.maidinblack.com/my-home";
export type ReminderKind = "3day" | "1day";
export const REMINDER_DAYS: Record<ReminderKind, number> = { "3day": 3, "1day": 1 };
const INACTIVE_VISIT = ["completed", "cancelled", "canceled", "rescheduled", "missing_from_launch27"];
const CLOSED_BOOKING = new Set(["cancelled", "canceled", "expired"]);
const TIME_ZONE = "America/New_York";

export const validEmail = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 320 && /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/.test(value);
export const normalEmail = (value: string) => value.trim().toLowerCase();

/** New York calendar date of a moment. */
export function easternDate(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
/** A visit's local start time ("HH:MM", New York). */
export function localTime(serviceDateTime: unknown): string | null {
  if (!serviceDateTime) return null;
  const at = serviceDateTime instanceof Date ? serviceDateTime : new Date(String(serviceDateTime));
  if (Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const value = (type: string) => parts.find(part => part.type === type)?.value ?? "00";
  return `${value("hour")}:${value("minute")}`;
}

// ─── The email ────────────────────────────────────────────────────────────────────────────────────────────────
export type ReminderVisit = {
  jobId: number; jobDate: string; email: string; customerName: string | null; customerPhone: string | null;
  address: string | null; serviceName: string | null; bedrooms: number | null; bathrooms: number | null; teamName: string | null;
  recurring: boolean; arrival: Arrival | null;
};
export type ReminderLinks = { reschedule: string; cancel: string; calendar: string; stop: string };

/** The four buttons: My Home through the customer's sign-in link (or My Home's sign-in page when there is none). */
export function reminderLinks(signInLink: string | null, jobId: number | null): ReminderLinks {
  const at = (view: string, visit = jobId !== null) => signInLink
    ? `${signInLink}&view=${view}${visit ? `&visit=${jobId}` : ""}`
    : `${MY_HOME_URL}?view=${view}${visit ? `&visit=${jobId}` : ""}`;
  return { reschedule: at("reschedule"), cancel: at("cancel"), calendar: at("calendar"), stop: at("reminders", false) };
}

/** HTML text: escaped, and every character outside plain ASCII written as an entity (the Gmail step sends 7-bit). */
export function esc(value: string): string {
  return Array.from(value).map(character => {
    const named: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    if (named[character]) return named[character];
    const code = character.codePointAt(0)!;
    return code < 32 || code > 126 ? `&#${code};` : character;
  }).join("");
}
/** Email subject: one plain-ASCII line. */
const subjectText = (value: string) => value.replace(/[\u2013\u2014]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim();
export function firstName(name: string | null): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  return first && /[A-Za-z]/.test(first) ? first.charAt(0).toUpperCase() + first.slice(1) : null;
}
const teamOf = (name: string | null) => name && name.trim() && !/^(unassigned|tbd|none|n\/a)$/i.test(name.trim()) ? name.trim() : null;
export function serviceLine(visit: Pick<ReminderVisit, "serviceName" | "bedrooms" | "bathrooms">): string {
  const size = [visit.bedrooms ? `${visit.bedrooms} bed` : null, visit.bathrooms ? `${visit.bathrooms} bath` : null].filter(Boolean).join(" / ");
  return [visit.serviceName?.trim() || "Home cleaning", size || null].filter(Boolean).join(" \u00b7 ");
}

export function reminderEmail(visit: ReminderVisit, kind: ReminderKind, links: ReminderLinks): { to: string; subject: string; bodyHtml: string } {
  const first = firstName(visit.customerName), team = teamOf(visit.teamName), day = weekdayName(visit.jobDate);
  const when = visit.arrival ? ` (${arrivalShort(visit.arrival)})` : "";
  const subject = kind === "3day"
    ? subjectText(`Reminder: your cleaning is ${day}, ${shortDate(visit.jobDate)}${when}`)
    : subjectText(`See you tomorrow${first ? `, ${first}` : ""}: ${day}${visit.arrival ? `, ${arrivalShort(visit.arrival)}` : ""}`);
  const hi = first ? `Hi ${first}` : "Hi there";
  const eyebrow = kind === "3day" ? "3 days to go" : "Tomorrow";
  const headline = kind === "3day" ? `Your cleaning is this ${day}` : "See you tomorrow";
  const intro = kind === "3day"
    ? `${hi}, a quick reminder that ${team ? `${team} is` : "we\u2019re"} coming on ${day}. Here are the details.`
    : `${hi}, ${team ? `${team} is` : "we\u2019re"} coming tomorrow. We\u2019ll text you about 2 hours before ${team ? "they arrive" : "we arrive"}.`;
  const cancelLabel = visit.recurring ? "Skip this one" : "Cancel";
  const preheader = `${longDate(visit.jobDate)}${visit.arrival ? ` \u00b7 ${arrivalSentence(visit.arrival)}` : ""} \u00b7 Reschedule or ${visit.recurring ? "skip" : "cancel"} in one tap.`;

  const label = (text: string) => `<p class="mib-muted" style="margin:0;font-size:12px;line-height:16px;color:#5F5B55;">${esc(text)}</p>`;
  const value = (text: string, strong = false) => `<p class="mib-text" style="margin:2px 0 0;font-size:${strong ? 16 : 15}px;line-height:22px;${strong ? "font-weight:600;" : ""}color:#141414;">${esc(text)}</p>`;
  const button = (href: string, text: string, primary: boolean) => `<a href="${esc(href)}" class="${primary ? "mib-btn" : "mib-btn-outline"}" style="display:block;padding:15px 10px;border-radius:10px;font-size:15px;line-height:20px;font-weight:600;text-align:center;text-decoration:none;${primary ? "background:#141414;color:#FFFFFF;border:1px solid #141414;" : "background:#FFFFFF;color:#141414;border:1px solid #141414;"}">${esc(text)}</a>`;
  const bullet = (text: string) => `<li style="margin:0 0 6px;">${esc(text)}</li>`;

  const bodyHtml = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${esc(subject)}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .mib-page { background:#111111 !important; }
  .mib-card { background:#1C1C1C !important; border-color:#333333 !important; }
  .mib-box { background:#262626 !important; }
  .mib-text, .mib-card h1, .mib-card li { color:#F2F0EC !important; }
  .mib-muted { color:#B8B2A8 !important; }
  .mib-eyebrow { color:#8FD0AE !important; }
  .mib-btn { background:#F2F0EC !important; color:#141414 !important; border-color:#F2F0EC !important; }
  .mib-btn-outline { background:transparent !important; color:#F2F0EC !important; border-color:#F2F0EC !important; }
  .mib-link { color:#B8B2A8 !important; }
}
</style></head>
<body class="mib-page" style="margin:0;padding:0;background:#F6F5F2;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="mib-page" style="background:#F6F5F2;"><tr><td align="center" style="padding:16px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="mib-card" style="max-width:560px;background:#FFFFFF;border:1px solid #E6E2DB;border-radius:14px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#141414;">
<tr><td style="background:#141414;color:#FFFFFF;padding:18px 22px;font-size:13px;line-height:16px;font-weight:700;letter-spacing:3px;border-radius:14px 14px 0 0;">MAIDS IN BLACK</td></tr>
<tr><td style="padding:24px 22px 8px;">
<p class="mib-eyebrow" style="margin:0 0 6px;font-size:12px;line-height:16px;font-weight:600;letter-spacing:1px;text-transform:uppercase;color:#1D4F3B;">${esc(eyebrow)}</p>
<h1 class="mib-text" style="margin:0 0 12px;font-size:27px;line-height:32px;font-weight:700;color:#141414;">${esc(headline)}</h1>
<p class="mib-text" style="margin:0 0 18px;font-size:15px;line-height:22px;color:#3D3A36;">${esc(intro)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="mib-box" style="background:#F6F5F2;border-radius:12px;"><tr><td style="padding:16px;">
${label("When")}${value(longDate(visit.jobDate), true)}${visit.arrival ? value(arrivalSentence(visit.arrival)) : ""}
${visit.address ? `<div style="height:14px;line-height:14px;">&nbsp;</div>${label("Where")}${value(visit.address)}` : ""}
<div style="height:14px;line-height:14px;">&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="top" width="${team ? "50%" : "100%"}" style="padding-right:${team ? 6 : 0}px;">${label("Service")}${value(serviceLine(visit))}</td>
${team ? `<td valign="top" width="50%" style="padding-left:6px;">${label("Your team")}${value(team)}</td>` : ""}
</tr></table>
</td></tr></table>
<div style="height:18px;line-height:18px;">&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="50%" style="padding-right:5px;">${button(links.reschedule, "Reschedule", true)}</td>
<td width="50%" style="padding-left:5px;">${button(links.cancel, cancelLabel, true)}</td>
</tr></table>
<div style="height:10px;line-height:10px;">&nbsp;</div>
${button(links.calendar, "Add to calendar", false)}
<p class="mib-muted" style="margin:12px 0 0;font-size:13px;line-height:19px;color:#5F5B55;">${esc(`Changes on the day of your cleaning? Please text us at ${MIB_OFFICE_PHONE}.`)}</p>
<div style="height:18px;line-height:18px;border-bottom:1px solid #E6E2DB;">&nbsp;</div>
<p class="mib-text" style="margin:16px 0 8px;font-size:15px;line-height:20px;font-weight:600;color:#141414;">Getting ready</p>
<ul class="mib-text" style="margin:0 0 8px;padding-left:18px;font-size:14px;line-height:20px;color:#3D3A36;">
${bullet("Please let us know where pets will be.")}${bullet("Clear counters and floors where you can, so we can clean more.")}${bullet("New door code, parking or gate? Reply to this email and we\u2019ll tell your team.")}
</ul>
</td></tr>
<tr><td style="padding:16px 22px 20px;border-top:1px solid #E6E2DB;">
<p class="mib-muted" style="margin:0 0 6px;font-size:12px;line-height:18px;color:#5F5B55;">Questions? Reply to this email or text us at <a class="mib-link" href="${MIB_OFFICE_SMS_LINK}" style="color:#5F5B55;">${esc(MIB_OFFICE_PHONE)}</a>.</p>
<p class="mib-muted" style="margin:0;font-size:12px;line-height:18px;color:#5F5B55;">Maids in Black &middot; <a class="mib-link" href="${esc(links.stop)}" style="color:#5F5B55;text-decoration:underline;">Stop email reminders</a></p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { to: visit.email, subject, bodyHtml };
}

// ─── Picking the cleanings ───────────────────────────────────────────────────────────────────────────────────
const parseJson = (value: unknown) => { if (typeof value !== "string") return value; try { return JSON.parse(value); } catch { return null; } };
/** The booking's arrival window applies while the cleaning is at the window's start; otherwise its own start time. */
export function arrivalFor(time: string | null, priceSnapshot: unknown): Arrival | null {
  if (!time) return null;
  const preference = getPublicBookingArrivalPreference(parseJson(priceSnapshot));
  const arrival: Arrival = preference && preference.startLocalTime === time && preference.endLocalTime > time
    ? { start: time, end: preference.endLocalTime } : { start: time, end: null };
  return validArrival(arrival) ? arrival : null;
}

const VISIT_SQL = `SELECT j.id, j.jobDate, j.serviceDateTime, j.customerName, j.customerPhone, j.jobAddress, j.serviceName, j.bedrooms, j.bathrooms,
    j.teamName, j.frequency, j.bookingStatus, j.bookingId, COALESCE(NULLIF(TRIM(j.customerEmail), ''), b.customerEmail) AS email,
    b.status AS bookingRowStatus, b.recurrence, b.priceSnapshot, b.address AS bookingAddress
  FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId`;
const ACTIVE_SQL = `LOWER(TRIM(j.bookingStatus)) NOT IN (${INACTIVE_VISIT.map(() => "?").join(", ")})`;

function visitFrom(row: RowDataPacket): ReminderVisit | null {
  const email = typeof row.email === "string" ? row.email.trim() : "";
  if (!validEmail(email)) return null;
  if (row.bookingRowStatus && CLOSED_BOOKING.has(String(row.bookingRowStatus).toLowerCase())) return null;
  const recurring = row.recurrence ? row.recurrence !== "one-time" && isRecurringBookingFrequency(row.frequency) : isRecurringBookingFrequency(row.frequency);
  return { jobId: Number(row.id), jobDate: String(row.jobDate), email, customerName: row.customerName ?? null, customerPhone: row.customerPhone ?? null,
    address: row.jobAddress ?? row.bookingAddress ?? null, serviceName: row.serviceName ?? null,
    bedrooms: row.bedrooms === null || row.bedrooms === undefined ? null : Number(row.bedrooms), bathrooms: row.bathrooms === null || row.bathrooms === undefined ? null : Number(row.bathrooms),
    teamName: row.teamName ?? null, recurring, arrival: arrivalFor(localTime(row.serviceDateTime), row.priceSnapshot) };
}

export async function upcomingVisitsOn(pool: Pool, date: string): Promise<ReminderVisit[]> {
  const [rows] = await pool.query<RowDataPacket[]>(`${VISIT_SQL} WHERE j.jobDate = ? AND ${ACTIVE_SQL} ORDER BY (j.bookingId IS NULL), j.id LIMIT 2000`, [date, ...INACTIVE_VISIT]);
  return rows.map(visitFrom).filter((visit): visit is ReminderVisit => visit !== null);
}
async function visitNow(pool: Pool, jobId: number): Promise<ReminderVisit | null> {
  const [rows] = await pool.query<RowDataPacket[]>(`${VISIT_SQL} WHERE j.id = ? AND ${ACTIVE_SQL} LIMIT 1`, [jobId, ...INACTIVE_VISIT]);
  return rows[0] ? visitFrom(rows[0]) : null;
}

// ─── Opt-out ──────────────────────────────────────────────────────────────────────────────────────────────────
export async function isOptedOut(pool: Pool, email: string): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT 1 FROM customer_email_reminder_optouts WHERE email = ? LIMIT 1", [normalEmail(email)]);
  return rows.length > 0;
}
/** "Stop email reminders": every address given is listed (lowercase). Returns how many were added now. */
export async function optOut(pool: Pool, emails: string[], input: { source: string; accountId: number | null; now: number }): Promise<number> {
  let added = 0;
  for (const email of Array.from(new Set(emails.filter(validEmail).map(normalEmail)))) {
    const [result] = await pool.execute<ResultSetHeader>("INSERT IGNORE INTO customer_email_reminder_optouts (email, source, accountId, createdAtMs) VALUES (?, ?, ?, ?)",
      [email, input.source.slice(0, 32), input.accountId, input.now]);
    added += result.affectedRows;
  }
  return added;
}

// ─── The morning run ──────────────────────────────────────────────────────────────────────────────────────────
export type ReminderDeps = {
  pool: () => Promise<Pool>;
  /** The customer's existing one-year My Home sign-in link, or null when there is none (no phone). */
  signInLink: (visit: ReminderVisit) => Promise<string | null>;
  sendEmail: (message: { to: string; subject: string; bodyHtml: string }) => Promise<unknown>;
  now: () => number;
};
export type ReminderRunSummary = { date: string; sent: number; failed: number; optedOut: number; already: number; changed: number; skipped: number };

/** One morning's reminders: 1 day ahead, then 3 days ahead. Safe to run more than once a day. */
export async function sendReminderEmails(deps: ReminderDeps): Promise<ReminderRunSummary> {
  const pool = await deps.pool();
  const today = easternDate(deps.now());
  const summary: ReminderRunSummary = { date: today, sent: 0, failed: 0, optedOut: 0, already: 0, changed: 0, skipped: 0 };
  for (const kind of ["1day", "3day"] as ReminderKind[]) {
    const date = addDays(today, REMINDER_DAYS[kind]);
    const [all] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM leadflow_jobs j WHERE j.jobDate = ? AND ${ACTIVE_SQL}`, [date, ...INACTIVE_VISIT]);
    const visits = await upcomingVisitsOn(pool, date);
    summary.skipped += Math.max(0, Number(all[0]?.n ?? 0) - visits.length);
    for (const listed of visits) {
      try {
        if (await isOptedOut(pool, listed.email)) { summary.optedOut += 1; continue; }
        // One email per address per cleaning day and kind (a customer with two rows for the same day gets one email).
        const [same] = await pool.query<RowDataPacket[]>(
          "SELECT 1 FROM customer_reminder_emails WHERE email = ? AND jobDate = ? AND kind = ? AND status IN ('sending', 'sent') LIMIT 1", [normalEmail(listed.email), date, kind]);
        if (same.length) { summary.already += 1; continue; }
        // Checked again right before it goes out.
        const visit = await visitNow(pool, listed.jobId);
        if (!visit || visit.jobDate !== date || normalEmail(visit.email) !== normalEmail(listed.email)) { summary.changed += 1; continue; }
        const now = deps.now();
        const [claim] = await pool.execute<ResultSetHeader>(
          "INSERT IGNORE INTO customer_reminder_emails (jobId, kind, jobDate, email, status, createdAtMs, updatedAtMs) VALUES (?, ?, ?, ?, 'sending', ?, ?)",
          [visit.jobId, kind, date, normalEmail(visit.email), now, now]);
        if (claim.affectedRows !== 1) { summary.already += 1; continue; }
        const finish = (status: string, note: string | null) => pool.execute(
          "UPDATE customer_reminder_emails SET status = ?, note = ?, updatedAtMs = ? WHERE jobId = ? AND kind = ? AND jobDate = ?",
          [status, note ? note.slice(0, 255) : null, deps.now(), visit.jobId, kind, date]);
        let link: string | null = null;
        try { link = await deps.signInLink(visit); } catch (error) { console.warn("[ReminderEmails] sign-in link unavailable:", (error as Error)?.message); }
        try {
          await deps.sendEmail(reminderEmail(visit, kind, reminderLinks(link, visit.jobId)));
        } catch (error) {
          summary.failed += 1;
          await finish("failed", String((error as Error)?.message ?? error)).catch(() => null);
          continue;
        }
        summary.sent += 1;
        await finish("sent", null).catch(() => null);
      } catch (error) {
        summary.failed += 1;
        console.error(`[ReminderEmails] cleaning ${listed.jobId} (${kind}) failed:`, (error as Error)?.message ?? error);
      }
    }
  }
  return summary;
}

/**
 * Settings "Send me a test email" (owner-approved 2026-12-26): the real reminder email, sent now to one address typed by admin staff,
 * whether the switch is on or off. It uses that address's own next cleaning when there is one (buttons signed in to that customer's
 * My Home); otherwise a sample cleaning whose buttons open My Home's sign-in page, so no customer's sign-in link ever goes to another
 * address. Nothing is recorded: the real reminders for that cleaning still go out as usual.
 */
export async function sendTestReminderEmail(deps: ReminderDeps, input: { to: string; kind: ReminderKind }): Promise<{ to: string; jobDate: string; sample: boolean }> {
  const to = input.to.trim();
  if (!validEmail(to)) throw new Error("Enter a valid email address.");
  const pool = await deps.pool();
  const today = easternDate(deps.now());
  const [rows] = await pool.query<RowDataPacket[]>(
    `${VISIT_SQL} WHERE j.jobDate >= ? AND ${ACTIVE_SQL} AND LOWER(TRIM(COALESCE(NULLIF(TRIM(j.customerEmail), ''), b.customerEmail))) = ? ORDER BY j.jobDate, j.id LIMIT 10`,
    [today, ...INACTIVE_VISIT, normalEmail(to)]);
  const own = rows.map(visitFrom).find((visit): visit is ReminderVisit => visit !== null) ?? null;
  let link: string | null = null;
  if (own) { try { link = await deps.signInLink(own); } catch (error) { console.warn("[ReminderEmails] test: sign-in link unavailable:", (error as Error)?.message); } }
  const visit: ReminderVisit = own ?? {
    jobId: 0, jobDate: addDays(today, REMINDER_DAYS[input.kind]), email: to, customerName: null, customerPhone: null,
    address: "123 Sample Street, Washington, DC 20001", serviceName: "Standard Cleaning", bedrooms: 2, bathrooms: 1, teamName: null,
    recurring: true, arrival: { start: "09:00", end: "10:00" },
  };
  const message = reminderEmail(visit, input.kind, reminderLinks(link, own ? own.jobId : null));
  await deps.sendEmail({ ...message, to });
  return { to, jobDate: visit.jobDate, sample: !own };
}

/** The Settings switch ("customerReminderEmails", off by default). */
export async function reminderEmailsOn(pool: Pool): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT value FROM app_settings WHERE `key` = ? LIMIT 1", [REMINDER_EMAILS_SETTING]);
  return rows[0]?.value === "true";
}
/** The morning job: nothing while switched off; otherwise the run, with its counts saved for Settings. */
export async function runReminderEmailsIfEnabled(deps: ReminderDeps): Promise<ReminderRunSummary | null> {
  const pool = await deps.pool();
  if (!await reminderEmailsOn(pool)) return null;
  const summary = await sendReminderEmails(deps);
  await pool.execute("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES (?, ?, 'Reminder emails: last run', 'text') ON DUPLICATE KEY UPDATE value = VALUES(value)",
    [REMINDER_EMAILS_LAST_RUN_SETTING, JSON.stringify({ ...summary, at: deps.now() })]).catch(() => null);
  return summary;
}
