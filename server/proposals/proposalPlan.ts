/**
 * Cleaning proposals (owner-approved 2026-12-25): what goes in a proposal PDF and its "Accept and book" link, from what we
 * know about a lead. Pure: no database, no storage, no sending (./makeProposal does those).
 *
 *  - Every price comes from the pricing engine (shared/publicBookingPricing.ts), through the same booking input the AI
 *    booking uses (salesBookingInput): deep or move-out first then regular cleanings, and every 3 / 4 weeks, are booked as a
 *    one-time first cleaning with an office note for the regular visits, exactly as there.
 *  - A person can give the final price (owner, 2026-12-25: "should be able to tell the agent what the final price is (if
 *    not the agent can default to the calculated price)"; "Every cleaning"): the first cleaning's price goes on the booking
 *    link as its custom price (the option staff already use), and the regular price as the agreed price of every regular
 *    cleaning for the agreed frequency (customFutureVisitPriceCents). When the regular visits are set up by staff (the
 *    first-only cases above), the agreed regular price is written in the office note instead.
 *  - The address and email may be missing: the customer's booking page asks for them.
 *  - Zero blockers (owner, 2026-12-30: "the ai should 100% always make the proposal, ZERO BLOCKERS"): only what the price
 *    needs (service, bedrooms, bathrooms) must be given. Without a phone, or without a future date and time, the proposal is
 *    still made, with no booking link: it says to email us and we book everything ("you can skip the link"). The date then
 *    reads "to be scheduled". A missing checklist gets the service's usual one; a long one is shortened; a missing "how
 *    often" is one-time; a price that isn't a dollar amount, a bad email or a too-short address is left out. Each is told
 *    to the agent (adjustments).
 *  - The room checklist is what the client asked for (the chat or the Thumbtack details), given by the agent.
 */
import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { createPublicBookingPriceSnapshot, PUBLIC_BOOKING_PRICED_EXTRAS } from "../../shared/publicBookingPricing";
import { salesBookingInput } from "../instinct/salesAgent/booking";
import { ENGINE_FREQUENCY, FREQUENCIES } from "../instinct/salesAgent/tools";

export type ProposalFrequency = (typeof FREQUENCIES)[number];
export const PROPOSAL_VALID_DAYS = 30;
export const MAX_CHECKLIST_AREAS = 4;
export const MAX_CHECKLIST_ITEMS = 6;

export interface ProposalRequest {
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  service: string;
  bedrooms: unknown;
  bathrooms: unknown;
  frequency?: string | null;
  extras?: unknown;
  condition?: unknown;
  homeType?: unknown;
  /** YYYY-MM-DD and HH:MM (24-hour) of the first cleaning. */
  date?: string | null;
  time?: string | null;
  /** What the client asked for, grouped by area ("Kitchen": ["Inside the fridge", ...]). */
  checklist?: Array<{ area: string; items: string[] }> | null;
  notes?: string | null;
  /** The final prices a person gave, in dollars; absent means the calculated price. */
  firstCleaningPrice?: number | null;
  regularPrice?: number | null;
  /** The person the proposal is from. */
  preparedBy: string;
}

export interface ProposalExtraLine { label: string; quantity: number; totalCents: number }
export interface ProposalPlan {
  customer: { name: string; phone: string; email: string | null; address: string | null };
  serviceName: string;
  homeLabel: string;
  bedrooms: number;
  bathrooms: number;
  frequency: ProposalFrequency;
  /** "Every 2 weeks", "One time". */
  frequencyLabel: string;
  /** scheduled false: no date and time yet (date is then only a stand-in for the year's calendar, never shown). */
  firstCleaning: { date: string; time: string; scheduled: boolean; totalCents: number; calculatedCents: number; custom: boolean; serviceName: string };
  extras: ProposalExtraLine[];
  /** Regular cleanings after the first; null for a one-time cleaning. */
  regular: null | { listCents: number; eachCents: number; calculatedCents: number; custom: boolean; serviceName: string };
  /** The service part of a one-time cleaning (before extras). */
  serviceSubtotalCents: number;
  year: { months: Array<{ label: string; year: number; count: number }>; visits: number; totalCents: number };
  addLater: Array<{ label: string; price: string }>;
  checklist: Array<{ area: string; items: string[] }>;
  notes: string | null;
  preparedBy: string;
  createdDate: string;
  validThrough: string;
  /** The booking link the "Accept and book" button opens (createCustomerBookingLink input). */
  bookingLink: CreateCustomerBookingLinkInput;
  /** false: no phone or no date and time yet, so no booking link: the proposal says to email us to book. */
  bookable: boolean;
  /** What was filled in or left out instead of stopping (told to the agent). */
  adjustments: string[];
}

