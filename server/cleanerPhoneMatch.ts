/**
 * A team's phone identifies the team (owner, 2026-12-05). Settings → Team phones saves numbers as +1XXXXXXXXXX while older
 * entries may be 10 digits or formatted, so every lookup of a cleaner/team by phone compares the last 10 digits —
 * the same match the inbound-text webhook already uses to tell a team's text from a customer's.
 */
import { sql, type AnyColumn, type SQL } from "drizzle-orm";

export function sameCleanerPhone(column: AnyColumn, phone: string | null | undefined): SQL {
  const digits = String(phone ?? "").replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) return sql`1 = 0`;
  return sql`RIGHT(REGEXP_REPLACE(${column}, '[^0-9]', ''), 10) = ${digits}`;
}
