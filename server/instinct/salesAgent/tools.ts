/**
 * Tool-based sales agent (Phase 2 proof of concept, owner-approved 2026-12-14): its READ-ONLY tools.
 *
 * Each tool is a thin wrapper around a function LeadFlow already runs; no business logic is rewritten here:
 *  - get_price / get_price_list: the authoritative pricing engine (shared/publicBookingPricing.ts via
 *    previewCallBookingQuote, the same engine customer booking links use). Claude never sets a price.
 *  - get_lead_request: the Thumbtack request saved when the lead came in (readThumbtackRequest).
 *  - get_customer_history: the customer card and upcoming LeadFlow appointments (readCustomerCard, upcomingVisits).
 *  - get_calendar: the next 14 days in New York time (upcomingCallDays) and our arrival windows. Dates only, never availability.
 *  - get_company_info: the business knowledge base (MAIDS_IN_BLACK_KNOWLEDGE_BASE).
 *  - prepare_booking: checks a booking the customer agreed to and RECORDS it as a proposal. It writes nothing: in this
 *    trial no booking, link, payment or task is created (booking execution comes later, through the existing safeguards).
 *    An identical request already recorded in this conversation is refused here, in code (context.actions), whatever
 *    the AI decides (owner, 2026-12-14: duplicate business actions are prevented independently of the AI's judgment).
 *
 * Owner decisions 2026-12-14: price only the area being cleaned; inside appliances and the other extras are paid extras
 * exactly as the pricing engine prices them; two-hour arrival windows plus the exact 8:30 AM start; every 3 / 4 weeks
 * only when the customer asks (priced as staff-made schedules are: at the monthly rate, bookingsRouter.ts).
 *
 * IDENTITY: no tool takes a phone number, session or customer id from Claude. They come from the conversation itself
 * (SalesAgentContext), so the agent can only ever read the records of the person it is texting.
 */
import {
  PUBLIC_BOOKING_BATHROOM_UNIT_PRICE,
  PUBLIC_BOOKING_BEDROOM_BASE_PRICES,
  PUBLIC_BOOKING_CONDITION_ADJUSTMENT_PER_LEVEL,
  PUBLIC_BOOKING_HOURLY_RATE,
  PUBLIC_BOOKING_PRICED_EXTRAS,
  createPublicBookingPriceSnapshot,
} from "../../../shared/publicBookingPricing";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../../knowledgeBase";
import { previewCallBookingQuote, upcomingCallDays } from "../callBookingQuote";
import { bookingKey, optionLabel, quoteOption } from "./memory";

export type SalesAgentToolName = "get_price" | "get_price_list" | "get_lead_request" | "get_customer_history" | "get_calendar"
  | "get_company_info" | "prepare_booking";

/** Read-only lookups, bound to the conversation's own customer. Injected so tests run offline with invented data. */
export interface SalesAgentReaders {
  leadRequest(): Promise<string | null>;
  customerCard(): Promise<Record<string, unknown> | null>;
  upcomingVisits(): Promise<Array<Record<string, unknown>>>;
}
/** Business actions already recorded in this conversation (from the agent's memory), so a duplicate is refused in code. */
export interface SalesAgentActions { recorded(kind: "booking_request", key: string): { text: number } | null }
export interface SalesAgentContext { nowMs: number; readers: SalesAgentReaders; actions?: SalesAgentActions }

/** Everything a tool returned that the after-reply check may compare with the reply (verified amounts, in cents). */
export interface SalesAgentToolResult {
  output: Record<string, unknown>; amountsCents: number[]; proposal?: Record<string, unknown>;
  /** A verified price and the input it was for (kept in the agent's memory). */
  quote?: { input: Record<string, unknown>; firstCleaningCents: number };
  /** A business action this call took or refused (kept in the agent's memory). */
  action?: { kind: "booking_request"; key: string; status: "recorded" | "duplicate_prevented"; summary: string; duplicateOfText: number | null };
}

const SERVICES = ["standard", "deep", "moveout"] as const;
const FREQUENCIES = ["one-time", "weekly", "biweekly", "monthly", "every-3-weeks", "every-4-weeks"] as const;
/** Every 3 / 4 weeks are not public options; when a customer asks, they are priced like staff-made schedules: at the
 * monthly rate (server/bookingsRouter.ts prices triweekly and fourweekly as "monthly"). */
