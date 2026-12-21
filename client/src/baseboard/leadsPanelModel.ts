// Leads side panel and the new-lead alert (owner-approved 2026-12-21, demo "Leads side panel"). Pure rules only: no React,
// no network. The lists are exactly the Command Chat "All leads" column's (owner, 2026-12-21: "it should be exactly the
// same"): All leads newest first, Follow-ups = "Needs you now" then "Coming up" (followUpStream, newestFirst,
// withoutLostLeads, unchanged). What is new here is the waiting clock colours and when the new-lead alert rings.
import { NEW_LEAD_ALERT_MAX_AGE_MS, followUpStream, isRealLeadPhone, newestFirst, withoutLostLeads, type LeadBoardEntry } from "@/components/leadFollowUpModel";

export type LeadsPanelTab = "all" | "followups";

type PanelLead = { id: number; ts: number; receivedAt?: number | null; isBooked: boolean; claimedBy: string | null };

/** When the lead came in (the received time, or the card time when there is none). */
export function leadReceivedAt(lead: Pick<PanelLead, "ts" | "receivedAt">): number {
  return lead.receivedAt ?? lead.ts;
}

/** "Came in today 9:14 AM" / "Came in yesterday 9:14 AM" / "Came in Mon, Dec 15, 9:14 AM" for the opened lead card
 * (owner-approved 2026-12-21, demo "Lead card"). Empty when the time is unknown. */
export function leadCameIn(receivedMs: number, nowMs: number): string {
  if (!Number.isFinite(receivedMs) || receivedMs <= 0) return "";
  const when = new Date(receivedMs);
  const now = new Date(nowMs);
  const time = when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (receivedMs >= startOfToday) return `Came in today ${time}`;
  if (receivedMs >= startOfYesterday) return `Came in yesterday ${time}`;
  return `Came in ${when.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}, ${time}`;
}

/** The due time of a follow-up: callback, follow-up, next call, else when it started waiting. */
export function leadDueAt(lead: Pick<PanelLead, "ts">, entry: LeadBoardEntry | null | undefined): number {
  return entry?.callbackAtMs ?? entry?.followUp?.dueAtMs ?? entry?.nextCall?.dueAtMs ?? entry?.waitingSinceMs ?? lead.ts;
}

/**
 * The two tabs, the same as Command Chat's lead column: All leads (every lead, newest first; lost leads leave the list)
 * and Follow-ups ("Needs you now", then "Coming up"), in the same order Command Chat shows them.
 */
export function leadsPanelLists<T extends PanelLead>(leads: T[], board: Map<string, LeadBoardEntry> | null) {
  const all = newestFirst(withoutLostLeads(leads, board));
  if (!board) return { all, now: [] as T[], upcoming: [] as T[], loaded: false };
  const stream = followUpStream(all, board);
  return { all, now: stream.now, upcoming: stream.upcoming, loaded: true };
}

/** The number on the Leads button: the same as Command Chat's Leads tab number (follow-ups that need someone now). */
export function leadsButtonCount(lists: Pick<ReturnType<typeof leadsPanelLists>, "now">): number {
  return lists.now.length;
}

/** Waiting clock colour: green under 5 minutes, amber up to 15, red after (lead response guidance: first 5 minutes). */
export type ClockTone = "ok" | "warn" | "late";
export function clockTone(waitedMs: number): ClockTone {
  return waitedMs < 5 * 60_000 ? "ok" : waitedMs < 15 * 60_000 ? "warn" : "late";
}

