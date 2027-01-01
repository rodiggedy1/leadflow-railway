/**
 * After the card (owner-approved 2026-12-22: "i like how they create the task and have a blurb explaining the task. do not
 * change that. this is about what happens next ... get as close to 100% as possible. things like the key is under the mat,
 * add the notes, and then text the team and let them know if it's same day").
 *
 * - A card (or task) is created exactly as before. Shortly after (the AI teammates' every-minute check), the AI teammate who
 *   covers that kind of card picks it up on their own: they read it and the customer's records, do the work with their tools
 *   (the owner's 39-item list, FOLLOW_THROUGH_PLAYBOOK), tick off the task's items, and post what they did in the card's
 *   thread. The card shows "Handled by …", or "Needs you" with what is left for a person.
 * - Exactly once per card: the teammate's message in the card's thread is saved first with a unique key (follow:<card id>),
 *   so two servers, or two checks, can never both pick up the same card. The key never changes afterwards (how it went is
 *   saved on the message itself), so a card is never picked up a second time.
 * - One problem, one AI teammate (owner, 2026-12-30: "stop waking up two ais for the same fucking problem"): whoever has the
 *   card does the whole card, with every tool; nobody asks a second teammate anymore. Asks already made before that are still
 *   finished (./handoffs). Whoever makes a card or a booking change keeps it, and one
 *   thing a customer says is looked at once (./cardFollowUp).
 * - Only new cards (between 45 seconds and 30 minutes old; the wait lets Instinct's own automatic changes finish first). Cards
 *   a person already claimed or finished, and finished tasks, are left alone. It follows the AI teammates' on/off switch.
 * - No new table and no change to the cards themselves: the state lives in the teammate's thread message.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, asc, desc, eq, gte, inArray, isNull, like, lte, ne, or, sql } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import { readBoardCardState } from "../../shared/boardCardState";
import { LEADFLOW_AI_ACTOR } from "../../shared/claudeBookingActions";
import { CHANGE_PART_CHANNEL, changeFlagOf, isDecisionStep, isLaunch27ChangeTask, isPaymentRecoveryTask } from "../../shared/claudeCustomerTasks";
import { agentTypingKey, type AgentTyping } from "../chatTyping";
import { ALREADY_DONE, boardChatTeammates, callKey, chosenModel, MAYA_TEAMMATE, pickRouting, runMayaTurn, showDoing, splitDoneTitle, withCardRules, type ChatRow, type MayaActionRecord, type MayaDeps, type MayaToolRunner, type MayaTools, type Teammate } from "./chat";
import type { LookDue, WaitingReminder } from "./cardFollowUp";
import { cardCustomerPhone, createTaskPaperwork, LOOK_FIRST, LOOK_FIRST_READ, readFinish, readRecordsFirst, type RecordsFirst } from "./cardAdmin";
import { ruleAnswer } from "./ruleCards";
import { felixSwitch, mayStartAlone, type FelixSwitch } from "./felixPause";
import { AGENT_TIMER_MAX_DAYS, cancelTimer, changeMetadata, newTimer, timersFromMetadata, type AgentTimer } from "./timers";
import { checkGap, isMoneyStep, MAX_QUIET_CHECKS, nextCustomerCheckAt, MONEY_QUESTION, quietChecks, readWaitingFor, samePurpose, saysMoneyDecision, WAITING_FOR, type WaitingFor } from "./cardDuty";
import { isAiRow } from "./cardNews";
import type { CardAppointment } from "./cardAppointment";
import { reminderTime } from "./remindersAndTeams";
import { asksCustomer, isCallItem, type CardSend, type CardSendItem } from "../../shared/cardSends";
import { CARD_SEND_TOOLS, cardSendDefinitions, createCardSends, placeCardSend, waitingSends, waitingSendsNote } from "./cardSends";
import { READ_ONLY, RUN_TOGETHER } from "./tools";
import { RESOLVE_CARD, resolveCard, resolveCardTool, stepProblem } from "./resolveCard";
import { actionsOf, claimResume, createWorkNotes, earlierWork, plainReason, readWork, resumeNote, resumeSoon, WORK_TRIES, workToResume, type EarlierWork, type ToResume, type WorkEntry } from "./resumeWork";
import { answerKey, chainOutcome, approvedNote, closeHandledTask, handoffFromMetadata, handoffNote,
  handoffTeammate, saveTimeout, waitingAsks, type AgentHandoff } from "./handoffs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const COMMAND = "command";
/** Which AI teammate picks up each kind of card (the owner's approved list), by name and board. */
export const FOLLOW_THROUGH_AGENTS: Readonly<Record<string, { name: string; board: string }>> = {
  // Customer care (Maya, Command Chat): Instinct's tasks from texts, emails and calls; portal messages; missed or failed texts.
  claude_customer_task: { name: "Maya", board: COMMAND },
  customer_portal_message: { name: "Maya", board: COMMAND },
  missed_call: { name: "Maya", board: COMMAND },
  sms_undelivered: { name: "Maya", board: COMMAND },
  unanswered_alarm: { name: "Maya", board: COMMAND },
  // System cards: she can't fix them, she explains them once (item 39).
  gmail_reauth_required: { name: "Maya", board: COMMAND },
  gmail_watch_expiring: { name: "Maya", board: COMMAND },
  cron_error: { name: "Maya", board: COMMAND },
  cron_failure: { name: "Maya", board: COMMAND },
  sync_mismatch: { name: "Maya", board: COMMAND },
  // Schedule (Grant).
  customer_portal_reschedule_request: { name: "Grant", board: "schedule" },
  customer_portal_add_extras_request: { name: "Grant", board: "schedule" },
  launch27_change: { name: "Grant", board: "schedule" },
  checkin_availability: { name: "Grant", board: "schedule" },
  schedule_escalation_flag: { name: "Grant", board: "schedule" },
  // Same day (Felix).
  possible_noshow: { name: "Felix", board: "same-day-operations" },
  noshow_alert: { name: "Felix", board: "same-day-operations" },
  stale_eta: { name: "Felix", board: "same-day-operations" },
  post_start_overdue: { name: "Felix", board: "same-day-operations" },
  eta_call_result: { name: "Felix", board: "same-day-operations" },
  lockout_case: { name: "Felix", board: "same-day-operations" },
  // Payments (Elena), ratings (Marcus), hiring (Amara).
  // Elena is back on declined payments (owner, 2026-12-29: "Restore Elena's check"): she looks at the card and checks the next
  // day whether the new card was added. Mabel's question and the card's button stay the first link text (paymentCheckNote).
  payment_recovery: { name: "Elena", board: "payments" },
  // Not new_lead (owner-approved 2026-12-28): the salesperson AI texts every new lead and Bloom's instructions for it
  // were "nothing to do", so each new lead cost a full AI turn for nothing. The card still shows on the Sales board.
  low_rating: { name: "Marcus", board: "renewals" },
  review_confirmed: { name: "Marcus", board: "renewals" },
  new_application: { name: "Amara", board: "outbound-sales" },
};

/** New cards only: picked up 45 seconds after they arrive (Instinct's own changes finish first), and up to 30 minutes. */
export const FOLLOW_THROUGH_MIN_AGE_MS = 45_000;
export const FOLLOW_THROUGH_MAX_AGE_MS = 30 * 60_000;
/** How many cards one check starts (the rest wait for the next minute). */
/** One card at a time per server (owner, 2026-12-22: errors after release; fewer AI calls and screen refreshes at once). */
export const FOLLOW_THROUGH_BATCH = 1;
export const FOLLOW_KEY_PREFIX = "follow:";

/** asked (owner-approved 2026-12-23, ./handoffs): the teammate did their part and asked another teammate for the rest. */
export type FollowThroughState = "working" | "handled" | "needs_you" | "checked" | "failed" | "asked";
export const FOLLOW_THROUGH_STATES: readonly FollowThroughState[] = ["working", "handled", "needs_you", "checked", "failed", "asked"];

/** The unique key of the teammate's message on a card: follow:<card id>. It never changes, so the card is never taken twice. */
export function followKey(cardId: number): string {
  return `${FOLLOW_KEY_PREFIX}${cardId}`;
}

/** The card id in a follow key (null for any other key). */
export function readFollowKey(key: string | null | undefined): number | null {
  const match = typeof key === "string" ? /^follow:(\d+)$/.exec(key) : null;
  return match ? Number(match[1]) : null;
}

/** The teammate for a kind of card (Maya when that board's teammate can't be found). */
export function followThroughTeammate(quickAction: string | null | undefined): Teammate | null {
  const who = quickAction ? FOLLOW_THROUGH_AGENTS[quickAction] : undefined;
  if (!who) return null;
  if (who.board === COMMAND) return MAYA_TEAMMATE;
  return boardChatTeammates(who.board).find((mate) => mate.name === who.name) ?? MAYA_TEAMMATE;
}

/** The teammate for this card. */
export function teammateForCard(card: Pick<ChatRow, "quickAction">): Teammate | null {
  return followThroughTeammate(card.quickAction);
}

function parse(metadata: string | null | undefined): Record<string, unknown> {
  if (!metadata) return {};
  try { const value = JSON.parse(metadata); return value && typeof value === "object" ? value as Record<string, unknown> : {}; } catch { return {}; }
}

/** Whether a card still needs picking up: a known kind, not dismissed, nobody has claimed or finished it, not a finished task. */
export function needsFollowThrough(row: Pick<ChatRow, "quickAction" | "metadata" | "dmThread" | "threadParentId"> & { cardStatus?: string | null; channel?: string | null }): boolean {
  if (!row.quickAction || !FOLLOW_THROUGH_AGENTS[row.quickAction] || row.dmThread) return false;
  // Another booking change of a card (one request, one card): never picked up on its own.
  if (row.channel === CHANGE_PART_CHANNEL) return false;
  // A later portal message on the booking's open card (one card per booking) is picked up too; other thread messages aren't.
  if (row.threadParentId && row.quickAction !== "customer_portal_message") return false;
  if (row.cardStatus === "dismissed") return false;
  const meta = parse(row.metadata);
  const board = readBoardCardState(meta);
  if (board.claimedBy || board.doneBy) return false;
  if (row.quickAction === "claude_customer_task" && !taskNeedsFollowThrough(meta)) return false;
  return true;
}

/**
 * An Instinct task card (its row's metadata is { taskId, task }): only one nobody has claimed or finished, and not one
 * Instinct already handled (every item ticked by LeadFlow AI: the "Handled" card). Owner, 2026-12-22: a confirmed
 * appointment showed "Handled · Grant" and "Handled by Maya" on the same card.
 */
export function taskNeedsFollowThrough(meta: Record<string, unknown>): boolean {
  const task = (meta.task && typeof meta.task === "object" ? meta.task : meta) as { status?: unknown; items?: unknown; sourceMessageId?: unknown };
  if (task.status !== "unclaimed") return false;
  // The task copy of a "Changed in Launch27" or "Payment declined" card: the card's own agent (Grant, Elena)
  // works it.
  // Owner, 2026-12-22: one Launch27 change got Grant on the card, Maya on its task and a third card Maya made.
  if (isLaunch27ChangeTask(task) || isPaymentRecoveryTask(task)) return false;
  const items = Array.isArray(task.items) ? task.items as Array<{ completedBy?: { id?: unknown } | null; completedAt?: unknown }> : [];
  if (items.length && items.every((item) => item?.completedBy?.id === LEADFLOW_AI_ACTOR.id && item.completedAt != null)) return false;
  return true;
}

/** Bookkeeping actions the done card doesn't show (client/src/baseboard/doneReceiptModel.ts HIDDEN_TOOLS). */
const UNSHOWN_TOOLS = new Set(["claim_task", "complete_task_item", "finish_card", "tick_step", "plan_steps"]);

/**
 * Whether a teammate's finished card still shows something for a person, the orange or waiting lines of the done card
 * (client/src/baseboard/doneReceiptModel.ts actionWords): an action that didn't work, a task made for staff, a booking
 * change left for staff, a booking whose text wasn't sent, or a reminder to check back. The task then stays open (owner,
 * 2026-12-26: "legitimate ones like this can stay open"); otherwise a finished task is closed.
 */
