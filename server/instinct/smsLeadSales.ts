/**
 * New-customer sales conversations (owner-approved 2026-12-13, sales v6). Leads only; existing customers are never affected.
 *
 *  - Thumbtack details: the service, bedrooms and bathrooms the customer gave in their Thumbtack request are put into the quote
 *    automatically (pointing at that request), so Instinct never asks for them again. Anything the customer says later wins.
 *  - Price options: Instinct may ask LeadFlow to add, from the existing price calculator, the price of another service (standard
 *    and deep side by side), the regular-visit prices for a different service (deep first, then standard), and the extras price
 *    list. Nothing here is saved in the quote record.
 *  - Staff tasks: when Instinct tells a lead the team will look into something but made no task, LeadFlow adds one; a task the
 *    same as one already open for this conversation is not added twice.
 */
import type { CustomerReplyPlan } from "../../shared/claudeCustomerTasks";
import type { SmsBookingQuoteState, SmsBookingQuoteUpdate } from "./smsBookingQuote";

export type SalesServiceId = "standard" | "deep" | "moveout";
const SERVICES: readonly SalesServiceId[] = ["standard", "deep", "moveout"];
export const SERVICE_LABEL: Record<SalesServiceId, string> = { standard: "Standard", deep: "Deep", moveout: "Move-out" };

/** The quote details read from the Thumbtack request, each with the request line it came from. */
export type ThumbtackQuoteFacts = Partial<Record<"serviceId" | "bedrooms" | "bathrooms", { value: string | number; quote: string }>>;

/** Reads only clear answers from the Thumbtack questions (never the customer's free-text description). */
export function thumbtackQuoteFacts(leadRequest: string | null | undefined): ThumbtackQuoteFacts {
  const facts: ThumbtackQuoteFacts = {};
  if (typeof leadRequest !== "string") return facts;
  const lines = leadRequest.split("\n").map(line => line.trim()).filter(Boolean);
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const question = line.slice(0, colon).trim(), answer = line.slice(colon + 1).trim();
    if (!answer || /^(?:my thumbtack request|address)$/i.test(question)) continue;
    if (!facts.serviceId && /service type|cleaning type|type of cleaning/i.test(question)) {
      const found = [/move[- ]?(?:out|in)/i.test(answer) ? "moveout" : null, /\bdeep\b/i.test(answer) ? "deep" : null,
        /\b(?:standard|regular|basic|maintenance)\b/i.test(answer) ? "standard" : null].filter(Boolean) as SalesServiceId[];
      if (found.length === 1) facts.serviceId = { value: found[0], quote: line };
    }
    if (/\+/.test(answer)) continue; // "4+ bedrooms" isn't an exact size
    if (!facts.bedrooms && /home size|bedroom/i.test(question)) {
      const bedrooms = /\bstudio\b/i.test(answer) ? 0 : (answer.match(/(\d+)\s*(?:bed|br\b|bd\b)/i) ?? (/bedroom/i.test(question) ? answer.match(/^(\d+)\b/) : null))?.[1];
      const value = bedrooms === undefined || bedrooms === null ? NaN : Number(bedrooms);
      if (Number.isInteger(value) && value >= 0 && value <= 7) facts.bedrooms = { value, quote: line };
    }
    if (!facts.bathrooms && /home size|bathroom/i.test(question)) {
      const bathrooms = (answer.match(/(\d+(?:\.\d)?)\s*(?:bath|ba\b)/i) ?? (/bathroom/i.test(question) ? answer.match(/^(\d+(?:\.\d)?)\b/) : null))?.[1];
      // Counted as the price list counts them: a half bathroom doesn't add one (1.5 baths = 1).
      const value = bathrooms ? Math.floor(Number(bathrooms)) : NaN;
      if (Number.isInteger(value) && value >= 1 && value <= 7) facts.bathrooms = { value, quote: line };
    }
  }
  return facts;
}

/** The Thumbtack details the quote doesn't have yet, added to Instinct's update pointing at the request (turn 0). A detail
 * Instinct supplied itself (the customer's own words) or one already saved is never replaced. */
export function withThumbtackFacts(update: SmsBookingQuoteUpdate, previous: SmsBookingQuoteState | null, conversation: any[]): { update: SmsBookingQuoteUpdate; added: string[] } {
  const request = conversation[0];
  if (request?.thumbtackRequest !== true) return { update, added: [] };
  const facts = thumbtackQuoteFacts(request.content);
  const saved = update.restart === true ? {} : previous?.fields ?? {};
  if ((update.fields.pricingMode ?? (saved as SmsBookingQuoteState["fields"]).pricingMode) === "hourly") return { update, added: [] };
  const fields = { ...update.fields } as Record<string, unknown>, evidence = { ...update.evidence } as Record<string, unknown>;
  const added: string[] = [];
  for (const key of ["serviceId", "bedrooms", "bathrooms"] as const) {
    const fact = facts[key];
    if (!fact || fields[key] !== undefined || (saved as Record<string, unknown>)[key] !== undefined) continue;
    fields[key] = fact.value;
    evidence[key] = { turnIndex: 0, quote: fact.quote };
    added.push(key);
  }
  return added.length ? { update: { ...update, fields, evidence } as SmsBookingQuoteUpdate, added } : { update, added };
}

