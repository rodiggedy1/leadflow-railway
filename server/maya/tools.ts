/**
 * Maya's tools in Command Chat (owner-approved 2026-12-19). Every tool calls a function LeadFlow already uses; nothing here
 * is a new way to text, book or change anything:
 * - lookups: booking search (Booking CRM), everything Instinct reads for a customer, their upcoming LeadFlow visits, the
 *   Day Board's cleanings for a date, the salesperson's price tool, the open tasks;
 * - texting a customer: the Command Chat "text client" path (customer service line, added to the conversation). Texts she
 *   sends are AI texts, so they don't pause Instinct (owner-approved recommendation 1);
 * - a booking change: Instinct's own path (a task with the change, then LeadFlow AI makes it, checks it, tells the team and
 *   texts the customer the confirmation). Staff asked for it, so the "make booking changes automatically" switches don't
 *   stop it; a team reassignment stays on the task card for staff (as for Instinct);
 * - a new booking: the salesperson's booking (booking + payment link) and its "You're booked" text;
 * - the booking payment link text, the Get ETA, tasks (create, claim, tick an item, mark done) and office notes.
 * No card charges or refunds (owner-approved recommendation 4): there is no tool for them.
 * - calls (owner-approved 2026-12-19, "not just maya, any agent"): a cleaner's number from the cleaner profiles, and a call
 *   with the AI Caller the AI Calls page uses; the teammate comes back with the result (./calls).
 * - reminders and team texts (owner-approved 2026-12-19): a reminder is an ordinary ops_reminders row (the every-minute
 *   job posts it, the board popup shows it to the person); a team is found by name among the active teams ("Alba" = "Team
 *   Alba") with the phone and language Settings → Team phones uses, and texted the way staff text a team from Command
 *   Chat (customer service line, added to the team's text conversation). Only when someone in the chat asked.
 * - plans for multi-step requests (owner-approved 2026-12-19, ./plans): the teammate writes the steps as a checklist and
 *   asks for the OK (nothing else is done in that turn), then does them and ticks each one off; a call in a running plan
 *   wakes the teammate with the result so they carry on.
 * - morning duties (owner-approved 2026-12-19, ./morning): what the team makes the teammate responsible for, checked every
 *   morning and reported in its chat and out loud on Home.
 * - team call-outs (owner-approved 2026-12-20, every agent): team_availability reads the list behind Command Chat's
 *   team-availability alert (listTeamAvailabilityNotes): cleaners' texts about being off, available or starting late. Read-only.
 * - payments check (owner-approved 2026-12-20, every agent, ./paymentsCheck): card holds today, uncharged cleanings of the
 *   two days before, declined payments today/tomorrow, missing or expiring cards tomorrow, and charge discrepancies of the
 *   last 3 days, from LeadFlow's own records. Read-only: never calls Stripe, never holds, charges or texts.
 * - quality check (owner-approved 2026-12-20, every agent, ./qualityCheck): complaints, low ratings, team requests and
 *   call-outs for tomorrow, and team trends, from LeadFlow's own records. Read-only: never texts, assigns or changes.
 * - sales check (owner-approved 2026-12-20, every agent, ./salesCheck): leads to call or answer, missed calls, unclaimed
 *   leads, callbacks and follow-ups due, calls due, finished call plans, booking links not finished, quiet leads,
 *   yesterday's results and lost leads, with the Command chat lead list's own rules. Read-only: never texts, calls,
 *   claims or changes a lead.
 * - HR check (owner-approved 2026-12-20, every agent, ./hrCheck): hiring (new applications, interviews done and waiting,
 *   interviews scheduled, stuck applicants, missing requirements, hiring numbers) and payroll (unpaid cleanings, $0 pay,
 *   pay adjustments, pay % changes, pay totals, pay changed after the cleaning was done), with the Payroll page's own
 *   numbers. Read-only: never texts, moves an applicant or changes pay.
 * - timers (owner-approved 2026-12-20, ./timers): "if you don't hear a response in 5 minutes call the person". The
 *   teammate sets a timer on their own reply; when it's due they're woken with what to check and decide for themselves.
 * - closing a task for someone (owner-approved 2026-12-20): "tell agents to close out a task for me and the agent assigns
 *   me to the task and marks it done". complete_task with forPerson puts the task in that person's name (taking it over
 *   from whoever had it, and saying so) and marks it done, with a note that the teammate closed it for them.
 * - pages by board (owner-approved 2026-12-21, ./pageAccess): each board's teammates get the read tools for that board's
 *   pages (every board: Bookings, Customers, Inbox, Calls, Emails; Command Chat: everything). Actions are unchanged.
 * - bookings_report and metrics_report (owner-approved 2026-12-21): new bookings for any days with the Metrics page's own
 *   "booked" count (getUnifiedBookingDetails), and the Metrics page overview (metricsOverview). Read-only.
 * - board_history (owner-approved 2026-12-21, ./boardMemory): search the board's whole history. Read-only.
 */
import { felixSwitch, isFelix } from "./felixPause";
import { isMoneyStep, isMoneyText } from "./cardDuty";
import { moneySettled, saidByPerson, stepsHandled, stillOpenNote, type Handled } from "./handledByPerson";
import { CARD_SEND_TOOLS, WAIT_ONLY_ON_CARD, withWaitForOk } from "./cardSends";
import type Anthropic from "@anthropic-ai/sdk";
import type { ChatRow, MayaPostDeps, MayaToolResult, MayaToolRunner, Teammate } from "./chat";
import { sentText } from "./sentText";
import { turnMs } from "./cardBrief";
import type { startAgentCall } from "./calls";
import { matchTeams, personNamed, reminderOwnerKey, reminderTime, reminderWhen } from "./remindersAndTeams";
import { activePlanFor, afterCallNote, cleanSteps, savePlan, tickPlan, type AgentPlan, type PlanStepStatus } from "./plans";
import { loadDuties, MORNING_TIME_LABEL, saveDutyChange } from "./morning";
import { BOARD_TEAM_ROSTER } from "../../shared/boardTeams";
import { documentsMedia, MAX_DOCUMENTS_PER_MESSAGE, storeDocument, type DocumentStore, type StoredDocument } from "./documents";
import type { InvoiceAutomationDeps } from "../invoiceSchedules";
import type { InvoiceExistingSummary } from "../../shared/payableInvoice";
import { cleanCardPicks, MAX_CARDS, SHOW_RECORDS_TOOL, type CardPick } from "./meetingCards";
import { AGENT_TIMER_MAX_DAYS, cancelTimer, easternTime, messagesWithWaitingTimers, newTimer, timersFromMetadata, type AgentTimer } from "./timers";
import { allowedHrChecks, boardPages, notOnBoard, toolAllowed, toolsForBoard } from "./pageAccess";
import { BOOKING_NOTES_TOOL, SCHEDULE_WEEK_TOOL } from "./pageReaders";
import { CALLS_LIST_TOOL, EMAILS_LIST_TOOL, INBOX_LIST_TOOL, INVOICES_LIST_TOOL, PAYROLL_REPORT_TOOL } from "./pageReadersB";
import { DAY_TEXTS_TOOL } from "./dayTexts";
import { ATTACH_PHOTOS_TOOL, CLEANING_PHOTOS_TOOL, PHOTO_PAGE_LINK_TOOL, type CleaningPhotosMetadata } from "./cleaningPhotos";
import { SHOW_REPORT_TOOL, type Report, type ReportLookup } from "./reportCard";
import { BOARD_HISTORY_TOOL, searchBoardHistory } from "./boardMemory";
import { EMAIL_CUSTOMER_TOOL, emailCustomer } from "./emailCustomer";
import { createRecipientCheck, stillVerified, type RecipientCheck, type RecipientDeps } from "./recipientCheck";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Who Maya is on tasks, notes and booking records. */
export const MAYA_ACTOR = { id: "maya-ai", name: "Maya" } as const;
/** The source id prefix on tasks and booking changes Maya makes (one per Command Chat message and action). */
export const MAYA_SOURCE_PREFIX = "maya-chat:";

const phoneProp = { type: "string", description: "The customer's phone number (any format)." };
/** Recipient check (owner-approved 2027-01-01, ./recipientCheck): who an action is for, so LeadFlow can check the number or
 * email is theirs. Never invent a number or email: it is refused unless it is on their LeadFlow record or the team gave it. */
const recordProp = { type: "string", description: "Their LeadFlow record key from find_customer, schedule_for_day or upcoming_visits (for example booking:123 or leadflow:job:456): LeadFlow reads the number or email from the record and checks it is theirs (the phone can then be left out). Give it, or their name." };
const nameProp = { type: "string", description: "Their name (LeadFlow checks the number is theirs)." };
/** A PDF titled as a proposal, quote or estimate: always make_proposal instead (owner, 2026-12-30). */
export const PROPOSAL_WORDS = /\b(proposals?|quotes?|quotations?|estimates?)\b/i;
/** Owner, 2026-12-19: Maya never texts a customer unless the team told her to. Off unless set to true. */
const TEXT_CUSTOMER_PROP = { type: "boolean", description: "true ONLY when the person in the chat told you to text, tell or let the customer know. Otherwise leave it out: the customer is not texted." };
const withTextCustomer = (schema: Anthropic.Tool["input_schema"]): Anthropic.Tool["input_schema"] =>
  ({ ...schema, properties: { ...(schema.properties as Record<string, unknown> ?? {}), textCustomer: TEXT_CUSTOMER_PROP } }) as Anthropic.Tool["input_schema"];
const string = (description: string) => ({ type: "string", description });
const integer = (description: string) => ({ type: "integer", description });

/** read_customer's section and since (AI cost Phase 1, owner-approved 2026-12-31). `answer` null: the whole answer, as always. */
export function readCustomerPart(input: Record<string, unknown>, whole: { customerName: string | null; first: Record<string, unknown>; originalConversation: unknown }):
  { answer: Record<string, unknown> | null } | { error: string } {
  const section = typeof input.section === "string" && input.section.trim() ? input.section.trim() : "everything";
  if (!["everything", "conversation", "records"].includes(section)) return { error: "section is everything, conversation or records." };
  const since = typeof input.since === "string" ? input.since.trim() : "";
  if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) return { error: "Give since as YYYY-MM-DD." };
  if (section === "everything" && !since) return { answer: null };
  const turns = Array.isArray(whole.originalConversation) ? whole.originalConversation as Array<Record<string, unknown>> : [];
  // From that New York day on; a message without a time is kept.
  const day = (turn: Record<string, unknown>) => { const ms = turnMs(turn); return ms === null ? null : new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" }); };
  const kept = since ? turns.filter((turn) => { const on = day(turn); return on === null || on >= since; }) : turns;
  const before = typeof whole.first.earlierMessagesOmitted === "number" ? whole.first.earlierMessagesOmitted : 0;
  const { earlierMessagesOmitted: _omitted, ...rest } = whole.first;
  const conversation = { ...(before + turns.length - kept.length > 0 ? { earlierMessagesOmitted: before + turns.length - kept.length } : {}), originalConversation: kept };
  if (section === "records") return { answer: { customerName: whole.customerName, records: whole.first } };
  if (section === "conversation") return { answer: { customerName: whole.customerName, records: { currentLocalDate: rest.currentLocalDate, currentLocalTime: rest.currentLocalTime, contact: rest.contact, ...conversation } } };
  return { answer: { customerName: whole.customerName, records: { ...rest, ...conversation } } };
}