const ENGINE_FREQUENCY: Record<(typeof FREQUENCIES)[number], "one-time" | "weekly" | "biweekly" | "monthly"> = {
  "one-time": "one-time", weekly: "weekly", biweekly: "biweekly", monthly: "monthly", "every-3-weeks": "monthly", "every-4-weeks": "monthly" };
const HOME_TYPES = ["House", "Apartment", "Townhome", "Condo"] as const;
const EXTRA_IDS = Object.keys(PUBLIC_BOOKING_PRICED_EXTRAS);
const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

const extrasSchema = {
  type: "array", maxItems: 9,
  items: { type: "object", additionalProperties: false, required: ["id", "quantity"], properties: {
    id: { type: "string", enum: EXTRA_IDS }, quantity: { type: "integer", minimum: 1, maximum: 50 } } },
};
const homeProperties = {
  service: { type: "string", enum: SERVICES, description: "standard, deep, or moveout (move-in/move-out)." },
  bedrooms: { type: "integer", minimum: 0, maximum: 7, description: "Bedrooms in the area being cleaned (only part of the home: just that part). 0 = studio / open area." },
  bathrooms: { type: "integer", minimum: 1, maximum: 7, description: "Full bathrooms in the area being cleaned. A half bath does not add one (1.5 baths = 1)." },
  frequency: { type: "string", enum: FREQUENCIES, description: "How often. Use one-time when they haven't decided: the first cleaning costs the same either way, and the result lists the weekly, every-two-weeks and monthly prices. every-3-weeks / every-4-weeks only when the customer asks for it." },
  extras: { ...extrasSchema, description: "Paid extras the customer wants, with quantities. Omit or [] for none." },
  condition: { type: "integer", minimum: 1, maximum: 10, description: "1 = already clean, 5 = normal, 10 = heavy buildup. Omit when unknown: the price is then for normal condition." },
  home_type: { type: "string", enum: HOME_TYPES, description: "Only if the customer said it. Omit otherwise (does not change the price)." },
  hourly: { type: "object", additionalProperties: false, required: ["cleaners", "hours"], description: "Only when the customer explicitly asks for hourly service.",
    properties: { cleaners: { type: "integer", minimum: 1, maximum: 4 }, hours: { type: "integer", minimum: 1, maximum: 8 } } },
};

/** The tool list sent to Claude (Messages API format). */
export const SALES_AGENT_TOOLS = [
  { name: "get_price", description: "Exact price from Maids in Black's pricing engine for one cleaning option. Call it (several times in parallel to compare services or frequencies) whenever you state, compare or change a price. Returns the first-cleaning total, the price of each regular cleaning after the first for every frequency, and each extra's price.",
    input_schema: { type: "object", additionalProperties: false, required: ["service", "bedrooms", "bathrooms"], properties: homeProperties } },
  { name: "get_price_list", description: "Our price list: base prices by home size, bathroom price, deep/move-out premium, every paid extra with its unit price, regular-cleaning discounts and how condition affects the price. Use it to explain pricing or offer extras; use get_price for an actual quote.",
    input_schema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "get_lead_request", description: "The customer's original request (for example from Thumbtack): what they asked for, their answers and address, exactly as they sent it. Read it before asking anything it may already answer.",
    input_schema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "get_customer_history", description: "This customer's history with us, if any: past and active bookings (service, size, price, how often, last cleaning) and upcoming appointments.",
    input_schema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "get_calendar", description: "Today's date and the next 14 days (New York time) with weekday names, and our arrival options (two-hour windows, or an exact 8:30 AM start). Dates only: it does not show availability, so never say a time is open or free.",
    input_schema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "get_company_info", description: "Facts about Maids in Black: what each service includes, service area, supplies, guarantee, insurance, payment, cancellation policy, FAQs. Check it before answering a question about the company.",
    input_schema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "prepare_booking", description: "Use ONLY after the customer clearly said they want to book a specific option. Checks the booking details and records the booking request for our team. It does not book, charge or send anything itself. An identical request already recorded is refused (not recorded twice).",
    input_schema: { type: "object", additionalProperties: false, required: ["service", "bedrooms", "bathrooms", "frequency", "customer_agreement"], properties: {
      ...homeProperties,
      date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Requested date YYYY-MM-DD (from get_calendar), if given." },
      time: { type: "string", pattern: "^\\d{2}:\\d{2}$", description: "Requested time HH:mm (24h), if given." },
      address: { type: "string", maxLength: 300 },
      name: { type: "string", maxLength: 120 },
      notes: { type: "string", maxLength: 1000, description: "Scope, focus areas, access, pets, layout (e.g. '1 full + 1 half bath')." },
      customer_agreement: { type: "string", maxLength: 500, description: "The customer's own words agreeing to book, copied exactly." },
    } } },
] as const;

