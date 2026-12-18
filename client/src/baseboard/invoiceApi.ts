// Baseboard Invoices (owner, 2026-12-17): the invoice builder's own helpers, copied word for word from
// client/src/pages/InvoiceCollection.tsx (lines that start with "export " are otherwise identical). That page is frozen
// by server/payableInvoiceExistingUi.test.ts, so it cannot export them; server/baseboardInvoicesParity.test.ts fails if
// any line here stops matching the original.
import type { InvoiceClient, InvoiceService, PayableInvoice } from "../../../shared/payableInvoice";

export const money = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
export const day = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
export const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(new Date(`${value}T12:00:00Z`).getTime()) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
export const serviceBalance = (row: InvoiceService) => Math.max(0, row.amountCents - (row.paidCents || 0));
export type LookupResult = { client: InvoiceClient | null; services: InvoiceService[]; reviewHash: string };
export type IssuedResult = { invoice: PayableInvoice; url: string };
export const API = "/api/payable-invoices";
export async function request<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API}${path}`, { method, credentials: "same-origin", referrerPolicy: "no-referrer", signal, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof data?.message === "string" && data.message ? data.message : "Invoice data is unavailable. Please try again.");
  if (!data) throw new Error("Invoice data is unavailable. Please try again.");
  return data;
}
