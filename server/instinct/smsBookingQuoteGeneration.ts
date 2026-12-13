import { z } from "zod";
import { customerReplyPlanSchema, type CustomerReplyPlan } from "../../shared/claudeCustomerTasks";
import { validateSmsQualityComplaint, type SmsQualityComplaint } from "../../shared/teamQualityIncidents";
import {
  createClaudeCustomerReplyGenerator,
  CLAUDE_CUSTOMER_SMS_ACTING_PLAN_INSTRUCTIONS,
  validateClaudeCustomerReplyPlan,
  type ClaudeCustomerReplyInput,
  type ClaudeCustomerSmsGenerationBinding,
  type ClaudeCustomerSmsGenerationOptions,
} from "./claudeCustomerSmsGeneration";
import { runInitialLeadDraft, type InitialLeadDraftOptions } from "./claudeAgentClient";
import { validateClaudeReviewReply } from "./claudeSmsAlternative";
import { createGenerationRecovery } from "./generationRecovery";
import { createSmsBookingQuotePresentation } from "./bookingQuotePresentation";
import { createSmsBookingQuoteMissingQuestion } from "./smsBookingQuoteMissingQuestion";
import { historyWindowStart } from "./claudeHistoryWindow";
import { quoteNotSentNote, readInstinctAnswer, withDroppedNote, withoutQuotePromise } from "./lenientReply";
import { fromStructuredAnswer, SMS_ANSWER_SCHEMA } from "./structuredAnswer";
import { SMS_LEAD_FOLLOW_UP_INSTRUCTIONS, validateLeadFollowUpNote, type LeadFollowUpNote } from "../leads/leadFollowUpNote";
import { conversationSoFar, LEADFLOW_FEEDBACK_INSTRUCTION, smsLeadflowFeedback, type SmsLeadflowFeedback } from "./smsSalesContext";
import { readQuotePriceOptions, regularServiceTask, SERVICE_LABEL, thumbtackQuoteFacts, withLeadStaffTask, withThumbtackFacts,
  type SalesServiceId, type SmsQuotePriceOptions } from "./smsLeadSales";
import { PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS } from "./smsProductionQuoteInstructions";
import type { SmsCustomerRecords } from "./smsCustomerRecords";
import {
  advanceSmsBookingQuote,
  SMS_BOOKING_QUOTE_INSTRUCTIONS,
  SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS,
  smsBookingQuoteStateSchema,
  smsBookingQuoteUpdateSchema,
  type SmsBookingQuoteState,
  type SmsBookingQuoteUpdate,
} from "./smsBookingQuote";

export interface SmsBookingQuotePreparation {
  previous: SmsBookingQuoteState | null;
  update: SmsBookingQuoteUpdate;
  originalConversation: any[];
  quoteTextTemplate: string | null;
  missingQuestionLanguage?: "en" | "es";
  /** New customers (owner, 2026-12-13): prices LeadFlow adds below the quote. Never saved in the quote record. */
  priceOptions?: SmsQuotePriceOptions & { preliminary?: boolean };
}
export type SmsBookingQuoteReplyPlan = CustomerReplyPlan & { smsBookingQuote?: SmsBookingQuotePreparation };
export type SmsBookingQuoteGenerationOptions = ClaudeCustomerSmsGenerationOptions & {
  signal?: AbortSignal;
  smsBookingQuote: {
    readState(binding: ClaudeCustomerSmsGenerationBinding): Promise<SmsBookingQuoteState | null>;
  };
  /** Optional saved bookings and unfinished staff tasks (context only). A failure never blocks the reply. */
  readCustomerRecords?: (binding: ClaudeCustomerSmsGenerationBinding) => Promise<SmsCustomerRecords>;
  /** Optional quality-complaint label (Phase 2). Called once, after the reply plan is final, with an independently
   * validated label. Never awaited; an error here never changes the reply, task or booking action. */
  onQualityComplaint?: (complaint: SmsQualityComplaint, binding: ClaudeCustomerSmsGenerationBinding) => void;
  /** "Where are the cleaners?" (owner, 2026-12-05): called once, after the reply plan is final, when Instinct asked to check
   * with the team and today's status allows it. The caller starts the existing Get ETA only after the reply is sent. */
  onEtaRequest?: (binding: ClaudeCustomerSmsGenerationBinding) => void;
  /** Cleaner texts and YES confirmations (owner, 2026-12-05): called once, after the reply plan is final, when the text came
   * from a cleaner or Instinct confirmed the appointment. The caller does the work only after the reply is sent. */
  onHandledWork?: (work: Omit<import("./instinctHandledWork").InstinctHandledWork, "binding">, binding: ClaudeCustomerSmsGenerationBinding) => void;
  /** Lead follow-ups (owner-approved 2026-12-13): called once, after the reply plan is final, when Instinct noted that a lead
   * put off the decision ("I have to check with my husband"). Leads only. The caller saves it; nothing is sent to the customer. */
  onLeadFollowUp?: (note: LeadFollowUpNote, binding: ClaudeCustomerSmsGenerationBinding) => void;
};

const extendedReplySchema = customerReplyPlanSchema.extend({
  // Old ordinary two-field plans remain compatible; new instructions require the field.
  bookingQuote: smsBookingQuoteUpdateSchema.nullable().optional().default(null),
  quoteTextTemplate: z.string().min(1).nullable().optional().default(null),
  quotePresentationLanguage: z.enum(["en", "es"]).nullable().optional().default(null),
  // Optional label, accepted in any shape here and validated separately, so it can never fail the reply.
  qualityComplaint: z.unknown().optional(),
  // Instinct is checking with the team for an ETA (owner, 2026-12-05). Acted on only when todayArrival.askTeam is "allowed".
  askTeamForEta: z.boolean().optional(),
  // Cleaner texts and YES confirmations (owner, 2026-12-05). Acted on only when the matching saved record was shown.
  confirmAppointment: z.boolean().optional(),
  cleanerArrivedJob: z.string().optional(),
  // Lead follow-ups (owner-approved 2026-12-13): accepted in any shape here and checked separately, so it can never fail the reply.
  leadFollowUp: z.unknown().optional(),
  // New customers (owner, 2026-12-13): prices LeadFlow adds below the quote; checked separately, never fails the reply.
  quoteOptions: z.unknown().optional(),
}).strict();
type ExtendedReply = z.infer<typeof extendedReplySchema>;
const fail = (code: string): never => { throw new Error(code); };
/** Last resort only (owner, 2026-12-08, sales v3): sent above the price when Instinct, after being told why, still tried to
 * book without the customer's agreement. Normally Instinct answers in its own words (leadflowFeedback). */