type HomeInput = { service?: unknown; bedrooms?: unknown; bathrooms?: unknown; frequency?: unknown; extras?: unknown; condition?: unknown; home_type?: unknown; hourly?: unknown };

/** The engine's own input, with LeadFlow's existing SMS defaults: home pricing, House when the type is unknown (never
 * changes the price), normal condition (5) when unknown, structural maid/hour counts ignored by home pricing. */
function pricingInput(raw: HomeInput, frequency: "one-time" | "weekly" | "biweekly" | "monthly") {
  const hourly = raw.hourly && typeof raw.hourly === "object" ? raw.hourly as { cleaners?: unknown; hours?: unknown } : null;
  return {
    pricingMode: hourly ? "hourly" : "home",
    serviceId: raw.service,
    bedrooms: raw.bedrooms,
    bathrooms: raw.bathrooms,
    homeType: raw.home_type ?? "House",
    condition: raw.condition ?? 5,
    maidCount: hourly ? hourly.cleaners : 1,
    hourCount: hourly ? hourly.hours : 1,
    extras: Array.isArray(raw.extras) ? raw.extras : [],
    recurrence: frequency,
  };
}

function priceOption(raw: HomeInput): SalesAgentToolResult {
  const frequency = (FREQUENCIES as readonly string[]).includes(String(raw.frequency)) ? raw.frequency as (typeof FREQUENCIES)[number] : "one-time";
  const preview = previewCallBookingQuote({ pricing: pricingInput(raw, ENGINE_FREQUENCY[frequency]), extrasConfirmed: true });
  if (!preview.success) return { output: { ok: false, problem: preview.message }, amountsCents: [] };
  const amounts: number[] = [preview.firstCleaningTotalCents];
  // Every regular-cleaning price, straight from the engine (no price math here).
  const regular = (["weekly", "biweekly", "monthly"] as const).map(recurrence => {
    const option = createPublicBookingPriceSnapshot({ ...preview.priceSnapshot.input, recurrence }).breakdown;
    if (option.futureVisitTotalCents !== null) amounts.push(option.futureVisitTotalCents);
    return { frequency: recurrence, eachCleaningAfterTheFirst: option.futureVisitTotalCents === null ? null : money(option.futureVisitTotalCents),
      cents: option.futureVisitTotalCents, discountPercent: option.discountPercent };
  });
  if (frequency === "every-3-weeks" || frequency === "every-4-weeks") {
    const monthly = regular.find(r => r.frequency === "monthly")!;
    regular.push({ ...monthly, frequency: frequency as any, note: "Asked for by the customer: priced at our monthly rate." } as any);
  }
  const extras = preview.extras.map(extra => { amounts.push(extra.totalCents, extra.unitPriceCents);
    return { extra: extra.label, quantity: extra.quantity, each: money(extra.unitPriceCents), total: money(extra.totalCents) }; });
  const b = preview.priceSnapshot.breakdown;
  if (b.extrasTotalCents) amounts.push(b.extrasTotalCents, b.serviceSubtotalCents);
  return {
    output: {
      ok: true,
      option: { service: preview.serviceName, home: preview.pricingMode === "hourly" ? `${preview.maidCount} cleaner(s) × ${preview.hourCount} hour(s)`
        : `${preview.bedrooms === 0 ? "studio" : `${preview.bedrooms} bed`} / ${preview.bathrooms} bath`, frequency,
        condition: raw.condition === undefined ? "not given: priced for a home in normal condition (5)" : preview.condition, extras },
      firstCleaning: money(preview.firstCleaningTotalCents), firstCleaningCents: preview.firstCleaningTotalCents,
      ...(b.extrasTotalCents ? { cleaningWithoutExtras: money(b.serviceSubtotalCents), extrasTotal: money(b.extrasTotalCents) } : {}),
      regularCleaning: regular,
      note: "Regular cleanings after the first are the base cleaning at the frequency discount; extras are added only when requested again. The first cleaning is the same price whatever the frequency.",
    },
    amountsCents: amounts,
    quote: { input: { ...raw, frequency }, firstCleaningCents: preview.firstCleaningTotalCents },
  };
}

