// Faster Inbox (owner-approved 2026-12-18): optional paging for leads.listCsInbox.
// Only the Baseboard Inbox asks for a page; every other screen calls listCsInbox without `page` and gets the full
// list exactly as before. Read-only: two small name lookups for search, no writes, no database changes.
import { z } from "zod";
import { sql } from "drizzle-orm";

export const csInboxPageInput = z.object({
  limit: z.number().int().min(1).max(500),
  search: z.string().trim().max(100).optional(),
  view: z.enum(["active", "resolved"]).optional(),
}).strict();
export type CsInboxPage = z.infer<typeof csInboxPageInput>;

type PageRow = {
  id: number;
  leadPhone: string | null;
  leadName: string | null;
  lastMessageText: string | null;
  csStatusTier: string | null;
  csResolvedAt: Date | string | number | null;
  lastMsgTs: number;
};

const phone10 = (value: string | null | undefined) => (value ?? "").replace(/[^\d]/g, "").slice(-10);

/** Same rule as the Inbox page (isActiveConversation): open, or resolved but a newer call came in after. */
export function isActiveForPage(row: PageRow, latestCallTs: number | undefined): boolean {
  if (!row.csResolvedAt) return true;
  const resolved = new Date(row.csResolvedAt).getTime();
  const callTs = latestCallTs ?? 0;
  return callTs > row.lastMsgTs && callTs > resolved;
}

/** Same order as the Inbox page (sortConversations): latest call time when there is one, else last message. */
export function pageSortKey(row: PageRow, latestCallTs: number | undefined): number {
  return latestCallTs || row.lastMsgTs || 0;
}

/** Same fields the Inbox search box looks at: name, phone, last message and status tag. */
export function matchesPageSearch(row: PageRow, needle: string, namedPhones: ReadonlySet<string>): boolean {
  const query = needle.trim().toLowerCase();
  if (!query) return true;
  if (namedPhones.has(phone10(row.leadPhone))) return true;
  const digits = query.replace(/[^\d]/g, "");
  if (digits.length >= 3 && phone10(row.leadPhone).includes(digits.slice(-10))) return true;
  return `${row.leadName ?? ""} ${row.leadPhone ?? ""} ${row.lastMessageText ?? ""} ${row.csStatusTier ?? ""}`.toLowerCase().includes(query);
}

/** Phones whose display name (team profile or booking name, as the Inbox shows them) matches the search. */
async function phonesNamed(db: any, needle: string): Promise<Set<string>> {
  const out = new Set<string>();
  const query = needle.trim().toLowerCase();
  if (query.length < 2) return out;
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  try {
    const [profiles] = await db.execute(sql`SELECT phone FROM cleaner_profiles WHERE LOWER(name) LIKE ${pattern} LIMIT 500`);
    for (const row of profiles as any[]) { const p = phone10(row.phone); if (p) out.add(p); }
    const [jobs] = await db.execute(sql`SELECT DISTINCT customerPhone FROM leadflow_jobs WHERE LOWER(customerName) LIKE ${pattern} LIMIT 500`);
    for (const row of jobs as any[]) { const p = phone10(row.customerPhone); if (p) out.add(p); }
  } catch (err) {
    console.warn("[listCsInbox page] name search lookup failed; searching the conversation fields only:", err);
  }
  return out;
}

/** Filters the deduplicated list to the requested view and search, newest first, then keeps the first `limit`. */
export async function applyCsInboxPage<T extends PageRow>(db: any, rows: T[], latestCallTs: Map<number, number>, page: CsInboxPage): Promise<T[]> {
  const search = page.search ?? "";
  const named = search ? await phonesNamed(db, search) : new Set<string>();
  return selectCsInboxPage(rows, latestCallTs, page, named);
}

export function selectCsInboxPage<T extends PageRow>(rows: T[], latestCallTs: Map<number, number>, page: CsInboxPage, namedPhones: ReadonlySet<string>): T[] {
  const search = page.search ?? "";
  return rows
    .filter((row) => {
      if (page.view) {
        const active = isActiveForPage(row, latestCallTs.get(row.id));
        if (page.view === "active" ? !active : active) return false;
      }
      return matchesPageSearch(row, search, namedPhones);
    })
    .sort((a, b) => pageSortKey(b, latestCallTs.get(b.id)) - pageSortKey(a, latestCallTs.get(a.id)))
    .slice(0, page.limit);
}