/** "0:42", "12:05", "1h 20m", "2d". */
export function clockText(waitedMs: number): string {
  const seconds = Math.max(0, Math.floor(waitedMs / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d`;
}

/** Initials for the round picture on a row. */
export function leadInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

/** A teammate's profile photo by name, from the same photo list the top bar and boards load (exact name, then any letter case). */
export function personPhoto(photos: Record<string, string | null | undefined> | null | undefined, name: string | null | undefined): string | null {
  if (!photos || !name) return null;
  const want = name.trim();
  if (photos[want]) return photos[want] ?? null;
  const lower = want.toLowerCase();
  for (const [key, url] of Object.entries(photos)) if (url && key.trim().toLowerCase() === lower) return url;
  return null;
}

/** Colour family of the round picture, by where the lead came from. */
export function leadSourceTone(source: string): "tt" | "web" | "bark" | "other" {
  const value = source.trim().toLowerCase();
  if (value === "thumbtack") return "tt";
  if (value === "bark") return "bark";
  if (value.includes("web") || value.includes("quote") || value.includes("site")) return "web";
  return "other";
}

// ── New-lead alert ──────────────────────────────────────────────────────────────────────────────────────────────
// Owner decisions (2026-12-21): everyone signed in sees it; it rings again every minute until someone claims the lead;
// it still rings when the AI has already texted the lead. It stops for everyone when the lead is claimed, booked or
// closed (lost); "Hide for me" stops it in this browser only. Only brand-new leads ring, never follow-ups.

export type NewLeadAlarmMemory = {
  /** Lead card id -> last time this browser saw it. */
  seen: Record<string, number>;
  /** Person (phone number) -> last time this browser saw them, so a card that changes id does not ring twice. */
  people: Record<string, number>;
  /** Ringing leads: card id -> when it came in. */
  ringing: Record<string, number>;
  /** Hidden in this browser ("Hide for me", "View"): card id -> when. */
  hidden: Record<string, number>;
};
export type AlarmLead = { key: string; receivedAtMs: number; phone: string | null; open: boolean };

const GONE_MS = 10 * 60_000;
const KEEP_MS = 30 * 86_400_000;

/** A lead that can ring: nobody has claimed it, it is not booked and it is not closed (lost, opted out…). */
export function leadOpenForAlarm(lead: Pick<PanelLead, "claimedBy" | "isBooked">, entry: LeadBoardEntry | null | undefined): boolean {
  return !lead.claimedBy && !lead.isBooked && entry?.group !== "done";
}

function personOf(phone: string | null): string | null {
  if (!phone || !isRealLeadPhone(phone)) return null;
  const digits = phone.replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? digits : null;
}

/**
 * Which leads ring. `memory` null is this browser's first look (or the lists are still loading): every lead is only
 * noted as seen, so the leads already there never ring. Afterwards a lead rings when this browser has not seen it (or
 * the same phone number) before, it came in within the Leads page's new-lead window (3 days) and it is open. `fresh`
 * lists the leads that started ringing in this update (they ring at once); `ringing` is every ringing lead, longest
 * waiting first.
 */
export function updateNewLeadAlarm(memory: NewLeadAlarmMemory | null, leads: readonly AlarmLead[], nowMs: number):
  { memory: NewLeadAlarmMemory; ringing: string[]; fresh: string[] } {
  const first = memory === null;
  const seen = { ...(memory?.seen ?? {}) }, people = { ...(memory?.people ?? {}) };
  const ringing = { ...(memory?.ringing ?? {}) }, hidden = { ...(memory?.hidden ?? {}) };
  const byKey = new Map(leads.map((lead) => [lead.key, lead]));
  const fresh: string[] = [];
  for (const lead of leads) {
    const person = personOf(lead.phone);
    const known = seen[lead.key] !== undefined || (person !== null && people[person] !== undefined);
    if (!first && !known && lead.open && lead.receivedAtMs >= nowMs - NEW_LEAD_ALERT_MAX_AGE_MS && !(lead.key in ringing)) {
      ringing[lead.key] = lead.receivedAtMs;
      if (!(lead.key in hidden)) fresh.push(lead.key);
    }
    seen[lead.key] = nowMs;
    if (person) people[person] = nowMs;
  }
  const list: string[] = [];
  for (const key of Object.keys(ringing)) {
    const lead = byKey.get(key);
    if (lead ? !lead.open : nowMs - (seen[key] ?? 0) > GONE_MS) { delete ringing[key]; delete hidden[key]; continue; }
    if (lead && !(key in hidden)) list.push(key);
  }
  list.sort((a, b) => ringing[a] - ringing[b] || a.localeCompare(b));
  for (const map of [seen, people, hidden]) for (const [key, at] of Object.entries(map)) if (nowMs - at > KEEP_MS) delete map[key];
  return { memory: { seen, people, ringing, hidden }, ringing: list, fresh: fresh.filter((key) => list.includes(key)) };
}

/** "Hide for me" / "View": the lead stops ringing in this browser only. */
export function hideAlarmLead(memory: NewLeadAlarmMemory, key: string, nowMs: number): NewLeadAlarmMemory {
  return { ...memory, hidden: { ...memory.hidden, [key]: nowMs } };
}

/** Ring again every minute while a lead is ringing. A new lead rings at once (unless another tab rang a moment ago). */
export const RING_EVERY_MS = 60_000;
export function shouldRing(input: { ringing: number; fresh: number; lastRingAt: number; nowMs: number }): boolean {
  if (input.ringing === 0) return false;
  const since = input.nowMs - input.lastRingAt;
  return input.fresh > 0 ? since >= 3_000 : since >= RING_EVERY_MS - 2_000;
}

const ALARM_STORAGE_KEY = "leadflow.newLeadAlarm.v1";
const RING_STORAGE_KEY = "leadflow.newLeadAlarm.lastRing";
const isMap = (value: unknown): value is Record<string, number> => value !== null && typeof value === "object" && !Array.isArray(value);

export function readNewLeadAlarm(storage: Pick<Storage, "getItem"> | null | undefined): NewLeadAlarmMemory | null {
  try {
    const parsed = JSON.parse(storage?.getItem(ALARM_STORAGE_KEY) ?? "null");
    if (!isMap(parsed) || !["seen", "people", "ringing", "hidden"].every((key) => isMap((parsed as Record<string, unknown>)[key]))) return null;
    return parsed as unknown as NewLeadAlarmMemory;
  } catch { return null; }
}
export function writeNewLeadAlarm(storage: Pick<Storage, "setItem"> | null | undefined, memory: NewLeadAlarmMemory): void {
  try { storage?.setItem(ALARM_STORAGE_KEY, JSON.stringify(memory)); } catch { /* storage full or blocked: the alert still works until reload */ }
}
/** The last time any tab of this browser rang (so two open tabs do not ring twice). */
export function readLastRing(storage: Pick<Storage, "getItem"> | null | undefined): number {
  try { const value = Number(storage?.getItem(RING_STORAGE_KEY)); return Number.isFinite(value) ? value : 0; } catch { return 0; }
}
export function writeLastRing(storage: Pick<Storage, "setItem"> | null | undefined, at: number): void {
  try { storage?.setItem(RING_STORAGE_KEY, String(at)); } catch { /* blocked storage: this tab still rings */ }
}

// ---- Lead rows, "New look" (owner-approved 2026-12-21: "change the leads design back to this version") ----
// Each row is three lines: the name; the job; then the status as a coloured dot and word, the source and the town.
// When Maya was the last to text and nobody has claimed the lead, the third line says "Maya texted" with her photo.

export type LeadDotTone = "new" | "replied" | "called" | "follow" | "due" | "booked";
export type LeadRowStatus = { kind: "ai"; label: string } | { kind: "status"; label: string; tone: LeadDotTone };

type RowStatusInput = {
  booked: boolean;
  claimed: boolean;
  /** leadCardStatus(...).kind: who sent the last text. */
  textKind: "booked" | "new" | "replied" | "texted";
  entry: Pick<LeadBoardEntry, "actNowReason" | "group" | "followUp" | "callbackAtMs"> | null | undefined;
  /** "Tue 2:00 PM" for a follow-up or callback that is set. */
  dueLabel: string;
};

/** The status word and colour on a row's third line (or Maya's line). */
export function leadRowStatus({ booked, claimed, textKind, entry, dueLabel }: RowStatusInput): LeadRowStatus {
  if (booked || textKind === "booked") return { kind: "status", label: "Booked", tone: "booked" };
  switch (entry?.actNowReason) {
    case "replied": return { kind: "status", label: "Replied", tone: "replied" };
    case "missed_call": return { kind: "status", label: "Called us", tone: "called" };
    case "follow_up_due": return { kind: "status", label: "Follow-up due", tone: "due" };
    case "callback_due": return { kind: "status", label: "Callback due", tone: "due" };
    case "call_due": return { kind: "status", label: "Call due", tone: "due" };
  }
  if (entry?.group === "follow_up" && entry.followUp) return { kind: "status", label: `Follow-up ${dueLabel}`.trim(), tone: "follow" };
  if (entry?.group === "follow_up" && entry.callbackAtMs != null) return { kind: "status", label: `Callback ${dueLabel}`.trim(), tone: "follow" };
  if (textKind === "texted") return claimed ? { kind: "status", label: "Texted", tone: "replied" } : { kind: "ai", label: "Maya texted" };
  if (textKind === "replied") return { kind: "status", label: "Replied", tone: "replied" };
  return { kind: "status", label: "New", tone: "new" };
}

/** The time turns red only when a lead is waiting on us and nobody has claimed it. */
export function leadRowWaiting({ booked, claimed, textKind, entry }: Omit<RowStatusInput, "dueLabel">): boolean {
  if (booked || claimed || textKind === "booked") return false;
  if (entry) return Boolean(entry.actNowReason);
  return textKind !== "texted";
}

/** "Silver Spring, MD" → "Silver Spring". */
export function leadTown(location: string | null | undefined): string {
  return (location ?? "").split(",")[0]?.trim() ?? "";
}