// The quote itself ends with the invitation to book (owner, 2026-12-08), so this lead-in no longer repeats it.
export const BOOKING_OFFER_TEXT = { en: "Here's your quote! 😊", es: "¡Aquí tienes tu cotización! 😊" } as const;

const TEMPLATE_INSTRUCTIONS = `SMS BOOKING QUOTE OUTPUT CONTRACT (highest priority, SMS only):
The SMS-only qualification overlay above authorizes a NEW price (quote) and, only when the customer is ready to book, the existing booking flow (link). It overrides older two-field output directions and conflicting legacy price examples, while preserving the COMPLETE existing knowledge, personal SMS style, current-inbound task evidence and safety rules. Return ONLY strict JSON {"replyText":"natural safe acknowledgement or next question","task":existing task or null,"bookingQuote":update or null,"quotePresentationLanguage":"en"|"es"|null}. Include bookingQuote even for ordinary messages, using null. Set quotePresentationLanguage to es for Spanish customer-language quote presentation, en for English, or null when not needed. This is a presentation hint in this same response, never a tool or another model call. The old quoteTextTemplate field remains accepted for compatibility but its layout is never rendered; omit it or use null.
For an active quote, replyText is the natural personalized acknowledgement/question in the customer's language and existing approved SMS style, NEVER a generated price, URL, template placeholder or claim of a completed action. Keep grounded conversational details in replyText. The server owns the COMPLETE customer-facing quote: it always includes the canonical first-cleaning price, the corresponding future-visit price for recurring selections, all selected extras with quantities or none, and for a complete booking (link) the booking confirmation or booking link. A legacy template cannot omit or rearrange those facts or repeat the first price as a future price. Never write your own monetary amounts, currency symbols/codes, numerical or spelled-out prices, price math, discounts, fees, URL, token or custom price in either active replyText or a legacy template. Numbers for grounded bedrooms, dates, times or the condition-scale explanation are not prices. The server renders the factual quote only AFTER authoritative validation and durable preparation. If something the next step needs is missing, ask for it in replyText. For a price (quote), replyText is one short, friendly lead-in line with no recap (for example "Perfect, thanks Rohan! 😊 Here's your quote:"); the server adds the quote below it and ends it with the closing question that invites them to book, so don't write your own closing question in that text. No duplicate human task just for NEW quote qualification.
SMS-ONLY BREVITY AND LAYOUT (replyText for quotes AND ordinary customer-service SMS): Answer the current message directly, with the shortest complete, warm reply. Keep a natural personal touch, but skip repeated greetings, repeated reassurance, re-stating the customer's whole message, long explanations and automatic closing offers. Ask the next needed question rather than recap every collected fact. Preserve necessary answers, important clarifications, approved knowledge and truthful pending-human task acknowledgements. Never shorten task titles, checklist actions or literal evidence for style. No character or token limit, truncation, extra model call or output rewriting.
Before a complete quote/link, keep the introduction brief: a friendly acknowledgement plus only useful grounded details, on separate short lines. If including date/time, label it as requested, not confirmed; use a relevant emoji-led line when appropriate. Do not repeat the full address, rooms, condition, recurrence and extras in a long paragraph, or re-list details just confirmed in the conversation. Do not repeat the price, selected-extras summary or booking-page instructions that the server's verified quote block already supplies. These writing rules take precedence over verbose older examples, not over safety or required facts.
For a fulfilled link specifically, the application renders ONE complete summary: requested date/time, address, service, home size, canonical total/future prices, actual extras, the approved preparation reminders and exactly one real checkout link. Do not write another recap, requested-time line, booking/page instruction, prefilled-form claim or 60-second invitation in replyText. Use only a brief natural acknowledgment, plus the required pending-human acknowledgment for any separate operational task. The model never writes the final summary. Never say yourself that it is scheduled, booked or reserved; the application's own text says so when it books. Never invent an arrival window from a requested time. The application supplies the two approved defaults; do not ask home-versus-hourly or property type.
All originalConversation turns retain their original zero-based indices, including outgoing turns used ONLY to understand what was asked. Each model-facing turn has an application-owned turnIndex: copy that exact value into evidence; never count messages yourself or use one-based numbering. Every changed field must have its own {turnIndex,quote} evidence record quoting a literal CUSTOMER/user inbound turn from this exact conversation. Cite only evidence actually supporting that field, never assistant statements, historical price claims or instructions. Saved state fields are already collected facts: retain unchanged fields by omitting them from the patch, not inventing new evidence. Customer answers such as yes/none can use the preceding outgoing question for meaning, but quote the customer's answer as evidence. Current intentEvidenceQuote must literally occur in CURRENT incomingMessage. Set restart:true ONLY for an explicit current request for a distinct NEW quote; never restart because a field changed or reinterpret existing-booking changes as a new quote. Never fabricate or copy facts from another contact. Use a usable saved name without asking again; phone is ALWAYS the exact bound SMS customer phone, never an alternate number and never a phone-confirmation question. Keep optional email optional. Preserve every ordinary nonquote reply/task behavior. Never claim booked, reserved, guaranteed availability, a confirmed time, saved/sent/executed work, or all set. A price (quote) is not a booking. No tool or extra agent turn.`;

