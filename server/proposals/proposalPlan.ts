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
 *  - The address and email may be missing: the customer's booking page asks for them. Everything else needed to book is
 *    required here (owner, 2026-12-25).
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
  phone: string;
  email?: string | null;
  address?: string | null;
  service: string;
  bedrooms: unknown;
  bathrooms: unknown;
  frequency: string;
  extras?: unknown;
  condition?: unknown;
  homeType?: unknown;
  /** YYYY-MM-DD and HH:MM (24-hour) of the first cleaning. */
  date: string;
  time: string;
  /** What the client asked for, grouped by area ("Kitchen": ["Inside the fridge", ...]). */
  checklist: Array<{ area: string; items: string[] }>;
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
  firstCleaning: { date: string; time: string; totalCents: number; calculatedCents: number; custom: boolean; serviceName: string };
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
}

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
  if (!Array.isArray(raw) || !raw.length) return { error: "Give the checklist: what the client asked to have cleaned, grouped by area (from the chat or the Thumbtack details)." };
  const areas = raw.map((entry) => ({
    area: clean((entry as { area?: unknown })?.area, 28),
    items: (Array.isArray((entry as { items?: unknown })?.items) ? (entry as { items: unknown[] }).items : []).map((item) => clean(item, 40)).filter(Boolean),
  })).filter((entry) => entry.area && entry.items.length);
  if (!areas.length) return { error: "The checklist has no areas with items." };
  if (areas.length > MAX_CHECKLIST_AREAS) return { error: `The checklist fits ${MAX_CHECKLIST_AREAS} areas: combine some (for example "Every room").` };
  if (areas.some((entry) => entry.items.length > MAX_CHECKLIST_ITEMS)) return { error: `Each checklist area fits ${MAX_CHECKLIST_ITEMS} items: shorten it.` };
  return areas;
}

/** The proposal, or what is missing or wrong (for the agent to ask about; never guessed). */
export function planProposal(request: ProposalRequest, today: string): { ok: true; plan: ProposalPlan } | { ok: false; problem: string } {
  const name = clean(request.name, 80);
  if (name.length < 2) return { ok: false, problem: "The customer's name is missing." };
  if (!(FREQUENCIES as readonly string[]).includes(request.frequency)) return { ok: false, problem: `How often is missing (one of: ${FREQUENCIES.join(", ")}).` };
  const frequency = request.frequency as ProposalFrequency;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(request.date) || request.date <= today) return { ok: false, problem: "The first cleaning's date is missing or not in the future (YYYY-MM-DD)." };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(request.time)) return { ok: false, problem: "The arrival time is missing (HH:MM, 24-hour)." };
  const checklist = cleanChecklist(request.checklist);
  if ("error" in checklist) return { ok: false, problem: checklist.error };
  const first = priceCents(request.firstCleaningPrice, "The first cleaning's price");
  const regular = priceCents(request.regularPrice, "The regular cleaning price");
  if (first && typeof first === "object") return { ok: false, problem: first.error };
  if (regular && typeof regular === "object") return { ok: false, problem: regular.error };
  if (regular !== null && frequency === "one-time") return { ok: false, problem: "A one-time cleaning has no regular price: give its price as the first cleaning's price." };
  const email = clean(request.email, 320) || null;
  if (email && !/^\S+@\S+\.\S+$/.test(email)) return { ok: false, problem: "That email doesn't look right; leave it out and the booking page will ask for it." };
  const address = clean(request.address, 500);
  if (address && address.length < 5) return { ok: false, problem: "That address is too short; leave it out and the booking page will ask for it." };

  // The AI booking's own input, with a stand-in address only while it is checked (the booking page asks for the real one).
  const raw = { name, service: request.service, bedrooms: request.bedrooms, bathrooms: request.bathrooms, frequency, extras: request.extras ?? [],
    condition: request.condition, home_type: request.homeType, date: request.date, time: request.time, address: address || "(to be given)" };
  const booking = salesBookingInput(raw, request.phone);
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
  const year = yearOfCleanings(request.date, frequency);
  const yearTotal = firstTotal + Math.max(0, year.visits - 1) * (regularPlan?.eachCents ?? 0);
  const chosen = new Set(b.extras.map((extra) => extra.id));
  const addLater = ADD_LATER.filter((id) => !chosen.has(id)).slice(0, 3).map((id) => {
    const extra = PUBLIC_BOOKING_PRICED_EXTRAS[id];
    return { label: extra.label, price: `${money(extra.unitPrice * 100)}${extra.quantityUnit ? ` a ${extra.quantityUnit}` : ""}` };
  });
  const bedrooms = input.pricing.bedrooms, bathrooms = input.pricing.bathrooms;
  return { ok: true, plan: {
    customer: { name, phone: input.customerPhone, email, address: address || null },
    serviceName: snapshot.serviceName,
    homeLabel: `${bedrooms === 0 ? "Studio" : `${bedrooms} bedroom${bedrooms === 1 ? "" : "s"}`}, ${bathrooms} bathroom${bathrooms === 1 ? "" : "s"}`,
    bedrooms, bathrooms, frequency, frequencyLabel: EVERY_LABEL[frequency],
    firstCleaning: { date: request.date, time: request.time, totalCents: firstTotal, calculatedCents: b.firstCleaningTotalCents, custom: first !== null, serviceName: snapshot.serviceName },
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
  } };
}
