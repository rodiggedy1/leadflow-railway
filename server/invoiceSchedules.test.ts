// Invoices on a schedule (owner-approved 2026-12-25): the date rules, the approved reminder wording, the teammates' tools and
// where they're wired in. Offline; the database flow is in ./invoiceSchedules.localdb.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  addDays, daysBetween, easternDate, firstName, latestWeekdayOnOrBefore, money, nextRunFor, nextWeekdayAfter, periodLabel, reminderEmail, requestIdFor, weeklyPeriod,
} from "./invoiceSchedules";
import { invoiceStatusLabel, invoiceCardsFromMetadata } from "../client/src/baseboard/InvoiceCards";
import { mayaToolDefinitions } from "./maya/tools";
import { toolAllowed } from "./maya/pageAccess";
import type { PayableInvoice } from "../shared/payableInvoice";

const read = (path: string) => readFileSync(path, "utf8");

describe("invoice dates (New York)", () => {
  it("a Monday send bills the Monday to Sunday before, due 7 days later", () => {
    expect(weeklyPeriod("2026-12-28")).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(daysBetween("2026-12-28", "2027-01-04")).toBe(7);
  });
  it("finds the send days", () => {
    expect(nextWeekdayAfter("2026-12-25", 1)).toBe("2026-12-28"); // Fri → next Mon
    expect(nextWeekdayAfter("2026-12-28", 1)).toBe("2027-01-04"); // Mon → the Monday after
    expect(latestWeekdayOnOrBefore("2026-12-28", 1)).toBe("2026-12-28");
    expect(latestWeekdayOnOrBefore("2026-12-31", 1)).toBe("2026-12-28");
    expect(latestWeekdayOnOrBefore("2027-01-03", 1)).toBe("2026-12-28"); // Sunday
  });
  it("uses the New York date, not UTC (11 PM New York is still the same day)", () => {
    expect(easternDate(Date.parse("2026-12-29T03:30:00Z"))).toBe("2026-12-28");
    expect(easternDate(Date.parse("2026-12-28T05:30:00Z"))).toBe("2026-12-28");
  });
  it("the next invoice shown on the card", () => {
    expect(nextRunFor({ kind: "weekly", status: "draft", weekday: 1, firstRunDate: null }, "2026-12-25")).toEqual({ sendDate: "2026-12-28", from: "2026-12-21", to: "2026-12-27" });
    expect(nextRunFor({ kind: "weekly", status: "active", weekday: 1, firstRunDate: "2026-12-28" }, "2026-12-25")).toMatchObject({ sendDate: "2026-12-28" });
    expect(nextRunFor({ kind: "weekly", status: "active", weekday: 1, firstRunDate: "2026-12-28" }, "2026-12-29")).toMatchObject({ sendDate: "2027-01-04" });
    expect(nextRunFor({ kind: "weekly", status: "paused", weekday: 1, firstRunDate: "2026-12-28" }, "2026-12-29")).toBeNull();
    expect(nextRunFor({ kind: "once", status: "active", weekday: 1, firstRunDate: null }, "2026-12-29")).toBeNull();
  });
  it("labels and money", () => {
    expect(periodLabel("2026-12-21", "2026-12-27")).toBe("Dec 21 – Dec 27");
    expect(periodLabel("2026-12-21", "2026-12-21")).toBe("Dec 21");
    expect(money(123456)).toBe("$1,234.56");
    expect(firstName("  dana   test ")).toBe("Dana");
    expect(firstName("")).toBe("there");
  });
  it("the same step always gets the same request id (a retry reuses the same invoice or email record)", () => {
    expect(requestIdFor("invoice-schedule", 4, "2026-12-21")).toBe(requestIdFor("invoice-schedule", 4, "2026-12-21"));
    expect(requestIdFor("invoice-schedule", 4, "2026-12-21")).not.toBe(requestIdFor("invoice-schedule", 4, "2026-12-28"));
    expect(requestIdFor("x")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("the reminder email (owner-approved wording)", () => {
  const invoice: PayableInvoice = { id: 9, number: "MIB-2026-0042", clientId: 0, clientName: "dana <b>test</b>", from: "2026-12-21", to: "2026-12-27", dueDate: "2027-01-04",
    currency: "usd", status: "partially_paid", receipts: [], activeAttemptId: null,
    lines: [{ id: 1, occurrenceKey: "a", date: "2026-12-22", description: "x", address: "y", amountCents: 18000, paidCents: 18000 }, { id: 2, occurrenceKey: "b", date: "2026-12-24", description: "x", address: "y", amountCents: 12000, paidCents: 0 }] };
  it("subject and body exactly as approved, with what's still owed; names are escaped", () => {
    const email = reminderEmail(invoice, "https://quote.example.test/invoice/abc", "dana@example.com");
    expect(email.to).toBe("dana@example.com");
    expect(email.subject).toBe("Reminder: invoice MIB-2026-0042 from Maids in Black");
    expect(email.bodyHtml).toBe("<p>Hi Dana, a friendly reminder that invoice MIB-2026-0042 for Dec 21 – Dec 27 ($120.00) is still open. You can view and pay it here: <a href=\"https://quote.example.test/invoice/abc\">https://quote.example.test/invoice/abc</a>. If you've already paid, thank you, and please ignore this note.</p>\n<p>Maids in Black</p>");
    expect(reminderEmail({ ...invoice, clientName: "<script>x" }, "u", "t").bodyHtml).toContain("Hi &lt;script&gt;x,");
  });
});

describe("the teammates' invoice tools", () => {
  const tools = mayaToolDefinitions({ type: "object", properties: {} }, { type: "object", properties: {} });
  const names = tools.map(tool => tool.name);
  it("are there, and setting up only drafts (a person presses Confirm)", () => {
    expect(names).toEqual(expect.arrayContaining(["invoice_setup", "invoice_status", "change_invoice_setup", "invoice_reminders", "invoice_pdf"]));
    expect(tools.find(tool => tool.name === "invoice_setup")!.description).toContain("Nothing is emailed until someone presses Confirm on the card under your reply");
  });
  it("set-up on any board; invoices shown only on boards that read the Invoices page (like invoices_list)", () => {
    expect(toolAllowed("invoice_setup", [])).toBe(true);
    expect(toolAllowed("invoice_status", [])).toBe(false);
    expect(toolAllowed("invoice_pdf", [])).toBe(false);
    expect(toolAllowed("invoice_status", ["payments"])).toBe(true);
    expect(toolAllowed("invoices_list", [])).toBe(false);
  });
  it("reading invoices and the PDF are lookups, not actions; the rest are actions", () => {
    const source = read("server/maya/tools.ts");
    const readOnly = source.match(/const READ_ONLY = \[([^\]]*)\]/)![1];
    expect(readOnly).toContain('"invoice_status"');
    expect(readOnly).toContain('"invoice_pdf"');
    for (const action of ["invoice_setup", "change_invoice_setup", "invoice_reminders"]) expect(readOnly).not.toContain(`"${action}"`);
  });
});

describe("wiring", () => {
  it("the morning job runs at 8:07 AM New York and records its heartbeat", () => {
    const cron = read("server/internalCron.ts");
    expect(cron).toMatch(/cron\.schedule\("0 7 8 \* \* \*", async \(\) => \{\s*try \{\s*const \{ runInvoiceMorning \}/);
    expect(cron).toContain('recordHeartbeat("invoice-schedules"');
  });
  it("Confirm, Resume, reminders on and every invoice read need an admin (the Invoices page's own rule)", () => {
    const router = read("server/invoiceScheduleRouter.ts");
    for (const name of ["get", "confirm", "resume", "person"]) {
      expect(router, name).toMatch(new RegExp(`  ${name}: opsChatProcedure[^\\n]*\\n\\s+await requireAdmin\\(ctx\\);`));
    }
    expect(router).toContain("if (input.on) await requireAdmin(ctx);");
    expect(read("server/routers.ts")).toContain("invoiceSchedule: invoiceScheduleRouter,");
  });
  it("the board shows the cards from the reply's metadata", () => {
    expect(invoiceCardsFromMetadata(JSON.stringify({ invoiceSetup: { id: 4 }, invoicePerson: { search: "Dana" } }))).toEqual({ setupId: 4, personSearch: "Dana" });
    expect(invoiceCardsFromMetadata(JSON.stringify({ invoiceSetup: { id: "4" } }))).toEqual({ setupId: null, personSearch: null });
    expect(invoiceCardsFromMetadata("not json")).toEqual({ setupId: null, personSearch: null });
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toContain("{invoiceCards.setupId && <InvoiceSetupCard id={invoiceCards.setupId} />}");
  });
  it("status words: Paid / Open / Overdue / Part paid", () => {
    const row = { status: "open", dueDate: "2027-01-04", paidCents: 0, balanceCents: 300 };
    expect(invoiceStatusLabel(row, "2027-01-04").text).toBe("Open");
    expect(invoiceStatusLabel(row, "2027-01-05").text).toBe("Overdue");
    expect(invoiceStatusLabel({ ...row, status: "partially_paid", paidCents: 100 }, "2027-01-01").text).toBe("Part paid");
    expect(invoiceStatusLabel({ ...row, status: "partially_paid", paidCents: 100 }, "2027-01-05").text).toBe("Overdue · part paid");
    expect(invoiceStatusLabel({ ...row, status: "paid", balanceCents: 0 }, "2027-02-01").text).toBe("Paid");
  });
});

describe("one-off draft fixes (owner, 2026-12-25: two cards, and no PDF or link before Confirm)", () => {
  it("a reply with a set-up card doesn't also get the person's list (it showed the draft twice)", () => {
    expect(read("server/maya/tools.ts")).toContain(
      "invoiceCards: () => invoiceSetupCard ? { invoiceSetup: { id: invoiceSetupCard } } : invoicePersonCard !== null ? { invoicePerson: { search: invoicePersonCard } } : null };");
  });
  it("the one-off draft's PDF goes under the reply, and the card shows the PDF and the invoice link before Confirm", () => {
    const tools = read("server/maya/tools.ts");
    expect(tools).toContain("if (drafted.invoice && attached.length < MAX_DOCUMENTS_PER_MESSAGE) {");
    const card = read("client/src/baseboard/InvoiceCards.tsx");
    expect(card).toContain('href={`${API}/admin/${setup.draftInvoice.id}/pdf`}');
    expect(card).toContain("Invoice link: <a href={setup.draftInvoice.url}");
    expect(card).toContain('"Nothing is emailed until Confirm and send. Cancel leaves this invoice unsent."');
  });
});
