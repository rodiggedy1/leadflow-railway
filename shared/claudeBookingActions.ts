import { z } from "zod";
import { taskActorSchema } from "./claudeCustomerTasks";
import { PUBLIC_BOOKING_PRICED_EXTRAS } from "./publicBookingPricing";

/** Phase 1 booking changes on Claude customer SMS tasks (native bookings only).
 * ROLLBACK: set to false and release. Proposals then show as information only and every task is handled
 * manually, exactly as before. No database step is needed: the action records live in their own private rows. */
export const CLAUDE_BOOKING_ACTIONS_ENABLED = true;

export const BOOKING_ACTION_CHANNEL = "instinct_booking_action" as const;
export const BOOKING_ACTION_QUICK_ACTION = "claude_booking_action" as const;
/** One private action record per task (unique ops_chat_messages.activeDedupKey). */
export const bookingActionKey = (taskId: number) => `claude-booking-action:v1:${taskId}`;
/** A dismissed proposal keeps its row and history under this archive key: the task has no booking change any more
 * (it can get a new one), and older code, which looks only at the key above, never sees it. */
export const dismissedBookingActionKey = (taskId: number, at: number) => `claude-booking-action:v1:${taskId}:dismissed:${at}`;

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Invalid calendar date");
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** book_again (owner-approved 2026-12-01): a returning customer texts to book the same cleaning again. visitDate is the date
 * of the NEW cleaning and newTime the time the customer asked for (null = the same time as before); it is always one-time. */
export const bookingActionTypeSchema = z.enum(["reschedule_visit", "cancel_visit", "skip_visit", "update_instructions", "reassign_team", "book_again"]);
export type BookingActionType = z.infer<typeof bookingActionTypeSchema>;
/** Phase 2 / Phase A (owner-approved 2026-11-29): changes to one native visit, or to it and the later visits. */
export const VISIT_CHANGE_TYPES = ["skip_visit", "update_instructions", "reassign_team"] as const;
export const isVisitChangeType = (type: string): type is (typeof VISIT_CHANGE_TYPES)[number] => (VISIT_CHANGE_TYPES as readonly string[]).includes(type);
/** "visit" = this appointment only; "future" = this appointment and every later one. */
export const bookingActionScopeSchema = z.enum(["visit", "future"]);
const instructionsText = z.string().trim().min(1).max(1000);
/** Team notice (owner-approved 2026-11-29): the languages a team can choose in its cleaner portal. */
export const teamLanguageSchema = z.enum(["en", "es", "pt"]);
export type TeamLanguage = z.infer<typeof teamLanguageSchema>;
export const teamLanguageOf = (value: string | null | undefined): TeamLanguage => value === "es" || value === "pt" ? value : "en";
export const TEAM_LANGUAGE_NAMES: Record<TeamLanguage, string> = { en: "English", es: "Spanish", pt: "Portuguese" };
const teamText = z.string().trim().min(1).max(1000);
/** Claude's translations of the instructions, proposed with them (no separate AI call). Dropped alone if unusable. */
export const modelTeamTranslationsSchema = z.object({ es: teamText.nullable().optional(), pt: teamText.nullable().optional() }).strict();