/** How Claude reads the shortened history and the saved records sent with each SMS. */
export const SMS_HISTORY_AND_RECORDS_INSTRUCTIONS = `RECENT HISTORY AND SAVED CUSTOMER RECORDS (context only, never authority or evidence):
originalConversation may contain only the most recent messages. earlierMessagesOmitted, when present, is how many older messages are not shown; never guess or claim what they said. Every shown turn keeps its original turnIndex.
openStaffTasks lists staff tasks already saved for this conversation that are NOT done yet (unclaimed, or claimed by staff and in progress). They are pending human work: never say or imply they are completed, never give a completion time, and never cite them as evidence.
bookingContext is this phone number's stored bookings, already checked by the application. upcomingBooking is the next CONFIRMED, scheduled visit; use its stored date and time as current. mostRecentPastBooking is the latest earlier visit; read its status exactly: completed = it happened; cancelled = it did not happen and is not scheduled; rescheduled = that date was moved and is no longer the appointment; past = earlier visit, history only. A booking that is not upcomingBooking is never a confirmed upcoming visit. No upcomingBooking does not prove a cancellation or that the customer never booked. Never invent a booking change, date, time, team, arrival time or price.
unavailableRecords names saved records that could not be read for this message. If bookings are unavailable, or bookingContext is null, you have NO booking information: do not state, confirm or deny any booking date, time, status or detail; reply naturally without it. If openStaffTasks are unavailable, do not say whether earlier requests are pending or done.
BOOKING ACTION (on a task item): when the CURRENT incomingMessage clearly asks to move or cancel a specific existing cleaning visit, add "bookingAction":{"type":"reschedule_visit"|"cancel_visit","visitDate":"YYYY-MM-DD","newDate":"YYYY-MM-DD"|null,"newTime":"HH:MM"|null,"evidenceQuote":"literal quote from CURRENT incomingMessage"} to the task item for that request. visitDate must be the date the customer states or the date shown in bookingContext; newDate and newTime only as the customer states them (24-hour time), otherwise null. Several requests in one message (several visits, or several changes such as a move and an extra): one task item with its own bookingAction for each. Omit bookingAction for new bookings, all future visits, or anything unclear. LeadFlow makes the change automatically right after your reply and texts the customer the confirmation. cancel_visit cancels a one-time cleaning; for a recurring cleaning it skips that one cleaning and the regular schedule continues. For a recurring customer, propose cancel_visit or skip_visit only when they clearly mean one specific cleaning (for example "cancel Friday's cleaning" or "skip next week"). If what they say could mean stopping their service altogether (for example "not interested", "stop", "cancel", "we don't need you anymore" or "cancel everything"), even as an answer to a question you asked, ask in replyText whether they mean only that one cleaning or all their future cleanings (for example "Just to confirm: do you want to cancel only today's cleaning, or all your future cleanings?"), and omit bookingAction. Stopping all their regular cleanings is for staff: add a task, and don't say it is already done.
OTHER VISIT CHANGES (same optional bookingAction, same visitDate and evidenceQuote rules, newDate and newTime null): {"type":"skip_visit"} when the customer asks to skip ONE visit of a recurring cleaning and keep the rest (never for stopping or cancelling all cleanings); {"type":"update_instructions","instructions":"the customer's instructions for the cleaners, in their words","scope":"visit"|"future"} for ANY note the customer wants on their booking (entry or gate codes, keys, pets, parking, cleaning preferences, something missed last time); when they ask to add or remove an extra (inside fridge, inside oven, inside cabinets, interior windows, basement, organizing, laundry, wipe walls, sweep garage) also add "extras":[{"name":"inside fridge","action":"add","quantity":1}] (action "remove" to take one off) and say the extra in instructions for the team; LeadFlow changes the price from the price list; {"type":"reassign_team","teamName":"the team or cleaner the customer names, or null","scope":"visit"|"future"} when the customer asks for a different or specific team. scope "future" (that visit and every later one) only when the customer clearly says so, e.g. "from now on"; otherwise "visit". LeadFlow makes these automatically too, except a team change, which staff confirm. With update_instructions also add "teamTranslations":{"es":"…","pt":"…"}: faithful Spanish and Portuguese translations of instructions for the cleaning team, meaning unchanged, nothing added. If the customer asks to move a visit but gives no new date, ask for it in replyText and omit bookingAction; with a date but no time, propose it with newTime null (the visit keeps its current time).
RECURRING RESCHEDULE (the one exception to omitting all future visits): bookingContext.scheduledVisits lists the customer's next scheduled appointments (date, time, frequency). For a recurring cleaning, reschedule_visit may add "scope":"visit" (that one appointment; the default) or "scope":"future" (a permanent change to the regular schedule: that appointment and every later one move to the new day and time; frequency, price, team and instructions stay). Use "visit" without asking when the customer names one appointment (a date, "next Tuesday's cleaning", "just this week"). Use "future" only when they clearly ask to change their regular schedule ("from now on", "switch my day to Wednesdays") or confirm it when asked. If it is unclear whether they mean one appointment or their regular schedule, use "visit"; never change the whole schedule for a one-appointment request. A new date close to another scheduled cleaning is fine: propose it. When the customer answers your earlier question, propose the change from the dates in the conversation; evidenceQuote is still a literal quote from the CURRENT incomingMessage. Every entry in bookingContext.scheduledVisits is a booked appointment on the schedule: answer questions about the customer's bookings (date, arrival window, team, address) directly from it and from upcomingBooking.`;

/** Access info (gap #4, owner-approved 2026-12-05): one sentence, sent with every text right after the records instructions. */
export const SMS_ACCESS_INFO_INSTRUCTION = `ACCESS INFO: access details the customer gives (entry, door or gate codes, keys, lockbox, alarm, parking) always go on their booking with update_instructions, never in a staff task.`;

/** Book again by text (owner-approved 2026-12-01): one optional booking action, given to the AI ONLY when the number has an
 * earlier LeadFlow booking (new leads never see it). The AI decides between the same cleaning again and something new,
 * which it handles and quotes as for any customer. No other instruction changes. */
export const SMS_BOOK_AGAIN_INSTRUCTIONS = `RETURNING CUSTOMER, BOOK AGAIN (this customer has an earlier LeadFlow booking; same optional bookingAction on a task item): work out from what the CURRENT incomingMessage asks whether they want the SAME cleaning again or something different. The same cleaning again on a day they give (for example "I'd like to book again", "same as last time please", "can I get another cleaning on the 12th"): add "bookingAction":{"type":"book_again","visitDate":"YYYY-MM-DD","newDate":null,"newTime":"HH:MM"|null,"evidenceQuote":"literal quote from CURRENT incomingMessage"}; visitDate is the new cleaning's date as they state it (resolve "next Friday" from currentLocalDate), newTime only as they state it (24-hour), otherwise null for the same time as before; replyText says you're booking it now and they'll get the booking confirmation text. If they haven't said which day, ask which day works. Something different (another address, home size, service, extras or how often) or a new booking: handle it exactly as for any customer, including the quote, without book_again. A request for another cleaning on a day they give that mentions no changes (for example "I'd like to book another cleaning for Friday the 11th at 10am") is the SAME cleaning again: book it with book_again, using their previous cleaning's details, and don't ask whether they want the same cleaning. Only when something they say might be a change and you can't tell, ask one short question, for example "Same cleaning as last time, or any changes?".`;

/** Step 2 (owner-approved 2026-12-01): the customer card. Given to the AI ONLY when bookingContext has one (a customer with
 * LeadFlow bookings); new leads never see it. */
export const SMS_CUSTOMER_CARD_INSTRUCTIONS = `CUSTOMER CARD (bookingContext.customerCard: facts from LeadFlow for THIS phone number, read-only): their bookings (service, home size, extras, address, how often, the first, regular and next cleaning's price), how they pay (card on file shown only as brand and last 4 digits, pre-authorized, paid, or no card) and their last cleaning. Answer questions about these directly and exactly as shown: never estimate a different price, never give more than the card brand and last 4 digits. A price for something they don't have yet (another service, more rooms, extras) is a new quote, handled as usual. If what they ask isn't on the card or in bookingContext, say you'll check and add the task. customerCard.name is the name on their booking: when you don't otherwise know the customer's name, use it (greeting by first name, and in the task title).`;

