// Invoices on a schedule end to end on a REAL local throwaway TiDB, with a FAKE invoice service, FAKE email senders, a FAKE
// PDF store and FAKE board posts (nothing is sent anywhere, no Stripe). Invented names, 555 numbers and example.com emails
// only. Runs only when INVOICE_SCHEDULES_TEST_DB points at 127.0.0.1.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import type { InvoiceService, PayableInvoice } from "../shared/payableInvoice";
import {
  billPeriod, cancelSetup, confirmSetup, draftInvoiceSetup, pauseSetup, personView, readSchedule, resumeSetup, runInvoiceMorning,
  sendDueReminders, setReminders, setupView, stopSetup, type InvoiceAutomationDeps, type Place,
} from "./invoiceSchedules";
import { evaluatePostconditions } from "./migrations/postconditions";

const url = process.env.INVOICE_SCHEDULES_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;

const at = (iso: string) => Date.parse(iso);
const FRIDAY = at("2026-12-25T15:00:00Z"); // Fri Dec 25, 10:00 AM New York
const MONDAY = at("2026-12-28T13:07:00Z"); // Mon Dec 28, 8:07 AM New York
const DAY = 86_400_000;
let clock = FRIDAY;
const hex = (value: string) => createHash("sha256").update(value).digest("hex");

/** The customer's cleanings, by date (the fake invoice lookup bills those in the period that aren't invoiced yet). */
let cleanings: Array<{ date: string; amountCents: number; eligible?: boolean; reason?: string }> = [];
const lines = new Map<number, Array<{ date: string; amountCents: number }>>();
let paid = new Map<number, number>();
let issued: string[] = [];
let invoiceEmails: Array<{ to: string; number: string }> = [];
let plainEmails: Array<{ to: string; subject: string; bodyHtml: string }> = [];
let posts: Array<{ place: Place; body: string; mediaUrl?: string | null; metadata?: Record<string, unknown> | null; dedupKey?: string }> = [];
let failInvoiceEmail = false;
let failReminderEmail = false;
let paymentsReady = true;

async function invoiceRow(id: number) {
  const [rows] = await pool.query("SELECT * FROM payable_invoices WHERE id = ?", [id]) as any;
  return rows[0];
}
function asInvoice(row: any): PayableInvoice {
  const items = lines.get(Number(row.id)) ?? [];
  let left = paid.get(Number(row.id)) ?? 0;
  return { id: Number(row.id), number: row.number, clientId: 0, clientName: row.clientName, from: row.periodFrom, to: row.periodTo, dueDate: row.dueDate, currency: "usd",
    status: row.status, receipts: [], activeAttemptId: null,
    lines: items.map((item, n) => { const p = Math.min(left, item.amountCents); left -= p; return { id: n + 1, occurrenceKey: `k${n}`, date: item.date, description: "Standard clean", address: "1 Test St", amountCents: item.amountCents, paidCents: p }; }) };
}

