// Declined pre-authorization follow-up (owner-approved 2026-12-16): offline checks (no database, no network).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dedupKeyOf, recoveryCardText, targetOf } from "./paymentRecovery";
import { isLaunch27ChangeTask, isPaymentRecoveryTask, PAYMENT_RECOVERY_TASK_SOURCE_PREFIX } from "../shared/claudeCustomerTasks";
import { exclusionReason, kindOf } from "./aiImprovementReview";
import { visitNotes } from "./visitPaymentNotes";
import { openStaffTasksFromRows } from "./instinct/smsCustomerRecords";

const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("Payment declined card: target and wording", () => {
  it("one card per appointment, or per Payments page hold (customer + label)", () => {
    expect(targetOf({ notes: visitNotes(12, 34, { visitDate: "2026-12-18" }), customerPhone: "+13025550000", jobLabel: "Visit B-1", cleanerJobId: null }))
      .toEqual({ kind: "visit", bookingId: 12, jobId: 34 });
    expect(dedupKeyOf({ kind: "visit", bookingId: 12, jobId: 34 })).toBe("payrec:visit:34");
    const page = targetOf({ notes: "free text", customerPhone: "+13025550000", jobLabel: " Deep clean ", cleanerJobId: null });
    expect(page).toEqual({ kind: "payments_page", customerPhone: "+13025550000", jobLabel: "Deep clean", cleanerJobId: null });
    expect(dedupKeyOf(page)).toBe("payrec:pay:+13025550000:Deep clean");
    expect(dedupKeyOf({ kind: "payments_page", customerPhone: "+1", jobLabel: null, cleanerJobId: 77 })).toBe("payrec:job:77");
  });

  it("says who, how much, what, which card and why", () => {
    expect(recoveryCardText({ customerName: "Dana (fictional)", amountCents: 26_900, visitDate: "2026-12-18", target: { kind: "visit", bookingId: 1, jobId: 2 },
      declinedCard: { paymentMethodId: "pm_x", brand: "visa", last4: "4242" }, failure: "Your card was declined." }))
      .toBe("Dana (fictional)'s pre-authorization of $269.00 for the cleaning on Fri, Dec 18 was declined (Visa ••4242: Your card was declined.).");
    expect(recoveryCardText({ customerName: "", amountCents: 5_000, visitDate: null, target: { kind: "payments_page", customerPhone: "+1", jobLabel: null, cleanerJobId: null },
      declinedCard: { paymentMethodId: "pm_x", brand: null, last4: null }, failure: "Insufficient funds." }))
      .toBe("A customer's pre-authorization of $50.00 for a Payments page hold was declined (the saved card: Insufficient funds.).");
  });
});

describe("Payment declined tasks are staff work, not AI work", () => {
  const task = { sourceMessageId: `${PAYMENT_RECOVERY_TASK_SOURCE_PREFIX}123`, title: "Payment declined: Dana", status: "unclaimed", items: [{ title: "x", completedAt: null }] };
  it("recognised by their own source prefix, separate from Launch27 change tasks", () => {
    expect(isPaymentRecoveryTask(task)).toBe(true);
    expect(isLaunch27ChangeTask(task)).toBe(false);
    expect(isPaymentRecoveryTask({ sourceMessageId: "launch27-change:1" })).toBe(false);
  });
  it("left out of the AI Improvement Review, the AI handling audit and Instinct's customer record", () => {
    expect(kindOf("anything", task)).toBe("payment_recovery");
    expect(exclusionReason("payment_recovery", task, [])).toBe("Declined payment alert");
    expect(openStaffTasksFromRows([{ metadata: JSON.stringify({ task }) }])).toEqual([]);
    expect(src("server/aiHandlingAudit.ts")).toContain("if (isPaymentRecoveryTask((decode(row.taskMeta) as any)?.task)) continue;");
  });
});