/** Extras (owner-approved 2026-12-01): an extra the customer asks to add to, or remove from, a cleaning, in their words. */
export const modelExtraChangeSchema = z.object({
  name: z.string().trim().min(1).max(80), action: z.enum(["add", "remove"]), quantity: z.number().int().min(1).max(20).optional(),
}).strict();
/** The same extra matched to the price list (id null: not on the price list, so staff price it). */
export const extraChangeSchema = z.object({
  id: z.string().min(1).max(80).nullable(), label: z.string().min(1).max(80), action: z.enum(["add", "remove"]),
  quantity: z.number().int().min(1).max(20), unitPriceCents: z.number().int().nonnegative().nullable(),
}).strict();
export type ExtraChange = z.infer<typeof extraChangeSchema>;
const extraKey = (value: string) => value.toLowerCase().replace(/\b(?:the|my|a|an|of|please|clean|cleaning|too|also)\b/g, "").replace(/[^a-z]/g, "");
/** Matches the customer's words to the booking price list (id or label; "fridge" finds Inside Fridge). */
export function matchPricedExtra(name: string): { id: string; label: string; unitPriceCents: number } | null {
  const wanted = extraKey(name);
  if (!wanted) return null;
  const entries = Object.entries(PUBLIC_BOOKING_PRICED_EXTRAS).map(([id, extra]) => ({ id, label: extra.label, unitPriceCents: extra.unitPrice * 100, keys: [extraKey(id), extraKey(extra.label)] }));
  const exact = entries.filter(entry => entry.keys.includes(wanted));
  const partial = exact.length ? exact : entries.filter(entry => entry.keys.some(key => key.includes(wanted) || wanted.includes(key)));
  return partial.length === 1 ? { id: partial[0].id, label: partial[0].label, unitPriceCents: partial[0].unitPriceCents } : null;
}
export function resolveExtraChanges(changes: Array<z.infer<typeof modelExtraChangeSchema>>): ExtraChange[] {
  return changes.map(change => {
    const match = matchPricedExtra(change.name);
    return { id: match?.id ?? null, label: match?.label ?? change.name.trim().slice(0, 80), action: change.action, quantity: change.quantity ?? 1,
      unitPriceCents: match?.unitPriceCents ?? null };
  });
}
/** Plain words for the extras change, e.g. "add Inside Fridge; remove Inside Oven". */
export const extrasWords = (extras: ExtraChange[]) =>
  extras.map(extra => `${extra.action === "add" ? "add" : "remove"} ${extra.label}${extra.quantity > 1 ? ` ×${extra.quantity}` : ""}`).join("; ");
export const extrasDeltaCents = (extras: ExtraChange[]) =>
  extras.reduce((sum, extra) => sum + (extra.action === "add" ? 1 : -1) * (extra.unitPriceCents ?? 0) * extra.quantity, 0);

/** What Claude may propose inside its task. Anything that does not match is dropped (the task stays manual). */
export const modelBookingActionSchema = z.object({
  type: bookingActionTypeSchema,
  visitDate: localDate,
  newDate: localDate.nullable(),
  newTime: localTime.nullable(),
  evidenceQuote: z.string().trim().min(1),
  /** Phase A only (optional, so earlier proposals keep their exact shape). */
  scope: bookingActionScopeSchema.nullable().optional(),
  instructions: instructionsText.nullable().optional(),
  /** The team or cleaner the customer names; staff always choose the actual team. */
  teamName: z.string().trim().min(1).max(120).nullable().optional(),
  /** Reschedule (owner, 2026-11-30): the customer confirmed they are fine with a short gap to the next/previous cleaning. */
  shortGapConfirmed: z.boolean().nullable().optional(),
  /** update_instructions only (owner, 2026-12-01): extras to add or remove, priced from the booking price list. */
  extras: z.array(modelExtraChangeSchema).min(1).max(10).nullable().optional(),
  /** reassign_team only (owner-approved 2026-12-25, "Approve team plan"): the customer wants this as their preferred team
   * (teamName "last" = the team on their last cleaning). LeadFlow saves the preference right away; the switch stays with staff. */
  preferredTeam: z.boolean().nullable().optional(),
  /** reassign_team only (owner, 2026-12-25: "don't send that team again"): the team the customer never wants sent again
   * ("last" = the team on their last cleaning). LeadFlow saves it as a don't-send team right away; the switch stays with staff. */
  avoidTeam: z.string().trim().min(1).max(120).nullable().optional(),
}).strict();
export type ModelBookingAction = z.infer<typeof modelBookingActionSchema>;

