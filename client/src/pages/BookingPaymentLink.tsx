/**
 * /add-payment/:token — booking payment link (owner-approved 2026-12-03).
 * The same page design as the /pay card link (CardAuth), with the payment box offering Card, Google Pay and Apple Pay.
 * The payment method is saved to the customer's existing booking. Nothing is charged. Stripe Elements only.
 */
import { useMemo, useRef, useState } from "react";
import { useParams } from "wouter";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { CardElement, Elements, ExpressCheckoutElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { trpc } from "@/lib/trpc";
import { CARD_ELEMENT_OPTIONS } from "@/components/useStripeCardSetup";
import { BOOKING_PAYMENT_CONSENT_TEXT } from "@shared/bookingPayment";
import { BoardingPass, CardAuthInner, T, TokenError } from "./CardAuth";

const STRIPE_PK = (import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined) ?? "";
// The booking consent exactly as it is recorded, in the customer's own voice.
const consentLine = BOOKING_PAYMENT_CONSENT_TEXT;
type Method = "card" | "google_pay" | "apple_pay";
const METHODS: Array<{ id: Method; label: string }> = [{ id: "card", label: "Card" }, { id: "google_pay", label: "Google Pay" }, { id: "apple_pay", label: "Apple Pay" }];
type Saved = { cardBrand: string; cardLast4: string };
type Booking = { token: string; customerName: string; amountCents: number; nextCleaningDate: string | null };
const longDate = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const boxStyle = { background: "rgba(255,255,255,0.92)", border: "1px solid rgba(255,255,255,0.62)", backdropFilter: "blur(30px)", boxShadow: T.shadow };
const fieldStyle = { height: "54px", borderColor: "#dfe5ee", color: T.ink, fontSize: "15px" };
const ctaStyle = { height: "60px", background: "linear-gradient(180deg,#ff7c27,#ff6411)", boxShadow: "0 18px 36px rgba(249,115,22,.32)" };

function Spinner({ text }: { text: string }) {
  return <div className="min-h-screen flex items-center justify-center" style={{ background: T.cream }}>
    <div className="flex flex-col items-center gap-3">
      <svg className="animate-spin w-10 h-10" style={{ color: T.orange }} viewBox="0 0 24 24" fill="none">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
      </svg>
      <p className="font-bold text-sm" style={{ color: T.muted }}>{text}</p>
    </div>
  </div>;
}

/** Same look as the /pay success screen, without promising a confirmation text (none is sent). */
function Done({ name, saved }: { name: string; saved: Saved | null }) {
  const brand = saved?.cardBrand ? saved.cardBrand[0].toUpperCase() + saved.cardBrand.slice(1) : "Card";
  return <div className="rounded-[32px] p-8 text-center" style={boxStyle}>
    <div className="flex justify-center mb-5">
      <svg className="w-20 h-20" viewBox="0 0 80 80"><circle cx="40" cy="40" r="38" fill="#f0fdf4" stroke="#22c55e" strokeWidth="3" />
        <polyline points="22,42 34,54 58,28" fill="none" stroke="#22c55e" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </div>
    <h2 className="text-[28px] mb-2 tracking-tight" style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink }}>{name ? `You're all set, ${name}!` : "You're all set!"}</h2>
    <p className="text-[15px] leading-relaxed mb-5" style={{ color: T.muted }}>Your payment method is saved to your booking. No charge today — you'll only be billed after your cleaning is completed.</p>
    {saved?.cardLast4 ? <div className="rounded-[18px] px-4 py-3 text-[13px] font-bold mb-4" style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534" }}>💳 {brand} ending in {saved.cardLast4}</div> : null}
    <div className="inline-flex gap-2 items-center px-4 py-2 rounded-full text-sm font-extrabold" style={{ background: "#fff7ed", color: "#9a3412" }}>
      Secured by <span className="font-black tracking-tight ml-1">Stripe</span></div>
  </div>;
}