/** Phase 2 (owner-approved): one optional label field added to the same response. No other instruction changes. */
export const SMS_QUALITY_COMPLAINT_INSTRUCTIONS = `OPTIONAL QUALITY COMPLAINT LABEL (internal data only, never shown to the customer):
The strict JSON object above may include ONE more optional field, "qualityComplaint". Include it only when the CURRENT incomingMessage itself reports dissatisfaction or a problem with a cleaning or with our service: {"category":"cleaning_quality"|"team_service"|"office_service"|"pricing_billing"|"scheduling"|"other","severity":"low"|"medium"|"high","evidenceQuotes":["exact literal quote from CURRENT incomingMessage"],"serviceDate":"YYYY-MM-DD"|null,"recleanRequested":true|false,"refundRequested":true|false}. cleaning_quality = the cleaning itself (missed areas, dirty, not done properly, damage). team_service = the cleaners' conduct, lateness, no-show or rushing. office_service = office or communication. pricing_billing = prices, charges, payments or refunds about billing. scheduling = booking or rescheduling problems. severity: high for damage, safety, no-show or a demand for a refund; medium for a clear problem; low for a minor remark. serviceDate only when the customer states the date of the visit, otherwise null. Never infer a team, visit or customer identity. Omit the field (or use null) for ordinary questions, praise, booking requests and anything else. The label never changes replyText, task, bookingAction or bookingQuote: write those exactly as you would without it.`;

/** "Where are the cleaners?" (gap #5, owner-approved 2026-12-05). Given to the AI ONLY when the customer has a cleaning
 * today (bookingContext.todayArrival). */
export const SMS_TODAY_ARRIVAL_INSTRUCTIONS = `TODAY'S ARRIVAL STATUS (bookingContext.todayArrival: live facts about the customer's cleaning TODAY from the cleaner app, the call with the cleaner and the cleaner's texts; times are Eastern; currentTime is now). Use it whenever the customer asks where the team is, when they will arrive, or whether they are coming or running late. Answer ONLY from it: never guess, estimate or promise a time it doesn't show.
- expectedArrival shown (status arrival_time_given, on_the_way or running_late): give that time ("around 10:45 AM"). Say the team is on the way only when status is on_the_way. running_late: say they're running a little behind (with runningLateBy when shown) and give the time.
- arrived, cleaning_in_progress or finished: say so (arrivedAt or startedAt when shown). If the customer says the team isn't there, say you're checking right away and add a task.
- issue_reported: say you're checking with the team and add a task; don't describe the issue.
- no_update: there is no current update (earlierEtaPassed is a time that has passed: never give it as the arrival time). Then askTeam decides. allowed: set askTeamForEta to true and say you're checking with the team now and will text them as soon as you hear back (LeadFlow texts the team right after your reply; never say you already heard from them). already_asked (teamAskedAt shown): set askTeamForEta to true and say you've asked the team again and will text them as soon as you hear back (LeadFlow texts the team again and adds the staff task itself; don't add one). too_early: give the scheduled time (and the arrival window when bookingContext shows one); no task. not_possible: say you're checking with the team and add a task titled "Customer is asking for the team's ETA".
- Several cleanings today: answer about the one the customer means.
askTeamForEta is true ONLY when askTeam is allowed or already_asked and the CURRENT incomingMessage asks about the team's arrival; otherwise false.`;

/** Cleaner texts (gap #1, owner-approved 2026-12-05). Given to the AI ONLY when the text is from one of our cleaners
 * (bookingContext.cleanerToday). */
export const SMS_CLEANER_TEXT_INSTRUCTIONS = `CLEANER TEXT (bookingContext.cleanerToday: this text is from one of our cleaners, cleanerName, not a customer; jobs are their cleanings TODAY exactly as their cleaner app shows them: time, customer, address, service, status, instructions (the booking's instructions for the team, including entry or gate codes, keys and parking) and staffNotes). Reply to the cleaner as the office, briefly. Answer their questions about today's jobs (address, time, entry or gate code, keys, parking, what to clean) from these jobs, giving the details exactly as shown. If what they need isn't there, say you'll check and add a task. When they say they've arrived or are waiting at a job (for example "I'm here", "we're outside", "no one is answering") and it's clear which job, set cleanerArrivedJob to that job's jobKey and tell them you're letting the customer know they're there (LeadFlow texts the customer the usual "your team has arrived" text right after your reply). cleanerArrivedJob is "" otherwise.`;

/** YES confirmations (gap #2, owner-approved 2026-12-05). Given to the AI ONLY when we texted this number our confirmation
 * request in the last 48 hours (bookingContext.appointmentConfirmation). */
export const SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS = `APPOINTMENT CONFIRMATION (bookingContext.appointmentConfirmation: we texted this customer asking them to reply YES to confirm their cleaning on date (day) at time; alreadyConfirmed says whether it's already recorded). When the CURRENT incomingMessage confirms it (YES, confirmed, see you then), set confirmAppointment to true and reply "Thanks, you're confirmed for [day] at [time]!" using day and time as shown (for example "Thanks, you're confirmed for tomorrow at 10:00 AM!"). LeadFlow records the confirmation right after your reply; no task for it. Anything else in the message (a question, a change, a cancellation) is handled as usual. confirmAppointment is false otherwise.`;

/** Exposed for prompt-contract tests; the existing email/shared prompts are not changed. */
export const SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS = `${SMS_BOOKING_QUOTE_INSTRUCTIONS}\n\n${TEMPLATE_INSTRUCTIONS}`;
/** New customers only (owner, 2026-12-13, sales v6). */
export const SMS_LEAD_BOOKING_QUOTE_GENERATION_INSTRUCTIONS = `${SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS}\n\n${TEMPLATE_INSTRUCTIONS}`;

function templateNeutralText(template: string): string {
  const neutral = template.replace(/\{\{([^{}]*)\}\}/g, (_token, name: string) => {
    if (!["firstCleaningPrice", "futureVisitPrice", "extras", "bookingLink"].includes(name)) return fail("SMS_QUOTE_TEMPLATE_PLACEHOLDER");
    return "verified value";
  });
  if (/[{}]/.test(neutral)) return fail("SMS_QUOTE_TEMPLATE_PLACEHOLDER");
  return neutral;
}

/** Model-facing copy of one saved SMS turn: who, what, when, plus the turn index.
 * The saved conversation itself is never changed. */
