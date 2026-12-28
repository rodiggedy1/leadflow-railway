// Baseboard Invoices — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of the old invoice workspace (InvoiceCollection.tsx + ExistingInvoicePanel.tsx)
// disappears from the new Invoices page, or if the page's requests drift from the old ones (same paths, same bodies).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE = read("client/src/pages/BaseboardInvoices.tsx");
const BUILDER = read("client/src/pages/InvoiceCollection.tsx");
const SAVED = read("client/src/components/invoices/ExistingInvoicePanel.tsx");
const RULES = read("client/src/baseboard/invoicesBoard.ts");
const API_HELPERS = read("client/src/baseboard/invoiceApi.ts");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const INVOICES_SECTION = PARITY.slice(PARITY.indexOf("## Invoices ("), PARITY.indexOf("## Utility bar"));

// Lines that must be word-for-word the same on the old and new pages, so both send the same requests.
const SAME = {
  search: "request<InvoiceExistingSearchResult>(\"/admin/existing/search\", \"POST\",",
  searchPage: "const page = data.invoices.slice(0, 50);",
  open: "request<InvoiceExistingView>(`/admin/existing/${id}`, \"GET\", undefined, abort.signal)",
  openCheck: "if (data.invoice.id !== id) throw new Error(\"Invoice data could not be verified. Refresh saved invoice.\");",
  savedMarkPaid: "request<InvoiceExistingView>(`/admin/existing/${id}/mark-paid`, \"POST\", { requestId: markKey.current, lineIds: selectedRows.map(row => row.id), reviewHash: view.reviewHash, confirmed: true }, abort.signal)",
  canEdit: "const canEdit = !!invoice && !!totals && editable(invoice) && new Set(invoice.lines.map(row => row.id)).size === invoice.lines.length && /^[a-f0-9]{64}$/.test(view!.reviewHash);",
  savedConfirm: "I confirm payment was already received for the {selectedRows.length} selected service line",
  readOnlyNote: "A checkout is in progress. This invoice is read-only until that attempt is resolved.",
  publicUrl: "existingInvoicePublicUrl(view.url, window.location.origin)",
  savedCopy: "await navigator.clipboard.writeText(publicUrl);",
  status: "request<{ paymentsReady: boolean; message?: string }>(\"/admin/status\", \"GET\", undefined, abort.signal)",
  lookup: "request<LookupResult>(\"/admin/lookup\", \"POST\", { phone, email, from, to }, abort.signal)",
  lookupGuard: "!phone.trim() && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email.trim())) { setError(\"Enter a phone or email.\"); return; }",
  periodGuard: "if (!validDate(from) || !validDate(to) || from > to) { setError(\"Choose a valid From and To service-date period.\"); return; }",
  markPaid: "request<LookupResult>(\"/admin/mark-paid\", \"POST\", { requestId: markKey.current, clientId: client.id, ...(client.id === 0 ? { phone: client.phone, email: client.email || \"\" } : {}), from, to, serviceIds: currentlyUnpaid.map(row => row.id), reviewHash }, abort.signal)",
  markConfirm: "I confirm payment was already received for the {currentlyUnpaid.length} selected unpaid service",
  invoiceRows: "const invoiceRows = eligible.filter(row => serviceBalance(row) > 0);",
  issue: "request<IssuedResult>(\"/admin/issue\", \"POST\", { requestId: issueKey.current, clientId: client.id, ...(client.id === 0 ? { phone: client.phone, email: client.email || \"\" } : {}), from, to, dueDate, serviceIds: invoiceRows.map(row => row.id), reviewHash, confirmedUnpaid: true }, abort.signal)",
  dueGate: "Choose a payment due date to create the invoice page.",
  readyGate: "Secure payments are not configured. Please contact your administrator.",
  noCharge: "No charge is made when creating an invoice.",
  pdf: "href={`${API}/admin/${issued.invoice.id}/pdf`}",
  copy: "await navigator.clipboard.writeText(new URL(issued.url, window.location.origin).href)",
  send: "request<{ message?: string }>(`/admin/${issued.invoice.id}/send`, \"POST\", { requestId: sendKey.current, confirmed: true }, abort.signal)",
  sendConfirm: "Send this invoice to the verified billing email: <strong>{client.email}</strong>",
  noEmail: "No verified billing email is stored. The invoice has not been emailed.",
};
const both = (snippet: string, old: string): Array<[string, string]> => [[PAGE, snippet], [old, snippet]];

