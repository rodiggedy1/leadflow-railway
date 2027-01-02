/**
 * settingsRouter — admin-only tRPC procedures for managing app settings.
 *
 * Settings are stored in the app_settings table as key-value pairs.
 * On first access, default settings are seeded if the table is empty.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { adminAgentProcedure, protectedProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { appSettings, customPayRules } from "../drizzle/schema";
import { eq, inArray } from "drizzle-orm";
import { BOOKING_WIDGET_DRAFT_SETTING } from "../shared/bookingWidgetConfig";
import { AUTOPILOT_SWITCH_KEYS } from "../shared/claudeBookingActions";
import { NATIVE_RECURRENCE_LAST_RUN_SETTING, NATIVE_RECURRENCE_SETTING, runNativeRecurrenceIfEnabled } from "./nativeRecurrenceHorizon";
import { REMINDER_EMAILS_LAST_RUN_SETTING, REMINDER_EMAILS_SETTING } from "./customerReminderEmails";

// ── Default settings seeded on first access ──────────────────────────────────

const DEFAULT_SETTINGS = [
  {
    key: "googleReviewUrl",
    value: "https://share.google/Tm468dywmXkUnBQBL",
    label: "Google Review URL",
    description: "The link sent to customers when they leave a 5-star rating. Update this if your Google Review link changes.",
    fieldType: "url",
  },
  {
    key: "trackerSmsTemplate",
    value: "Hi {firstName}! Your Maids in Black team is on the way today. Track your clean in real time here: {trackerLink} 🧹",
    label: "Tracker Link SMS Template",
    description: "Message sent at 8 AM on job day. Use {firstName} and {trackerLink} as placeholders.",
    fieldType: "textarea",
  },
  {
    key: "autoGoogleReviewOnFiveStar",
    value: "true",
    label: "Auto-send Google Review SMS on 5-star rating",
    description: "When a customer taps 5 stars on the tracker page, automatically send them the Google Review link via SMS.",
    fieldType: "toggle",
  },
  {
    key: "googleReviewSmsTemplate",
    value: "Hi {firstName}! 🌟 Thank you so much for the 5-star rating! We'd love it if you could share your experience on Google — it helps us a ton: {reviewLink}",
    label: "Google Review SMS Template",
    description: "Message sent after a 5-star tracker rating. Use {firstName} for the customer's name and {reviewLink} for the Google Review URL.",
    fieldType: "textarea",
  },
  {
    key: "businessPhone",
    value: "(202) 888-5362",
    label: "Business Phone Number",
    description: "Displayed on the customer tracker page as the contact number.",
    fieldType: "text",
  },
  {
    key: "businessName",
    value: "Maids in Black",
    label: "Business Name",
    description: "Displayed on the customer tracker page and in SMS messages.",
    fieldType: "text",
  },
  {
    key: "trackerSmsEnabled",
    value: "false",
    label: "Enable Tracker Link SMS (8 AM daily)",
    description: "When enabled, the system will automatically text tracker links to all customers with a job today at 8 AM ET.",
    fieldType: "toggle",
  },
  {
    key: "smsFlow",
    value: "B",
    label: "SMS Conversation Flow",
    description: "Flow A (Madison): sends price upfront in SMS 1, then asks for availability. Flow B (Jade): greets + asks for day first, reveals price in SMS 2. Split: randomly assigns A or B to each new lead for A/B testing.",
    fieldType: "select",
  },
  // ── Flow B (Jade) SMS Templates ───────────────────────────────────────────
  {
    key: "flowB_sms1",
    value: "Awesome, we'd love to help! What day were you thinking so we can see how fast we can get you taken care of?",
    label: "Flow B — SMS 1: Greeting",
    description: "Sent immediately after the lead submits the quote form. Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  {
    key: "flowB_sms2",
    value: "Perfect. We handle a lot of {bedrooms} bed / {bathrooms} bath homes — no problem at all.\n\nJust so you know upfront: we bring all our own supplies and get everything done in one visit. Kitchens, bathrooms, floors, surfaces — the works. 🧹\n\nFor a home like yours, most clients land around ${price}. That covers everything, no hidden fees or surprises{extrasLine}.\n\nI've got {day} at 9am or 1pm — which one should I lock in?",
    label: "Flow B — SMS 2: Price Reveal",
    description: "Sent after the lead names a day. Use {firstName}, {bedrooms}, {bathrooms}, {price}, {day} as placeholders.",
    fieldType: "textarea",
  },
  {
    key: "flowB_sms3",
    value: "Awesome {firstName}, what's the address for service?",
    label: "Flow B — SMS 3: Address Request",
    description: "Sent after the lead picks a time (9am or 1pm). Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  {
    key: "flowB_sms4",
    value: "Perfect — I've reserved {slot} for you at {address}. ✅\nAnything I should pass to the team? (pets, gate code, anything like that)\nWe'll do a quick 60-sec call to confirm details — should I call now or in a few minutes?",
    label: "Flow B — SMS 4: Lock-In + Notes + Call Question",
    description: "Sent after the lead provides their address. Use {slot} for the booked time slot and {address} for the address.",
    fieldType: "textarea",
  },
  {
    key: "flowB_sms5",
    value: "Perfect {firstName}! Expect a call from us shortly. We look forward to serving you! 🏠✨",
    label: "Flow B — SMS 5: Call Confirmed (Now)",
    description: "Sent when the lead says to call now. Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  {
    key: "flowB_sms5_later",
    value: "No problem {firstName}! We'll give you a call in a few minutes. Talk soon! 🏠✨",
    label: "Flow B — SMS 5: Call Confirmed (Few Minutes)",
    description: "Sent when the lead says to call in a few minutes. Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  // ── Widget SMS Flow Selector ────────────────────────────────────────────
  {
    key: "widgetSmsFlow",
    value: "B",
    label: "Widget SMS Conversation Flow",
    description: "Flow A (Madison): asks for bedrooms/bathrooms, then sends price upfront with Madison's photo. Flow B (Jade): asks for bedrooms/bathrooms, then greets and asks for day before revealing price. Flow C (Jade Enriched): asks for bedrooms/bathrooms, then collects add-ons and preferred date before sending a personalized quote link. Split: randomly assigns A or B to each widget lead.",
    fieldType: "select",
  },
  // ── Widget Flow B (Jade) SMS Templates ───────────────────────────────────
  {
    key: "widgetFlowB_sms1",
    value: "Hey {firstName}! Jade here from Maids in Black 😊 To get you an instant price, how many bedrooms and bathrooms does your home have? (e.g. 3 bed / 2 bath)",
    label: "Widget Flow B — SMS 1: Sizing Question (Jade)",
    description: "Sent immediately after the widget lead submits their name and phone. Asks for home size. Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  // ── Widget Flow C (Jade Enriched) SMS Templates ──────────────────────────
  {
    key: "widgetFlowC_sms1",
    value: "Hey {firstName}! Jade here from Maids in Black 😊 To get you an instant price, how many bedrooms and bathrooms does your home have? (e.g. 3 bed / 2 bath)",
    label: "Widget Flow C — SMS 1: Sizing Question (Jade)",
    description: "Sent immediately after the widget lead submits their name and phone. Asks for home size before the enriched quote flow. Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  {
    key: "widgetFlowC_sms2",
    value: "Perfect, thanks for confirming {firstName}! 🙌 Just a couple quick things so we can tailor your quote — do you need any of these add-ons?\n\n✨ Inside oven\n🪟 Interior windows\n🧻 Laundry (wash + fold)\n🍽️ Inside fridge\n🛏️ Inside cabinets\n🧹 Deep clean\n📦 Move in / Move out\n\nJust reply with anything that applies, or say \"none\" and we'll keep it standard! 😊",
    label: "Widget Flow C — SMS 2: Add-ons Question",
    description: "Sent after lead confirms home size. Lists available add-ons. Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  {
    key: "widgetFlowC_sms3",
    value: "Great! 📅 What date works best for you? Drop a date or a couple of options and I'll confirm availability and send the quote as well! ⚡",
    label: "Widget Flow C — SMS 3: Date Question",
    description: "Sent after lead replies with add-ons (or none). Asks for preferred date(s). Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  {
    key: "widgetFlowC_sms4",
    value: "Here's your custom quote, {firstName}! 🖤✨\n👉 {quoteLink}\nEverything's in there based on what you shared. Click the link to review and book your spot — takes about 60 seconds!\nYou can also just have me confirm it here as well. Just say \"confirm\".\nIf you have any questions I'll be here, I'll hang around to make sure you're good. Can't wait to get your home sparkling! 😊",
    label: "Widget Flow C — SMS 4: Quote Link",
    description: "Sent after lead provides preferred date. Contains the personalized quote link. Use {firstName} and {quoteLink}.",
    fieldType: "textarea",
  },
  // ── Widget Flow A (Madison) SMS Templates ────────────────────────────────
  {
    key: "widgetFlowA_sms1",
    value: "Hi {firstName}! 👋 Madison here from Maids in Black. To get you an instant price, how many bedrooms and bathrooms does your home have? (e.g. 3 bed / 2 bath)",
    label: "Widget Flow A — SMS 1: Sizing Question (Madison)",
    description: "Sent immediately after the widget lead submits their name and phone. Asks for home size. Use {firstName} for the lead's first name.",
    fieldType: "textarea",
  },
  // ── Flow A (Madison) SMS Templates ────────────────────────────────────────
  {
    key: "flowA_sms1",
    value: "Hi {firstName}! Madison here from Maids in Black. Your {serviceType} quote for a {bedrooms} bed / {bathrooms} bath home is ${price} — our fully insured team handles everything. 🏠",
    label: "Flow A — SMS 1: Price Quote (Madison)",
    description: "Sent immediately with a photo of Madison. Use {firstName}, {serviceType}, {bedrooms}, {bathrooms}, {price}.",
    fieldType: "textarea",
  },
  {
    key: "flowA_sms2",
    value: "We have openings {slot1} or {slot2} — which works better for you?",
    label: "Flow A — SMS 2: Availability Question",
    description: "Sent immediately after SMS 1. Use {slot1} and {slot2} for the two available days.",
    fieldType: "textarea",
  },
  {
    key: "flowA_sms3",
    value: "Great — {slot} it is! 🗓️\n\nWould morning or afternoon work better for you?",
    label: "Flow A — SMS 3: Time Preference",
    description: "Sent after the lead picks a day. Use {slot} for the chosen day.",
    fieldType: "textarea",
  },
  {
    key: "flowA_sms4",
    value: "{timePref} works! What's the address for the cleaning?",
    label: "Flow A — SMS 4: Address Request",
    description: "Sent after the lead picks morning or afternoon. Use {timePref} for the time preference.",
    fieldType: "textarea",
  },
  {
    key: "flowA_sms5",
    value: "Perfect — I've reserved {slot} for you at {address}.\n\nWe just do a quick 60-second confirmation call to finalize the booking and make sure we have everything correct.\n\nShould we call you now or in a few minutes?",
    label: "Flow A — SMS 5: Confirmation",
    description: "Sent after the lead provides their address. Use {slot} and {address}.",
    fieldType: "textarea",
  },
  {
    key: "flowA_sms6",
    value: "Perfect! Expect a call from us shortly. We look forward to serving you! 🏠✨",
    label: "Flow A — SMS 6: Call Confirmed (Now)",
    description: "Sent when the lead says to call now.",
    fieldType: "textarea",
  },
  {
    key: "flowA_sms6_later",
    value: "No problem! We'll give you a call in a few minutes. Talk soon! 🏠✨",
    label: "Flow A — SMS 6: Call Confirmed (Few Minutes)",
    description: "Sent when the lead says to call in a few minutes.",
    fieldType: "textarea",
  },
  // ── Call Notification Settings ──────────────────────────────────────────────
  {
    key: "callAlertEnabled",
    value: "true",
    label: "Enable VAPI Call Notification",
    description: "When enabled, the system places an automated call to the alert phone number whenever a new lead arrives (7am–7pm ET only).",
    fieldType: "toggle",
  },
  {
    key: "callAlertPhone",
    value: "+13029816191",
    label: "Call Alert Phone Number",
    description: "The phone number to call when a new lead arrives. Must be in E.164 format, e.g. +12025551234.",
    fieldType: "text",
  },
  // ── Email Lead (Mailgun inbound) SMS Templates ────────────────────────────
  {
    key: "emailFlowA_sms1",
    value: "Hi {firstName}! 👋 Madison here from Maids in Black. I saw your request for {frequency} {serviceType} — your quote for a {bedrooms} bed / {bathrooms} bath home is ${price}. Our fully insured team handles everything. 🏠",
    label: "Email Lead — SMS 1: Opening Message (Madison)",
    description: "Sent immediately when an email lead arrives via Mailgun. Use {firstName}, {frequency}, {serviceType}, {bedrooms}, {bathrooms}, {price}.",
    fieldType: "textarea",
  },
  // ── Cleaner Pay Rules ────────────────────────────────────────────────────
  {
    key: "pay_fiveStarBonus",
    value: "10",
    label: "5-Star Rating Bonus",
    description: "Bonus added to cleaner pay when a customer leaves a 5-star rating.",
    fieldType: "number",
  },
  {
    key: "pay_lowRatingDeduction",
    value: "20",
    label: "Low Rating Deduction (≤3 stars)",
    description: "Amount deducted from cleaner pay when a customer leaves 3 stars or fewer, or reports a complaint.",
    fieldType: "number",
  },
  {
    key: "pay_photoBonus",
    value: "5",
    label: "Completion Photo Bonus",
    description: "Bonus added to cleaner pay when they upload a completion photo after the job.",
    fieldType: "number",
  },
  {
    key: "pay_noPhotoPenalty",
    value: "10",
    label: "No Photo Penalty",
    description: "Amount deducted from cleaner pay when no completion photo is submitted.",
    fieldType: "number",
  },
  {
    key: "pay_streakBonus",
    value: "50",
    label: "Streak Bonus Amount",
    description: "Bonus paid to a cleaner when they complete a full streak of consecutive clean jobs with no issues.",
    fieldType: "number",
  },
  {
    key: "pay_streakTarget",
    value: "10",
    label: "Streak Target (jobs)",
    description: "Number of consecutive clean jobs required to earn the streak bonus. Streak resets on any complaint or low rating.",
    fieldType: "number",
  },
  {
    key: "pay_recleanPenalty",
    value: "30",
    label: "Reclean / Poor Service Penalty",
    description: "Amount deducted from cleaner pay when a job requires a reclean due to poor service.",
    fieldType: "number",
  },
  {
    key: "silenced_services",
    value: "Window Cleaning",
    label: "Silenced Services",
    description: "Comma-separated list of service types to completely suppress — no leads saved, no SMS sent, no alerts fired. Leave blank to allow all services.",
    fieldType: "textarea",
  },
  // Autonomous booking actions (owner-approved 2026-11-29). ON from the start (owner, 2026-12-01: Instinct does what the
  // customer asks); a switch already saved keeps its saved value. Team changes stay staff-approved.
  {
    key: "autoBookingActions",
    value: "true",
    label: "AI booking actions (master switch)",
    description: "When on, LeadFlow AI completes the booking changes switched on below by itself: it makes the change, checks it, texts the team where needed, confirms with the customer and closes the task. Only what can't be done (no matching LeadFlow appointment, or a step that failed) stays open for staff. Team changes stay with staff.",
    fieldType: "toggle",
  },
  {
    key: "autoBookingReschedule",
    value: "true",
    label: "AI: reschedule appointments",
    description: "When the customer asks for a new date (no time given: the current time is kept). Arrival windows are kept. Possible fees, short gaps and known schedule conflicts are noted for staff; nothing is charged.",
    fieldType: "toggle",
  },
  {
    key: "autoBookingRescheduleSeries",
    value: "true",
    label: "AI: automatically reschedule recurring schedules",
    description: "Only when the customer clearly asks to change their regular schedule (for example: from now on) or confirms it when asked. Moves that appointment and every later one to the new day and time; frequency, prices, team and instructions stay the same, and past appointments never change. Separate from rescheduling one appointment.",
    fieldType: "toggle",
  },
  {
    key: "autoBookingCancel",
    value: "true",
    label: "AI: cancel one-time bookings",
    description: "Cancels the customer's one-time LeadFlow booking. A pre-authorized card, a payment or a Cash App payment is left exactly as it is and noted for staff; nothing is charged, refunded or released.",
    fieldType: "toggle",
  },
  {
    key: "autoBookingSkip",
    value: "true",
    label: "AI: skip recurring appointments",
    description: "Skips one appointment; the regular schedule continues. Money on the booking and possible fees are noted for staff; nothing is charged.",
    fieldType: "toggle",
  },
  {
    key: "autoBookingInstructions",
    value: "true",
    label: "AI: update cleaning instructions",
    description: "Saves the customer's instructions and texts the assigned team in its language. Extras the customer adds or removes change that cleaning's price from the price list (nothing is charged).",
    fieldType: "toggle",
  },
  // Book again by text (owner-approved 2026-12-01): ON from the start, at the owner's request.
  {
    key: "autoBookingBookAgain",
    value: "true",
    label: "AI: book again by text",
    description: "When a returning customer texts to book again and gives a date, LeadFlow books the same cleaning as their last LeadFlow booking as a one-time cleaning: same details, the price of their last cleaning, their saved card attached (nothing charged), the same team when it is free that day (otherwise Unassigned). They get the usual booking confirmation text. Changes, a regular schedule or no earlier LeadFlow booking stay with staff.",
    fieldType: "toggle",
  },
  // Instinct books new cleanings by text (owner-approved 2026-12-03): ON unless staff turn it off.
  {
    key: "instinctBooksNewCustomers",
    value: "true",
    label: "AI: book new cleanings by text",
    description: "When a customer asking for a new cleaning (a new customer, or a returning one who wants something different from last time) has given Instinct every detail by text, LeadFlow books it straight away (on the schedule as Unassigned) and Instinct texts the booking confirmation with a link to add their card, Apple Pay or Google Pay (nothing charged). The office gets the usual new-booking alerts. Off: Instinct sends the booking link instead, as before.",
    fieldType: "toggle",
  },
  // AI phone calls make booking changes (owner-approved 2026-12-03): ON unless staff turn it off.
  {
    key: "instinctCallBookingChanges",
    value: "true",
    label: "AI: make booking changes from phone calls",
    description: "After an AI phone call (Madison) where the caller asked to move, cancel or skip a cleaning, or to add instructions or extras, LeadFlow makes the change the same way as for a text (with the AI booking action switches above) and texts the caller the confirmation. Off: the call's request stays a task for staff, as before.",
    fieldType: "toggle",
  },
  // The new salesperson for new customers by text (owner-approved 2026-12-15): OFF until the owner turns it on.
  {
    key: "instinctSalesAgentNewCustomers",
    value: "false",
    label: "AI: new salesperson for new customers",
    description: "On: texts from new customers (no LeadFlow or Launch27 booking, no customer account, not a team member) are answered by the new AI salesperson: prices, questions, booking and the payment link. Everyone else, and anyone the AI is paused for, stays with the existing AI. Off: the existing AI answers everyone, as before.",
    fieldType: "toggle",
  },
  // Maya in Command Chat (owner-approved 2026-12-19), and each board's AI teammates on their board (2026-12-19): ON unless
  // staff turn it off.
  {
    key: "mayaCommandChat",
    value: "true",
    label: "AI: Maya and the board teammates answer in chat",
    description: "On: when anyone tags @Maya in Command Chat, or one of a board's AI teammates on that board (or replies to them), they answer and do what was asked: look things up, text customers, change or book cleanings, send payment links, start Get ETA, handle tasks and add notes. They never charge cards or give refunds. Off: tagging them does nothing.",
    fieldType: "toggle",
  },
  // Rolling native recurring visits (owner-approved 2026-11-30): off until the owner turns it on.
  {
    key: "nativeRecurrenceHorizon",
    value: "false",
    label: "Recurring visits: keep 90 days scheduled",
    description: "When on, every night LeadFlow adds the next visits of each active recurring LeadFlow booking, up to 90 days ahead. It never brings back a skipped, cancelled or moved visit and never changes completed visits, prices or payments. Nothing is sent.",
    fieldType: "toggle",
  },
  {
    key: "nativeRecurrenceHorizonLastRun",
    value: "",
    label: "Recurring visits: last run",
    description: "Written by LeadFlow after each run.",
    fieldType: "text",
  },
  // Cleaning reminder emails (owner-approved 2026-12-26): off until the owner turns it on.
  {
    key: REMINDER_EMAILS_SETTING,
    value: "false",
    label: "Reminder emails: 3 days and 1 day before each cleaning",
    description: "When on, every morning at 9 AM LeadFlow emails each customer whose cleaning is 3 days away or tomorrow, with buttons to reschedule, skip or cancel, and add it to their calendar in My Home. Each cleaning gets each email once.",
    fieldType: "toggle",
  },
  {
    key: REMINDER_EMAILS_LAST_RUN_SETTING,
    value: "",
    label: "Reminder emails: last run",
    description: "Written by LeadFlow after each run.",
    fieldType: "text",
  },
  BOOKING_WIDGET_DRAFT_SETTING,
] as const;

async function seedDefaultSettings() {
  const db = await getDb();
  if (!db) return;
  for (const setting of DEFAULT_SETTINGS) {
    // Insert only if the key doesn't already exist
    await db
      .insert(appSettings)
      .ignore()
      .values(setting);
  }
}

/**
 * Get a single setting value from the DB, with a fallback default.
 * Used server-side by the conversation engine to read editable SMS templates.
 */
