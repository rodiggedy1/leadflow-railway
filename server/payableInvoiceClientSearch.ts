// Group invoice: find a client by name (owner, 2026-12-17). Read-only. It returns the billing phone and email that the
// existing invoice builder already takes, so the builder's own lookup (/admin/lookup), mark-paid, issue and send steps
// stay exactly as they are. Two customers with the same name are listed separately (by email or phone), and staff pick
// one. Nothing here writes data, contacts a customer or calls Stripe.
import type { Pool, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { extractUSDigits, normalizePhone } from "./utils/phone";

export const invoiceClientSearchSchema = z.object({ name: z.string().trim().min(2).max(120) }).strict();
export type InvoiceClientMatch = { name: string; phone: string; email: string; lastServiceDate: string; serviceCount: number };
export type InvoiceClientSearchResult = { clients: InvoiceClientMatch[] };

const MAX_CLIENTS = 20;
const SOURCE_LIMIT = 300;
type SourceRow = { customerName: unknown; customerPhone: unknown; customerEmail: unknown; lastDate: unknown; serviceCount: unknown };

const text = (value: unknown) => (value == null ? "" : String(value)).trim();
const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/** The words of a name search, each matched anywhere in the customer name (at most four words). */
export function clientSearchWords(name: string): string[] {
  return name.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
}

/** `%word%` with the same "!" escape the saved-invoice search uses, so %, _ and ! are literal. */
export function likeLiteral(word: string): string {
  return `%${word.replace(/[!%_]/g, character => `!${character}`)}%`;
}

/**
 * One entry per billing contact. Rows that share an email (or, when there is no email, the same phone) are one client;
 * the most recent row's name is shown. Rows without a usable phone or email are left out, because the builder's lookup
 * needs one of them.
 */
export function groupInvoiceClients(rows: SourceRow[]): InvoiceClientMatch[] {
  const groups = new Map<string, InvoiceClientMatch>();
  for (const row of rows) {
    const email = text(row.customerEmail).toLowerCase();
    const phone = normalizePhone(text(row.customerPhone)) || "";
    const usableEmail = validEmail(email) ? email : "";
    if (!usableEmail && !extractUSDigits(phone)) continue;
    const key = usableEmail ? `email:${usableEmail}` : `phone:${extractUSDigits(phone)}`;
    const lastServiceDate = /^\d{4}-\d{2}-\d{2}$/.test(text(row.lastDate)) ? text(row.lastDate) : "";
    const count = Number(row.serviceCount);
    const serviceCount = Number.isSafeInteger(count) && count > 0 ? count : 0;
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { name: text(row.customerName) || "Unnamed customer", phone, email: usableEmail, lastServiceDate, serviceCount });
      continue;
    }
    existing.serviceCount += serviceCount;
    if (!existing.phone && phone) existing.phone = phone;
    if (lastServiceDate > existing.lastServiceDate) {
      existing.lastServiceDate = lastServiceDate;
      if (text(row.customerName)) existing.name = text(row.customerName);
    }
  }
  return Array.from(groups.values())
    .sort((a, b) => b.lastServiceDate.localeCompare(a.lastServiceDate) || a.name.localeCompare(b.name))
    .slice(0, MAX_CLIENTS);
}

/** Reads matching names from the same two sources the builder bills from (LeadFlow jobs and native bookings). */
export async function searchInvoiceClients(pool: () => Promise<Pool>, name: string): Promise<InvoiceClientSearchResult> {
  const words = clientSearchWords(name);
  if (!words.length) return { clients: [] };
  const where = (column: string) => words.map(() => `LOWER(${column}) LIKE ? ESCAPE '!'`).join(" AND ");
  const values = words.map(likeLiteral);
  const db = await pool();
  const [jobs] = await db.execute<RowDataPacket[]>(`SELECT customerName, customerPhone, customerEmail, MAX(jobDate) AS lastDate, COUNT(*) AS serviceCount
    FROM leadflow_jobs WHERE ${where("customerName")}
    GROUP BY customerName, customerPhone, customerEmail ORDER BY lastDate DESC LIMIT ${SOURCE_LIMIT}`, values);
  const [bookings] = await db.execute<RowDataPacket[]>(`SELECT customerName, customerPhone, customerEmail, MAX(requestedLocalDate) AS lastDate, COUNT(*) AS serviceCount
    FROM bookings WHERE ${where("customerName")}
    GROUP BY customerName, customerPhone, customerEmail ORDER BY lastDate DESC LIMIT ${SOURCE_LIMIT}`, values);
  return { clients: groupInvoiceClients([...(jobs as SourceRow[]), ...(bookings as SourceRow[])]) };
}
