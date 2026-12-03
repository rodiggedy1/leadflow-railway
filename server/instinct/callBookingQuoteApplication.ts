import { sql } from "drizzle-orm";
import { ENV } from "../_core/env";
import { getDb } from "../db";
import { getAssistantId } from "../vapiService";
import { sendSms, type SendSmsParams, type SendSmsResult } from "../openphone";
import { normalizePhone } from "../utils/phone";
import { broadcastOpsUpdate } from "../sseBroadcast";
import { callBookingQuoteSendInputSchema, previewCallBookingQuote, spokenBookedFor, upcomingCallDays } from "./callBookingQuote";
import { createCallBookingQuoteStore, type CallBookingQuoteReceipt } from "./callBookingQuoteStore";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { buildCallBookingQuoteSms, renderSmsBookingReservedSummary } from "./bookingQuotePresentation";
export { buildCallBookingQuoteSms } from "./bookingQuotePresentation";

const object = (value: unknown): Record<string, any> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : null;
const internalPhones = new Set(["+12028885362", "+19347898077"]);
export const CALL_QUOTE_BOOKING_ORIGIN = "https://quote.maidinblack.com";

type Store = ReturnType<typeof createCallBookingQuoteStore>;
export interface CallBookingQuoteDependencies {
  assistantId: string;
  readCall: (callId: string) => Promise<unknown>;
  isFieldManagementCall: (callId: string) => Promise<boolean>;
  store: Store;
  send: (input: SendSmsParams) => Promise<SendSmsResult>;
  senderNumberId: string;
  publicOrigin: string;
  nowMs: () => number;
  onLinkCreated: () => void;
  /** New bookings by phone (owner-approved 2026-12-03): true when LeadFlow books the quote during the call (both switches on,
   * AI not paused for this number). Missing or false: the quote link, exactly as before. */
  bookNewCleaning?: (phone: string) => Promise<boolean>;
  /** After the booking is saved: the same steps as for texts (schedule, office alerts, screens). Never throws. */
  afterBooking?: (booking: import("./smsQuoteBooking").SmsQuoteBooking) => void;
}
/** Owner-approved wording (2026-12-03); the charge promise is the SMS booking text's ("no charge today"). */
export const CALL_BOOKED_LINE = "You're all booked! You'll get a text in a minute with a link to add your card, Apple Pay or Google Pay to secure it, no charge today.";
/** The booking stands but its text was not verified as sent; staff get a note on the booking to send the card link. */
export const CALL_BOOKED_TEXT_PENDING_LINE = "You're all booked! Our office will text you a link to add your card, Apple Pay or Google Pay to secure it, no charge today.";
/** The booking text: the SMS "You're booked" text, word for word, with the booking's payment link (the same checks). */
export function buildCallBookedSms(input: CreateCustomerBookingLinkInput, paymentUrl: string): string {
  if (!/^https:\/\/[^\s]+\/add-payment\/bp1_[A-Za-z0-9_-]{44}$/.test(paymentUrl)) throw new Error("CALL_BOOKED_TEXT_INVALID");
  const text = renderSmsBookingReservedSummary(input, createPublicBookingPriceSnapshot(input.pricing), paymentUrl, "en");
  if (/[{}]/.test(text) || text.split(paymentUrl).length - 1 !== 1 || text.includes("/book/")) throw new Error("CALL_BOOKED_TEXT_INVALID");
  return text;
}
const booked = (receipt: CallBookingQuoteReceipt, sent: boolean, extra: Record<string, unknown> = {}) => ({
  success: sent, bookingConfirmed: true, reservationConfirmed: true, bookingNumber: receipt.booking!.publicBookingNumber,
  firstCleaningTotalCents: receipt.link.firstCleaningTotalCents, ...extra,
  message: (typeof extra.bookedFor === "string" ? `Booked for ${extra.bookedFor}. ` : "") + (sent ? `The cleaning is booked and its confirmation text with the card link was submitted to the SMS provider. Say exactly: "${CALL_BOOKED_LINE}" Do not send anything else.`
    : `The cleaning is booked, but its confirmation text was not verified as sent. Do not say a text is on its way and do not retry. Say exactly: "${CALL_BOOKED_TEXT_PENDING_LINE}"`),
});
const rejected = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ success: false, code, message, bookingConfirmed: false, reservationConfirmed: false, ...extra });
function replay(receipt: CallBookingQuoteReceipt) {
  if (receipt.booking) return booked(receipt, receipt.phase === "sent", { alreadySent: receipt.phase === "sent", deliveryStatus: receipt.phase === "sent" ? "submitted" : receipt.phase });
  if (receipt.phase === "sent") return { success: true, alreadySent: true, deliveryStatus: "submitted", providerMessageId: receipt.providerMessageId,
    firstCleaningTotalCents: receipt.link.firstCleaningTotalCents, bookingConfirmed: false, reservationConfirmed: false, message: "The same quote link was already submitted to the SMS provider. Do not send it again or say delivery was confirmed." };
  return rejected(receipt.phase === "sending" || receipt.phase === "unknown" ? "SMS_OUTCOME_UNCONFIRMED" : "SMS_SEND_FAILED",
    "This quote already has a send attempt. Do not send it again or claim it arrived. Staff can review the recorded outcome.", { deliveryStatus: receipt.phase });
}