/** Each "Kept" or "Added" row of the Invoices section of PARITY.md and the code that proves it is there. */
const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["Find saved invoices by invoice number, client name, phone or email (blank shows recent)", [...both(SAME.search, SAVED), ...both(SAME.searchPage, SAVED), [PAGE, "void find(\"\");"], [PAGE, "Search all</button>"]]],
  ["Load more invoices", [[PAGE, "Load more invoices"], [SAVED, "Load more invoices"], [PAGE, "beforeId: cursor"], [SAVED, "beforeId: beforeId!"]]],
  ["Open a saved invoice: lines, service period, due date, totals and status", [...both(SAME.open, SAVED), ...both(SAME.openCheck, SAVED), [PAGE, "Original invoice total"], [SAVED, "Original invoice total"], [PAGE, "onClick={() => setOpenId(row.id)}"]]],
  ["Saved invoice: mark fully unpaid lines as already paid, with confirmation", [...both(SAME.savedMarkPaid, SAVED), ...both(SAME.canEdit, SAVED), ...both(SAME.savedConfirm, SAVED), [PAGE, "Select all fully unpaid lines"], [SAVED, "Select all fully unpaid lines"]]],
  ["Saved invoice: read-only notes for paid, void, under review or checkout in progress", [...both(SAME.readOnlyNote, SAVED), [PAGE, "This invoice is voided and read-only."], [SAVED, "This invoice is voided and read-only."]]],
  ["Saved invoice: refresh, open customer page and copy invoice link", [...both(SAME.publicUrl, SAVED), ...both(SAME.savedCopy, SAVED), [PAGE, "Refresh saved invoice"], [SAVED, "Refresh saved invoice"], [PAGE, "Open customer page"]]],
  ["New invoice: find the client's bookings by phone or email and a from–to service-date period", [...both(SAME.lookup, BUILDER), ...both(SAME.lookupGuard, BUILDER), ...both(SAME.periodGuard, BUILDER), [PAGE, "Client phone<input"], [BUILDER, "Client phone<input"], [PAGE, "Billing email<input"], [PAGE, "From service date<input"], [PAGE, "To service date<input"]]],
  ["New invoice: review service dates (paid, unpaid and needs-review reasons)", [...both(SAME.invoiceRows, BUILDER), [PAGE, "Review this unpaid service before issuing"], [BUILDER, "Review this unpaid service before issuing"], [PAGE, "We never fill in missing service dates or prices."]]],
  ["New invoice: mark services already paid before invoicing, with confirmation", [...both(SAME.markPaid, BUILDER), ...both(SAME.markConfirm, BUILDER), [PAGE, "Mark selected services already paid"], [BUILDER, "Mark selected services already paid"]]],
  ["New invoice: totals, payment due date and the secure-payments check", [...both(SAME.status, BUILDER), ...both(SAME.dueGate, BUILDER), ...both(SAME.readyGate, BUILDER), [PAGE, "Payment due date<input"], [BUILDER, "Payment due date<input"], [PAGE, "Remaining balance"]]],
  ["New invoice: create the invoice page (customer pays one date or all dates through Stripe)", [...both(SAME.issue, BUILDER), ...both(SAME.noCharge, BUILDER), [PAGE, "Create invoice page"], [BUILDER, "Create invoice page"]]],
  ["New invoice: open customer page, copy invoice link and download PDF", [...both(SAME.pdf, BUILDER), ...both(SAME.copy, BUILDER), [PAGE, "href={issued.url}"], [BUILDER, "href={issued.url}"]]],
  ["New invoice: send the invoice to the verified billing email, with confirmation", [...both(SAME.send, BUILDER), ...both(SAME.sendConfirm, BUILDER), ...both(SAME.noEmail, BUILDER)]],
  ["Group invoice popup: find the client by name, then choose the dates as a separate step", [[PAGE, "request<{ clients: InvoiceClientMatch[] }>(\"/admin/clients/search\", \"POST\", { name: nameQuery.trim() }, abort.signal)"], [PAGE, "const pick = (match: InvoiceClientMatch) => { reset(); setPicked(match); setPhone(match.phone); setEmail(match.email); };"], [PAGE, "<h3>Dates</h3>"], [PAGE, "Group invoice</button>"]]],
  ["Date shortcuts: this month, last month, last 3 months", [[PAGE, "shortcut(\"thisMonth\")"], [PAGE, "shortcut(\"lastMonth\")"], [PAGE, "shortcut(\"last3Months\")"], [RULES, "export function dateRangeShortcut"]]],
  ["Number cards: outstanding, overdue, paid and under review", [[PAGE, "invoiceStats(rows, today)"], [RULES, "label: \"Outstanding\""], [RULES, "label: \"Overdue\""], [RULES, "label: \"Paid\""], [RULES, "label: \"Under review\""]]],
  ["Status tabs and instant search box", [[PAGE, "INVOICE_TABS.map(name =>"], [PAGE, "filterInvoices(rows, tab, localFilter, today)"], [PAGE, "placeholder=\"Search invoices…\""]]],
  ["Saved invoice: download PDF", [[PAGE, "href={`${API}/admin/${invoice.id}/pdf`}"]]],
  ["Invoice list in the prototype's columns: invoice, customer with service, issued, due date, status, amount", [[PAGE, "<th>Invoice</th><th>Customer</th><th className=\"hide-sm\">Issued</th>"], [PAGE, "customerSubtitle(detail)"], [PAGE, "\"/admin/board/details\""], [RULES, "export function shortInvoiceNumber"]]],
];