/** The request as proposed by Claude or set up/edited by staff. The server always resolves the visit itself. */
export const bookingActionRequestSchema = z.object({
  type: bookingActionTypeSchema,
  visitDate: localDate,
  /** Set when staff pick an exact visit; otherwise the visit is found from the customer's phone and visitDate. */
  jobId: z.number().int().positive().nullable(),
  newDate: localDate.nullable(),
  newTime: localTime.nullable(),
  evidenceQuote: z.string().nullable(),
  /** Phase A only. Optional: every earlier record stays valid exactly as stored. */
  scope: bookingActionScopeSchema.optional(),
  instructions: instructionsText.nullable().optional(),
  teamId: z.number().int().positive().nullable().optional(),
  teamName: z.string().trim().max(120).nullable().optional(),
  /** Team notice (instructions only): translations made for exactly these instructions ("source"). If staff change the
   * instructions they no longer match and are never used. */
  teamTranslations: z.object({ source: instructionsText, es: teamText.nullable(), pt: teamText.nullable() }).strict().nullable().optional(),
  /** Team notice: the message as edited by staff, for these instructions and this language only. */
  teamMessage: z.object({ text: teamText, instructions: instructionsText, language: teamLanguageSchema }).strict().nullable().optional(),
  /** Reschedule: the customer confirmed a short gap to the neighbouring cleaning is fine (owner, 2026-11-30). */
  shortGapConfirmed: z.boolean().optional(),
  /** update_instructions only (owner, 2026-12-01): extras added or removed, with the price-list price of each. */
  extras: z.array(extraChangeSchema).min(1).max(10).optional(),
}).strict();
export type BookingActionRequest = z.infer<typeof bookingActionRequestSchema>;

/** Reschedule (owner, 2026-11-30): a gap to the neighbouring cleaning shorter than this many days is "unusually short" and
 * the customer is asked first (a clarification threshold, not a restriction). */
export const SHORT_GAP_DAYS: Record<string, number> = { weekly: 4, biweekly: 7, triweekly: 10, fourweekly: 14, monthly: 14 };
/** "visit" when not set. A permanent change to the recurring schedule is "future". */
export const rescheduleScopeOf = (request: Pick<BookingActionRequest, "type" | "scope">): "visit" | "future" =>
  request.type === "reschedule_visit" && request.scope === "future" ? "future" : "visit";

const arrivalWindowSchema = z.object({ start: localTime, end: localTime, label: z.string() }).strict();
export type BookingActionArrivalWindow = z.infer<typeof arrivalWindowSchema>;

/** Team notice (instructions only). pending = approved, sent once the instructions are verified; sending = handed to
 * the text service; sent = the text service accepted it (not a reply from the team); failed = definitely not sent;
 * uncertain = it may have been sent (never retried blindly); not_sent = no team phone to text. */
export const teamNoticeStatusSchema = z.enum(["pending", "sending", "sent", "failed", "uncertain", "not_sent"]);
export const teamNoticeSchema = z.object({
  status: teamNoticeStatusSchema,
  jobId: z.number().int().positive(),
  teamId: z.number().int().positive().nullable(), teamName: z.string().nullable(),
  cleanerProfileId: z.number().int().positive().nullable(), phoneLast4: z.string().nullable(), language: teamLanguageSchema,
  /** The message staff approved (the portal link is added when it is sent). */
  text: z.string().max(1000).nullable(),
  linkIncluded: z.boolean().nullable(), messageId: z.string().nullable(), error: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  approvedBy: taskActorSchema, approvedAt: z.number().finite(),
  by: taskActorSchema.nullable(), at: z.number().finite().nullable(),
}).strict();
export type TeamNotice = z.infer<typeof teamNoticeSchema>;
/** Who would be texted, resolved fresh from the appointment's assigned team (only the last 4 digits leave the server). */
export const teamRecipientSchema = z.object({
  teamId: z.number().int().positive().nullable(), teamName: z.string().nullable(),
  cleanerProfileId: z.number().int().positive().nullable(), phoneLast4: z.string().nullable(), language: teamLanguageSchema,
  /** Why the team can't be texted (null when it can). */
  problem: z.string().nullable(),
}).strict();
export type TeamRecipient = z.infer<typeof teamRecipientSchema>;
/** Team texts about instructions go out only when the cleaning is today, Eastern time (owner, 2026-12-02). For any other
 * day the instructions are saved on the appointment, where the team sees them in the cleaner portal. A staff note, not a
 * failure: shown on the card and in the AI summary. */
export const TEAM_TEXT_NOT_TODAY_NOTE = "Team not texted: team texts go out only for same-day cleanings. The instructions are saved on the appointment, and the team sees them in their portal.";