function ErrorNote({ text }: { text: string }) {
  return <div className="mt-3 rounded-[12px] px-4 py-3 text-[13px] font-bold" role="alert" style={{ background: "#fef2f2", border: "1px solid #fecaca", color: "#dc2626" }}>{text}</div>;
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
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong. Please try again.");
      setSaving(false);
    }
  };
  return <form onSubmit={submit}>
    <label className="block text-[13px] font-bold mb-2" style={{ color: T.ink }} htmlFor="bpl-name">Name on card</label>
    <input id="bpl-name" required className="w-full px-4 rounded-[16px] border text-[15px] bg-white outline-none transition" style={fieldStyle}
      placeholder="Name on card" value={name} onChange={event => setName(event.target.value)} autoComplete="cc-name" />
    <label className="block text-[13px] font-bold mt-4 mb-2" style={{ color: T.ink }}>Card details</label>
    <div className="w-full px-4 rounded-[16px] border bg-white transition" style={{ height: "54px", borderColor: "#dfe5ee", display: "flex", alignItems: "center" }}>
      <CardElement options={CARD_ELEMENT_OPTIONS} className="w-full" />
    </div>
    {error ? <ErrorNote text={error} /> : null}
    <TrustGrid />
    <button type="submit" disabled={saving || !stripe}
      className="w-full border-0 rounded-[18px] text-white font-black text-[17px] cursor-pointer transition-all duration-200 disabled:opacity-60 disabled:cursor-not-allowed" style={ctaStyle}>
      {saving ? "Saving…" : "Save My Card →"}</button>
  </form>;
}

/** One wallet button (Google Pay or Apple Pay), the same Stripe button as the booking page. */
function WalletButton({ wallet, booking, agreed, onNeedConsent, onSaved }: { wallet: "google_pay" | "apple_pay"; booking: Booking; agreed: boolean; onNeedConsent: () => void; onSaved: (saved: Saved) => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const startSetup = trpc.bookingPaymentLink.startSetup.useMutation();
  const confirm = trpc.bookingPaymentLink.confirm.useMutation();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const label = wallet === "apple_pay" ? "Apple Pay" : "Google Pay";
  const other = wallet === "apple_pay" ? "Google Pay" : "Apple Pay";
  const deferred = wallet === "apple_pay" && booking.amountCents > 0 && booking.nextCleaningDate ? { applePay: { deferredPaymentRequest: {
    paymentDescription: "Maids in Black cleaning service", managementURL: "https://maidsinblack.com/",
    deferredBilling: { amount: booking.amountCents, label: "Cleaning service", deferredPaymentDate: new Date(`${booking.nextCleaningDate}T12:00:00`) } } } } : {};
  return <div>
    {available === false ? <div className="rounded-[16px] px-4 py-4 text-[14px] text-center" style={{ background: "#fafafa", border: "1px solid #ececec", color: T.muted }}>
      {label} isn't available on this phone or browser. You can use Card or {other} instead.</div> : null}
    <div style={{ display: available === false ? "none" : "block", minHeight: 48 }}>
      <ExpressCheckoutElement
        options={{ buttonHeight: 54, buttonTheme: { applePay: "black", googlePay: "black" }, buttonType: { applePay: "book", googlePay: "book" },
          layout: { maxColumns: 1, maxRows: 1, overflow: "never" }, paymentMethodOrder: [wallet],
          paymentMethods: { applePay: wallet === "apple_pay" ? "always" : "never", googlePay: wallet === "google_pay" ? "always" : "never",
            amazonPay: "never", klarna: "never", link: "never", paypal: "never" }, ...deferred }}
        onReady={event => setAvailable(wallet === "apple_pay" ? event.availablePaymentMethods?.applePay === true : event.availablePaymentMethods?.googlePay === true)}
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
            if (typeof paymentMethodId !== "string") throw new Error(`${label} didn't return a payment method. Please try again.`);
            onSaved(await confirm.mutateAsync({ token: booking.token, paymentMethodId }));
            window.scrollTo({ top: 0, behavior: "smooth" });
          } catch (cause) {
            const message = cause instanceof Error ? cause.message : `${label} couldn't be saved. Please try again or use Card.`;
            event.paymentFailed({ reason: "fail", message });
            setError(message);
          } finally { busy.current = false; }
        }}
        onLoadError={() => setAvailable(false)} />
    </div>
    {error ? <ErrorNote text={error} /> : null}
    <TrustGrid />
  </div>;
}

function TrustGrid() {
  return <div className="grid grid-cols-3 gap-2 my-5">
    {[{ title: "No deposit", sub: "Charged after" }, { title: "Encrypted", sub: "Stripe secure" }, { title: "Guaranteed", sub: "We stand behind it" }].map(item =>
      <div key={item.title} className="rounded-[14px] p-3 text-center" style={{ background: "#fafafa", border: "1px solid #ececec" }}>
        <div className="font-black text-[12px]" style={{ color: T.ink }}>{item.title}</div>
        <div className="text-[11px] mt-0.5" style={{ color: T.muted }}>{item.sub}</div>
      </div>)}
  </div>;
}