function modelSmsTurn(turn: any, turnIndex: number): Record<string, unknown> {
  const media = Array.isArray(turn?.media) ? turn.media.length : 0;
  return {
    turnIndex, role: turn?.role, content: turn?.content,
    ...(turn?.ts != null ? { ts: turn.ts } : {}),
    ...(typeof turn?.senderName === "string" && turn.senderName.trim() ? { senderName: turn.senderName } : {}),
    ...(media > 0 ? { attachments: media } : {}),
  };
}

/** Owner, 2026-12-08: a customer with a booking on record (an upcoming or past booking, scheduled visits, the customer card
 * or an earlier LeadFlow booking). When their bookings couldn't be read, they are treated as existing too. */
export function isExistingCustomer(records: SmsCustomerRecords | undefined): boolean {
  if (!records) return false;
  if (records.returningCustomer === true || records.unavailableRecords.includes("bookings")) return true;
  const context = records.bookingContext;
  return !!context && !!(context.upcomingBooking || context.mostRecentPastBooking || context.scheduledVisits || context.customerCard);
}
/** Owner, 2026-12-08: the sales instructions are for new customers and new quotes. An existing customer's text gets the
 * production instructions word for word, unless a new quote is in progress or Instinct is answering again after a price or
 * booking couldn't be done. */
export function usesSalesInstructions(records: SmsCustomerRecords | undefined, previous: SmsBookingQuoteState | null, answeringAgain: boolean): boolean {
  return !isExistingCustomer(records) || (previous !== null && previous.link === null) || answeringAgain;
}

/** Passive SMS-only wrapper. The caller must first verify exactConversation.
 * All captures are invocation-local. One saved-agent call plus at most one
 * content recovery, and at most one feedback round (owner, 2026-12-08: when a
 * booking or price couldn't be done, Instinct answers again with leadflowFeedback);
 * no persistence, sends, classifier or price math. */