/** The office email customers already see on invoices: "send us an email and we'll book everything for you". */
export const BOOKING_EMAIL = "Support@maidsinblacksupport.com";
/** The phone used only to work out the price when there is none (never shown, never booked). */
const STAND_IN_PHONE = "+12025550100";

/** What every cleaning includes when no checklist was given: the service's usual work (no priced extras). */
const USUAL_CHECKLIST: Record<string, Array<{ area: string; items: string[] }>> = {
  standard: [
    { area: "Kitchen", items: ["Counters and sink", "Outside of appliances", "Stovetop", "Floors"] },
    { area: "Bathrooms", items: ["Toilet, tub and shower", "Sinks and mirrors", "Floors"] },
    { area: "Every room", items: ["Dust surfaces", "Vacuum and mop floors", "Make beds", "Empty trash"] },
  ],
  deep: [
    { area: "Kitchen", items: ["Counters and sink", "Outside of appliances", "Stovetop", "Cabinet fronts", "Floors"] },
    { area: "Bathrooms", items: ["Toilet, tub and shower", "Sinks and mirrors", "Tile and grout", "Floors"] },
    { area: "Every room", items: ["Dust surfaces", "Baseboards", "Doors and frames", "Light switches", "Vacuum and mop floors"] },
  ],
  moveout: [
    { area: "Kitchen", items: ["Counters and sink", "Outside of appliances", "Stovetop", "Cabinet fronts", "Floors"] },
    { area: "Bathrooms", items: ["Toilet, tub and shower", "Sinks and mirrors", "Floors"] },
    { area: "Every room", items: ["Dust surfaces", "Baseboards", "Doors and frames", "Vacuum and mop floors"] },
  ],
};

const EVERY_LABEL: Record<ProposalFrequency, string> = {
  "one-time": "One time", weekly: "Every week", biweekly: "Every 2 weeks", monthly: "Every month",
  "every-3-weeks": "Every 3 weeks", "every-4-weeks": "Every 4 weeks",
};
const STEP_DAYS: Partial<Record<ProposalFrequency, number>> = { weekly: 7, biweekly: 14, "every-3-weeks": 21, "every-4-weeks": 28 };
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** Offered under "Add when you like", in this order, when not already chosen. */
const ADD_LATER = ["inside-fridge", "inside-oven", "inside-cabinets", "interior-windows", "laundry-load", "organizing-hour"];

export const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const clean = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** Whole dollars (or cents) a person typed, as cents; null when absent, an error when not a price. */
function priceCents(value: unknown, label: string): number | null | { error: string } {
  if (value === undefined || value === null || value === "") return null;
  const number = typeof value === "number" ? value : Number(String(value).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(number) || number < 1 || number > 10_000) return { error: `${label} must be a dollar amount between $1 and $10,000.` };
  return Math.round(number * 100);
}

/** Dates as plain calendar days (no time zone). */
const day = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const iso = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
function addMonths(date: Date, months: number): Date {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(date.getUTCDate(), last)));
}

/** The cleanings in the first 12 calendar months starting with the first cleaning's month. */
export function yearOfCleanings(startIso: string, frequency: ProposalFrequency) {
  const start = day(startIso);
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1));
    return { label: MONTHS[month.getUTCMonth()], year: month.getUTCFullYear(), count: 0 };
  });
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 12, 1));
  const dates: Date[] = [];
  for (let index = 0; ; index += 1) {
    const next = frequency === "one-time" ? (index === 0 ? start : null)
      : frequency === "monthly" ? addMonths(start, index) : addDays(start, index * STEP_DAYS[frequency]!);
    if (!next || next >= end) break;
    dates.push(next);
  }
  for (const date of dates) {
    const index = (date.getUTCFullYear() - start.getUTCFullYear()) * 12 + date.getUTCMonth() - start.getUTCMonth();
    months[index].count += 1;
  }
  return { months, visits: dates.length };
}

