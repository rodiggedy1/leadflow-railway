// Baseboard Invoices (owner, 2026-12-17): offline checks for /admin/invoices-board and the Group invoice name search.
// No data, no network: invented customers only, the database is a fake that records SQL.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import express from "express";
import { describe, expect, it, vi } from "vitest";
import type { Pool } from "mysql2/promise";
import { BB_NAV_ITEMS } from "../client/src/baseboard/shellModel";
import {
  boardInvoiceStatus, clientMatchDetail, customerSubtitle, dateRangeShortcut, displayPhone, easternToday, filterInvoices, invoiceInitials,
  invoiceStats, shortInvoiceNumber, tabCount,
} from "../client/src/baseboard/invoicesBoard";
import { clientSearchWords, groupInvoiceClients, likeLiteral, searchInvoiceClients } from "./payableInvoiceClientSearch";
import { boardDetailFromRow, easternDay, readInvoiceBoardDetails } from "./payableInvoiceBoardDetails";
import { INVOICE_API, registerPayableInvoiceRoutes } from "./payableInvoiceRoutes";
import type { PayableInvoiceService } from "./payableInvoiceService";
import type { InvoiceExistingSummary } from "../shared/payableInvoice";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const APP = read("client/src/App.tsx");
const CSS = read("client/src/baseboard/baseboard-invoices.css");
const selectorsOf = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "").replace(/@keyframes[^{]*\{[^}]*\{[^}]*\}\s*\}/g, "").split("}")
  .map((block) => block.split("{")[0]).join(",").split(",").map((part) => part.trim()).filter(Boolean);


// In-process request (no network socket, so it runs with networking switched off).
type Injected = { status: number; headers: Record<string, unknown>; body: any };
function inject(app: express.Express, url: string, body: unknown, origin?: string): Promise<Injected> {
  return new Promise((done) => {
    const payload = Buffer.from(JSON.stringify(body));
    const req = new IncomingMessage(new Socket());
    req.method = "POST"; req.url = url;
    req.headers = { "content-type": "application/json", "content-length": String(payload.length), ...(origin ? { origin } : {}) };
    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    res.write = ((chunk: unknown) => { chunks.push(Buffer.from(chunk as string)); return true; }) as typeof res.write;
    res.end = ((chunk?: unknown) => {
      if (chunk && typeof chunk !== "function") chunks.push(Buffer.from(chunk as string));
      const text = Buffer.concat(chunks).toString();
      done({ status: res.statusCode, headers: res.getHeaders(), body: text ? JSON.parse(text) : null });
      return res;
    }) as typeof res.end;
    app(req, res);
    req.push(payload); req.push(null);
  });
}

const TODAY = "2026-12-17";
const inv = (id: number, status: InvoiceExistingSummary["status"], dueDate: string, amountCents: number, paidCents: number, clientName = "Avery Collins"): InvoiceExistingSummary =>
  ({ id, number: `INV-${id}`, clientName, from: "2026-11-01", to: "2026-11-30", dueDate, status, amountCents, paidCents, balanceCents: amountCents - paidCents });
const ROWS = [
  inv(1, "open", "2026-12-20", 30000, 0),
  inv(2, "open", "2026-12-10", 20000, 0, "Jordan Ellis"),
  inv(3, "partially_paid", "2026-12-30", 45000, 15000),
  inv(4, "paid", "2026-12-01", 12000, 12000, "Jordan Ellis"),
  inv(5, "void", "2026-12-01", 9000, 0),
  inv(6, "payment_review", "2026-12-05", 18000, 6000),
];