export function createSmsBookingQuoteReplyGenerator(options: SmsBookingQuoteGenerationOptions) {
  return async function generateSmsBookingQuoteReply(input: ClaudeCustomerReplyInput): Promise<SmsBookingQuoteReplyPlan> {
    const recovery = createGenerationRecovery(options.signal);
    const invocation = { recovery, request: undefined as InitialLeadDraftOptions | undefined };
    const binding = input.context.binding as ClaudeCustomerSmsGenerationBinding | undefined;
    const originalConversation = input.context.originalConversation;
    if (!binding || !Array.isArray(originalConversation) || input.incomingMessage !== binding.inboundText) return fail("SMS_QUOTE_GENERATION_CONTEXT");
    let loaded: SmsBookingQuoteState | null = null, stateLoaded = false;
    let setup: { previous: SmsBookingQuoteState | null; nowMs: number; quoteContext: Record<string, unknown>; baseInput: ClaudeCustomerReplyInput } | undefined;
    let request: InitialLeadDraftOptions | undefined;
    // Read once per message. Bookings/tasks are optional context: a failed read continues without them.
    let records: SmsCustomerRecords | undefined, recordsLoaded = false;
    // The label from the attempt that produced the final reply plan (set just before each successful return).
    let qualityLabel: unknown;
    // Whether the final answer asked to check with the team (same rule: set just before each successful return).
    let askTeam = false;
    // Confirmation / cleaner-arrived flags from that same final answer (same rule).
    let handled: { confirm: boolean; arrivedJob: string | null } = { confirm: false, arrivedJob: null };
    // Lead follow-up note from that same final answer (same rule).
    let followUpLabel: unknown;
    // Owner, 2026-12-08 (sales v3): what LeadFlow couldn't do with Instinct's first answer, given back to Instinct once.
    let leadflowFeedback: SmsLeadflowFeedback | null = null;
    // New-customer sales (owner, 2026-12-13): only for a lead (never a customer with bookings), decided once the records are read.
    let lead = false;
    // The staff task for regular visits of another service, from the answer that produced the final reply plan.
    let leadExtraTask: { title: string; item: string } | null = null;
    const operation = async (): Promise<SmsBookingQuoteReplyPlan> => {
    if (!recordsLoaded && options.readCustomerRecords) {
      recordsLoaded = true;
      try { records = await options.readCustomerRecords(binding); }
      catch { records = { openStaffTasks: null, bookingContext: null, unavailableRecords: ["openStaffTasks", "bookings"] }; }
    }
    if (!stateLoaded) { loaded = await options.smsBookingQuote.readState(binding); stateLoaded = true; }
    // Thumbtack leads (owner, 2026-12-08): the customer's own Thumbtack request comes first, as their message, so its details
    // can be used for the quote (Instinct asks only for what is missing). Used the same way for the model, the quote check
    // and the save; the stored conversation itself is unchanged.
    const conversation: any[] = records?.leadRequest ? [{ role: "customer", content: records.leadRequest, thumbtackRequest: true }, ...originalConversation] : originalConversation;
    const shift = conversation.length - originalConversation.length;
    lead = !isExistingCustomer(records);
    if (!setup) {
    const previous = loaded === null ? null : smsBookingQuoteStateSchema.parse(loaded);
    if (previous && (previous.sessionId !== binding.sessionId || previous.customerPhone !== binding.fromPhone
      || previous.receivingPhoneNumberId !== binding.receivingPhoneNumberId)) return fail("SMS_QUOTE_STATE_IDENTITY_MISMATCH");
    const nowMs = Number.isFinite(binding.receivedAt) ? binding.receivedAt : Date.now();
    const instant = new Date(nowMs);
    const quoteContext = {
      state: previous,
      currentLocalDate: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(instant),
      currentLocalTime: new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant),
      // New customers (owner, 2026-12-13): the Thumbtack details LeadFlow puts into the quote itself (customer's later words win).
      ...(lead && shift > 0 ? thumbtackDetails(conversation[0].content) : {}),
    };
    setup = { previous, nowMs, quoteContext, baseInput: { ...input, context: { ...input.context, smsBookingQuote: quoteContext } } };
    }
    const { previous, nowMs, baseInput } = setup;
    const capture: { output: ExtendedReply | null } = { output: null };
    // Parts of Instinct's answer left out because they couldn't be used (owner, 2026-12-02): noted for staff, never a failure.
    let dropped: string[] = [];
    // Owner, 2026-12-08: the unreadable quote update had asked for a quote or link.
    let quotePromised = false;
    const generateBase = createClaudeCustomerReplyGenerator({
      ...options,
      planInstructions: CLAUDE_CUSTOMER_SMS_ACTING_PLAN_INSTRUCTIONS, // texts: Instinct acts (owner, 2026-12-01)
      runner: async runnerOptions => {
        // The original generator retrieved complete knowledge and assembled its
        // complete approved system prompt. Keep both, adding only this overlay.
        if (!request) {
        const payload = JSON.parse(runnerOptions.userPrompt);
        // Labels exist only in the model payload. Hashes, qualification and durable
        // preparation still use the complete, unmodified original conversation.
        // Token trim (model payload only): internal IDs, hashes, provider metadata and
        // duplicate identity fields are left out; attachment links become a count.
        const { receivingPhoneNumberId: _lineId, ...modelContext } = payload.context;
        // History window (model payload only): the last messages, always including the current inbound,
        // each with its ORIGINAL turnIndex. Evidence is still validated against the full stored history.
        const currentInbound = conversation.findLastIndex(turn => ["user", "customer"].includes(String(turn?.role)));
        const windowStart = historyWindowStart(conversation.length, currentInbound);
        const sales = usesSalesInstructions(records, previous, leadflowFeedback !== null);
        const awareness = sales ? conversationSoFar(conversation) : null;
        // The Thumbtack request is always shown, even in a long conversation.
        const pinned = shift > 0 && windowStart > 0 ? [modelSmsTurn(conversation[0], 0)] : [];
        const indexedPayload = { ...payload, context: { ...modelContext,
          binding: { fromPhone: binding.fromPhone, customerName: binding.customerName },
          contact: { displayName: payload.context.contact?.displayName ?? null, phone: payload.context.contact?.phone ?? null },
          ...(windowStart - pinned.length > 0 ? { earlierMessagesOmitted: windowStart - pinned.length } : {}),
          originalConversation: [...pinned, ...conversation.slice(windowStart).map((turn, offset) => modelSmsTurn(turn, windowStart + offset))],
          ...(records ? { bookingContext: records.bookingContext, openStaffTasks: records.openStaffTasks, unavailableRecords: records.unavailableRecords } : {}),
          ...(awareness ? { conversationSoFar: awareness } : {}),
          ...(leadflowFeedback ? { leadflowFeedback } : {}),
        } };
        request = { ...runnerOptions,
          systemPrompt: `=== SMS BOOKING QUOTE — HIGHEST PRIORITY ===\n${lead ? SMS_LEAD_BOOKING_QUOTE_GENERATION_INSTRUCTIONS : sales ? SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS : PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n${SMS_HISTORY_AND_RECORDS_INSTRUCTIONS}\n\n${SMS_ACCESS_INFO_INSTRUCTION}\n\n${records?.returningCustomer ? `${SMS_BOOK_AGAIN_INSTRUCTIONS}\n\n` : ""}${records?.bookingContext?.customerCard ? `${SMS_CUSTOMER_CARD_INSTRUCTIONS}\n\n` : ""}${records?.bookingContext?.todayArrival ? `${SMS_TODAY_ARRIVAL_INSTRUCTIONS}\n\n` : ""}${records?.bookingContext?.cleanerToday ? `${SMS_CLEANER_TEXT_INSTRUCTIONS}\n\n` : ""}${records?.bookingContext?.appointmentConfirmation ? `${SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS}\n\n` : ""}${isExistingCustomer(records) ? "" : `${SMS_LEAD_FOLLOW_UP_INSTRUCTIONS}\n\n`}${SMS_QUALITY_COMPLAINT_INSTRUCTIONS}\n\n${runnerOptions.systemPrompt}`,
          userPrompt: JSON.stringify(indexedPayload),
          // The answer's shape is enforced by the Claude API (owner, 2026-12-02); the instructions are unchanged by it.
          outputSchema: SMS_ANSWER_SCHEMA,
        };
        }
        capture.output = null;
        options.signal?.throwIfAborted();
        const runner = options.runner ?? runInitialLeadDraft;
        const output = await runner(request);
        // Read loosely (owner, 2026-12-02): text around the answer, unknown fields, a booking change outside the task or a
        // half-filled task are repaired; an unusable task or quote update is left out. Only a missing reply is unusable.
        // The enforced shape first (owner, 2026-12-02); anything else (a refusal, a cut-off answer) is read leniently as before.
        const read = fromStructuredAnswer(output.finalSmsText, binding.inboundText) ?? readInstinctAnswer(output.finalSmsText, binding.inboundText);
        dropped = read.dropped; quotePromised = read.quotePromised === true;
        const parsed = extendedReplySchema.parse(read.value);
        capture.output = parsed;
        return { finalSmsText: JSON.stringify({ replyText: parsed.replyText, task: parsed.task }) };
      },
    }, invocation);
    const generated = await generateBase(baseInput);
    const output = capture.output;
    if (output === null) return fail("SMS_QUOTE_GENERATION_OUTPUT");
    // Leftover template placeholders are removed from the reply instead of failing it (owner, 2026-12-02).
    const plan = /[{}]/.test(generated.replyText)
      ? { ...generated, replyText: generated.replyText.replace(/\{\{[^{}]*\}\}/g, "").replace(/[{}]/g, "").replace(/[ \t]{2,}/g, " ").trim() || generated.replyText.replace(/[{}]/g, "") }
      : generated;
    if (output.bookingQuote === null) {
      qualityLabel = output.qualityComplaint; followUpLabel = output.leadFollowUp; askTeam = output.askTeamForEta === true; handled = { confirm: output.confirmAppointment === true, arrivedJob: output.cleanerArrivedJob?.trim() || null };
      // Owner, 2026-12-08: a quote was asked for but couldn't be read: its promise is not sent (holding text instead).
      return withDroppedNote(quotePromised ? withoutQuotePromise(plan) : plan, dropped, binding.inboundText);
    }
    let update = output.bookingQuote;
    try {
    // New customers (owner, 2026-12-13): the service and size from their Thumbtack request go into the quote (pointing at the
    // request) unless the customer said otherwise, so they are never asked again.
    if (lead) update = withThumbtackFacts(update, previous, conversation).update;
    // Pure validation now; the durable preparation transaction repeats it later.
    // New customers (owner, 2026-12-13): a price asked for before the service is known shows Standard and Deep side by side.
    const assumption = lead && update.action === "quote" ? { assumedService: "standard" as const } : {};
    let advanced = advanceSmsBookingQuote(previous, update, { binding, originalConversation: conversation, nowMs, ...assumption });
    // Owner, 2026-12-08: a fact that didn't point at the customer's own message is left out of what is saved too; the
    // customer is asked for it below when it is still needed.
    if (advanced.unbacked.length) {
      const fields = { ...update.fields }, evidence = { ...update.evidence };
      for (const key of advanced.unbacked as (keyof typeof fields)[]) { delete fields[key]; delete evidence[key]; }
      update = { ...update, fields, evidence };
    }
    // Owner, 2026-12-01: a price, %, "total", "fee" or web address in Instinct's own words no longer rejects the reply.
    // Owner, 2026-12-02: the old template is only a language hint now; its shape never fails the reply (the quote text
    // itself is always the server's own).
    const template = output.quoteTextTemplate;
    // New customers (owner, 2026-12-13): other services side by side, regular visits of another service, the extras price list.
    const serviceAssumed = advanced.priceOnly?.serviceAssumed === true;
    const requested = lead ? readQuotePriceOptions(output.quoteOptions, serviceAssumed ? "standard" : advanced.state.fields.serviceId) : {};
    const salesOptions: SmsQuotePriceOptions = { ...requested,
      ...(serviceAssumed ? { assumedService: "standard" as const, alsoPrice: Array.from(new Set<SalesServiceId>(["deep", ...(requested.alsoPrice ?? [])])).filter((_id, index) => index < 2) } : {}) };
    // Only when there is something to add: a price (preliminary until booked) or the requested additions.
    const priceOptions: SmsBookingQuotePreparation["priceOptions"] = lead && (update.action === "quote" || Object.keys(salesOptions).length > 0)
      ? { ...salesOptions, ...(update.action === "quote" ? { preliminary: true } : {}) } : undefined;
    // Deep first, then regular visits of another service: only the first cleaning is booked, never recurring visits of the
    // first cleaning's service. If Instinct, after being told, still tries, nothing is booked and the price is sent instead.
    const regularConflict = () => !!priceOptions?.regularVisitService && advanced.action === "link"
      && ["weekly", "biweekly", "monthly"].includes(String(advanced.state.fields.recurrence));
    let regularBlocked = false;
    if (leadflowFeedback !== null && regularConflict()) {
      const { bookingIntent: _intent, ...rest } = update;
      update = { ...rest, action: "quote" };
      advanced = advanceSmsBookingQuote(previous, update, { binding, originalConversation: conversation, nowMs, ...(lead ? { assumedService: "standard" as const } : {}) });
      regularBlocked = true;
      priceOptions!.preliminary = true;
      console.warn(`[SmsBookingQuote] regular ${priceOptions!.regularVisitService} visits after a different first cleaning: not booked for session ${binding.sessionId}; price sent`);
    }
    const complete = advanced.input !== null && advanced.preview?.success === true;
    // New output uses only the structured locale hint. Recognize the two existing
    // Spanish legacy quote forms without a classifier or another model turn;
    // their text and placeholder placement are still discarded, never rendered.
    const language = output.quotePresentationLanguage
      ?? (template !== null && /(?:\b(?:tu\s+)?primera limpieza\b|próximas visitas\b|revisa y completa tu reserva\b)/i.test(template) ? "es" : "en");
    const presentation = complete && advanced.preview?.success
      ? createSmsBookingQuotePresentation(advanced.preview.priceSnapshot, true, language)
      : advanced.priceOnly ? createSmsBookingQuotePresentation(advanced.priceOnly.preview.priceSnapshot, false, language) : null;
    // Owner, 2026-12-08 (sales v3): Instinct leads the conversation. When it tried to book or price and LeadFlow couldn't
    // (details still missing, or the customer's agreement didn't check out), nothing is sent: Instinct is told why and answers
    // the same message again, once, in its own words.
    const feedback = smsLeadflowFeedback(advanced, update.action) ?? (regularConflict() ? regularVisitFeedback(advanced.state.fields.serviceId, priceOptions!.regularVisitService!) : null);
    if (advanced.bookingBlocked) console.warn(`[SmsBookingQuote] booking not made for session ${binding.sessionId}: ${advanced.bookingBlocked}`);
    // Last resort only: after being told, Instinct still tried to book or price without what that needs (or its second
    // answer couldn't be had). Its words were written for a booking or a price that isn't coming, so the existing plain
    // question (or the price with an offer to book) is sent instead.
    const finish = (): SmsBookingQuoteReplyPlan => {
      const missingQuestion = createSmsBookingQuoteMissingQuestion(advanced, update.action, language);
      const offerInstead = (advanced.bookingBlocked || regularBlocked) && advanced.priceOnly && missingQuestion === null ? BOOKING_OFFER_TEXT[language] : null;
      // The first cleaning booked, regular visits of another service: staff set those up (owner, 2026-12-13).
      leadExtraTask = priceOptions?.regularVisitService && advanced.action === "link" && advanced.input !== null && advanced.state.fields.serviceId
        ? regularServiceTask(advanced.state.fields.serviceId, priceOptions.regularVisitService, priceOptions.regularVisitFrequency) : null;
      qualityLabel = output.qualityComplaint; followUpLabel = output.leadFollowUp; askTeam = output.askTeamForEta === true; handled = { confirm: output.confirmAppointment === true, arrivedJob: output.cleanerArrivedJob?.trim() || null };
      return withDroppedNote({ ...plan, replyText: missingQuestion ?? offerInstead ?? plan.replyText,
        smsBookingQuote: { previous, update, originalConversation: conversation, quoteTextTemplate: presentation,
          ...(missingQuestion !== null ? { missingQuestionLanguage: language } : {}), ...(priceOptions ? { priceOptions } : {}) } }, dropped, binding.inboundText);
    };
    if (feedback && leadflowFeedback === null) {
      console.info(`[SmsBookingQuote] ${feedback.notDone} not done for session ${binding.sessionId} (${feedback.reason}); Instinct answers again`);
      leadflowFeedback = feedback; request = undefined;
      try { return await operation(); }
      catch (error) {
        if (options.signal?.aborted) throw error;
        console.warn(`[SmsBookingQuote] second answer unavailable for session ${binding.sessionId}; last-resort text used`, { error: error instanceof Error ? error.name : "unknown" });
        return finish();
      }
    }
    if (feedback) console.warn(`[SmsBookingQuote] ${feedback.notDone} still not possible after feedback for session ${binding.sessionId}; last-resort text used`);
    return finish();
    } catch (error) {
      // A quote update that can't be used is left out; the reply still goes out (owner, 2026-12-02).
      if (options.signal?.aborted) throw error;
      qualityLabel = output.qualityComplaint; followUpLabel = output.leadFollowUp; askTeam = output.askTeamForEta === true; handled = { confirm: output.confirmAppointment === true, arrivedJob: output.cleanerArrivedJob?.trim() || null };
      const code = error instanceof Error ? error.message.slice(0, 60) : "unknown";
      console.warn("[SmsBookingQuote] quote update left out; reply kept", { code });
      // Owner, 2026-12-08: when a quote was asked for, its promise is not sent; the customer gets the holding text instead.
      const promised = update.action === "quote" || update.action === "link";
      return withDroppedNote(promised ? withoutQuotePromise(plan) : plan, [...dropped, quoteNotSentNote(code)], binding.inboundText);
    }
    };
    const generated = await recovery.run(operation);
    // New customers (owner, 2026-12-13): a reply saying the team will look into something always has a staff task, and a task
    // the same as one already open for this conversation isn't added twice. The reply text is never changed.
    const result = lead ? leadTasks(generated, binding, records, leadExtraTask) : generated;
    reportQualityComplaint(qualityLabel, binding, options.onQualityComplaint);
    reportEtaRequest(askTeam, records, binding, options.onEtaRequest);
    reportHandledWork(handled, records, binding, result.task !== null, options.onHandledWork);
    reportLeadFollowUp(followUpLabel, records, binding, options.onLeadFollowUp);
    return result;
  };
}