/** What Instinct asked LeadFlow to add to a price, checked. */
export interface SmsQuotePriceOptions {
  /** Other services to price for the same home (for example deep alongside standard). */
  alsoPrice?: SalesServiceId[];
  /** The service the regular visits will be, when it differs from the first cleaning (deep first, then standard). */
  regularVisitService?: SalesServiceId;
  /** How often those regular visits will be, when the customer said. */
  regularVisitFrequency?: "weekly" | "biweekly" | "monthly";
  /** Show each extra's price from the price list. */
  extrasPriceList?: boolean;
  /** Service not known yet: priced as Standard (with Deep beside it); never saved as the customer's choice. */
  assumedService?: "standard";
}
const FREQUENCIES = ["weekly", "biweekly", "monthly"] as const;
export function readQuotePriceOptions(raw: unknown, firstService: string | undefined): SmsQuotePriceOptions {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const value = raw as Record<string, unknown>;
  const alsoPrice = Array.from(new Set((Array.isArray(value.alsoPrice) ? value.alsoPrice : [])
    .filter((id): id is SalesServiceId => SERVICES.includes(id as SalesServiceId) && id !== firstService))).slice(0, 2);
  const regular = SERVICES.includes(value.regularVisitService as SalesServiceId) && value.regularVisitService !== firstService
    ? value.regularVisitService as SalesServiceId : undefined;
  const frequency = regular && FREQUENCIES.includes(value.regularVisitFrequency as typeof FREQUENCIES[number])
    ? value.regularVisitFrequency as typeof FREQUENCIES[number] : undefined;
  return { ...(alsoPrice.length ? { alsoPrice } : {}), ...(regular ? { regularVisitService: regular } : {}),
    ...(frequency ? { regularVisitFrequency: frequency } : {}), ...(value.extrasPriceList === true ? { extrasPriceList: true } : {}) };
}

/** "We'll check with the team / get back to you" (English or Spanish), in Instinct's reply. */
const TEAM_PROMISE = /\b(?:consult|check|talk|speak|confirm|pass(?:ed|ing)?\b[^.!?\n]{0,40}\bto)\b(?: with)?\s+(?:(?:our|the|my)\s+)?(?:team|office|manager|owner|supervisor)\b|\blet (?:our|the|my) (?:team|office|manager|owner) know\b|\bget back to you\b|\b(?:our|the) team (?:will|is going to|can) (?:review|look|check|get back|reach out|follow up|confirm)|\b(?:consult|verific|revis)(?:ar|o|amos|aremos|aré)(?![a-záéíóúñ])[^.!?\n]{0,40}\bequipo\b|\bte (?:respondo|responderemos|responderé|aviso|avisamos|avisaremos|avisaré)(?![a-záéíóúñ])/i;
export function promisesTeamFollowUp(replyText: string): boolean {
  return TEAM_PROMISE.test(replyText);
}
const normalize = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Leads only: a reply that says the team will look into something always comes with a staff task; a task the same as one
 * already open for this conversation is not added again. Never changes the reply text. */
export function withLeadStaffTask(plan: CustomerReplyPlan, inboundText: string, openTaskTitles: readonly string[],
  extra: { title: string; item: string } | null = null): { plan: CustomerReplyPlan; added: boolean; duplicateDropped: boolean } {
  const open = new Set(openTaskTitles.map(normalize));
  let task = plan.task, duplicateDropped = false, added = false;
  if (task && open.has(normalize(task.title))) { task = null; duplicateDropped = true; }
  const evidenceQuote = inboundText.trim().slice(0, 300) || inboundText;
  const wanted = extra ?? (task === null && !duplicateDropped && promisesTeamFollowUp(plan.replyText)
    ? { title: "Lead is waiting for the team's answer", item: "Reply to the customer about their request" } : null);
  if (wanted && !open.has(normalize(wanted.title))) {
    if (task === null) { task = { title: wanted.title, items: [{ title: wanted.item, evidenceQuote }] }; added = true; }
    else if (extra && !task.items.some(item => normalize(item.title) === normalize(extra.item))) {
      task = { ...task, items: [...task.items, { title: extra.item, evidenceQuote }] }; added = true;
    }
  }
  return { plan: task === plan.task ? plan : { ...plan, task }, added, duplicateDropped };
}

/** The staff task for a deep first cleaning followed by regular visits of another service (owner, 2026-12-13): the booking
 * is the first cleaning only, and staff set up the regular visits as the right service. */
export function regularServiceTask(first: string, regular: SalesServiceId, recurrence: string | undefined | null): { title: string; item: string } {
  const how = recurrence === "weekly" ? "weekly" : recurrence === "biweekly" ? "every-2-weeks" : recurrence === "monthly" ? "monthly" : "regular";
  return { title: `Set up ${how} ${SERVICE_LABEL[regular]} cleaning after the first ${SERVICE_LABEL[first as SalesServiceId] ?? first} cleaning`,
    item: `Set up the ${how} ${SERVICE_LABEL[regular]} cleaning visits after the first cleaning (the booking is the first cleaning only)` };
}
