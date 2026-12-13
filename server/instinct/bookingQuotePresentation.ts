import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { createPublicBookingPriceSnapshot, PUBLIC_BOOKING_PRICED_EXTRAS, type PublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import type { SmsQuotePriceOptions } from "./smsLeadSales";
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

/** What the customer has already told us for booking, shown in the quote and used for its closing question. */
export type SmsQuoteKnownDetails = { requestedLocalDate?: string; requestedLocalTime?: string; address?: string; notes?: readonly string[] };

/** The quote's closing question (owner, 2026-12-08): a natural sales question that invites them to book. It always names
 * booking, so a customer who answers it with a day or time has said yes (the existing booking consent check). */
export function smsQuoteClosingQuestion(language: BookingQuotePresentationLanguage, date: string | null, time: string | null): string {
  if (language === "es") {
    // The time comes first: "10:00 a. m." has periods, and the question must stay one sentence that names reserving.
    if (date && time) return `Para el ${date} a las ${time}, ¿reservo tu primera limpieza? 🗓️`;
    if (date) return `¿A qué hora te gustaría reservar tu primera limpieza el ${date}? ⏰`;
    return "¿Qué día te queda mejor para reservar tu primera limpieza? 🗓️";
  }
  if (date && time) return `Shall I go ahead and book your first cleaning for ${date} at ${time}? 🗓️`;
  if (date) return `What time works best to book your first cleaning on ${date}? ⏰`;
  return "What day works best to book your first cleaning? 🗓️";
}

/** Price only (owner, 2026-12-08): the quote a customer asked for, with no link and no booking. Laid out like the
 * "You're booked" text (emoji lines, spacing), with only what applies: extras only when there are some, the requested day,
 * time and address only when known, and the recurring savings from the price list's own discounts. When they haven't
 * decided how often, the first-cleaning price (the same either way) plus each regular-cleaning price. When the condition
 * isn't known, the price is for normal condition and says so. It ends with a closing question that invites them to book. */
export function renderSmsBookingPriceOnlyText(base: string, presentation: string | null | undefined,
  snapshot: PublicBookingPriceSnapshot, recurrenceUndecided: boolean, conditionAssumed = false, known: SmsQuoteKnownDetails = {},
  options: SmsQuotePriceOptions & { preliminary?: boolean } = {}): string {
  const language = presentation === createSmsBookingQuotePresentation(snapshot, false, "es") ? "es" : "en";
  const es = language === "es";
  const locale = es ? "es-US" : "en-US";
  const input = snapshot.input, breakdown = snapshot.breakdown;
  const date = known.requestedLocalDate ? new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })
    .format(new Date(`${known.requestedLocalDate}T12:00:00Z`)) : null;
  const time = known.requestedLocalTime ? new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" })
    .format(new Date(`2000-01-01T${known.requestedLocalTime}:00Z`)) : null;
  // Same order as the "You're booked" text: the requested day, time and address (when known), then the cleaning and price.
  const lines: string[] = [];
  if (date) lines.push(`📅 ${es ? "Fecha solicitada" : "Requested date"}: ${date}`);
  if (time) lines.push(`⏰ ${es ? "Hora solicitada" : "Requested time"}: ${time}`);
  if (known.address) lines.push(`📍 ${es ? "Dirección" : "Address"}: ${known.address}`);
  lines.push(`🧹 ${es ? "Servicio" : "Service"}: ${snapshot.serviceName}`);
  if (input.pricingMode === "hourly") {
    lines.push(es ? `👥 Equipo: ${input.maidCount} ${input.maidCount === 1 ? "limpiadora" : "limpiadoras"} por ${input.hourCount} ${input.hourCount === 1 ? "hora" : "horas"}`
      : `👥 Team: ${input.maidCount} ${input.maidCount === 1 ? "cleaner" : "cleaners"} for ${input.hourCount} ${input.hourCount === 1 ? "hour" : "hours"}`);
  } else {
    const size = input.bedrooms === 0 ? es ? "Estudio" : "Studio" : es ? `${input.bedrooms} habitaciones` : `${input.bedrooms} bed`;
    lines.push(`🛏️ ${es ? "Tamaño" : "Home size"}: ${size} / ${bathroomsShown(input.bathrooms, known.notes)} ${es ? "baños" : "bath"}`);
  }
  lines.push(`💵 ${es ? "Primera limpieza" : "First cleaning"}: ${money(breakdown.firstCleaningTotalCents)}`);
  const percentOff = (percent: number) => percent > 0 ? es ? ` (${percent}% de descuento)` : ` (${percent}% off)` : "";
  const names = es ? { weekly: "Semanal", biweekly: "Cada 2 semanas", monthly: "Mensual" } as const
    : { weekly: "Weekly", biweekly: "Every 2 weeks", monthly: "Monthly" } as const;
  const sections = [lines.join("\n")];
  // Every regular-cleaning price and its discount, straight from the price list (no new price math).
  const regularOptions = (pricing: PublicBookingPriceSnapshot["input"]) => (["weekly", "biweekly", "monthly"] as const).map(recurrence => {
    const option = createPublicBookingPriceSnapshot({ ...pricing, recurrence }).breakdown;
    return option.futureVisitTotalCents === null ? null
      : `${names[recurrence]}: ${money(option.futureVisitTotalCents)}${percentOff(option.discountPercent)}`;
  }).filter((line): line is string => line !== null);
  const afterThat = (pricing: PublicBookingPriceSnapshot["input"], recurrence: "weekly" | "biweekly" | "monthly", serviceName = "") => {
    const option = createPublicBookingPriceSnapshot({ ...pricing, recurrence }).breakdown;
    return option.futureVisitTotalCents === null ? null : `🔁 ${es ? `${names[recurrence]}${serviceName ? ` (${serviceName})` : ""} después de la primera` : `${names[recurrence]}${serviceName ? ` ${serviceName}` : ""} after that`}: ${money(option.futureVisitTotalCents)}${es ? " por limpieza" : " per cleaning"}${percentOff(option.discountPercent)}`;
  };
  const regularService = options.regularVisitService;
  if (regularService) {
    // Deep first, then regular visits of another service (owner, 2026-12-13): the regular price is that service's own price.
    const regularInput = { ...input, serviceId: regularService };
    const regularName = createPublicBookingPriceSnapshot(regularInput).serviceName;
    const frequency = options.regularVisitFrequency ?? (input.recurrence !== "one-time" && !recurrenceUndecided ? input.recurrence : undefined);
    const line = frequency ? afterThat(regularInput, frequency, regularName) : null;
    if (line) sections[0] += `\n${line}`;
    else {
      const regular = regularOptions(regularInput);
      if (regular.length) sections.push(`🔁 ${es ? `Limpieza regular (${regularName}), cada limpieza después de la primera` : `Regular ${regularName} (each cleaning after the first)`}:\n${regular.join("\n")}`);
    }
  } else if (!recurrenceUndecided && input.recurrence !== "one-time" && breakdown.futureVisitTotalCents !== null) {
    sections[0] += `\n🔁 ${es ? `${names[input.recurrence]} después de la primera` : `${names[input.recurrence]} after that`}: ${money(breakdown.futureVisitTotalCents)}${es ? " por limpieza" : " per cleaning"}${percentOff(breakdown.discountPercent)}`;
  }
  if (breakdown.extras.length) sections[0] += `\n✨ ${es ? "Servicios adicionales" : "Extras"}:\n${bookingQuoteFacts(snapshot, language, true).extras}`;
  if (regularService) { /* the regular prices are shown above */ }
  else if (recurrenceUndecided) {
    const regular = regularOptions(input);
    if (regular.length) sections.push(`🔁 ${es ? "Ahorra con limpieza regular (cada limpieza después de la primera)" : "Save with regular cleaning (each cleaning after the first)"}:\n${regular.join("\n")}`);
  } else if (input.recurrence === "one-time") {
    const best = Math.max(...(["weekly", "biweekly", "monthly"] as const).map(recurrence => createPublicBookingPriceSnapshot({ ...input, recurrence }).breakdown.discountPercent));
    if (best > 0) sections.push(es ? `💡 Con limpieza regular ahorras hasta un ${best}% en cada limpieza después de la primera.`
      : `💡 Regular cleaning saves up to ${best}% on every cleaning after the first.`);
  }
  // Other services for the same home, side by side (owner, 2026-12-13), each from the price list.
  for (const serviceId of options.alsoPrice ?? []) {
    if (serviceId === input.serviceId || input.pricingMode !== "home") continue;
    const other = createPublicBookingPriceSnapshot({ ...input, serviceId });
    const otherLines = [`🧹 ${es ? "Servicio" : "Service"}: ${other.serviceName}`, `💵 ${es ? "Primera limpieza" : "First cleaning"}: ${money(other.breakdown.firstCleaningTotalCents)}`];
    if (!recurrenceUndecided && input.recurrence !== "one-time") { const line = afterThat(other.input, input.recurrence); if (line) otherLines.push(line); }
    else if (recurrenceUndecided) {
      const regular = regularOptions(other.input);
      if (regular.length) otherLines.push(`🔁 ${es ? "Con limpieza regular" : "With regular cleaning"}: ${regular.join(" · ")}`);
    }
    sections.push(otherLines.join("\n"));
  }
  if (options.extrasPriceList) sections.push(extrasPriceList(language));
  const notes = [conditionAssumed ? NORMAL_CONDITION_NOTE[language] : null, options.preliminary ? PRELIMINARY_PRICE_NOTE[language] : null].filter(Boolean);
  if (notes.length) sections.push(`📝 ${notes.join(" ")}`);
  sections.push(smsQuoteClosingQuestion(language, date, time));
  return `${base}\n\n${sections.join("\n\n")}`;
}