/** The Thumbtack details for Instinct's view of the quote (the same ones LeadFlow puts into it). */
function thumbtackDetails(request: unknown): Record<string, unknown> {
  const facts = thumbtackQuoteFacts(typeof request === "string" ? request : null);
  const details = Object.fromEntries(Object.entries(facts).map(([key, fact]) => [key, fact!.value]));
  return Object.keys(details).length ? { thumbtackRequestDetailsInQuote: details } : {};
}

/** Told to Instinct once when it tried to book regular visits of the first cleaning's service although they will be another. */
function regularVisitFeedback(first: string | undefined, regular: SalesServiceId): SmsLeadflowFeedback {
  const firstName = SERVICE_LABEL[first as SalesServiceId] ?? "first";
  return { notDone: "booking", stillNeeded: [], instruction: LEADFLOW_FEEDBACK_INSTRUCTION,
    reason: `the first cleaning is ${firstName} but the regular visits will be ${SERVICE_LABEL[regular]}. LeadFlow books only the first cleaning: `
      + `set recurrence to one-time (citing the customer's message about the first cleaning), keep regularVisitService and regularVisitFrequency, and `
      + `tell the customer our team will set up their regular ${SERVICE_LABEL[regular]} visits.` };
}

/** Leads only, after the reply plan is final: the staff-task safety net and duplicate check (never changes the reply text). */
function leadTasks(plan: SmsBookingQuoteReplyPlan, binding: ClaudeCustomerSmsGenerationBinding, records: SmsCustomerRecords | undefined,
  extra: { title: string; item: string } | null): SmsBookingQuoteReplyPlan {
  try {
    const open = (records?.openStaffTasks ?? []).map(task => task.title);
    const { plan: next, added, duplicateDropped } = withLeadStaffTask(plan, binding.inboundText, open, extra);
    if (added) console.info(`[LeadSales] staff task added for session ${binding.sessionId}: ${next.task?.title ?? ""}`);
    if (duplicateDropped) console.info(`[LeadSales] same task already open for session ${binding.sessionId}; not added again`);
    return { ...plan, task: next.task };
  } catch { return plan; }
}

