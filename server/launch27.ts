/**
 * Launch27 API Connector
 * Fetches completed bookings for a given date using the Launch27 REST API.
 * Auth: Bearer JWT stored in LAUNCH27_BEARER_TOKEN env variable.
 * Base URL: https://{LAUNCH27_SUBDOMAIN}.launch27.com
 */

import { ENV } from "./_core/env";

export interface Launch27Team {
  id: number;
  title: string;       // e.g. "Team Solange"
  share: number;       // pay percentage, e.g. 55 = 55%
  bgColor: string;     // team color for UI badges
}

export interface Launch27Booking {
  id: number;
  phone: string; // e.g. "+1 202 384 3991"
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  serviceDate: string; // ISO 8601, e.g. "2026-03-15T12:30:00Z"
  frequency: string; // e.g. "Monthly (10%OFF)"
  address: string; // full address string
  city: string;
  state: string;
  zip: string;
  totalRevenue: number; // summary.total (after discounts/tips)
  baseRevenue: number;  // summary.revenue (before tip)
  bookingStatus: string; // "assigned", "completed", "cancelled"
  completed: boolean;
  teams: Launch27Team[]; // assigned teams with pay share %
  serviceNames: string[]; // e.g. ["1 bedroom"]
  bedrooms: number | null;   // parsed from serviceNames (e.g. "2 bedrooms" → 2)
  bathrooms: number | null;  // summed from pricing_parameters entries with name containing "Bathroom"
  extras: string[];          // internal extra keys, e.g. ["clean_inside_oven", "green_cleaning"]
  customerNotes: string;
  staffNotes: string;
  requestedTeam: string | null;
  // Payment / card status
  hasStripeCard: boolean;
  stripeCustomerId: string | null;
  paymentBrand: string | null;
  paymentLast4: string | null;
  chargesOnHoldCents: number;   // sum of onhold charges in cents (L27 dollars × 100)
  chargesOutstandingCents: number; // outstanding balance in cents
  /** Only when asked for ({ pricingParameters: true }, the booking migration preview): the services' pricing parameters
   * as Launch27 sends them (name and quantity), e.g. the hours and cleaners of an hourly service. Read only. */
  pricingParameters?: Array<{ name: string; quantity: number }>;
}
export interface Launch27SyncResult {
  date: string;
  fetched: number;
  bookings: Launch27Booking[];
  error?: string;
}

/**
 * Maps L27 extra IDs to our internal extra keys.
 * IDs confirmed from live API response on 2026-07-05.
 */
const L27_EXTRA_ID_TO_KEY: Record<number, string> = {
  74:  "clean_finished_basement",
  76:  "green_cleaning",
  79:  "clean_inside_cabinets",
  80:  "clean_inside_empty_fridge",
  81:  "clean_inside_full_fridge",
  82:  "clean_inside_oven",
  83:  "clean_interior_windows",
  84:  "move_in_move_out",
  85:  "two_hours_organizing",
  86:  "load_of_laundry",
  87:  "i_have_pets",
  88:  "wipe_walls",
  89:  "sweep_garage",
  90:  "balcony_sweep",
  91:  "home_concierge",
  92:  "same_day_booking",
  93:  "clean_inside_microwave",
  94:  "shed_pool_house",
  95:  "wash_dishes",
  96:  "pool_deck",
};

function slugifyLaunch27Extra(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const L27_EXTRA_KEYS = new Set(Object.values(L27_EXTRA_ID_TO_KEY));

/** Normalize Launch27 extra payloads without silently dropping unknown items. */
export function normalizeLaunch27Extras(value: unknown): string[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      parsed = [parsed];
    }
  }
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? Object.values(parsed)
      : [];
  const extras: string[] = [];
  for (const item of items) {
    const candidate = item && typeof item === "object"
      ? item as { id?: unknown; name?: unknown; label?: unknown; title?: unknown }
      : null;
    const id = candidate?.id;
    const numericId = typeof id === "number" ? id : Number(id);
    const knownKey = Number.isFinite(numericId) ? L27_EXTRA_ID_TO_KEY[numericId] : undefined;
    const rawName = candidate?.name ?? candidate?.label ?? candidate?.title;
    const name = typeof rawName === "string" ? slugifyLaunch27Extra(rawName) : "";
    const rawString = typeof item === "string" ? slugifyLaunch27Extra(item) : "";
    const key = knownKey || name || rawString || (Number.isFinite(numericId) ? `launch27_extra_${numericId}` : "");
    if (key && !extras.includes(key)) extras.push(key);
  }
  return extras;
}

