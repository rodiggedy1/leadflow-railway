// Text reply box (owner-approved 2026-12-22, "make it worldclass"): small display helpers for the reply drawer.
// Display only: nothing here changes what is sent, to whom, or when.

/** Messages from the same sender this close together share one name and one time. */
export const SMS_GROUP_GAP_MS = 5 * 60_000;

const DAY_MS = 86_400_000;

function dayStart(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "Today", "Yesterday", "Mon, Dec 21" or, in another year, "Dec 21, 2025". */
export function smsDayLabel(ts: number, now: number): string {
  const diff = Math.round((dayStart(now) - dayStart(ts)) / DAY_MS);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  const date = new Date(ts);
  if (date.getFullYear() !== new Date(now).getFullYear()) {
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  return date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export type SmsGroupInput = {
  /** Who it is from, e.g. "in", or "out:Diane Ruiz" / "out:Claude AI · Automatic". */
  sender: string;
  ts?: number;
  /** Something is drawn right after this message (a task note), so the group ends here. */
  breakAfter?: boolean;
};

export type SmsGroupFlags = {
  /** Set on the first message of a new day: the divider label to draw above it. */
  day: string | null;
  /** First of a run from one sender: shows the sender's name. */
  start: boolean;
  /** Last of a run: shows the time. */
  end: boolean;
};

function sameDay(a?: number, b?: number): boolean {
  if (!a || !b) return true;
  return dayStart(a) === dayStart(b);
}

function joins(previous: SmsGroupInput, next: SmsGroupInput): boolean {
  if (previous.breakAfter || previous.sender !== next.sender) return false;
  if (!sameDay(previous.ts, next.ts)) return false;
  if (previous.ts && next.ts && Math.abs(next.ts - previous.ts) > SMS_GROUP_GAP_MS) return false;
  return true;
}

export function smsGroupFlags(messages: readonly SmsGroupInput[], now: number): SmsGroupFlags[] {
  let lastDay: number | null = null;
  return messages.map((message, index) => {
    let day: string | null = null;
    if (message.ts) {
      const start = dayStart(message.ts);
      if (start !== lastDay) { day = smsDayLabel(message.ts, now); lastDay = start; }
    }
    const previous = messages[index - 1];
    const next = messages[index + 1];
    return {
      day,
      start: !previous || Boolean(day) || !joins(previous, message),
      end: !next || !joins(message, next) || (Boolean(next.ts) && !sameDay(message.ts, next.ts)),
    };
  });
}

// GSM-7 characters a phone sends in the normal 160-character text; anything else (emoji, many accents) makes the
// text use the 70-character kind. Extension characters count twice.
const GSM_BASIC = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENDED = "^{}\\[~]|€\f";

/** How many characters and how many texts a reply will be (shown under the typing box). */
export function smsSegments(text: string): { chars: number; parts: number } {
  const chars = Array.from(text).length;
  if (chars === 0) return { chars: 0, parts: 0 };
  let units = 0;
  let gsm = true;
  for (const ch of Array.from(text)) {
    if (GSM_BASIC.includes(ch)) units += 1;
    else if (GSM_EXTENDED.includes(ch)) units += 2;
    else { gsm = false; break; }
  }
  if (gsm) return { chars, parts: units <= 160 ? 1 : Math.ceil(units / 153) };
  const codeUnits = text.length;
  return { chars, parts: codeUnits <= 70 ? 1 : Math.ceil(codeUnits / 67) };
}

export function smsCountLabel(text: string): string {
  const { chars, parts } = smsSegments(text);
  if (!chars) return "";
  return `${chars} character${chars === 1 ? "" : "s"} · ${parts} text${parts === 1 ? "" : "s"}`;
}

/** Long texts (Thumbtack intros, pasted notices) fold to a few lines with "Show full message". */
export function isLongSms(text: string | null | undefined): boolean {
  const value = text ?? "";
  return value.length > 420 || value.split("\n").length > 8;
}
