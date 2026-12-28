/**
 * Reminder emails and My Home (owner-approved 2026-12-26): the dates, arrival times and calendar links used by the reminder
 * email (server) and by My Home (browser). Pure: no database, no network.
 */

/** The office number customers text (the same number the existing customer texts give). */
export const MIB_OFFICE_PHONE = "202-888-5362";
export const MIB_OFFICE_SMS_LINK = "sms:+12028885362";
export const MIB_TIME_ZONE = "America/New_York";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const noon = (date: string) => new Date(`${date}T12:00:00Z`);
const format = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(noon(date));

/** "Friday, January 8" */
export const longDate = (date: string) => format(date, { weekday: "long", month: "long", day: "numeric" });
/** "Friday" */
export const weekdayName = (date: string) => format(date, { weekday: "long" });
/** "Jan 8" */
export const shortDate = (date: string) => format(date, { month: "short", day: "numeric" });

export function addDays(date: string, days: number): string {
  const at = noon(date);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

const parts = (time: string) => { const [h, m] = time.split(":").map(Number); return { h, m, meridiem: h < 12 ? "AM" : "PM", hour: h % 12 === 0 ? 12 : h % 12 }; };
/** "09:00" -> "9:00 AM" */
export function clockLabel(time: string): string {
  const { hour, m, meridiem } = parts(time);
  return `${hour}:${String(m).padStart(2, "0")} ${meridiem}`;
}
/** "09:00" -> "9 AM", "09:30" -> "9:30 AM" */
function compact(time: string, withMeridiem = true): string {
  const { hour, m, meridiem } = parts(time);
  return `${hour}${m ? `:${String(m).padStart(2, "0")}` : ""}${withMeridiem ? ` ${meridiem}` : ""}`;
}

/** The cleaning's arrival: a window (start and end) or a start time alone. Times are "HH:MM" in New York time. */
export type Arrival = { start: string; end: string | null };
export const validArrival = (arrival: Arrival | null | undefined): arrival is Arrival =>
  Boolean(arrival && TIME.test(arrival.start) && (arrival.end === null || (TIME.test(arrival.end) && arrival.end > arrival.start)));

/** "Arrival between 9:00 and 11:00 AM", "Arrival between 11:00 AM and 1:00 PM", "Arrival at 9:00 AM" */
export function arrivalSentence(arrival: Arrival): string {
  if (!arrival.end) return `Arrival at ${clockLabel(arrival.start)}`;
  const same = parts(arrival.start).meridiem === parts(arrival.end).meridiem;
  const start = clockLabel(arrival.start);
  return `Arrival between ${same ? start.replace(/ (AM|PM)$/, "") : start} and ${clockLabel(arrival.end)}`;
}
/** Plain-ASCII short form for an email subject: "9-11 AM", "11 AM-1 PM", "9 AM". */
export function arrivalShort(arrival: Arrival): string {
  if (!arrival.end) return compact(arrival.start);
  const same = parts(arrival.start).meridiem === parts(arrival.end).meridiem;
  return `${compact(arrival.start, !same)}-${compact(arrival.end)}`;
}

/** UTC milliseconds of a New York local date and time (daylight saving handled). */
export function newYorkToUtcMs(date: string, time: string): number {
  if (!DATE.test(date) || !TIME.test(time)) throw new Error("Invalid date or time.");
  const [y, mo, d] = date.split("-").map(Number), [h, mi] = time.split(":").map(Number);
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  let guess = wanted;
  for (let i = 0; i < 3; i += 1) {
    const shown = new Intl.DateTimeFormat("en-US", { timeZone: MIB_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(guess));
    const get = (type: string) => Number(shown.find(part => part.type === type)?.value ?? 0);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
    guess += wanted - asUtc;
  }
  return guess;
}

export type CalendarVisit = { jobId: number; date: string; arrival: Arrival; address: string | null };
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (value: string) => value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** The event: the arrival window (or one hour from the start time), titled "Maids in Black cleaning". */
export function calendarEvent(visit: CalendarVisit) {
  const startMs = newYorkToUtcMs(visit.date, visit.arrival.start);
  const endMs = visit.arrival.end ? newYorkToUtcMs(visit.date, visit.arrival.end) : startMs + 60 * 60 * 1000;
  return { title: "Maids in Black cleaning", startMs, endMs, location: visit.address ?? "", details: `${arrivalSentence(visit.arrival)}. Questions? Text us at ${MIB_OFFICE_PHONE}.` };
}

/** Apple Calendar (and Outlook desktop): an .ics file. */
export function calendarIcs(visit: CalendarVisit, nowMs = Date.now()): string {
  const event = calendarEvent(visit);
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Maids in Black//Cleaning reminder//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:mib-cleaning-${visit.jobId}-${visit.date.replace(/-/g, "")}`,
    `DTSTAMP:${stamp(nowMs)}`, `DTSTART:${stamp(event.startMs)}`, `DTEND:${stamp(event.endMs)}`,
    `SUMMARY:${icsText(event.title)}`,
    ...(event.location ? [`LOCATION:${icsText(event.location)}`] : []),
    `DESCRIPTION:${icsText(event.details)}`,
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}

/** Google Calendar's "add event" page. */
export function googleCalendarUrl(visit: CalendarVisit): string {
  const event = calendarEvent(visit);
  const query = new URLSearchParams({ action: "TEMPLATE", text: event.title, dates: `${stamp(event.startMs)}/${stamp(event.endMs)}`, details: event.details, location: event.location });
  return `https://calendar.google.com/calendar/render?${query.toString()}`;
}

/** Outlook on the web's "new event" page. */
export function outlookCalendarUrl(visit: CalendarVisit): string {
  const event = calendarEvent(visit);
  const query = new URLSearchParams({ path: "/calendar/action/compose", rru: "addevent", subject: event.title,
    startdt: new Date(event.startMs).toISOString(), enddt: new Date(event.endMs).toISOString(), body: event.details, location: event.location });
  return `https://outlook.live.com/calendar/0/deeplink/compose?${query.toString()}`;
}

/** My Home's arrival windows (the same four the reschedule popup shows), by id. */
export const PORTAL_ARRIVAL_WINDOWS = {
  morning: { start: "08:00", end: "11:00" },
  midday: { start: "11:00", end: "14:00" },
  afternoon: { start: "14:00", end: "17:00" },
  evening: { start: "17:00", end: "19:00" },
} as const;
export type PortalArrivalWindowId = keyof typeof PORTAL_ARRIVAL_WINDOWS;

/** The new start time for a move in My Home: the cleaning keeps its own time when that time is inside the window the
 * customer picked; otherwise it starts at the window's start. */
export function portalMoveTime(windowId: PortalArrivalWindowId, currentTime: string | null): string {
  const window = PORTAL_ARRIVAL_WINDOWS[windowId];
  return currentTime && TIME.test(currentTime) && currentTime >= window.start && currentTime < window.end ? currentTime : window.start;
}