export function normalizeLaunch27PricingExtras(value: unknown): string[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const candidate = item as { id?: unknown; name?: unknown; label?: unknown; title?: unknown };
    const numericId = typeof candidate.id === "number" ? candidate.id : Number(candidate.id);
    const knownKey = Number.isFinite(numericId) ? L27_EXTRA_ID_TO_KEY[numericId] : undefined;
    if (knownKey) return [knownKey];
    const rawName = candidate.name ?? candidate.label ?? candidate.title;
    if (typeof rawName !== "string") return [];
    const key = slugifyLaunch27Extra(rawName);
    return L27_EXTRA_KEYS.has(key) ? [key] : [];
  });
}

function getBaseUrl(): string {
  const subdomain = ENV.launch27Subdomain || "maidsinblack";
  return `https://${subdomain}.launch27.com`;
}

function getBearer(): string {
  const token = ENV.launch27BearerToken;
  if (!token) throw new Error("LAUNCH27_BEARER_TOKEN env variable is not set");
  return token;
}

/** The name and quantity of every pricing parameter of a booking's services (Launch27 may send the list as JSON text). */
export function launch27PricingParameters(services: unknown): Array<{ name: string; quantity: number }> {
  const out: Array<{ name: string; quantity: number }> = [];
  for (const service of Array.isArray(services) ? services : []) {
    let list: unknown = (service as { pricing_parameters?: unknown } | null)?.pricing_parameters;
    if (typeof list === "string") { try { list = JSON.parse(list); } catch { list = []; } }
    for (const item of Array.isArray(list) ? list : []) {
      const name = (item as { name?: unknown } | null)?.name;
      const quantity = Number((item as { quantity?: unknown } | null)?.quantity);
      if (typeof name === "string" && name.trim() && Number.isFinite(quantity)) out.push({ name: name.trim(), quantity });
    }
  }
  return out;
}

/**
 * Fetch all completed bookings for a specific date (YYYY-MM-DD).
 * Handles pagination automatically (20 per page).
 */