export function mayaToolDefinitions(bookingSchema: Anthropic.Tool["input_schema"], priceSchema: Anthropic.Tool["input_schema"]): Anthropic.Tool[] {
  return [
    { name: "find_customer", description: "Search bookings and customers by name, phone, email, address or booking number (the Booking CRM search). Use it to find who someone means.",
      input_schema: { type: "object", properties: { query: string("What to search for.") }, required: ["query"] } },
    { name: "read_customer", description: "Everything Instinct reads for this customer: saved contact, the whole text conversation, bookings, visits, customer card, today's live status, open tasks, the quote in progress and the salesperson's memory. Read what the question needs: for a door code, access, parking, times or the team, booking_notes or upcoming_visits answer it; read this when you need their conversation or history (billing, payments, prices, a complaint, rebooking), or before you act for a customer whose records you haven't seen. Nothing in it is ever off limits. Optional: section \"conversation\" for only the text conversation, or \"records\" for everything but it; since (YYYY-MM-DD, New York) for only the messages from that day on.",
      input_schema: { type: "object", properties: { phone: phoneProp,
        section: { type: "string", enum: ["everything", "conversation", "records"], description: "Which part (optional; everything when left out)." },
        since: string("Only the conversation's messages from this day on, YYYY-MM-DD New York time (optional; the older ones are counted in earlierMessagesOmitted).") }, required: ["phone"] } },
    { name: "upcoming_visits", description: "The customer's upcoming LeadFlow cleanings (booking id, booking number, date, time or arrival window, service, address, team).",
      input_schema: { type: "object", properties: { phone: phoneProp }, required: ["phone"] } },
    { name: "schedule_for_day", description: "Every cleaning on the Day Board for one date (customer, time, service, team, status).",
      input_schema: { type: "object", properties: { date: string("YYYY-MM-DD (New York time).") }, required: ["date"] } },
    { name: "get_price", description: "The price of a cleaning (the salesperson's price tool).", input_schema: priceSchema },
    { name: "open_tasks", description: "Open customer tasks (not done yet): id, title, customer, who claimed it, and its items. With a phone, only that customer's; without one, everyone's.",
      input_schema: { type: "object", properties: { phone: string("A customer's phone, for only their open tasks (optional).") } } },
    { name: "text_customer", description: "Text a customer from the customer service line, only when the person in the chat told you to. The text is added to their conversation. Make sure you have the right person first. When the same message goes to several customers (for example \"text everyone booked on the 25th\"), use group_text with who \"customers\" instead: one card, each customer gets it once. A message that's different for each customer (their own time, address or details) is texted one by one with this tool, as many customers as needed.",
      input_schema: { type: "object", properties: { phone: phoneProp, customerName: string("Their name (LeadFlow checks the number is theirs)."), record: recordProp, text: string("The text, written the way Instinct texts customers.") }, required: ["text"] } },
    EMAIL_CUSTOMER_TOOL,
    { name: "change_booking", description: "Change a customer's upcoming LeadFlow cleaning the way Instinct does (reschedule, cancel, skip, instructions or extras, book the same cleaning again, or a team request). LeadFlow makes the change, checks it and tells the team. The customer is texted the confirmation only with textCustomer true. A team switch (reassign_team with the new team's name in teamName, scope visit for that cleaning or future for it and every later one) is made only when a person in the chat asked for it; LeadFlow first checks the team is an active team and isn't marked off that day. Otherwise it's left on the task card for staff. Add preferredTeam true when the customer's preferred team should change too. The result says what was done and what is left.",
      input_schema: { type: "object", properties: {
        phone: phoneProp, customerName: nameProp, record: recordProp,
        title: string("Short task title, for example \"Reschedule Friday's cleaning to Monday\"."),
        bookingAction: { type: "object", description: "The change, in Instinct's bookingAction format (type, visitDate, newDate, newTime, scope, instructions, extras, teamName, shortGapConfirmed). evidenceQuote: the words from the team's request.", additionalProperties: true },
        textCustomer: TEXT_CUSTOMER_PROP,
      }, required: ["title", "bookingAction"] } },
    // Preferred team (owner-approved 2026-12-25, "Approve team plan"): saved on the customer's LeadFlow booking; moves nothing.
    { name: "preferred_team", description: "Save, change or clear a customer's preferred team on their LeadFlow booking (shown beside the assigned team, on the schedule and in the morning check). It never moves a cleaning: to switch the team on the schedule use change_booking (reassign_team).",
      input_schema: { type: "object", properties: { phone: phoneProp, customerName: nameProp, record: recordProp,
        team: string("The team's name, \"last\" for the team on their last cleaning, or \"none\" to clear it."),
        said: string("The words the preference comes from (the customer's or the team's), if any.") }, required: ["team"] } },
    // Don't-send teams (owner, 2026-12-25: "if staff asks a teammate the teammate should add the don't send tag in booking crm").
    { name: "dont_send_team", description: "Add a team the customer doesn't want sent again to their LeadFlow booking: the don't-send tag in Booking CRM, also shown on the schedule and in the morning check. Use it whenever the customer or the team asks not to send a team again; remove true takes it off. It never moves a cleaning: to switch the team on the schedule use change_booking (reassign_team).",
      input_schema: { type: "object", properties: { phone: phoneProp, customerName: nameProp, record: recordProp,
        team: string("The team's name, or \"last\" for the team on their last cleaning."),
        remove: { type: "boolean", description: "true to take the team off their don't-send list." },
        said: string("The words it comes from (the customer's or the team's), if any.") }, required: ["team"] } },
    // Emergency mode (owner-approved 2026-12-25): a team can't work today (car broke down, can't come in).
    { name: "team_emergency", description: "Start emergency mode when someone tells you a team can't make it to one or more of today's jobs, for any reason (car broke down, sick, family emergency, stuck, just can't make it). LeadFlow checks with that team which of today's jobs they can't make (or takes the jobs you give in jobIds), texts those customers that we're sorting it out, offers the jobs to the other teams working today, gives each job to the first team that takes it, and tells the customer. Its card in Command Chat shows how it's going. Only when a person in the chat said the team can't work; one emergency per team per day.",
      input_schema: { type: "object", properties: { team: string("The team's name (\"Rosa\" works for \"Team Rosa\")."),
        reason: string("What happened, in a few words (for example \"car broke down\")."),
        jobIds: { type: "array", items: { type: "integer" }, description: "Only if the person said which jobs: the LeadFlow job ids (from schedule_for_day). Leave it out to ask the team." } },
        required: ["team", "reason"] } },
    { name: "book_cleaning", description: "Book a new cleaning for a customer (the salesperson's booking: the booking and its payment link; the \"You're booked\" text goes to the customer only with textCustomer true). Only when the team asks you to book it and you have the details.",
      input_schema: withTextCustomer(bookingSchema) },
    { name: "send_payment_link", description: "Text the customer the secure link to add or update the card for a LeadFlow booking, only when the person in the chat told you to send it.",
      input_schema: { type: "object", properties: { bookingId: integer("The LeadFlow booking id (from upcoming_visits)."), customerName: string("Who it is for (LeadFlow checks the booking is theirs)."), text: string("Optional: your own text; it must contain {link} where the link goes.") }, required: ["bookingId"] } },
    { name: "get_eta", description: "Ask today's team for their arrival time for this customer's cleaning (the Get ETA). With textCustomer true the customer is texted the team's answer; otherwise the answer goes on the Get ETA card for staff.",
      input_schema: { type: "object", properties: { phone: phoneProp, customerName: nameProp, record: recordProp, textCustomer: TEXT_CUSTOMER_PROP }, required: [] } },
    { name: "create_task", description: "Create a task card for a customer in Command Chat (for something a person has to do).",
      input_schema: { type: "object", properties: { phone: phoneProp, customerName: nameProp, record: recordProp, title: string("Task title."), items: { type: "array", items: { type: "string" }, description: "The steps (at least one)." } }, required: ["title", "items"] } },
    { name: "claim_task", description: "Claim a task (it becomes yours).", input_schema: { type: "object", properties: { taskId: integer("Task id.") }, required: ["taskId"] } },
    { name: "complete_task_item", description: "Tick one item of a task as done.", input_schema: { type: "object", properties: { taskId: integer("Task id."), itemId: string("Item id, for example item-1.") }, required: ["taskId", "itemId"] } },
    { name: "complete_task", description: "Mark a task done (claims it first if nobody has). The id of another card on the board works too, with forPerson, when that person says it's handled. When they covered only some of its steps, give items: only those are ticked and the task stays open. A general \"I handled it\" never settles a refund, charge, fee or credit: ask what was decided. When someone asks you to close out or mark done a task for them (or for someone else on the team), give forPerson: the task goes in that person's name and is marked done, with a note that you closed it for them. If someone else had claimed it, it's taken over from them and the result says who had it: tell the person who asked.",
      input_schema: { type: "object", properties: { taskId: integer("Task id."), note: string("What was done."),
        forPerson: string("Optional: who it is closed out for, by name (\"me\" means the person who asked you). Leave empty to close it as yourself."),
        items: { type: "array", items: { type: "string" }, description: "Optional: the ids of the only steps they covered, for example item-1." },
        whole_card: { type: "boolean", description: "With forPerson on a task with several open steps: true only when they said all of it is done." } }, required: ["taskId"] } },
    { name: "add_note", description: "Add an office note to a LeadFlow booking.", input_schema: { type: "object", properties: { bookingId: integer("The LeadFlow booking id."), text: string("The note.") }, required: ["bookingId", "text"] } },
    { name: "find_team_member", description: "Find a cleaner by name: their full name, phone number and language (the cleaner profiles).",
      input_schema: { type: "object", properties: { name: string("The name, or part of it.") }, required: ["name"] } },
    { name: "call_person", description: "Call a person (customer, cleaner or team) with the AI caller, only when the person in the chat asked you to. Say what the call should tell them. The call starts right after your reply is posted and runs in the background: when it ends you post what happened here, with the recording and transcript, tagging the person who asked. So just say you're calling.",
      input_schema: { type: "object", properties: {
        phone: string("Their phone number (any format; +country code for numbers outside the US)."),
        personName: string("Their name (LeadFlow checks the number is theirs)."),
        record: recordProp,
        about: string("A few words on what the call is about, for example \"the team running late today\"."),
        instructions: string("What the caller should tell them or ask, in full."),
        who: { type: "string", enum: ["customer", "cleaner"], description: "customer, or cleaner (a cleaner or a team)." },
        language: { type: "string", enum: ["en", "es"], description: "The call's language (en unless they speak Spanish)." },
      }, required: ["personName", "about", "instructions", "who"] } },
    { name: "set_reminder", description: "Set a reminder for someone on the team, when they ask you to remind them (or someone else) of something. At that time it pops up on their screen with your name and photo, and you post it here tagging them. Give either inMinutes or at. Times are New York time; the time of each message is shown in the chat.",
      input_schema: { type: "object", properties: {
        text: string("What to remind them, written to them, for example \"Call Casey Lark back about Tuesday's charge\"."),
        at: string("When, as \"YYYY-MM-DD HH:MM\" (24-hour, New York time)."),
        inMinutes: integer("Or: how many minutes from now."),
        forPerson: string("Who it is for, by name, if not the person who asked you."),
      }, required: ["text"] } },
    { name: "team_availability", description: "Cleaners calling out: what our cleaners texted the office in the last 14 days about being off (today or later), available again, or only able to start at a certain time, newest first. It is the same list as the team-availability alert at the top of Command Chat: who, when, what they said, what LeadFlow did or staff still need to do (for example cleanings to move), and whether staff still need to act. Read-only.",
      input_schema: { type: "object", properties: {} } },
    { name: "payments_check", description: "Check payments, from LeadFlow's own payment records (not Stripe; read-only: it never holds, charges or texts). Checks: card_holds (today's card appointments without a successful hold or charge), uncharged (completed cleanings of the two days before today that weren't charged; a day with more than 3 means the whole day wasn't charged; each one is still listed), declined (today's and tomorrow's appointments whose payment was declined: customer, amount, how long outstanding), missing_cards (tomorrow's card appointments without a usable card, or a card that expires before the cleaning), discrepancies (charges of the last 3 days: two charges for one appointment, the same customer charged the same amount twice within 24 hours, a charge different from the appointment's price, more collected than the price). Leave checks empty for all five. Customers still billed through Launch27 are charged in Launch27 and only counted.",
      input_schema: { type: "object", properties: { checks: { type: "array", items: { type: "string", enum: ["card_holds", "uncharged", "declined", "missing_cards", "discrepancies"] },
        description: "Which checks to run. Empty or left out: all five." } } } },
    { name: "quality_check", description: "Check quality, from LeadFlow's own records (complaints recorded from texts, calls, emails, ratings and cleaner sign-offs; the schedule; notes; texts; the published team leaderboard). Read-only: it never texts, assigns or changes anything. Checks: new_complaints (complaints of the last 24 hours: who, what they said, the team, and whether we texted them since or a reclean/refund is recorded), open_complaints (still open after 48 hours with no reclean and no refund), complaint_customers_tomorrow (customers who complained in the last 60 days and have a cleaning tomorrow), low_ratings (1-3 star ratings given yesterday with no text from us since), requested_team (today's or tomorrow's notes ask for a team that isn't assigned, or a customer's saved preferred team isn't the team assigned in the next 7 days), avoided_team (today's or tomorrow's notes ask not to send the team that is assigned, or a team the customer is tagged don't send is assigned in the next 7 days), same_team_after_complaint (the team a customer complained about in the last 90 days is with them today or tomorrow), called_out_team (a team marked off today or tomorrow still has cleanings that day), first_time_low_team (a first-time customer today or tomorrow is with one of the 3 lowest-scoring teams of the latest published leaderboard week), team_trends (teams with 2 or more complaints in 7 days, and the 3 lowest scores). Leave checks empty for all ten.",
      input_schema: { type: "object", properties: { checks: { type: "array", items: { type: "string", enum: ["new_complaints", "open_complaints", "complaint_customers_tomorrow", "low_ratings", "requested_team", "avoided_team", "same_team_after_complaint", "called_out_team", "first_time_low_team", "team_trends"] },
        description: "Which checks to run. Empty or left out: all ten." } } } },
    { name: "sales_check", description: "Check sales leads, from LeadFlow's own records (lead conversations from every source: website quotes, web forms, Thumbtack, Bark, Yelp, email, texts and calls; lead calls and their results; follow-up dates; booking links; quote records), with the same rules as the Command chat lead list. Read-only: it never texts, calls, claims or changes a lead. Checks: new_not_called (leads of the last 14 days not called yet, and whether we texted them; website quotes with no conversation are listed here too), waiting_on_us (the customer texted last and nobody answered), missed_calls (the lead called us, nobody picked up and nobody called back), unclaimed (open leads nobody on staff claimed), follow_ups_due (callbacks and follow-ups due today, and overdue ones), calls_due (calls 2 to 5 of the call plan due today), call_plan_finished (5 calls or 7 days and never reached), started_paying (opened the booking link and started paying but didn't finish), quiet_after_link (got the booking link, no booking and no answer since), quiet_after_price (got the price, never answered), yesterday_results (yesterday's new leads by source, how many booked or were lost, the booking rate, and every lead booked yesterday), lost_leads (leads of the last 7 days that are lost or not interested, with the reason). Leave checks empty for all twelve.",
      input_schema: { type: "object", properties: { checks: { type: "array", items: { type: "string", enum: ["new_not_called", "waiting_on_us", "missed_calls", "unclaimed", "follow_ups_due", "calls_due", "call_plan_finished", "started_paying", "quiet_after_link", "quiet_after_price", "yesterday_results", "lost_leads"] },
        description: "Which checks to run. Empty or left out: all twelve." } } } },
    { name: "hr_check", description: "Check hiring and payroll, from LeadFlow's own records (the hiring pipeline: applications, AI interview results, scheduled interviews and the applicant's answers; payroll exactly as the Payroll page works it out, pay adjustments, the pay % history and the team app's completed cleanings). Read-only: it never texts, moves an applicant or changes pay. Applicants' phone numbers, emails and addresses are left out. Hiring checks: new_applications (applications of the last 24 hours, with the AI score and summary and their answers), waiting_on_decision (finished the AI interview but nobody moved them on yet), interviews_scheduled (interviews today and tomorrow), stuck_applicants (applied 3 to 30 days ago and never did the AI interview), missing_requirements (applicants of the last 30 days who said No to bank account, work authorization or background-check consent), hiring_numbers (applications in the last 7 days and how many people are at each step now). Payroll checks (this pay week and last, Sunday to Saturday): unpaid_cleanings (cleanings up to today that won't be paid: no team, unassigned, or no payout profile), zero_pay ($0 or negative pay), pay_adjustments (added yesterday), pay_percent_changes (made yesterday), pay_totals (pay per team, this pay week so far and last pay week), pay_changed_after_done (cleanings the team marked complete that then dropped off payroll, moved to another team, lost their team, or changed on a later day with no staff, customer, AI or team change recorded; the old amount isn't saved, so it can't be shown). Leave checks empty for all twelve.",
      input_schema: { type: "object", properties: { checks: { type: "array", items: { type: "string", enum: ["new_applications", "waiting_on_decision", "interviews_scheduled", "stuck_applicants", "missing_requirements", "hiring_numbers", "unpaid_cleanings", "zero_pay", "pay_adjustments", "pay_percent_changes", "pay_totals", "pay_changed_after_done"] },
        description: "Which checks to run. Empty or left out: all twelve." } } } },
    { name: "ratings", description: "Every star rating customers gave, 1 to 5, on cleanings in the dates you choose (default yesterday), from LeadFlow's own visit records: the customer portal review (stars, the tags they picked and what they wrote) and ratings texted back or given on the tracker page (the same records Metrics counts). Read-only: it never texts or changes anything. Returns the count, the average and how many of each star, overall and per team, and each rating (customer, phone, stars, cleaning date, team, tags, comment), newest first; every rating in the dates is listed. Dates are cleaning dates. For 1-3 stars nobody followed up on, use quality_check low_ratings.",
      input_schema: { type: "object", properties: { from: { type: "string", description: "First cleaning date, YYYY-MM-DD. Left out: yesterday." },
        to: { type: "string", description: "Last cleaning date, YYYY-MM-DD. Left out: the same as from." },
        team: { type: "string", description: "Only this team's ratings. Left out: every team." } } } },
    { name: "find_team", description: "Find a cleaning team by name. People often say just the name (\"Alba\" means \"Team Alba\"). Returns each matching active team with its phone and language. Leave name empty to list every team. To find the team on a customer's cleaning, use upcoming_visits (or schedule_for_day) instead: each cleaning shows its team.",
      input_schema: { type: "object", properties: { name: string("The team's name, or part of it (with or without \"Team\").") } } },
    { name: "text_team", description: "Text a cleaning team (or one cleaner), only when the person in the chat asked you to. Give the team's name (\"Alba\" works for \"Team Alba\") or, for a single cleaner, their phone from find_team_member. For \"the team at Casey's\", first find the team on Casey's cleaning with upcoming_visits or schedule_for_day; if it could be two teams or no team is assigned, ask instead of guessing. Write the text in the team's language (from find_team). It goes from the customer service line, like a staff text from Command Chat, and shows in the team's text conversation. When the same message goes to several teams or cleaners, use group_text instead: one card, each gets it once. A message that's different for each team (their own jobs, times or addresses) is texted one by one with this tool, as many as needed.",
      input_schema: { type: "object", properties: {
        team: string("The team's name."),
        phone: string("Or: a cleaner's phone (from find_team_member)."),
        cleanerName: string("With phone: the cleaner's name (LeadFlow checks the number is theirs)."),
        text: string("The text."),
      }, required: ["text"] } },
    // Group texts (owner-approved 2026-12-23, ../groupTexts): the AI drafts, a person presses Send, a job sends.
    { name: "group_text", description: "Send ONE group text to many teams, cleaners or customers at once (for example \"text all teams working today\", \"ask every team if they can work Saturday\" or \"text every customer booked on Christmas\"), whenever the same message goes to several of them, however many. If each person needs a different message (their own time, address or jobs), don't use this: text them one by one with text_team or text_customer, with no limit. For customers set who to \"customers\": pick them by date (every customer with a cleaning that day, one text each even with two cleanings) or list them with their phones; they get the English text from the customer service line, and their answers come to Instinct as usual. When the person in the chat asked for it, it goes out as soon as your reply is posted: don't ask for an OK first. The card under your reply shows it sending (one text a second, each person once, with a Stop button), who got it and their answers (Yes / No / Other). On a card you picked up on your own, it stays a draft that a person sends from the card. Pick the people by date (everyone with a cleaning that day, from the schedule) or by team names, or every team. Write the English text, and the same text in Spanish for Spanish-speaking teams. {name} in the text becomes each team's or customer's first name.",
      input_schema: { type: "object", properties: {
        title: string("A few words for the card, e.g. \"Working tomorrow?\"."),
        text: string("The text in English."),
        text_es: string("The same text in Spanish, for Spanish-speaking teams. Left out: they get the English text."),
        date: string("Everyone with a cleaning on this date, YYYY-MM-DD (from the schedule, the same as schedule_for_day): their teams, or with who \"customers\" the customers."),
        teams: { type: "array", items: { type: "string" }, description: "Or: these teams by name. [\"all\"] means every active team." },
        who: { type: "string", enum: ["teams", "customers"], description: "Teams and cleaners (the default) or customers." },
        customers: { type: "array", items: { type: "object", properties: { name: string("The customer's name (LeadFlow checks the number is theirs)."), phone: phoneProp, record: recordProp }, required: ["phone"] },
          description: "With who \"customers\": these customers (or as well as everyone on date)." },
      }, required: ["title", "text"] } },
    { name: "plan_steps", description: "When a request has two or more things to do (for example: call a customer, then text the team what they said, then set a reminder), FIRST write the steps with this tool, before doing any of them. Then do nothing else this turn: your reply tells the person who asked that this is your plan and asks them to OK it (the checklist is shown under your reply, so don't repeat the steps). When they OK it, do the steps in order and tick each one off with tick_step. If they change something, write the plan again. A one-step request needs no plan.",
      input_schema: { type: "object", properties: {
        steps: { type: "array", items: { type: "string" }, description: "The steps in order, one short line each, for example \"Call Casey Lark: Team Alba is outside\", \"Text Team Alba what Casey says\", \"Remind Rohan at 4 to check it's done\"." },
      }, required: ["steps"] } },
    { name: "tick_step", description: "Tick off a step of your plan (its checklist updates for everyone): done once it's done; failed or skipped with a short note why; waiting while a call you started is under way (when the call ends you're told how it went and carry on with the next steps). If a step needs an answer from the person who asked, ask them and wait.",
      input_schema: { type: "object", properties: {
        step: integer("The step number (1 is the first)."),
        result: { type: "string", enum: ["done", "failed", "skipped", "waiting"], description: "What happened." },
        note: string("Optional: a few words, for example \"Casey will be out in 5 minutes\"."),
      }, required: ["step", "result"] } },
    { name: "my_duties", description: `Your morning duties: what someone on the team made you responsible for. Every morning at ${MORNING_TIME_LABEL} (New York time) you check each one with your lookups, post your update here for them and say it out loud on Home; anything that needs fixing becomes a plan they OK. Use add when they give you something to take care of or check every morning (one duty per call, a short line in their words), remove with its number when they take one off, and list when they ask what you're responsible for.`,
      input_schema: { type: "object", properties: {
        action: { type: "string", enum: ["add", "remove", "list"], description: "add, remove or list." },
        duty: string("With add: the duty, for example \"Every job tomorrow has a team\"."),
        number: integer("With remove: the duty's number in your list (1 is the first)."),
      }, required: ["action"] } },
    // PDFs (owner-approved 2026-12-20), only when asked (owner, 2026-12-28: "it should default to doing tables etc. unless i
    // specifically ask for pdfs"): lists and numbers go in a report card (./reportCard).
    { name: "attach_document", description: `Attach a PDF to your reply, only when the person asks for a PDF, a document or a write-up (or for one to email or print). Never for a proposal, quote or estimate: those are always make_proposal. Lists, tables and numbers go in a report card with show_report, not in a PDF. Keep your reply short: the gist and that the detail is in the PDF. At most ${MAX_DOCUMENTS_PER_MESSAGE} per reply.`,
      input_schema: { type: "object", properties: {
        title: string("The PDF's title, for example \"Lead calls due, Dec 20\"."),
        text: string("The full detail. Plain text with line breaks; short headings and dashes for list lines are fine."),
      }, required: ["title", "text"] } },
    // A cleaning's before/after photos under the reply (owner-approved 2026-12-23, ./cleaningPhotos).
    ATTACH_PHOTOS_TOOL as unknown as Anthropic.Tool,
    // Calling office staff (owner-approved 2026-12-26, ./teammateCalls): only when a person asks.
    { name: "call_staff", description: "Call someone on the office staff through LeadFlow: their screen rings and you talk with them by voice. Only when a person here asks you to call someone, for example \"call @carolann and see if she's at her desk, tell her we have an emergency\". Give who to call, what to tell them and what to find out. When the call ends you post what they said in this thread. Never call anyone on your own.",
      input_schema: { type: "object", properties: {
        people: { type: "array", items: { type: "string" }, description: "Who to call, by name, as they were named." },
        message: string("What to tell them and what to find out, in the words of the person who asked."),
        about: string("A few words for their screen, for example \"Emergency: are you at your desk?\"."),
      }, required: ["people", "message"] } },
    // Posting on a board (owner-approved 2026-12-20: "i can tell them to post something in the sales board and they get it").
    { name: "post_on_board", description: `Post a message from you on one of the team's boards, only when someone asked you to post, share or put something there. It is a new message in that board's main chat, with a PDF of the full detail if you give documentTitle and documentText. The boards and their AI teammates: ${boardDirectory()}. People name a board loosely ("the sales board", "HR", "Rafael's board"); "the board" on its own usually means the board you're on, or the one the conversation is about. If it could be two boards, ask. To answer in this chat, just reply: don't use this tool for that.`,
      input_schema: { type: "object", properties: {
        board: { type: "string", enum: boardLabels(), description: "The board to post on." },
        text: string("The message, short like a chat message."),
        documentTitle: string("Optional: the title of a PDF with the full detail."),
        documentText: string("Optional: the PDF's full text."),
      }, required: ["board", "text"] } },
    // Invoices (owner-approved 2026-12-25: "create an invoice every week for <customer> and automatically email it to her and
    // set up an email reminder until the invoice is paid"; ../invoiceSchedules). Drafting only: a person presses Confirm.
    { name: "invoice_setup", description: `Set up invoices for a customer when someone asks: repeat "weekly" (every week the customer's unpaid cleanings from the week before are invoiced and emailed with the PDF; it goes out Monday morning for the Monday to Sunday before, due 7 days later) or "once" (one invoice now for the dates given, for example "send her invoice for this month"). Reminder emails go out every 3 days once an invoice is past due, until it's paid, unless they say no reminders. Nothing is emailed until someone presses Confirm on the card under your reply, so say that. With weekly it only drafts the set-up. With once the invoice itself is made right away (not emailed) so it can be checked first: its PDF is attached to your reply and the card shows its number and link; Confirm and send emails that same invoice. Look the customer up first (find_customer or read_customer) for their name, phone and email; you need their email.`,
      input_schema: { type: "object", properties: {
        repeat: { type: "string", enum: ["weekly", "once"], description: "weekly, or once (one invoice now)." },
        name: string("The customer's name."),
        email: string("The customer's email (where the invoice goes)."),
        phone: string("The customer's phone, if known."),
        record: recordProp,
        from: string("With once: the first date to bill, YYYY-MM-DD."),
        to: string("With once: the last date to bill, YYYY-MM-DD."),
        weekday: { type: "string", enum: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"], description: "With weekly: the day it goes out, only if they asked for a day other than Monday." },
        reminders: { type: "boolean", description: "false only when they said no reminders." },
      }, required: ["repeat", "name", "email"] } },
    { name: "invoice_status", description: "One person's invoices and invoice set-ups: each invoice's number, dates, amount, paid, balance and status (paid, open, overdue, part paid), when it was emailed and its reminders, and any weekly set-up (running, paused or stopped). A card under your reply shows them with Pause, Resume and Stop buttons. Search by the customer's name, email, phone or an invoice number; leave search empty for every running weekly set-up.",
      input_schema: { type: "object", properties: { search: string("Name, email, phone or invoice number; empty for all running set-ups.") } } },
    { name: "change_invoice_setup", description: "Pause or stop a weekly invoice set-up when someone asks (invoice_status gives its number). Pause stops new invoices until someone presses Resume on the card; stop ends it. Invoices already sent keep their reminders unless they ask to stop those too (invoice_reminders).",
      input_schema: { type: "object", properties: {
        setupId: integer("The set-up's number."),
        action: { type: "string", enum: ["pause", "stop"], description: "pause or stop." },
      }, required: ["setupId", "action"] } },
    { name: "invoice_reminders", description: "Turn reminder emails on or off for one invoice when someone asks (invoice_status or invoices_list gives its number). On: once it's past due the customer gets a reminder every 3 days until it's paid. Off: no more reminders for it.",
      input_schema: { type: "object", properties: {
        invoiceId: integer("The invoice's id."),
        on: { type: "boolean", description: "true to turn reminders on, false to stop them." },
      }, required: ["invoiceId", "on"] } },
    { name: "invoice_pdf", description: "Attach an invoice's PDF (exactly what the customer gets) to your reply, and get its link to put in your reply, when someone wants to see an invoice.",
      input_schema: { type: "object", properties: { invoiceId: integer("The invoice's id (from invoice_status or invoices_list).") }, required: ["invoiceId"] } },
    // Cleaning proposals (owner-approved 2026-12-25).
    { name: "make_proposal", description: "Make a cleaning proposal for a lead or customer whenever someone asks for a proposal, quote or estimate: ALWAYS use this one, never attach_document or a PDF of your own. It always makes the proposal (only service, bedrooms and bathrooms are needed for the price): the price from our price engine (or the final price they tell you), what each cleaning includes, the year of cleanings, and an \"Accept and book\" button that opens the customer's booking page (they confirm, give their address and email if we don't have them, book, and save their card). Without a phone number, or without a future date and arrival time, it is still made, with no button: it tells the customer to email us and we'll book everything (make it again once you have them, for the button). Leave out what you don't know rather than guess, and never stop to ask first: a missing checklist gets the usual one for the cleaning, a missing \"how often\" is one-time. The PDF is attached to your reply: put its proposal link in your reply. It texts no one: text the link only when someone asks, with text_customer. Use what the customer asked for in their texts, call or Thumbtack request (read_customer).",
      input_schema: { type: "object", properties: {
        name: string("The customer's full name."),
        phone: phoneProp,
        email: string("Their email, if we have it."),
        address: string("The home's address, if we have it."),
        service: { type: "string", enum: ["standard", "deep", "moveout"], description: "The cleaning: standard, deep or moveout (move-in/move-out)." },
        bedrooms: integer("Bedrooms (0 for a studio)."),
        bathrooms: { type: "number", description: "Bathrooms (halves allowed, like 2.5)." },
        frequency: { type: "string", enum: ["one-time", "weekly", "biweekly", "monthly", "every-3-weeks", "every-4-weeks"], description: "How often." },
        extras: { type: "array", description: "Extras for the first cleaning.", items: { type: "object", properties: {
          id: { type: "string", enum: ["inside-cabinets", "inside-fridge", "inside-oven", "interior-windows", "basement", "organizing-hour", "laundry-load", "wipe-walls-room", "sweep-garage"] },
          quantity: integer("How many (windows, hours, loads, rooms); 1 otherwise.") }, required: ["id"] } },
        condition: { type: "integer", minimum: 1, maximum: 10, description: "1 = already clean, 5 = normal, 10 = heavy buildup. Leave out when unknown (priced as normal)." },
        date: string("The first cleaning's date, YYYY-MM-DD."),
        time: string("The arrival time, HH:MM in 24 hours (for example 10:30)."),
        checklist: { type: "array", description: "What every cleaning includes, from what the customer asked for: 1 to 4 areas (Kitchen, Bathrooms, ...), each with up to 6 short items in the customer's own terms.",
          items: { type: "object", properties: { area: string("The room or area."), items: { type: "array", items: { type: "string" } } }, required: ["area", "items"] } },
        notes: string("Anything else from the customer the team should know (pets, access, rooms to skip). Optional."),
        firstCleaningPrice: { type: "number", description: "Only if the person in the chat gave a final price for the first cleaning, in dollars. Otherwise leave it out: the price engine's price is used." },
        regularPrice: { type: "number", description: "Only if the person in the chat gave a final price for each regular cleaning, in dollars. It becomes the price of every regular cleaning. Otherwise leave it out." },
      }, required: ["service", "bedrooms", "bathrooms"] } },
  ];
}

/** Read-only page readers (owner-approved 2026-12-21): the Booking CRM's and Metrics page's own numbers, and board history. */
export const PAGE_READER_TOOLS: Anthropic.Tool[] = [
  { name: "bookings_report", description: `New bookings made on the days you choose (default today), New York time: the same "booked" count and revenue the Metrics page shows (LeadFlow bookings, AI and staff bookings from text conversations, and bookings announced in Command Chat; one per customer, cancelled ones left out). Returns how many, the revenue, the count and revenue per person who booked, and each booking (customer, who booked it, amount). Read-only. Cancellations aren't in this report: if asked about cancellations, say this report doesn't show them.`,
    input_schema: { type: "object", properties: {
      from: { type: "string", description: "First day, YYYY-MM-DD New York time. Left out: today." },
      to: { type: "string", description: "Last day, YYYY-MM-DD New York time. Left out: the same as from. At most 92 days." },
    } } },
  { name: "metrics_report", description: "The Metrics page overview for a period, the same numbers the page shows: revenue, completed jobs, leads, leads booked, average job value and conversion rate; 5-star %, photo % and rebook rate; average first response time and close rate after a quote; leads and bookings by source; service types; the lead funnel; and the month-by-month figures. Periods: today, 7d, 30d, 90d or 12m (the page's default). For bookings on particular days use bookings_report. Read-only.",
    input_schema: { type: "object", properties: {
      range: { type: "string", enum: ["today", "7d", "30d", "90d", "12m"], description: "The period. Left out: 12m." },
    } } },
  BOARD_HISTORY_TOOL as unknown as Anthropic.Tool,
  // Phase 2, Batch A (owner-approved 2026-12-21, ./pageReaders): read-only.
  BOOKING_NOTES_TOOL as unknown as Anthropic.Tool,
  SCHEDULE_WEEK_TOOL as unknown as Anthropic.Tool,
  // Phase 2, Batch B (owner-approved 2026-12-21, ./pageReadersB): read-only.
  INBOX_LIST_TOOL as unknown as Anthropic.Tool,
  CALLS_LIST_TOOL as unknown as Anthropic.Tool,
  EMAILS_LIST_TOOL as unknown as Anthropic.Tool,
  INVOICES_LIST_TOOL as unknown as Anthropic.Tool,
  PAYROLL_REPORT_TOOL as unknown as Anthropic.Tool,
  // A day's customers' texts (60 days) and recorded complaints in one call (owner-approved 2026-12-21, ./dayTexts): read-only.
  DAY_TEXTS_TOOL as unknown as Anthropic.Tool,
  // A cleaning's before/after photos from the team portal (owner-approved 2026-12-23, ./cleaningPhotos): read-only.
  CLEANING_PHOTOS_TOOL as unknown as Anthropic.Tool,
  // The customer's photo page link (owner-approved 2026-12-31, ./cleaningPhotos): signed, not stored; sends nothing.
  PHOTO_PAGE_LINK_TOOL as unknown as Anthropic.Tool,
  // "Leads right now" (owner-approved 2026-12-24, ../leads/leadPipelineToday): read-only, with a live card under the reply.
  { name: "show_lead_pipeline", description: "Today's leads (New York time) and where each one is: by source (Thumbtack, Website, Phone call, Google, Bark) and by stage (New, Talking, Quoted, Booked, Lost), and who is texting with us or on a call with Madison right now. Thumbtack counts only leads we bought; Bark shows 0 for now. Use it when someone asks where the leads are, how today's leads are doing, or for the lead pipeline. It also puts a live \"Leads right now\" card under your reply (faces by stage; tapping a face opens that lead's texts), so start your reply with one short intro line and no numbers (the card shows them), for example \"Here's today so far:\". Anything else (who is waiting on a reply, what you suggest) goes after a blank line and is posted as a second message under the card. Read-only.",
    input_schema: { type: "object", properties: {} } },
  // "Follow-ups right now" (owner-approved 2026-12-24, step 1, ../leads/followUpBoard): read-only, with a live card under the reply.
  { name: "show_follow_ups", description: "Who is in the automatic lead follow-ups and what goes out next and when: leads who never replied (Madison's 4 texts), conversations that went quiet (the AI follow-ups 1–3), follow-up dates saved for staff, and who came back (replied in the last 24 hours after a follow-up). It also says whether each follow-up switch is on, in preview or off (off or preview: nothing is sent, and the list is who would be texted). Use it when someone asks who is getting follow-ups, who gets texted next, or how the follow-ups are going. It puts a live \"Follow-ups right now\" card under your reply (tapping a person shows their plan and next text), so start your reply with one short intro line and no numbers, for example \"Here's who's coming up:\". Anything else goes after a blank line and is posted as a second message under the card. Read-only: it can't send, skip, pause or remove anyone.",
    input_schema: { type: "object", properties: {} } },
  // Money Desk on request (owner, 2026-12-25: "could i ask the bots to post their money desk reports at any time?", then
  // "Add post on request"): the same lists as the 7 AM board posts, built fresh, with the cards under the reply.
  { name: "show_money_desk", description: "The Money Desk lists, built fresh right now from LeadFlow's records: 1. Quoted, not booked (a price in the last 14 days, never booked), 2. Regulars who stopped (late compared with how often they usually book), 3. One-time → regular (one-time or deep clean in the last 30 days, nothing booked since), 4. Money at risk (this week's cleanings with no card or a failed charge, and finished cleanings not charged). Use it when someone asks for the Money Desk, the money desk report or lists, or the money we can win back. It puts the Money Desk cards under your reply (Maya's totals and the four lists, each person with Text and Open buttons for staff), so start your reply with one short intro line and no numbers, for example \"Here's the Money Desk right now:\". Anything else goes after a blank line and is posted as a second message under the cards. It never texts anyone: staff press Text and Send on the cards.",
    input_schema: { type: "object", properties: {} } },
  // Money Desk cohorts (owner-approved 2026-12-28, ../money/moneyCohorts): the board's studio. Read, fine-tune, and send
  // a cohort only when the person asked for it in their own message.
  { name: "money_cohorts", description: "The Money Desk cohorts the team can text today: Hot quotes (a price 1–3 days ago, not booked), Cooling quotes (4–14 days), Regulars 1 visit late, Regulars gone quiet (2+ visits late), One-time → regular. Without cohort: each cohort's size, who gets the text now, how many are new today. With cohort: its text, its fine-tuning, and everyone on it (who gets the text, who is left out and why, who is new today, their area). The Money Desk board shows the same cohort on screen, so use this before changing or sending one.",
    input_schema: { type: "object", properties: { cohort: { type: "string", enum: ["hot", "cooling", "late", "quiet", "one_time"], description: "The cohort. Left out: a summary of all of them." } } } },
  { name: "money_cohort_change", description: "Fine-tunes a Money Desk cohort or rewrites its text; the board shows the change right away. It never texts anyone. You can: keep one area (DC, MD or VA; \"any\" for every area), skip or include people texted this week, set a minimum price in dollars (0 clears it), keep only people new today, take people off or put them back (by name or phone), set the text, or reset everything to the morning's choices. The text is one short SMS from Rafael at Maids in Black, under 300 characters, no links; {name} becomes the person's first name and {price} their quote (hot and cooling), usual visit price (regulars) or every-2-weeks price (one-time → regular). People with no price are left out when the text uses {price}.",
    input_schema: { type: "object", properties: {
      cohort: { type: "string", enum: ["hot", "cooling", "late", "quiet", "one_time"] },
      area: { type: "string", description: "DC, MD, VA, or any." },
      skip_texted_this_week: { type: "boolean" },
      min_price: { type: "number", description: "Dollars; 0 clears it." },
      only_new_today: { type: "boolean" },
      remove: { type: "array", items: { type: "string" }, description: "Names or phones to take off." },
      put_back: { type: "array", items: { type: "string" }, description: "Names or phones to put back (they get the text even if a fine-tune left them out)." },
      text: { type: "string", description: "The new text, with {name} and optionally {price}." },
      own_text: { type: "boolean", description: "true: back to the cohort's own text." },
      reset: { type: "boolean", description: "Everything back to the morning's choices." },
    }, required: ["cohort"] } },
  { name: "money_cohort_send", description: "Sends a Money Desk cohort's text to everyone on it who gets it right now, as a group text (one text a second, each person once; replies show on the card under your reply). Use it only when the person you're answering asked you, in their own message, to send this cohort now (\"send it\", \"send the hot quotes\"). Never on your own, never on a teammate's or a system message, and never because a cohort is ready: tell them it's ready to send instead. Check the cohort with money_cohorts first and say how many people it goes to.",
    input_schema: { type: "object", properties: { cohort: { type: "string", enum: ["hot", "cooling", "late", "quiet", "one_time"] } }, required: ["cohort"] } },
  // Direct read access to LeadFlow's data (owner, 2026-12-27: "Give the agents direct read access to LeadFlow's data",
  // ./dataLookup): one read-only SQL statement at a time.
  { name: "look_up_data", description: "Read LeadFlow's own database directly with one SQL SELECT (MySQL/TiDB): any question, list, count, total, search, filter or comparison across customers, bookings, cleanings, texts, calls, emails, complaints, ratings, leads, quotes, payments, invoices, payroll, teams and the boards. Use it whenever your other tools don't give exactly what was asked, or to check, widen or dig into what they gave; run as many lookups as you need. It only reads: SELECT, WITH … SELECT, SHOW TABLES, SHOW COLUMNS FROM <table>, DESCRIBE <table>. Passwords, tokens and keys are private: tables that hold them (staff and cleaner logins, cleaner_jobs, cleaner_profiles, candidates, payable_invoices and a few others) can't be read here at all, so use quality_check, ratings, find_team_member, hr_check and invoice_status for those. If you're not sure of a table's columns, DESCRIBE it first. Where things are: customers and their bookings in bookings and booking_series (customerName, customerPhone, status, recurrence, prices in cents); every cleaning in leadflow_jobs (jobDate, customerName, customerPhone, teamName, bookingStatus, jobTotalCents, customerRating, reviewFreeText) and schedule_assignments; customer text conversations in conversation_sessions (leadPhone, leadName, messageHistory JSON, quotedPrice, isBooked) and inbound_sms (every text received: fromPhone, message, receivedAt); complaints, low ratings, recleans and refunds in team_quality_incidents (category, severity, evidenceQuote, status, customerPhone, reportedAtMs); leads in quote_leads, lead_call_attempts and lead_followup_texts; calls in voice_calls, call_log and openphone_call_recordings; emails in gmail_thread_meta and gmail_sent_log; payments in payment_authorizations, booking_payment_profiles and stripe_customers; invoices in invoices; teams in scheduling_teams; board chat in ops_chat_messages; settings in app_settings. Phones are stored in different formats: compare the last 10 digits, e.g. RIGHT(REGEXP_REPLACE(customerPhone, '[^0-9]', ''), 10). Times ending in Ms are milliseconds since 1970; dates are New York dates. If an answer says more rows exist, count/total with GROUP BY or page with LIMIT … OFFSET.",
    input_schema: { type: "object", properties: { sql: { type: "string", description: "One read-only SQL statement." },
      why: { type: "string", description: "A few words on what you're looking for (shown to staff while you look)." } }, required: ["sql"] } },
  // "Today's jobs" (owner, 2026-12-26: "show me the status of today's jobs", demo approved: "just proceed and build it",
  // ../todaysJobsCard): read-only, with a live card under the reply.
  { name: "show_todays_jobs", description: "Today's cleanings (New York time) and where each team is right now, from the team-app taps (On the Way, Arrived, In Progress, Completed; there is no GPS): how many are done, cleaning now, on the way and still to start, and which ones need someone (a team running late by its ETA, no check-in 15 minutes after the booked time, an issue, or no team). Use it when someone asks how today's jobs are going, where the teams are, or for the day's status. A live card with every team and job shows under your reply, so keep your reply to a line or two.",
    input_schema: { type: "object", properties: {} } },
];
const BOOKINGS_REPORT_MAX_DAYS = 92;
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** Timers the teammate sets for themselves (owner-approved 2026-12-20, ./timers). Only where the teammate can be woken
 * (their chats; not the morning update). */
export const TIMER_TOOLS: Anthropic.Tool[] = [
  { name: "set_timer", description: "Set a timer for yourself, when someone asks you to do something later or only if something doesn't happen by then, for example \"if Lisa doesn't answer in 5 minutes, call her\" or \"check in an hour whether Team Alba replied\". When it's up you are woken with what you wrote in check: you look for yourself (their texts and calls with read_customer, this chat) and decide, then do what they asked or say why it's no longer needed. In your reply, tell them when you'll check. The timer shows under your reply with a Cancel button. Give either inMinutes or at (New York time).",
    input_schema: { type: "object", properties: {
      check: { type: "string", description: "What to check then and what to do, in their words, with the names and phone numbers you'll need, for example \"If Lisa Park (+1 302 555 0111) hasn't texted back, call her about today's 2 PM cleaning\"." },
      inMinutes: { type: "integer", description: "How many minutes from now." },
      at: { type: "string", description: "Or when, as \"YYYY-MM-DD HH:MM\" (24-hour, New York time)." },
    }, required: ["check"] } },
  { name: "my_timers", description: "Your timers still waiting: list them when someone asks, or cancel one when someone asks you to (\"cancel that\", \"no need to call her\").",
    input_schema: { type: "object", properties: {
      action: { type: "string", enum: ["list", "cancel"], description: "list or cancel." },
      timerId: { type: "string", description: "With cancel: the timer's id from list." },
    }, required: ["action"] } },
];

const COMMAND_LABEL = "Command Chat";
/** Every board's name, as people see it in the sidebar (Command Chat first). */
export function boardLabels(): string[] {
  return [COMMAND_LABEL, ...Object.values(BOARD_TEAM_ROSTER).map((board) => board.label)];
}
/** The boards with their AI teammates, for the AI to know who is where. */
export function boardDirectory(): string {
  return [`${COMMAND_LABEL} (Maya)`, ...Object.values(BOARD_TEAM_ROSTER).map((board) => `${board.label} (${board.team.map((mate) => mate.name).join(", ")})`)].join("; ");
}
/** A board's chat channel from its name ("Sales" → sales), or null. */
export function boardChannel(label: string): string | null {
  const wanted = label.trim().toLowerCase();
  if (wanted === COMMAND_LABEL.toLowerCase()) return "command";
  const found = Object.entries(BOARD_TEAM_ROSTER).find(([key, board]) => board.label.toLowerCase() === wanted || key === wanted);
  return found ? found[0] : null;
}

const errorOf = (error: unknown) => error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
const fail = (tool: string, error: string): MayaToolResult => ({ output: { error }, action: { tool, ok: false, summary: error } });
/** The note on a group text card for someone texted one by one just before it (owner-approved 2026-12-23). */
export const textedOneByOne = (at: number) => `Texted one by one at ${new Date(at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })}`;
const done = (tool: string, output: unknown, summary: string, sent?: string): MayaToolResult => ({ output, action: { tool, ok: true, summary, ...(sent ? { sent: sentText(sent) } : {}) } });
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const positive = (value: unknown) => { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null; };

/** `teammate`: who uses the tools (Maya unless given): their name is on tasks, notes, texts and booking records. */
export type MayaToolDeps = { nowMs?: () => number; teammate?: Pick<Teammate, "name" | "channel" | "place">;
  /** How a call's message back is posted (the live chat update and phone notification); without it there is no call tool. */
  post?: MayaPostDeps;
  /** PDFs an email that waited on a card goes out with (./cardSends). */
  attached?: StoredDocument[];
  /** Tests only: the call's own dependencies (no real call). */
  calls?: Partial<Parameters<typeof startAgentCall>[4]>;
  /** Wakes the teammate after a call in a running plan, with what happened (./chat continueAfterCall). */
  continueAfterCall?: (note: string) => Promise<void>;
  /** Tests only: where PDFs are made and stored (./documents; the chat's file storage otherwise). */
  document?: DocumentStore;
  /** Tests only: the invoice set-up pieces (../invoiceSchedulesLive otherwise). */
  invoices?: InvoiceAutomationDeps;
  /** Tests only: saved invoices by name, number, email or phone (the Invoices page's search otherwise). */
  invoiceSearch?: (search: string) => Promise<{ invoices: InvoiceExistingSummary[] }>;
  /** Tests only: where a proposal's PDF is stored and its booking link made (../proposals/makeProposal otherwise). */
  proposal?: Pick<import("../proposals/makeProposal").ProposalDeps, "store" | "createLink" | "origin">;
  /** Tests only: the read-only database lookup (./dataLookup runReadOnlyLookup on the app's pool otherwise). */
  lookup?: (sql: unknown) => Promise<import("./dataLookup").LookupResult>;
  /** Tests only: how a group text is sent once the reply is posted (../groupTextLive otherwise). */
  groupTexts?: import("../groupTexts").GroupTextDeps;
  /** Tests only: the recipient check's record readers (./recipientCheck liveRecipientDeps otherwise). */
  recipients?: Partial<RecipientDeps>;
};

/** Who a teammate is on tasks, notes and booking records, and the source prefix of what they do (Maya's unchanged; a
 * board teammate's carries their name, so two teammates answering one message never share a source id). */
export function teammateIdentity(teammate?: Pick<Teammate, "name" | "channel"> | null): { actor: { id: string; name: string }; sourcePrefix: string } {
  if (!teammate || teammate.name === MAYA_ACTOR.name) return { actor: { ...MAYA_ACTOR }, sourcePrefix: MAYA_SOURCE_PREFIX };
  const slug = teammate.name.toLowerCase().replace(/[^a-z]/g, "");
  return { actor: { id: `${slug}-ai`, name: teammate.name }, sourcePrefix: `board-ai:${slug}:` };
}

/** Tools that only look something up. */
export const READ_ONLY = ["look_up_data", "find_customer", "read_customer", "investigate_customer", "upcoming_visits", "schedule_for_day", "day_texts", "get_price", "open_tasks", "find_team_member", "find_team", "team_availability", "payments_check", "quality_check", "sales_check", "show_lead_pipeline", "show_follow_ups", "show_money_desk", "hr_check", "money_cohorts", "ratings", "attach_document", "show_records", "bookings_report", "metrics_report", "board_history", "booking_notes", "schedule_week", "inbox_list", "calls_list", "emails_list", "invoices_list", "payroll_report", "invoice_status", "invoice_pdf", "show_todays_jobs", "cleaning_photos", "attach_photos", "photo_page_link", "show_report"];
/** Lookups asked for in the same step that run at the same time (AI cost Phase 2, owner-approved 2026-12-31): every lookup
 * except those that put something on the reply (a document, photos, a card or a report), which keep running in order. */
export const RUN_TOGETHER: ReadonlySet<string> = new Set(READ_ONLY.filter((name) => !name.startsWith("attach_") && !name.startsWith("show_") && name !== "invoice_pdf"));
/** The tools for one Command Chat message: the definitions and the runner. */
export async function createMayaTools(db: Db, message: ChatRow, deps: MayaToolDeps = {}): Promise<{ definitions: Anthropic.Tool[]; run: MayaToolRunner; afterReply: () => Promise<void>; recipients: RecipientCheck; planProposal: () => string[] | null; finishedPlan: () => AgentPlan | null; documents: () => string | null; attached: () => StoredDocument[]; photos: () => CleaningPhotosMetadata | null; leadPipeline: () => { date: string } | null; followUps: () => { atMs: number } | null; moneyDesk: () => Record<string, unknown> | null; todaysJobs: () => { date: string; askedBy: string } | null; report: () => Report | null; cards: () => CardPick[]; timers: () => AgentTimer[]; groupText: () => number | null; placeGroupTexts: (replyId: number | null, options?: { send?: boolean }) => Promise<void>; invoiceCards: () => Record<string, unknown> | null }> {
  const now = deps.nowMs ?? Date.now;
  const { actor: ACTOR, sourcePrefix } = teammateIdentity(deps.teammate);
  const place = deps.teammate && deps.teammate.channel !== "command" ? deps.teammate.place : "Command Chat";
  // The salesperson's own schemas for its price and booking tools (the booking without its customer-agreement check:
  // here the team asked for the booking).
  const { SALES_AGENT_TOOLS } = await import("../instinct/salesAgent/tools");
  const price = SALES_AGENT_TOOLS.find((tool) => tool.name === "get_price")!.input_schema as unknown as Anthropic.Tool["input_schema"];
  const prepare = SALES_AGENT_TOOLS.find((tool) => tool.name === "prepare_booking")!.input_schema as unknown as { properties: Record<string, unknown>; required?: string[] };
  const { customer_agreement: _agreement, ...properties } = prepare.properties;
  const booking = { ...prepare, type: "object", properties: { phone: phoneProp, ...properties }, required: ["phone", ...(prepare.required ?? []).filter((key) => key !== "customer_agreement")] };
  // Live cards (owner-approved 2026-12-20, ./meetingCards): a request from the morning meeting can show its records as cards.
  const inMeeting = fromMeeting(message.metadata);
  // Timers (owner-approved 2026-12-20, ./timers) where the teammate can be woken when one is up (their chats).
  const canWake = Boolean(deps.continueAfterCall);
  // Pages by board (owner-approved 2026-12-21, ./pageAccess): read tools only for this board's pages; actions unchanged.
  const pages = boardPages(deps.teammate?.channel ?? "command");
  // look_up_data only when its own read-only database user is set (LOOKUP_DATABASE_URL; owner, 2026-12-27: "Disable the
  // tool if the credentials are missing").
  const lookupOn = Boolean(deps.lookup) || (await import("./lookupDatabase")).lookupConfigured();
  const { INVESTIGATE_CUSTOMER_TOOL, investigateCustomer } = await import("./investigateCustomer");
  const definitions = toolsForBoard([...mayaToolDefinitions(booking as Anthropic.Tool["input_schema"], price), ...PAGE_READER_TOOLS, INVESTIGATE_CUSTOMER_TOOL, ...(canWake ? TIMER_TOOLS : []), ...(inMeeting ? [SHOW_RECORDS_TOOL] : []),
    // Report cards (owner-approved 2026-12-28, ./reportCard): only with look_up_data, whose rows are the card's numbers.
    ...(lookupOn ? [SHOW_REPORT_TOOL] : [])]
    .filter((tool) => lookupOn || tool.name !== "look_up_data"), pages).map(withWaitForOk);
  /** Timers set this turn: saved on the teammate's reply. */
  const timersSet: AgentTimer[] = [];
  const AGENT_TIMER_MAX_MS = AGENT_TIMER_MAX_DAYS * 24 * 60 * 60 * 1000;
  /** The cards picked this turn (show_records). */
  const shown: CardPick[] = [];
  // Work on a card that is picked up again under the same message counts on from another number (./followThrough): two different
  // changes never share one source id.
  let sequence = message.sequenceFrom ?? 0;
  /** Calls wait until the teammate's reply is posted (owner, 2026-12-19: "post the response first and then call"). */
  const queuedCalls: Array<() => Promise<unknown>> = [];
  const request = `${message.authorName} in ${place}: ${message.body}`.slice(0, 2000);
  /** A plan written this turn (posted with the reply; nothing else is done until the OK). */
  let proposed: string[] | null = null;
  /** The plan this turn finished (every step ticked): shown, all ticked, under the teammate's reply (owner, 2026-12-19). */
  let finished: AgentPlan | null = null;
  const teammateName = deps.teammate?.name ?? MAYA_ACTOR.name;
  const planPlace = { channel: deps.teammate?.channel ?? "command", threadParentId: message.threadParentId ?? null };
  const broadcast = (event: string, data: Record<string, unknown>) => { try { deps.post?.broadcast(event, data); } catch { /* refresh only */ } };
  /** PDFs attached to this reply (./documents). */
  const attached: StoredDocument[] = [...(deps.attached ?? [])];
  /** A cleaning's photos shown under this reply (./cleaningPhotos): one cleaning per reply. */
  let photoCard: CleaningPhotosMetadata | null = null;
  /** The "Leads right now" card under this reply (show_lead_pipeline): the card reads today's leads itself. */
  let pipelineCard: { date: string } | null = null;
  /** The "Follow-ups right now" card under this reply (show_follow_ups): the card reads the follow-ups itself. */
  let followUpsCard: { atMs: number } | null = null;
  /** The Money Desk cards under this reply (show_money_desk): the lists as built for this reply. */
  let moneyDeskCard: Record<string, unknown> | null = null;
  /** The "Today's jobs" card under this reply (show_todays_jobs): the card reads today's jobs itself. */
  let todaysJobsCard: { date: string; askedBy: string } | null = null;
  /** This turn's lookups by id ("L1", …) and the report card under this reply (show_report): its numbers come from them. */
  const lookupsThisTurn = new Map<string, ReportLookup>();
  /** The board messages board_history already gave in this request (AI cost Phase 1): not repeated word for word. */
  const historyShown = new Set<number>();
  let reportCard: Report | null = null;
  /** Invoice cards under this reply (owner-approved 2026-12-25): a set-up waiting for Confirm, and one person's invoices. */
  let invoiceSetupCard: number | null = null;
  let invoicePersonCard: string | null = null;
  const invoiceDeps = async () => deps.invoices ?? (await import("../invoiceSchedulesLive")).liveInvoiceDeps();
  /** Phones texted with text_team this turn: a group text drafted afterwards lists them as already texted (owner-approved
   * 2026-12-23: one card with everyone), so nobody gets the same text twice. */
  const textedThisTurn = new Map<string, { phone: string; name: string; language: string; at: number }>();
  /** Customers texted with text_customer this turn: a group text drafted afterwards lists them as already texted. */
  const customersTextedThisTurn = new Map<string, { phone: string; name: string; language: string; at: number }>();
  /** Group texts drafted this turn: the first goes under the teammate's reply (owner-approved 2026-12-23). */
  const draftedGroupTexts: Array<{ id: number; title: string; ticked: number }> = [];
  /** A person asked in the chat (not a card or another teammate): their group text goes out once the reply is posted
   * (owner, 2026-12-28: "shouldn't have to ask for a group text"). Anything else stays a draft for a person to send. */
  const personAsked = message.authorRole !== "agent" && message.authorRole !== "system";
  const phoneKey = (phone: string) => phone.replace(/\D/g, "").slice(-10);
  const makeDocument = async (title: string, body: string) => {
    const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(now()));
    return (deps.document ?? storeDocument)(title.slice(0, 120), body, `${teammateName} · ${place} · ${day}`);
  };

  async function phoneOf(raw: unknown): Promise<string | null> {
    const { normalizePhone } = await import("../utils/phone");
    return normalizePhone(text(raw));
  }

  /** Recipient check (owner-approved 2027-01-01, ./recipientCheck): every number or email an action goes to is checked to be
   * the person meant, the same for every model and teammate. It runs before anything is sent, booked, changed or saved. */
  const recipientContext = { db, messageId: message.id, rootId: message.threadParentId ?? null, ...(deps.recipients ? { deps: deps.recipients } : {}) };
  const recipients: RecipientCheck = createRecipientCheck(recipientContext);
  /** The customer's phone from the tool's input (phone, record, and their name in `nameKey`), checked. */
  async function checkedPhone(input: Record<string, unknown>, nameKey = "customerName"): Promise<{ phone: string; name: string | null } | { error: string }> {
    const checked = await recipients.phone({ phone: input.phone, record: input.record, name: input[nameKey] });
    return checked.ok ? { phone: checked.value, name: checked.name } : { error: checked.error };
  }

  /** The customer as the "message" Instinct's shared task, booking-change and Get ETA code work from. */
  async function binding(phone: string, purpose: string) {
    const [{ callerSession }, { ENV }, { CS_LINE_NUMBER }] = await Promise.all([
      import("../instinct/callInstinctParity"), import("../_core/env"), import("../instinct/etaRequest")]);
    const session = await callerSession(db, phone, false);
    const at = now();
    return { sessionId: session.id, providerMessageId: `${sourcePrefix}${message.id}:${purpose}:${++sequence}`.slice(0, 120), fromPhone: phone,
      receivingPhoneNumberId: ENV.openPhoneCsNumberId, receivingPhoneNumber: CS_LINE_NUMBER, inboundText: request,
      createdAt: at, receivedAt: at, customerName: session.name, historyHash: "" };
  }

  /** On the customer's own card (their text, call, email or portal request), what was done for them is told to them by
   * itself, the standard way: a new booking's "You're booked" text, the team's ETA (owner, 2026-12-30: "finish the fucking
   * task and send the confirmation text message", "this rule goes for everything"). Not while a person in the office is
   * texting them (the AI pause), and never for a request a person made in the chat (they choose, as before). */
  async function tellsCustomerOnCard(phone: string): Promise<boolean> {
    const cardId = !saidByPerson(message) && message.threadParentId ? message.threadParentId : null;
    if (!cardId) return false;
    const { customerCardAsk } = await import("../instinct/customerAsked");
    if (!await customerCardAsk(db, cardId).catch(() => null)) return false;
    return !await (await import("../instinct/conversationPause")).isInstinctPausedSafely(db as never, phone);
  }
  async function sendText(phone: string, body: string, name: string | null): Promise<{ ok: true; messageId: string | null } | { ok: false; error: string }> {
    const [{ sendSms }, { ENV }, { appendCsOutboundMessage }] = await Promise.all([
      import("../openphone"), import("../_core/env"), import("../sms/appendCsOutboundMessage")]);
    const result = await sendSms({ to: phone, content: body, fromNumberId: ENV.openPhoneCsNumberId || undefined });
    if (!result.success) return { ok: false, error: `The text was not sent (${result.error ?? "unknown error"}).` };
    await appendCsOutboundMessage({ db, recipientPhone: phone, ...(name ? { recipientName: name } : {}), message: body, senderName: ACTOR.name,
      ...(result.messageId ? { openPhoneMessageId: result.messageId } : {}) });
    return { ok: true, messageId: result.messageId ?? null };
  }

  /** A text already sent by another existing sender, added to the conversation as Maya. */
  async function recordAsMaya(phone: string, body: string, messageId: string | null) {
    const { appendCsOutboundMessage } = await import("../sms/appendCsOutboundMessage");
    await appendCsOutboundMessage({ db, recipientPhone: phone, message: body, senderName: ACTOR.name, ...(messageId ? { openPhoneMessageId: messageId } : {}) });
  }

  async function tasksStore() {
    return (await import("../instinct/claudeCustomerTasksStore")).createClaudeCustomerTasksStore(db);
  }

  /** Everyone on the team (active staff logins), for whom a reminder is for. */
  async function activePeople(): Promise<string[]> {
    const [{ agents }, { eq }] = await Promise.all([import("../../drizzle/schema"), import("drizzle-orm")]);
    const rows = await db.select({ name: agents.name }).from(agents).where(eq(agents.isActive, 1));
    return [message.authorName, ...(Array.isArray(rows) ? rows.map((row: { name: string | null }) => row.name ?? "") : [])];
  }

  /** A person on the team as a task owner, by name: the owner's sign-in when it is the owner, else their staff login. */
  async function staffMember(wanted: string): Promise<{ id: string; name: string } | null> {
    const found = personNamed(wanted, await activePeople());
    if (!found) return null;
    const [{ agents, users }, { eq }, { ENV }] = await Promise.all([import("../../drizzle/schema"), import("drizzle-orm"), import("../_core/env")]);
    const same = (name: string | null | undefined) => (name ?? "").trim().replace(/\s+/g, " ").toLowerCase() === found.toLowerCase();
    if (ENV.ownerOpenId) {
      const owners = await db.select({ openId: users.openId, name: users.name }).from(users).where(eq(users.openId, ENV.ownerOpenId)).limit(1);
      const owner = Array.isArray(owners) ? owners[0] : null;
      if (owner && same(owner.name)) return { id: owner.openId, name: owner.name ?? found };
    }
    const rows = await db.select({ id: agents.id, name: agents.name }).from(agents).where(eq(agents.isActive, 1));
    const staff = (Array.isArray(rows) ? rows : []).filter((row: { name: string | null }) => same(row.name));
    return staff.length === 1 ? { id: String(staff[0].id), name: staff[0].name ?? found } : null;
  }

  /** The card stays open: what was ticked, what is left, and the question about the money when that is why (./handledByPerson). */
  function moneyOpen(id: number, handled: Handled, person?: string): MayaToolResult {
    const { tick, held, left } = handled, names = (steps: Array<{ title: string }>) => steps.map((step) => `"${step.title}"`).join(", ");
    const ticked = tick.length ? `Ticked ${names(tick)} on card #${id}${person ? ` for ${person}` : ""}. ` : "";
    return { output: { ticked: tick, stillOpen: [...held, ...left], next: stillOpenNote(handled) },
      action: { tool: "complete_task_item", ok: true, summary: `${ticked}Still open: ${names([...held, ...left])}`, ...(held.length ? { moneyAsked: true as const } : {}) } };
  }

  /** complete_task on a board card that isn't a task: Mark done in the person's name, with that button's own rules. */
  async function closeCardFor(id: number, forPerson: string, note: string): Promise<MayaToolResult> {
    const name = "complete_task";
    const [{ applyBoardCardAction, isBoardCardMessage }, chat] = await Promise.all([import("../boardCardActions"), import("./chat")]);
    const card = await chat.readChatRow(db, id).catch(() => null);
    if (!card?.quickAction || !isBoardCardMessage(card)) return fail(name, `Task #${id} not found.`);
    if (!forPerson) return fail(name, "Say who it's done for (forPerson): this card is closed when a person says it's handled.");
    const person = await staffMember(/^(me|myself)$/i.test(forPerson) ? message.authorName : forPerson);
    if (!person) return fail(name, `I couldn't tell who "${forPerson}" is on the team. Use their full name.`);
    if (saidByPerson(message) && (card.quickAction === "payment_recovery" || isMoneyText(card.body)) && !await moneySettled(db, message)) return moneyOpen(id, { tick: [], held: [{ id: String(id), title: card.body.replace(/\s+/g, " ").slice(0, 160) }], left: [] });
    const result = await applyBoardCardAction(db, { messageId: id, action: "done", actor: person.name, note: [`Closed by ${ACTOR.name} for ${person.name}.`, note].filter(Boolean).join(" ") }, now());
    if (result.ok) return done(name, { done: true, closedFor: person.name }, `Marked card #${id} done for ${person.name}`);
    if (result.reason === "already_done") return done(name, { done: true }, `Card #${id} was already done`);
    if (result.reason === "claimed_by_someone_else") return fail(name, `${result.state?.claimedBy ?? "Someone else"} has this card; it closes when they say so.`);
    return fail(name, "The card couldn't be closed just now.");
  }

  /** The active teams (Settings → Team phones) with each team's language from its cleaner profile. */
  async function teamsWithLanguage(): Promise<Array<{ teamName: string; phone: string | null; language: string }>> {
    const [{ listTeamPhones }, { cleanerProfiles }, { and, eq, inArray }] = await Promise.all([import("../teamPhones"), import("../../drizzle/schema"), import("drizzle-orm")]);
    const teams = await listTeamPhones(db);
    const phones = teams.map((team) => team.phone).filter((phone): phone is string => Boolean(phone));
    const profiles = phones.length ? await db.select({ phone: cleanerProfiles.phone, language: cleanerProfiles.language }).from(cleanerProfiles)
      .where(and(inArray(cleanerProfiles.phone, phones), eq(cleanerProfiles.isActive, 1))) : [];
    const language = new Map<string, string>((Array.isArray(profiles) ? profiles : []).map((row: { phone: string | null; language: string | null }) => [row.phone ?? "", row.language || "en"]));
    return teams.map((team) => ({ teamName: team.teamName, phone: team.phone, language: (team.phone && language.get(team.phone)) || "en" }));
  }

  /** The active cleaner profile (a team or a cleaner) with this phone: its name, or null. */
  async function cleanerByPhone(phone: string): Promise<string | null> {
    const [{ cleanerProfiles }, { and, eq, sql }] = await Promise.all([import("../../drizzle/schema"), import("drizzle-orm")]);
    const digits = phone.replace(/\D/g, "").slice(-10);
    const rows = await db.select({ name: cleanerProfiles.name }).from(cleanerProfiles)
      .where(and(eq(cleanerProfiles.isActive, 1), sql`RIGHT(REGEXP_REPLACE(${cleanerProfiles.phone}, '[^0-9]', ''), 10) = ${digits}`)).limit(1);
    return Array.isArray(rows) && rows[0]?.name ? String(rows[0].name) : null;
  }

  const taskSummary = (task: Record<string, any>) => ({ id: task.id, title: task.title, status: task.status, customerName: task.customerName ?? null,
    customerPhone: task.customerPhone ?? null, owner: task.owner?.name ?? null,
    items: Array.isArray(task.items) ? task.items.map((item: Record<string, any>) => ({ id: item.id, title: item.title, done: Boolean(item.completedAt) })) : [] });

  const run: MayaToolRunner = async (name, input) => {
    switch (name) {
      // One customer, every topic, in one lookup (AI cost Phase 2, ./investigateCustomer): each part is the board's own
      // lookup, through the same runner (its access rules included).
      case "investigate_customer": return investigateCustomer(input, wrapped);
      case "find_customer": {
        const query = text(input.query);
        if (!query) return { output: { error: "Say what to search for." } };
        const [{ searchAllBookings, FULL_SEARCH_ROWS }, { getEasternBusinessDate }] = await Promise.all([import("../bookingSearchService"), import("../leadflowJobsService")]);
        // Owner, 2026-12-27: "Remove the caps that hide data" — every row: every match, not the first 10.
        const { results, capped } = await searchAllBookings(db, query, getEasternBusinessDate(new Date(now())));
        return { output: { results: results.map(({ visits: _visits, ...result }) => result), total: results.length,
          ...(capped ? { more: `The search reached its safety bound (${FULL_SEARCH_ROWS} records); some matches may be missing. Search with more words or a phone number.` } : {}) } };
      }
      case "read_customer": {
        const phone = await phoneOf(input.phone);
        if (!phone) return { output: { error: "That isn't a US phone number." } };
        const { readAgentContext, instinctReadingRules } = await import("../boardAgentContext");
        // Owner, 2026-12-27: "Remove the caps that hide data" — every message of the conversation, not Instinct's window.
        const context = await readAgentContext(db, { phone, nowMs: now(), wholeConversation: true });
        if (!context.records) return { output: { customerName: context.customerName, records: context.payload, note: "No conversation or records for this number." } };
        // The reading rules for what this customer's records hold, beyond the ones in your instructions.
        const [base, full] = await Promise.all([instinctReadingRules(null), instinctReadingRules(context.records)]);
        const extra = full.startsWith(base) ? full.slice(base.length).trim() : full;
        // What is open and booked comes before the conversation (all of it, as before).
        const { originalConversation, ...first } = context.payload;
        // Only a part, when asked (AI cost Phase 1, owner-approved 2026-12-31): everything stays one read away.
        const part = readCustomerPart(input, { customerName: context.customerName, first, originalConversation });
        if ("error" in part) return { output: part };
        if (part.answer) return { output: { ...part.answer, ...(extra && input.section !== "conversation" ? { readingRulesForTheseRecords: extra } : {}) } };
        return { output: { customerName: context.customerName, records: { ...first, originalConversation }, ...(extra ? { readingRulesForTheseRecords: extra } : {}) } };
      }
      case "upcoming_visits": {
        const phone = await phoneOf(input.phone);
        if (!phone) return { output: { error: "That isn't a US phone number." } };
        const [{ upcomingVisits }, { getEasternBusinessDate }] = await Promise.all([import("../instinct/claudeBookingActions"), import("../leadflowJobsService")]);
        // Owner, 2026-12-27: "Remove the caps that hide data" — every upcoming visit, not the 20 soonest.
        return { output: { visits: await upcomingVisits(db, phone, getEasternBusinessDate(new Date(now())), { all: true }) } };
      }
      case "schedule_for_day": {
        const date = text(input.date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { output: { error: "Give the date as YYYY-MM-DD." } };
        const [{ leadflowJobs }, { and, asc, eq, notInArray }] = await Promise.all([import("../../drizzle/schema"), import("drizzle-orm")]);
        // The Day Board's own filter (leadflowScheduleRouter activeJobPredicate): that date, without cancelled, rescheduled
        // or missing-from-Launch27 visits.
        const activeJobPredicate = (day: string) => and(eq(leadflowJobs.jobDate, day), notInArray(leadflowJobs.bookingStatus, ["cancelled", "rescheduled", "missing_from_launch27"]));
        const rows = await db.select({ jobId: leadflowJobs.id, bookingId: leadflowJobs.bookingId, customerName: leadflowJobs.customerName, customerPhone: leadflowJobs.customerPhone,
          serviceDateTime: leadflowJobs.serviceDateTime, serviceName: leadflowJobs.serviceName, teamName: leadflowJobs.teamName, status: leadflowJobs.bookingStatus })
          .from(leadflowJobs).where(activeJobPredicate(date)).orderBy(asc(leadflowJobs.serviceDateTime));
        return { output: { date, cleanings: rows, count: rows.length } };
      }
      case "get_price": {
        const { runSalesAgentTool } = await import("../instinct/salesAgent/tools");
        const empty = { leadRequest: async () => null, customerCard: async () => null, upcomingVisits: async () => [] };
        return { output: (await runSalesAgentTool("get_price", input, { nowMs: now(), readers: empty })).output };
      }
      case "open_tasks": {
        const tasks = (await (await tasksStore()).list()).filter((task) => task.status !== "done");
        // One customer's tasks (owner-approved 2026-12-29, AI cost change 2): how many everyone has is still said.
        const wanted = text(input.phone);
        if (wanted) {
          const key = wanted.replace(/\D/g, "").slice(-10);
          if (key.length !== 10) return { output: { error: "That isn't a US phone number." } };
          const theirs = tasks.filter((task) => String((task as { customerPhone?: unknown }).customerPhone ?? "").replace(/\D/g, "").slice(-10) === key);
          return { output: { tasks: theirs.map((task) => taskSummary(task as never)), total: theirs.length, everyonesOpenTasks: tasks.length } };
        }
        // Owner, 2026-12-27: "Remove the caps that hide data" — every open task, not the last 40.
        return { output: { tasks: tasks.map((task) => taskSummary(task as never)), total: tasks.length } };
      }
      case "text_customer": {
        const body = text(input.text);
        if (!body) return fail(name, "The text is empty.");
        if (body.length > 1600) return fail(name, "The text is too long (1600 characters at most).");
        const checked = await checkedPhone(input);
        if ("error" in checked) return fail(name, checked.error);
        const { phone } = checked;
        const who = text(input.customerName) || checked.name || "";
        // No limit on customers texted one by one (owner, 2026-12-28: "i can only text 2"): the same message to many is a
        // group text (the tool descriptions say so); a personal message per customer goes one by one.
        const sent = await sendText(phone, body, who || null);
        if (!sent.ok) return fail(name, sent.error);
        customersTextedThisTurn.set(phoneKey(phone), { phone, name: who || phone, language: "en", at: now() });
        return done(name, { sent: true, to: phone }, `Texted ${text(input.customerName) || phone}: "${body.slice(0, 160)}"`, body);
      }
      case "email_customer": {
        // Owner-approved 2026-12-27: email a customer the same way as a text (./emailCustomer).
        const checked = await recipients.email({ email: input.email, record: input.record, name: input.customerName });
        if (!checked.ok) return fail(name, checked.error);
        const sent = await emailCustomer(db, { ...input, email: checked.value }, { agentId: ACTOR.id, agentName: ACTOR.name, pdfs: attached });
        if (!sent.ok) return fail(name, sent.error);
        const who = text(input.customerName) || sent.to;
        return done(name, { sent: true, to: sent.to, inTheirEmailConversation: sent.reply, attached: sent.attached },
          `Emailed ${who}: "${text(input.text).slice(0, 160)}"`, text(input.text));
      }
      case "change_booking": {
        const title = text(input.title) || "Booking change";
        if (!input.bookingAction || typeof input.bookingAction !== "object") return fail(name, "No change was given.");
        const checked = await checkedPhone(input);
        if ("error" in checked) return fail(name, checked.error);
        const { phone } = checked;
        const [{ createClaudeCustomerTaskPersistence, openTaskForConversation }, { attachProposedBookingAction, getBookingActionView }, { sourceFromBinding }, { runBookingAutopilot }] = await Promise.all([
          import("../instinct/claudeCustomerTasksStore"), import("../instinct/claudeBookingActions"), import("../instinct/etaRequest"), import("../instinct/bookingAutopilot")]);
        const source = sourceFromBinding(await binding(phone, "booking"));
        const persistence = createClaudeCustomerTaskPersistence();
        const action = { ...(input.bookingAction as Record<string, unknown>), evidenceQuote: source.sourceText };
        // A team switch (owner-approved 2026-12-25, "Approve team plan"): only when a person in the chat asked for it (a staff
        // message, not a card, a timer or another teammate), to an active team that isn't marked off that day.
        const teamPicks = await import("../teams/teamPreferences");
        let team: { id: number; name: string } | undefined;
        if ((input.bookingAction as Record<string, unknown>).type === "reassign_team" && message.authorRole === "office") {
          const picked = teamPicks.pickTeam(await teamPicks.activeTeams(db), text((input.bookingAction as Record<string, unknown>).teamName));
          if ("error" in picked) return fail(name, picked.error);
          const date = text((input.bookingAction as Record<string, unknown>).visitDate);
          const off = /^\d{4}-\d{2}-\d{2}$/.test(date) ? await teamPicks.teamMarkedOff(db, picked.team.id, date) : null;
          if (off !== null) return fail(name, `${picked.team.name} is marked off on ${date}${off ? ` (${off})` : ""}. Nothing was changed.`);
          team = picked.team;
        }
        // A don't-send team asked for anyway (owner, 2026-12-25): the switch is made, with a heads-up.
        let headsUp: string | null = null;
        if (team) {
          // Unreadable: no heads-up; the switch is unchanged.
          const today = (await import("../leadflowJobsService")).getEasternBusinessDate();
          const avoided: Map<number, Array<{ teamId: number | null; quote: string | null }>> = await (async () => teamPicks.readAvoidedTeams(db, await teamPicks.preferenceBookingsForPhone(db, phone, today)))().catch(() => new Map()) ?? new Map();
          const asked = Array.from(avoided.values()).flat().find((one) => one.teamId === team!.id);
          if (asked) headsUp = `Heads up: this customer is tagged don't send ${team.name}${asked.quote ? ` ("${asked.quote}")` : ""}.`;
        }
        let attached = false, already = false;
        // One request, one card (owner-approved 2026-12-29): on the customer's open card when there is one, `changeId` being
        // the change there; otherwise a card of its own, as before.
        let changeId: number | null = null;
        const { sql } = await import("drizzle-orm");
        const taskId = await db.transaction(async (tx: Db) => {
          if (source.sessionId) await tx.execute(sql`SELECT id FROM conversation_sessions WHERE id = ${source.sessionId} FOR UPDATE`);
          const open = await openTaskForConversation(tx, source.sessionId, now(), source.sourceMessageId, action);
          if (open) {
            const added = await (await import("../instinct/changeParts")).addChangePart(tx, open.id, { identity: source, replyText: "No reply was sent for this message.",
              item: { title, evidenceQuote: source.sourceText }, change: action, sourceText: source.sourceText, key: source.sourceMessageId.slice(0, 128), runAgain: true,
              options: { ...(team ? { team } : {}), preferenceBy: { source: "agent", setBy: ACTOR.name } } });
            attached = added.outcome === "added"; already = added.outcome === "already"; changeId = added.partId;
            return open.id;
          }
          const id = await persistence.createTask(tx, source, { replyText: "No reply was sent for this message.", task: { title, items: [{ title, evidenceQuote: source.sourceText }] } },
            `${source.sourceMessageId}`.slice(0, 128));
          if (id === null) return null;
          attached = await attachProposedBookingAction(tx, { id, items: [{ id: "item-1", evidenceQuote: source.sourceText }] }, action, source.sourceText,
            { ...(team ? { team } : {}), preferenceBy: { source: "agent", setBy: ACTOR.name } });
          const task = persistence.parseTask(await persistence.taskRow(tx, id));
          await persistence.saveTask(tx, { ...task, reply: { text: "No reply was sent for this message.", status: "suppressed", providerMessageId: null } } as never);
          changeId = id;
          return id;
        });
        if (taskId === null) return fail(name, "The task could not be created.");
        try { (await import("../sseBroadcast")).broadcastOpsUpdate("task_update", { channel: "command" }); } catch { /* refresh only */ }
        if (already) return done(name, { taskId, changed: false, why: "This same change is already on the customer's open card, made or being handled there. Nothing new was made: look at that card." },
          `Task #${taskId} "${title}": already on the customer's card`);
        if (!attached || changeId === null) await (await import("./followThrough")).keepMadeCard(db, taskId, { name: ACTOR.name }, broadcast as never);
        if (!attached || changeId === null) return done(name, { taskId, changed: false, why: "LeadFlow couldn't use this change; the task card says why and stays with staff." }, `Task #${taskId} "${title}": change not usable, left for staff`);
        // Staff asked for it: the automatic-change switches don't stop it (the checks, team notice and confirmation run as for Instinct).
        // From a card, a change the customer asked for in their own words: LeadFlow's standard confirmation goes to them by
        // itself, the way they asked (owner, 2026-12-30, ../instinct/customerAsked). Anything else to them waits for a click.
        const fromCard = !saidByPerson(message) && input.textCustomer !== true && message.threadParentId ? message.threadParentId : null;
        const asked = fromCard ? await (await import("../instinct/customerAsked")).askedFromCard(db, { cardId: fromCard, phone, said: text(input.customerSaid), change: input.bookingAction as { type?: unknown; newDate?: unknown } })
          .catch((error) => { console.warn("[Teammate tools] the customer's words couldn't be checked:", error instanceof Error ? error.message : error); return null; }) : null;
        const confirms = Boolean(asked && !asked.paused);
        const outcome = await runBookingAutopilot(db, changeId, { ...(team ? { teamChangeAskedByPerson: true } : {}), ...(saidByPerson(message) ? { askedByPerson: true } : {}),
          ...(asked ? { askedByCustomer: { pickedDate: asked.pickedDate } } : {}), ...(confirms && asked!.by === "email" ? { confirmByEmail: async (words: string) => {
            // In the card's own email conversation, the way reply_by_email answers there.
            const [{ readCardRow }, { createCardTools }] = await Promise.all([import("./followThrough"), import("./followThroughTools")]);
            const card = await readCardRow(db, fromCard!);
            const sent = card ? await (await createCardTools(db, card, { name: ACTOR.name, channel: message.channel ?? "command", place: "", role: "" })).run("reply_by_email", { text: words }) : null;
            return { ok: sent?.action?.ok === true, error: sent?.action?.summary };
          } } : {}),
          readSetting: async () => "true", textCustomer: input.textCustomer === true || confirms, senderName: ACTOR.name, closer: { ...ACTOR } });
        // Booking CRM and the schedule show the change straight away (owner, 2026-12-25), the same signal Instinct's changes send.
        if (outcome !== "off") try { (await import("../sseBroadcast")).broadcastOpsUpdate("booking_funnel_update"); } catch { /* refresh only */ }
        const view = await getBookingActionView(db, changeId).catch(() => null);
        const autopilot = (view?.record as { autopilot?: { done?: string[]; remaining?: string[] } } | undefined)?.autopilot;
        // Whoever makes the change keeps the card: nobody else is woken for the conflict or short gap it left (./followThrough).
        const stillOpen = outcome === "resolved" ? await (await import("./followThrough")).keepChangedCard(db, taskId, { name: ACTOR.name }, broadcast as never) : [];
        const told = (autopilot?.done ?? []).some((line) => /^Confirmation (?:sent|emailed) to the customer/.test(line));
        const result = { taskId, outcome, done: autopilot?.done ?? [], remaining: autopilot?.remaining ?? [], ...(headsUp ? { headsUp } : {}),
          ...(stillOpen.length ? { stillOpen, yours: `Task #${taskId} is yours now: no other teammate looks at this. Say in your message what is still open and what can be done about it, so a person can decide.` } : {}),
          ...(fromCard && outcome === "resolved" ? { customer: told ? `Told: LeadFlow's confirmation went out ${asked?.by === "email" ? "in their email conversation" : "by text"}. Don't write them about this change again.`
            : asked?.paused ? "Not told: someone in the office is texting with them. If they still need to know, write it with the tool (it waits on the card for a click)."
            : asked ? "Not told: LeadFlow's confirmation couldn't be sent. The change itself is made. If they need to know, write it with the tool (it waits on the card for a click)."
            : "Not told: this isn't the customer's own card. If they need to know, write it with the tool (it waits on the card for a click)." } : {}) };
        if (outcome === "off") return done(name, { ...result, note: "LeadFlow doesn't make this kind of change by itself; it's on the task card for staff to confirm." }, `Task #${taskId} "${title}": left for staff to confirm`);
        return { output: result, action: { tool: name, ok: outcome === "resolved", summary: `Task #${taskId} "${title}": ${outcome}${headsUp ? `. ${headsUp}` : ""}` } };
      }
      case "team_emergency": {
        const wanted = text(input.team);
        const teams = matchTeams((await (await import("../teamPhones")).listTeamPhones(db)).map((team) => ({ ...team })), wanted);
        if (!teams.length) return fail(name, `No active team is called "${wanted}".`);
        if (teams.length > 1) return fail(name, `"${wanted}" could be ${teams.map((team) => team.teamName).join(", ")}. Which one?`);
        const team = teams[0]!;
        const jobIds = Array.isArray(input.jobIds) ? input.jobIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 30) : [];
        const started = await (await import("../emergencyCase")).startEmergency(db, { teamId: team.teamId, reason: text(input.reason) || null, startedBy: ACTOR.name,
          jobIds: jobIds.length ? jobIds : null });
        if (started.error) return fail(name, started.error);
        return done(name, { cardId: started.cardId, alreadyOpen: started.alreadyOpen, team: team.teamName,
          next: jobIds.length ? "The customers are being told and the jobs offered to the other teams." : "I asked the team which of today's jobs they can't make." },
          started.alreadyOpen ? `${team.teamName}'s emergency was already open` : `Emergency started: ${team.teamName}`);
      }
      case "dont_send_team": {
        const checked = await checkedPhone(input);
        if ("error" in checked) return fail(name, checked.error);
        const { phone } = checked;
        const prefs = await import("../teams/teamPreferences");
        const avoid = input.remove !== true;
        const saved = await prefs.setAvoidTeamForPhone(db, { phone, team: text(input.team), avoid, source: "agent", setBy: ACTOR.name,
          quote: text(input.said) || null, nowMs: now(), today: (await import("../leadflowJobsService")).getEasternBusinessDate() });
        if (!saved.saved) return fail(name, saved.error);
        return done(name, { saved: true, dontSend: avoid, team: saved.team.name, bookings: saved.bookingIds, changed: saved.changed.length, note: "Nothing on the schedule was moved." },
          avoid ? `Don't send: ${saved.team.name}` : `Took ${saved.team.name} off the don't-send list`);
      }
      case "preferred_team": {
        const checked = await checkedPhone(input);
        if ("error" in checked) return fail(name, checked.error);
        const { phone } = checked;
        const prefs = await import("../teams/teamPreferences");
        const wanted = text(input.team);
        const said = text(input.said) || null;
        const today = (await import("../leadflowJobsService")).getEasternBusinessDate();
        if (/^(none|clear|no preference|remove)$/i.test(wanted)) {
          const bookingIds = await prefs.preferenceBookingsForPhone(db, phone, today);
          if (!bookingIds.length) return fail(name, "This customer has no open LeadFlow booking.");
          const { changed } = await prefs.saveTeamPreference(db, { bookingIds, team: null, source: "agent", setBy: ACTOR.name, quote: said, nowMs: now() });
          return done(name, { cleared: true, bookings: bookingIds, changed: changed.length }, changed.length ? "Cleared the preferred team" : "No preferred team was saved");
        }
        const saved = await prefs.setPreferredTeamForPhone(db, { phone, team: wanted, source: "agent", setBy: ACTOR.name, quote: said, nowMs: now(), today });
        if (!saved.saved) return fail(name, saved.error);
        return done(name, { saved: true, team: saved.team.name, bookings: saved.bookingIds, changed: saved.changed.length, note: "Nothing on the schedule was moved." },
          `Preferred team: ${saved.team.name}`);
      }
      case "book_cleaning": {
        // The booking's own name is who it's for (a new customer is booked with the number the team or the customer gave).
        const checked = await checkedPhone(input, "name");
        if ("error" in checked) return fail(name, checked.error);
        const { phone } = checked;
        const { createSalesAgentBooker } = await import("../instinct/salesAgent/booking");
        const { phone: _phone, textCustomer: _text, ...raw } = input;
        // The team asked for this booking, so the AI booking switch and pause don't stop it.
        const book = createSalesAgentBooker(db, phone, { allowed: async () => true, nowMs: now });
        const result = await book(raw as never, []);
        if (!result.booked) return fail(name, result.reason);
        const base = { booked: true, bookingId: result.booking.bookingId, bookingNumber: result.booking.publicBookingNumber, paymentUrl: result.booking.paymentUrl };
        if (input.textCustomer !== true && !await tellsCustomerOnCard(phone)) return done(name, { ...base, confirmationText: "not sent (not asked to text the customer)" }, `Booked #${result.booking.publicBookingNumber}; customer not texted`);
        const sent = await sendText(phone, result.booking.confirmationText, null);
        const output = { ...base, confirmationText: sent.ok ? "sent" : `not sent: ${sent.error}` };
        return { output, action: { tool: name, ok: sent.ok, summary: `Booked #${result.booking.publicBookingNumber}${sent.ok ? "; You're booked text sent" : "; confirmation text NOT sent"}` } };
      }
      case "send_payment_link": {
        const bookingId = positive(input.bookingId);
        if (!bookingId) return fail(name, "Give the LeadFlow booking id.");
        const [{ createPaymentLink, sendPaymentLink }, { sendSms }] = await Promise.all([import("../bookingPaymentLink"), import("../openphone")]);
        const link = await createPaymentLink(db, bookingId);
        // Recipient check (owner-approved 2027-01-01): the link goes to the booking's own phone; a booking that isn't the person's
        // the AI named is refused.
        const meant = text(input.customerName);
        if (meant && link.customerName && !(await import("./recipientCheck")).sameName(meant, link.customerName))
          return fail(name, `Not sent: booking ${bookingId} is ${link.customerName}'s, not ${meant}'s. Check the booking id (upcoming_visits).`);
        // Never a second card link in a day, whoever sent the first (owner, 2026-12-23).
        const { recentCardLinkText } = await import("./paymentLinkRepeat");
        const earlier = link.customerPhone ? await recentCardLinkText(db, link.customerPhone, now()) : null;
        if (earlier) {
          const when = new Date(earlier.at).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" });
          return fail(name, `Not sent: ${link.customerName} already got a card link ${when} (from ${earlier.by}). Don't send another; staff can resend it from the Booking CRM if needed.`);
        }
        const own = text(input.text);
        const body = own ? (own.includes("{link}") ? own.replace("{link}", link.url) : `${own}\n${link.url}`) : link.message;
        // Sent with the existing sender, and added to the customer's conversation as Maya (her name and picture).
        const sendAsMaya: typeof sendSms = async (params) => {
          const result = await sendSms(params);
          if (result.success) await recordAsMaya(params.to, params.content, result.messageId ?? null).catch(() => undefined);
          return result;
        };
        await sendPaymentLink(db, { bookingId, token: link.token, message: body }, sendAsMaya);
        return done(name, { sent: true, to: link.customerName }, `Sent the payment link for booking ${bookingId} to ${link.customerName}`);
      }
      case "get_eta": {
        const checked = await checkedPhone(input);
        if ("error" in checked) return fail(name, checked.error);
        const { phone } = checked;
        const { startInstinctEtaRequest } = await import("../instinct/etaRequest");
        // The team asked for it, so a pause on Instinct for this customer doesn't stop it.
        const textCustomer = input.textCustomer === true || await tellsCustomerOnCard(phone);
        const outcome = await startInstinctEtaRequest(db, await binding(phone, "eta"), { isPaused: async () => false, ...(textCustomer ? {} : { agentName: ACTOR.name }) });
        const ok = ["asked", "asked_again", "already_asked", "not_needed"].includes(outcome);
        const meaning: Record<string, string> = { asked: textCustomer ? "The team was texted for their ETA; the customer gets it when they answer." : "The team was texted for their ETA; their answer goes on the Get ETA card (the customer isn't texted).", asked_again: "The team was asked again.",
          already_asked: "The team was already asked and we're waiting for them.", not_needed: "An update already came in; nothing to ask.",
          task: "It couldn't be asked automatically; a task card was made for staff.", failed_task: "Something went wrong; a task card was made for staff.", paused: "Paused." };
        return { output: { outcome, meaning: meaning[outcome] ?? outcome }, action: { tool: name, ok, summary: `Get ETA: ${outcome}` } };
      }
      case "create_task": {
        const title = text(input.title);
        const items = (Array.isArray(input.items) ? input.items : []).map(text).filter(Boolean).slice(0, 10);
        if (!title || !items.length) return fail(name, "A task needs a title and at least one step.");
        const checked = await checkedPhone(input);
        if ("error" in checked) return fail(name, checked.error);
        const { phone } = checked;
        const { createInstinctTask, sourceFromBinding } = await import("../instinct/etaRequest");
        const source = sourceFromBinding(await binding(phone, "task"));
        // The person's open card from today takes these steps instead of a new card (owner, 2026-12-27: one card per person).
        let addedTo: number | null = null;
        const id = await createInstinctTask(db, source, { title, items: items.map((item) => ({ title: item })) }, source.sourceMessageId.slice(0, 128), now,
          { mergeIntoOpenTask: { itemPrefix: "maya", onMerged: (taskId) => { addedTo = taskId; } } });
        if (id === null) return fail(name, "The task could not be created.");
        if (addedTo !== null) return done(name, { taskId: id, addedToOpenTask: true }, `Added to task #${id} "${title}": ${items.join("; ")}`.slice(0, 300));
        // Theirs already: no other teammate is woken for it (./followThrough).
        await (await import("./followThrough")).keepMadeCard(db, id, { name: ACTOR.name }, broadcast as never);
        return done(name, { taskId: id }, `Created task #${id} "${title}"`);
      }
      case "claim_task": {
        const id = positive(input.taskId);
        if (!id) return fail(name, "Give the task id.");
        const task = await (await tasksStore()).claimTask(id, { ...ACTOR });
        return done(name, { task: taskSummary(task as never) }, `Claimed task #${id}`);
      }
      case "complete_task_item": {
        const id = positive(input.taskId);
        const itemId = text(input.itemId);
        if (!id || !itemId) return fail(name, "Give the task id and the item id.");
        const store = await tasksStore(), step = saidByPerson(message) ? (await store.get(id).catch(() => null))?.items.find((item) => item.id === itemId && !item.completedBy) : null;
        if (step && isMoneyStep(step.title) && !await moneySettled(db, message)) return moneyOpen(id, { tick: [], held: [step], left: [] });
        const task = await store.completeItem(id, itemId, { ...ACTOR });
        return done(name, { task: taskSummary(task as never) }, `Ticked ${itemId} on task #${id}`);
      }
      case "complete_task": {
        const id = positive(input.taskId);
        if (!id) return fail(name, "Give the task id.");
        const store = await tasksStore();
        const current = await store.get(id).catch(() => null);
        if (!current) return closeCardFor(id, text(input.forPerson), text(input.note));
        if (current.status === "done") return done(name, { task: taskSummary(current as never) }, `Task #${id} was already done`);
        // Closing it out for someone (owner-approved 2026-12-20): in their name, taken over from whoever had it.
        const forPerson = text(input.forPerson);
        const person = forPerson ? await staffMember(/^(me|myself)$/i.test(forPerson) ? message.authorName : forPerson) : null;
        if (forPerson && !person) return fail(name, `I couldn't tell who "${forPerson}" is on the team. Use their full name.`);
        // Only what the person covered, and never an open money decision by a general "I handled it" (./handledByPerson).
        const open = current.items.filter((item) => !item.completedBy);
        if (saidByPerson(message) && open.length) {
          const items = (Array.isArray(input.items) ? input.items : []).filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map((item) => item.trim());
          const handled = stepsHandled(open, { items, wholeCard: input.whole_card === true, person: person?.name ?? null, settled: !open.some((step) => isMoneyStep(step.title)) || await moneySettled(db, message) });
          if (typeof handled === "string") return { output: { error: handled } };
          if (handled.held.length || handled.left.length) {
            if (!person && current.owner && current.owner.id !== ACTOR.id) return fail(name, `Task #${id} is claimed by ${current.owner.name}; only they can mark it done.`);
            for (const step of handled.tick) await store.tickItem(id, step.id, person ?? { ...ACTOR });
            return moneyOpen(id, handled, person?.name);
          }
        }
        if (person) {
          const previous = current.owner && current.owner.id !== person.id ? current.owner : null;
          if (!current.owner) await store.claimTask(id, person);
          else if (previous) await store.claimTask(id, person, previous.id);
          const note = [`Closed by ${ACTOR.name} for ${person.name}.`, text(input.note)].filter(Boolean).join(" ");
          const task = await store.completeTask(id, note, person);
          return done(name, { task: taskSummary(task as never), closedFor: person.name, ...(previous ? { tookOverFrom: previous.name } : {}) },
            `Marked task #${id} done for ${person.name}${previous ? ` (taken over from ${previous.name})` : ""}`);
        }
        if (current.owner && current.owner.id !== ACTOR.id) return fail(name, `Task #${id} is claimed by ${current.owner.name}; only they can mark it done.`);
        if (!current.owner) await store.claimTask(id, { ...ACTOR });
        const task = await store.completeTask(id, text(input.note) || undefined, { ...ACTOR });
        return done(name, { task: taskSummary(task as never) }, `Marked task #${id} done`);
      }
      case "add_note": {
        const bookingId = positive(input.bookingId);
        const note = text(input.text);
        if (!bookingId || !note) return fail(name, "Give the booking id and the note.");
        const { addOfficeNote } = await import("../bookingNotesService");
        await db.transaction(async (tx: Db) => addOfficeNote(tx, { bookingId, text: note, actor: { ...ACTOR } }));
        // The whole note kept for the board's done box (owner-approved 2026-12-27: long notes cut there, with Show). Display only.
        return done(name, { saved: true }, `Added a note to booking ${bookingId}: "${note.slice(0, 120)}"`, note);
      }
      case "find_team_member": {
        const query = text(input.name);
        if (!query) return { output: { error: "Say which name to look for." } };
        const [{ cleanerProfiles }, { and, eq, like }] = await Promise.all([import("../../drizzle/schema"), import("drizzle-orm")]);
        const rows = await db.select({ name: cleanerProfiles.name, phone: cleanerProfiles.phone, language: cleanerProfiles.language })
          .from(cleanerProfiles).where(and(eq(cleanerProfiles.isActive, 1), like(cleanerProfiles.name, `%${query.replace(/[%_\\]/g, "")}%`))); // every match (owner, 2026-12-27)
        return { output: { cleaners: rows, total: rows.length } };
      }
      case "call_person": {
        const personName = text(input.personName);
        const about = text(input.about);
        const instructions = text(input.instructions);
        if ((!text(input.phone) && !text(input.record)) || !personName) return fail(name, "Give their record key or phone number, and their name.");
        if (!about || instructions.length < 10) return fail(name, "Say what the call is about and what to tell them.");
        if (!deps.post) return fail(name, "Calls can't be made from here.");
        const checked = await recipients.phone({ phone: input.phone, record: input.record, name: personName, international: true });
        if (!checked.ok) return fail(name, checked.error);
        const phone = checked.value;
        const post = deps.post;
        const [{ placeQueuedAgentCall, pretendCallsOnly }, { MAYA_TEAMMATE }] = await Promise.all([import("./calls"), import("./chat")]);
        const teammate: Teammate = deps.teammate ? { role: "", ...deps.teammate } : MAYA_TEAMMATE;
        const pretend = deps.calls?.pretend ?? await pretendCallsOnly();
        const call = { phone, personName, about: about.slice(0, 200), instructions: instructions.slice(0, 1000),
          audience: input.who === "cleaner" ? "cleaner" as const : "customer" as const, language: input.language === "es" ? "es" as const : "en" as const };
        // In a running plan, the teammate carries on with the next steps when the call ends (owner-approved 2026-12-19).
        const inPlan = deps.continueAfterCall ? await activePlanFor(db, planPlace, teammateName).catch(() => null) : null;
        const continueAfterCall = deps.continueAfterCall;
        const then = inPlan && continueAfterCall ? async (result: import("./calls").AgentCallCheck | null) => {
          const latest = await activePlanFor(db, planPlace, teammateName);
          const outcome = !result ? "Its result never came back." : `Outcome: ${result.status}${result.endedReason && result.status === "failed" ? ` (${result.endedReason})` : ""}. ${result.summary?.trim() ?? ""}`.trim();
          await continueAfterCall(afterCallNote({ personName, outcomeText: outcome, transcript: result?.transcript ?? null, plan: latest?.plan ?? null, requester: message.authorName }));
        } : undefined;
        const callDeps = { post, nowMs: now, byName: ACTOR.name, ...deps.calls, pretend, ...(then ? { then } : {}) };
        // Checked again when it is placed, after the reply is posted; if it no longer checks out, nobody is dialled and the
        // teammate says why in the chat (the failure note of any call that can't be placed).
        queuedCalls.push(async () => {
          const again = await stillVerified(recipientContext, { phone, name: personName, record: text(input.record) || null, international: true });
          if (again.ok && again.value === phone) return placeQueuedAgentCall(db, message, teammate, call, callDeps);
          const why = again.ok ? "The number no longer matches their record." : again.error;
          return placeQueuedAgentCall(db, message, teammate, call, { ...callDeps, pretend: false, place: async () => { throw new Error(`Not called: ${why}`); } });
        });
        return done(name, { calling: true, startsAfterYourReply: true, ...(pretend ? { note: "Staging: a pretend call (nobody is dialled)." } : {}) },
          `Calling ${personName}${pretend ? " (staging pretend call)" : ""}`);
      }
      case "set_timer": {
        if (!canWake) return fail(name, "Timers can't be set from here.");
        // Felix on his own (owner, 2026-12-30, ./felixPause): while it's off, his timers would never run, so none is set.
        if (isFelix(deps.teammate?.name) && !(await felixSwitch()).on) return fail(name, "Your own follow-ups are paused in Settings, so a timer can't be set now. Say so, and that someone on the team needs to check back themselves.");
        const check = text(input.check);
        if (check.length < 5) return fail(name, "Say what to check then and what to do.");
        const when = reminderTime({ at: input.at, inMinutes: input.inMinutes }, now());
        if (!when.ok) return fail(name, when.error);
        if (when.ms - now() > AGENT_TIMER_MAX_MS) return fail(name, "A timer can be at most 30 days ahead; set a reminder for someone instead.");
        const timer = newTimer({ dueAt: when.ms, check, requester: message.authorName, requestId: message.id, setAt: now(), sequence: timersSet.length + 1 });
        timersSet.push(timer);
        return done(name, { set: true, checksAt: easternTime(when.ms) }, `Timer: check at ${easternTime(when.ms)}: "${check.slice(0, 120)}"`);
      }
      case "my_timers": {
        if (!canWake) return fail(name, "Timers can't be used from here.");
        const mine = (await messagesWithWaitingTimers(db, now(), teammateName))
          .flatMap((row) => timersFromMetadata(row.metadata).filter((timer) => timer.status === "waiting").map((timer) => ({ row, timer })));
        if (input.action === "cancel") {
          const id = text(input.timerId);
          const found = mine.find((entry) => entry.timer.id === id);
          if (!found) return fail(name, "There's no waiting timer with that id; list them first.");
          const cancelled = await cancelTimer(db, found.row.id, id, message.authorName);
          if (!cancelled) return fail(name, "That timer isn't waiting any more (it already ran or was cancelled).");
          broadcast("new_message", { channel: found.row.channel ?? "command", threadParentId: found.row.threadParentId ?? undefined });
          return done(name, { cancelled: true }, `Cancelled the timer for ${easternTime(found.timer.dueAt)}: "${found.timer.check.slice(0, 120)}"`);
        }
        return { output: { timers: mine.map(({ timer }) => ({ timerId: timer.id, checksAt: easternTime(timer.dueAt), check: timer.check, setBy: timer.requester })), total: mine.length } };
      }
      case "set_reminder": {
        const body = text(input.text);
        if (!body) return fail(name, "Say what to remind them.");
        const when = reminderTime({ at: input.at, inMinutes: input.inMinutes }, now());
        if (!when.ok) return fail(name, when.error);
        const wanted = text(input.forPerson);
        let person = message.authorName.trim();
        if (wanted) {
          const found = personNamed(wanted, await activePeople());
          if (!found) return fail(name, `I couldn't tell who "${wanted}" is on the team. Use their full name.`);
          person = found;
        }
        const [{ opsReminders }] = await Promise.all([import("../../drizzle/schema")]);
        const reminderBody = `@${person} ${body}`.slice(0, 1000);
        await db.insert(opsReminders).values({ channel: deps.teammate?.channel ?? "command", body: reminderBody, authorName: ACTOR.name,
          triggerAt: when.ms, callerId: reminderOwnerKey(person) });
        return done(name, { set: true, for: person, at: reminderWhen(when.ms) }, `Reminder for ${person} at ${reminderWhen(when.ms)}: "${body.slice(0, 120)}"`);
      }
      case "team_availability": {
        const { listTeamAvailabilityNotes } = await import("../instinct/cleanerNotices");
        const zone = { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } as const;
        // Owner, 2026-12-27: "Remove the caps that hide data" — every note of the 14 days.
        const notes = (await listTeamAvailabilityNotes(db, now(), { all: true })).map((note) => ({
          from: note.from, texted: note.at ? new Date(note.at).toLocaleString("en-US", zone) : null, said: note.said,
          items: note.items, staffStillNeedToAct: note.needsStaff, taskId: note.taskId,
        }));
        return { output: { notes, total: notes.length, covers: "the last 14 days" } };
      }
      case "payments_check": {
        const { paymentsCheck, PAYMENT_CHECKS } = await import("./paymentsCheck");
        const checks = (Array.isArray(input.checks) ? input.checks : []).filter((check): check is typeof PAYMENT_CHECKS[number] => (PAYMENT_CHECKS as readonly unknown[]).includes(check));
        return { output: await paymentsCheck(db, now(), checks) };
      }
      case "quality_check": {
        const { qualityCheck, QUALITY_CHECKS } = await import("./qualityCheck");
        const checks = (Array.isArray(input.checks) ? input.checks : []).filter((check): check is typeof QUALITY_CHECKS[number] => (QUALITY_CHECKS as readonly unknown[]).includes(check));
        return { output: await qualityCheck(db, now(), checks) };
      }
      case "sales_check": {
        const { salesCheck, SALES_CHECKS } = await import("./salesCheck");
        const checks = (Array.isArray(input.checks) ? input.checks : []).filter((check): check is typeof SALES_CHECKS[number] => (SALES_CHECKS as readonly unknown[]).includes(check));
        return { output: await salesCheck(db, now(), checks) };
      }
      case "hr_check": {
        const { hrCheck, HR_CHECKS } = await import("./hrCheck");
        // Only the hiring or payroll checks this board's pages cover (./pageAccess); all of them on Command Chat.
        const allowed = allowedHrChecks(pages);
        const asked = (Array.isArray(input.checks) ? input.checks : []).filter((check): check is typeof HR_CHECKS[number] => (HR_CHECKS as readonly unknown[]).includes(check));
        const checks = asked.filter((check) => allowed.includes(check));
        if (asked.length && !checks.length) return { output: notOnBoard(name, pages) };
        const all = allowed.length === HR_CHECKS.length;
        return { output: await hrCheck(db, now(), checks.length ? checks : all ? [] : allowed as typeof HR_CHECKS[number][]) };
      }
      case "bookings_report": {
        const { getEasternBusinessDate } = await import("../leadflowJobsService");
        const from = text(input.from) || getEasternBusinessDate(new Date(now()));
        const to = text(input.to) || from;
        if (!isDay(from) || !isDay(to)) return { output: { error: "Give the days as YYYY-MM-DD." } };
        if (to < from) return { output: { error: "The last day is before the first day." } };
        const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
        if (days > BOOKINGS_REPORT_MAX_DAYS) return { output: { error: `At most ${BOOKINGS_REPORT_MAX_DAYS} days at a time.` } };
        const [{ getUnifiedBookingDetails }, { businessLocalDateTimeToUtcMs }, { BOOKING_TIME_ZONE }] = await Promise.all([
          import("../unifiedBookingMetrics"), import("../utils/businessTime"), import("../../shared/easternTime")]);
        // The Metrics page's "booked today" (bookings.todayStats): New York midnight to New York midnight.
        const start = new Date(businessLocalDateTimeToUtcMs(from, "00:00", BOOKING_TIME_ZONE));
        const end = new Date(businessLocalDateTimeToUtcMs(nextDay(to), "00:00", BOOKING_TIME_ZONE));
        const details = await getUnifiedBookingDetails(db, start, end);
        const dollars = (cents: unknown) => Math.round(Number(cents ?? 0) / 100);
        const byPerson = new Map<string, { bookedBy: string; count: number; revenue: number }>();
        for (const row of details) {
          const who = row.bookedByAgentName || "Not recorded";
          const entry = byPerson.get(who) ?? { bookedBy: who, count: 0, revenue: 0 };
          entry.count += 1;
          entry.revenue += dollars(row.totalCents);
          byPerson.set(who, entry);
        }
        return { output: { from, to, count: details.length, revenueDollars: details.reduce((sum, row) => sum + dollars(row.totalCents), 0),
          byPerson: Array.from(byPerson.values()).sort((a, b) => b.count - a.count),
          // Owner, 2026-12-27: "Remove the caps that hide data" — every booking in the days asked.
          bookings: details.map((row) => ({ customer: row.customerName, bookedBy: row.bookedByAgentName || null, amountDollars: dollars(row.totalCents) })) } };
      }
      case "metrics_report": {
        const range = ["today", "7d", "30d", "90d", "12m"].includes(text(input.range)) ? text(input.range) : "12m";
        const { metricsOverview } = await import("../metricsRouter");
        const overview = await metricsOverview(db, range);
        return { output: { range, ...overview, note: "Revenue is from completed jobs; leads and booked are from lead conversations, as on the Metrics page." } };
      }
      case "booking_notes": {
        const bookingId = Number(input.bookingId);
        const phone = input.phone == null || input.phone === "" ? null : await phoneOf(input.phone);
        if (input.phone && !phone && !(bookingId > 0)) return { output: { error: "That isn't a US phone number." } };
        const [{ bookingNotesFor }, { getEasternBusinessDate }] = await Promise.all([import("./pageReaders"), import("../leadflowJobsService")]);
        return { output: await bookingNotesFor(db, { phone, bookingId: bookingId > 0 ? bookingId : null, currentOnly: input.current_only === true }, getEasternBusinessDate(new Date(now()))) };
      }
      case "schedule_week": {
        const [{ scheduleWeek }, { getEasternBusinessDate }] = await Promise.all([import("./pageReaders"), import("../leadflowJobsService")]);
        return { output: await scheduleWeek(db, input, getEasternBusinessDate(new Date(now())), now()) };
      }
      case "inbox_list": case "calls_list": case "emails_list": case "invoices_list": case "payroll_report": {
        const [readers, { getEasternBusinessDate }] = await Promise.all([import("./pageReadersB"), import("../leadflowJobsService")]);
        const today = getEasternBusinessDate(new Date(now()));
        if (name === "inbox_list") return { output: await readers.inboxList(db, input, today, now()) };
        if (name === "calls_list") return { output: await readers.callsList(db, input, today) };
        if (name === "emails_list") return { output: await readers.emailsList(db, input, today) };
        if (name === "invoices_list") return { output: await readers.invoicesList(input, today) };
        return { output: await readers.payrollReport(db, input, today) };
      }
      case "day_texts": {
        const [{ dayTexts }, { getEasternBusinessDate }] = await Promise.all([import("./dayTexts"), import("../leadflowJobsService")]);
        return { output: await dayTexts(db, input, getEasternBusinessDate(new Date(now())), now()) };
      }
      case "board_history": {
        // A teammate searches their own board; Maya in Command Chat (who reads every page) can search any board.
        const own = deps.teammate?.channel ?? "command";
        const wanted = text(input.board);
        const board = own === "command" && wanted ? boardChannel(wanted) : own;
        if (!board) return { output: { error: `There's no board called "${wanted}". The boards: ${boardLabels().join(", ")}.` } };
        return { output: await searchBoardHistory(db, board, input, now(), historyShown) };
      }
      case "ratings": {
        const { ratingsCheck } = await import("./ratingsCheck");
        return { output: await ratingsCheck(db, now(), { from: input.from, to: input.to, team: input.team }) };
      }
      case "find_team": {
        const teams = matchTeams(await teamsWithLanguage(), text(input.name));
        return { output: { teams, total: teams.length } };
      }
      case "text_team": {
        const body = text(input.text);
        if (!body) return fail(name, "The text is empty.");
        if (body.length > 1600) return fail(name, "The text is too long (1600 characters at most).");
        const wantedTeam = text(input.team);
        let to: string | null = null;
        let who = "";
        let language = "en";
        if (wantedTeam) {
          const teams = matchTeams(await teamsWithLanguage(), wantedTeam);
          if (!teams.length) return fail(name, `No active team is called "${wantedTeam}".`);
          if (teams.length > 1) return fail(name, `"${wantedTeam}" could be ${teams.map((team) => team.teamName).join(", ")}. Which one?`);
          const team = teams[0]!;
          if (!team.phone) return fail(name, `${team.teamName} has no phone saved (Settings → Team phones).`);
          to = await phoneOf(team.phone);
          who = team.teamName;
          language = team.language;
        } else {
          to = await phoneOf(input.phone);
          if (!to) return fail(name, "Give the team's name, or a cleaner's phone from find_team_member.");
          const cleaner = await cleanerByPhone(to);
          if (!cleaner) return fail(name, "That number isn't a team or cleaner. For a customer use text_customer.");
          // Recipient check: the cleaner meant (when named) must be the one on that number.
          const meant = text(input.cleanerName);
          if (meant && !(await import("./recipientCheck")).sameName(meant, cleaner)) return fail(name, `Nothing was sent: that number is ${cleaner}'s, not ${meant}'s. Check who you mean (find_team_member).`);
          who = cleaner;
        }
        if (!to) return fail(name, `${who}'s phone isn't a US number.`);
        // No limit on teams texted one by one (owner, 2026-12-28): rule A's 2-team cap is gone.
        const sent = await sendText(to, body, who);
        if (!sent.ok) return fail(name, sent.error);
        textedThisTurn.set(phoneKey(to), { phone: to, name: who, language, at: now() });
        return done(name, { sent: true, to: who }, `Texted ${who}: "${body.slice(0, 160)}"`, body);
      }
      case "group_text": {
        const title = text(input.title).slice(0, 120);
        const english = text(input.text);
        const spanish = text(input.text_es) || null;
        if (!title || !english) return fail(name, "Give the group text a title and the text.");
        if (english.length > 1600 || (spanish?.length ?? 0) > 1600) return fail(name, "The text is too long (1600 characters at most).");
        if (!deps.post) return fail(name, "Group texts can't be drafted here.");
        const date = text(input.date);
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(name, "Give the date as YYYY-MM-DD.");
        const people: Array<{ phone: string; name: string; language: string; note: string | null; included: boolean; sentAtMs: number | null }> = [];
        const notReachable: string[] = [];
        let unassigned = 0;
        if (text(input.who).toLowerCase() === "customers") {
          // Customers (owner-approved 2026-12-23): everyone with a cleaning that day (the Day Board's own filter), one text
          // each even with two cleanings, and/or the customers named. They get the English text from the customer line.
          const named = Array.isArray(input.customers) ? input.customers as Array<Record<string, unknown>> : [];
          if (!date && !named.length) return fail(name, "Say which customers: a date (every customer with a cleaning that day) or the customers with their phones.");
          const picked = new Map<string, { phone: string; name: string; cleanings: number }>();
          const noPhone: string[] = [];
          if (date) {
            const [{ leadflowJobs }, { and, eq, notInArray }] = await Promise.all([import("../../drizzle/schema"), import("drizzle-orm")]);
            const rows = await db.select({ customerName: leadflowJobs.customerName, customerPhone: leadflowJobs.customerPhone }).from(leadflowJobs)
              .where(and(eq(leadflowJobs.jobDate, date), notInArray(leadflowJobs.bookingStatus, ["cancelled", "rescheduled", "missing_from_launch27"])));
            for (const row of rows as Array<{ customerName: string | null; customerPhone: string | null }>) {
              const who = (row.customerName ?? "").trim() || "A customer";
              const phone = row.customerPhone ? await phoneOf(row.customerPhone) : null;
              if (!phone) { if (!noPhone.includes(who)) noPhone.push(who); continue; }
              const current = picked.get(phoneKey(phone));
              picked.set(phoneKey(phone), { phone, name: current?.name ?? who, cleanings: (current?.cleanings ?? 0) + 1 });
            }
          }
          for (const one of named) {
            const who = text(one?.name);
            const raw = await phoneOf(one?.phone);
            if (!raw) { notReachable.push(`${who || text(one?.phone) || "A customer"} (not a US phone)`); continue; }
            // Recipient check: each customer named must be the one on that number; anyone who isn't is left out and said.
            const checked = await recipients.phone({ phone: raw, record: one?.record, name: who });
            if (!checked.ok) { notReachable.push(`${who || "A customer"} (not checked: ${checked.error})`); continue; }
            const phone = checked.value;
            if (!picked.has(phoneKey(phone))) picked.set(phoneKey(phone), { phone, name: who || phone, cleanings: 0 });
          }
          for (const missing of noPhone) notReachable.push(`${missing} (no phone saved)`);
          for (const customer of Array.from(picked.values())) {
            const already = customersTextedThisTurn.get(phoneKey(customer.phone));
            people.push({ phone: customer.phone, name: customer.name, language: "en", included: !already, sentAtMs: already?.at ?? null,
              note: already ? textedOneByOne(already.at) : customer.cleanings ? `${customer.cleanings} ${customer.cleanings === 1 ? "cleaning" : "cleanings"}` : null });
          }
          for (const [key, texted] of Array.from(customersTextedThisTurn.entries())) {
            if (people.some((person) => phoneKey(person.phone) === key)) continue;
            people.push({ phone: texted.phone, name: texted.name, language: "en", included: false, sentAtMs: texted.at, note: textedOneByOne(texted.at) });
          }
          if (!people.length) return fail(name, notReachable.length ? `Nobody to text: ${notReachable.join("; ")}.` : "Nobody matches (no customer has a cleaning that day).");
        } else {
          const wanted = Array.isArray(input.teams) ? input.teams.map((one) => text(one)).filter(Boolean) : [];
          if (!date && !wanted.length) return fail(name, "Say who gets it: a date (everyone with a cleaning that day) or the teams.");
          const teams = await teamsWithLanguage();
          const picked = new Map<string, { teamName: string; phone: string | null; language: string; cleanings: number }>();
          const add = (team: { teamName: string; phone: string | null; language: string }, cleanings = 0) => {
            const current = picked.get(team.teamName.toLowerCase());
            picked.set(team.teamName.toLowerCase(), { ...team, cleanings: (current?.cleanings ?? 0) + cleanings });
          };
          const notFound: string[] = [];
          if (date) {
            const [{ leadflowJobs }, { and, eq, notInArray }] = await Promise.all([import("../../drizzle/schema"), import("drizzle-orm")]);
            // The Day Board's own filter, as schedule_for_day uses it.
            const rows = await db.select({ teamName: leadflowJobs.teamName }).from(leadflowJobs)
              .where(and(eq(leadflowJobs.jobDate, date), notInArray(leadflowJobs.bookingStatus, ["cancelled", "rescheduled", "missing_from_launch27"])));
            for (const row of rows as Array<{ teamName: string | null }>) {
              const teamName = (row.teamName ?? "").trim();
              if (!teamName) { unassigned += 1; continue; }
              const team = teams.find((one) => one.teamName.trim().toLowerCase() === teamName.toLowerCase());
              if (team) add(team, 1); else if (!notFound.includes(teamName)) notFound.push(teamName);
            }
          }
          if (wanted.some((one) => one.toLowerCase() === "all")) teams.forEach((team) => add(team));
          else for (const one of wanted) {
            const matches = matchTeams(teams, one);
            if (matches.length === 1) add(matches[0]!);
            else if (matches.length > 1) return fail(name, `"${one}" could be ${matches.map((team) => team.teamName).join(", ")}. Which one?`);
            else notFound.push(one);
          }
          for (const team of Array.from(picked.values())) {
            const phone = team.phone ? await phoneOf(team.phone) : null;
            if (!phone) { notReachable.push(`${team.teamName} (no phone saved)`); continue; }
            const already = textedThisTurn.get(phoneKey(phone));
            people.push({ phone, name: team.teamName, language: team.language, included: !already, sentAtMs: already?.at ?? null,
              note: already ? textedOneByOne(already.at) : team.cleanings ? `${team.cleanings} ${team.cleanings === 1 ? "cleaning" : "cleanings"}` : null });
          }
          // Anyone texted one by one this turn but not picked here still goes on the card (owner-approved 2026-12-23):
          // one card with everyone, each with their status. They are never texted again by the card.
          for (const [key, texted] of Array.from(textedThisTurn.entries())) {
            if (people.some((person) => phoneKey(person.phone) === key)) continue;
            people.push({ phone: texted.phone, name: texted.name, language: texted.language, included: false, sentAtMs: texted.at, note: textedOneByOne(texted.at) });
          }
          for (const missing of notFound) notReachable.push(`${missing} (not an active team)`);
          if (!people.length) return fail(name, notReachable.length ? `Nobody to text: ${notReachable.join("; ")}.` : "Nobody matches (no team has a cleaning that day).");
        }
        const { createGroupTextDraft, GROUP_TEXT_MAX_PEOPLE } = await import("../groupTexts");
        if (people.length > GROUP_TEXT_MAX_PEOPLE) return fail(name, `That's ${people.length} people; a group text goes to ${GROUP_TEXT_MAX_PEOPLE} at most.`);
        const draft = await createGroupTextDraft(db, { channel: planPlace.channel, agent: teammateName, requestedBy: message.authorName, requestMessageId: message.id,
          title, textEn: english, textEs: spanish, people, notReachable }, { nowMs: now });
        const ticked = people.filter((person) => person.included).length;
        const alreadyTexted = people.filter((person) => person.sentAtMs).map((person) => person.name);
        // The card goes under this teammate's reply (owner-approved 2026-12-23), posted when the reply is (placeGroupTexts).
        draftedGroupTexts.push({ id: draft.id, title, ticked });
        return done(name, { drafted: true, people: ticked, alreadyTexted, notReachable, unassignedCleanings: unassigned,
          next: `${personAsked ? `It goes out to ${ticked} ${ticked === 1 ? "person" : "people"} as soon as your reply is posted, and the card under your reply shows it sending and the answers: tell ${message.authorName} in a line that it's going out.`
            : `Nothing is sent yet. The card with everyone on it shows under your reply: tell ${message.authorName} it's ready to check and send.`}${alreadyTexted.length ? ` ${alreadyTexted.join(" and ")} ${alreadyTexted.length === 1 ? "was" : "were"} already texted one by one and ${alreadyTexted.length === 1 ? "is" : "are"} on the card as already texted.` : ""} Don't text these people one by one.` },
          `${personAsked ? "Group text" : "Drafted a group text"} to ${ticked} ${ticked === 1 ? "person" : "people"}: "${english.slice(0, 160)}"`);
      }
      case "plan_steps": {
        const steps = cleanSteps(input.steps);
        if (!steps.ok) return { output: { error: steps.error } };
        proposed = steps.steps;
        return { output: { planned: true, steps: steps.steps.length,
          next: `Don't do any step yet. In your reply, tell ${message.authorName} this is your plan and ask them to OK it. The checklist is shown under your reply, so don't list the steps again.` } };
      }
      case "tick_step": {
        const active = await activePlanFor(db, planPlace, teammateName);
        if (!active) return { output: { error: "You have no plan in progress here." } };
        const ticked = tickPlan(active.plan, Number(input.step), text(input.result) as PlanStepStatus, text(input.note) || null);
        if (!ticked.ok) return { output: { error: ticked.error } };
        await savePlan(db, active.row, ticked.plan, broadcast);
        const step = ticked.plan.steps[Number(input.step) - 1]!;
        const allTicked = ticked.plan.state === "finished";
        finished = allTicked ? ticked.plan : null;
        return { output: { ticked: true, plan: ticked.plan.steps.map((current, index) => `${index + 1}. ${current.status}: ${current.text}`), finished: allTicked,
          ...(allTicked ? { next: `Every step is ticked. Your plan's checklist, all ticked, is shown under your reply, so don't list the steps again: tell ${message.authorName} it's done, plus anything they still need to know or decide.` } : {}) },
          action: { tool: name, ok: true, summary: `Step ${input.step} ${step.status}: ${step.text}` } };
      }
      case "my_duties": {
        const me = { name: teammateName, channel: planPlace.channel, place };
        const action = text(input.action);
        if (action === "list") {
          const mine = (await loadDuties(db)).find((agent) => agent.name.trim().toLowerCase() === me.name.trim().toLowerCase());
          return { output: { duties: (mine?.duties ?? []).map((duty, index) => `${index + 1}. ${duty.text}`), updatesFor: mine?.forPerson ?? null,
            checkedEveryMorningAt: `${MORNING_TIME_LABEL} New York time` } };
        }
        if (action !== "add" && action !== "remove") return { output: { error: "action must be add, remove or list." } };
        const saved = await saveDutyChange(db, me, message.authorName, action === "add" ? { action, text: text(input.duty) } : { action, number: Number(input.number) }, now());
        if (!saved.ok) return fail(name, saved.error);
        const list = saved.agent.duties.map((duty, index) => `${index + 1}. ${duty.text}`);
        return done(name, { saved: true, duties: list, updatesFor: saved.agent.forPerson, checkedEveryMorningAt: `${MORNING_TIME_LABEL} New York time` },
          action === "add" ? `Added to my morning duties: "${text(input.duty).slice(0, 160)}"` : `Removed duty ${input.number} from my morning duties`);
      }
      case "show_records": {
        if (!inMeeting) return { output: { error: "Cards are only shown in the morning meeting." } };
        const picks = cleanCardPicks(input);
        if (!picks.length) return { output: { error: "Give the records from your lookups: a cleaning's jobId or bookingId, or a customer's or lead's phone." } };
        if (shown.length >= MAX_CARDS) return { output: { error: `You already showed ${MAX_CARDS} cards.` } };
        shown.push(picks[0]);
        return { output: { shown: true, next: "Now answer as usual." } };
      }
      case "attach_document": {
        const title = text(input.title);
        const body = text(input.text);
        if (!title || !body) return { output: { error: "Give the PDF a title and its text." } };
        // Proposals are always the real one (owner, 2026-12-30: "do the actual proposal 100% of the time and not this generic pdf").
        if (PROPOSAL_WORDS.test(title)) return { output: { error: "Proposals, quotes and estimates are always made with make_proposal (the real proposal, with our prices and design), never as a PDF of your own. Use make_proposal now: it works without a phone number or date." } };
        if (attached.length >= MAX_DOCUMENTS_PER_MESSAGE) return { output: { error: `You already attached ${MAX_DOCUMENTS_PER_MESSAGE} PDFs to this reply.` } };
        const document = await makeDocument(title, body);
        attached.push(document);
        return { output: { attached: document.name, next: "It is attached to your reply. Keep your reply short: the gist, and that the full detail is in the PDF." } };
      }
      case "cleaning_photos": {
        const phone = input.phone == null || input.phone === "" ? null : await phoneOf(input.phone);
        if (input.phone && !phone && !(Number(input.jobId) > 0)) return { output: { error: "That isn't a US phone number." } };
        const [{ cleaningPhotosLookup }, { getEasternBusinessDate }] = await Promise.all([import("./cleaningPhotos"), import("../leadflowJobsService")]);
        return { output: await cleaningPhotosLookup(db, { phone, date: input.date, jobId: input.jobId }, getEasternBusinessDate(new Date(now()))) };
      }
      case "photo_page_link": {
        const { photoPageLinkForTool } = await import("./cleaningPhotos");
        return { output: await photoPageLinkForTool(db, input, now()) };
      }
      case "show_lead_pipeline": {
        const [{ readLeadPipelineToday, pipelineForMaya }, { liveCallPhones }] = await Promise.all([import("../leads/leadPipelineToday"), import("../leads/liveCalls")]);
        const pipeline = await readLeadPipelineToday(db, now(), liveCallPhones(now()));
        pipelineCard = { date: pipeline.date };
        return { output: { ...pipelineForMaya(pipeline), next: "The live card shows under your reply. Keep your reply to a line or two." } };
      }
      case "show_follow_ups": {
        const { readFollowUpBoard, followUpsForMaya } = await import("../leads/followUpBoard");
        const board = await readFollowUpBoard(db, now());
        followUpsCard = { atMs: board.generatedAtMs };
        return { output: { ...followUpsForMaya(board), next: "The live card shows under your reply. Keep your reply to a line or two." } };
      }
      case "show_money_desk": {
        const [{ refreshMoneyDesk, money }, { moneyDeskReplyCard }] = await Promise.all([import("../money/moneyDesk"), import("../money/moneyDeskBoard")]);
        const snapshot = await refreshMoneyDesk(db, now());
        moneyDeskCard = moneyDeskReplyCard(snapshot);
        // Everyone on every list with their details (owner, 2026-12-27: "Remove the caps that hide data").
        const { readTextedMarks, textedKey } = await import("../money/moneyDesk");
        const texted = await readTextedMarks(db).catch(() => ({} as Record<string, { atMs: number; by: string }>));
        return { output: { lists: snapshot.cards.map((card) => ({ list: card.title, key: card.key, people: card.count, total: `${money(card.totalCents)}${card.totalLabel === "a year" ? " a year" : ""}`,
          everyone: card.rows.map((row) => {
            const mark = texted[textedKey(card.key, row.phone)];
            return { name: row.name, phone: row.phone, why: row.detail, tag: row.tag, amount: row.amountCents == null ? null : `${money(row.amountCents)}${row.amountLabel ? ` (${row.amountLabel})` : ""}`,
              ...(row.lateVisits ? { missedVisits: row.lateVisits } : {}), ...(row.offerCents ? { regularOffer: money(row.offerCents) } : {}), ...(row.bookingId ? { bookingId: row.bookingId } : {}),
              textedFromMoneyDesk: mark ? { at: new Date(mark.atMs).toISOString(), by: mark.by } : null };
          }) })),
          next: "The Money Desk cards show under your reply. Every person on each list is above, so you can answer questions, filter, sort or trim it yourself; for complaints or anything else about these people, use look_up_data (when you have it), read_customer or day_texts. To text a trimmed list, use group_text with who \"customers\" and their phones. Keep your reply to a line or two unless you were asked for an analysis." } };
      }
      case "look_up_data": {
        // Only the lookup's own read-only database user and its own 3-connection pool (./lookupDatabase); never the
        // app's connection. Missing or unsafe credentials: the lookup is off.
        const result = deps.lookup ? await deps.lookup(input.sql) : await (async () => {
          const [{ lookupPool, LOOKUP_OFF }, { runReadOnlyLookup }] = await Promise.all([import("./lookupDatabase"), import("./dataLookup")]);
          const found = await lookupPool();
          if ("problem" in found) return { ok: false as const, error: `${LOOKUP_OFF} (${found.problem})` };
          return runReadOnlyLookup(found.pool, input.sql);
        })();
        if (!result.ok) return { output: { error: result.error } };
        // Each answer gets an id, so show_report can take its numbers from these exact rows.
        const lookupId = `L${lookupsThisTurn.size + 1}`;
        lookupsThisTurn.set(lookupId, { id: lookupId, why: text(input.why), answer: result.answer });
        return { output: { lookupId, ...result.answer } };
      }
      case "show_report": {
        const { buildReport } = await import("./reportCard");
        const built = buildReport(input, lookupsThisTurn, now());
        if (!built.ok) return { output: { error: built.error } };
        reportCard = built.report;
        return { output: { shown: true, title: built.report.title, next: "The report card shows under your reply. Give the main finding in one sentence; don't list the card's numbers or write a table." } };
      }
      case "show_todays_jobs": {
        const { readTodaysJobs, todaysJobsForMaya } = await import("../todaysJobsCard");
        const card = await readTodaysJobs(db, now());
        todaysJobsCard = { date: card.date, askedBy: message.authorName };
        return { output: { ...todaysJobsForMaya(card), next: "The live card shows under your reply. Keep your reply to a line or two." } };
      }
      case "attach_photos": {
        const { photosForReply } = await import("./cleaningPhotos");
        const result = await photosForReply(db, input);
        if ("error" in result) return { output: { error: result.error } };
        photoCard = result.photos;
        const count = (kind: string) => result.photos.photos.filter((photo) => photo.kind === kind).length;
        return { output: { attached: true, before: count("before"), after: count("after"), other: count("general"),
          next: "They show under your reply as a Before / After card. Keep your reply short." } };
      }
      case "money_cohorts": {
        const { COHORT_KEYS, cohortSummaries, cohortView, loadCohorts, isCohortKey } = await import("../money/moneyCohorts");
        const { money } = await import("../money/moneyDesk");
        const { people, store, texted } = await loadCohorts(db, now());
        if (input.cohort === undefined || input.cohort === null || input.cohort === "") {
          return { output: { day: store.day, cohorts: cohortSummaries(people, store, texted, now()).map((item) => ({ cohort: item.key, name: item.name, rule: item.rule,
            people: item.count, getsTheText: item.gets, newToday: item.newCount, worth: money(item.worthCents), sentToday: item.sentPeople })) } };
        }
        if (!isCohortKey(input.cohort)) return fail(name, `Unknown cohort. Use one of: ${COHORT_KEYS.join(", ")}.`);
        const view = cohortView(input.cohort, people, store, texted, now());
        return { output: { cohort: view.key, name: view.name, rule: view.rule, text: view.text, textChangedBy: view.textBy, getsTheText: view.gets, leftOut: view.leftOut,
          newToday: view.newCount, worth: money(view.worthCents), areas: view.states, sentToday: view.sentPeople,
          fineTuning: { area: view.choices.state ?? "any", skipTextedThisWeek: view.choices.skipTexted, minPrice: view.choices.minCents ? money(view.choices.minCents) : null, onlyNewToday: view.choices.onlyNew },
          everyone: view.rows.map((row) => ({ name: row.name, phone: row.phone, why: row.detail, area: [row.city, row.state].filter(Boolean).join(", ") || null,
            price: row.priceCents ? money(row.priceCents) : null, newToday: row.isNew, getsTheText: row.gets, ...(row.why ? { leftOutBecause: row.why } : {}) })) } };
      }
      case "money_cohort_change": {
        const { changeCohort, isCohortKey } = await import("../money/moneyCohorts");
        const { money } = await import("../money/moneyDesk");
        if (!isCohortKey(input.cohort)) return fail(name, "Say which cohort: hot, cooling, late, quiet or one_time.");
        const list = (value: unknown) => Array.isArray(value) ? value.map((one) => text(one)).filter(Boolean) : undefined;
        const change = {
          ...(text(input.area) ? { state: /^(any|all|every)/i.test(text(input.area)) ? null : text(input.area) } : {}),
          ...(typeof input.skip_texted_this_week === "boolean" ? { skipTexted: input.skip_texted_this_week } : {}),
          ...(input.min_price !== undefined && input.min_price !== null ? { minDollars: Number(input.min_price) } : {}),
          ...(typeof input.only_new_today === "boolean" ? { onlyNew: input.only_new_today } : {}),
          ...(list(input.remove) ? { remove: list(input.remove) } : {}), ...(list(input.put_back) ? { putBack: list(input.put_back) } : {}),
          ...(input.own_text === true ? { text: null } : text(input.text) ? { text: text(input.text) } : {}),
          ...(input.reset === true ? { reset: true } : {}),
        };
        const changed = await changeCohort(db, input.cohort, change, teammateName, now());
        if (!changed.ok) return fail(name, changed.error);
        broadcast("new_message", { channel: planPlace.channel });
        const view = changed.view;
        return done(name, { changed: true, name: view.name, text: view.text, getsTheText: view.gets, leftOut: view.leftOut, worth: money(view.worthCents),
          ...(changed.notFound.length ? { notOnThisCohort: changed.notFound } : {}), ...(changed.unclear.length ? { whichOne: changed.unclear } : {}),
          next: `Nothing was sent. The board shows the change. Tell ${message.authorName} in a line what changed and how many people get the text now.` },
          `Changed ${view.name}: ${view.gets} ${view.gets === 1 ? "person gets" : "people get"} the text`);
      }
      case "money_cohort_send": {
        const { createCohortGroupText, isCohortKey } = await import("../money/moneyCohorts");
        if (!isCohortKey(input.cohort)) return fail(name, "Say which cohort: hot, cooling, late, quiet or one_time.");
        // Only a person asking in their own message sends a cohort (owner-approved 2026-12-28); a teammate acting on their
        // own only fine-tunes and drafts.
        if (!personAsked) return fail(name, "A cohort is sent only when a person asks for it. Say it's ready and how many people it goes to; they can press Send on the board or ask you to send it.");
        if (draftedGroupTexts.length) return fail(name, "One group text per reply: send the next cohort in your next reply.");
        try {
          const draft = await createCohortGroupText(db, input.cohort, { by: message.authorName, requestMessageId: message.id, nowMs: now() });
          draftedGroupTexts.push({ id: draft.id, title: draft.title, ticked: draft.people });
          return done(name, { sending: true, cohort: draft.name, people: draft.people, text: draft.text,
            next: `It goes out to ${draft.people} ${draft.people === 1 ? "person" : "people"} as soon as your reply is posted (one text a second); the card under your reply shows it sending and the answers. Tell ${message.authorName} in a line.` },
            `Sending ${draft.name} to ${draft.people} ${draft.people === 1 ? "person" : "people"}`, draft.text);
        } catch (error) {
          return fail(name, error instanceof Error ? error.message : "The cohort couldn't be sent.");
        }
      }
      case "call_staff": {
        // Only at a person's direction (owner, 2026-12-26: "they can call at the direction of a human").
        if (message.authorRole !== "office") return fail(name, "You only call someone when a person on the team asks you to.");
        const calls = await import("./teammateCalls");
        const names = Array.isArray(input.people) ? input.people.filter((one): one is string => typeof one === "string") : [];
        const { found, unclear } = calls.matchStaff(await calls.activeStaff(db), names);
        if (unclear.length) return fail(name, `I couldn't tell who ${unclear.join(", ")} is on the staff list. Ask which person they mean.`);
        if (!found.length) return fail(name, "Say who to call.");
        const ask = text(input.message);
        if (!ask) return fail(name, "Say what to tell them and what to find out.");
        const { boardChatTeammates: teammatesOf, MAYA_TEAMMATE: maya } = await import("./chat");
        const channel = message.channel ?? planPlace.channel;
        const role = teammatesOf(planPlace.channel).find((one) => one.name === teammateName)?.role ?? maya.role;
        const rung = calls.ringTeammateCall(await calls.liveTeammateCallDeps(), {
          teammate: { name: teammateName, role, channel: planPlace.channel, place }, to: found, reason: "asked", askedBy: message.authorName,
          place: { channel, parentId: message.threadParentId ?? message.id },
          about: text(input.about) || ask.slice(0, 120),
          brief: `${message.authorName} asked you, in ${place}: "${message.body.slice(0, 1200)}". What to tell them and find out: ${ask}`,
        });
        if (!rung.ok) return fail(name, rung.reason);
        const who = rung.call.ringing.map((person) => person.name).join(", ");
        return done(name, { calling: rung.call.ringing.map((person) => person.name), next: "Their screen is ringing now. Say you're calling them. When the call ends, what they said is posted in this thread." }, `Calling ${who}`);
      }
      case "post_on_board": {
        const channel = boardChannel(text(input.board));
        if (!channel) return { output: { error: `There's no board called "${text(input.board)}". The boards: ${boardLabels().join(", ")}.` } };
        const body = text(input.text);
        if (!body) return { output: { error: "Write the message to post." } };
        if (!deps.post) return { output: { error: "Posting on a board isn't available here." } };
        const docTitle = text(input.documentTitle);
        const docText = text(input.documentText);
        const document = docTitle && docText ? await makeDocument(docTitle, docText) : null;
        const label = boardLabels().find((one) => boardChannel(one) === channel)!;
        const { postMayaMessage } = await import("./chat");
        const me = { name: teammateName, role: "", channel: planPlace.channel, place };
        const id = await postMayaMessage(db, message, body.slice(0, 4000), deps.post, null, me, { channel, mediaUrl: document ? documentsMedia([document]) : null });
        return done(name, { posted: true, board: label, messageId: id, ...(document ? { attached: document.name } : {}) },
          `Posted on ${label === COMMAND_LABEL ? label : `the ${label} board`}${document ? ` with ${document.name}` : ""}`);
      }
      case "invoice_setup": {
        if (invoiceSetupCard) return fail(name, "One invoice set-up per reply.");
        const repeat = text(input.repeat) === "once" ? "once" : "weekly";
        const weekday = input.weekday ? ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(text(input.weekday).toLowerCase()) : undefined;
        const { draftInvoiceSetup, periodLabel, money: dollars, WEEKDAYS: days } = await import("../invoiceSchedules");
        // Recipient check (owner-approved 2027-01-01): the invoice's email (and phone, when given) must be the customer's.
        const toEmail = await recipients.email({ email: input.email, record: input.record, name: input.name });
        if (!toEmail.ok) return fail(name, toEmail.error);
        const toPhone = text(input.phone) ? await recipients.phone({ phone: input.phone, record: input.record, name: input.name }) : null;
        if (toPhone && !toPhone.ok) return fail(name, toPhone.error);
        const drafted = await draftInvoiceSetup(await invoiceDeps(), { kind: repeat, name: text(input.name), email: toEmail.value, phone: toPhone?.ok ? toPhone.value : "",
          weekday: weekday === undefined || weekday < 0 ? undefined : weekday, remind: input.reminders !== false, from: text(input.from) || undefined, to: text(input.to) || undefined,
          place: { channel: planPlace.channel, threadParentId: message.threadParentId ?? null, teammate: teammateName }, requestedBy: message.authorName ?? null });
        if (!drafted.ok) return fail(name, drafted.reason);
        invoiceSetupCard = drafted.id;
        const shown = drafted.preview;
        // A one-off draft's invoice is already made (not emailed): its PDF goes under the reply so it can be checked before Confirm.
        let draftPdf: string | null = null;
        if (drafted.invoice && attached.length < MAX_DOCUMENTS_PER_MESSAGE) {
          const pdf = await (await invoiceDeps()).storePdf(drafted.invoice.invoice, drafted.invoice.url).catch(() => null);
          if (pdf) { attached.push(pdf); draftPdf = pdf.name; }
        }
        return done(name, { drafted: true, setupId: drafted.id, cleanings: shown.cleanings.length, totalCents: shown.totalCents, period: periodLabel(shown.from, shown.to),
          next: repeat === "weekly"
            ? `The card under your reply shows it. Nothing is sent until someone presses Confirm; then every ${days[weekday === undefined || weekday < 0 ? 1 : weekday]} morning it invoices the week before. For example last week (${periodLabel(shown.from, shown.to)}) would have been ${shown.cleanings.length} cleaning(s), ${dollars(shown.totalCents)}.`
            : `Invoice ${drafted.invoice?.invoice.number ?? ""} is made but NOT emailed. ${draftPdf ? "Its PDF is attached to your reply and the" : "The"} card under your reply shows the ${shown.cleanings.length} cleaning(s), ${dollars(shown.totalCents)}, and the invoice link. Nothing is emailed until someone presses Confirm and send.`,
          ...(drafted.invoice ? { invoiceNumber: drafted.invoice.invoice.number, link: drafted.invoice.url, pdfAttached: Boolean(draftPdf) } : {}) },
          `Drafted ${repeat === "weekly" ? "weekly invoices" : "an invoice"} for ${text(input.name)} (waiting for Confirm)`);
      }
      case "invoice_status": {
        const { personView } = await import("../invoiceSchedules");
        const search = text(input.search).slice(0, 320);
        const list = deps.invoiceSearch ?? (async (value: string) => (await import("../payableInvoiceRoutes")).runtimeInvoiceService().searchExisting({ search: value }));
        // Owner, 2026-12-27: "Remove the caps that hide data" — every invoice, set-up and run that matches.
        const view = await personView(await invoiceDeps(), search, list, true);
        invoicePersonCard = search;
        return { output: { search: view.search || "(all running set-ups)", next: "The card under your reply shows these. Keep your reply to the gist.",
          setups: view.setups.map(s => ({ setupId: s.id, customer: s.clientName, email: s.clientEmail, repeat: s.kind, status: s.status, day: s.weekdayName,
            nextInvoice: s.nextRun ? `${s.nextRun.sendDate} (bills ${s.nextRun.from} to ${s.nextRun.to})` : null, reminders: s.remind,
            recent: s.runs.map(r => ({ period: `${r.periodFrom} to ${r.periodTo}`, result: r.state, invoice: r.invoiceNumber, note: r.note })) })),
          invoices: view.invoices.map(i => ({ invoiceId: i.id, number: i.number, customer: i.clientName, period: `${i.from} to ${i.to}`, due: i.dueDate, status: i.status,
            amountCents: i.amountCents, paidCents: i.paidCents, balanceCents: i.balanceCents, emailed: i.emailedAtMs ? new Date(i.emailedAtMs).toISOString() : null,
            reminders: i.reminders ? { on: i.reminders.on, sent: i.reminders.sentCount, last: i.reminders.lastSentAtMs ? new Date(i.reminders.lastSentAtMs).toISOString() : null, stopped: i.reminders.stoppedReason } : null })) } };
      }
      case "change_invoice_setup": {
        const id = Number(input.setupId);
        if (!Number.isSafeInteger(id) || id <= 0) return fail(name, "Give the set-up's number (invoice_status shows it).");
        const { pauseSetup, stopSetup, readSchedule } = await import("../invoiceSchedules");
        const live = await invoiceDeps();
        const schedule = await readSchedule(await live.pool(), id);
        if (!schedule) return fail(name, "There's no invoice set-up with that number.");
        const action = text(input.action) === "stop" ? "stop" : "pause";
        const result = action === "stop" ? await stopSetup(live, id) : await pauseSetup(live, id);
        if (!result.ok) return fail(name, result.reason ?? "That didn't work.");
        return done(name, { [action === "stop" ? "stopped" : "paused"]: true, setupId: id },
          `${action === "stop" ? "Stopped" : "Paused"} the weekly invoices for ${schedule.clientName}`);
      }
      case "invoice_reminders": {
        const id = Number(input.invoiceId);
        if (!Number.isSafeInteger(id) || id <= 0) return fail(name, "Give the invoice's id.");
        const { setReminders } = await import("../invoiceSchedules");
        const on = input.on === true;
        const result = await setReminders(await invoiceDeps(), id, on, message.authorName ?? null, planPlace.channel);
        if (!result.ok) return fail(name, result.reason ?? "That didn't work.");
        return done(name, { reminders: on ? "on" : "off", invoiceId: id }, on ? `Turned on reminder emails for invoice ${id}` : `Stopped reminder emails for invoice ${id}`);
      }
      case "invoice_pdf": {
        const id = Number(input.invoiceId);
        if (!Number.isSafeInteger(id) || id <= 0) return { output: { error: "Give the invoice's id." } };
        if (attached.length >= MAX_DOCUMENTS_PER_MESSAGE) return { output: { error: `You already attached ${MAX_DOCUMENTS_PER_MESSAGE} PDFs to this reply.` } };
        const live = await invoiceDeps();
        let found;
        try { found = await live.service.adminInvoice(id); } catch { return { output: { error: "I can't find that invoice." } }; }
        const pdf = await live.storePdf(found.invoice, found.url).catch(() => null);
        if (!pdf) return { output: { error: "The PDF couldn't be made just now.", link: found.url } };
        attached.push(pdf);
        return { output: { attached: pdf.name, number: found.invoice.number, status: found.invoice.status, link: found.url,
          next: "The PDF is attached to your reply. Put the link in your reply too." } };
      }
      case "make_proposal": {
        // Cleaning proposals (owner-approved 2026-12-25): the PDF under the reply, its link for the reply; texts no one.
        if (attached.length >= MAX_DOCUMENTS_PER_MESSAGE) return fail(name, `You already attached ${MAX_DOCUMENTS_PER_MESSAGE} PDFs to this reply.`);
        const [{ makeProposal }, { getEasternBusinessDate }] = await Promise.all([import("../proposals/makeProposal"), import("../leadflowJobsService")]);
        const request = { ...input, preparedBy: String(message.authorName ?? "").trim() || teammateName } as unknown as import("../proposals/proposalPlan").ProposalRequest;
        const made = await makeProposal(db, request, { today: getEasternBusinessDate(new Date(now())), ...deps.proposal });
        if (!made.ok) return fail(name, made.problem);
        attached.push(made.document);
        const plan = made.plan;
        const { money: dollars } = await import("../proposals/proposalPlan");
        return done(name, { attached: made.document.name, proposalLink: made.proposalUrl, bookingLink: made.bookUrl ?? "none yet: the proposal says to email us to book",
          ...(plan.adjustments.length ? { filledInOrLeftOut: plan.adjustments } : {}),
          firstCleaning: dollars(plan.firstCleaning.totalCents), ...(plan.regular ? { eachRegularCleaning: dollars(plan.regular.eachCents), how: plan.frequencyLabel } : {}),
          addressGiven: Boolean(plan.customer.address), emailGiven: Boolean(plan.customer.email),
          next: (made.bookUrl ? "" : "No booking button yet (no phone number, or no date and time): once you have them, make it again for the button. ")
            + "The PDF is attached to your reply. Put the proposal link in your reply. Text it to the customer only if someone asks (text_customer with the proposal link), or email it (email_customer with attachPdfs true)." },
          `Made a proposal for ${plan.customer.name}`);
      }
      default:
        return { output: { error: `Unknown tool ${name}.` } };
    }
  };

  // attach_document only adds a PDF to the reply, so it is not an action either.
  const PLAN_TOOLS = ["plan_steps", "tick_step"];
  const wrapped: MayaToolRunner = async (name, input) => {
    // A read tool for a page this board doesn't have (./pageAccess): said plainly, never an error that stops the reply.
    if (!toolAllowed(name, pages)) return { output: notOnBoard(name, pages) };
    // Listing their morning duties is a lookup; adding or removing one is a change.
    const acts = !READ_ONLY.includes(name) && !PLAN_TOOLS.includes(name) && !(name === "my_duties" && text(input.action) === "list");
    try {
      // The owner's rule (2026-12-19): the plan is shown and OK'd before anything is done.
      if (acts && proposed) return fail(name, "Wait for their OK first: your plan is shown to them with your reply, and nothing is done until they OK it.");
      if (acts || name === "tick_step") {
        // Acting on a plan that was awaiting the OK: the person OK'd it, so it is now running.
        const active = await activePlanFor(db, planPlace, teammateName).catch(() => null);
        if (active && active.plan.state === "awaiting_ok") await savePlan(db, active.row, { ...active.plan, state: "running" }, broadcast);
      }
      if (input.wait_for_ok === true && CARD_SEND_TOOLS.has(name)) return { output: { error: WAIT_ONLY_ON_CARD } };
      return await run(name, input);
    } catch (error) {
      const why = errorOf(error);
      return acts ? fail(name, why) : { output: { error: why } };
    }
  };
  const afterReply = async () => { for (const call of queuedCalls.splice(0)) await call(); };
  /** After the reply (or the failure note) is posted: the first group text's card is that reply; any other (or all, when
   * there is no reply) gets its own card message, as before. With send (the reply to a person's request was posted), each
   * one then starts sending, as if Send had been pressed by the person who asked. Never throws: the drafts are saved either way. */
  const placeGroupTexts = async (replyId: number | null, options: { send?: boolean } = {}) => {
    const drafts = draftedGroupTexts.splice(0);
    if (!drafts.length) return;
    try {
      const { setCardMessage, sendGroupText } = await import("../groupTexts");
      const { postMayaMessage } = await import("./chat");
      const me = { name: teammateName, role: "", channel: planPlace.channel, place };
      const sendNow = Boolean(options.send && replyId && personAsked);
      for (let index = 0; index < drafts.length; index += 1) {
        const draft = drafts[index]!;
        if (index === 0 && replyId) await setCardMessage(db, draft.id, replyId);
        else if (deps.post) {
          const who = `${draft.ticked} ${draft.ticked === 1 ? "person" : "people"}`;
          const card = await postMayaMessage(db, message, sendNow ? `Group text going out: "${draft.title}" to ${who}.`
            : `Group text ready for you to check: "${draft.title}" to ${who}. Nothing is sent until someone presses Send.`, deps.post, { groupText: { id: draft.id } }, me);
          await setCardMessage(db, draft.id, card);
        } else continue;
        if (!sendNow) continue;
        const sendDeps = deps.groupTexts ?? (await import("../groupTextLive")).liveGroupTextDeps(db);
        const started = await sendGroupText(db, draft.id, message.authorName, sendDeps);
        if (!started.ok) console.warn(`[Group text] ${draft.id} not started: ${started.reason}`);
      }
    } catch (error) { console.error("[Group text] card not placed:", error instanceof Error ? error.message : error); }
  };
  return { definitions, run: wrapped, afterReply, recipients, planProposal: () => proposed, finishedPlan: () => finished, documents: () => documentsMedia(attached), attached: () => attached.slice(), photos: () => photoCard, leadPipeline: () => pipelineCard, followUps: () => followUpsCard, moneyDesk: () => moneyDeskCard, todaysJobs: () => todaysJobsCard, report: () => reportCard, cards: () => shown.slice(), timers: () => timersSet.slice(),
    groupText: () => draftedGroupTexts[0]?.id ?? null, placeGroupTexts,
    // A set-up card already shows the draft, so the same reply doesn't also get the person's list (it showed the draft twice).
    invoiceCards: () => invoiceSetupCard ? { invoiceSetup: { id: invoiceSetupCard } } : invoicePersonCard !== null ? { invoicePerson: { search: invoicePersonCard } } : null };
}

/** Whether a message was asked in the morning meeting (posted by ./meeting with {"via":"morning_meeting"}). */
export function fromMeeting(metadata: unknown): boolean {
  if (typeof metadata !== "string" || !metadata.includes("morning_meeting")) return false;
  try { return (JSON.parse(metadata) as { via?: unknown } | null)?.via === "morning_meeting"; } catch { return false; }
}