/** The payment box placed in the /pay page design. */
function PaymentBox({ booking, expired, date, address, stripePromise, onSaved }: { booking: Booking; expired: boolean; date: string; address: string;
  stripePromise: Promise<Stripe | null>; onSaved: (saved: Saved) => void }) {
  const [method, setMethod] = useState<Method>("card");
  const [agreed, setAgreed] = useState(false);
  const [hint, setHint] = useState(false);
  const consentRef = useRef<HTMLLabelElement>(null);
  const needConsent = () => { setHint(true); consentRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); };
  const props = { booking, agreed, onNeedConsent: needConsent, onSaved };
  return <div className="rounded-[32px] p-6 stripe-card" style={boxStyle}>
    <BoardingPass name={booking.customerName} date={date} address={address} />
    <h2 className="text-[26px] tracking-tight mb-1" style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink, margin: "0 0 4px" }}>
      {expired ? "Update your payment method" : "Secure your reservation"}</h2>
    <p className="text-[13px] mb-5" style={{ color: T.muted, margin: "0 0 20px" }}>
      {expired ? "The card on your booking has expired. " : ""}Card-on-file authorization only. You are not charged today.</p>

    <div className="grid grid-cols-3 gap-2 mb-5" role="radiogroup" aria-label="Payment method">
      {METHODS.map(item => <button key={item.id} type="button" role="radio" aria-checked={method === item.id} onClick={() => setMethod(item.id)}
        className="rounded-[14px] text-[14px] font-black transition" style={{ height: 48, color: method === item.id ? "#9a3412" : T.ink,
          background: method === item.id ? "#fff7ed" : "#fff", border: `1.5px solid ${method === item.id ? T.orange : "#dfe5ee"}` }}>{item.label}</button>)}
    </div>

    <label ref={consentRef} className="flex gap-3 items-start rounded-[16px] p-3 mb-5 text-[12px] leading-relaxed cursor-pointer"
      style={{ border: `1px solid ${hint && !agreed ? "#fecaca" : "#ececec"}`, background: hint && !agreed ? "#fef2f2" : "#fafafa", color: T.ink }}>
      <input type="checkbox" className="mt-0.5" checked={agreed} onChange={event => { setAgreed(event.target.checked); setHint(false); }} />
      <span>{consentLine}{hint && !agreed ? <b className="block mt-1" style={{ color: "#dc2626" }}>Please check this box first.</b> : null}</span>
    </label>

    {method === "card"
      ? <Elements stripe={stripePromise}><CardForm {...props} /></Elements>
      : <Elements key={method} stripe={stripePromise} options={{ mode: "setup", currency: "usd", setupFutureUsage: "off_session", allowedPaymentMethodTypes: ["card"] }}>
          <WalletButton wallet={method} {...props} /></Elements>}

    <p className="text-[11px] text-center mt-1" style={{ color: T.muted }}>Card processed by Stripe · 256-bit SSL encryption · Never stored by us</p>
  </div>;
}

export default function BookingPaymentLink() {
  const { token = "" } = useParams<{ token: string }>();
  const stripePromise = useMemo(() => loadStripe(STRIPE_PK), []);
  const link = trpc.bookingPaymentLink.open.useQuery({ token }, { retry: false, refetchOnWindowFocus: false, enabled: token.length > 0 });
  const [saved, setSaved] = useState<Saved | null>(null);

  if (!token) return <TokenError message="No payment link was found." />;
  if (!STRIPE_PK) return <TokenError message="Secure card entry is unavailable right now." />;
  if (link.isLoading) return <Spinner text="Loading secure form…" />;
  if (link.error || !link.data) return <TokenError message={link.error?.message ?? "This link is invalid or has expired."} />;
  const data = link.data;
  const name = data.status === "open" ? data.customerName : data.customerFirstName;
  const date = data.status === "open" && data.nextCleaningDate ? longDate(data.nextCleaningDate) : "";
  const address = data.status === "open" ? data.address : "";
  const content = saved || data.status === "done"
    ? <Done name={data.customerFirstName} saved={saved ?? (data.status === "done" && data.card ? { cardBrand: data.card.brand ?? "", cardLast4: data.card.last4 } : null)} />
    : <PaymentBox booking={{ token, customerName: data.customerName, amountCents: data.amountCents, nextCleaningDate: data.nextCleaningDate }} expired={data.reason === "expired"}
        date={date} address={address} stripePromise={stripePromise} onSaved={setSaved} />;
  return <CardAuthInner token={token} prefillName={name} prefillDate={date} prefillAddress={address} clientSecret="" publishableKey={STRIPE_PK} walletContent={content} />;
}