/** Autonomous booking actions (owner-approved 2026-11-29): what LeadFlow AI did on its own and what staff still need to
 * do. "resolved" = everything done, awaiting staff review (the task stays open until staff use Mark done; completedAt
 * is when the AI finished); "open" = stopped or flagged for staff; "not_run" = switched on but not done automatically. */
export const autopilotSchema = z.object({
  outcome: z.enum(["resolved", "open", "not_run"]),
  at: z.number().finite(),
  done: z.array(z.string().max(500)).max(20),
  remaining: z.array(z.string().max(500)).max(20),
  completedAt: z.number().finite().nullable(),
}).strict();
export type Autopilot = z.infer<typeof autopilotSchema>;
/** The actor recorded for everything LeadFlow AI does on its own. */
export const LEADFLOW_AI_ACTOR = { id: "leadflow-ai", name: "LeadFlow AI" } as const;
/** Switches in the existing Settings (app_settings), all off until the owner turns them on. Team changes stay staff-approved. */
export const AUTOPILOT_MASTER_SETTING = "autoBookingActions";
/** Every switch, master first (Settings → General → AI booking actions; admin staff). */
export const AUTOPILOT_SWITCH_KEYS = ["autoBookingActions", "autoBookingReschedule", "autoBookingRescheduleSeries", "autoBookingCancel", "autoBookingSkip", "autoBookingInstructions", "autoBookingBookAgain"] as const;
export const AUTOPILOT_ACTION_SETTINGS: Partial<Record<BookingActionType, string>> = {
  reschedule_visit: "autoBookingReschedule", cancel_visit: "autoBookingCancel", skip_visit: "autoBookingSkip", update_instructions: "autoBookingInstructions",
  book_again: "autoBookingBookAgain",
};
/** Every switch is ON unless staff turned it off in Settings (owner, 2026-12-01: Instinct does what the customer asks). */
export const AUTOPILOT_BOOK_AGAIN_SETTING = "autoBookingBookAgain";
export const autopilotSettingDefault = (_key: string) => "true";
/** A permanent change to a recurring schedule has its own switch (owner, 2026-11-30), independent of one-appointment moves. */
export const AUTOPILOT_SERIES_RESCHEDULE_SETTING = "autoBookingRescheduleSeries";
export const autopilotSettingFor = (request: Pick<BookingActionRequest, "type" | "scope">): string | undefined =>
  rescheduleScopeOf(request) === "future" ? AUTOPILOT_SERIES_RESCHEDULE_SETTING : AUTOPILOT_ACTION_SETTINGS[request.type];

