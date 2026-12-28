import { sql } from "drizzle-orm";

// Database cost (owner, 2026-12-28): conversation_sessions.leadPhone10 (migrations 0105/0106) holds
// RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) and is indexed. A lookup by phone that names the column uses the
// index; the same expression written out in a query does not, so the database reads every conversation.

/** The value the leadPhone10 column holds for this phone: its last 10 digits (all of them when it has fewer). */
export function phone10Of(phone: string): string {
  return phone.replace(/[^0-9]/g, "").slice(-10);
}

/**
 * `leadPhone10 IN (…)` for these exact stored phone forms. Added beside `leadPhone IN (same list)` it changes no
 * result: a row whose leadPhone equals one of the forms always has that form's last 10 digits in leadPhone10.
 */
/**
 * Comment hint naming the leadPhone10 index, written right after SELECT. TiDB sometimes keeps reading the whole table
 * with statistics made before the index existed; the hint makes it use the index. It never changes which rows come
 * back, and on a database without the index it is only a warning (owner, 2026-12-28: database cost).
 */
export const PHONE10_INDEX_HINT = sql.raw("/*+ USE_INDEX(conversation_sessions, ix_conversation_sessions_phone10) */");

export function samePhone10(phones: string[]) {
  const tens = Array.from(new Set(phones.map(phone10Of)));
  return sql`leadPhone10 IN (${sql.join(tens.map(ten => sql`${ten}`), sql`, `)})`;
}