export async function getSetting(key: string, fallback = ""): Promise<string> {
  try {
    const db = await getDb();
    if (!db) return fallback;
    const rows = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, key))
      .limit(1);
    return rows[0]?.value ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Fetch an SMS flow template from appSettings and substitute placeholder variables.
 * e.g. getFlowTemplate("flowB_sms1", "{firstName}", { "{firstName}": "Sarah" })
 */
export async function getFlowTemplate(
  key: string,
  fallback: string,
  vars?: Record<string, string>
): Promise<string> {
  let body = await getSetting(key, fallback);
  if (vars) {
    for (const [placeholder, value] of Object.entries(vars)) {
      body = body.replaceAll(placeholder, value);
    }
  }
  return body;
}

/**
 * Pay rules shape returned by getPayRules().
 */
export type PayRules = {
  fiveStarBonus: number;
  lowRatingDeduction: number;
  photoBonus: number;
  noPhotoPenalty: number;
  streakBonus: number;
  streakTarget: number;
  recleanPenalty: number;
  googleReviewUrl: string;
  googleReviewBonus: number;
};

/** Default pay rules (used as fallback if DB is unavailable) */
export const DEFAULT_PAY_RULES: PayRules = {
  fiveStarBonus: 10,
  lowRatingDeduction: 20,
  photoBonus: 5,
  noPhotoPenalty: 10,
  streakBonus: 50,
  streakTarget: 10,
  recleanPenalty: 30,
  googleReviewUrl: "https://share.google/Tm468dywmXkUnBQBL",
  googleReviewBonus: 50,
};

