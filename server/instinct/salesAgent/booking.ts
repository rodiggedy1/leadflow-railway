/**
 * Tool-based sales agent: BOOKING EXECUTION (owner-approved 2026-12-15). Connects prepare_booking to the EXISTING booking
 * steps; nothing here is new booking logic:
 *  - the same switch and pause check as the AI phone agent (callBooksNewCleanings: "Instinct books new customers" on, and the
 *    AI not paused for this customer);
 *  - in ONE transaction, exactly as Madison's in-call booking (callBookingQuoteStore.prepare with book): the booking link
 *    record (createCustomerBookingLink), then the booking and its payment link (bookSmsQuote, the function the SMS AI and
 *    Madison use: a booked cleaning waiting for a card, an earlier untouched booking from this conversation replaced);
 *  - the customer's text is the existing approved "You're booked!" confirmation (renderSmsBookingReservedSummary) with the
 *    payment link, checked as the SMS AI's is (renderBookedText). It is made inside the transaction, so a booking exists only
 *    when its payment link and confirmation were made too: if anything fails, nothing is booked (owner, 2026-12-15: never a
 *    booking without its link, and never a second booking);
 *  - after the commit, the existing after-booking steps (afterSmsQuoteBooking: schedule, office notifications, refresh).
 * Deep (or move-out) first, then regular cleanings (owner-approved 2026-12-15): the first cleaning is booked one-time and an
 * office note asks staff to set up the regular Standard visits. Every 3 / 4 weeks (not a booking-page frequency) is handled
 * the same way: one-time first cleaning plus an office note, never a wrong schedule.
 * Nothing is sent here: the caller decides what to do with the confirmation text.
 */
import { createCustomerBookingLinkInputSchema, type CreateCustomerBookingLinkInput } from "../../../shared/bookingFunnel";
import { claudeSmsAlternativeReplySchema } from "../../../shared/claudeSmsAlternative";
import { createPublicBookingPriceSnapshot } from "../../../shared/publicBookingPricing";
import { renderSmsBookingReservedSummary } from "../bookingQuotePresentation";
import { INSTINCT_BOOKING_AGENT_NAME, type SmsQuoteBooking } from "../smsQuoteBooking";
import { ENGINE_FREQUENCY, FREQUENCIES, pricingInput } from "./tools";

type Db = NonNullable<Awaited<ReturnType<typeof import("../../db").getDb>>>;

/** A booking made for the agent: the existing booking result, its link token and the confirmation text to send. */
export interface SalesAgentBooking extends SmsQuoteBooking {
  token: string;
  confirmationText: string;
  /** For the AI: what was booked differently from what it asked (deep first, then regular), else null. */
  followUp: string | null;
}
export type SalesAgentBookingOutcome = { booked: true; booking: SalesAgentBooking } | { booked: false; reason: string };
/** Books a request that passed prepare_booking's checks. `earlierTokens`: this conversation's earlier bookings. Never throws. */
export type SalesAgentBooker = (raw: Record<string, unknown>, earlierTokens: string[]) => Promise<SalesAgentBookingOutcome>;

const ACTOR = { id: "leadflow-ai", name: INSTINCT_BOOKING_AGENT_NAME };
const SERVICE_NAME: Record<string, string> = { standard: "Standard", deep: "Deep", moveout: "Move-in/Move-out" };
const EVERY: Record<string, string> = { weekly: "every week", biweekly: "every two weeks", monthly: "every month", "every-3-weeks": "every 3 weeks", "every-4-weeks": "every 4 weeks" };

