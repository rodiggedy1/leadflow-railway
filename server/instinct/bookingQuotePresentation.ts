import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { createPublicBookingPriceSnapshot, type PublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import type { CallBookingQuoteReceipt } from "./callBookingQuoteStore";

export type BookingQuotePresentationLanguage = "en" | "es";
const money = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
const spanishExtras: Readonly<Record<string, string>> = {
  "inside-cabinets": "Interior de los gabinetes",
  "inside-fridge": "Interior del refrigerador",
  "inside-oven": "Interior del horno",
  "interior-windows": "Ventanas interiores",
  basement: "Sótano",
  "organizing-hour": "Una hora de organización",
  "laundry-load": "Lavandería",
  "wipe-walls-room": "Limpieza de paredes",
  "sweep-garage": "Barrido del garaje",
};
const spanishRecurrence = { weekly: "semanales", biweekly: "cada dos semanas", monthly: "mensuales" } as const;

/** The working call's factual formatting, shared without a second pricing calculation. With costs (Instinct's texts,
 * owner 2026-12-08), each paid extra shows its own price, for example "16 × Interior Windows at $10 each: $160". */
function bookingQuoteFacts(snapshot: PublicBookingPriceSnapshot, language: BookingQuotePresentationLanguage = "en", costs = false) {
  const extras = snapshot.breakdown.extras.length
    ? snapshot.breakdown.extras.map(extra => `${extra.quantity > 1 ? `${extra.quantity} × ` : ""}${language === "es" ? spanishExtras[extra.id] ?? extra.label : extra.label}`
      + (!costs ? "" : `${extra.quantity > 1 ? (language === "es" ? ` a ${money(extra.unitPriceCents)} c/u` : ` at ${money(extra.unitPriceCents)} each`) : ""}: ${money(extra.totalCents)}`)).join("\n")
    : language === "es" ? "No se seleccionaron servicios adicionales" : "No add-ons selected";
  const recurrence = snapshot.input.recurrence;
  const futureVisitPrice = recurrence !== "one-time" && snapshot.breakdown.futureVisitTotalCents !== null
    ? money(snapshot.breakdown.futureVisitTotalCents) : null;
  const frequency = futureVisitPrice === null ? "" : language === "es"
    ? `\nPróximas visitas (${spanishRecurrence[recurrence as keyof typeof spanishRecurrence]}): ${futureVisitPrice}.`
    : `\nYour ${recurrence} follow-up cleaning price is ${futureVisitPrice}.`;
  return { extras, frequency, firstCleaningPrice: money(snapshot.breakdown.firstCleaningTotalCents), futureVisitPrice };
}

/** Mechanically extracted call presentation. Call validation, sending and lifecycle stay with its owner. */
export function buildCallBookingQuoteSms(input: CreateCustomerBookingLinkInput, link: CallBookingQuoteReceipt["link"], origin: string): string {
  const snapshot = createPublicBookingPriceSnapshot(input.pricing);
  const url = new URL(link.urlPath, origin);
  if (url.origin !== new URL(origin).origin || !/^\/book\/mib-[a-z0-9-]+$/.test(url.pathname) || url.search || url.hash) throw new Error("CALL_QUOTE_LINK_INVALID");
  if (link.firstCleaningTotalCents !== snapshot.breakdown.firstCleaningTotalCents) throw new Error("CALL_QUOTE_PRICE_CHANGED");
  const firstName = input.customerName.split(/\s+/)[0];
  const { extras, frequency } = bookingQuoteFacts(snapshot);
  return `Hi ${firstName}! Madison from Maids in Black here. Thanks for chatting with me!\n\nHere’s your ${snapshot.serviceName.toLowerCase()} quote for your ${input.pricing.bedrooms === 0 ? "studio" : `${input.pricing.bedrooms}-bedroom`} ${input.pricing.homeType.toLowerCase()}:\n${extras}\n\nYour first-cleaning quote is ${money(link.firstCleaningTotalCents)}.${frequency}\nYou can review the details, choose your time and complete your booking here:\n${url.href}`;
}

function smsQuoteText(language: BookingQuotePresentationLanguage, first: string, future: string | null, extras: string,
  recurrence: PublicBookingPriceSnapshot["input"]["recurrence"], bookingLink: string | null): string {
  if (language === "es") {
    return `Tu cotización para la primera limpieza es ${first}.`
      + (future !== null && recurrence !== "one-time" ? `\nPróximas visitas (${spanishRecurrence[recurrence]}): ${future}.` : "")
      + `\nServicios adicionales:\n${extras}`
      + (bookingLink !== null ? `\nRevisa los detalles, elige tu horario y completa tu reserva en esta página:\n${bookingLink}` : "");
  }
  return `Your first-cleaning quote is ${first}.`
    + (future !== null && recurrence !== "one-time" ? `\nYour ${recurrence} follow-up cleaning price is ${future}.` : "")
    + `\nExtras:\n${extras}`
    + (bookingLink !== null ? `\nReview the details, choose your time and complete your booking on this page:\n${bookingLink}` : "");
}

/** A server-authored localized presentation, not permission to render model-owned layout. */
export function createSmsBookingQuotePresentation(snapshot: PublicBookingPriceSnapshot, hasLink: boolean,
  language: BookingQuotePresentationLanguage = "en"): string {
  return smsQuoteText(language, "{{firstCleaningPrice}}",
    snapshot.input.recurrence !== "one-time" && snapshot.breakdown.futureVisitTotalCents !== null ? "{{futureVisitPrice}}" : null,
    "{{extras}}", snapshot.input.recurrence, hasLink ? "{{bookingLink}}" : null);
}

/** The caller validates base and verifies the link URL/price/identity before rendering.
 * Only an exact server-authored Spanish presentation selects Spanish; all other
 * layouts (including old sparse or repeated-first-price templates) are ignored.
 * No model template is substituted into customer-facing factual text. */
export function renderSmsBookingQuoteText(base: string, presentation: string | null | undefined,
  snapshot: PublicBookingPriceSnapshot, bookingLinkUrl: string | null): string {
  const language = presentation === createSmsBookingQuotePresentation(snapshot, bookingLinkUrl !== null, "es") ? "es" : "en";
  const facts = bookingQuoteFacts(snapshot, language, true);
  return `${base}\n\n${smsQuoteText(language, facts.firstCleaningPrice, facts.futureVisitPrice, facts.extras, snapshot.input.recurrence, bookingLinkUrl)}`;
}

/** Said under a price when the customer hasn't told us the home's condition (owner, 2026-12-08). */
export const NORMAL_CONDITION_NOTE = {
  en: "This price is for a home in normal condition. If it needs more work, let me know and I'll update it.",
  es: "Este precio es para una casa en condiciones normales. Si necesita más trabajo, avísame y lo actualizo.",
} as const;

/** Price only (owner, 2026-12-08): the price a customer asked for, with no link and no booking. When they haven't decided
 * how often, the first-cleaning price (the same either way) plus the existing recurring prices for the visits after it.
 * When the condition isn't known, the price is for normal condition and says so. */
export function renderSmsBookingPriceOnlyText(base: string, presentation: string | null | undefined,
  snapshot: PublicBookingPriceSnapshot, recurrenceUndecided: boolean, conditionAssumed = false): string {
  const language = presentation === createSmsBookingQuotePresentation(snapshot, false, "es") ? "es" : "en";
  const note = conditionAssumed ? `\n${NORMAL_CONDITION_NOTE[language]}` : "";
  if (!recurrenceUndecided) return renderSmsBookingQuoteText(base, presentation, snapshot, null) + note;
  const facts = bookingQuoteFacts(snapshot, language, true);
  const future = (["weekly", "biweekly", "monthly"] as const).map(recurrence => {
    const cents = createPublicBookingPriceSnapshot({ ...snapshot.input, recurrence }).breakdown.futureVisitTotalCents;
    return { recurrence, price: cents === null ? null : money(cents) };
  }).filter((entry): entry is { recurrence: "weekly" | "biweekly" | "monthly"; price: string } => entry.price !== null);
  if (language === "es") {
    const names = { weekly: "semanal", biweekly: "cada dos semanas", monthly: "mensual" } as const;
    return `${base}

Tu cotización para la primera limpieza es ${facts.firstCleaningPrice}.`
      + (future.length ? `
Con limpieza regular, cada visita después de la primera: ${future.map(entry => `${names[entry.recurrence]} ${entry.price}`).join(", ")}.` : "")
      + `
Servicios adicionales:
${facts.extras}` + note;
  }
  const names = { weekly: "weekly", biweekly: "every 2 weeks", monthly: "monthly" } as const;
  return `${base}

Your first-cleaning quote is ${facts.firstCleaningPrice}.`
    + (future.length ? `
With regular cleaning, each visit after the first is ${future.map(entry => `${entry.price} ${names[entry.recurrence]}`).join(", ")}.` : "")
    + `
Extras:
${facts.extras}` + note;
}

/** Said in the booking text when the customer hadn't decided how often (owner, 2026-12-08). */
export const ONE_TIME_SWITCH_NOTE = {
  en: "Booked as a one-time cleaning. You can switch to regular cleaning any time, just text us.",
  es: "Reservada como limpieza única. Puedes cambiar a limpieza regular cuando quieras, solo escríbenos.",
} as const;

/** Owner, 2026-12-08: the booking text shows the bathrooms the customer asked to have cleaned, half bathrooms included,
 * from the confirmed quote's own notes (Instinct writes the layout there, e.g. "1 full bath + 1 half bath" or "1.5 baths").
 * Display only: the price list still counts whole bathrooms and nothing saved changes. Shown only when the notes agree with
 * the priced count; otherwise the priced count is shown as before. */
export function bathroomsShown(bathrooms: number, notes: readonly string[] | null | undefined): string {
  const text = (notes ?? []).join("\n");
  const decimal = text.match(/\b(\d)\.5\s*-?\s*(?:bath|baño)/i);
  if (decimal) return Number(decimal[1]) === bathrooms ? `${bathrooms}.5` : String(bathrooms);
  if (!/\bhalf[- ]?bath|\bpowder room|\bmedio baño/i.test(text)) return String(bathrooms);
  const halves = text.match(/\b(\d+|two|three)\s+(?:half[- ]?bath|powder room|medios baños)/i);
  if (halves && !/^1$/.test(halves[1])) return String(bathrooms);
  const full = text.match(/\b(\d)\s*full\s*(?:bath|baño)/i);
  return full && Number(full[1]) !== bathrooms ? String(bathrooms) : `${bathrooms}.5`;
}

/** Fulfilled SMS links only. All facts come from the verified canonical input/snapshot;
 * this is presentation, not a second pricing engine or booking confirmation. */
export function renderSmsBookingQuoteSummary(input: CreateCustomerBookingLinkInput,
  snapshot: PublicBookingPriceSnapshot, bookingLinkUrl: string,
  language: BookingQuotePresentationLanguage = "en", oneTimeUndecided = false): string {
  const facts = bookingQuoteFacts(snapshot, language, true);
  const switchLine = oneTimeUndecided ? `\n${ONE_TIME_SWITCH_NOTE[language]}` : "";
  const locale = language === "es" ? "es-US" : "en-US";
  const date = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })
    .format(new Date(`${input.requestedLocalDate}T12:00:00Z`));
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" })
    .format(new Date(`2000-01-01T${input.requestedLocalTime}:00Z`));
  const size = snapshot.input.bedrooms === 0 ? language === "es" ? "Estudio" : "Studio"
    : language === "es" ? `${snapshot.input.bedrooms} habitaciones` : `${snapshot.input.bedrooms} bed`;
  if (language === "es") {
    return `Tu limpieza está lista para agendar. Estos son los detalles:\n\n`
      + `📅 Fecha solicitada: ${date}\n⏰ Hora solicitada: ${time}\n📍 Dirección: ${input.address}\n`
      + `🧹 Servicio: ${snapshot.serviceName}\n🛏️ Tamaño: ${size} / ${bathroomsShown(snapshot.input.bathrooms, input.notes)} baños\n💵 Total: ${facts.firstCleaningPrice}`
      + facts.frequency + switchLine + `\nServicios adicionales:\n${facts.extras}\n\n`
      + `Antes de nuestra llegada:\nRetira los objetos personales de las superficies y los pisos\n`
      + `Avísanos si hay mascotas o instrucciones de acceso 🧼\n\n`
      + `Último paso para completar tu reserva: 👇\n`
      + `Agregamos tus datos a este enlace rápido para que puedas terminar en unos 60 segundos ⏱️\n🔗 ${bookingLinkUrl}`;
  }
  return `Your cleaning is ready to schedule. Here are the details:\n\n`
    + `📅 Requested date: ${date}\n⏰ Requested time: ${time}\n📍 Address: ${input.address}\n`
    + `🧹 Service: ${snapshot.serviceName}\n🛏️ Home size: ${size} / ${bathroomsShown(snapshot.input.bathrooms, input.notes)} bath\n💵 Total: ${facts.firstCleaningPrice}`
    + facts.frequency + switchLine + `\nExtras:\n${facts.extras}\n\n`
    + `Before we arrive:\nPlease clear personal items off counters and floors\n`
    + `Let us know about pets or any entry instructions 🧼\n\n`
    + `Last step to complete your booking: 👇\n`
    + `We’ve added your info to this quick link, so you can finish in about 60 seconds ⏱️\n🔗 ${bookingLinkUrl}`;
}