/**
 * Read all 7 pay rules from app_settings, falling back to defaults.
 * Used server-side by calculatePayAdjustments and setRecleanPenalty.
 */
export async function getPayRules(): Promise<PayRules> {
  const keys = [
    "pay_fiveStarBonus",
    "pay_lowRatingDeduction",
    "pay_photoBonus",
    "pay_noPhotoPenalty",
    "pay_streakBonus",
    "pay_streakTarget",
    "pay_recleanPenalty",
  ];
  const [results, reviewUrl, reviewBonus] = await Promise.all([
    Promise.all(keys.map(k => getSetting(k, ""))),
    getSetting("googleReviewUrl", DEFAULT_PAY_RULES.googleReviewUrl),
    getSetting("pay_googleReviewBonus", ""),
  ]);
  const parse = (val: string, fallback: number) => {
    const n = parseFloat(val);
    return isNaN(n) || n < 0 ? fallback : n;
  };
  return {
    fiveStarBonus:       parse(results[0], DEFAULT_PAY_RULES.fiveStarBonus),
    lowRatingDeduction:  parse(results[1], DEFAULT_PAY_RULES.lowRatingDeduction),
    photoBonus:          parse(results[2], DEFAULT_PAY_RULES.photoBonus),
    noPhotoPenalty:      parse(results[3], DEFAULT_PAY_RULES.noPhotoPenalty),
    streakBonus:         parse(results[4], DEFAULT_PAY_RULES.streakBonus),
    streakTarget:        Math.max(1, Math.round(parse(results[5], DEFAULT_PAY_RULES.streakTarget))),
    recleanPenalty:      parse(results[6], DEFAULT_PAY_RULES.recleanPenalty),
    googleReviewUrl:     reviewUrl || DEFAULT_PAY_RULES.googleReviewUrl,
    googleReviewBonus:   parse(reviewBonus, DEFAULT_PAY_RULES.googleReviewBonus),
  };
}

