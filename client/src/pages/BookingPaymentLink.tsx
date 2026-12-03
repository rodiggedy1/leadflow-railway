/**
 * /add-payment/:token — booking payment link (owner-approved 2026-12-03).
 * The customer adds a card, Apple Pay or Google Pay to their existing booking. Nothing is charged here.
 * Same look as the /pay card page. Card data never reaches LeadFlow: Stripe Elements only.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "wouter";
import { loadStripe } from "@stripe/stripe-js";
import { CardElement, Elements, ExpressCheckoutElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { trpc } from "@/lib/trpc";
import { CARD_ELEMENT_OPTIONS } from "@/components/useStripeCardSetup";
import { BOOKING_PAYMENT_CONSENT_TEXT } from "@shared/bookingPayment";

const STRIPE_PK = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined;
const T = { ink: "#111827", muted: "#667085", line: "#ece7df", cream: "#faf7f1", orange: "#ff6b1a", green: "#0f7a55", red: "#b42318",
  shadow: "0 34px 90px rgba(17,24,39,.13)" };
const serif = { fontFamily: "'Playfair Display', Georgia, serif" };
const card = { background: "rgba(255,255,255,0.94)", border: "1px solid rgba(255,255,255,0.62)", boxShadow: T.shadow };
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const longDate = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
const consentLine = `By saving a payment method, ${BOOKING_PAYMENT_CONSENT_TEXT.replace("I authorize", "you authorize").replace("My card", "your card").replace("I may", "you may")}`;

type Saved = { cardBrand: string; cardLast4: string };
type Booking = { token: string; customerName: string; amountCents: number; nextCleaningDate: string | null };

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen px-4 py-8 sm:py-14" style={{ background: `linear-gradient(180deg, ${T.cream}, #ffffff)` }}>
    <div className="mx-auto w-full max-w-[460px]">
      <div className="text-center mb-6">
        <div className="text-[13px] font-extrabold tracking-[0.18em] uppercase" style={{ color: T.orange }}>Maids in Black</div>
      </div>
      {children}
      <p className="text-center text-[12px] mt-6" style={{ color: T.muted }}>🔒 Secured by <b>Stripe</b>. No one on our team sees your card number.</p>
    </div>
  </div>;
}

function Message({ title, body, tone = T.ink }: { title: string; body: string; tone?: string }) {
  return <div className="rounded-[28px] p-7 text-center" style={card}>
    <h1 className="text-[24px] mb-2 tracking-tight" style={{ ...serif, color: tone }}>{title}</h1>
    <p className="text-[15px] leading-relaxed" style={{ color: T.muted }}>{body}</p>
  </div>;
}

function Done({ name, saved }: { name: string; saved: Saved | null }) {
  return <div className="rounded-[28px] p-7 text-center" style={card}>
    <div className="text-[44px] mb-2" aria-hidden="true">✅</div>
    <h1 className="text-[26px] mb-2 tracking-tight" style={{ ...serif, color: T.ink }}>{name ? `You're all set, ${name}!` : "You're all set!"}</h1>
    <p className="text-[15px] leading-relaxed mb-4" style={{ color: T.muted }}>Your payment method is saved to your booking. Nothing was charged today.</p>
    {saved?.cardLast4 ? <div className="rounded-[16px] px-4 py-3 text-[14px] font-bold" style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534" }}>
      {saved.cardBrand ? saved.cardBrand[0].toUpperCase() + saved.cardBrand.slice(1) : "Card"} ending in {saved.cardLast4}</div> : null}
  </div>;
}

/** Apple Pay / Google Pay (shown only when the customer's device supports them). */
function Wallets({ booking, agreed, onNeedConsent, onSaved }: { booking: Booking; agreed: boolean; onNeedConsent: () => void; onSaved: (saved: Saved) => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const startSetup = trpc.bookingPaymentLink.startSetup.useMutation();
  const confirm = trpc.bookingPaymentLink.confirm.useMutation();
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const deferred = booking.amountCents > 0 && booking.nextCleaningDate ? { applePay: { deferredPaymentRequest: {
    paymentDescription: "Maids in Black cleaning service", managementURL: "https://maidsinblack.com/",
    deferredBilling: { amount: booking.amountCents, label: "Cleaning service", deferredPaymentDate: new Date(`${booking.nextCleaningDate}T12:00:00`) } } } } : {};
  return <div style={{ display: available ? "block" : "none" }}>
    <ExpressCheckoutElement
      options={{ buttonHeight: 46, buttonTheme: { applePay: "black", googlePay: "black" }, buttonType: { applePay: "book", googlePay: "book" },
        layout: { maxColumns: 1, maxRows: 2, overflow: "never" },
        paymentMethods: { applePay: "always", googlePay: "always", amazonPay: "never", klarna: "never", link: "never", paypal: "never" }, ...deferred }}
      onReady={event => setAvailable(Boolean(event.availablePaymentMethods?.applePay || event.availablePaymentMethods?.googlePay))}
      onClick={event => { if (!agreed) { onNeedConsent(); return; } setError(""); event.resolve(); }}
      onConfirm={async event => {
        if (busy.current || !stripe || !elements) { event.paymentFailed({ reason: "fail" }); return; }
        busy.current = true;
        try {
          const submitted = await elements.submit();
          if (submitted.error) throw new Error(submitted.error.message);
          const { clientSecret } = await startSetup.mutateAsync({ token: booking.token });
          const result = await stripe.confirmSetup({ elements, clientSecret, redirect: "if_required",
            confirmParams: { return_url: window.location.href, payment_method_data: { billing_details: { name: booking.customerName } } } });
          if (result.error) throw new Error(result.error.message);
          const paymentMethodId = result.setupIntent?.payment_method;
          if (typeof paymentMethodId !== "string") throw new Error("Stripe didn't return a payment method. Please try again.");
          onSaved(await confirm.mutateAsync({ token: booking.token, paymentMethodId }));
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "That didn't work. Please try again or use a card.";
          event.paymentFailed({ reason: "fail", message });
          setError(message);
        } finally { busy.current = false; }
      }}
      onLoadError={() => setAvailable(false)} />
    {error ? <p className="text-[13px] mt-2" role="alert" style={{ color: T.red }}>{error}</p> : null}
    <div className="flex items-center gap-3 my-5 text-[12px] font-bold uppercase tracking-wider" style={{ color: T.muted }}>
      <span className="flex-1 h-px" style={{ background: T.line }} />or pay with card<span className="flex-1 h-px" style={{ background: T.line }} /></div>
  </div>;
}

function CardForm({ booking, agreed, onNeedConsent, onSaved }: { booking: Booking; agreed: boolean; onNeedConsent: () => void; onSaved: (saved: Saved) => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const startSetup = trpc.bookingPaymentLink.startSetup.useMutation();
  const confirm = trpc.bookingPaymentLink.confirm.useMutation();
  const [name, setName] = useState(booking.customerName);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!agreed) { onNeedConsent(); return; }
    const element = elements?.getElement(CardElement);
    if (!stripe || !element || saving) return;
    setSaving(true);
    setError("");
    try {
      const { clientSecret } = await startSetup.mutateAsync({ token: booking.token });
      const { setupIntent, error: stripeError } = await stripe.confirmCardSetup(clientSecret, { payment_method: { card: element, billing_details: { name: name.trim() || booking.customerName } } });
      if (stripeError) throw new Error(stripeError.message ?? "Card declined. Please try a different card.");
      const paymentMethodId = typeof setupIntent?.payment_method === "string" ? setupIntent.payment_method : setupIntent?.payment_method?.id;
      if (!paymentMethodId) throw new Error("Something went wrong. Please try again.");
      onSaved(await confirm.mutateAsync({ token: booking.token, paymentMethodId }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong. Please try again.");
      setSaving(false);
    }
  };
  return <form onSubmit={submit}>
    <label className="block text-[13px] font-bold mb-1.5" style={{ color: T.ink }} htmlFor="bpl-name">Name on card</label>
    <input id="bpl-name" className="w-full rounded-[14px] px-4 py-3 text-[15px] mb-4 outline-none" style={{ border: `1px solid ${T.line}`, background: "#fff" }}
      value={name} onChange={event => setName(event.target.value)} autoComplete="cc-name" />
    <label className="block text-[13px] font-bold mb-1.5" style={{ color: T.ink }}>Card</label>
    <div className="rounded-[14px] px-4 py-3.5 mb-4" style={{ border: `1px solid ${T.line}`, background: "#fff" }}><CardElement options={CARD_ELEMENT_OPTIONS} /></div>
    {error ? <p className="text-[13px] mb-3" role="alert" style={{ color: T.red }}>{error}</p> : null}
    <button type="submit" disabled={!stripe || saving} className="w-full rounded-full py-3.5 text-[16px] font-extrabold text-white disabled:opacity-60"
      style={{ background: `linear-gradient(135deg, ${T.orange}, #f97316)` }}>{saving ? "Saving…" : "Save card"}</button>
  </form>;
}

export default function BookingPaymentLink() {
  const { token = "" } = useParams<{ token: string }>();
  const stripePromise = useMemo(() => (STRIPE_PK ? loadStripe(STRIPE_PK) : null), []);
  const link = trpc.bookingPaymentLink.open.useQuery({ token }, { retry: false, refetchOnWindowFocus: false, enabled: token.length > 0 });
  const [agreed, setAgreed] = useState(false);
  const [consentHint, setConsentHint] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const consentRef = useRef<HTMLLabelElement>(null);
  useEffect(() => { if (agreed) setConsentHint(false); }, [agreed]);
  const needConsent = () => { setConsentHint(true); consentRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); };

  if (link.isLoading) return <Shell><Message title="One moment…" body="Loading your booking." /></Shell>;
  if (link.error || !link.data) return <Shell><Message title="This link isn't working" body={link.error?.message ?? "Please ask us for a new link."} tone={T.red} /></Shell>;
  const data = link.data;
  if (saved || data.status === "done") return <Shell><Done name={data.customerFirstName} saved={saved ?? (data.status === "done" && data.card ? { cardBrand: data.card.brand ?? "", cardLast4: data.card.last4 } : null)} /></Shell>;
  if (!stripePromise) return <Shell><Message title="Payments are unavailable" body="Please contact us and we'll help you add your card." tone={T.red} /></Shell>;
  const booking: Booking = { token, customerName: data.customerName, amountCents: data.amountCents, nextCleaningDate: data.nextCleaningDate };

  return <Shell>
    <div className="rounded-[28px] p-6 sm:p-7" style={card}>
      <h1 className="text-[26px] leading-tight mb-2 tracking-tight" style={{ ...serif, color: T.ink }}>
        {data.reason === "expired" ? "Update your payment method" : "Add a payment method"}</h1>
      <p className="text-[15px] leading-relaxed mb-5" style={{ color: T.muted }}>
        Hi {data.customerFirstName || "there"}! {data.reason === "expired" ? "The card on your booking has expired." : "Your booking needs a payment method on file."} You are <b>not charged today</b>; we charge only after your cleaning is done.</p>
      <div className="rounded-[18px] px-4 py-3 mb-6 text-[14px]" style={{ background: T.cream, border: `1px solid ${T.line}`, color: T.ink }}>
        <div className="font-bold">Booking {data.publicBookingNumber}</div>
        {data.nextCleaningDate ? <div>Next cleaning: {longDate(data.nextCleaningDate)}</div> : null}
        <div style={{ color: T.muted }}>{data.address}</div>
        {data.amountCents > 0 ? <div style={{ color: T.muted }}>Cleaning price: {money(data.amountCents)}</div> : null}
      </div>
      <label ref={consentRef} className="flex gap-3 items-start rounded-[16px] p-3 mb-5 text-[13px] leading-relaxed cursor-pointer"
        style={{ border: `1px solid ${consentHint ? T.red : T.line}`, background: consentHint ? "#fef3f2" : "#fff", color: T.ink }}>
        <input type="checkbox" className="mt-1" checked={agreed} onChange={event => setAgreed(event.target.checked)} />
        <span>{consentLine}{consentHint ? <b className="block mt-1" style={{ color: T.red }}>Please check this box first.</b> : null}</span>
      </label>
      <Elements stripe={stripePromise} options={{ mode: "setup", currency: "usd", setupFutureUsage: "off_session", allowedPaymentMethodTypes: ["card"] }}>
        <Wallets booking={booking} agreed={agreed} onNeedConsent={needConsent} onSaved={setSaved} />
      </Elements>
      <Elements stripe={stripePromise}>
        <CardForm booking={booking} agreed={agreed} onNeedConsent={needConsent} onSaved={setSaved} />
      </Elements>
    </div>
  </Shell>;
}