/** Instinct booked the quote (owner-approved 2026-12-03): the booking confirmation, sent right away, with the payment link
 * to finalize it. Same facts and layout as the summary above; only the opening and the last step differ. */
export function renderSmsBookingReservedSummary(input: CreateCustomerBookingLinkInput,
  snapshot: PublicBookingPriceSnapshot, paymentLinkUrl: string,
  language: BookingQuotePresentationLanguage = "en", options: { extraCosts?: boolean; oneTimeUndecided?: boolean } = {}): string {
  const facts = bookingQuoteFacts(snapshot, language, options.extraCosts === true);
  const switchLine = options.oneTimeUndecided ? `\n${ONE_TIME_SWITCH_NOTE[language]}` : "";
  const locale = language === "es" ? "es-US" : "en-US";
  const date = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })
    .format(new Date(`${input.requestedLocalDate}T12:00:00Z`));
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" })
    .format(new Date(`2000-01-01T${input.requestedLocalTime}:00Z`));
  const size = snapshot.input.bedrooms === 0 ? language === "es" ? "Estudio" : "Studio"
    : language === "es" ? `${snapshot.input.bedrooms} habitaciones` : `${snapshot.input.bedrooms} bed`;
  if (language === "es") {
    // "9:00 a.m." already ends with a period.
    return `¡Listo! 🎉 Tu limpieza está reservada para el ${date} a las ${time}${time.endsWith(".") ? "" : "."} Estos son los detalles:\n\n`
      + `📅 Fecha: ${date}\n⏰ Hora: ${time}\n📍 Dirección: ${input.address}\n`
      + `🧹 Servicio: ${snapshot.serviceName}\n🛏️ Tamaño: ${size} / ${bathroomsShown(snapshot.input.bathrooms, input.notes)} baños\n💵 Total: ${facts.firstCleaningPrice}`
      + facts.frequency + switchLine + `\nServicios adicionales:\n${facts.extras}\n\n`
      + `Antes de nuestra llegada:\nRetira los objetos personales de las superficies y los pisos\n`
      + `Avísanos si hay mascotas o instrucciones de acceso 🧼\n\n`
      + `Último paso para finalizar tu reserva: agrega tu tarjeta, Apple Pay o Google Pay aquí para asegurarla (sin cargo hoy): 👇\n🔗 ${paymentLinkUrl}`;
  }
  return `You're booked! 🎉 Your cleaning is reserved for ${date} at ${time}. Here are the details:\n\n`
    + `📅 Date: ${date}\n⏰ Time: ${time}\n📍 Address: ${input.address}\n`
    + `🧹 Service: ${snapshot.serviceName}\n🛏️ Home size: ${size} / ${bathroomsShown(snapshot.input.bathrooms, input.notes)} bath\n💵 Total: ${facts.firstCleaningPrice}`
    + facts.frequency + switchLine + `\nExtras:\n${facts.extras}\n\n`
    + `Before we arrive:\nPlease clear personal items off counters and floors\n`
    + `Let us know about pets or any entry instructions 🧼\n\n`
    + `Last step to finalize your booking: add your card, Apple Pay or Google Pay here to secure it (no charge today): 👇\n🔗 ${paymentLinkUrl}`;
}