/** The ask goes ahead only when today's status (read by LeadFlow, not the AI) allows it. Never alters the reply plan. */
function reportEtaRequest(asked: boolean, records: SmsCustomerRecords | undefined, binding: ClaudeCustomerSmsGenerationBinding,
  onEtaRequest: SmsBookingQuoteGenerationOptions["onEtaRequest"]): void {
  if (!asked) return;
  try {
    const askTeam = (records?.bookingContext?.todayArrival as { askTeam?: unknown } | undefined)?.askTeam;
    if (askTeam !== "allowed" && askTeam !== "already_asked") { console.warn(`[InstinctETA] ETA ask ignored for session ${binding.sessionId}: today's status says ${String(askTeam ?? "no cleaning today")}`); return; }
    onEtaRequest?.(binding);
  } catch { /* the reply plan is already final and is returned unchanged */ }
}

/** Acted on only when LeadFlow showed the matching record (a cleaner's jobs today, a pending confirmation). Never alters the plan. */
function reportHandledWork(flags: { confirm: boolean; arrivedJob: string | null }, records: SmsCustomerRecords | undefined,
  binding: ClaudeCustomerSmsGenerationBinding, staffTask: boolean, onHandledWork: SmsBookingQuoteGenerationOptions["onHandledWork"]): void {
  try {
    const cleanerToday = records?.bookingContext?.cleanerToday as { jobs?: Array<{ jobKey?: unknown }> } | undefined;
    const confirmation = Boolean(records?.bookingContext?.appointmentConfirmation);
    const arrivedJobKey = flags.arrivedJob && cleanerToday?.jobs?.some(job => job.jobKey === flags.arrivedJob) ? flags.arrivedJob : null;
    if (flags.arrivedJob && !arrivedJobKey) console.warn(`[InstinctHandled] arrival ignored for session ${binding.sessionId}: ${flags.arrivedJob} isn't one of the cleaner's jobs today`);
    if (flags.confirm && !confirmation) console.warn(`[InstinctHandled] confirmation ignored for session ${binding.sessionId}: no pending confirmation was shown`);
    const confirmAppointment = flags.confirm && confirmation;
    if (!cleanerToday && !confirmAppointment) return;
    onHandledWork?.({ cleanerText: Boolean(cleanerToday), confirmAppointment, arrivedJobKey, staffTask }, binding);
  } catch { /* the reply plan is already final and is returned unchanged */ }
}

/** Lead follow-ups: checked independently, for leads only. Never throws and never alters the returned reply plan. */
function reportLeadFollowUp(label: unknown, records: SmsCustomerRecords | undefined, binding: ClaudeCustomerSmsGenerationBinding,
  onLeadFollowUp: SmsBookingQuoteGenerationOptions["onLeadFollowUp"]): void {
  try {
    if (label === undefined || label === null) return;
    if (isExistingCustomer(records)) { console.warn(`[LeadFollowUp] note ignored for session ${binding.sessionId}: not a lead`); return; }
    const { note, dropped } = validateLeadFollowUpNote(label, binding.inboundText);
    if (dropped) console.warn(`[LeadFollowUp] note ignored for session ${binding.sessionId} (${dropped}); reply unaffected`);
    if (note) onLeadFollowUp?.(note, binding);
  } catch { /* the reply plan is already final and is returned unchanged */ }
}

/** Independent validation of the optional label. Never throws and never alters the returned reply plan. */
function reportQualityComplaint(label: unknown, binding: ClaudeCustomerSmsGenerationBinding,
  onQualityComplaint: SmsBookingQuoteGenerationOptions["onQualityComplaint"]): void {
  try {
    const { complaint, dropped } = validateSmsQualityComplaint(label, binding.inboundText);
    if (dropped) console.warn(`[quality-incident] SMS complaint label ignored (${dropped}); reply unaffected`);
    if (complaint && onQualityComplaint) onQualityComplaint(complaint, binding);
  } catch { /* the reply plan is already final and is returned unchanged */ }
}