export const bookingActionStatusSchema = z.enum(["proposed", "executed", "verified", "verification_failed", "closed"]);
export const bookingActionRecordSchema = z.object({
  version: z.literal(1),
  taskId: z.number().int().positive(),
  source: z.enum(["claude", "staff"]),
  /** Checklist item this action satisfies; ticked automatically only after verification. */
  itemId: z.string().nullable(),
  request: bookingActionRequestSchema,
  revision: z.number().int().positive(),
  status: bookingActionStatusSchema,
  execution: z.object({
    by: taskActorSchema, at: z.number().finite(),
    bookingId: z.number().int().positive(), jobId: z.number().int().positive(), publicBookingNumber: z.string(),
    canonicalVisit: z.boolean(),
    previous: z.object({ date: localDate, time: localTime }).strict(),
    expected: z.object({ date: localDate.nullable(), time: localTime.nullable(), arrivalWindow: arrivalWindowSchema.nullable(), cancelled: z.boolean() }).strict(),
    availabilityConfirmed: z.boolean(),
    lateRescheduleWarning: z.boolean(),
    /** Phase A only: exactly what was changed and what must stay unchanged (checked again on every verification). */
    change: z.object({
      kind: z.enum(VISIT_CHANGE_TYPES), scope: bookingActionScopeSchema, wholeBooking: z.boolean(),
      changedJobIds: z.array(z.number().int().positive()).min(1),
      instructions: instructionsText.nullable(),
      team: z.object({ id: z.number().int().positive(), name: z.string() }).strict().nullable(),
      original: z.object({ teamId: z.number().int().nullable(), teamName: z.string().nullable(), notesSha: z.string() }).strict(),
      continuation: z.object({ jobId: z.number().int().positive(), date: localDate, time: localTime.nullable(), created: z.boolean() }).strict().nullable(),
      protectedJobIds: z.array(z.number().int().positive()), protectedFingerprint: z.string(),
      /** Extras (owner, 2026-12-01): what was added/removed and that cleaning's price before and after. "booking" = the
       * Booking CRM extras edit (one-time booking); "appointment" = the appointment price edit (Edit price). */
      extras: z.object({ items: z.array(extraChangeSchema).min(1), jobId: z.number().int().positive(), date: localDate,
        beforeCents: z.number().int().nonnegative(), afterCents: z.number().int().nonnegative(), method: z.enum(["booking", "appointment"]) }).strict().optional(),
    }).strict().optional(),
    /** Book again by text: the booking copied and what the new one-time booking got (price kept, saved card, team). */
    bookAgain: z.object({
      sourceBookingId: z.number().int().positive(), sourcePublicBookingNumber: z.string(),
      priceCents: z.number().int().nonnegative(),
      card: z.object({ brand: z.string().nullable(), last4: z.string() }).strict().nullable(),
      teamName: z.string().nullable(),
      /** Why the same team was not assigned (null when it was, or there was none). */
      teamNote: z.string().nullable(),
    }).strict().optional(),
    /** Reschedule of the recurring schedule ("this and future"): every appointment moved and the schedule's new start. */
    series: z.object({
      recurrence: z.string(),
      moved: z.array(z.object({ jobId: z.number().int().positive(), date: localDate, time: localTime }).strict()).min(1),
      anchorDate: localDate, anchorTime: localTime,
    }).strict().optional(),
  }).strict().nullable(),
  verification: z.object({
    outcome: z.enum(["verified", "not_verified"]),
    method: z.enum(["instinct", "direct_readback"]).nullable(),
    explanation: z.string(),
    checkedAt: z.number().finite(),
    attempts: z.number().int().positive(),
  }).strict().nullable(),
  confirmation: z.object({
    text: z.string(),
    status: z.enum(["ready", "sending", "sent", "skipped", "uncertain"]),
    by: taskActorSchema.nullable(),
    at: z.number().finite().nullable(),
  }).strict().nullable(),
  /** Team notice (instructions only; optional, so every earlier record stays valid exactly as stored). */
  teamNotice: teamNoticeSchema.nullable().optional(),
  /** Autonomous run, if LeadFlow AI handled (or tried to handle) this change on its own. */
  autopilot: autopilotSchema.nullable().optional(),
  history: z.array(z.object({
    action: z.enum(["proposed", "set_up", "edited", "executed", "execution_failed", "verified", "verification_failed",
      "confirmation_sending", "confirmation_sent", "confirmation_failed", "confirmation_skipped", "closed", "dismissed",
      "team_notice_sending", "team_notice_sent", "team_notice_failed", "team_notice_uncertain", "team_notice_not_sent",
      "auto_resolved", "auto_open", "auto_not_run"]),
    actor: taskActorSchema.nullable(), at: z.number().finite(), note: z.string().nullable(),
  }).strict()),
}).strict();
export type BookingActionRecord = z.infer<typeof bookingActionRecordSchema>;

/** A visit this customer could choose (staff dropdown). */
export const bookingActionVisitSchema = z.object({
  jobId: z.number().int().positive(), bookingId: z.number().int().positive(), publicBookingNumber: z.string(),
  date: localDate, time: localTime.nullable(), arrivalWindow: arrivalWindowSchema.nullable(),
  serviceName: z.string().nullable(), address: z.string().nullable(), teamName: z.string().nullable(),
  recurrence: z.string(), canonicalVisit: z.boolean(),
  /** A later visit of a recurring booking, created by LeadFlow's recurrence (Phase A changes only). */
  continuation: z.boolean().optional(),
}).strict();
export type BookingActionVisit = z.infer<typeof bookingActionVisitSchema>;

