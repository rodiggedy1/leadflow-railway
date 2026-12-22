// What a teammate says out loud for their morning update (owner, 2026-12-20: "they should identify themselves and their
// role before they start speaking, and end with something that lets me know it's the end of their summary ... not
// everyone saying that"). Their update with their name and job first and a sign-off last, each person with their own
// words, the same every day. Used for the spoken clip (server/maya/morning.ts) and the meeting's transcript and browser
// voice (client/src/baseboard/morningUpdate.ts). The written update is unchanged.

const INTROS: ReadonlyArray<(name: string, role: string) => string> = [
  (name, role) => `Hi, ${name} here, ${role}.`,
  (name, role) => `Morning, it's ${name}, ${role}.`,
  (name, role) => `${name} from ${role} here.`,
  (name, role) => `Hi, this is ${name}, ${role}.`,
];

const SIGN_OFFS: readonly string[] = [
  "That's it for me today.",
  "That's all from me.",
  "That's my update.",
  "That's everything on my side.",
  "Back to you.",
  "That's it from me for now.",
];

function pick(name: string, salt: number, count: number): number {
  let hash = salt;
  for (const char of name.trim().toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % count;
}

/** "Payroll" → "payroll"; keeps words like "AI" as written. Empty when there is no job. */
function rolePhrase(role: string): string {
  return role.trim().split(/\s+/).filter(Boolean).map((word) => (word === word.toUpperCase() ? word : word.toLowerCase())).join(" ");
}

export function morningSignOff(name: string): string {
  return SIGN_OFFS[pick(name, 7, SIGN_OFFS.length)];
}

export function morningIntro(name: string, role: string): string {
  const job = rolePhrase(role);
  return job ? INTROS[pick(name, 3, INTROS.length)](name, job) : `Hi, ${name} here.`;
}

/** The update as spoken: who they are, the update, their sign-off. */
export function morningSpeech(name: string, role: string, spoken: string): string {
  const text = sayDatesAndTimes(spoken.trim());
  return text ? `${morningIntro(name, role)} ${text} ${morningSignOff(name)}` : "";
}

// Dates and times the way people say them (owner, 2026-12-20: the team was saying "Dec 19" and 24-hour times in the
// morning meeting). The AI is told to speak this way; this is the safety net for anything spoken from our own text:
// "Sat, Dec 19" → "Saturday, December 19th", "2026-12-19" → "December 19th", "14:00" → "2 PM", "3:00 PM" → "3 PM".

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_SHORT: Record<string, string> = {
  jan: "January", feb: "February", mar: "March", apr: "April", jun: "June", jul: "July", aug: "August",
  sep: "September", sept: "September", oct: "October", nov: "November", dec: "December",
};
const DAY_SHORT: Record<string, string> = {
  mon: "Monday", tue: "Tuesday", tues: "Tuesday", wed: "Wednesday", thu: "Thursday", thur: "Thursday", thurs: "Thursday",
  fri: "Friday", sat: "Saturday", sun: "Sunday",
};

/** 1 → "1st", 22 → "22nd", 13 → "13th". */
export function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}

/** "14:00" → "2 PM", "08:30" → "8:30 AM", "00:15" → "12:15 AM". */
function twelveHour(hour: number, minute: string): string {
  const suffix = hour >= 12 ? "PM" : "AM";
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return minute === "00" ? `${h} ${suffix}` : `${h}:${minute} ${suffix}`;
}

/** The current year in New York, so "2026-12-19" is said without the year this year. */
function easternYear(nowMs: number): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric" }).format(new Date(nowMs)));
}

export function sayDatesAndTimes(text: string, nowMs: number = Date.now()): string {
  if (!text) return text;
  const thisYear = easternYear(nowMs);
  return text
    // ISO dates, with or without a time: "2026-12-19", "2026-12-19 14:00", "2026-12-19T14:00:00".
    .replace(/\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g, (whole, y, m, d, hh, mm) => {
      const month = MONTHS[Number(m) - 1];
      const day = Number(d);
      if (!month || day < 1 || day > 31) return whole;
      const date = `${month} ${ordinal(day)}${Number(y) === thisYear ? "" : `, ${y}`}`;
      return hh === undefined ? date : `${date} at ${twelveHour(Number(hh), mm)}`;
    })
    // A weekday with a number date: "Sun, 12/20" → "Sun, December 20th" (the weekday is said in full next).
    .replace(/\b(Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(\.?,?\s+)(\d{1,2})\/(\d{1,2})(?!\/?\d)/g,
      (whole, day: string, gap: string, m: string, d: string) => {
        const month = MONTHS[Number(m) - 1];
        const date = Number(d);
        return month && date >= 1 && date <= 31 ? `${day}${gap}${month} ${ordinal(date)}` : whole;
      })
    // Short weekday before a date: "Sat, Dec 19" / "Tue Dec 22".
    .replace(/\b(Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)\.?(,?\s+)(?=(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)\b)/g,
      (_whole, day: string, gap: string) => `${DAY_SHORT[day.toLowerCase()]}${gap}`)
    // Month names, short or long, before a day: "Dec 19" → "December 19th", "December 19, 2026" → "December 19th".
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?(?!:)/g,
      (whole, month: string, d: string, y?: string) => {
        const day = Number(d);
        if (day < 1 || day > 31) return whole;
        const name = MONTH_SHORT[month.toLowerCase()] ?? month;
        return `${name} ${ordinal(day)}${y && Number(y) !== thisYear ? `, ${y}` : ""}`;
      })
    // 24-hour times and times with a leading zero, not already followed by AM/PM: "14:00" → "2 PM", "08:30" → "8:30 AM".
    .replace(/(?<![\d:])([01]\d|2[0-3]|1[3-9])(?::([0-5]\d))(?::[0-5]\d)?(?![\d:])(?!\s*(?:[AaPp]\.?[Mm]\b))/g,
      (whole, hh: string, mm: string) => {
        const hour = Number(hh);
        // "10:30" and "11:00" (no leading zero, under 13) are already 12-hour clock times.
        if (hour >= 10 && hour <= 12 && !hh.startsWith("0")) return whole;
        return twelveHour(hour, mm);
      })
    // "3:00 PM" → "3 PM".
    .replace(/\b(\d{1,2}):00\s*([AaPp])\.?[Mm]\b/g, (_whole, h: string, ap: string) => `${Number(h)} ${ap.toUpperCase()}M`);
}
