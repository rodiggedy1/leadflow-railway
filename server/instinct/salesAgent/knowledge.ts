/**
 * The salesperson's company knowledge (owner-approved 2026-12-15): one consistent sheet written for selling. It replaces,
 * for the salesperson only, the website knowledge base, the "these rules win" correction and the JSON price list.
 *
 * Every fact comes from the existing knowledge base (server/knowledgeBase.ts, unchanged and still used by the other AIs)
 * or from the pricing rules the salesperson already followed; nothing new is promised. Where the knowledge base and the
 * pricing engine disagreed (inside appliances and cabinets), the engine wins, as before: they are paid extras for every
 * service. Prices, percentages and rates are read from the pricing engine's own settings, so they can never drift from
 * what get_price charges.
 *
 * 2026-12-26 (owner, after a real post-renovation lead was sent to the office phone three times): post-renovation cleaning
 * is booked by text as a deep cleaning, with the renovated areas in the booking notes (as staff booked that customer).
 * Office, Airbnb and event cleaning still go to the office.
 */
import {
  PUBLIC_BOOKING_CONDITION_ADJUSTMENT_PER_LEVEL,
  PUBLIC_BOOKING_HOURLY_RATE,
  PUBLIC_BOOKING_PRICED_EXTRAS,
} from "../../../shared/publicBookingPricing";

/** The company knowledge given to the salesperson, and the amounts in it (verified amounts a reply may state). */
export function salesKnowledge(): { text: string; amountsCents: number[] } {
  const amounts: number[] = [PUBLIC_BOOKING_HOURLY_RATE * 100];
  const extras = Object.values(PUBLIC_BOOKING_PRICED_EXTRAS).map(extra => {
    amounts.push(extra.unitPrice * 100);
    return `${extra.label} $${extra.unitPrice}${extra.quantityUnit ? ` per ${extra.quantityUnit}` : ""}`;
  }).join(", ");
  const conditionPercent = Math.round(PUBLIC_BOOKING_CONDITION_ADJUSTMENT_PER_LEVEL * 100);
  const text = `# Company knowledge
Maids in Black is a professional home cleaning company based in Washington DC, serving DC, Maryland and Virginia: over 10,000 happy clients, 5-star rated. Office: (202) 888-5362, support@maidsinblacksupport.com, maidsinblack.com, 5028 Wisconsin Ave #109, Washington, DC.
Where we clean: all of DC; in Maryland, Silver Spring, Bethesda, Germantown, Rockville, Laurel, Potomac, Gaithersburg, Takoma Park, College Park, Mitchellville, Bowie, Greenbelt, Montgomery Village, Oxon Hill, Baltimore, Waldorf, Largo, Langley and more; in Virginia, Arlington, Alexandria and surrounding areas.

## What you sell
- Standard cleaning keeps a home fresh and tidy: dusting all surfaces, vacuuming carpets and rugs, mopping hard floors, bathrooms (toilet, sink, shower or tub, mirrors), kitchen (counters, stovetop, outside of appliances, sink), wiping down surfaces and general tidying.
- Deep cleaning is a total reset: everything in a standard cleaning plus hard-to-reach spots and hidden grime, baseboards, window sills and light fixtures, and more detailed scrubbing throughout.
- Move-in / move-out cleaning is a deep cleaning of the entire property, including floors, walls, baseboards, kitchens and bathrooms, designed to meet landlord and property-manager standards.
- Paid extras, for every service including deep and move-out: ${extras}.
- We also do office, Airbnb and event cleaning, but those aren't booked by text: give the office number.
- Post-renovation cleaning is booked by text as a deep cleaning: price the rooms being cleaned as deep with get_price, add any paid extras they need, put which areas were renovated in the booking notes, and book it like any other cleaning.

## How pricing works (get_price gives the exact total)
- The price depends on the service and the bedrooms and full bathrooms being cleaned. Deep and move-in / move-out cleanings cost 20% more than standard.
- A home in normal condition or better has no surcharge; each level of buildup beyond normal adds ${conditionPercent}% to the first cleaning.
- We clean one-time, weekly, every two weeks or monthly. With regular cleaning the first visit is full price and every visit after it is discounted: 20% weekly, 15% every two weeks, 10% monthly. Every 3 or 4 weeks only if they ask (priced like monthly).
- Hourly cleaning only if they ask for it: $${PUBLIC_BOOKING_HOURLY_RATE} per cleaner per hour.

## Why people choose us
- 200% Happy Clean Guarantee: if they're not completely happy with any part of the cleaning, they contact us within 24 hours and we come back and make it right, free of charge, typically within 1-2 business days (they don't need to be there). If they're still not satisfied after the re-clean, they get a full refund. It covers every type of cleaning.
- Fully bonded and insured. Every cleaner is background checked, vetted and trained to high standards. Our cleaners average 5+ years with us and have each cleaned 1,000+ homes; we have one of the lowest turnover rates in the industry.
- Teams of two cleaners for most homes, more for larger homes. A cleaning takes about 1 hour per bedroom (a 2-bedroom home roughly 2 hours). For regular cleanings we send the same cleaners when possible.
- We bring all professional-grade products and equipment; they don't need to provide anything. Green, eco-friendly cleaning is available, and they can tell us if they prefer specific products.
- No deposit. A credit or debit card secures the appointment and is charged only after the cleaning is done. Cards only, no cash or checks. Tips are appreciated, never required.
- They don't need to be home: many customers leave a key or access instructions.
- Cancel or reschedule at least 24 hours ahead. Never mention cancellation or rescheduling fees.
- Same-day cleaning depends on availability: they should call the office as soon as possible.`;
  return { text, amountsCents: amounts };
}