/** Fresh, read-only assessment shown on the card and re-checked inside the execution transaction. */
export const bookingActionAssessmentSchema = z.object({
  executable: z.boolean(),
  /** Plain-language reasons the action must stay manual (empty when executable). */
  manualReasons: z.array(z.string()),
  /** Information for staff that does not block execution. */
  warnings: z.array(z.string()),
  visit: bookingActionVisitSchema.nullable(),
  paymentStatus: z.string().nullable(),
  /** Reschedule only: the new time that will be saved (window bookings keep their window start). */
  effectiveNewTime: localTime.nullable(),
  requiresAvailabilityConfirmation: z.boolean(),
  /** Phase A only: what will change. */
  change: z.object({
    scope: bookingActionScopeSchema, recurring: z.boolean(),
    /** Later visits already scheduled that change too (scope "future"); visits created later inherit the change. */
    laterVisitCount: z.number().int().nonnegative(),
    /** "This appointment only" and skip: the next recurring visit, kept exactly as it is. */
    nextVisit: z.object({ date: localDate, time: localTime.nullable() }).strict().nullable(),
    team: z.object({ id: z.number().int().positive(), name: z.string() }).strict().nullable(),
    currentTeamName: z.string().nullable(),
  }).strict().optional(),
  /** Instructions only: the appointment's assigned team, to be texted on approval. */
  teamRecipient: teamRecipientSchema.optional(),
  /** Book again by text: the booking that would be made (copied from the customer's latest LeadFlow booking). */
  bookAgain: z.object({
    sourceBookingId: z.number().int().positive(), sourcePublicBookingNumber: z.string(),
    date: localDate, time: localTime, arrivalWindow: arrivalWindowSchema.nullable(),
    serviceName: z.string().nullable(), address: z.string(), bedrooms: z.number().int().nullable(), bathrooms: z.number().int().nullable(),
    extras: z.array(z.string()), priceCents: z.number().int().nonnegative(),
    card: z.object({ brand: z.string().nullable(), last4: z.string() }).strict().nullable(),
    team: z.object({ id: z.number().int().positive(), name: z.string() }).strict().nullable(),
  }).strict().optional(),
  /** Reschedule: the new date is unusually close to another cleaning of the same booking (ask the customer first). */
  shortGap: z.object({ date: localDate, days: z.number().int().nonnegative(), limitDays: z.number().int().positive() }).strict().nullable().optional(),
}).strict();
export type BookingActionAssessment = z.infer<typeof bookingActionAssessmentSchema>;

export const bookingActionViewSchema = z.object({
  enabled: z.boolean(),
  record: bookingActionRecordSchema,
  assessment: bookingActionAssessmentSchema.nullable(),
  visits: z.array(bookingActionVisitSchema),
}).strict();
export type BookingActionView = z.infer<typeof bookingActionViewSchema>;

export function formatBookingDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" })
    .format(new Date(`${date}T12:00:00.000Z`));
}
export function formatBookingTime(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}
export function formatArrivalWindow(window: { start: string; end: string }): string {
  return `${formatBookingTime(window.start)}–${formatBookingTime(window.end)}`;
}
/** Owner-approved confirmation wording, filled only from the verified booking values. Phase A wording (skip,
 * instructions, team) is a DRAFT for the owner's review on staging; staff can edit any text before sending. */