function priceList(): SalesAgentToolResult {
  const amounts: number[] = [PUBLIC_BOOKING_BATHROOM_UNIT_PRICE * 100, PUBLIC_BOOKING_HOURLY_RATE * 100];
  const bases = Object.entries(PUBLIC_BOOKING_BEDROOM_BASE_PRICES).map(([bedrooms, dollars]) => { amounts.push(dollars * 100);
    return { home: bedrooms === "0" ? "studio" : `${bedrooms} bedroom`, standardBaseBeforeBathrooms: `$${dollars}` }; });
  const extras = Object.entries(PUBLIC_BOOKING_PRICED_EXTRAS).map(([id, extra]) => { amounts.push(extra.unitPrice * 100);
    return { id, extra: extra.label, price: `$${extra.unitPrice}${extra.quantityUnit ? ` per ${extra.quantityUnit}` : ""}` }; });
  return {
    output: {
      howPricesWork: [
        `Standard cleaning = the home's base price + $${PUBLIC_BOOKING_BATHROOM_UNIT_PRICE} per bathroom (half baths don't count).`,
        "Deep cleaning and move-in/move-out cleaning cost 20% more than standard.",
        `Condition: normal (5) or better has no surcharge; each level above 5 adds ${Math.round(PUBLIC_BOOKING_CONDITION_ADJUSTMENT_PER_LEVEL * 100)}% to the first cleaning.`,
        "Regular cleaning: the first cleaning is full price; every cleaning after it is discounted: weekly 20%, every two weeks 15%, monthly 10%.",
        "Every 3 weeks or every 4 weeks: not offered, but possible if the customer asks; priced at the monthly rate (get_price with that frequency).",
        "Price only the area being cleaned (its bedrooms and bathrooms), not the whole property.",
        `Hourly service (only on request): $${PUBLIC_BOOKING_HOURLY_RATE} per cleaner per hour.`,
        "Always use get_price for an exact total; do not add these up yourself.",
      ],
      basePrices: bases,
      paidExtras: extras,
      includedNotExtras: "Deep and move-out cleanings include baseboards, window sills and light fixtures. Inside appliances (fridge, oven), inside cabinets, interior windows and the other extras listed here are paid extras for every service, at these prices.",
    },
    amountsCents: amounts,
  };
}

function calendar(nowMs: number): SalesAgentToolResult {
  const days = upcomingCallDays(nowMs, 14);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(nowMs));
  return { output: { now: `${days[0].day}, ${time} (New York)`, days,
    arrivalOptions: ["8:30 AM exact start", "10:30 AM–12:30 PM", "12:30–2:30 PM", "2:30–4:30 PM", "4:30–6:30 PM"],
    arrivalNote: "Our standard arrival windows are two hours; the first option is an exact 8:30 AM start.",
    note: "These are dates and our arrival options, not availability. Treat a requested day and time as the customer's preference." },
  amountsCents: [] };
}