/** The booking input for the existing booking steps, from the agent's checked request and the conversation's own phone. */
export function salesBookingInput(raw: Record<string, unknown>, customerPhone: string):
  { ok: true; input: CreateCustomerBookingLinkInput; officeNote: string | null; followUp: string | null; oneTimeUndecided: boolean } | { ok: false; problem: string } {
  const frequency = (FREQUENCIES as readonly string[]).includes(String(raw.frequency)) ? raw.frequency as (typeof FREQUENCIES)[number] : "one-time";
  const service = String(raw.service ?? "");
  // Deep / move-out first, then regular cleanings; or every 3 / 4 weeks: the first cleaning one-time, the rest for staff.
  const firstOnly = frequency !== "one-time" && (service !== "standard" || frequency === "every-3-weeks" || frequency === "every-4-weeks");
  const first = SERVICE_NAME[service] ?? service;
  const officeNote = !firstOnly ? null : service === "standard"
    ? `The customer wants regular Standard cleanings ${EVERY[frequency]} (priced at our monthly rate). This first cleaning is booked as one-time: please set up the regular visits.`
    : `The customer wants regular Standard cleanings ${EVERY[frequency]} after this first ${first} cleaning. This first cleaning is booked as one-time: please set up the regular Standard visits.`;
  const followUp = !firstOnly ? null : `Booked as a one-time first cleaning. The regular Standard cleanings ${EVERY[frequency]} after it are noted on the booking for our team to set up.`;
  const notes = typeof raw.notes === "string" && raw.notes.trim() ? [raw.notes.trim()] : [];
  const parsed = createCustomerBookingLinkInputSchema.safeParse({
    customerName: typeof raw.name === "string" ? raw.name.trim() : "",
    customerPhone,
    address: typeof raw.address === "string" ? raw.address.trim() : "",
    requestedLocalDate: raw.date, requestedLocalTime: raw.time,
    pricing: pricingInput(raw, firstOnly ? "one-time" : ENGINE_FREQUENCY[frequency]),
    notes,
  });
  if (!parsed.success) return { ok: false, problem: `The booking details are not complete (${parsed.error.issues.map(issue => issue.path.join(".")).join(", ")}).` };
  return { ok: true, input: parsed.data, officeNote, followUp, oneTimeUndecided: frequency === "one-time" };
}

/** The existing "You're booked!" text with the payment link, with the SMS AI's own checks (renderBookedText). Throws if invalid. */
export function salesBookedText(input: CreateCustomerBookingLinkInput, paymentUrl: string, oneTimeUndecided: boolean): string {
  if (!/^https:\/\/[^\s]+\/add-payment\/bp1_[A-Za-z0-9_-]{44}$/.test(paymentUrl)) throw new Error("SALES_BOOKED_TEXT_INVALID");
  const text = renderSmsBookingReservedSummary(input, createPublicBookingPriceSnapshot(input.pricing), paymentUrl, "en", { extraCosts: true, oneTimeUndecided });
  const reply = claudeSmsAlternativeReplySchema.parse({ replyText: text }).replyText;
  if (/[{}]/.test(reply) || reply.split(paymentUrl).length - 1 !== 1 || reply.includes("/book/")) throw new Error("SALES_BOOKED_TEXT_INVALID");
  return reply;
}

/** The booker for one conversation (the phone comes from the conversation, never from the AI). */
export function createSalesAgentBooker(db: Db, customerPhone: string, deps: {
  /** Booking allowed for this number (default: the AI phone agent's switch and pause check). */
  allowed?: (phone: string) => Promise<boolean>;
  /** After the commit (default: the existing after-booking steps). */
  after?: (booking: SmsQuoteBooking) => void;
  nowMs?: () => number;
} = {}): SalesAgentBooker {
  return async (raw, earlierTokens) => {
    try {
      const allowed = deps.allowed ?? (async (phone: string) => (await import("../callBookingChanges")).callBooksNewCleanings(db, phone));
      if (!await allowed(customerPhone)) return { booked: false, reason: "Booking by the AI is switched off or paused for this customer; the request is recorded for our team." };
      const plan = salesBookingInput(raw, customerPhone);
      if (!plan.ok) return { booked: false, reason: plan.problem };
      const [{ createCustomerBookingLink }, { bookSmsQuote }, { addOfficeNote }] = await Promise.all([
        import("../../customerBookingLinkService"), import("../smsQuoteBooking"), import("../../bookingNotesService")]);
      const booking = await db.transaction(async tx => {
        const link = await createCustomerBookingLink(tx, plan.input, { agentId: null, agentName: INSTINCT_BOOKING_AGENT_NAME }, () => {});
        const made = await bookSmsQuote(tx, { token: link.token, quote: plan.input, earlierTokens, nowMs: deps.nowMs?.() ?? Date.now() });
        if (plan.officeNote && made.created) await addOfficeNote(tx as never, { bookingId: made.bookingId, text: plan.officeNote, actor: ACTOR });
        // Made before the commit: a booking never stands without its payment link and confirmation text.
        const confirmationText = salesBookedText(plan.input, made.paymentUrl, plan.oneTimeUndecided);
        return { ...made, token: link.token, confirmationText, followUp: plan.followUp };
      });
      try {
        (deps.after ?? ((made: SmsQuoteBooking) => { void import("../claudeCustomerSmsApplication").then(sms => sms.afterSmsQuoteBooking(made)).catch(() => {}); }))(booking);
      } catch { /* the after-booking steps never undo the booking */ }
      return { booked: true, booking };
    } catch (error) {
      return { booked: false, reason: `The booking could not be completed (${error instanceof Error ? error.message.slice(0, 120) : "error"}); nothing was booked.` };
    }
  };
}