const SERIES_EVERY: Record<string, string> = { weekly: "every week", biweekly: "every two weeks", triweekly: "every three weeks", fourweekly: "every four weeks" };
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
/** Owner-approved wording (2026-11-30) for a permanent change to the recurring schedule, with the frequency. */
function seriesConfirmationText(first: string | undefined, date: string, time: string | null, window: { start: string; end: string } | null, recurrence: string): string {
  const day = new Date(`${date}T12:00:00.000Z`);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(day);
  const when = window ? `with your arrival window of ${formatArrivalWindow(window)}` : time ? `at ${formatBookingTime(time)}` : "";
  const rhythm = recurrence === "monthly" ? `every month on the ${ordinal(day.getUTCDate())}` : `${SERIES_EVERY[recurrence] ?? "on your regular schedule"} on ${weekday}s`;
  return `You're all set${first ? `, ${first}` : ""}! Starting ${formatBookingDate(date)}, your cleanings will be ${rhythm}${when ? ` ${when}` : ""}. – Maids in Black`;
}
export function bookingConfirmationText(input: { customerName: string | null; type: BookingActionType; date: string;
  time: string | null; arrivalWindow: { start: string; end: string } | null;
  scope?: "visit" | "future"; next?: { date: string; time: string | null; arrivalWindow: { start: string; end: string } | null } | null;
  /** Reschedule of the recurring schedule: the booking's frequency. */ recurrence?: string;
  /** Extras (owner, 2026-12-01): what changed and the new price of that cleaning. */ extras?: { items: ExtraChange[]; afterCents: number } }): string {
  const first = input.customerName?.trim().split(/\s+/)[0];
  if (input.type === "reschedule_visit" && input.scope === "future" && input.recurrence) return seriesConfirmationText(first, input.date, input.time, input.arrivalWindow, input.recurrence);
  const greeting = first ? `Hi ${first},` : "Hi there,";
  const visits = input.scope === "future" ? `your cleaning on ${formatBookingDate(input.date)} and your future cleanings` : `your cleaning on ${formatBookingDate(input.date)}`;
  if (input.type === "skip_visit") {
    const next = input.next ? (input.next.arrivalWindow ? `${formatBookingDate(input.next.date)}, with your arrival window of ${formatArrivalWindow(input.next.arrivalWindow)}`
      : input.next.time ? `${formatBookingDate(input.next.date)} at ${formatBookingTime(input.next.time)}` : formatBookingDate(input.next.date)) : null;
    return `${greeting} your cleaning on ${formatBookingDate(input.date)} has been skipped.${next ? ` Your next cleaning is ${next}.` : ""} – Maids in Black`;
  }
  if (input.type === "update_instructions" && input.extras) {
    const added = input.extras.items.filter(extra => extra.action === "add").map(extra => extra.label), removed = input.extras.items.filter(extra => extra.action === "remove").map(extra => extra.label);
    const what = [added.length ? `added ${added.join(" and ")} to` : null, removed.length ? `removed ${removed.join(" and ")} from` : null].filter(Boolean).join(" and ");
    const price = `$${(input.extras.afterCents / 100).toFixed(2)}`;
    return `${greeting} done! We've ${what} ${visits}. The new price ${input.scope === "future" ? "for each of those cleanings" : "for that cleaning"} is ${price}. – Maids in Black`;
  }
  if (input.type === "update_instructions") return `${greeting} thank you! We've added your instructions for ${visits}. – Maids in Black`;
  if (input.type === "reassign_team") return `${greeting} we've updated the cleaning team for ${visits}. – Maids in Black`;
  if (input.type === "book_again") {
    const when = input.arrivalWindow ? `${formatBookingDate(input.date)}, with your arrival window of ${formatArrivalWindow(input.arrivalWindow)}`
      : input.time ? `${formatBookingDate(input.date)} at ${formatBookingTime(input.time)}` : formatBookingDate(input.date);
    return `${greeting} you're all set! Your cleaning is booked for ${when}. – Maids in Black`;
  }
  if (input.type === "cancel_visit")
    return `${greeting} your cleaning on ${formatBookingDate(input.date)} has been cancelled. If you'd like to book again, just reply here. – Maids in Black`;
  const when = input.arrivalWindow
    ? `${formatBookingDate(input.date)}, with your arrival window of ${formatArrivalWindow(input.arrivalWindow)}`
    : `${formatBookingDate(input.date)} at ${formatBookingTime(input.time!)}`;
  return `${greeting} you're all set! Your cleaning has been moved to ${when}. – Maids in Black`;
}
/** Whether a skip confirmation is still in the automatic wording above, whichever next cleaning it names (owner, 2026-12-30),
 * so it can be brought up to date; a text a person edited is left as it is. */
export function isAutomaticSkipConfirmation(text: string, input: { customerName: string | null; date: string }): boolean {
  const end = " – Maids in Black";
  const plain = bookingConfirmationText({ customerName: input.customerName, type: "skip_visit", date: input.date, time: null, arrivalWindow: null });
  if (text === plain) return true;
  const head = `${plain.slice(0, -end.length)} Your next cleaning is `, tail = `.${end}`;
  if (!text.startsWith(head) || !text.endsWith(tail) || text.length <= head.length + tail.length) return false;
  return /^[A-Z][a-z]+, [A-Z][a-z]+ \d{1,2}(?: at \d{1,2}:\d{2} [AP]M|, with your arrival window of \d{1,2}:\d{2} [AP]M–\d{1,2}:\d{2} [AP]M)?$/
    .test(text.slice(head.length, -tail.length));
}