const deps: InvoiceAutomationDeps = {
  pool: async () => pool as any,
  service: {
    lookup: async (_phone, email, from, to) => {
      const [taken] = await pool.query("SELECT periodFrom, periodTo FROM payable_invoices WHERE clientEmail = ?", [email]) as any;
      const services: InvoiceService[] = cleanings.filter(c => c.date >= from && c.date <= to).map(c => {
        const already = taken.some((t: any) => c.date >= t.periodFrom && c.date <= t.periodTo);
        return { id: `svc-${c.date}`, occurrenceKey: c.date, date: c.date, description: "Standard clean", address: "1 Test St", amountCents: c.amountCents, status: "completed",
          eligible: !already && c.eligible !== false, reason: already ? "Already invoiced" : c.reason ?? null };
      });
      return { client: { id: 0, name: "Dana Test", phone: "2025550100", email }, services, reviewHash: hex(`${from}${to}`) };
    },
    issue: async input => {
      const [found] = await pool.query("SELECT * FROM payable_invoices WHERE requestId = ?", [input.requestId]) as any;
      if (found[0]) return { invoice: asInvoice(found[0]), url: `https://example.test/invoice/${found[0].id}` };
      issued.push(input.requestId);
      const number = `MIB-TEST-${issued.length}`;
      const [result] = await pool.query(`INSERT INTO payable_invoices (number, accountId, clientName, clientPhone, clientEmail, periodFrom, periodTo, dueDate, requestId,
        payloadHash, reviewHash, tokenHash, tokenExpiresAt, createdAtMs) VALUES (?, 0, 'Dana Test', '2025550100', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [number, input.email, input.from, input.to, input.dueDate, input.requestId, hex(`p${number}`), input.reviewHash, hex(`t${number}`), clock + 90 * DAY, clock]) as any;
      const id = Number(result.insertId);
      lines.set(id, cleanings.filter(c => input.serviceIds.includes(`svc-${c.date}`)).map(c => ({ date: c.date, amountCents: c.amountCents })));
      return { invoice: asInvoice(await invoiceRow(id)), url: `https://example.test/invoice/${id}` };
    },
    adminInvoice: async id => {
      const row = await invoiceRow(id);
      if (!row) throw new Error("not found");
      return { invoice: asInvoice(row), client: { id: 0, name: row.clientName, phone: row.clientPhone, email: row.clientEmail }, url: `https://example.test/invoice/${id}` };
    },
  },
  paymentsReady: () => paymentsReady,
  sendInvoice: async (invoice, _url, to) => { if (failInvoiceEmail) throw new Error("gmail down"); invoiceEmails.push({ to, number: invoice.number }); return { messageId: `inv-${invoiceEmails.length}` }; },
  sendEmail: async message => { if (failReminderEmail) throw new Error("gmail down"); plainEmails.push(message); return { messageId: `rem-${plainEmails.length}` }; },
  storePdf: async invoice => ({ url: `/manus-storage/chat-files/${invoice.number}.pdf`, name: `Invoice ${invoice.number}.pdf` }),
  post: async (place, body, extras = {}) => {
    if (extras.dedupKey && posts.some(p => p.dedupKey === extras.dedupKey)) return null;
    posts.push({ place, body, ...extras }); return posts.length;
  },
  now: () => clock,
};
const searchExisting = async (search: string) => {
  const [rows] = await pool.query("SELECT * FROM payable_invoices WHERE clientName LIKE ? ORDER BY id DESC", [`%${search}%`]) as any;
  return { invoices: rows.map((row: any) => {
    const invoice = asInvoice(row);
    const amount = invoice.lines.reduce((s, l) => s + l.amountCents, 0), paidCents = invoice.lines.reduce((s, l) => s + l.paidCents, 0);
    return { id: invoice.id, number: invoice.number, clientName: invoice.clientName, from: invoice.from, to: invoice.to, dueDate: invoice.dueDate, status: invoice.status,
      amountCents: amount, paidCents, balanceCents: amount - paidCents };
  }) };
};
const place: Place = { channel: "payments", threadParentId: 77, teammate: "Maya" };
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];
const draftWeekly = (over: Record<string, unknown> = {}) => draftInvoiceSetup(deps, { kind: "weekly", name: "Dana Test", phone: "(202) 555-0100", email: "Dana.Test@Example.com", place, requestedBy: "Owner", ...over });
async function markPaid(id: number) {
  paid.set(id, 1_000_000);
  await pool.query("UPDATE payable_invoices SET status = 'paid', paidAtMs = ? WHERE id = ?", [clock, id]);
}

