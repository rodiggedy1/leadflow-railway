/**
 * A team's pay % applies from the day it is changed (owner, 2026-12-13): "nothing changes payroll when the day is past".
 *
 * Payroll is calculated when it is viewed, from the team's pay % on its cleaner profile. Without a history, changing that %
 * recalculated every past week. Each change is now written down (old %, new %, the New York date it takes effect) in one
 * existing app_settings row — no new table — and every payroll view uses the % that applied on the job's own date:
 * jobs dated before the change keep the old %, jobs dated on or after it use the new one.
 *
 * History starts with this release: weeks paid before it keep today's % (the old values were never recorded).
 * Setting a % that was still empty (first set-up, or the Launch27 sync filling it in) is not a change: it applies to every
 * week, as before.
 */
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { appSettings } from "../drizzle/schema";
import type { getDb } from "./db";
import { easternToday } from "./pastVisitLock";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;

export const PAY_PERCENT_HISTORY_SETTING = "payPercentHistory";
export const PAY_PERCENT_FROM_TODAY_NOTE = "Applies from today. Past weeks keep the % they had.";

const changeSchema = z.object({
  profileId: z.number().int(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  /** New York date (YYYY-MM-DD) the new % applies from. */
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  at: z.number(),
  by: z.string(),
});
export type PayPercentChange = z.infer<typeof changeSchema>;
/** Changes per cleaner profile, oldest first. */
export type PayPercentHistory = Map<number, PayPercentChange[]>;

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim() === (b ?? "").trim();
/** No % set yet: empty or "0" (the same test the Launch27 sync uses before filling it in). */
const isEmptyPercent = (value: string | null | undefined) => ["", "0"].includes((value ?? "").trim());

export function parsePayPercentHistory(raw: string | null | undefined): PayPercentChange[] {
  if (!raw) return [];
  try {
    const parsed = z.array(changeSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function group(changes: PayPercentChange[]): PayPercentHistory {
  const map: PayPercentHistory = new Map();
  for (const change of changes) map.set(change.profileId, [...(map.get(change.profileId) ?? []), change]);
  for (const list of Array.from(map.values())) list.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.at - b.at);
  return map;
}

/** All recorded changes, read once per payroll request. */
export async function loadPayPercentHistory(q: Q): Promise<PayPercentHistory> {
  const rows = await q.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, PAY_PERCENT_HISTORY_SETTING)).limit(1);
  return group(parsePayPercentHistory(rows[0]?.value));
}

/**
 * The pay % that applied to a job on `jobDate`: the "from" value of the first change that took effect after that date,
 * else the profile's current %. Returns the stored text unchanged (null stays null) so each payroll view keeps its own
 * fallback for a missing %.
 */
export function payPercentOn(history: PayPercentHistory, profileId: number | null | undefined, current: string | null, jobDate: string): string | null {
  if (profileId === null || profileId === undefined) return current;
  const later = history.get(profileId)?.find(change => change.effectiveDate > jobDate);
  return later ? later.from : current;
}

/**
 * Write down a pay % change before it is saved. Does nothing when the % is unchanged. Runs inside the caller's
 * transaction so the note and the new % are saved together.
 */
export async function recordPayPercentChange(tx: Tx, input: { profileId: number; from: string | null; to: string | null; by: string; now?: Date; today?: string }): Promise<boolean> {
  if (same(input.from, input.to)) return false;
  // Setting a % that was empty (first set-up, as the Launch27 sync does) applies to every week, as before: nothing to keep.
  if (isEmptyPercent(input.from)) return false;
  await tx.insert(appSettings).values({
    key: PAY_PERCENT_HISTORY_SETTING, value: "[]", label: "Team pay % history (internal)",
    description: "Each team pay % change and the day it applies from. Used by payroll; not edited by hand.", fieldType: "textarea",
  }).onDuplicateKeyUpdate({ set: { key: sql`${appSettings.key}` } });
  const [row] = await tx.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, PAY_PERCENT_HISTORY_SETTING)).limit(1).for("update");
  const now = input.now ?? new Date();
  const changes = parsePayPercentHistory(row?.value);
  changes.push({ profileId: input.profileId, from: input.from, to: input.to, effectiveDate: input.today ?? easternToday(now), at: now.getTime(), by: input.by.slice(0, 120) });
  await tx.update(appSettings).set({ value: JSON.stringify(changes) }).where(eq(appSettings.key, PAY_PERCENT_HISTORY_SETTING));
  return true;
}