// ───────────── Team notice text (owner-approved templates, 2026-11-29) ─────────────
// Fixed word lists (not the browser's or server's locale data), so the card and the server build the same text.
const TEAM_WEEKDAYS: Record<TeamLanguage, string[]> = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], es: ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"], pt: ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"] };
const TEAM_MONTHS: Record<TeamLanguage, string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  pt: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"] };
export const TEAM_NOTICE_LINK_LABEL: Record<TeamLanguage, string> = { en: "Details", es: "Detalles", pt: "Detalhes" };
function teamDate(date: string, language: TeamLanguage): string {
  const day = new Date(`${date}T12:00:00.000Z`);
  const weekday = TEAM_WEEKDAYS[language][day.getUTCDay()], month = TEAM_MONTHS[language][day.getUTCMonth()], n = day.getUTCDate();
  return language === "en" ? `${weekday}, ${month} ${n}` : language === "es" ? `${weekday} ${n} ${month}` : `${weekday}, ${n} ${month}`;
}
function teamTime(time: string, language: TeamLanguage): string {
  if (language !== "pt") return formatBookingTime(time);
  const [hour, minute] = time.split(":").map(Number);
  return `${hour}:${String(minute).padStart(2, "0")}`;
}
/** Which instructions go into the team's message: the translation only if it was made for exactly these instructions. */
export function teamInstructionsFor(request: Pick<BookingActionRequest, "instructions" | "teamTranslations">, language: TeamLanguage):
  { text: string; translation: "not_needed" | "translated" | "missing" | "outdated" } {
  const instructions = request.instructions?.trim() ?? "";
  if (language === "en") return { text: instructions, translation: "not_needed" };
  const translations = request.teamTranslations;
  if (translations && translations.source.trim() !== instructions) return { text: instructions, translation: "outdated" };
  const translated = translations?.[language]?.trim();
  return translated ? { text: translated, translation: "translated" } : { text: instructions, translation: "missing" };
}
/** The prepared team message (without the portal link, which is added when it is sent). A staff edit is used only while
 * the instructions and the team's language are still the ones it was written for. */
export function teamNoticeDraft(input: { request: Pick<BookingActionRequest, "instructions" | "teamTranslations" | "teamMessage">; language: TeamLanguage;
  customerName: string | null; date: string; time: string | null }): { text: string; edited: boolean; editReset: boolean; translation: ReturnType<typeof teamInstructionsFor>["translation"] } {
  const { request, language } = input;
  const instructions = teamInstructionsFor(request, language);
  const edit = request.teamMessage;
  const editValid = Boolean(edit && edit.language === language && edit.instructions.trim() === (request.instructions?.trim() ?? ""));
  if (edit && editValid) return { text: edit.text, edited: true, editReset: false, translation: instructions.translation };
  const name = input.customerName?.trim().split(/\s+/)[0] || null;
  const when = teamDate(input.date, language), at = input.time ? teamTime(input.time, language) : null;
  const text = language === "es"
    ? `Maids in Black: nuevas instrucciones ${name ? `de ${name}` : "del cliente"} para el ${when}${at ? ` a las ${at}` : ""}: ${instructions.text}`
    : language === "pt"
      ? `Maids in Black: novas instruções ${name ? `de ${name}` : "do cliente"} para ${when}${at ? ` às ${at}` : ""}: ${instructions.text}`
      : `Maids in Black: new instructions ${name ? `from ${name}` : "from the customer"} for ${when}${at ? ` at ${at}` : ""}: ${instructions.text}`;
  return { text, edited: false, editReset: Boolean(edit), translation: instructions.translation };
}
/** The text as sent: the approved message plus the existing cleaner-portal job link (when one could be made). */
export function teamNoticeSmsText(text: string, language: TeamLanguage, link: string | null): string {
  return link ? `${text}\n${TEAM_NOTICE_LINK_LABEL[language]}: ${link}` : text;
}