/** In-call only. The factories are passive and can run with fully synthetic storage/transport. */
export function createCallBookingQuoteHandler(deps: CallBookingQuoteDependencies) {
  return async (request: { callId: string; toolCallId: string; name: string; args: unknown }): Promise<Record<string, any>> => {
    if (request.name !== "textBookingQuote" && request.name !== "getBookingQuote") return rejected("UNKNOWN_QUOTE_TOOL", "Unknown quote action.");
    if (!request.callId || !request.toolCallId || !deps.assistantId || request.name === "textBookingQuote" && !deps.senderNumberId) return rejected("CALL_QUOTE_CONTEXT_UNAVAILABLE", "The call or SMS sender could not be verified. Do not claim the quote was sent.");
    try {
      const full = object(await deps.readCall(request.callId));
      if (!full || full.id !== request.callId || full.type !== "inboundPhoneCall" || full.assistantId !== deps.assistantId
        || !["in-progress", "ended"].includes(full.status) || await deps.isFieldManagementCall(request.callId)) {
        return rejected("UNVERIFIED_CUSTOMER_CALL", "This is not a verified customer-service phone call. Do not create or send a quote.");
      }
      if (full.status === "in-progress") await deps.store.markAttempt(request.callId);
      if (request.name === "getBookingQuote") return { ...previewCallBookingQuote(request.args), upcomingDays: upcomingCallDays(deps.nowMs()) };
      const parsed = callBookingQuoteSendInputSchema.safeParse(request.args);
      if (!parsed.success) return rejected("INCOMPLETE_QUOTE", "Ask the caller for the missing or invalid quote details before creating or texting a link.", { missing: parsed.error.issues.map(issue => issue.path.join(".")) });
      const { extrasConfirmed: _extras, smsNumberConfirmed: _confirmed, customerNameConfirmed: _name, city: _city, addressConfirmed: _address, ...raw } = parsed.data;
      const phone = normalizePhone(raw.customerPhone);
      if (!phone || internalPhones.has(phone)) return rejected("INVALID_SMS_RECIPIENT", "Confirm the customer's personal SMS number; do not text an internal business number.");
      const input: CreateCustomerBookingLinkInput = { ...raw, customerName: raw.customerName.trim().replace(/\s+/g, " "), customerPhone: phone,
        ...(raw.customerEmail ? { customerEmail: raw.customerEmail.trim().toLowerCase() } : {}),
        ...(raw.address ? { address: raw.address.trim() } : {}),
        pricing: { ...raw.pricing, extras: [...raw.pricing.extras].sort((a, b) => a.id.localeCompare(b.id)) },
        notes: raw.notes.map(note => note.trim()),
      };
      createPublicBookingPriceSnapshot(input.pricing);
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(deps.nowMs()));
      if (input.requestedLocalDate < today) return rejected("PAST_REQUESTED_DATE", "Ask for the requested future cleaning date, not a past service date.");
      const currentTime = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(deps.nowMs()));
      if (input.requestedLocalDate === today && input.requestedLocalTime < currentTime) return rejected("PAST_REQUESTED_TIME", "Ask for a future requested time; this preference is earlier than the current local time.");
      if (full.status === "ended") {
        const existing = await deps.store.get(request.callId, input, deps.senderNumberId);
        return existing ? replay(existing) : rejected("CALL_ENDED", "The call has ended. No new quote link or SMS was created.");
      }
      if (await deps.store.isOptedOut(phone)) return rejected("SMS_OPTED_OUT", "The customer is opted out of SMS. Do not send a text or claim one was sent.");
      // New bookings by phone (owner-approved 2026-12-03): booked with the SMS booking function; if it can't be booked
      // (for example an earlier booking from this call already has a card), the quote link goes out as before.
      let prepared: Awaited<ReturnType<Store["prepare"]>> | null = null;
      if (deps.bookNewCleaning && await deps.bookNewCleaning(phone).catch(() => false)) {
        try { prepared = await deps.store.prepare(request.callId, input, deps.senderNumberId, { book: true, nowMs: deps.nowMs() }); }
        catch (error) { console.warn("[Vapi Quote Link] Not booked; sending the quote link instead:", error instanceof Error ? error.message.slice(0, 120) : "Unknown error"); }
      }
      prepared ??= await deps.store.prepare(request.callId, input, deps.senderNumberId);
      if (prepared.created) deps.onLinkCreated();
      if (prepared.booked) { try { deps.afterBooking?.(prepared.booked); } catch { /* the booking and its text are unaffected */ } }
      if (prepared.receipt.phase !== "prepared") return replay(prepared.receipt);
      const bookedReceipt = prepared.receipt.booking ? prepared.receipt : null;
      // Owner-approved 2026-12-03: the booked day with its day name, so Madison never works one out herself.
      const bookedFor = spokenBookedFor(input.requestedLocalDate, input.requestedLocalTime);
      // Booked but no verified text: staff get a note on the booking to send the card link.
      const bookedNotSent = async (extra: Record<string, unknown>) => {
        await deps.store.noteBookedTextNotSent(bookedReceipt!.booking!.bookingId).catch(() => {});
        return booked(bookedReceipt!, false, { ...extra, bookedFor });
      };
      const message = bookedReceipt ? buildCallBookedSms(input, bookedReceipt.booking!.paymentUrl) : buildCallBookingQuoteSms(input, prepared.receipt.link, deps.publicOrigin);
      // Recheck STOP immediately before reserving the single transport attempt.
      if (await deps.store.isOptedOut(phone)) return bookedReceipt ? bookedNotSent({ code: "SMS_OPTED_OUT" }) : rejected("SMS_OPTED_OUT", "The customer opted out before sending. No SMS was submitted.");
      const claimed = await deps.store.claimSend(prepared.receipt, message);
      if (!claimed) return bookedReceipt ? booked(bookedReceipt, false, { code: "QUOTE_SEND_ALREADY_CLAIMED", bookedFor }) : rejected("QUOTE_SEND_ALREADY_CLAIMED", "The quote text is already being handled. Do not submit another SMS.");
      let result: SendSmsResult;
      try { result = await deps.send({ to: phone, content: message, fromNumberId: claimed.senderNumberId }); }
      catch {
        await deps.store.finish(claimed, "unknown", null, "TRANSPORT_OUTCOME_UNKNOWN");
        return bookedReceipt ? bookedNotSent({ code: "SMS_OUTCOME_UNCONFIRMED" }) : rejected("SMS_OUTCOME_UNCONFIRMED", "The SMS outcome is unconfirmed. Do not claim it was sent or automatically retry it.");
      }
      const accepted = result.success && typeof result.messageId === "string" && result.messageId.length > 0;
      const phase = accepted ? "sent" : result.success ? "unknown" : "failed";
      const code = accepted ? null : result.success ? "MISSING_PROVIDER_MESSAGE_ID" : "SMS_SEND_FAILED";
      const finished = await deps.store.finish(claimed, phase, accepted ? result.messageId! : null, code);
      if (!accepted) return bookedReceipt ? bookedNotSent({ code, deliveryStatus: finished.phase }) : rejected(code!, "The booking-link text was not verified as submitted. Do not tell the customer it was sent.", { deliveryStatus: finished.phase });
      if (bookedReceipt) return booked(finished, true, { alreadySent: false, providerMessageId: finished.providerMessageId, deliveryStatus: "submitted", bookedFor });
      return { success: true, alreadySent: false, providerMessageId: finished.providerMessageId, deliveryStatus: "submitted",
        firstCleaningTotalCents: finished.link.firstCleaningTotalCents, bookingConfirmed: false, reservationConfirmed: false,
        message: "The quote link was submitted to the SMS provider. Tell the customer to review it and complete their booking; do not say the booking, time slot or SMS delivery is confirmed." };
    } catch (error) {
      console.error("[Vapi Quote Link] Local quote processing failed:", error instanceof Error ? error.message : "Unknown error");
      return rejected("CALL_QUOTE_PROCESSING_FAILED", "The quote text could not be verified. Do not claim it was sent or retry automatically.");
    }
  };
}

