// Payments check rules (owner-approved 2026-12-20), offline: the report built from invented facts. No database, no Stripe.
import { describe, expect, it } from "vitest";
import { buildPaymentsReport, cardExpiresBefore, UNCHARGED_LIST_LIMIT, type PaymentRecord, type VisitFacts } from "./maya/paymentsCheck";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const HOUR = 60 * 60 * 1000;
let nextId = 1;
const pay = (status: string, extra: Partial<PaymentRecord> = {}): PaymentRecord => ({ id: nextId++, jobId: null, status, amountCents: 18000, error: null, at: NOW - HOUR,
  capturedAt: status === "captured" ? NOW - HOUR : null, phone: "(202) 555-0100", customer: "Invented", fromPaymentsPage: false, ...extra });
const visit = (jobId: number, date: string, extra: Partial<VisitFacts> = {}): VisitFacts => ({ jobId, bookingId: jobId, bookingNumber: `MIB-${jobId}`, customer: `Customer ${jobId}`,
  phone: `(202) 555-${String(1000 + jobId)}`, date, time: "09:00", priceCents: 18000, active: true, completed: false, paymentMethod: "card", launch27Billed: false,
  coveredBy: null, collectedOtherCents: 0, payments: [], card: { brand: "visa", last4: "4242", expMonth: 4, expYear: 2028 }, bookingDecline: null, ...extra });
const report = (visits: VisitFacts[], recentCharges: PaymentRecord[] = [], checks?: any[]) => buildPaymentsReport({ today: "2026-12-20", nowMs: NOW, visits, recentCharges, checks }) as any;

describe("payments check rules", () => {
  it("uncharged: exactly 3 on a day are listed; 4 means the whole day wasn't charged, and all 4 are still listed", () => {
    expect(UNCHARGED_LIST_LIMIT).toBe(3);
    const three = [1, 2, 3].map((id) => visit(id, "2026-12-19", { completed: true }));
    expect(report(three, [], ["uncharged"]).uncharged.days[0]).toMatchObject({ date: "2026-12-19", notCharged: 3, list: [{ customer: "Customer 1" }, { customer: "Customer 2" }, { customer: "Customer 3" }] });
    const four = [1, 2, 3, 4].map((id) => visit(id, "2026-12-18", { completed: true }));
    const day = report(four, [], ["uncharged"]).uncharged.days[1];
    expect(day).toMatchObject({ date: "2026-12-18", notCharged: 4, notChargedTotal: "$720.00", wholeDayNotCharged: true });
    // Owner, 2026-12-27: "Remove the caps that hide data": the whole-day rule stays, and every cleaning is listed.
    expect(day.list.map((item: any) => item.customer)).toEqual(["Customer 1", "Customer 2", "Customer 3", "Customer 4"]);
    const sixty = Array.from({ length: 60 }, (_, i) => visit(i + 1, "2026-12-19", { completed: true }));
    expect(report(sixty, [], ["uncharged"]).uncharged.days[0]).toMatchObject({ notCharged: 60, wholeDayNotCharged: true });
    expect(report(sixty, [], ["uncharged"]).uncharged.days[0].list).toHaveLength(60);
  });

  it("uncharged skips Launch27-billed, invoice and marked-paid cleanings, and counts the Launch27 ones", () => {
    const visits = [visit(1, "2026-12-19", { completed: true, launch27Billed: true }), visit(2, "2026-12-19", { completed: true, paymentMethod: "invoice" }),
      visit(3, "2026-12-19", { completed: true, coveredBy: "marked_paid" }), visit(4, "2026-12-19", { completed: true, payments: [pay("captured")] }),
      visit(5, "2026-12-19", { completed: true, coveredBy: "booking_hold" })];
    const day = report(visits, [], ["uncharged"]).uncharged.days[0];
    expect(day).toMatchObject({ completed: 5, notCharged: 1, skipped: { billedThroughLaunch27: 1 }, list: [{ customer: "Customer 5" }] });
  });

  it("card holds: released, unfinished and declined holds are problems; a charge counts as in place", () => {
    const visits = [visit(1, "2026-12-20", { payments: [pay("cancelled")] }), visit(2, "2026-12-20", { payments: [pay("pending_card")] }),
      visit(3, "2026-12-20", { payments: [pay("authorized"), pay("failed")] }), visit(4, "2026-12-20", { payments: [pay("captured")] }),
      visit(5, "2026-12-20", { active: false })];
    const holds = report(visits, [], ["card_holds"]).card_holds;
    expect(holds).toMatchObject({ appointmentsNeedingAHold: 4, holdOrChargeInPlace: 2 });
    expect(holds.problems.map((item: any) => item.problem)).toEqual(["hold was released and not placed again", "hold not finished (the bank may want the customer to confirm)"]);
  });

  it("declined: only today and tomorrow; a declined first payment from the booking shows too; a later success clears it", () => {
    const visits = [visit(1, "2026-12-21", { payments: [pay("failed", { at: NOW - 3 * 24 * HOUR - HOUR, error: "Card expired." })] }),
      visit(2, "2026-12-22", { payments: [pay("failed")] }),
      visit(3, "2026-12-20", { bookingDecline: { message: "Do not honor.", at: NOW - 24 * HOUR } }),
      visit(4, "2026-12-20", { payments: [pay("authorized"), pay("failed")] })];
    expect(report(visits, [], ["declined"]).declined.items).toEqual([
      expect.objectContaining({ customer: "Customer 3", daysOutstanding: 1, reason: "Do not honor.", amount: "$180.00" }),
      expect.objectContaining({ customer: "Customer 1", daysOutstanding: 3, reason: "Card expired." }),
    ]);
  });

  it("a card works through the end of its expiry month; unknown expiry counts as expired", () => {
    expect(cardExpiresBefore({ brand: null, last4: "1", expMonth: 12, expYear: 2026 }, "2026-12-21")).toBe(false);
    expect(cardExpiresBefore({ brand: null, last4: "1", expMonth: 11, expYear: 2026 }, "2026-12-21")).toBe(true);
    expect(cardExpiresBefore({ brand: null, last4: "1", expMonth: 1, expYear: 2027 }, "2026-12-21")).toBe(false);
    expect(cardExpiresBefore({ brand: null, last4: "1", expMonth: null, expYear: null }, "2026-12-21")).toBe(true);
  });

  it("discrepancies: same phone and amount within 24 hours is flagged; 25 hours apart or older than 3 days is not", () => {
    const charges = [pay("captured", { capturedAt: NOW - 50 * HOUR, phone: "202-555-0177" }), pay("captured", { capturedAt: NOW - 30 * HOUR, phone: "(202) 555-0177" }),
      pay("captured", { capturedAt: NOW - 5 * HOUR, phone: "(202) 555-0188" }), pay("captured", { capturedAt: NOW - 30 * HOUR, phone: "(202) 555-0188" }),
      pay("captured", { capturedAt: NOW - 4 * 24 * HOUR, phone: "(202) 555-0199" }), pay("captured", { capturedAt: NOW - 4 * 24 * HOUR + HOUR, phone: "(202) 555-0199" })];
    const result = report([], charges, ["discrepancies"]).discrepancies;
    expect(result.chargesChecked).toBe(4);
    expect(result.items).toEqual([expect.objectContaining({ kind: "possible duplicate charge", phone: "202-555-0177", amount: "$180.00" })]);
  });
});
