/**
 * Who an AI teammate asks (owner, 2026-12-27: "mention me or other staff that are online and get approval first"): the
 * staff online right now (the same rule as the green dot: seen in the last 2 minutes, not away, not on a call), else the
 * owner. Read-only. Never throws (no one to ask: an empty list).
 */
import { eq } from "drizzle-orm";
import { agents, users } from "../../drizzle/schema";
import { ENV } from "../_core/env";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** At most this many people are tagged in one ask. */
export const ASK_PEOPLE_MAX = 5;
/** A call older than this is treated as over (the staff list does the same, for missed hang-up events). */
const ON_CALL_EXPIRES_MS = 2 * 60 * 60_000;

export type StaffPresence = { name: string | null; lastSeenAt: Date | number | null; awayStatus: string | null; onCallSince: number | null };

function ms(value: Date | number | null): number | null {
  if (value == null) return null;
  const at = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(at) ? at : null;
}

/** Online, the same as the staff list's green dot (client/src/baseboard/shellModel.ts isOnline). */
export function isOnlineNow(person: StaffPresence, nowMs: number): boolean {
  const seen = ms(person.lastSeenAt);
  const onCall = person.onCallSince != null && nowMs - person.onCallSince < ON_CALL_EXPIRES_MS;
  if (onCall || person.awayStatus || seen == null) return false;
  return Math.floor((nowMs - seen) / 60_000) <= 2;
}

/** The names to tag: the staff online now, else the owner (or nobody). */
export function peopleToAsk(staff: readonly StaffPresence[], ownerName: string | null, nowMs: number): string[] {
  const names = Array.from(new Set(staff.filter((person) => isOnlineNow(person, nowMs)).map((person) => (person.name ?? "").trim()).filter(Boolean)));
  if (names.length) return names.slice(0, ASK_PEOPLE_MAX);
  const owner = (ownerName ?? "").trim();
  return owner ? [owner] : [];
}

/** Who a teammate reports to on work a card started: the person who asked, or, when the card itself did (an "Instinct" or
 * "System" card is not a person), someone from the staff online now, else the owner. Null when there is nobody. */
export async function personToTell(db: Db, message: { authorName: string; authorRole?: string | null; quickAction?: string | null }, nowMs: number): Promise<string | null> {
  const { handoffTeammate } = await import("./handoffs");
  if (message.authorRole !== "system" && !message.quickAction && message.authorName.trim() && !handoffTeammate(message.authorName)) return message.authorName;
  return (await staffToAsk(db, nowMs))[0] ?? null;
}

export async function staffToAsk(db: Db, nowMs: number): Promise<string[]> {
  try {
    const rows = await db.select({ name: agents.name, lastSeenAt: agents.lastSeenAt, awayStatus: agents.awayStatus, onCallSince: agents.onCallSince })
      .from(agents).where(eq(agents.isActive, 1)) as StaffPresence[];
    let ownerName: string | null = null;
    if (ENV.ownerOpenId) {
      const owners = await db.select({ name: users.name }).from(users).where(eq(users.openId, ENV.ownerOpenId)).limit(1) as Array<{ name: string | null }>;
      ownerName = Array.isArray(owners) ? owners[0]?.name ?? null : null;
    }
    return peopleToAsk(Array.isArray(rows) ? rows : [], ownerName, nowMs);
  } catch (error) {
    console.warn("[Ask first] staff list unavailable:", error instanceof Error ? error.message : error);
    return [];
  }
}