describe("Baseboard Invoices — no lost functions (PARITY.md)", () => {
  it("every Kept and Added function in the checklist is there", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const [source, snippet] of evidence) expect(source, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same functions", () => {
    const rows = [...INVOICES_SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
  });

  it("uses the old pages' own helpers: the builder's are word-for-word copies, the saved-invoice ones are imported", () => {
    // InvoiceCollection.tsx is frozen by payableInvoiceExistingUi.test.ts, so its helpers are copied, never changed.
    const copied = API_HELPERS.split("\n").filter((line) => line && !line.startsWith("//") && !line.startsWith("import "));
    expect(copied.length).toBe(14);
    for (const line of copied) expect(BUILDER.split("\n"), line).toContain(line.replace(/^export (?!const serviceBalance)/, ""));
    for (const name of ["money", "day", "validDate", "serviceBalance", "API"]) expect(API_HELPERS, name).toMatch(new RegExp(`export const ${name} = `));
    expect(API_HELPERS).toContain("export async function request<T>(");
    for (const name of ["day", "statusLabel", "editable", "eligibleLine"]) expect(SAVED, name).toMatch(new RegExp(`export const ${name} = `));
    expect(PAGE).toContain("} from \"@/baseboard/invoiceApi\";");
    expect(PAGE).toContain("} from \"@/components/invoices/ExistingInvoicePanel\";");
    expect(PAGE).not.toMatch(/(const|function) (money|request|validDate|serviceBalance|existingInvoiceAmounts)\b/);
  });

  it("calls only the existing invoice API paths plus the read-only client name search and list details", () => {
    const paths = [...PAGE.matchAll(/request<[^(]*>\((["`])(\/admin\/[^"`]*)\1/g)].map((m) => m[2]).sort();
    expect(paths).toEqual([
      "/admin/${issued.invoice.id}/send", "/admin/board/details", "/admin/clients/search", "/admin/existing/${id}", "/admin/existing/${id}/mark-paid",
      "/admin/existing/search", "/admin/issue", "/admin/lookup", "/admin/mark-paid", "/admin/status",
    ].sort());
    expect(PAGE).not.toMatch(/trpc\./);
    expect(PAGE).not.toMatch(/\/checkout|\/resume|stripe-webhook/);
  });
  it("adds only the repeat-invoices panel after a search (owner-approved 2026-12-25), nothing else on the page", () => {
    expect(PAGE).toContain('import { InvoicePersonPanel } from "@/baseboard/InvoiceCards";');
    expect(PAGE.match(/<InvoicePersonPanel /g)).toHaveLength(1);
    expect(PAGE).toContain("{matchedSearch ? <InvoicePersonPanel key={matchedSearch} search={matchedSearch}");
  });
});