describe("Baseboard Invoices page", () => {
  it("has its own address behind the invoices permission and keeps the old invoice pages", () => {
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(APP).toContain('const BaseboardInvoices = SidebarInvoicesPage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarInvoicesPage = preloadableLazy(() => import("@/pages/BaseboardInvoices"));');
    expect(APP).toContain('<Route path={"/admin/invoices-board"} component={AdminBaseboardInvoicesRoute} />');
    expect(APP).toContain('return <AdminPageGuard pageId="invoices"><BaseboardInvoices /></AdminPageGuard>;');
    expect(APP).toContain('<Route path={"/admin/invoices/collect"} component={() => <AdminPageGuard pageId="invoices"><InvoiceCollection /></AdminPageGuard>} />');
    expect(APP).toContain('<Route path={"/admin/invoices"} component={AdminInvoicesExactReviewRoute} />');
    expect(APP).toContain('<Route path={"/invoice/:token"} component={() => <CustomerInvoice />} />');
  });

  it("runs without the background pollers, like the old invoice workspace", () => {
    expect(APP.match(/location === "\/admin\/invoices\/collect" \|\| location === "\/admin\/invoices-board"\) return null;/g)).toHaveLength(2);
  });

  it("has no Invoice templates button and no footer note (owner, 2026-12-18)", () => {
    const page = read("client/src/pages/BaseboardInvoices.tsx");
    expect(page).not.toContain("Invoice templates");
    expect(page).not.toContain("Numbers above cover the invoices shown.");
    expect(page).not.toContain("Classic invoice builder");
    expect(CSS).not.toContain("bb-inv-foot-note");
    expect(page).not.toContain("Showing the most recent invoices.");
    expect(page).toContain("Show recent invoices</button>");
  });

  it("the sidebar's Invoices link opens the new page", () => {
    expect(BB_NAV_ITEMS.find((item) => item.key === "invoices")?.href).toBe("/admin/invoices-board");
  });

  it("labels each invoice, with unpaid invoices past their due date as Overdue", () => {
    expect(ROWS.map((row) => boardInvoiceStatus(row, TODAY))).toEqual(["Open", "Overdue", "Partly paid", "Paid", "Void", "Review"]);
    expect(boardInvoiceStatus(inv(7, "open", TODAY, 100, 0), TODAY)).toBe("Open");
    expect(boardInvoiceStatus(inv(8, "partially_paid", "2026-12-16", 100, 50), TODAY)).toBe("Overdue");
  });

  it("counts tabs, filters by tab and by number or name, and adds up the number cards", () => {
    expect(tabCount(ROWS, "All", TODAY)).toBe(6);
    expect(tabCount(ROWS, "Overdue", TODAY)).toBe(1);
    expect(filterInvoices(ROWS, "All", "jordan", TODAY).map((row) => row.id)).toEqual([2, 4]);
    expect(filterInvoices(ROWS, "Paid", "jordan", TODAY).map((row) => row.id)).toEqual([4]);
    expect(filterInvoices(ROWS, "All", "inv-3", TODAY).map((row) => row.id)).toEqual([3]);
    expect(invoiceStats(ROWS, TODAY)).toEqual([
      { label: "Outstanding", cents: 30000 + 20000 + 30000, note: "3 invoices awaiting payment" },
      { label: "Overdue", cents: 20000, note: "1 invoice needs attention" },
      { label: "Paid", cents: 15000 + 12000 + 6000, note: "Collected on the invoices shown" },
      { label: "Under review", cents: 12000, note: "1 invoice needs staff review" },
    ]);
  });

  it("date shortcuts give whole months, across year ends", () => {
    expect(dateRangeShortcut("thisMonth", "2026-12-17")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(dateRangeShortcut("lastMonth", "2026-12-17")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(dateRangeShortcut("lastMonth", "2027-01-05")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(dateRangeShortcut("last3Months", "2027-02-10")).toEqual({ from: "2026-12-01", to: "2027-02-28" });
    expect(easternToday(new Date("2026-12-18T03:00:00Z"))).toBe("2026-12-17");
  });

  it("shows initials, phone numbers and a client's details", () => {
    expect(invoiceInitials("Avery  Collins")).toBe("AC");
    expect(invoiceInitials("  ")).toBe("?");
    expect(displayPhone("+12025550100")).toBe("(202) 555-0100");
    expect(clientMatchDetail({ name: "Avery Collins", phone: "+12025550100", email: "avery@example.test", lastServiceDate: "2026-12-03", serviceCount: 1 }, (d) => `on ${d}`))
      .toBe("(202) 555-0100 · avery@example.test · Last cleaning on 2026-12-03 · 1 cleaning");
  });

  it("keeps every style inside the Baseboard page", () => {
    const selectors = selectorsOf(CSS);
    expect(selectors.length).toBeGreaterThan(50);
    for (const selector of selectors) expect(selector, selector).toMatch(/^\.bb-root \.bb-inv/);
  });
});

describe("Group invoice — find a client by name (read-only)", () => {
  it("splits the name into words and escapes LIKE characters", () => {
    expect(clientSearchWords("  Avery   COLLINS  ")).toEqual(["avery", "collins"]);
    expect(clientSearchWords("a b c d e f")).toHaveLength(4);
    expect(likeLiteral("50%_!")).toBe("%50!%!_!!%");
  });

  it("lists one entry per email (or phone), newest name first, and skips rows with no contact", () => {
    const clients = groupInvoiceClients([
      { customerName: "Avery Collins", customerPhone: "(202) 555-0100", customerEmail: "Avery@Example.test", lastDate: "2026-11-02", serviceCount: 3 },
      { customerName: "Avery M. Collins", customerPhone: "202-555-0100", customerEmail: "avery@example.test", lastDate: "2026-12-03", serviceCount: 2 },
      { customerName: "Avery Collins", customerPhone: "2025550199", customerEmail: "", lastDate: "2026-10-01", serviceCount: 1 },
      { customerName: "Avery Collins", customerPhone: "", customerEmail: "not-an-email", lastDate: "2026-12-10", serviceCount: 1 },
    ]);
    expect(clients).toEqual([
      { name: "Avery M. Collins", phone: "+12025550100", email: "avery@example.test", lastServiceDate: "2026-12-03", serviceCount: 5 },
      { name: "Avery Collins", phone: "+12025550199", email: "", lastServiceDate: "2026-10-01", serviceCount: 1 },
    ]);
  });

  it("only reads: two SELECTs on jobs and bookings, every word as an escaped LIKE value", async () => {
    const execute = vi.fn().mockResolvedValue([[]]);
    await searchInvoiceClients(async () => ({ execute }) as unknown as Pool, "Avery Col%");
    expect(execute).toHaveBeenCalledTimes(2);
    for (const [sql, values] of execute.mock.calls) {
      expect(sql.trim()).toMatch(/^SELECT /);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE)\b/i);
      expect(sql).toContain("LOWER(customerName) LIKE ? ESCAPE '!' AND LOWER(customerName) LIKE ? ESCAPE '!'");
      expect(values).toEqual(["%avery%", "%col!%%"]);
    }
    expect(execute.mock.calls[0][0]).toContain("FROM leadflow_jobs");
    expect(execute.mock.calls[1][0]).toContain("FROM bookings");
  });

  const ORIGIN = "https://invoice.example.test";
  const app = (isAdmin = true) => {
    const clientSearch = vi.fn().mockResolvedValue({ clients: [{ name: "Avery Collins", phone: "+12025550100", email: "avery@example.test", lastServiceDate: "2026-12-03", serviceCount: 2 }] });
    const service = { lookup: vi.fn(), issue: vi.fn(), markAlreadyPaid: vi.fn() };
    const server = express();
    registerPayableInvoiceRoutes(server, { origin: ORIGIN, admin: async () => isAdmin ? 17 : false, service: service as unknown as PayableInvoiceService, paymentsReady: true, clientSearch });
    return { server, clientSearch, service };
  };

  it("is admin-only and same-site only, and does nothing else", async () => {
    const path = `${INVOICE_API}/admin/clients/search`;
    const signedOut = app(false);
    expect((await inject(signedOut.server, path, { name: "Avery" }, ORIGIN)).status).toBe(403);
    expect(signedOut.clientSearch).not.toHaveBeenCalled();
    const crossSite = app();
    expect((await inject(crossSite.server, path, { name: "Avery" }, "https://other.example.test")).status).toBe(403);
    expect((await inject(crossSite.server, path, { name: "Avery" })).status).toBe(403);
    expect(crossSite.clientSearch).not.toHaveBeenCalled();
    const ok = app();
    const response = await inject(ok.server, path, { name: "  Avery Collins " }, ORIGIN);
    expect(response.status).toBe(200);
    expect(ok.clientSearch).toHaveBeenCalledWith("Avery Collins");
    expect(response.body.clients[0].email).toBe("avery@example.test");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(ok.service.lookup).not.toHaveBeenCalled();
    expect(ok.service.issue).not.toHaveBeenCalled();
    expect(ok.service.markAlreadyPaid).not.toHaveBeenCalled();
  });

  it("rejects too-short, too-long, extra-field and URL-query searches", async () => {
    const { server, clientSearch } = app();
    for (const body of [{ name: "A" }, { name: "x".repeat(121) }, { name: "Avery", phone: "2025550100" }, {}]) {
      expect((await inject(server, `${INVOICE_API}/admin/clients/search`, body, ORIGIN)).status).toBe(400);
    }
    expect((await inject(server, `${INVOICE_API}/admin/clients/search?name=Avery`, { name: "Avery" }, ORIGIN)).status).toBe(400);
    expect(clientSearch).not.toHaveBeenCalled();
  });
});