export const settingsRouter = router({
  /** Autonomous booking actions (owner-approved 2026-11-29): the master switch and one per action, stored in the same
   * settings rows (all off by default). Admin staff (agent login), like the other admin-only settings. */
  autopilotSwitches: adminAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    const rows = await db.select().from(appSettings).where(inArray(appSettings.key, [...AUTOPILOT_SWITCH_KEYS]));
    return { switches: AUTOPILOT_SWITCH_KEYS.map(key => {
      const row = rows.find(candidate => candidate.key === key);
      return { key, label: row?.label ?? key, description: row?.description ?? null, enabled: row?.value === "true" };
    }) };
  }),
  setAutopilotSwitch: adminAgentProcedure
    .input(z.object({ key: z.enum(AUTOPILOT_SWITCH_KEYS), enabled: z.boolean() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await seedDefaultSettings();
      await db.update(appSettings).set({ value: input.enabled ? "true" : "false" }).where(eq(appSettings.key, input.key));
      return { key: input.key, enabled: input.enabled };
    }),

  /** The new salesperson's switch (owner-approved 2026-12-15; off by default). Admin staff only, like the other AI switches. */
  salesAgentSwitch: adminAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    const rows = await db.select().from(appSettings).where(inArray(appSettings.key, ["instinctSalesAgentNewCustomers", "instinctSalesAgentTestPhones", "instinctSalesAgentModel"]));
    // Test phones only (owner-approved 2026-12-15): while any are listed, the salesperson answers only these numbers.
    const testPhones = rows.find(row => row.key === "instinctSalesAgentTestPhones")?.value ?? "";
    // Model (owner-approved 2026-12-25): Sonnet 5.6 unless set to Opus 5.6.
    const model: "sonnet" | "opus" = rows.find(row => row.key === "instinctSalesAgentModel")?.value?.trim() === "opus" ? "opus" : "sonnet";
    return { enabled: rows.find(row => row.key === "instinctSalesAgentNewCustomers")?.value === "true", testPhones, model };
  }),
  setSalesAgentModel: adminAgentProcedure.input(z.object({ model: z.enum(["sonnet", "opus"]) })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await db.insert(appSettings).values({ key: "instinctSalesAgentModel", value: input.model, label: "AI salesperson: model",
      description: "Which AI model writes the AI salesperson's replies: sonnet (Sonnet 5.6, the usual) or opus (Opus 5.6, costs 2x). Settings → AI salesperson.", fieldType: "text" })
      .onDuplicateKeyUpdate({ set: { value: input.model } });
    return { model: input.model };
  }),
  setSalesAgentTestPhones: adminAgentProcedure.input(z.object({ testPhones: z.string().max(400) })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    // Same reading as the AI salesperson's own (a test checks they match) and the lead texts'.
    const { parseTestPhones } = await import("./leads/leadFollowUpTexts");
    const value = parseTestPhones(input.testPhones).map(digits => `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`).join(", ");
    await db.insert(appSettings).values({ key: "instinctSalesAgentTestPhones", value, label: "AI salesperson: test numbers",
      description: "While any numbers are listed, the AI salesperson answers only these numbers (Settings → AI salesperson).", fieldType: "text" })
      .onDuplicateKeyUpdate({ set: { value } });
    return { testPhones: value };
  }),
  setSalesAgentSwitch: adminAgentProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    await db.update(appSettings).set({ value: input.enabled ? "true" : "false" }).where(eq(appSettings.key, "instinctSalesAgentNewCustomers"));
    return { enabled: input.enabled };
  }),

  /** AI models (AI cost Phase 3, owner-approved 2026-12-31): which model does each AI job, saved in one settings row and
   * used from the next AI call (no redeploy). Admin staff only, like the other AI switches. */
  aiModels: adminAgentProcedure.query(async () => {
    const { AI_MODEL_SETTING } = await import("./aiModels");
    const { readAiModelChoices } = await import("../shared/aiModels");
    return { choices: readAiModelChoices(await getSetting(AI_MODEL_SETTING, "")) };
  }),
  setAiModel: adminAgentProcedure.input(z.object({ key: z.string().max(60), choice: z.enum(["sonnet", "haiku", "opus", "haiku_check", "haiku_works"]) })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { AI_MODEL_SETTING, clearAiModelCache } = await import("./aiModels");
    const { aiFunction, isAiFunctionKey, readAiModelChoices } = await import("../shared/aiModels");
    if (!isAiFunctionKey(input.key) || !(aiFunction(input.key).choices as readonly string[]).includes(input.choice)) throw new Error("That model isn't one of this job's choices.");
    const choices = { ...readAiModelChoices(await getSetting(AI_MODEL_SETTING, "")), [input.key]: input.choice };
    const value = JSON.stringify(choices);
    await db.insert(appSettings).values({ key: AI_MODEL_SETTING, value, label: "AI models",
      description: "Which AI model does each AI job (Settings → AI models). Anything not listed uses its default.", fieldType: "text" })
      .onDuplicateKeyUpdate({ set: { value } });
    clearAiModelCache();
    return { choices };
  }),

  /** Maya in Command Chat (owner-approved 2026-12-19): one on/off switch, on by default. Admin staff only, like the other AI switches. */
  mayaSwitch: adminAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    const rows = await db.select().from(appSettings).where(eq(appSettings.key, "mayaCommandChat")).limit(1);
    return { enabled: (rows[0]?.value ?? "true") !== "false" };
  }),
  setMayaSwitch: adminAgentProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    await db.update(appSettings).set({ value: input.enabled ? "true" : "false" }).where(eq(appSettings.key, "mayaCommandChat"));
    return { enabled: input.enabled };
  }),

  /** Live board updates (owner-approved 2027-01-02, ./liveBoardUpdates): on unless turned off. Admin staff only. */
  liveBoardUpdates: adminAgentProcedure.query(async () => {
    const { liveBoardUpdatesOn } = await import("./liveBoardUpdates");
    return { enabled: await liveBoardUpdatesOn() };
  }),
  setLiveBoardUpdates: adminAgentProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ input }) => {
    const { saveLiveBoardUpdates } = await import("./liveBoardUpdates");
    await saveLiveBoardUpdates(input.enabled);
    return { enabled: input.enabled };
  }),

  /** Felix on his own (owner, 2026-12-30, ./maya/felixPause): off from this release on. Off: LeadFlow never starts Felix by itself
   * (new cards, looks again, timers, hand-offs, the 7:00 AM check); a person tagging or replying to him still gets him. Admin only. */
  felixOnOwn: adminAgentProcedure.query(async () => {
    const { felixSwitch } = await import("./maya/felixPause");
    return { enabled: (await felixSwitch()).on };
  }),
  setFelixOnOwn: adminAgentProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { FELIX_ON_OWN_SETTING, felixSwitchValue } = await import("./maya/felixPause");
    const value = felixSwitchValue(input.enabled, Date.now());
    await db.insert(appSettings).values({ key: FELIX_ON_OWN_SETTING, value, label: "Felix works on his own",
      description: "Off: Felix answers only when a person tags or replies to him; LeadFlow doesn't start him on cards, timers, hand-offs or the morning check. On: as before. Settings → Felix on his own.", fieldType: "text" })
      .onDuplicateKeyUpdate({ set: { value } });
    return { enabled: input.enabled };
  }),

  /** Rolling native recurring visits (owner-approved 2026-11-30): the switch (off by default), the last run, and "Run now"
   * (same work as the nightly run; refused while switched off). Admin staff only. */
  nativeRecurrence: adminAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    const rows = await db.select().from(appSettings).where(inArray(appSettings.key, [NATIVE_RECURRENCE_SETTING, NATIVE_RECURRENCE_LAST_RUN_SETTING]));
    const lastRaw = rows.find(row => row.key === NATIVE_RECURRENCE_LAST_RUN_SETTING)?.value ?? "";
    let lastRun: unknown = null;
    try { lastRun = lastRaw ? JSON.parse(lastRaw) : null; } catch { lastRun = null; }
    return { enabled: rows.find(row => row.key === NATIVE_RECURRENCE_SETTING)?.value === "true", lastRun };
  }),
  /** Cleaning reminder emails (owner-approved 2026-12-26): the switch (off by default) and the last run. Admin staff only. */
  reminderEmails: adminAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    const rows = await db.select().from(appSettings).where(inArray(appSettings.key, [REMINDER_EMAILS_SETTING, REMINDER_EMAILS_LAST_RUN_SETTING]));
    const lastRaw = rows.find(row => row.key === REMINDER_EMAILS_LAST_RUN_SETTING)?.value ?? "";
    let lastRun: unknown = null;
    try { lastRun = lastRaw ? JSON.parse(lastRaw) : null; } catch { lastRun = null; }
    return { enabled: rows.find(row => row.key === REMINDER_EMAILS_SETTING)?.value === "true", lastRun };
  }),
  setReminderEmails: adminAgentProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    await db.update(appSettings).set({ value: input.enabled ? "true" : "false" }).where(eq(appSettings.key, REMINDER_EMAILS_SETTING));
    return { enabled: input.enabled };
  }),
  /** "Send me a test email" (owner-approved 2026-12-26): the real reminder email to one address, now, switch on or off. */
  sendTestReminderEmail: adminAgentProcedure.input(z.object({ to: z.string().max(320), kind: z.enum(["3day", "1day"]) })).mutation(async ({ input }) => {
    const { sendTestReminderEmail } = await import("./customerReminderEmails");
    const { liveReminderDeps } = await import("./customerReminderEmailsLive");
    try {
      return await sendTestReminderEmail(liveReminderDeps(), input);
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: `Test email not sent: ${String((error as Error)?.message ?? error).slice(0, 200)}` });
    }
  }),
  setNativeRecurrence: adminAgentProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    await db.update(appSettings).set({ value: input.enabled ? "true" : "false" }).where(eq(appSettings.key, NATIVE_RECURRENCE_SETTING));
    return { enabled: input.enabled };
  }),
  runNativeRecurrenceNow: adminAgentProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    const summary = await runNativeRecurrenceIfEnabled(db, `run now by ${ctx.agent?.agentName ?? "admin"}`);
    if (!summary) throw new Error("Recurring visits are switched off. Turn them on first.");
    return summary;
  }),
  /** One-time catch-up (owner-approved 2026-12-01): booked LeadFlow bookings with no appointment yet (read-only list), and
   * putting the ones the owner confirms on the schedule. Admin staff only. Nothing is sent. */
  unscheduledBookings: adminAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { lastUnscheduledPlacement, listUnscheduledBookings } = await import("./unscheduledBookingsService");
    return { bookings: await listUnscheduledBookings(db), lastRun: await lastUnscheduledPlacement(db) };
  }),
  placeUnscheduledBookings: adminAgentProcedure.input(z.object({ bookingIds: z.array(z.number().int().positive()).min(1).max(500) })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const { placeUnscheduledBookings } = await import("./unscheduledBookingsService");
    return placeUnscheduledBookings(db, input.bookingIds, ctx.agent?.agentName ?? "admin");
  }),

  /**
   * Book with AI draft access uses the same admin-agent session as the page guard.
   * It is intentionally isolated from the legacy settings procedures below.
   */
  getBookingWidgetDraft: adminAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    const rows = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, BOOKING_WIDGET_DRAFT_SETTING.key))
      .limit(1);
    return rows[0] ?? null;
  }),

  updateBookingWidgetDraft: adminAgentProcedure
    .input(z.object({ value: z.string().min(2).max(60_000) }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await seedDefaultSettings();
      await db
        .update(appSettings)
        .set({ value: input.value })
        .where(eq(appSettings.key, BOOKING_WIDGET_DRAFT_SETTING.key));
      return { success: true };
    }),

  /**
   * Get all settings. Seeds defaults on first access.
   */
  getAll: protectedProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    await seedDefaultSettings();
    const rows = await db.select().from(appSettings).orderBy(appSettings.id);
    return rows;
  }),

  /**
   * Get a single setting by key.
   */
  get: protectedProcedure
    .input(z.object({ key: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await seedDefaultSettings();
      const rows = await db
        .select()
        .from(appSettings)
        .where(eq(appSettings.key, input.key))
        .limit(1);
      return rows[0] ?? null;
    }),

  /**
   * Update a single setting value.
   */
  update: protectedProcedure
    .input(z.object({ key: z.string(), value: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await db
        .update(appSettings)
        .set({ value: input.value })
        .where(eq(appSettings.key, input.key));
      return { success: true };
    }),

  /**
   * Get the current pay rules (7 keys) as a typed object.
   * Used by the Pay Rules settings tab and the Cleaner Portal.
   */
  getPayRules: protectedProcedure.query(async () => {
    await seedDefaultSettings();
    return getPayRules();
  }),

  /**
   * Update multiple pay rule keys at once.
   */
  updatePayRules: protectedProcedure
    .input(
      z.object({
        fiveStarBonus:      z.number().min(0),
        lowRatingDeduction: z.number().min(0),
        photoBonus:         z.number().min(0),
        noPhotoPenalty:     z.number().min(0),
        streakBonus:        z.number().min(0),
        streakTarget:       z.number().int().min(1),
        recleanPenalty:     z.number().min(0),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await seedDefaultSettings();
      const pairs: [string, number][] = [
        ["pay_fiveStarBonus",      input.fiveStarBonus],
        ["pay_lowRatingDeduction", input.lowRatingDeduction],
        ["pay_photoBonus",         input.photoBonus],
        ["pay_noPhotoPenalty",     input.noPhotoPenalty],
        ["pay_streakBonus",        input.streakBonus],
        ["pay_streakTarget",       input.streakTarget],
        ["pay_recleanPenalty",     input.recleanPenalty],
      ];
      await Promise.all(
        pairs.map(([key, val]) =>
          db.update(appSettings).set({ value: String(val) }).where(eq(appSettings.key, key))
        )
      );
      return { success: true };
    }),

  /**
   * List all custom pay rules.
   */
  listCustomPayRules: protectedProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const rows = await db.select().from(customPayRules).orderBy(customPayRules.createdAt);
    return rows;
  }),

  /**
   * Create a new custom pay rule.
   */
  createCustomPayRule: protectedProcedure
    .input(
      z.object({
        label:       z.string().min(1).max(128),
        type:        z.enum(["bonus", "deduction"]),
        amount:      z.number().min(0.01),
        description: z.string().max(256).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await db.insert(customPayRules).values({
        label:       input.label,
        type:        input.type,
        amount:      String(input.amount),
        description: input.description ?? null,
        isActive:    1,
      });
      return { success: true };
    }),

  /**
   * Update an existing custom pay rule.
   */
  updateCustomPayRule: protectedProcedure
    .input(
      z.object({
        id:          z.number().int(),
        label:       z.string().min(1).max(128).optional(),
        type:        z.enum(["bonus", "deduction"]).optional(),
        amount:      z.number().min(0.01).optional(),
        description: z.string().max(256).nullable().optional(),
        isActive:    z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const { id, ...rest } = input;
      const patch: Record<string, unknown> = {};
      if (rest.label       !== undefined) patch.label       = rest.label;
      if (rest.type        !== undefined) patch.type        = rest.type;
      if (rest.amount      !== undefined) patch.amount      = String(rest.amount);
      if (rest.description !== undefined) patch.description = rest.description;
      if (rest.isActive    !== undefined) patch.isActive    = rest.isActive ? 1 : 0;
      if (Object.keys(patch).length === 0) return { success: true };
      await db.update(customPayRules).set(patch).where(eq(customPayRules.id, id));
      return { success: true };
    }),

  /**
   * Delete a custom pay rule permanently.
   */
  deleteCustomPayRule: protectedProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await db.delete(customPayRules).where(eq(customPayRules.id, input.id));
      return { success: true };
    }),
});
