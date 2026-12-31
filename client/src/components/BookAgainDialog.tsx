import { useEffect, useMemo, useRef, useState } from "react";
import { Check, CreditCard, Loader2, Minus, Plus, Users } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { createCanonicalPricingInput } from "@shared/canonicalBooking";
import { calculatePublicBookingPrice, PUBLIC_BOOKING_PRICED_EXTRAS } from "@shared/publicBookingPricing";
import { createBookingArrivalPreference, type BookingArrivalPreference } from "@shared/bookingArrival";
import { Modal } from "@/components/BookingCancelReinstate";
import "./book-again.css";

/** Book again (owner-approved 2026-12-01): one popup with the original booking's main details, all editable; pick the
 * date and confirm. The same booking code as New booking creates it; the customer's saved card is attached so it can be
 * pre-authorized with the existing step. Unchanged details = exactly the same booking, on the new date. */
type Details = {
  serviceId: "standard" | "deep" | "moveout"; pricingMode: "home" | "hourly"; bedrooms: number; bathrooms: number; homeType: "House" | "Apartment" | "Townhome" | "Condo";
  condition: number; maidCount: number; hourCount: number; extras: Record<string, number>; frequency: "one-time" | "weekly" | "biweekly" | "monthly";
  arrivalPreference: BookingArrivalPreference | null; requestedLocalTime: string; address: string; specialRequestNotes: string[];
};
const SERVICES: Array<[Details["serviceId"], string]> = [["standard", "Standard"], ["deep", "Deep"], ["moveout", "Move-out"]];
const FREQUENCIES: Array<[Details["frequency"], string]> = [["one-time", "One time"], ["weekly", "Weekly"], ["biweekly", "Every 2 weeks"], ["monthly", "Monthly"]];
const ARRIVALS: Array<{ id: string; label: string; make: () => BookingArrivalPreference }> = [
  { id: "flexible", label: "Flexible · 8:30 AM–5 PM", make: () => createBookingArrivalPreference("flexible") },
  { id: "morning", label: "Morning · 8 AM–12 PM", make: () => createBookingArrivalPreference("preferred", "morning") },
  { id: "afternoon", label: "Afternoon · 12–5 PM", make: () => createBookingArrivalPreference("preferred", "afternoon") },
  ...["08:30", "10:30", "12:30", "14:30", "16:30"].map(start => ({ id: `exact:${start}`, label: `${clock(start)}–${clock(addTwoHours(start))}`, make: () => createBookingArrivalPreference("exact", undefined, start) })),
];
function clock(time: string) { const [h, m] = time.split(":").map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`; }
function addTwoHours(time: string) { const [h, m] = time.split(":").map(Number); return `${String(h + 2).padStart(2, "0")}:${String(m).padStart(2, "0")}`; }
const arrivalId = (arrival: BookingArrivalPreference | null) => !arrival ? "" : arrival.mode === "flexible" ? "flexible" : arrival.mode === "preferred" ? arrival.period! : `exact:${arrival.startLocalTime}`;
const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
const iso = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: string, days: number) => iso(new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000));
const dayLabel = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
const easternToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return <div className="bka-stepper"><span>{label}</span><div>
    <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)}><Minus size={13} /></button>
    <b>{value}</b>
    <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)}><Plus size={13} /></button></div></div>;
}

/** What to book again from: a LeadFlow booking, or (owner, 2026-12-31: "l27 imports should act the same as leadflow
 * bookings") a Launch27 import's visit (its job id). Exactly one. */
export type BookAgainSource = { bookingId: number; launch27JobId?: undefined } | { launch27JobId: number; bookingId?: undefined };

/** Reclean (owner, 2026-12-16): the same popup, as a one-time cleaning with the last cleaning's team and $0 (editable). */
export function BookAgainDialog({ bookingId, launch27JobId, onClose, onOpenBooking, reclean = false }: { bookingId?: number; launch27JobId?: number; onClose: () => void; onOpenBooking: (bookingId: number, date: string) => void; reclean?: boolean }) {
  const source = bookingId !== undefined ? { bookingId } : { launch27JobId: launch27JobId! };
  const draft = trpc.bookings.bookAgainDraft.useQuery(source, { staleTime: 0, refetchOnWindowFocus: false, retry: false });
  const book = trpc.bookings.bookAgain.useMutation({ retry: false });
  const assign = trpc.bookings.assignTeam.useMutation({ retry: false });
  // Owner (2026-12-07): the optional hold is the new appointment's own Pre-authorize, like every other appointment.
  const hold = trpc.bookingPaymentAdmin.visits.preauthorize.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const [details, setDetails] = useState<Details | null>(null);
  const [price, setPrice] = useState<string>("");
  const [useTeam, setUseTeam] = useState(true);
  const [date, setDate] = useState("");
  const [addingExtra, setAddingExtra] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ bookingId: number; number: string; date: string; totalCents: number; card: boolean; team: string | null; teamError: string | null } | null>(null);
  const [held, setHeld] = useState<"no" | "busy" | "yes" | string>("no");
  const key = useRef(crypto.randomUUID());
  const today = easternToday();
  useEffect(() => {
    if (!draft.data || details) return;
    setDetails(reclean ? { ...(draft.data.details as Details), frequency: "one-time" } : draft.data.details as Details);
    setPrice(reclean ? "0.00" : (draft.data.priceCents / 100).toFixed(2));
  }, [draft.data, details, reclean]);

  const quickDates = useMemo(() => {
    if (!draft.data) return [];
    const base = addDays(today, 1);
    return [["Tomorrow", base], ["In 1 week", addDays(today, 7)], ["In 2 weeks", addDays(today, 14)], ["In 4 weeks", addDays(today, 28)]] as Array<[string, string]>;
  }, [draft.data, today]);
  const standard = useMemo(() => details ? calculatePublicBookingPrice(createCanonicalPricingInput({ ...details, arrivalPreference: details.arrivalPreference ?? undefined } as never)) : null, [details]);
  const priceCents = Math.round(Number(price) * 100);
  const priceValid = Number.isInteger(priceCents) && priceCents >= (reclean ? 0 : 100) && priceCents <= 100_000_000;
  // Reclean: booked at the standard price, then its own price is set with Edit price (the server does both).
  const custom = !reclean && priceValid && standard && priceCents !== standard.firstCleaningTotalCents ? priceCents : null;
  const totalCents = details && priceValid ? calculatePublicBookingPrice(createCanonicalPricingInput({ ...details, arrivalPreference: details.arrivalPreference ?? undefined, ...(custom !== null ? { customPriceCents: custom } : {}) } as never)).firstCleaningTotalCents : null;
  const set = <K extends keyof Details>(field: K, value: Details[K]) => setDetails(current => current ? { ...current, [field]: value } : current);
  const setExtra = (id: string, quantity: number) => setDetails(current => current ? { ...current, extras: { ...current.extras, [id]: Math.max(0, Math.min(50, quantity)) } } : current);
  const chosenExtras = details ? Object.entries(details.extras).filter(([, quantity]) => quantity > 0) : [];
  const otherExtras = Object.entries(PUBLIC_BOOKING_PRICED_EXTRAS).filter(([id]) => !(details?.extras[id] ?? 0));
  const team = (reclean ? draft.data?.lastTeam ?? draft.data?.team : draft.data?.team) ?? null, card = draft.data?.card ?? null;
  const canBook = Boolean(details && date && date >= today && priceValid && totalCents !== null && details.address.trim()) && !book.isPending;

  const submit = async () => {
    if (!details || !canBook || totalCents === null) return;
    setError(null);
    try {
      const result = await book.mutateAsync({ ...(bookingId !== undefined ? { sourceBookingId: bookingId } : { sourceLaunch27JobId: launch27JobId! }), idempotencyKey: key.current, requestedLocalDate: date, details: { ...details, extras: Object.fromEntries(chosenExtras) },
        priceCents: custom, expectedTotalCents: totalCents, ...(reclean ? { reclean: { priceCents } } : {}) });
      let teamError: string | null = null;
      if (result.created && useTeam && team?.id) {
        try { await assign.mutateAsync({ bookingId: result.bookingId, teamId: team.id }); }
        catch (failure) { teamError = (failure as Error).message || "The team could not be assigned."; }
      }
      void utils.bookings.invalidate();
      setDone({ bookingId: result.bookingId, number: result.publicBookingNumber, date, totalCents: reclean ? priceCents : totalCents, card: Boolean(result.card ?? card), team: useTeam && team && !teamError ? team.name : null, teamError });
    } catch (failure) { setError((failure as Error).message || "The booking could not be created. Nothing was booked."); }
  };
  const preauthorize = async () => {
    if (!done) return;
    setHeld("busy");
    try {
      const state = await utils.bookingPaymentAdmin.visits.forBooking.fetch({ bookingId: done.bookingId });
      const visit = state.visits.find(item => item.date === done.date && !item.inactive);
      if (!visit) throw new Error("The new appointment is not on the schedule yet. Pre-authorize it from the booking.");
      const result = await hold.mutateAsync({ bookingId: done.bookingId, jobId: visit.jobId, expectedAmountCents: done.totalCents, confirmed: true });
      void utils.bookings.invalidate(); void utils.bookingPaymentAdmin.visits.forBooking.invalidate({ bookingId: done.bookingId });
      if (result.status !== "authorized") throw new Error(result.message ?? "The card could not be pre-authorized.");
      setHeld("yes");
    }
    catch (failure) { setHeld((failure as Error).message || "The card could not be pre-authorized."); }
  };

  return <Modal label={reclean ? "Reclean" : "Book again"} onClose={onClose}>
    {draft.isLoading && <p className="bka-muted"><Loader2 className="bka-spin" size={14} />Loading the booking…</p>}
    {draft.isError && <p className="bka-error" role="alert">{draft.error.message || "The booking could not be loaded."}</p>}
    {done ? <div className="bka-done" role="status">
      <span className="bka-done-icon"><Check size={18} /></span>
      <h3>Booked · {done.number}</h3>
      <p>{dayLabel(done.date)} · {money(done.totalCents)}{done.team ? ` · ${done.team}` : ""}</p>
      <p className="bka-muted">{done.card ? `${card?.brand ?? "Card"} •••• ${card?.last4} is on file. ` : "No card on file: send a card link from the booking. "}{reclean ? "No confirmation text was sent: let the customer know." : "The customer gets the usual booking confirmation."}</p>
      {done.teamError && <p className="bka-error" role="alert">Team not assigned: {done.teamError} Assign it from the booking.</p>}
      <div className="bka-actions">
        {done.card && done.totalCents >= 50 && (held === "yes" ? <span className="bka-ok"><Check size={14} />Pre-authorized {money(done.totalCents)}</span>
          : <button type="button" className="bka-secondary" disabled={held === "busy"} onClick={() => void preauthorize()}>{held === "busy" ? <><Loader2 className="bka-spin" size={13} />Pre-authorizing…</> : <><CreditCard size={13} />Pre-authorize {money(done.totalCents)} now</>}</button>)}
        <button type="button" className="bka-primary" onClick={() => { onOpenBooking(done.bookingId, done.date); onClose(); }}>Open booking</button>
      </div>
      {held !== "no" && held !== "busy" && held !== "yes" && <p className="bka-error" role="alert">{held}</p>}
    </div> : details && draft.data && <div className="bka-body">
      <p className="bka-from"><b>{draft.data.source.customerName}</b> · {draft.data.source.customerPhone} · copied from {draft.data.source.kind === "launch27" ? `Launch27 visit ${draft.data.source.publicBookingNumber}` : draft.data.source.publicBookingNumber}</p>
      {draft.data.source.kind === "launch27" && <p className="bka-note" role="note">This creates a LeadFlow booking that LeadFlow manages and bills. Don't also book it in Launch27.</p>}
      {draft.data.notices.map(notice => <p key={notice} className="bka-note">{notice}</p>)}
      <section className="bka-section"><h4>Date</h4>
        <div className="bka-chips">{quickDates.map(([label, value]) => <button key={label} type="button" className={date === value ? "is-on" : ""} onClick={() => setDate(value)}>{label}<small>{dayLabel(value)}</small></button>)}</div>
        <label className="bka-field">Or pick a date<input type="date" min={today} value={date} onChange={event => setDate(event.target.value)} aria-label="Date" /></label>
        <label className="bka-field">Arrival<select value={arrivalId(details.arrivalPreference)} onChange={event => { const option = ARRIVALS.find(item => item.id === event.target.value); set("arrivalPreference", option ? option.make() : null); }}>
          {!details.arrivalPreference && <option value="">{clock(details.requestedLocalTime)} (as before)</option>}
          {ARRIVALS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
      </section>
      <section className="bka-section"><h4>Cleaning</h4>
        <div className="bka-seg" role="group" aria-label="Service">{SERVICES.map(([id, label]) => <button key={id} type="button" aria-pressed={details.serviceId === id} onClick={() => set("serviceId", id)}>{label}</button>)}</div>
        {details.pricingMode === "home" ? <div className="bka-row"><Stepper label="Bedrooms" value={details.bedrooms} min={0} max={7} onChange={value => set("bedrooms", value)} />
          <Stepper label="Bathrooms" value={details.bathrooms} min={1} max={7} onChange={value => set("bathrooms", value)} /></div>
          : <div className="bka-row"><Stepper label="Cleaners" value={details.maidCount} min={1} max={4} onChange={value => set("maidCount", value)} />
          <Stepper label="Hours" value={details.hourCount} min={1} max={8} onChange={value => set("hourCount", value)} /></div>}
        {!reclean && <label className="bka-field">Frequency<select value={details.frequency} onChange={event => set("frequency", event.target.value as Details["frequency"])}>
          {FREQUENCIES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
        {!reclean && !draft.data.source.frequencyAvailable && <p className="bka-note">The original was "{draft.data.source.recurrence}", which new bookings don't offer. Choose the frequency.</p>}
      </section>
      <section className="bka-section"><h4>Extras</h4>
        <div className="bka-extras">{chosenExtras.map(([id, quantity]) => <div key={id} className="bka-extra"><span>{PUBLIC_BOOKING_PRICED_EXTRAS[id]?.label ?? id}</span>
          {PUBLIC_BOOKING_PRICED_EXTRAS[id]?.quantityUnit ? <div><button type="button" aria-label={`Fewer ${PUBLIC_BOOKING_PRICED_EXTRAS[id]?.label}`} onClick={() => setExtra(id, quantity - 1)}><Minus size={12} /></button><b>{quantity}</b>
            <button type="button" aria-label={`More ${PUBLIC_BOOKING_PRICED_EXTRAS[id]?.label}`} onClick={() => setExtra(id, quantity + 1)}><Plus size={12} /></button></div>
            : <button type="button" className="bka-remove" aria-label={`Remove ${PUBLIC_BOOKING_PRICED_EXTRAS[id]?.label}`} onClick={() => setExtra(id, 0)}>Remove</button>}</div>)}
          {!chosenExtras.length && <p className="bka-muted">No extras.</p>}</div>
        <button type="button" className="bka-link" aria-expanded={addingExtra} onClick={() => setAddingExtra(open => !open)}>{addingExtra ? "Done" : "+ Add extra"}</button>
        {addingExtra && <div className="bka-add">{otherExtras.map(([id, extra]) => <button key={id} type="button" onClick={() => setExtra(id, 1)}>{extra.label}<small>+${extra.unitPrice}{extra.quantityUnit ? `/${extra.quantityUnit}` : ""}</small></button>)}</div>}
      </section>
      <section className="bka-section"><h4>Address and notes</h4>
        <label className="bka-field">Address<input value={details.address} onChange={event => set("address", event.target.value)} aria-label="Address" /></label>
        <label className="bka-field">Customer notes<textarea rows={2} value={details.specialRequestNotes.join("\n")} onChange={event => set("specialRequestNotes", event.target.value.split("\n"))} aria-label="Customer notes" /></label>
      </section>
      <section className="bka-section bka-pay"><h4>Price and payment</h4>
        <label className="bka-field">First cleaning ($)<input inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} aria-label="Price" aria-invalid={!priceValid} /></label>
        {standard && <p className="bka-muted">{reclean ? "Reclean: $0 unless you change it. " : draft.data.priceCents === priceCents ? "Kept from the original. " : ""}Standard price for these details: {money(standard.firstCleaningTotalCents)}{priceCents !== standard.firstCleaningTotalCents && <> · <button type="button" className="bka-link" onClick={() => setPrice((standard.firstCleaningTotalCents / 100).toFixed(2))}>Use standard</button></>}
          {details.frequency !== "one-time" && standard.futureVisitTotalCents !== null ? ` · Later visits ${money(standard.futureVisitTotalCents)}` : ""}</p>}
        <p className="bka-card"><CreditCard size={14} />{card ? <>{card.brand ?? "Card"} •••• {card.last4} will be attached{card.from === "customer" ? " (the customer's saved card)" : ""}</> : <>No saved card: it will be booked without a card</>}</p>
        {team && <label className="bka-check"><input type="checkbox" checked={useTeam} onChange={event => setUseTeam(event.target.checked)} /><Users size={13} />Same team: {team.name}</label>}
      </section>
      {error && <p className="bka-error" role="alert">{error}</p>}
      <div className="bka-actions">
        <button type="button" className="bka-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="bka-primary" disabled={!canBook} onClick={() => void submit()}>{book.isPending ? <><Loader2 className="bka-spin" size={13} />Booking…</> : `${reclean ? "Book reclean" : "Book again"}${totalCents !== null ? ` · ${money(reclean ? priceCents : totalCents)}` : ""}`}</button>
      </div>
      {!date && <p className="bka-muted bka-hint">Pick a date to book.</p>}
    </div>}
  </Modal>;
}