/** Said under a new customer's price (owner, 2026-12-13): the price is from the details so far; the booking confirms it. */
export const PRELIMINARY_PRICE_NOTE = {
  en: "Prices are based on the details so far; your final price is confirmed when you book.",
  es: "Los precios se basan en los detalles hasta ahora; tu precio final se confirma al reservar.",
} as const;

const EXTRA_EMOJI: Readonly<Record<string, string>> = {
  "inside-fridge": "🧊", "inside-oven": "🔥", "inside-cabinets": "🗄️", "interior-windows": "🪟", basement: "🏠",
  "organizing-hour": "🗂️", "laundry-load": "🧺", "wipe-walls-room": "🧽", "sweep-garage": "🚗",
};
const SPANISH_UNITS: Readonly<Record<string, string>> = { window: "ventana", hour: "hora", load: "carga", room: "habitación" };
/** Every extra with its own price, straight from the price list (owner, 2026-12-13). */
export function extrasPriceList(language: BookingQuotePresentationLanguage = "en"): string {
  const es = language === "es";
  const lines = Object.entries(PUBLIC_BOOKING_PRICED_EXTRAS).map(([id, extra]) => {
    const unit = extra.quantityUnit ? (es ? ` por ${SPANISH_UNITS[extra.quantityUnit] ?? extra.quantityUnit}` : ` per ${extra.quantityUnit}`) : "";
    return `${EXTRA_EMOJI[id] ?? "✨"} ${es ? spanishExtras[id] ?? extra.label : extra.label}: ${money(extra.unitPrice * 100)}${unit}`;
  });
  return `✨ ${es ? "Servicios adicionales que puedes agregar" : "Extras you can add"}:\n${lines.join("\n")}`;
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