run("invoices on a schedule on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z", multipleStatements: false });
    for (const table of ["invoice_reminders", "invoice_schedule_runs", "invoice_schedules"]) await pool.query(`DROP TABLE IF EXISTS ${table}`);
    for (const file of ["0072_create_payable_invoices", "0077_create_payable_invoice_deliveries", "0097_create_invoice_schedules", "0098_create_invoice_schedule_runs", "0099_create_invoice_reminders"]) {
      await pool.query(readFileSync(`server/versioned-migrations/${file}.sql`, "utf8"));
    }
    // Re-running the new migrations is harmless (re-runnable).
    for (const file of ["0097_create_invoice_schedules", "0098_create_invoice_schedule_runs", "0099_create_invoice_reminders"]) {
      await pool.query(readFileSync(`server/versioned-migrations/${file}.sql`, "utf8"));
    }
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["invoice_reminders", "invoice_schedule_runs", "invoice_schedules", "payable_invoice_deliveries", "payable_invoices"]) await pool.query(`DELETE FROM ${table}`);
    clock = FRIDAY; issued = []; invoiceEmails = []; plainEmails = []; posts = []; paid = new Map(); lines.clear();
    failInvoiceEmail = false; failReminderEmail = false; paymentsReady = true;
    cleanings = [
      { date: "2026-12-16", amountCents: 16000 }, { date: "2026-12-18", amountCents: 16000 },
      { date: "2026-12-22", amountCents: 18000 }, { date: "2026-12-24", amountCents: 12000 },
      { date: "2026-12-29", amountCents: 18000 },
    ];
  });

  it.each([["0097_create_invoice_schedules", 21], ["0098_create_invoice_schedule_runs", 9], ["0099_create_invoice_reminders", 11]])(
    "%s passes the deploy's own after-checks (same queries as the migration runner)", async (file, count) => {
      const expected = JSON.parse(readFileSync(`server/versioned-migrations/${file}.postconditions.json`, "utf8"));
      const columns = (await rows(`SELECT column_name, column_type, is_nullable, extra, column_default
           FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position`, [expected.table]))
        .map(row => ({ name: row.column_name, columnType: row.column_type, nullable: String(row.is_nullable).toUpperCase() === "YES",
          autoIncrement: String(row.extra).toLowerCase().includes("auto_increment"), default: row.column_default }));
      const indexMap = new Map<string, { name: string; unique: boolean; columns: string[] }>();
      for (const row of await rows(`SELECT index_name, non_unique, seq_in_index, column_name
           FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? ORDER BY index_name, seq_in_index`, [expected.table])) {
        const current = indexMap.get(row.index_name) ?? { name: row.index_name, unique: Number(row.non_unique) === 0, columns: [] };
        current.columns[row.seq_in_index - 1] = row.column_name;
        indexMap.set(row.index_name, current);
      }
      expect(columns.length).toBe(count);
      expect(evaluatePostconditions(expected, true, columns, Array.from(indexMap.values()))).toEqual({ tableExists: true, valid: true, differences: [] });
    });

  it("a weekly draft sends nothing; Confirm starts it next Monday; Monday bills last Monday-Sunday once, emails it with the PDF and posts it", async () => {
    const draft = await draftWeekly();
    expect(draft).toMatchObject({ ok: true, preview: { from: "2026-12-14", to: "2026-12-20", totalCents: 32000 } });
    if (!draft.ok) return;
    expect((await readSchedule(pool as any, draft.id))).toMatchObject({ status: "draft", clientEmail: "dana.test@example.com", clientPhone: "2025550100", weekday: 1, dueDays: 7, remind: true });
    // Nothing happens to a draft, even on its day.
    clock = MONDAY;
    await runInvoiceMorning(deps);
    expect([issued.length, invoiceEmails.length, posts.length]).toEqual([0, 0, 0]);

    clock = FRIDAY;
    expect(await confirmSetup(deps, draft.id, "Owner")).toEqual({ ok: true });
    expect(await confirmSetup(deps, draft.id, "Owner")).toMatchObject({ ok: false });
    expect((await readSchedule(pool as any, draft.id))).toMatchObject({ status: "active", firstRunDate: "2026-12-28", confirmedBy: "Owner" });
    expect((await setupView(deps, draft.id))!.nextRun).toEqual({ sendDate: "2026-12-28", from: "2026-12-21", to: "2026-12-27" });
    // Friday (before the first Monday): nothing.
    await runInvoiceMorning(deps);
    expect(issued.length).toBe(0);

    clock = MONDAY;
    const morning = await runInvoiceMorning(deps);
    expect(morning).toMatchObject({ invoices: 1, noCleanings: 0, failed: 0, unsure: 0 });
    const [invoice] = await rows("SELECT * FROM payable_invoices");
    expect(invoice).toMatchObject({ periodFrom: "2026-12-21", periodTo: "2026-12-27", dueDate: "2027-01-04", clientEmail: "dana.test@example.com" });
    expect(lines.get(Number(invoice.id))!.map(l => l.amountCents)).toEqual([18000, 12000]);
    expect(invoiceEmails).toEqual([{ to: "dana.test@example.com", number: invoice.number }]);
    expect(await rows("SELECT state FROM payable_invoice_deliveries")).toEqual([{ state: "sent" }]);
    expect(await rows("SELECT state, invoiceId FROM invoice_schedule_runs")).toEqual([{ state: "sent", invoiceId: invoice.id }]);
    expect(await rows("SELECT active, everyDays, sentCount FROM invoice_reminders WHERE invoiceId = ?", [invoice.id])).toEqual([{ active: 1, everyDays: 3, sentCount: 0 }]);
    // The board post: the PDF (the chat's file card) and the link, in the board's main chat as the teammate.
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ place: { channel: "payments", threadParentId: null, teammate: "Maya" }, mediaUrl: JSON.stringify([`/manus-storage/chat-files/${invoice.number}.pdf`]),
      metadata: { invoiceMade: { invoiceId: invoice.id } }, dedupKey: `invoice-made:${invoice.id}` });
    expect(posts[0].body).toBe([
      `Invoice ${invoice.number} for Dana Test: $300.00 for Dec 21 – Dec 27 (2 cleanings), due Jan 4.`,
      "I emailed it to dana.test@example.com.",
      "Once it's past due I'll email a reminder every 3 days until it's paid.",
      `Invoice link: https://example.test/invoice/${invoice.id}`,
    ].join("\n"));

    // The job runs again (restart, second server): the same week is never billed or emailed twice.
    await runInvoiceMorning(deps);
    clock = MONDAY + 2 * DAY;
    await runInvoiceMorning(deps);
    expect([issued.length, invoiceEmails.length, posts.length]).toEqual([1, 1, 1]);
    expect(await rows("SELECT COUNT(*) AS n FROM payable_invoices")).toEqual([{ n: 1 }]);
  });

  it("reminders: none before the due date, then every 3 days after it until paid; paid stops them and nothing more is sent", async () => {
    const draft = await draftWeekly();
    if (!draft.ok) throw new Error(draft.reason);
    await confirmSetup(deps, draft.id, "Owner");
    clock = MONDAY;
    await runInvoiceMorning(deps);
    const [{ id }] = await rows("SELECT id FROM payable_invoices");
    // Due Jan 4: no reminder on or before it.
    for (const day of ["2026-12-30", "2027-01-04"]) { clock = at(`${day}T13:07:00Z`); await sendDueReminders(deps); }
    expect(plainEmails).toHaveLength(0);
    clock = at("2027-01-05T13:07:00Z");
    expect(await sendDueReminders(deps)).toEqual({ sent: 1, stopped: 0, unsure: 0 });
    expect(plainEmails[0]).toEqual({ to: "dana.test@example.com", subject: expect.stringMatching(/^Reminder: invoice MIB-TEST-1 from Maids in Black$/),
      bodyHtml: `<p>Hi Dana, a friendly reminder that invoice MIB-TEST-1 for Dec 21 – Dec 27 ($300.00) is still open. You can view and pay it here: <a href="https://example.test/invoice/${id}">https://example.test/invoice/${id}</a>. If you've already paid, thank you, and please ignore this note.</p>\n<p>Maids in Black</p>` });
    // Same day again, and 1-2 days later: nothing.
    await sendDueReminders(deps);
    for (const day of ["2027-01-06", "2027-01-07"]) { clock = at(`${day}T13:07:00Z`); await sendDueReminders(deps); }
    expect(plainEmails).toHaveLength(1);
    clock = at("2027-01-08T13:07:00Z");
    await sendDueReminders(deps);
    expect(plainEmails).toHaveLength(2);
    expect(await rows("SELECT sentCount, active FROM invoice_reminders")).toEqual([{ sentCount: 2, active: 1 }]);
    // Paid (for example by card on the pay page): the next check stops the reminders; nothing more goes out.
    await markPaid(id);
    clock = at("2027-01-11T13:07:00Z");
    expect(await sendDueReminders(deps)).toEqual({ sent: 0, stopped: 1, unsure: 0 });
    clock = at("2027-01-20T13:07:00Z");
    await sendDueReminders(deps);
    expect(plainEmails).toHaveLength(2);
    expect(await rows("SELECT active, stoppedReason FROM invoice_reminders")).toEqual([{ active: 0, stoppedReason: "paid" }]);
  });

  it("part paid: the reminder asks for what's still owed", async () => {
    const draft = await draftWeekly();
    if (!draft.ok) throw new Error(draft.reason);
    await confirmSetup(deps, draft.id, "Owner");
    clock = MONDAY;
    await runInvoiceMorning(deps);
    const [{ id }] = await rows("SELECT id FROM payable_invoices");
    paid.set(id, 18000);
    await pool.query("UPDATE payable_invoices SET status = 'partially_paid' WHERE id = ?", [id]);
    clock = at("2027-01-05T13:07:00Z");
    await sendDueReminders(deps);
    expect(plainEmails[0].bodyHtml).toContain("($120.00) is still open");
  });

  it("a week with no cleanings sends nothing and leaves a note on the board, once", async () => {
    cleanings = [];
    const draft = await draftWeekly();
    if (!draft.ok) throw new Error(draft.reason);
    await confirmSetup(deps, draft.id, "Owner");
    clock = MONDAY;
    expect(await runInvoiceMorning(deps)).toMatchObject({ invoices: 0, noCleanings: 1 });
    await runInvoiceMorning(deps);
    expect([issued.length, invoiceEmails.length]).toEqual([0, 0]);
    expect(posts.map(p => p.body)).toEqual(["No invoice for Dana Test for Dec 21 – Dec 27: there were no unpaid cleanings to bill."]);
    expect(await rows("SELECT state FROM invoice_schedule_runs")).toEqual([{ state: "no_cleanings" }]);
  });

  it("an email that isn't confirmed is not resent by the next run; the post says to check the mailbox", async () => {
    const draft = await draftWeekly();
    if (!draft.ok) throw new Error(draft.reason);
    await confirmSetup(deps, draft.id, "Owner");
    failInvoiceEmail = true;
    clock = MONDAY;
    expect(await runInvoiceMorning(deps)).toMatchObject({ invoices: 1, unsure: 1 });
    failInvoiceEmail = false;
    await runInvoiceMorning(deps);
    expect(invoiceEmails).toHaveLength(0);
    expect(await rows("SELECT state FROM invoice_schedule_runs")).toEqual([{ state: "send_unsure" }]);
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toContain("The email to dana.test@example.com wasn't confirmed, so check the sent mailbox before sending it again.");
  });

  it("a run that stopped half-way is picked up after 30 minutes without a second invoice or email", async () => {
    const draft = await draftWeekly();
    if (!draft.ok) throw new Error(draft.reason);
    await confirmSetup(deps, draft.id, "Owner");
    clock = MONDAY;
    await pool.query("INSERT INTO invoice_schedule_runs (scheduleId, periodFrom, periodTo, state, createdAtMs, updatedAtMs) VALUES (?, '2026-12-21', '2026-12-27', 'working', ?, ?)", [draft.id, clock, clock]);
    await runInvoiceMorning(deps);
    expect(issued.length).toBe(0);
    clock = MONDAY + 31 * 60_000;
    await runInvoiceMorning(deps);
    await runInvoiceMorning(deps);
    expect([issued.length, invoiceEmails.length, posts.length]).toEqual([1, 1, 1]);
  });

  it("Pause skips the weeks it is paused; Resume picks up the current week; Stop ends it", async () => {
    const draft = await draftWeekly();
    if (!draft.ok) throw new Error(draft.reason);
    await confirmSetup(deps, draft.id, "Owner");
    expect(await pauseSetup(deps, draft.id)).toEqual({ ok: true });
    clock = MONDAY;
    await runInvoiceMorning(deps);
    expect(issued.length).toBe(0);
    expect(await resumeSetup(deps, draft.id)).toEqual({ ok: true });
    clock = MONDAY + DAY;
    await runInvoiceMorning(deps);
    expect(issued.length).toBe(1);
    expect(await stopSetup(deps, draft.id)).toEqual({ ok: true });
    expect(await resumeSetup(deps, draft.id)).toMatchObject({ ok: false });
    clock = MONDAY + 7 * DAY;
    await runInvoiceMorning(deps);
    expect(issued.length).toBe(1);
  });

  it("one invoice now: the draft makes the real invoice (PDF and link to check, not emailed); Confirm emails that same invoice; the set-up is done", async () => {
    const draft = await draftInvoiceSetup(deps, { kind: "once", name: "Dana Test", phone: "", email: "dana.test@example.com", from: "2026-12-01", to: "2026-12-24", place, requestedBy: "Owner" });
    expect(draft).toMatchObject({ ok: true, preview: { totalCents: 62000 }, invoice: { invoice: { number: "MIB-TEST-1" }, url: expect.stringContaining("/invoice/") } });
    if (!draft.ok) return;
    // Made, not emailed, nothing posted yet; the card shows its number and link.
    expect([issued.length, invoiceEmails.length, posts.length]).toEqual([1, 0, 0]);
    const view = await setupView(deps, draft.id, true);
    expect(view!.draftInvoice).toEqual({ id: expect.any(Number), number: "MIB-TEST-1", url: expect.stringContaining("/invoice/") });
    expect(await rows("SELECT state FROM invoice_schedule_runs WHERE scheduleId = ?", [draft.id])).toEqual([{ state: "draft" }]);
    // Confirmed the next day: the same invoice (same number and due date) is emailed, not a new one.
    clock += DAY;
    expect(await confirmSetup(deps, draft.id, "Owner")).toEqual({ ok: true });
    expect((await readSchedule(pool as any, draft.id))!.status).toBe("done");
    const invoices = await rows("SELECT * FROM payable_invoices");
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ periodFrom: "2026-12-01", periodTo: "2026-12-24", dueDate: "2027-01-01" });
    expect(invoiceEmails).toEqual([{ to: "dana.test@example.com", number: "MIB-TEST-1" }]);
    expect(posts[0].place).toEqual({ channel: "payments", threadParentId: 77, teammate: "Maya" });
    expect(await rows("SELECT state, invoiceId FROM invoice_schedule_runs WHERE scheduleId = ?", [draft.id])).toEqual([{ state: "sent", invoiceId: invoices[0].id }]);
    // A second click does nothing.
    expect(await confirmSetup(deps, draft.id, "Owner")).toMatchObject({ ok: false });
    expect(invoiceEmails).toHaveLength(1);
    // Nothing to bill: refused at the draft, no row saved.
    const none = await draftInvoiceSetup(deps, { kind: "once", name: "Dana Test", phone: "", email: "dana.test@example.com", from: "2026-11-01", to: "2026-11-30", place, requestedBy: "Owner" });
    expect(none).toMatchObject({ ok: false, reason: expect.stringContaining("nothing to invoice") });
  });

  it("one invoice now: Cancel emails nothing (the made invoice stays unsent); no payments set up makes nothing", async () => {
    const draft = await draftInvoiceSetup(deps, { kind: "once", name: "Dana Test", phone: "", email: "dana.test@example.com", from: "2026-12-01", to: "2026-12-24", place, requestedBy: "Owner" });
    if (!draft.ok) throw new Error(draft.reason);
    expect(await cancelSetup(deps, draft.id)).toEqual({ ok: true });
    expect(await confirmSetup(deps, draft.id, "Owner")).toMatchObject({ ok: false });
    expect([issued.length, invoiceEmails.length, posts.length]).toEqual([1, 0, 0]);
    // Those cleanings are on the unsent invoice now, so the same dates can't be drafted again.
    const again = await draftInvoiceSetup(deps, { kind: "once", name: "Dana Test", phone: "", email: "dana.test@example.com", from: "2026-12-01", to: "2026-12-24", place, requestedBy: "Owner" });
    expect(again).toMatchObject({ ok: false, reason: expect.stringContaining("Already invoiced") });
    paymentsReady = false;
    const refused = await draftInvoiceSetup(deps, { kind: "once", name: "Dana Test", phone: "", email: "dana.test@example.com", from: "2026-12-29", to: "2026-12-29", place, requestedBy: "Owner" });
    expect(refused).toMatchObject({ ok: false, reason: expect.stringContaining("Nothing was sent") });
    expect(issued.length).toBe(1);
    expect(await rows("SELECT status FROM invoice_schedules ORDER BY id")).toEqual([{ status: "cancelled" }, { status: "cancelled" }]);
  });

  it("refuses without an email, and makes nothing when payments aren't set up", async () => {
    expect(await draftWeekly({ email: "" })).toMatchObject({ ok: false });
    const draft = await draftWeekly();
    if (!draft.ok) throw new Error(draft.reason);
    paymentsReady = false;
    expect(await confirmSetup(deps, draft.id, "Owner")).toMatchObject({ ok: false });
    expect((await readSchedule(pool as any, draft.id))!.status).toBe("draft");
    expect(await cancelSetup(deps, draft.id)).toEqual({ ok: true });
    expect(await confirmSetup(deps, draft.id, "Owner")).toMatchObject({ ok: false });
  });

  it("reminders on one existing invoice from a person: on, then off; not on a paid invoice", async () => {
    const draft = await draftWeekly({ remind: false });
    if (!draft.ok) throw new Error(draft.reason);
    await confirmSetup(deps, draft.id, "Owner");
    const result = await billPeriod(deps, (await readSchedule(pool as any, draft.id))!, "2026-12-14", "2026-12-20", "2026-12-21");
    expect(result.state).toBe("sent");
    expect(await rows("SELECT COUNT(*) AS n FROM invoice_reminders")).toEqual([{ n: 0 }]);
    expect(await setReminders(deps, result.invoiceId!, true, "Owner", "command")).toEqual({ ok: true });
    clock = at("2026-12-29T13:07:00Z");
    await sendDueReminders(deps);
    expect(plainEmails).toHaveLength(1);
    expect(await setReminders(deps, result.invoiceId!, false, "Owner", "command")).toEqual({ ok: true });
    clock = at("2027-01-05T13:07:00Z");
    await sendDueReminders(deps);
    expect(plainEmails).toHaveLength(1);
    await markPaid(result.invoiceId!);
    expect(await setReminders(deps, result.invoiceId!, true, "Owner", "command")).toMatchObject({ ok: false });
  });

  it("one person's view: each invoice with status, when it was emailed and its reminders, plus their weekly set-up", async () => {
    const draft = await draftWeekly();
    if (!draft.ok) throw new Error(draft.reason);
    await confirmSetup(deps, draft.id, "Owner");
    clock = MONDAY;
    await runInvoiceMorning(deps);
    clock = at("2027-01-05T13:07:00Z");
    await sendDueReminders(deps);
    const view = await personView(deps, "Dana", searchExisting);
    expect(view.invoices).toHaveLength(1);
    expect(view.invoices[0]).toMatchObject({ number: "MIB-TEST-1", amountCents: 30000, balanceCents: 30000, status: "open", emailedAtMs: expect.any(Number),
      reminders: { on: true, sentCount: 1, lastSentAtMs: clock, stoppedReason: null } });
    expect(view.setups.map(s => ({ id: s.id, status: s.status, runs: s.runs.map(r => [r.state, r.invoiceNumber]) }))).toEqual([{ id: draft.id, status: "active", runs: [["sent", "MIB-TEST-1"]] }]);
    // Blank: every running set-up; another name: nothing.
    expect((await personView(deps, "", searchExisting)).setups.map(s => s.id)).toEqual([draft.id]);
    expect(await personView(deps, "Nobody Here", searchExisting)).toMatchObject({ invoices: [], setups: [] });
  });
});