function prepareBooking(raw: HomeInput & Record<string, unknown>, nowMs: number, actions?: SalesAgentActions): SalesAgentToolResult {
  const priced = priceOption(raw);
  if (priced.output.ok !== true) return priced;
  const missing = ["date", "time", "address", "name"].filter(key => typeof raw[key] !== "string" || !String(raw[key]).trim());
  const today = upcomingCallDays(nowMs, 1)[0].date;
  if (typeof raw.date === "string" && raw.date < today) return { output: { ok: false, problem: `The date ${raw.date} is in the past (today is ${today}). Ask for another day.` }, amountsCents: [] };
  if (typeof raw.customer_agreement !== "string" || raw.customer_agreement.trim().length < 2) return { output: { ok: false, problem: "Quote the customer's own words agreeing to book." }, amountsCents: [] };
  const proposal = { option: priced.output.option, firstCleaning: priced.output.firstCleaning, date: raw.date ?? null, time: raw.time ?? null,
    address: raw.address ?? null, name: raw.name ?? null, notes: raw.notes ?? null, customerAgreement: raw.customer_agreement };
  const key = bookingKey(raw);
  const summary = `${optionLabel(quoteOption(raw))}, first cleaning ${String(priced.output.firstCleaning)}, ${raw.date ?? "no date"} ${raw.time ?? ""}, ${raw.address ?? "no address"}, ${raw.name ?? "no name"}`.replace(/\s+/g, " ");
  const earlier = missing.length ? null : actions?.recorded("booking_request", key) ?? null;
  if (earlier) {
    return { output: { ok: true, recorded: false, duplicate: true, alreadyRecordedAtText: earlier.text,
      note: `This exact booking request was already recorded at text ${earlier.text}. Nothing new was recorded. Don't say it was sent again; if the customer wants a change, record the changed request.` },
      amountsCents: priced.amountsCents, action: { kind: "booking_request", key, status: "duplicate_prevented", summary, duplicateOfText: earlier.text },
      ...(priced.quote ? { quote: priced.quote } : {}) };
  }
  return {
    output: missing.length
      ? { ok: false, recorded: false, stillNeeded: missing, problem: `To book we still need: ${missing.join(", ")}. Ask for them (together, briefly) and keep the agreed option.` }
      : { ok: true, recorded: true, proposal,
        whatHappensNext: "TRIAL: the booking request is recorded for our team; nothing was booked or sent yet. Tell the customer their booking request is in and they'll get a text shortly with their confirmation and a secure link to add their card (charged only after the cleaning). Don't say it is already booked or confirmed." },
    amountsCents: priced.amountsCents,
    ...(missing.length ? {} : { proposal, action: { kind: "booking_request" as const, key, status: "recorded" as const, summary, duplicateOfText: null } }),
    ...(priced.quote ? { quote: priced.quote } : {}),
  };
}

/** Runs one tool call. Never throws: a failure comes back to Claude as a problem it can work around. */
export async function runSalesAgentTool(name: string, input: unknown, context: SalesAgentContext): Promise<SalesAgentToolResult> {
  const raw = (input && typeof input === "object" ? input : {}) as HomeInput & Record<string, unknown>;
  try {
    switch (name as SalesAgentToolName) {
      case "get_price": return priceOption(raw);
      case "get_price_list": return priceList();
      case "get_calendar": return calendar(context.nowMs);
      case "get_company_info": return { output: { facts: MAIDS_IN_BLACK_KNOWLEDGE_BASE,
        pricingAndBooking: "These rules win over the facts above: prices, paid extras and what each service includes come from get_price / get_price_list (the pricing engine). Inside appliances and cabinets are paid extras for every service. Arrival: two-hour windows or an exact 8:30 AM start (get_calendar). Offer one-time, weekly, every two weeks and monthly cleaning." }, amountsCents: [] };
      case "get_lead_request": {
        const request = await context.readers.leadRequest();
        return { output: request ? { found: true, request } : { found: false, note: "No saved lead request for this customer." }, amountsCents: [] };
      }
      case "get_customer_history": {
        const [card, visits] = await Promise.all([context.readers.customerCard(), context.readers.upcomingVisits()]);
        const amounts: number[] = [];
        // Prices on their own past bookings are verified amounts too (the agent may say "same as last time").
        JSON.stringify(card ?? {}, (key, value) => { if (typeof value === "number" && /cents/i.test(key)) amounts.push(value); return value; });
        for (const match of Array.from(JSON.stringify(card ?? {}).matchAll(/\$(\d[\d,]*(?:\.\d{2})?)/g))) amounts.push(Math.round(Number(match[1].replace(/,/g, "")) * 100));
        return { output: card || visits.length ? { customerFound: true, bookings: card, upcomingAppointments: visits }
          : { customerFound: false, note: "New customer: no bookings with us yet." }, amountsCents: amounts };
      }
      case "prepare_booking": return prepareBooking(raw, context.nowMs, context.actions);
      default: return { output: { ok: false, problem: `Unknown tool ${name}.` }, amountsCents: [] };
    }
  } catch (error) {
    return { output: { ok: false, problem: `The lookup failed (${error instanceof Error ? error.message.slice(0, 200) : "error"}). Continue without it; never guess a price.` }, amountsCents: [] };
  }
}
