// Invoices board list (owner, 2026-12-18): the prototype's "Issued" column and the service line under each customer.
// Read-only. The saved-invoice search (/admin/existing/search) is unchanged; the board asks for these two extra facts
// for the invoices it is already showing. One SELECT, no writes, no customer contact, no Stripe.
import type { Pool, RowDataPacket } from "mysql2/promise";
import { z } from "zod";

export const invoiceBoardDetailsSchema = z.object({
  ids: z.array(z.number().int().positive().max(4_294_967_295)).min(1).max(50),
}).strict();
export type InvoiceBoardDetail = { id: number; issuedOn: string; service: string | null; serviceCount: number };
export type InvoiceBoardDetailsResult = { details: InvoiceBoardDetail[] };

type DetailRow = { id: unknown; createdAtMs: unknown; lineCount: unknown; kinds: unknown; firstDescription: unknown };

/** The Eastern-time calendar day (YYYY-MM-DD) an invoice was created, or "" when the stored time is unusable. */
export function easternDay(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/** One service name when every line has the same description (e.g. "Recurring cleaning"), otherwise null. */
export function boardDetailFromRow(row: DetailRow): InvoiceBoardDetail {
  const kinds = Number(row.kinds), description = (row.firstDescription == null ? "" : String(row.firstDescription)).trim();
  return {
    id: Number(row.id),
    issuedOn: easternDay(Number(row.createdAtMs)),
    service: kinds === 1 && description ? description.slice(0, 120) : null,
    serviceCount: Math.max(0, Math.trunc(Number(row.lineCount) || 0)),
  };
}

export async function readInvoiceBoardDetails(pool: () => Promise<Pool>, ids: number[]): Promise<InvoiceBoardDetailsResult> {
  const unique = Array.from(new Set(ids)).slice(0, 50);
  if (!unique.length) return { details: [] };
  const db = await pool();
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT i.id, i.createdAtMs, COUNT(l.id) AS lineCount, COUNT(DISTINCT l.description) AS kinds, MIN(l.description) AS firstDescription
      FROM payable_invoices i LEFT JOIN payable_invoice_lines l ON l.invoiceId = i.id
      WHERE i.id IN (${unique.map(() => "?").join(", ")}) GROUP BY i.id, i.createdAtMs LIMIT 50`,
    unique,
  );
  return { details: (rows as DetailRow[]).map(boardDetailFromRow) };
}
