/**
 * How a per-appointment card payment (owner-approved 2026-12-02) is recognised in payment_authorizations.notes. No imports:
 * the invoice code and the cancellation notice read it without loading the payment code.
 */
export const VISIT_PAYMENT_KIND = "native_visit";
/** Every per-appointment record's notes start with this (any booking). */
export const VISIT_PAYMENT_NOTES_LIKE = `{"kind":"${VISIT_PAYMENT_KIND}",%`;
/** The notes of one booking's per-appointment records start with this. */
export const visitNotesPrefix = (bookingId: number) => `{"kind":"${VISIT_PAYMENT_KIND}","bookingId":${bookingId},`;
export const visitNotes = (bookingId: number, jobId: number, extra: Record<string, unknown>) =>
  `${visitNotesPrefix(bookingId)}"jobId":${jobId}${Object.keys(extra).length ? `,${JSON.stringify(extra).slice(1)}` : "}"}`;
/** replacesPaymentId: a charge made because the appointment's price rose above its hold; it replaces that hold (owner, 2026-12-11). */
export function parseVisitNotes(notes: string | null | undefined): { bookingId: number; jobId: number; visitDate?: string; idempotencyKey?: string; replacesPaymentId?: number } | null {
  if (!notes?.startsWith(`{"kind":"${VISIT_PAYMENT_KIND}"`)) return null;
  try {
    const value = JSON.parse(notes) as { kind?: unknown; bookingId?: unknown; jobId?: unknown; visitDate?: unknown; idempotencyKey?: unknown; replacesPaymentId?: unknown };
    if (value.kind !== VISIT_PAYMENT_KIND || !Number.isInteger(value.bookingId) || !Number.isInteger(value.jobId)) return null;
    return { bookingId: value.bookingId as number, jobId: value.jobId as number, visitDate: typeof value.visitDate === "string" ? value.visitDate : undefined,
      idempotencyKey: typeof value.idempotencyKey === "string" ? value.idempotencyKey : undefined,
      ...(Number.isInteger(value.replacesPaymentId) ? { replacesPaymentId: value.replacesPaymentId as number } : {}) };
  } catch { return null; }
}

/** Stripe error text shown to staff, without Stripe references (pi_…, cus_…, pm_… and similar). */
export const withoutStripeIds = (text: string) => text.replace(/\b(?:pi|pm|cus|seti|ch|card|src|py|re|in|acct)_[A-Za-z0-9]+/g, "[Stripe reference]");