/** Called only by the existing webhook's authenticated new-quote branches; never at module import. */
export async function executeCallBookingQuoteTool(request: { callId: string; toolCallId: string; name: string; args: unknown }): Promise<Record<string, any>> {
  if (process.env.PREVIEW_MODE === "true") return rejected("PREVIEW_CALL_EXECUTION_DISABLED", "Live call quote sending is disabled in Preview.");
  const key = ENV.vapiPrivateKey, assistantId = getAssistantId();
  if (!key || !assistantId || !ENV.openPhoneNumberId) return rejected("CALL_QUOTE_CONTEXT_UNAVAILABLE", "Call or SMS configuration is unavailable.");
  const db = await getDb();
  if (!db) return rejected("CALL_QUOTE_DATABASE_UNAVAILABLE", "Quote storage is unavailable. No SMS was sent.");
  return createCallBookingQuoteHandler({ assistantId, store: createCallBookingQuoteStore(db), senderNumberId: ENV.openPhoneNumberId,
    publicOrigin: CALL_QUOTE_BOOKING_ORIGIN, nowMs: Date.now, send: sendSms, onLinkCreated: () => broadcastOpsUpdate("booking_funnel_update"),
    bookNewCleaning: async phone => (await import("./callBookingChanges")).callBooksNewCleanings(db, phone),
    afterBooking: booking => { void import("./claudeCustomerSmsApplication").then(sms => sms.afterSmsQuoteBooking(booking)).catch(() => {}); },
    isFieldManagementCall: async callId => (await db.execute(sql`SELECT id FROM field_mgmt_calls WHERE vapiCallId = ${callId}`) as any)[0].length > 0,
    readCall: async callId => {
      const response = await fetch(`https://api.vapi.ai/call/${encodeURIComponent(callId)}`, { headers: { Authorization: `Bearer ${key}` } });
      if (!response.ok) throw new Error("CALL_QUOTE_SOURCE_UNAVAILABLE");
      return response.json();
    },
  })(request);
}