describe("Invoices list — prototype columns (owner, 2026-12-18)", () => {
  const PAGE = read("client/src/pages/BaseboardInvoices.tsx");

  it("shows Invoice, Customer, Issued, Due date, Status and Amount, with no sideways scroll", () => {
    expect(PAGE).toContain("<th>Invoice</th><th>Customer</th><th className=\"hide-sm\">Issued</th><th className=\"hide-sm\">Due date</th><th>Status</th><th className=\"num\">Amount</th>");
    expect(PAGE).not.toContain("<th>Service period</th>");
    expect(CSS).toContain(".bb-root .bb-inv-tablewrap { border: 1px solid #e4e5e1; border-radius: 12px; overflow: hidden;");
    expect(CSS).toContain("table-layout: fixed;");
  });

  it("shortens long saved invoice numbers and keeps other numbers as they are", () => {
    expect(shortInvoiceNumber("INV-b243cbf1-b22b-4e8a-843e-b0e84397dbd5")).toBe("INV-B243CBF1");
    expect(shortInvoiceNumber("INV-1042")).toBe("INV-1042");
    expect(PAGE).toContain("title={row.number}><b>{shortInvoiceNumber(row.number)}</b>");
  });

  it("puts the service under the customer's name", () => {
    expect(customerSubtitle({ id: 1, issuedOn: "2026-12-17", service: "Recurring cleaning", serviceCount: 3 })).toBe("Recurring cleaning");
    expect(customerSubtitle({ id: 1, issuedOn: "2026-12-17", service: null, serviceCount: 4 })).toBe("4 services");
    expect(customerSubtitle({ id: 1, issuedOn: "2026-12-17", service: null, serviceCount: 1 })).toBe("1 service");
    expect(customerSubtitle(undefined)).toBe("");
  });

  it("reads the issue date in Eastern time and one service name only when all lines match", () => {
    expect(easternDay(Date.UTC(2026, 11, 18, 3, 0))).toBe("2026-12-17");
    expect(easternDay(0)).toBe("");
    expect(boardDetailFromRow({ id: 7, createdAtMs: Date.UTC(2026, 11, 17, 15), lineCount: 3, kinds: 1, firstDescription: "Deep cleaning" }))
      .toEqual({ id: 7, issuedOn: "2026-12-17", service: "Deep cleaning", serviceCount: 3 });
    expect(boardDetailFromRow({ id: 8, createdAtMs: Date.UTC(2026, 11, 17, 15), lineCount: 4, kinds: 2, firstDescription: "Deep cleaning" }).service).toBeNull();
  });

  it("only reads: one SELECT with the IDs as values", async () => {
    const execute = vi.fn().mockResolvedValue([[]]);
    await readInvoiceBoardDetails(async () => ({ execute }) as unknown as Pool, [5, 4, 5]);
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, values] = execute.mock.calls[0];
    expect(sql.trim()).toMatch(/^SELECT /);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE)\b/i);
    expect(sql).toContain("WHERE i.id IN (?, ?)");
    expect(sql).not.toMatch(/tokenHash|clientEmail|clientPhone|requestId/);
    expect(values).toEqual([5, 4]);
  });

  const ORIGIN = "https://invoice.example.test";
  const app = (isAdmin = true) => {
    const boardDetails = vi.fn().mockResolvedValue({ details: [{ id: 5, issuedOn: "2026-12-17", service: "Standard cleaning", serviceCount: 1 }] });
    const service = { lookup: vi.fn(), issue: vi.fn(), markAlreadyPaid: vi.fn() };
    const server = express();
    registerPayableInvoiceRoutes(server, { origin: ORIGIN, admin: async () => isAdmin ? 17 : false, service: service as unknown as PayableInvoiceService, paymentsReady: true, boardDetails });
    return { server, boardDetails, service };
  };

  it("the details route is admin-only, same-site only and checks its input", async () => {
    const path = `${INVOICE_API}/admin/board/details`;
    const signedOut = app(false);
    expect((await inject(signedOut.server, path, { ids: [5] }, ORIGIN)).status).toBe(403);
    expect((await inject(signedOut.server, path, { ids: [5] }, "https://other.example.test")).status).toBe(403);
    expect(signedOut.boardDetails).not.toHaveBeenCalled();
    const ok = app();
    const response = await inject(ok.server, path, { ids: [5] }, ORIGIN);
    expect(response.status).toBe(200);
    expect(ok.boardDetails).toHaveBeenCalledWith([5]);
    expect(response.body.details[0].service).toBe("Standard cleaning");
    expect(response.headers["cache-control"]).toBe("no-store");
    for (const body of [{ ids: [] }, { ids: [0] }, { ids: [1.5] }, { ids: Array.from({ length: 51 }, (_, i) => i + 1) }, { ids: [5], extra: 1 }, {}]) {
      expect((await inject(ok.server, path, body, ORIGIN)).status).toBe(400);
    }
    expect(ok.boardDetails).toHaveBeenCalledTimes(1);
    expect(ok.service.issue).not.toHaveBeenCalled();
  });
});