export function leftForPerson(actions: readonly unknown[] | null | undefined): boolean {
  return (Array.isArray(actions) ? actions : []).some((raw) => {
    const action = raw as { tool?: unknown; ok?: unknown; summary?: unknown; recovered?: unknown } | null;
    if (!action || typeof action.tool !== "string" || typeof action.summary !== "string" || UNSHOWN_TOOLS.has(action.tool)) return false;
    // It didn't work at first and was then done after all (owner-approved 2026-12-30, ./resumeWork).
    if (action.recovered === true) return false;
    if (action.tool === "ask_teammate") return false;
    if (!action.ok) return true;
    const summary = action.summary.trim();
    switch (action.tool) {
      case "create_task": case "set_timer": return true;
      case "change_booking": { const change = /^Task #\d+ "[\s\S]*": (.*)$/.exec(summary); return Boolean(change && change[1] !== "resolved"); }
      case "book_cleaning": return summary.includes("NOT sent");
      default: return false;
    }
  });
}

/** What the card holds, for the teammate to read (the big or private parts left out). */
export function cardDetails(metadata: string | null | undefined): string {
  const meta = parse(metadata);
  const drop = new Set(["boardCard", "activity", "snapshot", "sourceSnapshot", "html", "bodyHtml", "transcript", "rawTranscript"]);
  const kept = Object.fromEntries(Object.entries(meta).filter(([key]) => !drop.has(key)));
  const json = JSON.stringify(kept);
  return json.length > 4000 ? `${json.slice(0, 4000)}…` : json;
}

/** The owner's list (approved 2026-12-22): what the teammate does for each kind of work, and what stays with a person. */
export const FOLLOW_THROUGH_PLAYBOOK = [
  "NOTES AND ACCESS (from texts, calls, emails and the portal):",
  "1. Gate code, lockbox, alarm code, key under the mat: save it on the cleaning's instructions (change_booking, instructions; this visit or every visit, as the customer said). If the cleaning is today, text the team the access info (text_team).",
  "2. Pets (dog will be home, don't let the cat out): save it on the instructions; text the team if it's today.",
  "3. Parking or building access (doorman, buzzer, where to park): same as above.",
  "4. \"Skip the basement\", \"focus on the kitchen\", \"no bleach\": save it on the instructions, this visit or every visit as they said; text the team if it's today.",
  "5. \"I won't be home, door will be unlocked\" / \"I'm working from home\": save it; text the team if it's today.",
  "6. Supplies (out of paper towels, use my vacuum, bring a ladder): save it and text the team.",
  "7. Moved, or a new address for one visit: update the address (update_customer_details for the booking, or the visit's instructions for one visit), confirm with the customer, text the team if it's today.",
  "8. New email or name spelling: update_customer_details. A new phone number: leave for a person.",
  "SAME DAY:",
  "9. \"Where are they?\" / running late: get_eta (on the customer's own card they get the team's answer by themselves).",
  "10. Possible no-show / no check-in: text the team (text_team); if they don't answer, call them (call_person). Tell the customer if they'll be late. Set a timer for 10 minutes (set_timer): if there's still no answer then, say it needs a person.",
  "11. Stale ETA or overdue job: check in with the team, then update the customer.",
  "12. Lockout: the lockout steps already run on their own. Once someone got in, save the access info that worked on the cleaning's instructions so it doesn't happen again.",
  "13. Customer says something was missed after the team finished: if the team is still nearby (today, just finished), text them to go back. If not, leave the free touch-up offer for a person (the owner decides those).",
  "14. A cleaner says they're running late or sick: tell the customer (running late) or, for sick, look for another free team (team_availability, schedule_for_day) and leave the switch for a person with the options.",
  "15. \"Team, call me when you're 15 minutes out\": save it on the instructions and text the team.",
  "BOOKINGS AND SCHEDULE:",
  "16. Reschedule request (portal, text, email or call): move the cleaning (change_booking, reschedule), the same way Instinct does; LeadFlow confirms it to the customer and tells the team. Never ask or text the team first, and never wait for them to say yes. If change_booking says there's no slot or a clash, leave it for a person with what you found.",
  "17. Portal add-extras request: add the extras (change_booking, extras); LeadFlow confirms it to the customer with the new price.",
  "18. Skip a week, pause, or change how often: do it (change_booking) and confirm. Stopping service for good stays with a person.",
  "19. \"An extra cleaning before my party\": book it (book_cleaning; on the customer's own card they get the confirmation and payment link by themselves).",
  "20. Same cleaner as last time / not that cleaner: save it as their preferred team (preferred_team) or a don't-send team (dont_send_team). Switching the team on the schedule stays with a person.",
  "21. Arrival time change (also for tomorrow): do it right away (change_booking) and confirm. Never ask or text the team first, and never wait for them to say yes: LeadFlow tells the team. Only if change_booking says it can't be done, leave it for a person with what you found.",
  "22. Launch27 change cards: compare with LeadFlow (upcoming_visits, read_customer). If they match, say so; if not, say exactly what's different.",
  "23. A cleaner is off on some dates: list the cleanings affected, find free teams (team_availability), and leave the moves for a person to approve.",
  "PAYMENTS AND INVOICES:",
  "24. Card failed or expired: send_payment_link (the link to update their card). Set a timer for tomorrow to check if they added it; if not, remind them once.",
  "25. \"Send me a receipt\": write them a short receipt from their records (date, cleaning, amount, card ending) by text, or by email (reply_by_email) if they wrote by email. A formal company invoice stays with a person.",
  "26. \"What do I owe?\" / \"Was I charged twice?\": look it up (read_customer) and answer. A real double charge stays with a person.",
  "27. Tip for the cleaner: send the tip link if their records have one; otherwise add a note on the booking for payroll (add_note) and thank them.",
  "CUSTOMER CARE AND QUALITY:",
  "28. Portal messages: answer in the portal (reply_in_portal; it also reaches them by text) and save notes as in 1-8. The cleaner already got the message, so don't text them the same thing again.",
  "29. Low rating: text the customer to apologise and ask what went wrong; add a note on the booking for the quality record. A free touch-up visit, refund or credit stays with a person.",
  "30. Good rating or kind words: thank the customer and pass the praise to the team (text_team).",
  "31. Lost or forgotten item: ask the team (text_team) and tell the customer what they said (set a timer to check their answer).",
  "32. Damage report: ask the customer for photos, ask the team what happened, then leave it for a person with both sides.",
  "33. \"Text me back\" / missed call: call or text them back and handle what they wanted.",
  "34. Text that failed to deliver: try their other number on file, or email them.",
  "35. Customer emails: do the same as for a text, and answer by email (reply_by_email).",
  "SALES AND HIRING:",
  "36. New lead or a price question: the salesperson AI handles it. Don't text them a price; nothing to do.",
  "37. \"Call me for a quote\": call them back (call_person). Don't give a price yourself.",
  "38. New job application: the applicant already gets the automatic hiring text; don't text them again. Read the application and say in one line whether they look like a fit.",
  "SYSTEM CARDS:",
  "39. Gmail sign-in expired, sync error, job error: you can't fix these. Write one plain line on what broke and what a person needs to do, once.",
].join("\n");

export const FOLLOW_THROUGH_LEAVE_FOR_PERSON = "ALWAYS LEAVE FOR A PERSON (do the parts you can, then say what's left): refunds, credits, discounts and charging a card; a free touch-up visit; stopping a customer's service for good; complaints about a specific cleaner; damage claims; switching which team is on the schedule; a new phone number; anything you're not sure about.";

/** The fixed card rules (AI cost Phase 1, owner-approved 2026-12-31): the owner's list and what is always left for a person, word
 * for word, kept in the instructions for an hour (./chat withCardRules) instead of in every card's first message. */
export const CARD_RULES = ["=== CARD RULES (for every card you pick up or look at again) ===", FOLLOW_THROUGH_PLAYBOOK, "", FOLLOW_THROUGH_LEAVE_FOR_PERSON].join("\n");
/** Where the card's message points to them. */
export const CARD_RULES_POINTER = "THE CARD RULES (what to do for each kind of work, and what you ALWAYS LEAVE FOR A PERSON) are in your instructions, under CARD RULES. Follow them for this card.";

export function easternTime(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/**
 * Ask first (owner, 2026-12-27: "for any messages that require texting a customer agents should ask. let's try that for
 * now"; "Email the customer. - this should also require approval"; on the same-day board: "mention me or other staff that are online and get approval first"). On a card a teammate
 * picked up on their own, nothing texts or emails a customer: they write the exact text in the card's thread, tag the staff online
 * (else the owner) and finish the card as "Needs you". A person's yes in the thread is then an ordinary request.
 * Calls wait for an OK on every card, whoever is called (owner, 2026-12-30: "it should not be able to call without permission either"; first only on Felix's same-day cards).
 * Unchanged: team texts (owner: "i don't think felix needs to ask before texting the team"), Instinct's own texts, ETA requests, and the
 * automatic same-day texts and calls (the owner said to leave those).
 */
export const ASK_FIRST_TOOLS: ReadonlySet<string> = new Set(["text_customer", "send_payment_link", "reply_in_portal", "team_emergency", "email_customer", "reply_by_email", "call_person", "call_staff"]);
/** These text the customer only with textCustomer true: on a card the option is taken off (the change itself still happens). */
export const TEXT_CUSTOMER_OPTION_TOOLS: ReadonlySet<string> = new Set(["get_eta", "change_booking", "book_cleaning"]);
/** Felix's same-day cards (their note says what to look into first). */
export const SAME_DAY_ASK_FIRST_KINDS: ReadonlySet<string> = new Set(["possible_noshow", "noshow_alert", "stale_eta", "post_start_overdue", "eta_call_result", "lockout_case"]);

function sameDayAskFirst(kind: string | null | undefined): boolean {
  return Boolean(kind && SAME_DAY_ASK_FIRST_KINDS.has(kind));
}

/** Why a tool can't run on its own from this kind of card (null when it can). */
export function askFirstRefusal(kind: string | null | undefined, name: string, input: Record<string, unknown> | null | undefined): string | null {
  const sameDay = sameDayAskFirst(kind);
  const blocked = ASK_FIRST_TOOLS.has(name)
    || (TEXT_CUSTOMER_OPTION_TOOLS.has(name) && input?.textCustomer === true);
  if (!blocked) return null;
  return sameDay
    ? "Not on your own: on a same-day card, texting or emailing a customer or calling anyone needs a person's OK first (texting the team is fine). Write in your message exactly what you'd send or say and to whom, tag the people to ask, and finish the card as needs_you."
    : "Not on your own: texting or emailing a customer or calling anyone from a card needs a person's OK first (texting the team is fine). Write in your message exactly what you'd send or say and to whom, tag the people to ask, and finish the card as needs_you.";
}

const TOLD_WHEN_ASKED = "The customer is texted the confirmation only with textCustomer true.";
// Owner, 2026-12-30: "finish the fucking task and send the confirmation text message", "this rule goes for everything".
const TOLD_BY_ITSELF = "On the customer's own card, LeadFlow sends them its standard confirmation by itself, the way they asked (and the card closes). Give their words in customerSaid when you have them.";
const CUSTOMER_SAID = { type: "string", description: "The customer's own words asking for this change, copied word for word from their text, email or portal request. When the new date is in them (or their yes to the date we offered), a short gap is treated as their own pick. Leave it out when you don't have them." };

/** The tools as a card shows them: the ones that need an OK first taken off, and the textCustomer option taken off. With
 * `onCard` (working an open card), what can wait there for one click stays (./cardSends). */
export function askFirstDefinitions(definitions: Anthropic.Tool[], _kind?: string | null, onCard = false): Anthropic.Tool[] {
  return definitions.filter((tool) => !ASK_FIRST_TOOLS.has(tool.name) || (onCard && CARD_SEND_TOOLS.has(tool.name))).map((tool) => {
    if (!TEXT_CUSTOMER_OPTION_TOOLS.has(tool.name)) return tool;
    const schema = tool.input_schema as { properties?: Record<string, unknown>; required?: string[] };
    if (!schema.properties || !("textCustomer" in schema.properties)) return tool;
    const { textCustomer: _dropped, ...rest } = schema.properties;
    // On an open card, the customer's own words let LeadFlow's confirmation go to them by itself (../instinct/customerAsked).
    const confirms = onCard && tool.name === "change_booking", properties = confirms ? { ...rest, customerSaid: CUSTOMER_SAID } : rest;
    // On an open card, a new booking and the team's ETA are told to the customer the same way (../maya/tools tellsCustomerOnCard).
    const description = !onCard ? tool.description : (tool.description ?? "").replace(TOLD_WHEN_ASKED, TOLD_BY_ITSELF)
      .replace("the \"You're booked\" text goes to the customer only with textCustomer true", "on the customer's own card the \"You're booked\" text goes to them by itself")
      .replace("With textCustomer true the customer is texted the team's answer; otherwise the answer goes on the Get ETA card for staff.", "On the customer's own card they are texted the team's answer by itself.");
    return { ...tool, ...(description !== tool.description ? { description } : {}), input_schema: { ...tool.input_schema, properties, ...(Array.isArray(schema.required) ? { required: schema.required.filter((key) => key !== "textCustomer") } : {}) } as Anthropic.Tool["input_schema"] };
  });
}

/** A teammate's tools with the ask-first rule (a timer that wakes them for a card's work, ./live). */
export function askFirstTools(tools: MayaTools, kind: string | null | undefined): MayaTools {
  // A group text from a card's work stays a draft for a person to send (owner, 2026-12-28: only a person's request sends it).
  return { ...tools, definitions: askFirstDefinitions(tools.definitions, kind),
    ...(tools.placeGroupTexts ? { placeGroupTexts: (replyId: number | null) => tools.placeGroupTexts!(replyId) } : {}),
    run: async (name, input) => { const refusal = askFirstRefusal(kind, name, input); return refusal ? { output: { error: refusal } } : tools.run(name, input); } };
}

/** Who to ask, as written in the note: the staff online now (else the owner), by @name. */
export function askWho(people: readonly string[]): string {
  const names = people.map((name) => name.trim()).filter(Boolean);
  return names.length ? names.map((name) => `@${name}`).join(" ") : "the office (nobody is online right now, so tag no one)";
}

/** How something to send or say goes on the card (owner, 2026-12-30: two buttons, one click, ./cardSends). */
const ONE_CLICK = "Something to send or say to a customer, or a call to anyone: use the tool (text_customer, email_customer, reply_by_email, reply_in_portal, send_payment_link, call_person). On a card it sends nothing: it goes on the card, word for word, with Send it / Don't send (or Call / Don't call), and one click finishes the card. Then finish_card with \"needs_you\". Do everything else first, so that click is all that's left. Only when a message is really needed: not to repeat what the customer already knows. A booking change the customer asked for is confirmed to them by LeadFlow (change_booking with customerSaid): don't write that one yourself unless its answer says they weren't told.";

/** For a card a teammate picked up on their own (owner-approved 2026-12-22): the card is the request, except for texting a
 * customer, emailing them or calling anyone, which waits for a person's OK (owner, 2026-12-27 and 2026-12-30). */
export function cardPermissionNote(kind: string | null | undefined, people: readonly string[] = [], onCard = false): string {
  const who = askWho(people);
  if (sameDayAskFirst(kind)) return [
    "PERMISSION FOR THIS CARD: the card is the request for looking into it and for texting the team: read the job, the team's and the customer's texts and records, text the team or a cleaner (text_team), get an ETA from the team (get_eta), save notes and instructions, and set a timer, even though no person asked you.",
    `ASK FIRST ON SAME-DAY CARDS (owner, 2026-12-27): from this card you never text or email the customer and never call anyone (customer, team or cleaner) on your own. This comes before the list below. ${onCard ? `Find out what you can. ${ONE_CLICK} Say in your message what you found, and tag ${who}.` : `Find out what you can, then in your message say what you found and exactly what you'd send or say (to whom, the words, in their language) and ask ${who} for an OK. Then finish_card with "needs_you". When someone says yes in this thread, you do it then.`}`,
  ].join("\n");
  return [
    "PERMISSION FOR THIS CARD: the owner approved that for cards like this one, the card itself is the request. So for this card's work you may text the team or a cleaner (text_team), get an ETA from the team (get_eta), make the booking change or book, even though no person asked you. Do only what this card needs.",
    `ASK FIRST BEFORE TEXTING OR EMAILING A CUSTOMER OR CALLING ANYONE (owner, 2026-12-27 and 2026-12-30): from a card you never text or email a customer on your own (no text, email, email reply, payment link, portal answer, confirmation text or emergency mode), and you never call anyone on your own (customer, team, cleaner or staff). This comes before the list below. ${onCard ? `Do the rest of the card's work. ${ONE_CLICK} Tag ${who} in your message.` : `Do the rest of the card's work, then in your message write the exact text you'd send (and whether by text or email), or who you'd call and what you'd say, and ask ${who} for an OK. Then finish_card with "needs_you". When someone says yes in this thread, you send it or call then.`}`,
  ].join("\n");
}
export const CARD_PERMISSION_NOTE = cardPermissionNote(null);

/** On a declined Booking CRM card still waiting for a new card, Mabel already asks whether to text the link and the card's button
 * sends it (../boardAgentLines paymentLinkQuestion, the same cards). So Elena doesn't ask for that text again: hers is the
 * look at the records and the next-day check. Payments-page holds have no such button: there she drafts the link, as before. */
export function paymentCheckNote(card: Pick<ChatRow, "quickAction" | "metadata">): string[] {
  if (card.quickAction !== "payment_recovery") return [];
  const meta = parse(card.metadata);
  if ((meta.target as { kind?: unknown } | undefined)?.kind !== "visit" || meta.resolution || meta.newCard) return [];
  return ["THE FIRST LINK TEXT IS ALREADY ASKED: this card already asks the staff whether to text the customer the card link, and its button sends it. So don't write that text and don't ask for an OK on it. "
    + "Your part is the check in item 24: set_timer for tomorrow to see whether they added a new card. If they haven't by then, write the one reminder and ask for an OK (if the link was never sent, say that, and make it the first text). "
    + "If their texts or calls show something staff should know now, say so. Then finish_card with \"needs_you\" (the payment is still open), without only_ok_left, and say when you'll check."];
}

/** How a card's work is done and finished (owner-approved 2027-01-01: resolve_card first; acting and finishing in one call). */
const FINISH_HOW = "resolve_card is the way to do it: once you know what needs doing, give every step and how the card ends in that one call. LeadFlow does the steps in order, with every check, and finishes the card only if all of them worked (if one doesn't, nothing after it runs and you're told). You can also call your tools and put finish_card last in the same call: it counts only when everything before it worked.";

/** What the teammate is told when they pick up a card. `people`: who to ask (./askPeople). */
export function followThroughNote(card: Pick<ChatRow, "id" | "quickAction" | "authorName" | "body" | "metadata" | "createdAt">, thread: Array<Pick<ChatRow, "authorName" | "body">>, teammate: Teammate, people: readonly string[] = [], records: RecordsFirst | null = null): string {
  const at = card.createdAt instanceof Date ? card.createdAt.getTime() : new Date(card.createdAt).getTime();
  return [
    Number.isFinite(at) && Date.now() - at > FOLLOW_THROUGH_MAX_AGE_MS
      ? `[This card is not new: it has been open since ${easternTime(at)} and no teammate picked it up. You're picking it up now on your own, as ${teammate.name}. Much may have happened since: check the records and the thread for what is already settled, by anyone, before you do or draft anything. What nobody did is still yours to follow through. A promise, a refund, a payment, a complaint or an unanswered question is not settled because time passed.]`
      : `[A new card came in. Nobody asked you: you're picking it up on your own, as ${teammate.name}, the way a great office teammate would. The card and its blurb stay as they are; your job is what happens next.]`,
    `THE CARD (card id ${card.id}, kind ${card.quickAction}, from ${card.authorName}, ${Number.isFinite(at) ? easternTime(at) : "just now"}):`,
    card.body.slice(0, 3000),
    `Card details: ${cardDetails(card.metadata)}`,
    ...paymentCheckNote(card),
    ...(thread.length ? ["Already in the card's thread:", ...thread.slice(-8).map((row) => `${row.authorName}: ${row.body.slice(0, 600)}`)] : []),
    "",
    cardPermissionNote(card.quickAction, people, true),
    (records ? LOOK_FIRST_READ : LOOK_FIRST) + " Instinct (the texting AI) may already have answered, made the change or told the team. Never send a text the customer already got, never make a change twice, never contradict what Instinct told them. If it's already handled, say so and finish.",
    "",
    CARD_RULES_POINTER,
    "",
    "A TASK CARD (Instinct's task with a checklist): LeadFlow claims it for you when you start, so go straight to the work and go through each item. In finish_card, done_items is the ids of the items you really finished: LeadFlow ticks exactly those, and closes the task when you end it as handled. Leave the others out (a person can take the task over from you).",
    "THE WHOLE CARD IS YOURS: do every part of it yourself, also what is usually another teammate's area (the schedule, the team in the field, a payment link, the customer). You have the same tools as they do, and nobody else is called in. Leave only what a person must decide or do.",
`WHEN YOU'RE DONE: ${FINISH_HOW} In finish_card (or resolve_card's finish): outcome \"handled\" when everything is done, \"needs_you\" when a person still has to do something (say what in the summary). What the customer asked for is done and they were told: that's \"handled\". Things they didn't ask about (for example the cleaning still has no team on the schedule) never keep their card open (owner, 2026-12-30: \"it should send the text messge and close\"). Put your message in it (message): it goes under the card, and your work on the card ends there. The message: one to three short sentences: what you did (who you texted or called, what you changed or saved) and what's left for a person, if anything. No greetings.`,
    ...(records ? ["", records.note] : []),
  ].join("\n");
}

/** The teammate's tools for a card: the "only when the person in the chat asked" limits lifted (the card is the request). */
const CARD_MAY_ACT = new Set(["text_customer", "email_customer", "text_team", "call_person", "send_payment_link", "get_eta", "change_booking", "book_cleaning", "set_timer"]);
const CARD_PERMISSION = " For a card you picked up on your own (owner-approved): the card is the request, so you may do this when the card's work needs it.";
/** Not on a card picked up on their own (owner, 2026-12-24: an agent texted a lead a price right away; "kill that"): prices come from the salesperson AI. */
export const CARD_NOT_ALLOWED = new Set(["get_price"]);
/** `kind`: the card's kind (what waits for a person's OK on it, owner 2026-12-27: askFirstDefinitions). */
export function cardToolDefinitions(definitions: Anthropic.Tool[], kind: string | null = null): Anthropic.Tool[] {
  return cardSendDefinitions(askFirstDefinitions(definitions.filter((tool) => !CARD_NOT_ALLOWED.has(tool.name)), kind, true)).map((tool) => {
    if (!CARD_MAY_ACT.has(tool.name)) return tool;
    return { ...tool, description: `${tool.description ?? ""}${CARD_PERMISSION}` };
  });
}

/** finish_card: how the card ended, shown on it ("Handled by …" / "Needs you"). */
export const FINISH_CARD_TOOL: Anthropic.Tool = {
  name: "finish_card",
  description: "Say how this card ended, once, after doing the work: \"handled\" when everything is done, \"needs_you\" when a person still has to do something. The card shows it.",
  input_schema: { type: "object", properties: {
    outcome: { type: "string", enum: ["handled", "needs_you"], description: "handled or needs_you." },
    summary: { type: "string", description: "One short line: what you did, or what a person still needs to do." },
    only_ok_left: { type: "boolean", description: "With needs_you: true only when the one thing left is a person's click on what you put on the card (a message or a call). One click then finishes the card. Leave it out when anything else is left, or when you need the customer's answer." },
    message: { type: "string", description: "Your message under the card, complete, as the team will read it. It ends your work on the card." },
    done_items: { type: "array", items: { type: "string" }, description: "On a task card: the ids of the checklist items you really finished (item-1, …). They are ticked for you." },
    // For a card they come back to (./cardFollowUp). One tool for both, so the saved instructions are reused (cheaper).
    waiting_for: { type: "string", enum: [...WAITING_FOR], description: "With needs_you: who has the next move. customer: their answer (LeadFlow then sets a check for you, unless you set a timer yourself). approval: a person's OK on what you wrote. staff: a person has to do or decide something. date: nothing to do before a certain day. The card shows it." },
    check_back: { type: "string", description: "With waiting_for customer or date: when to look again, \"YYYY-MM-DD HH:MM\" New York time, by how urgent this is: hours when a cleaning is coming up today or tomorrow, a day or two for a change, a few days for a quote or a review. Leave it out to let LeadFlow choose by their next cleaning." },
    // Owner-approved 2027-01-01: the card's own appointment is the deadline (./cardAppointment).
    appointment: { type: "string", description: "When this card is about one particular cleaning: its date, \"YYYY-MM-DD\" or \"YYYY-MM-DD HH:MM\" New York time, as you saw it in the records. LeadFlow finds it on the schedule and makes every check on this card land early enough before it. Leave it out when the card isn't about one visit." },
    nothing_new: { type: "boolean", description: "Only when you come back to a card you already worked, with needs_you: true when what came in changes nothing on it and what you said before still stands. Nothing is posted then." },
    drop_reminders: { type: "array", items: { type: "string" }, description: "Only when you come back to a card: ids of the waiting reminders on it that are not needed anymore." },
    // One job, one card (../instinct/sameJob).
    same_job_as: { type: "number", description: "Only when you were shown this customer's other open cards: the id of the card about the very same job. The newer of the two is closed into the older one. Two different issues are two jobs, also when they are about the same appointment." },
    already_there: { type: "array", items: { type: "string" }, description: "With same_job_as: ids of open steps on the newer card that ask for exactly what a step of the older card already asks for. Every other open step moves over by itself; leave a step out when in doubt." },
  }, required: ["outcome", "summary"] },
};

/** resolve_card: the card's whole plan in one call (AI cost Phase 2, ./resolveCard). */
export const RESOLVE_CARD_TOOL: Anthropic.Tool = resolveCardTool(FINISH_CARD_TOOL);

export type FollowThroughDeps = MayaDeps & {
  /** The card-only tools (portal reply, email reply, customer details) for this card. */
  cardTools?(card: ChatRow, teammate: Teammate): Promise<{ definitions: Anthropic.Tool[]; run: MayaToolRunner }>;
  /** Who a teammate asks before texting (./askPeople: the staff online now, else the owner). */
  askPeople?(): Promise<string[]>;
  /** Felix on his own (./felixPause; owner, 2026-12-30). Tests pass their own; live reads Settings. */
  felix?(): Promise<FelixSwitch>;
};

/** Who to ask, never throwing (nobody when the list can't be read). */
async function peopleToTag(deps: FollowThroughDeps): Promise<string[]> {
  try { return deps.askPeople ? await deps.askPeople() : []; } catch { return []; }
}

const ROW = {
  id: opsChatMessages.id, channel: opsChatMessages.channel, cleanerJobId: opsChatMessages.cleanerJobId, dmThread: opsChatMessages.dmThread,
  authorName: opsChatMessages.authorName, authorRole: opsChatMessages.authorRole, body: opsChatMessages.body, quickAction: opsChatMessages.quickAction,
  replyToId: opsChatMessages.replyToId, threadParentId: opsChatMessages.threadParentId, createdAt: opsChatMessages.createdAt,
  metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus,
};
type CardRow = ChatRow & { cardStatus: string | null };

/** New cards waiting to be picked up, oldest first. */
export async function cardsToFollowThrough(db: Db, nowMs: number, late: ReadonlySet<number> = new Set()): Promise<CardRow[]> {
  const kinds = Object.keys(FOLLOW_THROUGH_AGENTS);
  const rows = await db.select(ROW).from(opsChatMessages).where(and(
    inArray(opsChatMessages.quickAction, kinds), isNull(opsChatMessages.dmThread),
    or(isNull(opsChatMessages.channel), ne(opsChatMessages.channel, CHANGE_PART_CHANNEL)),
    late.size ? or(gte(opsChatMessages.createdAt, new Date(nowMs - FOLLOW_THROUGH_MAX_AGE_MS)), inArray(opsChatMessages.id, Array.from(late))) : gte(opsChatMessages.createdAt, new Date(nowMs - FOLLOW_THROUGH_MAX_AGE_MS)),
    lte(opsChatMessages.createdAt, new Date(nowMs - FOLLOW_THROUGH_MIN_AGE_MS)),
    or(isNull(opsChatMessages.threadParentId), eq(opsChatMessages.quickAction, "customer_portal_message")),
  )).orderBy(asc(opsChatMessages.id)).limit(50) as CardRow[];
  const candidates = (Array.isArray(rows) ? rows : []).filter(needsFollowThrough);
  if (!candidates.length) return [];
  const taken = await db.select({ key: opsChatMessages.activeDedupKey }).from(opsChatMessages).where(and(
    like(opsChatMessages.activeDedupKey, `${FOLLOW_KEY_PREFIX}%`),
    late.size ? or(gte(opsChatMessages.createdAt, new Date(nowMs - FOLLOW_THROUGH_MAX_AGE_MS - 10 * 60_000)), inArray(opsChatMessages.activeDedupKey, Array.from(late, followKey))) : gte(opsChatMessages.createdAt, new Date(nowMs - FOLLOW_THROUGH_MAX_AGE_MS - 10 * 60_000)),
  )) as Array<{ key: string | null }>;
  const done = new Set((Array.isArray(taken) ? taken : []).map((row) => readFollowKey(row.key)).filter((id): id is number => typeof id === "number"));
  const left = candidates.filter((row) => !done.has(row.id));
  // A task with a booking change still running, or waiting for Approve, stays with that flow. Once LeadFlow is finished with
  // every change on the card, one teammate picks up what else the customer asked for on it (owner-approved 2026-12-29).
  const tasks = left.filter((row) => row.quickAction === "claude_customer_task");
  if (!tasks.length) return left;
  const ready = await (await import("../instinct/changeParts")).leftoversReady(db, tasks);
  return left.filter((row) => row.quickAction !== "claude_customer_task" || ready.has(row.id));
}

/**
 * Task cards nobody ever picked up (owner-approved 2026-12-30: every AI teammate keeps responsibility for their work): made
 * before the teammates did this, or missed while the app was down, they were past the 30 minutes and belonged to no one.
 * Open, unclaimed, not older than 30 days: each is picked up once, the oldest first, with the same key as a new card.
 */
export const NEVER_PICKED_UP_DAYS = 30;
const NEVER_PICKED_UP_EVERY_MS = 10 * 60_000;
let neverCheckedAt = 0;
export const forgetNeverPickedUp = () => { neverCheckedAt = 0; };
export async function cardsNeverPickedUp(db: Db, nowMs: number): Promise<CardRow[]> {
  const rows = await db.select(ROW).from(opsChatMessages).where(and(
    eq(opsChatMessages.quickAction, "claude_customer_task"), isNull(opsChatMessages.dmThread), isNull(opsChatMessages.threadParentId),
    or(isNull(opsChatMessages.channel), ne(opsChatMessages.channel, CHANGE_PART_CHANNEL)),
    gte(opsChatMessages.createdAt, new Date(nowMs - NEVER_PICKED_UP_DAYS * 24 * 60 * 60_000)),
    lte(opsChatMessages.createdAt, new Date(nowMs - FOLLOW_THROUGH_MAX_AGE_MS)),
    like(opsChatMessages.metadata, "%\"status\":\"unclaimed\"%"),
  )).orderBy(asc(opsChatMessages.id)).limit(200) as CardRow[];
  const open = (Array.isArray(rows) ? rows : []).filter(needsFollowThrough);
  if (!open.length) return [];
  const taken = await db.select({ key: opsChatMessages.activeDedupKey }).from(opsChatMessages).where(inArray(opsChatMessages.activeDedupKey, open.map((row) => followKey(row.id)))) as Array<{ key: string | null }>;
  const done = new Set(taken.map((row) => readFollowKey(row.key)));
  const left = open.filter((row) => !done.has(row.id));
  const ready = await (await import("../instinct/changeParts")).leftoversReady(db, left);
  return left.filter((row) => ready.has(row.id));
}

function insertId(result: unknown): number {
  const first = Array.isArray(result) ? result[0] : result;
  return Number((first as { insertId?: number })?.insertId ?? 0);
}

/** Takes the card: saves the teammate's "on it" message in its thread with the card's unique key. Null when it's taken. */
export async function claimCard(db: Db, card: CardRow, teammate: Teammate): Promise<number | null> {
  try {
    const result = await db.insert(opsChatMessages).values({
      channel: card.channel ?? COMMAND, authorName: teammate.name, authorRole: "agent", body: "On it…",
      threadParentId: card.threadParentId ?? card.id, activeDedupKey: followKey(card.id),
      metadata: JSON.stringify({ agentFollowThrough: { cardId: card.threadParentId ?? card.id, triggerId: card.id, state: "working", at: Date.now() }, agentWork: [] }),
    });
    const id = insertId(result);
    return id > 0 ? id : null;
  } catch {
    // The unique key is taken: someone else picked it up.
    return null;
  }
}

/** The steps left open on a task card when all of them are a schedule conflict or a short gap a booking change left (fees and
 * money are a person's to answer). None when anything else is open. */
function changeStepsLeft(card: Pick<ChatRow, "quickAction" | "metadata">): string[] {
  if (card.quickAction !== "claude_customer_task") return [];
  const items = (parse(card.metadata).task as { items?: Array<{ id?: unknown; title?: unknown; completedBy?: unknown }> } | undefined)?.items;
  const open = (Array.isArray(items) ? items : []).filter((item) => !item?.completedBy && !isDecisionStep(item?.id));
  return open.every((item) => ["conflict", "gap"].includes(changeFlagOf(item.id)?.kind ?? "")) ? open.map((item) => String(item.title ?? "")) : [];
}

/**
 * Whoever makes a booking change keeps its card (owner-approved 2026-12-30: "i just told maya to close a task and grant woke
 * up and created a card and did it"). When all that is left is a schedule conflict or a short gap, the card gets the message
 * of the teammate who made the change, with the pickup's own key, so no second teammate is woken for it. Later news on the
 * card (the customer writes, a person answers in its thread) comes back to the same teammate, as on every card. The steps
 * stay open, and the card closes when they are settled (../instinct/changeFlags). No AI call. Returns what is still open;
 * empty when nothing is, or when someone already has the card. Never throws.
 */
export async function keepChangedCard(db: Db, cardId: number, teammate: Pick<Teammate, "name">, broadcast?: FollowThroughDeps["broadcast"]): Promise<string[]> {
  return keepCard(db, cardId, teammate, (card) => { const left = changeStepsLeft(card); return left.length ? { left, body: `The booking change is made. Still open: ${left.join(" ")}` } : null; }, broadcast);
}

/** A card an AI teammate makes for the office stays theirs too: they already know the problem, so no second AI is woken for it
 * (owner, 2026-12-30: "stop waking up two ais for the same fucking problem"). A person does what is on it; news brings the
 * same teammate back. Only a card they made: never the customer's card their steps were added to. */
export async function keepMadeCard(db: Db, cardId: number, teammate: Pick<Teammate, "name">, broadcast?: FollowThroughDeps["broadcast"]): Promise<string[]> {
  return keepCard(db, cardId, teammate, (card) => {
    const task = parse(card.metadata).task as { sourceMessageId?: unknown; items?: Array<{ title?: unknown; completedBy?: unknown }> } | undefined;
    if (!/^(?:maya-chat:|board-ai:)/.test(String(task?.sourceMessageId ?? ""))) return null;
    const left = (task?.items ?? []).filter((item) => !item?.completedBy).map((item) => String(item.title ?? ""));
    return left.length ? { left, body: "I made this card for the team. It needs a person." } : null;
  }, broadcast);
}

async function keepCard(db: Db, cardId: number, teammate: Pick<Teammate, "name">, read: (card: CardRow) => { left: string[]; body: string } | null, broadcast?: FollowThroughDeps["broadcast"]): Promise<string[]> {
  try {
    const card = await readCard(db, cardId), kept = card && needsFollowThrough(card) ? read(card) : null;
    if (!card || !kept) return [];
    const taken = await db.select({ id: opsChatMessages.id }).from(opsChatMessages).where(eq(opsChatMessages.activeDedupKey, followKey(card.id))).limit(1) as Array<{ id: number }>;
    if (Array.isArray(taken) && taken.length) return [];
    await db.insert(opsChatMessages).values({
      channel: card.channel ?? COMMAND, authorName: teammate.name, authorRole: "agent", body: kept.body.slice(0, 8000),
      threadParentId: card.id, activeDedupKey: followKey(card.id),
      metadata: JSON.stringify({ agentFollowThrough: { cardId: card.id, triggerId: card.id, state: "needs_you", summary: `Still open: ${kept.left.join(" ")}`.slice(0, 500), at: Date.now(), keepsChange: true, waitingFor: { for: "staff" } } }),
    });
    try { broadcast?.("new_message", { channel: card.channel ?? COMMAND, threadParentId: card.id }); } catch { /* screen refresh only */ }
    return kept.left;
  } catch (error) {
    // The unique key is taken (someone picked it up at this very moment), or the card stays for the normal pickup.
    console.warn(`[After the card] card ${cardId} not kept by ${teammate.name}:`, error instanceof Error ? error.message : error);
    return [];
  }
}

/** Saves how it went on the teammate's message (its text, the actions, how it ended). `card` is what they picked up:
 * the card, or a later portal message under it (the line on the card shows the latest). */
export async function finishCard(db: Db, replyId: number, card: Pick<ChatRow, "id" | "threadParentId">, input: { state: FollowThroughState; text: string; summary: string | null;
  actions?: unknown[]; timers?: unknown[]; handoff?: HandoffMeta | null; onlyOkLeft?: boolean; waitingFor?: Waiting | null; cardRule?: CardRuleNote | null; cardSend?: CardSend | null; appointment?: CardAppointment | null;
  /** Stopped partway: which try this was, and what is noted about it (./resumeWork). */
  stopped?: { tries: number; work: WorkEntry[] } }): Promise<void> {
  const metadata: Record<string, unknown> = { agentFollowThrough: { cardId: card.threadParentId ?? card.id, triggerId: card.id, state: input.state, summary: input.summary, at: Date.now(),
    ...(input.handoff ? { handoff: input.handoff } : {}), ...(input.onlyOkLeft ? { onlyOkLeft: true } : {}), ...(input.waitingFor ? { waitingFor: input.waitingFor } : {}),
    ...(input.cardRule ? { cardRule: input.cardRule } : {}), ...(input.stopped ? { tries: input.stopped.tries } : {}), ...(input.appointment ? { appointment: input.appointment } : {}) } };
  if (input.stopped) metadata.agentWork = input.stopped.work;
  if (input.actions?.length) metadata.mayaActions = input.actions;
  if (input.timers?.length) metadata.agentTimers = input.timers;
  if (input.cardSend) metadata.cardSend = input.cardSend;
  await db.update(opsChatMessages).set({ body: input.text.slice(0, 8000), metadata: JSON.stringify(metadata) })
    .where(eq(opsChatMessages.id, replyId));
}

async function threadSoFar(db: Db, card: CardRow): Promise<Array<Pick<ChatRow, "authorName" | "body">>> {
  const parentId = card.threadParentId ?? card.id;
  const rows = await db.select({ id: opsChatMessages.id, authorName: opsChatMessages.authorName, body: opsChatMessages.body })
    .from(opsChatMessages).where(eq(opsChatMessages.threadParentId, parentId)).orderBy(asc(opsChatMessages.id)).limit(40);
  const parent = card.threadParentId ? await db.select({ authorName: opsChatMessages.authorName, body: opsChatMessages.body })
    .from(opsChatMessages).where(eq(opsChatMessages.id, parentId)).limit(1) : [];
  return [...(Array.isArray(parent) ? parent : []), ...(Array.isArray(rows) ? rows : []).filter((row: { id: number; body: string }) => row.id !== card.id && row.body !== "On it…")];
}

/** On a teammate's message (./ruleCards): LeadFlow answered the card itself, without AI. */
export type CardRuleNote = { rule: string; answered: true };

/** On a teammate's message that answers another teammate's ask (./handoffs): who asked, and the ask. */
export type HandoffMeta = { from: string; to: string; askId: number; timedOut?: boolean };

type Work = {
  /** The card rules go in the instructions (the note points to them): a card picked up or looked at again. */
  cardRules?: true;
  /** What they picked up: the card (or a later portal message under it), or the ask they answer. */
  trigger: CardRow;
  /** The card itself (the thread's first message). */
  root: CardRow;
  teammate: Teammate;
  replyId: number;
  /** What they are told, with the customer's records in it when they could be read first (./cardAdmin). */
  note(records: RecordsFirst | null): string;
  handoff: HandoffMeta | null;
  /** Their "typing" in the thread, when shown: told what they're doing as each tool starts (display only). */
  typing?: AgentTyping;
  /** They come back to a card they already worked (./cardFollowUp): what they say is a new message in the thread. */
  look?: LookWork;
  /** A second try, after the first was cut off partway (./resumeWork): what it did. */
  resume?: { earlier: EarlierWork; note: string };
};
/** Who the card waits for, and when the teammate looks again (./cardDuty). */
type Waiting = { for: WaitingFor; until?: number };
type LookWork = {
  /** The person who has the card: only they close it. */
  owner: string | null;
  reminders: readonly WaitingReminder[];
  /** Their reminder is up: it always ends with a message, also when it fails. `tell`: who to tag then. */
  reminder?: { check: string; tell: string | null; /** A person asked for it. */ person?: boolean; /** LeadFlow's own check (../timers waitFor). */ waitFor?: string };
  /** Everything up to here has been read; the thread's newest message when they started. */
  seen: number; afterId: number;
  /** When it started, and what is new (./cardNews). */
  from: number; events: LookDue["events"];
  /** Set when the look ended with nothing new and nothing posted. */
  quiet?: boolean;
};

/** Posts how a look ended as a new message in the card's thread; the card's line then shows it. */
async function postLook(db: Db, root: CardRow, teammate: Teammate, look: LookWork, input: { state: FollowThroughState; text: string; summary: string | null; actions?: unknown[]; timers?: unknown[]; onlyOkLeft?: boolean; waitingFor?: Waiting | null; cardSend?: CardSend | null; appointment?: CardAppointment | null }): Promise<number> {
  const metadata = { agentFollowThrough: { cardId: root.id, triggerId: root.id, state: input.state, summary: input.summary, at: Date.now(), look: { seen: look.seen, afterId: look.afterId, from: look.from, ...(look.reminder ? { reminder: true, check: look.reminder.check.slice(0, 300) } : {}) },
    ...(input.onlyOkLeft ? { onlyOkLeft: true } : {}), ...(input.waitingFor ? { waitingFor: input.waitingFor } : {}), ...(input.appointment ? { appointment: input.appointment } : {}) },
    ...(input.actions?.length ? { mayaActions: input.actions } : {}), ...(input.timers?.length ? { agentTimers: input.timers } : {}), ...(input.cardSend ? { cardSend: input.cardSend } : {}) };
  return insertId(await db.insert(opsChatMessages).values({ channel: root.channel ?? COMMAND, authorName: teammate.name, authorRole: "agent", body: input.text.slice(0, 8000),
    threadParentId: root.id, metadata: JSON.stringify(metadata) }));
}
/** Their checks in a row on this card that found nothing new, this one included. */
async function checksInARow(db: Db, cardId: number, look: LookWork | undefined): Promise<number> {
  if (!look?.reminder) return 0;
  const { cardThread, seenOnCard } = await import("./cardFollowUp"), rows = await cardThread(db, cardId);
  return quietChecks(rows, seenOnCard(rows, Date.now())?.history ?? { looks: [], chain: 0 }) + 1;
}

/** Money steps that a coworker's general "I handled it" doesn't settle (null: nothing else is known, so they stay open). What
 * the customer did or the records show since is the teammate's to judge, as before. */
async function heldMoneySteps(db: Db, cardId: number, look: LookWork, wanted: readonly string[] | "all"): Promise<Array<{ id: string; title: string }>> {
  if (look.events.some((event) => !event.minor && !event.from)) return [];
  const { cardSteps, cardThread } = await import("./cardFollowUp");
  const said = (await cardThread(db, cardId)).filter((row) => row.authorRole !== "system" && !isAiRow(row) && row.body.trim());
  if (!said.length || said.some((row) => saysMoneyDecision(row.body))) return [];
  const card = await readCard(db, cardId);
  return card ? cardSteps(card).filter((step) => !step.done && (wanted === "all" || wanted.includes(step.id)) && isMoneyStep(step.title)) : [];
}

/** Why a teammate can't tick this on another card than the one they work (null: they can). `itemId` null: the whole card. */
export async function notFromHere(db: Db, cardId: number, itemId: string | null): Promise<string | null> {
  const card = Number.isSafeInteger(cardId) ? await readCard(db, cardId) : null;
  if (card?.quickAction !== "claude_customer_task") return null;
  const { cardSteps } = await import("./cardFollowUp");
  const steps = cardSteps(card).filter((step) => !step.done && (itemId === null || step.id === itemId)), money = steps.find((step) => isMoneyStep(step.title));
  if (money) return `"${money.title}" on card ${cardId} is a money decision: a person settles it there. Leave it open.`;
  const [still] = Array.from((await (await import("../instinct/changeFlags")).flagsNotSettled(db as never, cardId, itemId === null ? null : [itemId])).values());
  return still ? `Not on card ${cardId}: ${still}.` : null;
}

/** Where the card stands (./cardStands): its request, what was found, done and sent on it, its steps and what it waits for. */
async function standsOf(db: Db, root: CardRow): Promise<string | null> {
  const [{ cardThread, cardSteps }, { readCardAppointment }, { cardStandsNote }] = await Promise.all([import("./cardFollowUp"), import("./cardAppointment"), import("./cardStands")]);
  const [rows, appointment] = await Promise.all([cardThread(db, root.id), readCardAppointment(db, root)]);
  return cardStandsNote({ objective: root.body, rows, steps: cardSteps(root), appointment, when: easternTime });
}

/** LeadFlow's own check on a card that waits for the customer: before the card's own appointment when it has one
 * (owner-approved 2027-01-01, ./cardAppointment), else by how soon the contact's next cleaning is, as before. `named`: the
 * visit the teammate just named and code found. */
async function customerCheck(db: Db, input: { root: Pick<CardRow, "id" | "authorName" | "quickAction" | "metadata">; phone: string | null; chosen: number | null; quiet: number; requestId: number; named?: CardAppointment | null }): Promise<AgentTimer | null> {
  const [{ nextCleaningAt }, { readCardAppointment }] = await Promise.all([import("./cardFollowUp"), import("./cardAppointment")]), now = Date.now();
  const found = input.named ?? await readCardAppointment(db, input.root);
  const appointment = found && found.at > now ? found.at : null;
  // Three checks in a row found nothing new (owner-approved 2027-01-01): no more, except one last while it still helps before the
  // card's appointment (./cardDuty nextCustomerCheckAt).
  const nextCleaning = appointment || input.quiet >= MAX_QUIET_CHECKS ? null : await nextCleaningAt(db, input.phone, now).catch(() => null);
  const dueAt = nextCustomerCheckAt({ now, nextCleaning, appointment, chosen: input.chosen, quiet: input.quiet });
  if (dueAt === null) return null;
  return { ...newTimer({ dueAt, check: "See whether the customer answered", requester: input.root.authorName, requestId: input.requestId, setAt: now, sequence: 9 }), waitFor: "customer" };
}
/** The first check on a card is set at quiet 0; only a check's own look counts on from there. */
const firstCheck = (timer: AgentTimer | null): AgentTimer => timer!;

/** A check that found nothing new (owner-approved 2027-01-01: "Remove the requirement for scheduled checks to post when nothing
 * meaningful has changed"): nothing is posted. It is noted on the message that held the reminder, so the checks in a row still
 * count, and when the card still waits for the customer the next check is set there (none after three in a row). */
async function quietCheck(db: Db, input: { root: CardRow; phone: string | null; look: LookWork; anchorId: number; waitingFor: WaitingFor | null; checkBack: number | null; appointment: CardAppointment | null; summary: string | null }): Promise<void> {
  const { waitingReminders } = await import("./cardFollowUp");
  const now = Date.now(), quiet = await checksInARow(db, input.root.id, input.look);
  const waits = input.waitingFor ?? (input.look.reminder?.waitFor === "customer" ? "customer" : null);
  let next: AgentTimer | null = null;
  if (!(await waitingReminders(db, input.root.id)).length) {
    if (waits === "customer") next = await customerCheck(db, { root: input.root, phone: input.phone, chosen: input.checkBack, quiet, requestId: input.anchorId, named: input.appointment });
    else if (waits === "date" && input.checkBack && input.checkBack > now) next = newTimer({ dueAt: input.checkBack, check: input.summary || "Look at this card again", requester: input.root.authorName, requestId: input.anchorId, setAt: now, sequence: 9 });
  }
  await changeMetadata(db, input.anchorId, (metadata) => {
    const work = metadata.agentFollowThrough;
    // What the card's line shows: still waiting, with the next check, or with none after the last one.
    const waitingFor = work?.waitingFor && waits && work.waitingFor.for === waits ? { for: waits, ...(next ? { until: next.dueAt } : {}) } : work?.waitingFor;
    return { ...metadata, quietChecks: [...(Array.isArray(metadata.quietChecks) ? metadata.quietChecks : []), now].slice(-10),
      ...(work ? { agentFollowThrough: { ...work, ...(waitingFor ? { waitingFor } : {}) } } : {}),
      ...(next ? { agentTimers: [...(Array.isArray(metadata.agentTimers) ? metadata.agentTimers : []), next] } : {}) };
  });
}

/** What isn't worth a message by itself. */
const QUIET_ACTIONS = new Set(["finish_card", "claim_task", "same_job"]);

/** "Haiku checks, Sonnet acts" (AI cost Phase 3): what the checking model may do on its own: lookups, or finish_card by
 * itself saying nothing new happened, with nothing done, nothing to send and nothing changed. Anything else is Sonnet's. */
export function onlyChecking(calls: ReadonlyArray<{ name: string; input: Record<string, unknown> }>): boolean {
  if (!calls.length) return false;
  if (calls.every((call) => RUN_TOGETHER.has(call.name))) return true;
  if (calls.length !== 1 || calls[0].name !== "finish_card") return false;
  const input = calls[0].input;
  const list = (value: unknown) => Array.isArray(value) && value.length > 0;
  return input.nothing_new === true && input.outcome !== "handled" && input.only_ok_left !== true && input.same_job_as === undefined
    && !list(input.done_items) && !list(input.drop_reminders) && !input.check_back;
}

/** Why code sends a card to Sonnet 5.6 from the start under "Haiku works" (owner-approved 2027-01-01: "Use Sonnet when the
 * request is ... sensitive"): a second try after being cut off, a declined payment, a money step open on the card, or a
 * booking change that left a schedule conflict, a fee or money for a decision. Null: Haiku works it (and hands it over itself
 * when it needs more judgment). */
export async function sonnetFirst(root: Pick<CardRow, "quickAction" | "metadata" | "cardStatus">, resumed: boolean, flagsOpen: (ids: string[] | null) => Promise<Map<string, string>>): Promise<string | null> {
  if (resumed) return "resumed";
  if (root.quickAction === "payment_recovery") return "sensitive";
  const { cardSteps } = await import("./cardFollowUp");
  if (cardSteps(root).some((step) => !step.done && isMoneyStep(step.title))) return "sensitive";
  const open = await flagsOpen(null).catch(() => new Map<string, string>());
  return Array.from(open.keys()).some((id) => ["conflict", "fee", "money"].includes(changeFlagOf(id)?.kind ?? "")) ? "sensitive" : null;
}

/** The teammate works the card: their AI turn with their tools, then how it went is saved on their message. Never throws. */
async function workCard(db: Db, deps: FollowThroughDeps, work: Work): Promise<FollowThroughState> {
  const { trigger, root, teammate, replyId, handoff, look, resume } = work;
  const channel = trigger.channel ?? COMMAND;
  const threadParentId = root.id;
  // One screen refresh per card, when it's finished (every refresh reloads the task list on every open screen).
  const refresh = () => { try { deps.broadcast("new_message", { channel, threadParentId }); } catch { /* screen refresh only */ } };
  const notes = createWorkNotes(db, look?.reminder ? null : replyId, resume?.earlier ?? null, (name) => READ_ONLY.includes(name));
  const before = resume?.earlier.actions ?? [];
  let armed: unknown[] = [];
  const fail = async (reason: string, done: MayaActionRecord[] = [], timers: unknown[] = []) => {
    console.warn(`[After the card] ${teammate.name} could not finish card ${trigger.id}: ${reason}`);
    // Stopped where the turn's own list is gone: what was noted on the way.
    const now = done.length ? done : actionsOf(notes.entries.slice(resume?.earlier.entries.length ?? 0));
    const kept = [...before, ...now].filter((action) => action.ok && !QUIET_ACTIONS.has(action.tool));
    // Stopped a second time: a person is told by name, with the reason.
    const people = resume ? await peopleToTag(deps) : [];
    const giveUp = `${people[0] ? `@${people[0]} ` : ""}I tried this one twice and couldn't finish it: ${plainReason(reason)}. It needs a person.${kept.length ? " What I did is below." : ""}`;
    const arm = (id: number) => { if (id > 0 && timers.length && deps.armTimers) { try { deps.armTimers(id, timers as never); } catch { /* the minute check is the safety net */ } } };
    if (look) {
      // The card already says what is left, and this look is tried once more, with what was done noted (./resumeWork). Only a
      // reminder set meanwhile has to be kept on a message.
      const text = look.reminder ? `${look.reminder.tell ? `@${look.reminder.tell} ` : ""}I was due to check on this now ("${look.reminder.check}") and couldn't finish, so it needs a person.${kept.length ? " What I did is below." : ""}`
        : resume ? giveUp : "I got partway through this one and stopped. I'll try once more.";
      if (look.reminder || resume || timers.length) arm(await postLook(db, root, teammate, look, { state: "failed", text, summary: reason.slice(0, 200), actions: look.reminder || resume ? kept : [], timers }).catch(() => 0));
      refresh();
      return "failed" as const;
    }
    if (armed.length) armed = timersFromMetadata((await readCard(db, replyId).catch(() => null))?.metadata ?? null);
    await finishCard(db, replyId, trigger, { state: "failed", text: resume ? giveUp : "I got cut off partway, so I'm trying this one once more in a couple of minutes.", summary: reason.slice(0, 200), handoff,
      actions: kept, timers: [...armed, ...timers], stopped: { tries: resume ? WORK_TRIES : 1, work: notes.entries } }).catch(() => undefined);
    arm(replyId);
    if (!resume) resumeSoon(replyId);
    refresh();
    return "failed" as const;
  };
  try {
    const client = deps.client();
    if (!client) return await fail("no Claude key is set");
    const system = work.cardRules ? withCardRules(await deps.system(teammate), CARD_RULES) : await deps.system(teammate);
    // The tools work as if the card's own author asked, in the card's thread: a timer or a call the teammate starts wakes
    // them later in that thread (where their message is), not in the board's main chat.
    if (resume && !look) armed = timersFromMetadata((await readCard(db, replyId))?.metadata ?? null);
    const request: ChatRow = { ...trigger, id: replyId, threadParentId, quickAction: null, metadata: null, replyToId: null, ...(look || resume ? { sequenceFrom: Date.now() % 1_000_000_000 } : {}) };
    const base = await deps.tools(request, teammate);
    const extra = deps.cardTools ? await deps.cardTools(trigger, teammate) : { definitions: [], run: async () => ({ output: { error: "Unknown tool." } }) };
    let finished: { outcome: "handled" | "needs_you"; summary: string; onlyOkLeft: boolean; waitingFor: WaitingFor | null; checkBack: number | null; appointment?: CardAppointment | null } | null = null;
    // The card's paperwork is done here, not by the AI (owner-approved 2026-12-29, ./cardAdmin).
    const paperwork = createTaskPaperwork(base.run, !handoff && root.quickAction === "claude_customer_task" ? root.id : null, look?.owner ? tickFor(db, teammate) : undefined);
    const flagsOpen = async (ids: string[] | null): Promise<Map<string, string>> => root.quickAction !== "claude_customer_task" || (ids && !ids.some((id) => changeFlagOf(id))) ? new Map()
      : (await import("../instinct/changeFlags")).flagsNotSettled(db as never, root.id, ids);
    let nothingNew = false;
    const dropped: MayaActionRecord[] = [];
    let lastMessage: string | null = null;
    const extraNames = new Set(extra.definitions.map((tool) => tool.name));
    // What they want to send or say waits on the card for one click (./cardSends).
    // The same message again is not put on the card (owner-approved 2027-01-01, ./cardRepeats).
    const openedAt = root.createdAt instanceof Date ? root.createdAt.getTime() : new Date(root.createdAt).getTime();
    const sends = createCardSends(db, trigger.metadata ? trigger : root, () => base.attached?.() ?? [], base.recipients, { id: root.id, openedAt: Number.isFinite(openedAt) ? openedAt : 0 });
    /** The card's tools, for resolve_card's steps (set once the list is made, below). */
    let cardTools: ReadonlySet<string> = new Set();
    const doing = work.typing ? showDoing(work.typing) : undefined;
    // "Haiku works" (owner-approved 2027-01-01): once Sonnet carries on from Haiku, nothing that worked is done again, also as a
    // step of resolve_card (each step comes through here).
    let carriedOn = false;
    const doneBefore = new Set<string>();
    const runTool: MayaToolRunner = async (name, input) => {
      const key = name === "finish_card" || name === RESOLVE_CARD || READ_ONLY.includes(name) ? null : callKey(name, input);
      if (key && carriedOn && doneBefore.has(key)) return { output: { error: ALREADY_DONE } };
      const result = await runCardTool(name, input);
      if (key && !carriedOn && !stepProblem(result)) doneBefore.add(key);
      return result;
    };
    // The visit named in finish_card, only once code found it on the schedule for someone on this card (./cardAppointment).
    const namedVisit = async (value: unknown): Promise<CardAppointment | string | null> => {
      if (value === undefined || value === null || value === "") return null;
      const { readAppointmentInput, findNamedVisit } = await import("./cardAppointment");
      const named = readAppointmentInput(value);
      if (!named) return "Not used: write the appointment as \"YYYY-MM-DD\" or \"YYYY-MM-DD HH:MM\". The checks on this card go by the next cleaning.";
      const phones = [cardCustomerPhone(trigger.metadata), cardCustomerPhone(root.metadata), ...sends.items().map((item) => item.contact),
        ...(await waitingSends(db, root.id).catch(() => [])).flatMap((row) => row.send.items.map((item) => item.contact))];
      const found = await findNamedVisit(db, named, phones.filter((phone): phone is string => Boolean(phone) && !String(phone).includes("@"))).catch(() => null);
      return found ?? `Not used: there is no cleaning on ${named.date} for anyone on this card. The checks on this card go by the next cleaning.`;
    };
    const runCardTool: MayaToolRunner = async (name, input) => {
      // The whole plan in one call (AI cost Phase 2, ./resolveCard): each step comes back through this same runner.
      if (name === RESOLVE_CARD) {
        lastMessage = null;
        return resolveCard(input, { run: runTool, tools: cardTools, onStep: doing });
      }
      if (name === "finish_card") {
        const toSend = sends.items().length > 0;
        const said = input.outcome === "handled" && !toSend ? "handled" : "needs_you";
        const summary = typeof input.summary === "string" ? input.summary.trim().slice(0, 300) : "";
        const { doneItems, message } = readFinish(input);
        // The same job as another open card of this customer: one of the two goes on (../instinct/sameJob).
        if (typeof input.same_job_as === "number" && !handoff && root.quickAction === "claude_customer_task") {
          const closesThis = input.same_job_as < root.id;
          const joined = closesThis && toSend ? "You put a message on this card for a person's click, so it stays its own card." : closesThis && base.timers?.()?.length ? "You set a reminder on this card, so it stays its own card." : await (await import("../instinct/sameJob")).joinSameJob(db, { cardId: root.id, otherId: input.same_job_as,
            alreadyThere: Array.isArray(input.already_there) ? input.already_there.map(String) : [], lastWords: closesThis && said === "needs_you" ? message : null, teammate: { name: teammate.name, actor: (await import("./tools")).teammateIdentity(teammate).actor } });
          if (typeof joined === "string") return { output: { error: `${joined} Nothing was joined: finish this card without same_job_as.` } };
          dropped.push({ tool: "same_job", ok: true, summary: `Put this on card #${joined.kept}, the same job, and closed #${joined.closed}`, at: Date.now() });
          try { deps.broadcast("new_message", { channel, threadParentId: joined.kept }); } catch { /* screen refresh only */ }
          if (joined.closed === root.id) {
            lastMessage = message || `This is the same job as card #${joined.kept}, so it goes on there.`;
            finished = { outcome: "handled", summary: summary || `Same job as card #${joined.kept}.`, onlyOkLeft: false, waitingFor: null, checkBack: null };
            return { output: { saved: true, joined: `This card is closed. The work goes on in card ${joined.kept}.` }, action: { tool: name, ok: true, summary: `Handled: ${summary}` } };
          }
        }
        // A fee or money is a person's answer, and the other warnings are done only once they're gone (../instinct/changeFlags).
        const notYet = await flagsOpen(doneItems);
        // Telling the customer is what waits for the click.
        const untold = new Set(toSend ? Array.from(notYet.keys()).filter((id) => changeFlagOf(id)?.kind === "untold") : []);
        const held = (look ? await heldMoneySteps(db, root.id, look, said === "handled" ? "all" : doneItems) : []).filter((step) => !changeFlagOf(step.id));
        const notDone = new Set([...held.map((step) => step.id), ...Array.from(notYet.keys())]);
        const notTicked = [...held.map((step) => `${step.id} "${step.title}": a money decision nobody settled yet; a general "I handled it" doesn't cover it. Ask in your message. ${MONEY_QUESTION}`),
          ...doneItems.filter((id) => notYet.has(id) && !untold.has(id)).map((id) => `${id}: ${notYet.get(id)}`),
          ...await paperwork.finish({ outcome: said, doneItems: doneItems.filter((id) => !notDone.has(id)) })];
        // A list that doesn't add up keeps the card open until they correct it.
        const outcome = notTicked.length ? "needs_you" : said;
        lastMessage = notTicked.length ? null : message || null;
        // Also when their own or LeadFlow's check comes due (owner-approved 2027-01-01); a reminder a person asked for always gets an answer.
        nothingNew = !toSend && Boolean(look && !look.reminder?.person) && input.nothing_new === true && outcome === "needs_you";
        const drop = new Set(look && Array.isArray(input.drop_reminders) ? input.drop_reminders : []);
        for (const { messageId, timer } of look?.reminders ?? []) {
          if (drop.has(timer.id) && await cancelTimer(db, messageId, timer.id, teammate.name)) dropped.push({ tool: "my_timers", ok: true, summary: `Dropped a reminder that isn't needed anymore: "${timer.check.slice(0, 120)}"`, at: Date.now() });
        }
        // "Handled" with a message still on the card: that click is what is left.
        const onlyOkLeft = outcome === "needs_you" && !notTicked.length && (input.only_ok_left === true
          || (toSend && input.only_ok_left !== false && (input.outcome === "handled" || !["customer", "staff", "date"].includes(String(input.waiting_for)))));
        const back = input.check_back ? reminderTime({ at: input.check_back }, Date.now()) : null;
        const named = await namedVisit(input.appointment);
        finished = { outcome, summary, onlyOkLeft, waitingFor: outcome === "handled" ? null : notTicked.length ? "staff" : onlyOkLeft ? "approval" : readWaitingFor(input.waiting_for),
          checkBack: back?.ok ? Math.min(back.ms, Date.now() + AGENT_TIMER_MAX_DAYS * 86_400_000) : null, appointment: typeof named === "string" ? null : named };
        return { output: { saved: true, ...(typeof named === "string" ? { appointment: named } : {}), ...(notTicked.length ? { notTicked, next: "The card stays open as needs_you. Correct it with finish_card (only what is really done), or write your message saying what is left." } : {}) }, action: { tool: name, ok: true, summary: outcome === "handled" ? `Handled: ${summary}` : `Needs a person: ${summary}` } };
      }
      if ((name === "complete_task" || name === "complete_task_item") && Number(input.taskId) === root.id && !input.forPerson) {
        const [why] = Array.from((await flagsOpen(name === "complete_task" ? null : [String(input.itemId)])).entries());
        if (why) return { output: { error: `${why[0]}: ${why[1]}.` } };
      }
      // The customer's other card, settled from here (./cardFollowUp): money and what is still true stay open there too.
      else if ((name === "complete_task" || name === "complete_task_item") && Number(input.taskId) !== root.id && !input.forPerson) {
        const why = await notFromHere(db, Number(input.taskId), name === "complete_task" ? null : String(input.itemId));
        if (why) return { output: { error: why } };
      }
      // What waits for a click was never sent by the first try, and a person sees it before it goes: it can be written again.
      const already = CARD_SEND_TOOLS.has(name) && !resume?.earlier.known ? null : notes.refuse(name, input);
      if (already) return { output: { error: already } };
      const taken = await paperwork.claim(name);
      if (taken) return { output: { error: `${taken} Nothing was done. Someone else has this task now: read the card's thread, and only do what they aren't doing, or finish the card.` } };
      if (CARD_NOT_ALLOWED.has(name)) return { output: { error: "Prices come from the salesperson AI, not from a card." }, action: { tool: name, ok: false, summary: "No prices from a card" } };
      if (CARD_SEND_TOOLS.has(name)) {
        // Nobody is called twice by an AI on one card unless something happened since (./cardNews).
        const called = name === "call_person" ? await alreadyCalled(db, root.id, String(input.phone ?? ""), look?.reminder?.person ? [{ at: Date.now(), text: "", from: "person" }] : look?.events ?? []) : null;
        return called ? { output: { error: called } } : sends.add(name, input);
      }
      // Ask first (owner, 2026-12-27 and 2026-12-30): what texts or emails a customer or calls anyone waits for a person's OK.
      const refusal = askFirstRefusal(root.quickAction, name, input);
      if (refusal) return { output: { error: refusal } };
      // One reminder per purpose on a card (owner-approved 2027-01-01: "Prevent duplicate reminders for the same purpose, not
      // multiple reminders on the same card"): a reminder that checks the same thing as one still waiting here isn't set twice.
      if (name === "set_timer" && !look?.reminder?.person) {
        const { waitingReminders } = await import("./cardFollowUp");
        const same = (await waitingReminders(db, root.id)).find(({ timer }) => samePurpose(timer.check, String(input.check ?? "")));
        if (same) return { output: { error: `A reminder for this is already set on this card: ${same.timer.id} at ${easternTime(same.timer.dueAt)}, "${same.timer.check}". Nothing was set. Keep it, or drop it with drop_reminders first if it needs another time.` } };
      }
      // Their own checks that keep finding nothing new come further apart, unless a person asked for this one (./cardDuty).
      if (name === "set_timer" && look?.reminder && !look.reminder.person) {
        const gap = checkGap(await checksInARow(db, root.id, look)), when = reminderTime({ at: input.at, inMinutes: input.inMinutes }, Date.now());
        if (gap && when.ok && when.ms < Date.now() + gap) input = { ...input, at: undefined, inMinutes: Math.ceil(gap / 60_000) };
      }
      return notes.run(name, input, () => (extraNames.has(name) ? extra.run(name, input) : base.run(name, input)));
    };
    // The card summary (AI cost Phase 1, ./cardBrief): the records, the older text messages a read_customer away.
    const phone = cardCustomerPhone(trigger.metadata) ?? cardCustomerPhone(root.metadata);
    const openedMs = new Date(root.createdAt).getTime();
    // A look at the card again starts from the news (owner-approved 2027-01-01); where the card stands comes with it (standsOf).
    const newsMs = look?.events.length ? Math.min(...look.events.map((event) => event.at)) : NaN;
    const records = look
      ? await readRecordsFirst(base, phone, Number.isFinite(newsMs) ? newsMs : null, { look: true })
      : await readRecordsFirst(base, phone, Number.isFinite(openedMs) ? openedMs : null);
    // The board's recent activity about this card and this customer; the rest is a board_history away (./boardMemory).
    const session = (await import("../boardRouting")).contactFromMetadata(root.metadata).sessionId ?? (root as { sessionId?: number | null }).sessionId ?? null;
    const focus = { cardId: root.id, phone, sessionId: session, names: records?.customerName ? [records.customerName] : [] };
    const context = deps.boardContext ? await deps.boardContext(root, teammate, [root], focus).catch(() => null) : null;
    // Booking changes on this same card that wait for staff (one request, one card): the teammate does the rest around them.
    const staffChanges = !handoff && root.quickAction === "claude_customer_task" ? await (await import("../instinct/changeParts")).changesForStaffNote(db, root).catch(() => null) : null;
    const others = !handoff && root.quickAction === "claude_customer_task"
      ? await (async () => { const jobs = await import("../instinct/sameJob"); return jobs.otherCardsNote(await jobs.otherOpenCards(db, root.id)); })().catch(() => null) : null;
    // Coming back to the card, or helping on it: where it stands, from LeadFlow's own record (owner-approved 2027-01-01, ./cardStands).
    const stands = look || handoff ? await standsOf(db, root).catch(() => null) : null;
    const note = [resume?.note, work.note(records), stands, staffChanges, others].filter(Boolean).join("\n\n");
    const conversation: Anthropic.MessageParam[] = [{ role: "user", content: context ? `${context}\n\n${note}` : note }];
    const tools = [...cardToolDefinitions(base.definitions, root.quickAction), ...cardSendDefinitions(askFirstDefinitions(extra.definitions, root.quickAction, true)), FINISH_CARD_TOOL, RESOLVE_CARD_TOOL];
    cardTools = new Set(tools.map((tool) => tool.name).filter((tool) => tool !== "finish_card" && tool !== RESOLVE_CARD));
    const lookTag = { source: "card" as const, kind: `look:${root.quickAction}`, agent: teammate.name, refId: root.id };
    // AI cost Phase 3 (owner-approved 2026-12-31): the model chosen in Settings → AI models. "Haiku checks, Sonnet acts" on
    // coming back to a card: Haiku reads the card and may only look things up or conclude nothing new happened (the quiet
    // "checked" below); anything to do, decide or write hands the card to Sonnet 5.6 from the start. Where "nothing new"
    // can't end the look (a reminder came due, or work from a first try is on the card), Sonnet does it all.
    const pick = await chosenModel(deps, look ? "card_recheck" : "card_work");
    // A coworker's message that code already knows is for this card's teammate (chat.ts boardAddressee) needs no Haiku check
    // first (owner, 2027-01-01): "Do not use Haiku to decide whether Sonnet should respond when the intended recipient is known".
    const checks = pick.check && Boolean(look && !look.reminder && !before.length && !resume && !look.events.some((event) => event.toAi));
    // "Haiku works, Sonnet for hard cases" (owner-approved 2027-01-01): Haiku works the card from start to finish and hands it to
    // Sonnet when it needs more judgment. What code already knows is sensitive goes to Sonnet from the start.
    const sonnet = pick.works && pick.escalateTo ? await sonnetFirst(root, Boolean(resume) || before.length > 0, flagsOpen) : null;
    const model = (pick.check && !checks) || sonnet ? pick.escalateTo ?? deps.model : pick.model;
    const lookups = (name: string) => RUN_TOGETHER.has(name);
    const routing = sonnet ? { routed: sonnet }
      : pick.works ? { ...pickRouting(pick, lookups), notGuarded: (name: string) => lookups(name) || name === "finish_card" || name === RESOLVE_CARD, onEscalate: () => { carriedOn = true; } }
      : checks ? { escalateTo: pick.escalateTo, handOver: (calls: ReadonlyArray<{ name: string; input: Record<string, unknown> }>) => !onlyChecking(calls), handOverText: true }
      : model !== pick.escalateTo && pick.escalateTo ? { escalateTo: pick.escalateTo, repeatable: lookups } : {};
    const result = await runMayaTurn({ client, model, ...routing, system, tools, conversation, runTool, ...(doing ? { onTool: doing } : {}),
      ...(records ? { alreadyRead: records.read } : {}),
      // Their message came with finish_card (or resolve_card, which finishes the card only when every step worked): that was
      // the last step. Finishing after the work in the same call (owner-approved 2027-01-01) counts only when it all worked.
      finishedMessage: (names, allWorked) => { const last = names[names.length - 1]; return (last === "finish_card" || last === RESOLVE_CARD) && (names.length === 1 || allWorked) ? lastMessage ?? (nothingNew ? "Nothing new." : null) : null; },
      finishing: (name) => name === "finish_card" || name === RESOLVE_CARD,
      // Lookups asked for together run together (AI cost Phase 2).
      together: (name) => RUN_TOGETHER.has(name),
      usageTag: { source: "card", kind: handoff ? "handoff" : root.quickAction ?? "ask", agent: teammate.name, refId: root.id },
      // Counted apart, so what coming back to cards costs can be measured.
      ...(look ? { usageTag: lookTag } : {}) });
    // A group text drafted on a card keeps its own card message, as before (owner-approved 2026-12-23).
    const after = async () => { try { await base.placeGroupTexts?.(null); await base.afterReply?.(); } catch (error) { console.error(`[After the card] ${teammate.name} after-reply work stopped:`, error instanceof Error ? error.message : error); } };
    result.actions.unshift(...paperwork.actions);
    result.actions.push(...dropped);
    // One list for the whole card: what the first try did, and what was then done after all.
    result.actions.splice(0, result.actions.length, ...notes.settle(result.actions));
    if (!result.ok) { const failed = await fail(result.reason, result.actions, base.timers?.()); await after(); return failed; }
    // Ended without finish_card, with something on the card to click: it waits for that.
    const outcome = (finished ?? (sends.items().length ? { outcome: "needs_you", summary: "", onlyOkLeft: true, waitingFor: "approval", checkBack: null } : null)) as { outcome: "handled" | "needs_you"; summary: string; onlyOkLeft: boolean; waitingFor: WaitingFor | null; checkBack: number | null; appointment?: CardAppointment | null } | null;
    const ended: FollowThroughState = outcome?.outcome ?? "checked";
    // A card a person has is closed by them: "handled" is a question for them.
    const state: FollowThroughState = ended === "handled" && look?.owner ? "needs_you" : ended;
    let timers = base.timers?.();
    if (look && nothingNew && !before.length && !timers?.length && result.actions.every((action) => QUIET_ACTIONS.has(action.tool))) {
      console.info(`[After the card] ${teammate.name} looked at card ${root.id} again: nothing new`);
      look.quiet = true;
      // A check that found nothing new (owner-approved 2027-01-01): nothing is posted; it is counted, and the next one is set.
      if (look.reminder) await quietCheck(db, { root, phone: cardCustomerPhone(trigger.metadata) ?? cardCustomerPhone(root.metadata), look, anchorId: replyId,
        waitingFor: outcome?.waitingFor ?? null, checkBack: outcome?.checkBack ?? null, appointment: outcome?.appointment ?? null, summary: outcome?.summary ?? null }).catch((error) =>
        console.error(`[After the card] quiet check on card ${root.id} not saved:`, error instanceof Error ? error.message : error));
      await after();
      return "checked";
    }
    // The check on the customer's answer goes once the card moved on; a new one comes when it still waits for them.
    for (const { messageId, timer } of look?.reminders ?? []) if (timer.waitFor) await cancelTimer(db, messageId, timer.id, teammate.name);
    let waiting: Waiting | null = null;
    if (state === "needs_you" && outcome?.waitingFor) {
      const { waitingReminders } = await import("./cardFollowUp");
      const kept = (await waitingReminders(db, root.id)).map((entry) => entry.timer);
      if (!timers?.length && !kept.length) {
        if (outcome.waitingFor === "customer") {
          // After three checks in a row with nothing new, no more automatic checks (./cardDuty nextCustomerCheckAt).
          const check = await customerCheck(db, { root, phone: cardCustomerPhone(trigger.metadata) ?? cardCustomerPhone(root.metadata), chosen: outcome.checkBack, quiet: await checksInARow(db, root.id, look), requestId: replyId, named: outcome.appointment });
          if (check) timers = [check];
        }
        else if (outcome.waitingFor === "date" && outcome.checkBack) timers = [newTimer({ dueAt: outcome.checkBack, check: outcome.summary || "Look at this card again", requester: root.authorName, requestId: replyId, setAt: Date.now(), sequence: 9 })];
      }
      const due = [...(timers ?? []), ...kept].map((timer) => timer.dueAt);
      waiting = { for: outcome.waitingFor, ...(due.length ? { until: Math.min(...due) } : {}) };
    }
    // The "Done: …" line is for the green line under chat replies; a card has its own summary, so it's just taken off.
    // A message not written again because the same one waits on the card: that one stays waiting.
    const cardSend = await placeCardSend(db, { card: root, author: teammate.name, items: sends.items(), only: Boolean(outcome?.onlyOkLeft), look: Boolean(look), keep: Boolean(outcome?.onlyOkLeft) || sends.keptWaiting() });
    const actions = [...notes.settle(before), ...result.actions];
    // Reminders from the first try are read again now: one may have come up meanwhile.
    if (armed.length) armed = timersFromMetadata((await readCard(db, replyId))?.metadata ?? null);
    const how = { cardSend, state, text: splitDoneTitle(result.text).text, summary: outcome?.summary ?? null, actions, timers: armed.length ? [...armed, ...(timers ?? [])] : timers, onlyOkLeft: outcome?.onlyOkLeft, waitingFor: waiting, appointment: outcome?.appointment ?? null };
    let savedId = replyId;
    if (look) savedId = await postLook(db, root, teammate, look, how);
    else await finishCard(db, replyId, trigger, { ...how, handoff });
    // A look about a new request from the customer: how it ended also goes on the board message about that request
    // (../instinct/cardUpdates), so it isn't only in the thread (owner, 2026-12-30: "the other notifications are too buried").
    if (look && look.events.some((event) => !event.minor && !event.from)) await (await import("../instinct/cardUpdates")).finishCardNews(db, root.id, look.from, how.text);
    if (timers?.length && deps.armTimers) { try { deps.armTimers(savedId, timers); } catch { /* the minute check is the safety net */ } }
    // Owner, 2026-12-26: a task card they finished is closed in their name (it keeps the green line and still opens),
    // unless the card shows something still for a person. A hand-off's task is closed when the asks are answered (settleCard).
    // Owner-approved 2026-12-29: the same for the board cards on ./handoffs CLOSED_WHEN_HANDLED, when nothing earlier on
    // the card (a first portal message, say) is still waiting for a person.
    // On a card they came back to, a reminder still waiting keeps it open until it was checked.
    if (state === "handled" && !handoff && !leftForPerson(actions) && ((root.id === trigger.id && !look) || await nothingElseLeft(db, root.id))
      && !(look && (await (await import("./cardFollowUp")).waitingReminders(db, root.id)).length)) await closeHandledTask(db, root, [teammate.name]);
    refresh();
    await after();
    console.info(`[After the card] ${teammate.name} ${state} card ${root.id} (${root.quickAction ?? "ask"}) with ${result.actions.length} actions`);
    return state;
  } catch (error) {
    return await fail(error instanceof Error ? error.message : String(error));
  }
}

/** One card: claim, wake the teammate, save how it went, then start the teammates they asked. Never throws. */
export async function followThroughCard(db: Db, card: CardRow, deps: FollowThroughDeps): Promise<FollowThroughState | "taken" | "skipped"> {
  // An Instinct task goes to the teammate whose work it is (owner-approved 2027-01-01, ./taskRouting); they keep the card.
  const teammate = await (await import("./taskRouting")).routedTaskTeammate(db, card).catch(() => null) ?? teammateForCard(card);
  if (!teammate) return "skipped";
  const replyId = await claimCard(db, card, teammate);
  if (!replyId) return "taken";
  // A Gmail notice, where the AI could only say what a person must do (owner, 2026-12-29, ./ruleCards). Every other card goes to the AI.
  const rule = ruleAnswer(card);
  if (rule) {
    try {
      // A person is needed: the staff online are tagged, as the teammate would, so they get the alert.
      const people = rule.state === "needs_you" ? await peopleToTag(deps) : [];
      await finishCard(db, replyId, card, { state: rule.state, text: people.length ? `${rule.text} ${askWho(people)}` : rule.text, summary: rule.summary, cardRule: { rule: rule.rule, answered: true } });
      try { deps.broadcast("new_message", { channel: card.channel ?? COMMAND, threadParentId: card.id }); } catch { /* screen refresh only */ }
      console.info(`[After the card] card ${card.id} (${card.quickAction}) ${rule.state} by rule ${rule.rule}, no AI`);
      return rule.state;
    } catch (error) { console.warn(`[After the card] card ${card.id}: the rule's answer wasn't saved, so the AI works it:`, error instanceof Error ? error.message : error); }
  }
  return workPickedUp(db, card, teammate, replyId, deps);
}

/** The teammate who has the card works it, the first time or (with `resume`) after being cut off. */
async function workPickedUp(db: Db, card: CardRow, teammate: Teammate, replyId: number, deps: FollowThroughDeps, resume?: Work["resume"]): Promise<FollowThroughState> {
  const thread = await threadSoFar(db, card).catch(() => []);
  const root = card.threadParentId ? (await readCard(db, card.threadParentId).catch(() => null)) ?? card : card;
  // Display only: their photo at the top of the board (owner-approved 2026-12-23), and in the card's thread "Maya is typing" or
  // what they're doing, like in the board's chat (owner-approved 2026-12-29).
  const working = (() => { try { return (deps.typing ? deps.typing(agentTypingKey({ threadParentId: root.id }, teammate.channel), teammate.name, teammate.channel) : deps.working?.(teammate.channel, teammate.name)) ?? null; } catch { return null; } })();
  const people = await peopleToTag(deps);
  try {
    return await workCard(db, deps, { trigger: card, root, teammate, replyId, cardRules: true, note: (records) => followThroughNote(card, thread, teammate, people, records), handoff: null, ...(resume ? { resume } : {}), ...(working ? { typing: working } : {}) });
  } finally { working?.(); }
}

/** Ticks a step on a task a person has, in the teammate's own name (../instinct/claudeCustomerTasksStore tickItem). */
function tickFor(db: Db, teammate: Teammate): MayaToolRunner {
  return async (name, input) => {
    const store = (await import("../instinct/claudeCustomerTasksStore")).createClaudeCustomerTasksStore(db as never);
    const task = await store.tickItem(Number(input.taskId), String(input.itemId), (await import("./tools")).teammateIdentity(teammate).actor);
    return { output: { task: { items: task.items.map((item) => ({ id: item.id, done: Boolean(item.completedBy) })) } }, action: { tool: name, ok: true, summary: `Ticked ${String(input.itemId)} on task #${String(input.taskId)}` } };
  };
}

/** The teammate comes back to a card they already worked, told what is new on it. Never throws. */
export async function lookAtCard(db: Db, deps: FollowThroughDeps, input: { cardId: number; teammate: Teammate; anchorId: number; seen: number; events: LookDue["events"]; retry?: boolean; last?: boolean; reminder?: LookWork["reminder"] & { note: string };
  /** News from outside came in: when. Noted only if the look found it changed the open work (it posted). */ newsAt?: number }): Promise<FollowThroughState | "skipped"> {
  const { cardIsOpen, cardSteps, lookOpening, lookRules, personWithCard, waitingReminders } = await import("./cardFollowUp");
  const root = await readCard(db, input.cardId);
  if (!root || !cardIsOpen(root)) return "skipped";
  const { teammate } = input;
  const newest = await db.select({ id: opsChatMessages.id, authorName: opsChatMessages.authorName, body: opsChatMessages.body, createdAt: opsChatMessages.createdAt })
    .from(opsChatMessages).where(eq(opsChatMessages.threadParentId, root.id)).orderBy(desc(opsChatMessages.id)).limit(30) as Array<{ id: number; authorName: string; body: string; createdAt: Date }>;
  const thread = newest.slice().reverse().filter((row) => row.body !== "On it…");
  const reminders = await waitingReminders(db, root.id), owner = personWithCard(root), toClick = waitingSendsNote(await waitingSends(db, root.id), false);
  const at = new Date(root.createdAt).getTime();
  const people = await peopleToTag(deps);
  // The last try at this look was cut off: what it did (./resumeWork).
  const earlier = input.retry ? earlierWork((await readCard(db, input.anchorId))?.metadata) : null;
  const resume = earlier ? { earlier: { entries: earlier.entries, known: true, actions: actionsOf(earlier.entries) } } : null;
  const opening = { teammate: teammate.name, events: input.events, retry: input.retry, last: input.last, owner, reminders, steps: cardSteps(root), reminder: input.reminder?.note, personAsked: Boolean(input.reminder?.person) };
  const note = (records: RecordsFirst | null) => [
    ...lookOpening(opening), "",
    `THE CARD (card id ${root.id}, kind ${root.quickAction}, from ${root.authorName}, ${Number.isFinite(at) ? easternTime(at) : "earlier"}):`,
    root.body.slice(0, 3000),
    `Card details: ${cardDetails(root.metadata)}`,
    ...(thread.length ? ["The card's thread so far:", ...thread.map((row) => `${row.authorName} (${easternTime(new Date(row.createdAt).getTime())}): ${row.body.slice(0, 1000)}`)] : []), "",
    ...lookRules(opening), "",
    cardPermissionNote(root.quickAction, people, true),
    ...(toClick ? [toClick] : []),
    records ? LOOK_FIRST_READ : LOOK_FIRST, "",
    CARD_RULES_POINTER, "",
    "ON A TASK CARD, LeadFlow ticks exactly the done_items you give in finish_card, and closes the task when you end it as handled. A step about money (a refund, a charge, a fee, a credit) is done only when the records show it or a person said what was decided; \"I handled it\" alone doesn't settle it.",
`WHEN YOU'RE DONE: ${FINISH_HOW} Put your message in the finish (message): one or two short sentences on what is new since your last message: what changed, what you did, and what a person now has to do, if anything. Don't repeat earlier work. No greetings.`,
    ...(records ? ["", records.note] : []),
  ].join("\n");
  const working = (() => { try { return (deps.typing ? deps.typing(agentTypingKey({ threadParentId: root.id }, teammate.channel), teammate.name, teammate.channel) : deps.working?.(teammate.channel, teammate.name)) ?? null; } catch { return null; } })();
  const look: LookWork = { owner, reminders, seen: input.seen, afterId: newest[0]?.id ?? root.id, from: Date.now(), events: input.events, ...(input.reminder ? { reminder: input.reminder } : {}) };
  try {
    const state = await workCard(db, deps, { trigger: root, root, teammate, replyId: input.anchorId, cardRules: true, note, handoff: null, ...(resume ? { resume: { ...resume, note: resumeNote(resume.earlier) } } : {}), look, ...(working ? { typing: working } : {}) });
    // Owner-approved 2027-01-01: "only meaningful changes to the outstanding work should restart the check cycle". News the
    // teammate found changes nothing (nothing_new, nothing posted) leaves the count of quiet checks as it was.
    const newsAt = input.newsAt;
    if (newsAt && !look.quiet && state !== "failed") await changeMetadata(db, input.anchorId, (metadata) => ({ ...metadata, agentLook: { ...metadata.agentLook, newsAt } }))
      .catch((error) => console.error(`[After the card] news on card ${root.id} not noted:`, error instanceof Error ? error.message : error));
    return state;
  } finally { working?.(); }
}

/** A reminder set on a card is up (./live timerWake): the teammate checks it with the whole card in front of them, and can
 * finish the card. Waits while someone is on the card. "skipped": the card isn't open anymore. */
export async function lookForReminder(db: Db, deps: FollowThroughDeps, input: { cardId: number; anchorId: number; teammate: Teammate; reminder: { check: string; tell: string | null; note: string; person?: boolean; waitFor?: string } }, waitMs = 2_000): Promise<FollowThroughState | "skipped"> {
  for (let tries = 0; inFlight.has(input.cardId) && tries < 150; tries += 1) await new Promise((resolve) => setTimeout(resolve, waitMs));
  const mine = !inFlight.has(input.cardId);
  if (mine) inFlight.add(input.cardId);
  try {
    if (!input.reminder.person && await sameCheckNoAi(db, input.cardId, input.teammate, input.reminder.check)) return "checked";
    return await lookAtCard(db, deps, { ...input, seen: Date.now(), events: [] });
  }
  finally { if (mine) inFlight.delete(input.cardId); }
}

/** AI cost Phase 4 (owner-approved 2027-01-01, ./cardDuty sameCheckJustDone): the same check was just done on this card and
 * nothing happened since, the customer included, so no AI is called. Counted in ai_usage as model "code" with no AI calls. */
async function sameCheckNoAi(db: Db, cardId: number, teammate: Teammate, check: string): Promise<boolean> {
  try {
    const [{ cardThread, customerWroteSince }, { sameCheckJustDone }] = await Promise.all([import("./cardFollowUp"), import("./cardDuty")]);
    const now = Date.now(), card = await readCard(db, cardId);
    const at = card ? sameCheckJustDone(await cardThread(db, cardId), teammate.name, check, now) : null;
    if (!card || at === null || await customerWroteSince(db, card, at, now)) return false;
    console.info(`[After the card] ${teammate.name}'s reminder on card ${cardId} is the same check done at ${new Date(at).toISOString()}, with nothing new since: no AI`);
    const { recordAiUsage } = await import("../aiUsage");
    recordAiUsage({ source: "card", kind: `look:${card.quickAction}`, agent: teammate.name, model: "code", ok: true, aiCalls: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, refId: cardId },
      [{ type: "skip", step: 0, atMs: now, ok: true, durationMs: 0, model: "code", toolName: "same_check" }]);
    return true;
  } catch (error) {
    console.warn(`[After the card] same-check test on card ${cardId} skipped:`, error instanceof Error ? error.message : error);
    return false;
  }
}

/** Something new on a card (./cardFollowUp cardsToLookAt): claimed first, so one server looks at it once. Never throws. */
export async function lookAgain(db: Db, deps: FollowThroughDeps, due: LookDue): Promise<FollowThroughState | "taken" | "skipped"> {
  try {
    // Whoever worked the card comes back to it.
    const teammate = handoffTeammate(due.by) ?? followThroughTeammate(due.card.quickAction);
    // A teammate's ask on the card still waiting for its answer decides how it ends first.
    if (!teammate || await chainOutcome(db, due.card.id) === "going") return "skipped";
    const { claimLook, finishLook, lookChain } = await import("./cardFollowUp");
    const { AI_ONLY_LOOKS, onlyFromAi } = await import("./cardNews");
    const claimedAt = Date.now();
    if (!await claimLook(db, due, claimedAt)) return "taken";
    const state = await lookAtCard(db, deps, { cardId: due.card.id, teammate, anchorId: due.anchorId, seen: due.upTo, events: due.events, retry: due.retry, last: lookChain(due) >= AI_ONLY_LOOKS,
      ...(onlyFromAi(due.events) ? {} : { newsAt: claimedAt }) });
    if (state !== "failed") await finishLook(db, due.anchorId, due.upTo, Date.now());
    return state;
  } catch (error) {
    console.error(`[After the card] look at card ${due.card.id} stopped:`, error instanceof Error ? error.message : error);
    return "failed";
  }
}

export const readCardRow = (db: Db, id: number) => readCard(db, id);
async function readCard(db: Db, id: number): Promise<CardRow | null> {
  const rows = await db.select(ROW).from(opsChatMessages).where(eq(opsChatMessages.id, id)).limit(1) as CardRow[];
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

/** The asked teammate takes the ask: their "On it…" reply is saved first with the ask's answer key (so once only). */
export async function claimAsk(db: Db, ask: { id: number; channel: string | null; threadParentId: number | null }, handoff: AgentHandoff, teammate: Teammate): Promise<number | null> {
  try {
    const result = await db.insert(opsChatMessages).values({
      channel: ask.channel ?? COMMAND, authorName: teammate.name, authorRole: "agent", body: "On it…",
      threadParentId: ask.threadParentId ?? handoff.cardId, activeDedupKey: answerKey(ask.id),
      metadata: JSON.stringify({ agentFollowThrough: { cardId: handoff.cardId, triggerId: ask.id, state: "working", at: Date.now(), handoff: { from: handoff.from, to: handoff.to, askId: ask.id } }, agentWork: [] }),
    });
    const id = insertId(result);
    return id > 0 ? id : null;
  } catch {
    // The answer key is taken: another server picked it up, or the 10 minutes ran out.
    return null;
  }
}

/** One ask: the asked teammate picks it up and works it. Never throws.
 * `again`: they already took it and were cut off (./resumeWork). */
async function answerAsk(db: Db, deps: FollowThroughDeps, askId: number, again?: { replyId: number; resume: NonNullable<Work["resume"]> }): Promise<void> {
  try {
    const ask = await readCard(db, askId);
    const handoff = ask ? handoffFromMetadata(ask.metadata) : null;
    const teammate = handoff ? handoffTeammate(handoff.to) : null;
    if (!ask || !handoff || !teammate) return;
    const root = await readCard(db, handoff.cardId);
    if (!root) return;
    const replyId = again?.replyId ?? await claimAsk(db, ask, handoff, teammate);
    if (!replyId) return;
    const stopTyping: AgentTyping = (() => { try { return deps.typing?.(agentTypingKey(ask, ask.channel ?? COMMAND), teammate.name, teammate.channel) ?? (() => undefined); } catch { return () => undefined; } })();
    try {
      const thread = (await threadSoFar(db, root).catch(() => [])).filter((row) => row.body !== "On it…");
      const permission = cardPermissionNote(root.quickAction, await peopleToTag(deps), true);
      const note = (records: RecordsFirst | null) => handoffNote(root, handoff, cardDetails(root.metadata), thread, teammate, permission, FOLLOW_THROUGH_LEAVE_FOR_PERSON, records);
      await workCard(db, deps, { trigger: ask, root, teammate, replyId, note, handoff: { from: handoff.from, to: handoff.to, askId }, ...(again ? { resume: again.resume } : {}), typing: stopTyping });
    } finally { stopTyping(); }
  } catch (error) {
    console.error("[Hand-off] stopped:", error instanceof Error ? error.message : error);
  }
}

/** Works the asks one after the other, then settles the card. */
export async function runHandoffs(db: Db, deps: FollowThroughDeps, cardId: number, askIds: number[]): Promise<void> {
  for (const askId of askIds) await answerAsk(db, deps, askId);
  await settleCard(db, deps, cardId);
}

/** When every ask on the card is answered: a task with nothing left for a person is closed (./handoffs closeHandledTask). */
export async function settleCard(db: Db, deps: Pick<FollowThroughDeps, "broadcast">, cardId: number): Promise<"going" | "handled" | "needs_you" | "none"> {
  try {
    const outcome = await chainOutcome(db, cardId);
    if (outcome !== "handled") return outcome;
    const card = await readCard(db, cardId);
    if (!card) return outcome;
    const names = await workOnCard(db, cardId);
    // Something still for a person on any teammate's part keeps the task open (owner, 2026-12-26).
    if (leftForPerson(names.flatMap((row) => row.actions))) return outcome;
    const closed = await closeHandledTask(db, card, Array.from(new Set(names.map((row) => row.authorName))));
    if (closed === "closed") { try { deps.broadcast("new_message", { channel: card.channel ?? COMMAND, threadParentId: cardId }); } catch { /* screen refresh only */ } }
    return outcome;
  } catch (error) {
    console.error("[Hand-off] card not settled:", error instanceof Error ? error.message : error);
    return "none";
  }
}

/** Why this number isn't called again from the card now (null: it may be). */
async function alreadyCalled(db: Db, cardId: number, phone: string, events: LookDue["events"]): Promise<string | null> {
  const [{ calledWithoutNews }, { cardThread }] = await Promise.all([import("./cardNews"), import("./cardFollowUp")]);
  const last = calledWithoutNews(phone, await cardThread(db, cardId), events);
  return last ? `Not again on your own: this number was already called from this card at ${easternTime(last.at)} (${last.outcome}), and nothing new came in since. Ask a person whether to call again, and finish the card as needs_you.` : null;
}

type SavedWork = { id: number; authorName: string; state: string | null; onlyOkLeft: boolean; actions: unknown[]; look: boolean };
/** How each teammate who worked a card left it, oldest first. Once its teammate came back to it (./cardFollowUp), what they said
 * then replaces what was there before. */
async function workOnCard(db: Db, cardId: number): Promise<SavedWork[]> {
  const rows = await db.select({ id: opsChatMessages.id, authorName: opsChatMessages.authorName, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.threadParentId, cardId), like(opsChatMessages.metadata, "%agentFollowThrough%"))).orderBy(asc(opsChatMessages.id)) as Array<{ id: number; authorName: string; metadata: string | null }>;
  const all = (Array.isArray(rows) ? rows : []).map((row) => {
    const meta = parse(row.metadata), saved = (meta.agentFollowThrough ?? {}) as { state?: unknown; onlyOkLeft?: unknown; look?: unknown; keepsChange?: unknown };
    // Kept for its booking change only (keepChangedCard): what is left are the card's own steps, checked where they are.
    return { id: row.id, authorName: row.authorName, state: saved.keepsChange === true ? "checked" : typeof saved.state === "string" ? saved.state : null, onlyOkLeft: saved.onlyOkLeft === true, actions: Array.isArray(meta.mayaActions) ? meta.mayaActions : [], look: Boolean(saved.look) };
  });
  return all.slice(Math.max(0, all.map((entry) => entry.look && entry.state !== "failed").lastIndexOf(true)));
}
const ENDED_WELL = new Set(["handled", "checked", "asked"]);

/** Nobody on the card is waiting for anything (what a booking change leaves open is checked by its own steps). */
export async function nothingElseLeft(db: Db, cardId: number, /** The one asking is still on it. */ onIt = false): Promise<boolean> {
  const work = (await workOnCard(db, cardId)).filter((entry) => !(onIt && entry.state === "working"));
  return work.every((entry) => entry.state !== null && ENDED_WELL.has(entry.state)) && !leftForPerson(work.flatMap((entry) => entry.actions));
}

/** Whose part of the card still waits, and whether a click is all it waits for (a draft written in the card's thread). */
export async function partWaiting(db: Db, cardId: number): Promise<{ name: string | null; only: boolean }> {
  const left = (await workOnCard(db, cardId)).filter((entry) => !entry.state || !ENDED_WELL.has(entry.state));
  return left.length === 1 ? { name: left[0]!.authorName, only: left[0]!.onlyOkLeft } : { name: null, only: false };
}

/** What a person's OK sends to a customer. */
const APPROVED_SENDS = new Set(["text_customer", "email_customer", "send_payment_link", "reply_in_portal", "reply_by_email"]);

/**
 * Your OK closes the card (owner-approved 2026-12-29): a teammate finished a card with only a person's OK on their message
 * left (finish_card only_ok_left), the person answered in the card's thread, and the message has gone out. The card is then
 * marked done. Left open when nothing was sent, when anything in the answer didn't work or still needs a person, or when
 * another teammate's part is unfinished. No AI call. Never throws.
 */
export async function closeAfterApprovedText(db: Db, message: Pick<ChatRow, "threadParentId" | "authorName" | "authorRole"> & { body?: string | null }, teammate: Pick<Teammate, "name">, actions: readonly unknown[],
  deps: Pick<FollowThroughDeps, "broadcast">): Promise<"closed" | "left"> {
  try {
    const cardId = message.threadParentId;
    if (!cardId || message.authorRole === "system" || !message.authorName) return "left";
    const sent = actions.some((raw) => { const action = raw as { tool?: unknown; ok?: unknown } | null; return Boolean(action && action.ok === true && typeof action.tool === "string" && APPROVED_SENDS.has(action.tool)); });
    if (!sent || leftForPerson(actions)) return "left";
    const card = await readCard(db, cardId);
    const { cardIsOpen, cardSteps, waitingReminders } = await import("./cardFollowUp");
    if (!card || !cardIsOpen(card)) return "left";
    const texts = actions.flatMap((raw) => { const action = raw as { tool?: unknown; sent?: unknown } | null; return action && APPROVED_SENDS.has(String(action.tool)) && typeof action.sent === "string" ? [action.sent] : []; });
    const work = await workOnCard(db, cardId);
    // Their OK on a text settles no money by itself, unless that text or their message says what was decided.
    const money = cardSteps(card).filter((step) => !step.done && isMoneyStep(step.title));
    // Nor does it settle a schedule conflict that is still there (../instinct/changeFlags).
    const clash = card.quickAction !== "claude_customer_task" ? [] : cardSteps(card).filter((step) => !step.done && changeFlagOf(step.id)?.kind === "conflict");
    const stillThere = clash.length ? await (await import("../instinct/changeFlags")).flagsNotSettled(db as never, cardId, clash.map((step) => step.id)) : new Map<string, string>();
    const [open] = [...(texts.some(saysMoneyDecision) || saysMoneyDecision(message.body ?? "") ? [] : money), ...clash.filter((step) => stillThere.has(step.id))];
    const held = Boolean(open);
    const waiting = work.filter((entry) => !entry.state || !ENDED_WELL.has(entry.state));
    if (held || waiting.length !== 1 || waiting[0].state !== "needs_you" || !waiting[0].onlyOkLeft || leftForPerson(work.flatMap((entry) => entry.actions))) {
      // The text went out and the card stays open: it says what it waits for now, with a check on the customer's answer.
      const last = waiting.at(-1), asks = texts.some((text) => text.includes("?"));
      if (last?.state === "needs_you" && (held || asks)) {
        const kept = (await waitingReminders(db, cardId)).map((entry) => entry.timer);
        const check = !held && !kept.length ? firstCheck(await customerCheck(db, { root: card, phone: cardCustomerPhone(card.metadata), chosen: null, quiet: 0, requestId: last.id })) : null;
        const due = [...kept, ...(check ? [check] : [])].map((timer) => timer.dueAt);
        await changeMetadata(db, last.id, (metadata) => ({ ...metadata, ...(check ? { agentTimers: [...(Array.isArray(metadata.agentTimers) ? metadata.agentTimers : []), check] } : {}),
          agentFollowThrough: { ...metadata.agentFollowThrough, onlyOkLeft: undefined, waitingFor: { for: held ? "staff" : "customer", ...(due.length ? { until: Math.min(...due) } : {}) },
            summary: held ? `The message went out. Still open: "${open!.title}".${money.includes(open!) ? ` ${MONEY_QUESTION}` : ""}` : "The message went out; waiting for the customer's answer." } }));
        try { deps.broadcast("new_message", { channel: card.channel ?? COMMAND, threadParentId: cardId }); } catch { /* screen refresh only */ }
      }
      return "left";
    }
    // Something else on the card still waits for its click (./cardSends).
    if ((await waitingSends(db, cardId)).length || await chainOutcome(db, cardId) === "going") return "left";
    const closed = await closeHandledTask(db, card, [teammate.name], { by: message.authorName });
    if (closed !== "closed") return "left";
    if (texts.some(asksCustomer)) await checkAfterClose(db, card, waiting[0].id);
    // The line on the card then says "Handled by", not "needs you", with when and how it was finished: the board plays the
    // done moment and folds a card by that time (client CardFold), so the time the OK was asked for would skip both.
    await db.update(opsChatMessages).set({ metadata: sql`JSON_SET(${opsChatMessages.metadata}, '$.agentFollowThrough.state', 'handled',
      '$.agentFollowThrough.at', CAST(${Date.now()} AS SIGNED), '$.agentFollowThrough.summary', ${approvedNote(message.authorName)})` }).where(eq(opsChatMessages.id, waiting[0].id));
    try { deps.broadcast("new_message", { channel: card.channel ?? COMMAND, threadParentId: cardId }); } catch { /* screen refresh only */ }
    return "closed";
  } catch (error) {
    console.error("[After the card] not closed after the OK:", error instanceof Error ? error.message : error);
    return "left";
  }
}

/** The message that went out asks the customer something: the card is closed, and when they haven't answered by the follow-up
 * time it opens again by itself (reopenUnanswered; owner, 2026-12-30). No AI call when they did answer. */
async function checkAfterClose(db: Db, card: CardRow, messageId: number): Promise<void> {
  const doneAt = await cardDoneAt(db, card.id);
  if (!doneAt) return;
  const check = { ...firstCheck(await customerCheck(db, { root: card, phone: cardCustomerPhone(card.metadata), chosen: null, quiet: 0, requestId: messageId })), closedAt: doneAt };
  await changeMetadata(db, messageId, (metadata) => ({ ...metadata, agentTimers: [...(Array.isArray(metadata.agentTimers) ? metadata.agentTimers : []), check] }));
}

/** When this card was marked done (null while it's open). */
async function cardDoneAt(db: Db, cardId: number): Promise<number | null> {
  const metadata = parse((await readCard(db, cardId))?.metadata ?? null) as { task?: { completedAt?: unknown }; boardCard?: { doneAt?: unknown } };
  const at = metadata.boardCard?.doneAt ?? metadata.task?.completedAt;
  return typeof at === "number" ? at : null;
}

/** A closed card's check on the customer's answer is due: opens the card again when they never answered. False when they did,
 * or when the card was opened or closed by someone since. */
export async function reopenUnanswered(db: Db, cardId: number, timer: AgentTimer): Promise<boolean> {
  const card = await readCard(db, cardId);
  if (!card || !timer.closedAt || await cardDoneAt(db, cardId) !== timer.closedAt) return false;
  if (await (await import("./cardFollowUp")).customerWroteSince(db, card, timer.closedAt, Date.now())) return false;
  if (card.quickAction !== "claude_customer_task") return (await import("../boardCardActions")).reopenBoardCard(db, card.id, timer.closedAt);
  return (await import("../instinct/claudeCustomerTasksStore")).createClaudeCustomerTasksStore(db as never).reopenTask(card.id, timer.closedAt, "Opened again: the customer hasn't answered yet.");
}

/** How long a call a person started from a card may take before its teammate looks at the card anyway. */
const AFTER_CALL_MS = 35 * 60_000;

/** A person answered what waited on a card (./cardSends): the card is finished, unless a call is on its way, another teammate is
 * still on it, or this kind of card closes by its own proof only. No AI call. */
export async function afterCardSend(db: Db, card: CardRow, teammate: Pick<Teammate, "name">, input: { messageId: number; send: CardSend; sent: boolean; by: string; items: CardSendItem[]; keepOpen?: boolean; byHand?: boolean }): Promise<"closed" | "left"> {
  const { by, sent, send, items } = input, now = Date.now();
  const mine = new Set([teammate.name, ...(send.part ? [send.part] : [])]);
  const left = (await workOnCard(db, card.id)).filter((entry) => !entry.state || !ENDED_WELL.has(entry.state));
  const own = left.filter((entry) => entry.state && mine.has(entry.authorName));
  const said = (change: Record<string, unknown>, timer?: AgentTimer) => Promise.all((own.length ? own.map((entry) => entry.id) : timer ? [input.messageId] : []).map((id, index) => changeMetadata(db, id, (metadata) => ({ ...metadata,
    ...(timer && index === 0 ? { agentTimers: [...(Array.isArray(metadata.agentTimers) ? metadata.agentTimers : []), timer] } : {}),
    ...(metadata.agentFollowThrough ? { agentFollowThrough: { ...metadata.agentFollowThrough, onlyOkLeft: undefined, waitingFor: undefined, at: now, ...change } } : {}) }))));
  const calls = items.filter(isCallItem), names = calls.map((item) => item.to.split(",")[0]).join(" and ");
  const note = input.byHand ? `${by} texted it to the customer.` : sent ? (calls.length ? `${by} said yes: calling ${names}.` : `${by} sent it.`) : `${by} chose not to ${calls.length === items.length ? "call" : "send it"}.`;
  if (sent && calls.length) {
    // The call's result comes in the thread and its teammate finishes the card from there (./cardFollowUp); this is the net.
    const timer: AgentTimer = { ...newTimer({ dueAt: now + AFTER_CALL_MS, check: `See how the call to ${names} went`, requester: card.authorName, requestId: input.messageId, setAt: now, sequence: 8 }), waitFor: "call" };
    await said({ state: "needs_you", summary: note, waitingFor: { for: "date", until: timer.dueAt } }, timer);
    return "left";
  }
  const asks = sent && items.some((item) => asksCustomer(item.text));
  // Something else on the card is still open (shared/cardSends cardSendKeepsOpen): sent, and the card stays open.
  if ((!send.closes && !send.only) || input.keepOpen) {
    const check = asks ? firstCheck(await customerCheck(db, { root: card, phone: cardCustomerPhone(card.metadata), chosen: null, quiet: 0, requestId: input.messageId })) : undefined;
    await said({ state: "needs_you", summary: note, waitingFor: check ? { for: "customer", until: check.dueAt } : { for: "staff" } }, check);
    return "left";
  }
  const others = left.some((entry) => !mine.has(entry.authorName)) || (await waitingSends(db, card.id)).length > 0 || await chainOutcome(db, card.id) === "going";
  const closed = send.closes && !others && await closeHandledTask(db, card, [teammate.name], { by, note, click: true }) === "closed";
  await said({ state: "handled", summary: note });
  if (closed && asks) await checkAfterClose(db, card, input.messageId);
  return closed ? "closed" : "left";
}

/** A person here texted the customer the very message waiting on the card (owner-approved 2027-01-01: "Sending an already
 * prepared message, recording its delivery, ticking a completed step and updating the card to Waiting for reply should be
 * handled by code without another AI call"): recorded as sent in their name, and the card goes on as after a click. Nothing
 * is sent. A card whose change still needs a person stays open. Returns whether it was recorded. */
export async function recordSentByHand(db: Db, cardId: number, match: { messageId: number; index: number }, by: string): Promise<boolean> {
  try {
    const [card, row] = await Promise.all([readCard(db, cardId), readCard(db, match.messageId)]);
    const { cardIsOpen, cardSteps } = await import("./cardFollowUp");
    const teammate = row ? handoffTeammate(row.authorName) : null;
    if (!card || !row || row.threadParentId !== card.id || !teammate || !cardIsOpen(card)) return false;
    const { markSentByHand } = await import("./cardSends");
    const send = await markSentByHand(db, match.messageId, match.index, by);
    if (!send) return false;
    const item = send.items[match.index]!;
    await (await import("../instinct/changeFlags")).settleUntold(db, { cardId: card.id, phone: cardCustomerPhone(card.metadata) ?? item.contact ?? null, words: item.text, sent: true, person: { id: `texted:${by}`.slice(0, 64), name: by } });
    if (send.state !== "sent") return true;
    const { cardSendBlocked, cardSendKeepsOpen } = await import("../../shared/cardSends");
    const task = card.quickAction === "claude_customer_task" ? await (await import("../instinct/claudeCustomerTasksStore")).createClaudeCustomerTasksStore(db as never).get(card.id) : null;
    const needsStaff = Boolean(task && await (await import("../instinct/changeParts")).changesNeedStaff(db, task, true));
    const keepOpen = cardSendKeepsOpen(send, cardSteps(card)) || Boolean(cardSendBlocked(send, cardSteps(card))) || needsStaff;
    await afterCardSend(db, card, teammate, { messageId: match.messageId, send, by, sent: true, items: send.items, keepOpen, byHand: true });
    console.info(`[Card send] ${by} texted ${row.authorName}'s message ${match.messageId} on card ${card.id} by hand: recorded as sent`);
    return true;
  } catch (error) {
    console.error(`[Card send] card ${cardId}: a message texted by hand wasn't recorded:`, error instanceof Error ? error.message : error);
    return false;
  }
}

/** The second try at work that was cut off partway (owner-approved 2026-12-30, ./resumeWork): the same teammate, on the same
 * message, told what they already did. Claimed first, so one server does it once. Never throws. */
export async function resumeCard(db: Db, deps: FollowThroughDeps, entry: ToResume): Promise<FollowThroughState | "taken" | "skipped"> {
  try {
    const teammate = handoffTeammate(entry.authorName), card = await readCard(db, entry.triggerId);
    if (!teammate || !card || !await claimResume(db, entry, Date.now())) return "taken";
    const earlier = earlierWork(entry.metadata), resume = { earlier, note: resumeNote(earlier, entry.metadata) };
    console.info(`[After the card] ${teammate.name} picks card ${entry.cardId} up again (${earlier.entries.length} steps noted)`);
    if (entry.askId === null) return await workPickedUp(db, card, teammate, entry.replyId, deps, resume);
    await answerAsk(db, deps, entry.askId, { replyId: entry.replyId, resume });
    await settleCard(db, deps, entry.cardId);
    return "handled";
  } catch (error) {
    console.error(`[After the card] card ${entry.cardId} not picked up again:`, error instanceof Error ? error.message : error);
    return "failed";
  }
}

/** Cards this server is working on now (a teammate can take a minute or two; the next check doesn't wait for them). */
const inFlight = new Set<number>();
/** Cards whose booking change was only finished now (it was cut off): the rest of the card is picked up however old it is. */
const pickUpLate = new Set<number>();

/**
 * Stuck "On it…" (owner-approved 2026-12-28): a teammate's message still "working" 15 minutes after it was saved was cut off
 * (the app restarted mid-card, e.g. a release), so its spinner would turn forever. It is finished as "couldn't finish" and
 * left for a person. Cards this server is still working on are left alone. Only these messages' own text and status change.
 * Returns how many it finished. Never throws.
 * Since 2026-12-30 (owner-approved, ./resumeWork) the same teammate then picks it up once more: what they did is noted as it
 * happens, so nothing goes out twice. Cut off a second time, a person is told by name.
 */
export const FOLLOW_THROUGH_STUCK_MS = 15 * 60_000;
export const FOLLOW_THROUGH_STUCK_TEXT = "I stopped partway (the app restarted). I'll try it once more in a few minutes; if it's urgent, please take it.";
const STUCK_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
export async function finishStuckClaims(db: Db, nowMs: number, deps: Pick<FollowThroughDeps, "broadcast">, busy: ReadonlySet<number> = inFlight): Promise<number> {
  try {
    const rows = await db.select({ id: opsChatMessages.id, channel: opsChatMessages.channel, threadParentId: opsChatMessages.threadParentId, metadata: opsChatMessages.metadata })
      .from(opsChatMessages).where(and(
        eq(opsChatMessages.authorRole, "agent"),
        like(opsChatMessages.metadata, "%\"agentFollowThrough\"%\"state\":\"working\"%"),
        gte(opsChatMessages.createdAt, new Date(nowMs - STUCK_LOOKBACK_MS)),
        lte(opsChatMessages.createdAt, new Date(nowMs - FOLLOW_THROUGH_STUCK_MS)),
      )).orderBy(asc(opsChatMessages.id)).limit(20) as Array<{ id: number; channel: string | null; threadParentId: number | null; metadata: string | null }>;
    let finished = 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      const value = parse(row.metadata).agentFollowThrough as { cardId?: unknown; triggerId?: unknown; state?: unknown; at?: unknown; handoff?: unknown } | undefined;
      if (!value || value.state !== "working") continue;
      const cardId = typeof value.cardId === "number" ? value.cardId : null;
      const triggerId = typeof value.triggerId === "number" ? value.triggerId : null;
      if ((cardId !== null && busy.has(cardId)) || (triggerId !== null && busy.has(triggerId))) continue;
      if (typeof value.at === "number" && nowMs - value.at < FOLLOW_THROUGH_STUCK_MS) continue;
      const again = Number((value as { tries?: unknown }).tries ?? 1) >= WORK_TRIES;
      const did = actionsOf(readWork(row.metadata) ?? []);
      const metadata = { ...parse(row.metadata), agentFollowThrough: { ...value, state: "failed", summary: "Stopped partway (the app restarted)", at: nowMs }, ...(did.length ? { mayaActions: did } : {}) };
      const person = again ? (await (await import("./askPeople")).staffToAsk(db, nowMs))[0] : null;
      const body = again ? `${person ? `@${person} ` : ""}I tried this one twice and couldn't finish it: ${plainReason("restarted")}. It needs a person.${did.length ? " What I did is below." : ""}` : FOLLOW_THROUGH_STUCK_TEXT;
      // Only while it still says "working" (a teammate finishing at this moment wins).
      const result = await db.update(opsChatMessages).set({ body, metadata: JSON.stringify(metadata) })
        .where(and(eq(opsChatMessages.id, row.id), like(opsChatMessages.metadata, "%\"state\":\"working\"%")));
      const changed = Number((Array.isArray(result) ? result[0] : result as { affectedRows?: number })?.affectedRows ?? 1);
      if (changed < 1) continue;
      finished += 1;
      if (!again) resumeSoon(row.id);
      console.warn(`[After the card] finished a stuck "On it…" (message ${row.id}, card ${cardId ?? "?"})`);
      try { deps.broadcast("new_message", { channel: row.channel ?? COMMAND, threadParentId: row.threadParentId ?? cardId }); } catch { /* screen refresh only */ }
    }
    return finished;
  } catch (error) {
    console.error("[After the card] stuck check stopped:", error instanceof Error ? error.message : error);
    return 0;
  }
}
/** The every-minute check: asks past their 10 minutes become "Needs you"; asks waiting (after a restart) are picked up;
 * then the new cards, a few at a time. Returns how many it started. The work runs in the background (each card and each ask
 * is claimed first, so nothing is picked up twice). Never throws. */
/** The card's teammate may be started on it by LeadFlow (./felixPause). */
function startsAlone(card: Pick<CardRow, "quickAction" | "createdAt">, felix: FelixSwitch): boolean {
  return mayStartAlone(followThroughTeammate(card.quickAction)?.name, felix, card.createdAt);
}

export async function followThroughNewCards(db: Db, deps: FollowThroughDeps, nowMs: number): Promise<number> {
  try {
    // Stuck "On it…" spinners are finished even while the switch is off (they're left from earlier work).
    await finishStuckClaims(db, nowMs, deps);
    if (!await deps.switchOn()) return 0;
    // Felix on his own (owner, 2026-12-30, ./felixPause): while it's off he is started for nothing below, and nobody is
    // started in his place. Everything else (the other teammates, timeouts, LeadFlow's own checks) runs as before.
    const felix = await (deps.felix ?? felixSwitch)().catch(() => ({ on: false, since: null }));
    const { pickUp, overdue } = await waitingAsks(db, nowMs).catch(() => ({ pickUp: [], overdue: [] }));
    for (const ask of overdue) {
      if (inFlight.has(ask.handoff.cardId)) continue;
      if (await saveTimeout(db, ask, nowMs)) {
        await settleCard(db, deps, ask.handoff.cardId);
        try { deps.broadcast("new_message", { channel: ask.channel ?? COMMAND, threadParentId: ask.handoff.cardId }); } catch { /* screen refresh only */ }
      }
    }
    await (await import("../instinct/changeFlags")).recheckChangeFlags(db as never, nowMs, deps.broadcast as never);
    // Booking changes cut off after they were made are finished first (../instinct/interruptedChanges, no AI).
    for (const id of await (await import("../instinct/interruptedChanges")).finishInterruptedChanges(db as never, nowMs)) pickUpLate.add(id);
    if (inFlight.size >= FOLLOW_THROUGH_BATCH) return 0;
    let started = 0;
    for (const ask of pickUp) {
      if (inFlight.size >= FOLLOW_THROUGH_BATCH) break;
      if (inFlight.has(ask.handoff.cardId)) continue;
      // An ask to Felix while he's off waits, then times out like any unanswered ask (the card says so; nobody else takes it).
      if (!mayStartAlone(ask.handoff.to, felix)) continue;
      inFlight.add(ask.handoff.cardId); started += 1;
      void runHandoffs(db, deps, ask.handoff.cardId, [ask.id]).catch(() => undefined).finally(() => { inFlight.delete(ask.handoff.cardId); });
    }
    if (inFlight.size >= FOLLOW_THROUGH_BATCH) return started;
    const cards = (await cardsToFollowThrough(db, nowMs, pickUpLate)).filter((card) => !inFlight.has(card.id) && startsAlone(card, felix)).slice(0, FOLLOW_THROUGH_BATCH - inFlight.size);
    for (const card of cards) {
      inFlight.add(card.id); pickUpLate.delete(card.id);
      void followThroughCard(db, card, deps).catch(() => "failed" as const).finally(() => { inFlight.delete(card.id); });
    }
    if (cards.length || inFlight.size >= FOLLOW_THROUGH_BATCH) return started + cards.length;
    // Work cut off partway gets its second try (./resumeWork).
    const [cutOff] = (await workToResume(db, nowMs)).filter((entry) => !inFlight.has(entry.cardId) && mayStartAlone(entry.authorName, felix));
    if (cutOff) {
      inFlight.add(cutOff.cardId);
      void resumeCard(db, deps, cutOff).finally(() => { inFlight.delete(cutOff.cardId); });
      return started + 1;
    }
    // Nothing new to pick up: a card already worked where something happened since (./cardFollowUp).
    const [due] = (await (await import("./cardFollowUp")).cardsToLookAt(db, nowMs)).filter((look) => !inFlight.has(look.card.id)
      && mayStartAlone((handoffTeammate(look.by) ?? followThroughTeammate(look.card.quickAction))?.name, felix));
    if (!due) {
      if (nowMs - neverCheckedAt < NEVER_PICKED_UP_EVERY_MS) return started;
      const [late] = (await cardsNeverPickedUp(db, nowMs)).filter((card) => !inFlight.has(card.id) && startsAlone(card, felix));
      if (!late) { neverCheckedAt = nowMs; return started; }
      inFlight.add(late.id);
      void followThroughCard(db, late, deps).catch(() => "failed" as const).finally(() => { inFlight.delete(late.id); });
      return started + 1;
    }
    inFlight.add(due.card.id);
    void lookAgain(db, deps, due).finally(() => { inFlight.delete(due.card.id); });
    return started + 1;
  } catch (error) {
    console.error("[After the card] check stopped:", error instanceof Error ? error.message : error);
    return 0;
  }
}
