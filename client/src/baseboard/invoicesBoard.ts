// Baseboard Invoices (owner, 2026-12-17): pure rules for the prototype's Invoices page (status badge, tabs, the four
// number cards, search) and for the Group invoice popup (date shortcuts, client labels). Kept in a .ts file so the
// server test suite can check them. The data comes from the existing payable-invoice API; nothing here fetches or writes.
import type { InvoiceExistingSummary } from "../../../shared/payableInvoice";

export type BoardInvoiceStatus = "Open" | "Partly paid" | "Overdue" | "Paid" | "Review" | "Void";
export const INVOICE_TABS = ["All", "Open", "Partly paid", "Overdue", "Paid", "Review", "Void"] as const;
export type InvoiceTab = (typeof INVOICE_TABS)[number];

/** Today's date in Eastern time (YYYY-MM-DD), the business day the due dates are written in. */
export function easternToday(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

/** One label per invoice. An unpaid invoice past its due date shows as Overdue. */
export function boardInvoiceStatus(row: Pick<InvoiceExistingSummary, "status" | "dueDate" | "balanceCents">, today: string): BoardInvoiceStatus {
  if (row.status === "paid") return "Paid";
  if (row.status === "void") return "Void";
  if (row.status === "payment_review") return "Review";
  if (row.balanceCents > 0 && /^\d{4}-\d{2}-\d{2}$/.test(row.dueDate) && row.dueDate < today) return "Overdue";
  return row.status === "partially_paid" ? "Partly paid" : "Open";
}

export function statusBadgeClass(status: BoardInvoiceStatus): string {
  return { Open: "open", "Partly paid": "partly", Overdue: "overdue", Paid: "paid", Review: "review", Void: "void" }[status];
}

export function tabCount(rows: InvoiceExistingSummary[], tab: InvoiceTab, today: string): number {
  return tab === "All" ? rows.length : rows.filter(row => boardInvoiceStatus(row, today) === tab).length;
}

/** Tab plus the instant search box (invoice number or client name). */
export function filterInvoices(rows: InvoiceExistingSummary[], tab: InvoiceTab, query: string, today: string): InvoiceExistingSummary[] {
  const needle = query.trim().toLowerCase();
  return rows.filter(row => (tab === "All" || boardInvoiceStatus(row, today) === tab)
    && (!needle || `${row.number} ${row.clientName}`.toLowerCase().includes(needle)));
}

export type InvoiceStat = { label: string; cents: number; note: string };
/** The prototype's four cards: Outstanding, Overdue, Paid and (in place of the demo Drafts) Under review. */
export function invoiceStats(rows: InvoiceExistingSummary[], today: string): InvoiceStat[] {
  const withStatus = rows.map(row => ({ row, status: boardInvoiceStatus(row, today) }));
  const awaiting = withStatus.filter(x => x.status === "Open" || x.status === "Partly paid" || x.status === "Overdue");
  const overdue = withStatus.filter(x => x.status === "Overdue");
  const review = withStatus.filter(x => x.status === "Review");
  const sum = (list: typeof withStatus, pick: (row: InvoiceExistingSummary) => number) => list.reduce((total, x) => total + pick(x.row), 0);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return [
    { label: "Outstanding", cents: sum(awaiting, row => row.balanceCents), note: `${plural(awaiting.length, "invoice")} awaiting payment` },
    { label: "Overdue", cents: sum(overdue, row => row.balanceCents), note: `${plural(overdue.length, "invoice")} ${overdue.length === 1 ? "needs" : "need"} attention` },
    { label: "Paid", cents: sum(withStatus, row => row.paidCents), note: "Collected on the invoices shown" },
    { label: "Under review", cents: sum(review, row => row.balanceCents), note: `${plural(review.length, "invoice")} ${review.length === 1 ? "needs" : "need"} staff review` },
  ];
}

export function invoiceInitials(name: string): string {
  return name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]!.toUpperCase()).join("") || "?";
}

const iso = (date: Date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
/** Date shortcuts for the Group invoice "Dates" step. `today` is YYYY-MM-DD. */
export function dateRangeShortcut(kind: "thisMonth" | "lastMonth" | "last3Months", today: string): { from: string; to: string } {
  const [year, month] = today.split("-").map(Number) as [number, number];
  const first = (y: number, m: number) => new Date(Date.UTC(y, m - 1, 1));
  const last = (y: number, m: number) => new Date(Date.UTC(y, m, 0));
  if (kind === "thisMonth") return { from: iso(first(year, month)), to: iso(last(year, month)) };
  if (kind === "lastMonth") return { from: iso(first(year, month - 1)), to: iso(last(year, month - 1)) };
  return { from: iso(first(year, month - 2)), to: iso(last(year, month)) };
}

export function displayPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return local.length === 10 ? `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}` : phone;
}

export type InvoiceClientMatch = { name: string; phone: string; email: string; lastServiceDate: string; serviceCount: number };
export function clientMatchDetail(match: InvoiceClientMatch, formatDay: (value: string) => string): string {
  return [match.phone ? displayPhone(match.phone) : "", match.email,
    match.lastServiceDate ? `Last cleaning ${formatDay(match.lastServiceDate)}` : "",
    match.serviceCount ? `${match.serviceCount} cleaning${match.serviceCount === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
}

/**
 * Short invoice number for the list (prototype "INV-1042"). Saved numbers are "INV-" plus a long ID; the list shows the
 * first 8 characters of the ID in capitals. The full number stays in the popup, the row's tooltip and every search.
 */
export function shortInvoiceNumber(number: string): string {
  const match = /^INV-([0-9a-f]{8})-[0-9a-f-]+$/i.exec(number.trim());
  return match ? `INV-${match[1].toUpperCase()}` : number;
}

/** Same shape as the server's InvoiceBoardDetail (/admin/board/details). */
export type InvoiceBoardDetail = { id: number; issuedOn: string; service: string | null; serviceCount: number };

/** The line under the customer's name: the service ("Recurring cleaning"), or how many services when they differ. */
export function customerSubtitle(detail: InvoiceBoardDetail | undefined): string {
  if (!detail) return "";
  if (detail.service) return detail.service;
  return detail.serviceCount > 0 ? `${detail.serviceCount} service${detail.serviceCount === 1 ? "" : "s"}` : "";
}