/** The checklist as given: at most 4 areas of at most 6 items, nothing empty. */
function cleanChecklist(raw: unknown): Array<{ area: string; items: string[] }> | { error: string } {
  if (!Array.isArray(raw) || !raw.length) return { error: "No checklist was given." };
  const areas = raw.map((entry) => ({
    area: clean((entry as { area?: unknown })?.area, 28),
    items: (Array.isArray((entry as { items?: unknown })?.items) ? (entry as { items: unknown[] }).items : []).map((item) => clean(item, 40)).filter(Boolean),
  })).filter((entry) => entry.area && entry.items.length);
  if (!areas.length) return { error: "The checklist had no areas with items." };
  return areas;
}

/** A phone we can book with: at least 10 digits. */
const bookablePhone = (value: unknown) => typeof value === "string" && value.replace(/\D/g, "").length >= 10 ? value.trim() : null;

/** The proposal, or what is missing or wrong (for the agent to ask about; never guessed). */
export function planProposal(request: ProposalRequest, today: string): { ok: true; plan: ProposalPlan } | { ok: false; problem: string } {
  // Zero blockers (owner, 2026-12-30): fill in or leave out instead of stopping; the agent is told each time.
  const adjustments: string[] = [];
  const name = clean(request.name, 80) || "Valued Customer";
  if (name === "Valued Customer") adjustments.push("No name was given: the proposal says \"Valued Customer\".");
  const knownFrequency = (FREQUENCIES as readonly string[]).includes(String(request.frequency ?? ""));
  const frequency = (knownFrequency ? request.frequency : "one-time") as ProposalFrequency;
  if (!knownFrequency) adjustments.push("How often wasn't given: priced as a one-time cleaning.");
  const dateGiven = typeof request.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(request.date) && request.date > today;
  const timeGiven = typeof request.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(request.time);
  const scheduled = dateGiven && timeGiven;
  // Unscheduled: a stand-in a week out only for the price and the year's calendar (the PDF says "to be scheduled").
  const date = scheduled ? request.date as string : iso(addDays(day(today), 7));
  const time = scheduled ? request.time as string : "09:00";
  if (!scheduled) adjustments.push("No future date and arrival time yet: the proposal says the date is to be scheduled.");
  const given = cleanChecklist(request.checklist);
  let checklist = "error" in given ? USUAL_CHECKLIST[String(request.service)] ?? USUAL_CHECKLIST.standard : given;
  if ("error" in given) adjustments.push(`${given.error} The proposal lists the usual work for this cleaning.`);
  if (checklist.length > MAX_CHECKLIST_AREAS || checklist.some((entry) => entry.items.length > MAX_CHECKLIST_ITEMS)) {
    checklist = checklist.slice(0, MAX_CHECKLIST_AREAS).map((entry) => ({ area: entry.area, items: entry.items.slice(0, MAX_CHECKLIST_ITEMS) }));
    adjustments.push(`The checklist was shortened to fit (${MAX_CHECKLIST_AREAS} areas of up to ${MAX_CHECKLIST_ITEMS} items).`);
  }
  let first = priceCents(request.firstCleaningPrice, "The first cleaning's price");
  let regular = priceCents(request.regularPrice, "The regular cleaning price");
  if (first && typeof first === "object") { adjustments.push(`${first.error} The calculated price is used.`); first = null; }
  if (regular && typeof regular === "object") { adjustments.push(`${regular.error} The calculated price is used.`); regular = null; }
  if (regular !== null && frequency === "one-time") { adjustments.push("A one-time cleaning has no regular price: it was left out."); regular = null; }
  let email = clean(request.email, 320) || null;
  if (email && !/^\S+@\S+\.\S+$/.test(email)) { adjustments.push("That email didn't look right: it was left out."); email = null; }
  let address = clean(request.address, 500);
  if (address && address.length < 5) { adjustments.push("That address was too short: it was left out."); address = ""; }
  const phone = bookablePhone(request.phone);
  if (!phone) adjustments.push(`No phone number yet: no booking button. The proposal says to email ${BOOKING_EMAIL} and we'll book everything.`);
  const bookable = Boolean(phone) && scheduled;

  // The AI booking's own input, with a stand-in address only while it is checked (the booking page asks for the real one).
  const raw = { name, service: request.service, bedrooms: request.bedrooms, bathrooms: request.bathrooms, frequency, extras: request.extras ?? [],
    condition: request.condition, home_type: request.homeType, date, time, address: address || "(to be given)" };
  const booking = salesBookingInput(raw, phone ?? STAND_IN_PHONE);
  if (!booking.ok) return { ok: false, problem: booking.problem.replace("The booking details", "The proposal details") };
  const input = booking.input;
  if (!address) delete input.address;
  if (email) input.customerEmail = email;
  if (input.pricing.pricingMode !== "home") return { ok: false, problem: "Proposals are for home cleanings priced by bedrooms and bathrooms." };

  let snapshot;
  try { snapshot = createPublicBookingPriceSnapshot(input.pricing); } catch (error) { return { ok: false, problem: error instanceof Error ? error.message : "The price could not be worked out." }; }
  const firstOnly = booking.officeNote !== null;
  const b = snapshot.breakdown;
  // Regular cleanings: the engine's price for the booked frequency, or (first-only cases) a Standard cleaning at it.
  let regularPlan: ProposalPlan["regular"] = null;
  if (frequency !== "one-time") {
    const regularSnapshot = firstOnly
      ? createPublicBookingPriceSnapshot({ ...input.pricing, serviceId: "standard", extras: [], recurrence: ENGINE_FREQUENCY[frequency] })
      : snapshot;
    const calculated = regularSnapshot.breakdown.futureVisitTotalCents ?? regularSnapshot.breakdown.firstCleaningTotalCents;
    regularPlan = { listCents: regularSnapshot.breakdown.futureVisitBaseTotalCents, eachCents: regular ?? calculated, calculatedCents: calculated,
      custom: regular !== null, serviceName: regularSnapshot.serviceName };
  }
  const notes: string[] = [...input.notes];
  if (booking.officeNote) notes.push(booking.officeNote);
  if (regular !== null) {
    if (firstOnly) notes.push(`Agreed price for each regular cleaning: ${money(regular)} (from the proposal).`);
    else { input.pricing.customFutureVisitPriceCents = regular; input.pricing.customFutureVisitRecurrence = input.pricing.recurrence as "weekly" | "biweekly" | "monthly"; }
  }
  if (first !== null) input.pricing.customPriceCents = first;
  const requestNotes = clean(request.notes, 300) || null;
  if (requestNotes) notes.push(`From the proposal: ${requestNotes}`);
  input.notes = notes.slice(0, 20);

  const firstTotal = first ?? b.firstCleaningTotalCents;
  const year = yearOfCleanings(date, frequency);
  const yearTotal = firstTotal + Math.max(0, year.visits - 1) * (regularPlan?.eachCents ?? 0);
  const chosen = new Set(b.extras.map((extra) => extra.id));
  const addLater = ADD_LATER.filter((id) => !chosen.has(id)).slice(0, 3).map((id) => {
    const extra = PUBLIC_BOOKING_PRICED_EXTRAS[id];
    return { label: extra.label, price: `${money(extra.unitPrice * 100)}${extra.quantityUnit ? ` a ${extra.quantityUnit}` : ""}` };
  });
  const bedrooms = input.pricing.bedrooms, bathrooms = input.pricing.bathrooms;
  return { ok: true, plan: {
    customer: { name, phone: phone ? input.customerPhone : "", email, address: address || null },
    serviceName: snapshot.serviceName,
    homeLabel: `${bedrooms === 0 ? "Studio" : `${bedrooms} bedroom${bedrooms === 1 ? "" : "s"}`}, ${bathrooms} bathroom${bathrooms === 1 ? "" : "s"}`,
    bedrooms, bathrooms, frequency, frequencyLabel: EVERY_LABEL[frequency],
    firstCleaning: { date, time, scheduled, totalCents: firstTotal, calculatedCents: b.firstCleaningTotalCents, custom: first !== null, serviceName: snapshot.serviceName },
    extras: b.extras.map((extra) => ({ label: extra.label, quantity: extra.quantity, totalCents: extra.totalCents })),
    regular: regularPlan,
    serviceSubtotalCents: b.serviceSubtotalCents,
    year: { months: year.months, visits: year.visits, totalCents: yearTotal },
    addLater,
    checklist,
    notes: requestNotes,
    preparedBy: clean(request.preparedBy, 60) || "Maids in Black",
    createdDate: today,
    validThrough: iso(addDays(day(today), PROPOSAL_VALID_DAYS)),
    bookingLink: input,
    bookable,
    adjustments,
  } };
}