describe("Hooks and the card reuse the existing actions", () => {
  it("both pre-authorization paths report their answer; the answer itself is unchanged", () => {
    const router = src("server/visitPaymentRouter.ts");
    expect(router).toContain("followUp(await preauthorizeVisit(await dbRequired(), stripe(), input, actorOf(ctx as never)), ctx as never)");
    expect(router).toContain("followUp(await recheckVisitPayment(await dbRequired(), stripe(), input), ctx as never)");
    expect(router).toContain("} catch { /* the pre-authorization's answer stands */ }");
    const stripeRouter = src("server/stripeRouter.ts");
    expect(stripeRouter.match(/await notePaymentsPageOutcome\(db, /g)).toHaveLength(2);
    expect(stripeRouter).toContain("} catch { /* the hold's answer stands */ }");
    const service = src("server/paymentRecovery.ts");
    // The module never calls Stripe, never sends a text.
    expect(service).not.toMatch(/paymentIntents|sendSms|openphone|getStripe/);
  });
  it("Command Chat renders the card; Retry uses the existing Pre-authorize / Place hold after a confirm; the card link uses the existing actions", () => {
    expect(src("client/src/components/CommandChat.tsx")).toContain('if (msg.quickAction === "payment_recovery") {\n                  return <PaymentRecoveryCard key={msg.id} msg={msg} onDismiss={() => dismissSystemCard(msg.id)} />;');
    const card = src("client/src/components/PaymentRecoveryCard.tsx");
    expect(card).toContain("trpc.bookingPaymentAdmin.visits.preauthorize.useMutation");
    expect(card).toContain("trpc.stripe.createPreauth.useMutation");
    expect(card).toContain("trpc.stripe.generateCardAuthToken.useMutation");
    expect(card).toContain("<BookingPaymentLinkActions bookingId={meta.target.bookingId} />");
    expect(card.indexOf("window.confirm(")).toBeLessThan(card.indexOf("visitRetry.mutateAsync("));
    expect(card).not.toMatch(/capturePayment|visits\.charge|\.send\.useMutation/);
  });
});

describe("Payment declined card: staging feedback fixes (2026-12-16)", () => {
  it("the task no longer needs a text conversation (linked to one when there is one)", () => {
    const store = src("server/paymentRecovery.ts");
    const create = store.slice(store.indexOf("async function createRecoveryTask"), store.indexOf("async function completeRecoveryTask"));
    expect(create).not.toContain("if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return null;");
    expect(create).toContain("const sessionId = Number.isSafeInteger(foundSession) && foundSession > 0 ? foundSession : null;");
    expect(src("shared/claudeCustomerTasks.ts")).toContain("customerNoConversationTaskSchema = customerSmsTaskSchema.extend({ sessionId: z.null() }).strict()");
  });

  it("every way a customer saves a new card updates the card at once (never blocking the save)", () => {
    expect(src("server/bookingPaymentLink.ts")).toContain(
      `try { await (await import("./paymentRecovery")).notePaymentRecoveryCardSaved(db, { bookingId: before.booking.id, customerPhone: before.booking.customerPhone }, now); } catch { /* the card is saved */ }`);
    expect(src("server/stripeRouter.ts")).toContain(
      `if (customerRow) try { await (await import("./paymentRecovery")).notePaymentRecoveryCardSaved(db, { customerPhone: tokenRow.customerPhone }, now); } catch { /* the card is saved */ }`);
    expect(src("server/customerPortalRouter.ts")).toContain(
      `try { await (await import("./paymentRecovery")).notePaymentRecoveryCardSaved(db, { customerPhone: account.customerPhone }); } catch { /* the card is saved */ }`);
  });

  it("the main Command Chat page (/admin/command-chat) shows the full card, not just its text line", () => {
    const page = src("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain('import { CompactPaymentRecoveryCard } from "@/components/PaymentRecoveryCard";');
    const live = page.slice(page.indexOf("function LiveMessage("), page.indexOf("function LivePaymentRecoveryCard("));
    const card = live.indexOf('if (message.quickAction === "payment_recovery") return');
    expect(card).toBeGreaterThan(0);
    // Before the plain system-notice line that showed only the text.
    expect(card).toBeLessThan(live.indexOf("if (system) return"));
    expect(page).toContain("<CompactPaymentRecoveryCard msg={message} time={formatTime(message.ts)} onDismiss={() => dismiss.mutate({ messageId: message.id })} />");
  });

  it("on that page the card uses the page's own alert-card style; same actions, the card link opens only on request", () => {
    const card = src("client/src/components/PaymentRecoveryCard.tsx");
    const compact = card.slice(card.indexOf("export function CompactPaymentRecoveryCard("));
    expect(compact).toContain("const card = usePaymentRecoveryCard(msg);");
    expect(compact).toContain('className={`ccc-live-system-card ccc-live-payrec ${done ? "is-closed" : ready ? "is-ready" : "is-urgent"}`}');
    expect(compact).toContain("onClick={() => void retry()}");
    expect(compact).toContain("{!done && linkOpen && target.kind === \"visit\" && <div className=\"ccc-live-payrec-link\"><BookingPaymentLinkActions bookingId={target.bookingId} /></div>}");
    // No light Tailwind boxes on the dark page.
    expect(compact).not.toMatch(/bg-(red|emerald|slate)-50|bg-white/);
    // The classic card still uses the same shared logic.
    expect(card.slice(card.indexOf("export default function PaymentRecoveryCard("), card.indexOf("export function CompactPaymentRecoveryCard("))).toContain("const card = usePaymentRecoveryCard(msg);");
    expect(src("client/src/pages/command-chat-exact-live.css")).toContain(".ccc-live .ccc-live-system-card.is-ready{");
  });

  it("the card shows the newer of its saved copy and its last check", async () => {
    const { newerPaymentRecoveryMeta } = await import("../client/src/components/PaymentRecoveryCard");
    const base: any = { target: { kind: "visit", bookingId: 1, jobId: 2 }, customerName: "A", customerPhone: "+13025550000", amountCents: 100, declinedCard: { paymentMethodId: "pm_a", brand: null, last4: null },
      failure: "declined", failedAt: 1, declines: 1, newCard: null, publicBookingNumber: null, visitDate: null, notes: null };
    const ready = { ...base, newCard: { paymentMethodId: "pm_b", brand: "visa", last4: "1111", seenAt: 5 } };
    const declinedAgain = { ...base, declines: 2 };
    const closed = { ...ready, resolution: { outcome: "authorized", by: "x", at: 9 } };
    expect(newerPaymentRecoveryMeta(ready, base)).toBe(ready);
    expect(newerPaymentRecoveryMeta(base, ready)).toBe(ready);
    expect(newerPaymentRecoveryMeta(ready, declinedAgain)).toBe(declinedAgain);
    expect(newerPaymentRecoveryMeta(closed, ready)).toBe(closed);
    expect(newerPaymentRecoveryMeta(null, base)).toBe(base);
  });
});