export async function getCompletedBookingsForDate(
  date: string,
  opts?: { includeAll?: boolean; request?: typeof fetch; pricingParameters?: boolean } // includeAll: fetch all bookings (assigned + completed), not just completed
): Promise<Launch27SyncResult> {
  const baseUrl = getBaseUrl();
  const bearer = getBearer();

  const allBookings: Launch27Booking[] = [];
  let offset = 0;
  const limit = 20;

  while (true) {
    const params = new URLSearchParams({
      from: date,
      to: date,
      // When includeAll=true, don't filter by completed — fetch all statuses
      ...(opts?.includeAll ? {} : { options: "completed,exclude_forecasted" }),
      limit: String(limit),
      offset: String(offset),
      sort: "asc",
    });

    const url = `${baseUrl}/v1/staff/bookings?${params.toString()}`;

    let response: Response;
    try {
      response = await (opts?.request ?? fetch)(url, {
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      });
    } catch (err) {
      return {
        date,
        fetched: 0,
        bookings: [],
        error: `Network error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (!response.ok) {
      const body = await response.text();
      return {
        date,
        fetched: 0,
        bookings: [],
        error: `Launch27 API error ${response.status}: ${body.substring(0, 200)}`,
      };
    }

    const raw = await response.json() as RawBooking[];
    if (!Array.isArray(raw) || raw.length === 0) break;
    for (const b of raw) {
      // Parse extras across all services. Keep unknown IDs/names instead of silently dropping them.
      const extras: string[] = [];
      for (const svc of b.services ?? []) {
        for (const key of normalizeLaunch27Extras(svc.extras)) {
          if (!extras.includes(key)) extras.push(key);
        }
        // Launch27 also returns some add-ons (including fridge/basement options)
        // as pricing parameters. Do not treat bedroom/bathroom sizing parameters
        // as extras; only accept IDs and names from the known extra catalog here.
        for (const key of normalizeLaunch27PricingExtras(svc.pricing_parameters)) {
          if (!extras.includes(key)) extras.push(key);
        }
      }

      allBookings.push({
        id: b.id,
        phone: b.phone ?? "",
        firstName: b.user?.first_name ?? "",
        lastName: b.user?.last_name ?? "",
        fullName: b.user?.name ?? `${b.user?.first_name ?? ""} ${b.user?.last_name ?? ""}`.trim(),
        email: b.user?.email ?? "",
        serviceDate: b.service_date ?? date,
        frequency: b.frequency?.name ?? "",
        address: b.address?.full_address ?? "",
        city: b.address?.city ?? "",
        state: b.address?.state ?? "",
        zip: b.address?.zip ?? "",
        totalRevenue: b.summary?.total ?? 0,
        baseRevenue: b.summary?.revenue ?? 0,
        bookingStatus: b.booking_status ?? "assigned",
        completed: b.completed ?? false,
        teams: (b.teams ?? []).map((t) => ({
          id: t.id,
          title: t.title,
          share: t.share ?? 0,
          bgColor: t.bg_color ?? "#888888",
        })),
        serviceNames: (b.services ?? []).map((s) => s.name),
        bedrooms: (() => {
          // Parse bedroom count from service name, e.g. "1 bedroom" → 1, "2 bedrooms" → 2
          for (const svc of b.services ?? []) {
            const m = svc.name?.match(/(\d+)\s*bedroom/i);
            if (m) return parseInt(m[1], 10);
          }
          return null;
        })(),
        bathrooms: (() => {
          // Sum bathroom quantities from pricing_parameters across all services
          let total = 0;
          for (const svc of b.services ?? []) {
            for (const pp of svc.pricing_parameters ?? []) {
              if (pp.name?.toLowerCase().includes('bathroom')) {
                total += pp.quantity ?? 0;
              }
            }
          }
          return total > 0 ? total : null;
        })(),
        extras,
        customerNotes: b.customer_notes ?? "",
        staffNotes: b.staff_notes ?? "",
        requestedTeam: b.preferred_cleaner?.name ?? null,
        // Payment / card status (defensive — L27 may return null for any of these)
        hasStripeCard: b.user?.is_stripe_card === true,
        stripeCustomerId: b.user?.stripe_customer_id ?? null,
        paymentBrand: b.payment_method_info?.brand ?? null,
        paymentLast4: b.payment_method_info?.last4 ?? null,
        chargesOnHoldCents: Math.round(
          (b.charges?.onhold ?? []).reduce((sum: number, c: any) => sum + Number(c.amount ?? 0), 0) * 100
        ),
        chargesOutstandingCents: Math.round((b.charges?.outstanding ?? 0) * 100),
        // Same request, nothing new fetched: added only for the booking migration (every other caller gets exactly what it got before).
        ...(opts?.pricingParameters ? { pricingParameters: launch27PricingParameters(b.services) } : {}),
      });
    }

    if (raw.length < limit) break; // last page
    offset += limit;
  }

  return {
    date,
    fetched: allBookings.length,
    bookings: allBookings,
  };
}

// ---- Raw API types ----

interface RawBooking {
  id: number;
  phone: string;
  user: {
    id: number;
    email: string;
    first_name: string;
    last_name: string;
    name: string;
  };
  service_date: string;
  frequency: {
    id: number;
    name: string;
  };
  address: {
    full_address: string;
    street: string;
    city: string;
    state: string;
    zip: string;
  };
  summary: {
    services: number;
    pricing_parameters?: number;
    extras: number;
    discount: number;
    adjustment?: number;
    revenue: number;
    tip?: number;
    total: number;
  };
  booking_status: string;
  completed: boolean;
  teams?: Array<{
    id: number;
    title: string;
    share: number;
    bg_color: string;
    fg_color: string;
    image: string | null;
  }>;
  services?: Array<{
    id: number;
    name: string;
    price: number;
    extras: unknown;
    pricing_parameters?: Array<{
      id: number;
      type: string;
      name: string;
      quantity: number;
      price: number;
      total: number;
    }>;
  }>;
  customer_notes?: string;
  staff_notes?: string;
  preferred_cleaner?: { id: number; name: string } | null;
}

// ── Charge data types ─────────────────────────────────────────────────────────
export interface L27ChargeEntry {
  id: number;
  transactionId: string;
  amountCents: number;
  cardLast4: string | null;
  description: string;
  status: string;
  chargedDate: string;
}

export interface L27BookingCharges {
  bookingId: number;
  customerName: string;
  serviceDate: string;
  charged: L27ChargeEntry[];
  refunded: L27ChargeEntry[];
  outstandingCents: number;
  totalChargedCents: number;
  totalRefundedCents: number;
}

export interface L27ChargesResult {
  date: string;
  bookings: L27BookingCharges[];
  error?: string;
}

/**
 * Fetch charge data for all completed bookings on a specific date.
 * Returns charged, refunded, and outstanding per booking.
 * Live L27 API call — not cached — so data is always current.
 */
export async function getChargesForDate(date: string): Promise<L27ChargesResult> {
  const baseUrl = getBaseUrl();
  const bearer = getBearer();
  const allBookings: L27BookingCharges[] = [];
  let offset = 0;
  const limit = 20;

  type RawChargeEntry = {
    id: number;
    transaction_id?: string;
    amount?: number;
    payment_method_info?: { text?: string };
    description?: string;
    status?: string;
    charged_date?: string;
  };
  type RawChargesBooking = {
    id: number;
    user?: { name?: string };
    service_date?: string;
    charges?: {
      charged?: RawChargeEntry[];
      refunded?: RawChargeEntry[];
      outstanding?: number;
    };
  };

  while (true) {
    const params = new URLSearchParams({
      from: date,
      to: date,
      limit: String(limit),
      offset: String(offset),
      sort: "asc",
    });
    const url = `${baseUrl}/v1/staff/bookings?${params.toString()}`;
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      });
    } catch (err) {
      return { date, bookings: [], error: `Network error: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (!response.ok) {
      const body = await response.text();
      return { date, bookings: [], error: `L27 API error ${response.status}: ${body.substring(0, 200)}` };
    }
    const raw = await response.json() as RawChargesBooking[];
    if (!Array.isArray(raw) || raw.length === 0) break;

    for (const b of raw) {
      const charges = b.charges ?? {};
      const mapEntry = (c: RawChargeEntry): L27ChargeEntry => ({
        id: c.id,
        transactionId: c.transaction_id ?? "",
        amountCents: Math.round(Number(c.amount ?? 0) * 100),
        cardLast4: c.payment_method_info?.text ?? null,
        description: c.description ?? "",
        status: c.status ?? "",
        chargedDate: c.charged_date ?? "",
      });
      const charged = (charges.charged ?? []).map(mapEntry);
      const refunded = (charges.refunded ?? []).map(mapEntry);
      allBookings.push({
        bookingId: b.id,
        customerName: b.user?.name ?? "Unknown",
        serviceDate: b.service_date ?? date,
        charged,
        refunded,
        outstandingCents: Math.round(Number(charges.outstanding ?? 0) * 100),
        totalChargedCents: charged.reduce((s, c) => s + c.amountCents, 0),
        totalRefundedCents: refunded.reduce((s, c) => s + c.amountCents, 0),
      });
    }
    if (raw.length < limit) break;
    offset += limit;
  }
  return { date, bookings: allBookings };
}
