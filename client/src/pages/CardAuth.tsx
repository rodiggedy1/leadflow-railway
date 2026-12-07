/**
 * /pay/:token — Public card authorization page
 * Design: Version 4 Premium — Apple / Stripe Checkout feel
 * Mobile-first responsive layout
 * Real Stripe Elements — card data never touches our server
 *
 * FROZEN (do not modify):
 *   - Stripe Elements, CardElement, confirmCardSetup
 *   - trpc.stripe.* mutations/queries
 *   - Token validation, SetupIntent, routing
 *   - FAQ data, Wistia media ID, analytics
 */
import { useState, useEffect, useRef } from "react";
import { useParams, useSearch } from "wouter";
import { loadStripe } from "@stripe/stripe-js";
import { Elements, CardElement } from "@stripe/react-stripe-js";
import { trpc } from "@/lib/trpc";
import { CARD_ELEMENT_OPTIONS, useStripeCardSetup } from "@/components/useStripeCardSetup";
import ApplePayCardAuth from "@/components/internal-booking/ApplePayCardAuth";

const STRIPE_PK = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string;

// ── Design tokens (inline, no new deps) ─────────────────────────────────────
export const T = {
  ink: "#111827",
  muted: "#667085",
  line: "#ece7df",
  paper: "#fffdf9",
  cream: "#faf7f1",
  orange: "#ff6b1a",
  orange2: "#f97316",
  green: "#0f7a55",
  navy: "#101828",
  shadow: "0 34px 90px rgba(17,24,39,.13)",
  soft: "0 18px 48px rgba(17,24,39,.08)",
};

// ── Animated success screen ──────────────────────────────────────────────────
function SuccessScreen({ name }: { name: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => { setTimeout(() => setShow(true), 80); }, []);
  const firstName = name ? name.split(" ")[0] : "";
  return (
    <div
      className="rounded-[32px] p-8 text-center"
      style={{
        background: "rgba(255,255,255,0.92)",
        border: "1px solid rgba(255,255,255,0.62)",
        backdropFilter: "blur(30px)",
        boxShadow: T.shadow,
      }}
    >
      <div className="flex justify-center mb-5">
        <svg
          className={`w-20 h-20 transition-all duration-700 ${show ? "opacity-100 scale-100" : "opacity-0 scale-50"}`}
          viewBox="0 0 80 80"
        >
          <circle cx="40" cy="40" r="38" fill="#f0fdf4" stroke="#22c55e" strokeWidth="3" />
          <polyline
            points="22,42 34,54 58,28"
            fill="none"
            stroke="#22c55e"
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{
              strokeDasharray: 60,
              strokeDashoffset: show ? 0 : 60,
              transition: "stroke-dashoffset 0.6s cubic-bezier(.4,0,.2,1) 0.3s",
            }}
          />
        </svg>
      </div>
      <h2
        className="text-[28px] mb-2 tracking-tight"
        style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink }}
      >
        {firstName ? `You're all set, ${firstName}!` : "You're all set!"}
      </h2>
      <p className="text-[15px] leading-relaxed mb-5" style={{ color: T.muted }}>
        Your card has been securely authorized. No charge today — you'll only be billed after your cleaning is completed.
      </p>
      <div
        className="rounded-[18px] px-4 py-3 text-[13px] font-bold mb-4"
        style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534" }}
      >
        📱 We'll text you a confirmation within 5 minutes.
      </div>
      <div
        className="inline-flex gap-2 items-center px-4 py-2 rounded-full text-sm font-extrabold"
        style={{ background: "#fff7ed", color: "#9a3412" }}
      >
        Secured by <span className="font-black tracking-tight ml-1">Stripe</span>
      </div>
    </div>
  );
}

// ── Boarding-pass reservation card ───────────────────────────────────────────
export function BoardingPass({ name, date, address }: { name: string; date?: string; address?: string }) {
  if (!name && !date && !address) return null;
  return (
    <div
      className="rounded-[24px] overflow-hidden mb-5"
      style={{
        background: "linear-gradient(145deg,#ffffff,#f7faf8)",
        border: "1px solid #e9eee9",
        boxShadow: "0 16px 40px rgba(17,24,39,.06)",
      }}
    >
      {/* Top half */}
      <div className="p-5 grid gap-3" style={{ gridTemplateColumns: "52px 1fr" }}>
        <div
          className="w-[52px] h-[52px] rounded-[16px] grid place-items-center text-2xl flex-shrink-0"
          style={{ background: "#f3f4f6" }}
        >
          🏠
        </div>
        <div>
          <div className="font-black text-[17px] tracking-tight" style={{ color: T.ink }}>
            Cleaning Reservation
          </div>
          {date && (
            <div className="font-bold text-[13px] mt-0.5" style={{ color: T.green }}>
              {date}
            </div>
          )}
          {address && (
            <div className="text-[12px] mt-0.5" style={{ color: T.muted }}>
              {address}
            </div>
          )}
        </div>
      </div>

      {/* Perforated tear line */}
      <div className="relative" style={{ height: "1px", borderTop: "1px dashed #d4d8d5" }}>
        <div
          className="absolute"
          style={{
            top: "-11px", left: "-11px",
            width: "22px", height: "22px",
            borderRadius: "50%",
            background: "rgba(255,255,255,0.9)",
          }}
        />
        <div
          className="absolute"
          style={{
            top: "-11px", right: "-11px",
            width: "22px", height: "22px",
            borderRadius: "50%",
            background: "rgba(255,255,255,0.9)",
          }}
        />
      </div>

      {/* Bottom half */}
      <div
        className="px-5 py-3 flex items-center justify-between"
        style={{ background: "#fbfcfb" }}
      >
        <span
          className="text-[17px] font-black tracking-tight"
          style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink }}
        >{name}</span>
        <span
          className="px-2.5 py-1 rounded-full text-[11px] font-black"
          style={{ background: "#ecfdf3", color: T.green }}
        >
          Reserved
        </span>
      </div>
    </div>
  );
}

// ── Trust strip chips ────────────────────────────────────────────────────────
function TrustStrip({ dark = false }: { dark?: boolean }) {
  const chips = [
    { icon: "★★★★★", label: "4.9 rating", starColor: "#f59e0b" },
    { icon: "🔒", label: "Stripe encrypted" },
    { icon: "🛡", label: "Fully insured" },
    { icon: "✅", label: "Satisfaction guarantee" },
  ];
  return (
    <div className="flex flex-wrap gap-2.5">
      {chips.map((c) => (
        <div
          key={c.label}
          className="flex items-center gap-2 px-3.5 py-2.5 rounded-full text-[13px] font-bold transition-transform duration-200 hover:-translate-y-0.5"
          style={
            dark
              ? {
                  background: "rgba(255,255,255,0.88)",
                  border: "1px solid rgba(255,255,255,0.5)",
                  boxShadow: "0 18px 42px rgba(0,0,0,.14)",
                  color: "#1f2937",
                }
              : {
                  background: "white",
                  border: `1px solid ${T.line}`,
                  boxShadow: T.soft,
                  color: T.ink,
                }
          }
        >
          {c.starColor ? (
            <span style={{ color: c.starColor, fontSize: "13px" }}>{c.icon}</span>
          ) : (
            <span>{c.icon}</span>
          )}
          {c.label}
        </div>
      ))}
    </div>
  );
}

// ── 4-step reservation timeline ──────────────────────────────────────────────
function ReservationTimeline() {
  const steps = [
    { done: true, label: "Team reserved", sub: "Your appointment time is being held." },
    { done: false, label: "Card secured", sub: "Stripe keeps your details encrypted." },
    { done: false, label: "Cleaning complete", sub: "Your team completes the service." },
    { done: false, label: "Charged after", sub: "No charge until service is done." },
  ];
  return (
    <div
      className="rounded-[24px] p-4 mt-7 reservation-timeline"
      style={{
        background: "rgba(255,255,255,0.83)",
        border: "1px solid rgba(255,255,255,0.54)",
        backdropFilter: "blur(24px)",
        boxShadow: "0 24px 60px rgba(0,0,0,.16)",
        display: "grid",
        gridTemplateColumns: "repeat(4,1fr)",
        gap: "8px",
      }}
    >
      {steps.map((s, i) => (
        <div
          key={i}
          className="relative rounded-[18px] p-3.5"
          style={{ background: "white", minHeight: "96px" }}
        >
          {i < steps.length - 1 && (
            <div
              className="absolute"
              style={{
                right: "-8px", top: "46px",
                width: "8px", height: "2px",
                background: "#ded7cc",
              }}
            />
          )}
          <div
            className="w-7 h-7 rounded-full grid place-items-center text-[13px] font-black mb-2.5"
            style={{
              background: s.done ? "#ecfdf3" : "#f3f4f6",
              color: s.done ? T.green : T.muted,
            }}
          >
            {s.done ? "✓" : i + 1}
          </div>
          <div className="font-black text-[13px]" style={{ color: T.ink }}>{s.label}</div>
          <div className="text-[11px] mt-1 leading-snug" style={{ color: T.muted }}>{s.sub}</div>
        </div>
      ))}
    </div>
  );
}

// ── Story Card (video thumbnail + modal) ─────────────────────────────────────
function StoryCard() {
  const [playing, setPlaying] = useState(false);
  const playerRef = useRef<HTMLDivElement>(null);

  const handlePlay = () => {
    setPlaying(true);
    // Mount wistia-player once into the stable ref div
    setTimeout(() => {
      const el = playerRef.current;
      if (!el || el.querySelector("wistia-player")) return;
      const player = document.createElement("wistia-player");
      player.setAttribute("media-id", "jtv8f50ale");
      player.setAttribute("seo", "false");
      player.setAttribute("aspect", "1.7777777777777777");
      player.style.display = "block";
      player.style.width = "100%";
      player.style.height = "100%";
      el.appendChild(player);
    }, 0);
  };

  return (
    <div
      className="rounded-[28px] overflow-hidden transition-transform duration-200 hover:-translate-y-0.5"
      style={{
        background: "white",
        border: `1px solid ${T.line}`,
        boxShadow: T.soft,
        display: "grid",
        gridTemplateColumns: "280px 1fr",
      }}
    >
      {/* Left: review animation gif → inline player on click */}
      <div
        className="relative"
        style={{ minHeight: "220px", overflow: "hidden" }}
      >
        {/* Review animation — autoplay loop, no play button */}
        <div
          className="absolute inset-0 transition-opacity duration-500"
          style={{
            opacity: playing ? 0 : 1,
            pointerEvents: playing ? "none" : "auto",
          }}
        >
          <video
            autoPlay
            loop
            muted
            playsInline
            className="absolute inset-0 w-full h-full object-cover"
          >
            <source src="https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/review-animation_ecc264ea.webm" type="video/webm" />
            <source src="https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/review-animation_7c44ae8d.mp4" type="video/mp4" />
          </video>
        </div>

        {/* Inline player — fades in on play */}
        <div
          ref={playerRef}
          className="absolute inset-0 transition-opacity duration-500"
          style={{ opacity: playing ? 1 : 0, pointerEvents: playing ? "auto" : "none" }}
        />
      </div>

      {/* Copy */}
      <div className="p-7 flex flex-col justify-center story-copy">
        <h2
          className="text-[26px] tracking-tight mb-2"
          style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink, margin: "0 0 8px" }}
        >
          Making home cleaning convenient
        </h2>
        <p className="text-[14px] leading-relaxed" style={{ color: T.muted, margin: 0 }}>
          Watch our video on the Maids in Black difference — professional, insured, and always on time.
        </p>
        <a
          href="#trust-video"
          onClick={(e) => { e.preventDefault(); document.getElementById("trust-video")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}
          className="mt-5 inline-flex items-center gap-2 text-[13px] font-bold cursor-pointer p-0 transition-opacity hover:opacity-70 no-underline"
          style={{ color: T.orange }}
        >
          Watch the video →
        </a>
      </div>
    </div>
  );
}

// ── Story Card — mobile version (stacked) ────────────────────────────────────
function StoryCardMobile() {
  const [playing, setPlaying] = useState(false);
  const playerRef = useRef<HTMLDivElement>(null);

  const handlePlay = () => {
    setPlaying(true);
    setTimeout(() => {
      const el = playerRef.current;
      if (!el || el.querySelector("wistia-player")) return;
      const player = document.createElement("wistia-player");
      player.setAttribute("media-id", "jtv8f50ale");
      player.setAttribute("seo", "false");
      player.setAttribute("aspect", "1.7777777777777777");
      player.style.display = "block";
      player.style.width = "100%";
      player.style.height = "100%";
      el.appendChild(player);
    }, 0);
  };

  return (
    <div
      className="rounded-[24px] overflow-hidden transition-transform duration-200 hover:-translate-y-0.5"
      style={{ background: "white", border: `1px solid ${T.line}`, boxShadow: T.soft }}
    >
      {/* Review animation — autoplay loop, no play button */}
      <div className="relative" style={{ minHeight: "200px", overflow: "hidden" }}>
        <div
          className="absolute inset-0 transition-opacity duration-500"
          style={{
            opacity: playing ? 0 : 1,
            pointerEvents: playing ? "none" : "auto",
          }}
        >
          <video
            autoPlay
            loop
            muted
            playsInline
            className="absolute inset-0 w-full h-full object-cover"
          >
            <source src="https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/review-animation_ecc264ea.webm" type="video/webm" />
            <source src="https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/review-animation_7c44ae8d.mp4" type="video/mp4" />
          </video>
        </div>
        <div
          ref={playerRef}
          className="absolute inset-0 transition-opacity duration-500"
          style={{ opacity: playing ? 1 : 0, pointerEvents: playing ? "auto" : "none" }}
        />
      </div>

      <div className="p-5">
        <h2
          className="text-[22px] tracking-tight mb-2"
          style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink, margin: "0 0 8px" }}
        >
          Why our customers trust us
        </h2>
        <p className="text-[13px] leading-relaxed" style={{ color: T.muted, margin: 0 }}>
          Hear directly from homeowners who've experienced the Maids in Black difference.
        </p>
        {!playing && (
          <button
            onClick={handlePlay}
            className="mt-4 inline-flex items-center gap-2 text-[13px] font-bold border-0 bg-transparent cursor-pointer p-0 transition-opacity hover:opacity-70"
            style={{ color: T.orange }}
          >
            Watch the story →
          </button>
        )}
      </div>
    </div>
  );
}

// ── Trust video card ─────────────────────────────────────────────────────────
function TrustVideoCard() {
  const playerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = playerRef.current;
    if (!el || el.querySelector("wistia-player")) return;
    const player = document.createElement("wistia-player");
    player.setAttribute("media-id", "jtv8f50ale");
    player.setAttribute("seo", "false");
    player.setAttribute("aspect", "1.7777777777777777");
    player.style.display = "block";
    player.style.width = "100%";
    player.style.height = "100%";
    el.appendChild(player);
  }, []);

  const checkItems = [
    { label: "Why we request a card", sub: "No deposit. No charge before your cleaning." },
    { label: "When you'll be charged", sub: "Only after the cleaning is complete." },
    { label: "Our satisfaction guarantee", sub: "Exactly what happens if anything isn't perfect." },
    { label: "What happens next", sub: "Arrival windows, confirmations and your team." },
  ];

  return (
    <div
      className="rounded-[28px] overflow-hidden my-6"
      style={{ background: "white", border: `1px solid ${T.line}`, boxShadow: T.soft }}
    >
      {/* Wistia player — mounted directly, no cover */}
      <div ref={playerRef} style={{ width: "100%", borderRadius: "28px 28px 0 0", overflow: "hidden" }} />

      {/* Copy + checklist */}
      <div className="p-7 pt-6">
        <h2
          className="text-[28px] tracking-tight mb-2"
          style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink, margin: "0 0 8px" }}
        >
          Meet your cleaning coordinator.
        </h2>
        <p className="text-[14px] leading-relaxed mb-5" style={{ color: T.muted }}>
          Hi, I'm Madison. Before you reserve your appointment, I wanted to personally explain how everything works. In less than a minute you'll know exactly what happens next.
        </p>

        {/* Checklist box */}
        <div
          className="rounded-[18px] p-5"
          style={{ background: T.cream, border: `1px solid ${T.line}` }}
        >
          <p className="text-[13px] font-black mb-4" style={{ color: T.ink }}>In this quick welcome I'll explain:</p>
          <div className="grid grid-cols-2 gap-3 trust-checklist">
            {checkItems.map((item) => (
              <div
                key={item.label}
                className="flex items-start gap-3 rounded-[14px] p-3.5"
                style={{ background: "white", border: `1px solid ${T.line}` }}
              >
                <span
                  className="flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center mt-0.5"
                  style={{ background: "#dcfce7", color: T.green, fontSize: "11px", fontWeight: 900 }}
                >
                  ✓
                </span>
                <div>
                  <div className="text-[13px] font-black leading-snug" style={{ color: T.ink }}>{item.label}</div>
                  <div className="text-[12px] mt-0.5 leading-snug" style={{ color: T.muted }}>{item.sub}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer row */}
        <div className="mt-5">
          <p className="text-[12px]" style={{ color: T.muted }}>Thousands of homeowners reserve their appointments every month.</p>
        </div>
      </div>
    </div>
  );
}

// ── Testimonial block ────────────────────────────────────────────────────────
function Testimonial() {
  return (
    <div
      className="rounded-[28px] overflow-hidden my-6 testimonial-card"
      style={{
        display: "grid",
        gridTemplateColumns: "420px 1fr",
        minHeight: "360px",
        boxShadow: T.shadow,
        border: `1px solid ${T.line}`,
      }}
    >
      {/* Left: full-bleed photo */}
      <div className="relative testimonial-photo" style={{ overflow: "hidden" }}>
        <img
          src="/mib-cleaner-photo.webp"
          alt="Maids in Black cleaner"
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            objectPosition: "center center",
            display: "block",
          }}
        />
        {/* Right-edge gradient to blend into copy panel */}
        <div
          className="absolute inset-y-0 right-0 testimonial-gradient"
          style={{ width: "80px", background: `linear-gradient(to right, transparent, ${T.navy})` }}
        />
      </div>

      {/* Right: dark copy panel */}
      <div
        className="flex flex-col justify-center p-10 testimonial-copy"
        style={{ background: T.navy, color: "white" }}
      >
        {/* Location pill */}
        <div
          className="inline-flex items-center gap-2 mb-6 self-start px-3 py-1.5 rounded-full text-[11px] font-black tracking-widest uppercase"
          style={{ background: "rgba(255,107,26,.18)", color: T.orange, border: "1px solid rgba(255,107,26,.3)" }}
        >
          📍 Adams Morgan, DC
        </div>

        {/* Stars */}
        <div className="text-[#f59e0b] tracking-widest mb-4 text-base">★★★★★</div>

        {/* Quote */}
        <blockquote
          className="text-[22px] leading-snug tracking-tight mb-5 testimonial-quote"
          style={{ fontFamily: "'Playfair Display', Georgia, serif", margin: 0, color: "white" }}
        >
          “I’ve tried three other cleaning services. Maids in Black is the only one where the team actually showed up on time, did exactly what was promised, and left my kitchen looking brand new.”
        </blockquote>

        {/* Attribution */}
        <p className="text-[13px] font-bold mb-8" style={{ color: "#94a3b8" }}>Verified Maids in Black customer</p>

        {/* Stat row */}
        <div className="flex items-center gap-6 testimonial-stats">
          {[
            { value: "4.9★", label: "Average rating" },
            { value: "500+", label: "Homes cleaned" },
            { value: "100%", label: "Insured & bonded" },
          ].map((s) => (
            <div key={s.label}>
              <div className="text-[22px] font-black text-white leading-none">{s.value}</div>
              <div className="text-[11px] mt-1 font-bold" style={{ color: "#94a3b8" }}>{s.label}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── FAQ accordion ────────────────────────────────────────────────────────────
function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="rounded-[18px] mb-2.5 overflow-hidden transition-all duration-200"
      style={{
        background: open ? T.cream : "white",
        border: `1px solid ${open ? T.orange + "44" : T.line}`,
        boxShadow: open ? "0 16px 40px rgba(17,24,39,.07)" : "0 8px 24px rgba(17,24,39,.04)",
      }}
    >
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full bg-transparent border-0 text-left px-6 py-5 flex justify-between items-center cursor-pointer"
        style={{ color: T.ink }}
        aria-expanded={open}
      >
        <span className="font-black text-[15px] pr-4">{q}</span>
        <span
          className="text-xl font-black flex-shrink-0 transition-transform duration-200"
          style={{ color: T.orange, transform: open ? "rotate(45deg)" : "rotate(0deg)" }}
        >
          +
        </span>
      </button>
      <div
        style={{
          maxHeight: open ? "200px" : "0",
          overflow: "hidden",
          transition: "max-height 0.3s cubic-bezier(.4,0,.2,1)",
        }}
      >
        <p className="px-6 pb-5 text-[14px] leading-relaxed" style={{ color: T.muted, margin: 0 }}>{a}</p>
      </div>
    </div>
  );
}

// ── The actual Stripe Elements form (must be inside <Elements>) ──────────────
// FROZEN: all Stripe logic, mutations, validation unchanged
function StripeCardForm({
  token,
  prefillName,
  date,
  address,
  clientSecret,
  onSuccess,
}: {
  token: string;
  prefillName: string;
  date?: string;
  address?: string;
  clientSecret: string;
  onSuccess: (name: string) => void;
}) {
  const confirmCardSaved = trpc.stripe.confirmCardSaved.useMutation();
  const { stripeReady, name, setName, cardError, loading, handleSubmit } = useStripeCardSetup({
    clientSecret,
    prefillName,
    onSetupSucceeded: async (paymentMethodId, billingName) => {
      await confirmCardSaved.mutateAsync({ token, paymentMethodId });
      onSuccess(billingName);
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
  });

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-[32px] p-6 stripe-card"
      style={{
        background: "rgba(255,255,255,0.92)",
        border: "1px solid rgba(255,255,255,0.62)",
        backdropFilter: "blur(30px)",
        boxShadow: T.shadow,
        transition: "transform 0.25s",
      }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.transform = "translateY(-2px)"; }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.transform = "translateY(0)"; }}
    >
      {/* Boarding pass */}
      <BoardingPass name={prefillName} date={date} address={address} />

      {/* Urgency bar */}
      <div
        className="rounded-[18px] p-4 mb-5"
        style={{ background: "#fff7ed", border: "1px solid #fed7aa", color: "#9a3412" }}
      >
        <div className="font-black text-[13px] mb-2">⏳ Your appointment is being held</div>
        <div className="rounded-full overflow-hidden" style={{ height: "6px", background: "#ffe6d4" }}>
          <div
            className="h-full rounded-full"
            style={{
              width: "78%",
              background: "linear-gradient(90deg,#f97316,#fdba74)",
              animation: "pulsebar 3.2s ease-in-out infinite alternate",
            }}
          />
        </div>
      </div>

      <h2
        className="text-[26px] tracking-tight mb-1"
        style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink, margin: "0 0 4px" }}
      >
        Secure your reservation
      </h2>
      <p className="text-[13px] mb-5" style={{ color: T.muted, margin: "0 0 20px" }}>
        Card-on-file authorization only. You are not charged today.
      </p>

      {/* Name field */}
      <label className="block text-[13px] font-bold mb-2" style={{ color: T.ink }}>
        Name on card
      </label>
      <input
        required
        className="w-full px-4 rounded-[16px] border text-[15px] bg-white outline-none transition"
        style={{
          height: "54px",
          borderColor: "#dfe5ee",
          color: T.ink,
          fontSize: "15px",
        }}
        placeholder="Name on card"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoComplete="cc-name"
        onFocus={(e) => { e.target.style.borderColor = "#cbd5e1"; e.target.style.boxShadow = "0 0 0 5px rgba(148,163,184,.14)"; }}
        onBlur={(e) => { e.target.style.borderColor = "#dfe5ee"; e.target.style.boxShadow = "none"; }}
      />

      {/* Card details */}
      <label className="block text-[13px] font-bold mt-4 mb-2" style={{ color: T.ink }}>
        Card details
      </label>
      <div
        className="w-full px-4 rounded-[16px] border bg-white transition"
        style={{
          height: "54px",
          borderColor: "#dfe5ee",
          display: "flex",
          alignItems: "center",
        }}
      >
        <CardElement options={CARD_ELEMENT_OPTIONS} className="w-full" />
      </div>

      {cardError && (
        <div
          className="mt-3 rounded-[12px] px-4 py-3 text-[13px] font-bold"
          style={{ background: "#fef2f2", border: "1px solid #fecaca", color: "#dc2626" }}
        >
          {cardError}
        </div>
      )}

      {/* Mini trust grid */}
      <div className="grid grid-cols-3 gap-2 my-5">
        {[
          { title: "No deposit", sub: "Charged after" },
          { title: "Encrypted", sub: "Stripe secure" },
          { title: "Guaranteed", sub: "We stand behind it" },
        ].map((m) => (
          <div
            key={m.title}
            className="rounded-[14px] p-3 text-center"
            style={{ background: "#fafafa", border: "1px solid #ececec" }}
          >
            <div className="font-black text-[12px]" style={{ color: T.ink }}>{m.title}</div>
            <div className="text-[11px] mt-0.5" style={{ color: T.muted }}>{m.sub}</div>
          </div>
        ))}
      </div>

      {/* CTA */}
      <button
        type="submit"
        disabled={loading || !stripeReady}
        className="w-full border-0 rounded-[18px] text-white font-black text-[17px] cursor-pointer transition-all duration-200 disabled:opacity-60 disabled:cursor-not-allowed"
        style={{
          height: "60px",
          background: "linear-gradient(180deg,#ff7c27,#ff6411)",
          boxShadow: "0 18px 36px rgba(249,115,22,.32)",
        }}
        onMouseEnter={(e) => {
          if (!loading) {
            (e.currentTarget as HTMLElement).style.transform = "translateY(-2px)";
            (e.currentTarget as HTMLElement).style.boxShadow = "0 22px 44px rgba(249,115,22,.38)";
          }
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLElement).style.transform = "translateY(0)";
          (e.currentTarget as HTMLElement).style.boxShadow = "0 18px 36px rgba(249,115,22,.32)";
        }}
      >
        {loading ? (
          <span className="flex items-center justify-center gap-2">
            <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
            </svg>
            Processing…
          </span>
        ) : "Reserve My Cleaning Team →"}
      </button>

      <p className="text-[12px] text-center mt-3" style={{ color: T.muted }}>
        📱 We'll text you a confirmation within 5 minutes.
      </p>
      <p className="text-[11px] text-center mt-1" style={{ color: T.muted }}>
        Card processed by Stripe · 256-bit SSL encryption · Never stored by us
      </p>
    </form>
  );
}

// ── Error / loading states ───────────────────────────────────────────────────
export function TokenError({ message }: { message: string }) {
  return (
    <div
      className="min-h-screen flex items-center justify-center p-6"
      style={{ background: T.cream }}
    >
      <div
        className="rounded-[28px] p-8 text-center max-w-sm w-full"
        style={{ background: "white", border: `1px solid ${T.line}`, boxShadow: T.shadow }}
      >
        <div className="text-4xl mb-4">🔒</div>
        <h2
          className="text-[22px] mb-2 tracking-tight"
          style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink }}
        >
          Link unavailable
        </h2>
        <p className="text-[14px]" style={{ color: T.muted }}>{message}</p>
        <p className="text-[13px] mt-4 font-bold" style={{ color: "#a75500" }}>
          Please contact Maids in Black for a new link.
        </p>
      </div>
    </div>
  );
}

// ── Inner page ───────────────────────────────────────────────────────────────
export function CardAuthInner({
  token,
  prefillName,
  prefillDate,
  prefillAddress,
  clientSecret,
  publishableKey,
  walletContent,
}: {
  token: string;
  prefillName: string;
  prefillDate: string;
  prefillAddress: string;
  clientSecret: string;
  publishableKey: string;
  walletContent?: React.ReactNode;
}) {
  const [stripePromise] = useState(() => loadStripe(publishableKey));
  const [submitted, setSubmitted] = useState(false);
  const [submittedName, setSubmittedName] = useState("");

  function handleSuccess(name: string) {
    setSubmittedName(name);
    setSubmitted(true);
  }

  const formContent = walletContent ?? (submitted ? (
    <SuccessScreen name={submittedName} />
  ) : (
    <Elements stripe={stripePromise} options={{ clientSecret }}>
      <StripeCardForm
        token={token}
        prefillName={prefillName}
        date={prefillDate}
        address={prefillAddress}
        clientSecret={clientSecret}
        onSuccess={handleSuccess}
      />
    </Elements>
  ));

  const faqItems = [
    { q: "Will my card be charged before the cleaning?", a: "No. We preauthorize before service, but your card is charged only after the cleaning is completed." },
    { q: "Why is a card required?", a: "It allows us to reserve a team for your appointment and protect the schedule from last-minute no-shows." },
    { q: "Is my card safe?", a: "Yes. Stripe processes the card securely. We do not store the card number, and no human sees it." },
    { q: "What if I need to reschedule?", a: "Contact us at least 24 hours before your appointment and we'll reschedule at no charge." },
  ];

  return (
    <div style={{ background: T.cream, fontFamily: "Inter,ui-sans-serif,system-ui,-apple-system,Arial,sans-serif", color: T.ink }}>

      {/* ── HERO SECTION ── */}
      <section
        style={{
          minHeight: "100vh",
          background: `
            linear-gradient(90deg,rgba(17,24,39,.68) 0%,rgba(17,24,39,.44) 43%,rgba(17,24,39,.10) 100%),
            url("https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1900&q=80") center/cover
          `,
          position: "relative",
        }}
      >
        {/* Fade to cream */}
        <div
          style={{
            position: "absolute", left: 0, right: 0, bottom: "-1px", height: "200px",
            background: `linear-gradient(180deg,transparent,${T.cream})`,
            pointerEvents: "none",
          }}
        />

        {/* Nav */}
        <nav
          className="page-nav"
          style={{
            position: "relative", zIndex: 2,
            maxWidth: "1320px", margin: "0 auto",
            padding: "28px 28px 0",
            display: "flex", alignItems: "center", justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px", color: "white", fontWeight: 950, fontSize: "18px" }}>
            <img
              src="/MIB_logo_final.png"
              alt="Maids in Black"
              style={{
                width: "42px", height: "42px", borderRadius: "15px",
                boxShadow: "0 18px 40px rgba(0,0,0,.2)",
                objectFit: "cover",
              }}
            />
            Maids in Black
          </div>
          <div
            style={{
              display: "flex", alignItems: "center", gap: "9px",
              color: "white",
              background: "rgba(255,255,255,.14)",
              border: "1px solid rgba(255,255,255,.25)",
              backdropFilter: "blur(20px)",
              padding: "11px 15px", borderRadius: "999px",
              fontWeight: 850, fontSize: "13px",
            }}
          >
            🔒 Secured by <strong>Stripe</strong>
          </div>
        </nav>

        {/* Hero grid */}
        <div
          style={{
            position: "relative", zIndex: 1,
            maxWidth: "1320px", margin: "0 auto",
            padding: "74px 28px 140px",
            display: "grid",
            gridTemplateColumns: "minmax(0,1.08fr) 500px",
            gap: "64px",
            alignItems: "start",
          }}
          className="hero-grid"
        >
          {/* Left — headline + trust + timeline */}
          <div className="hero-left">
            <div
              style={{
                display: "inline-flex", alignItems: "center", gap: "8px",
                padding: "10px 15px", borderRadius: "999px",
                background: "rgba(255,255,255,.16)",
                border: "1px solid rgba(255,255,255,.24)",
                backdropFilter: "blur(20px)",
                color: "white", fontSize: "13px", fontWeight: 950,
                marginBottom: "26px",
              }}
            >
              Premium home cleaning reservation
            </div>

            <h1
              className="hero-headline"
              style={{
                margin: 0,
                fontFamily: "'Playfair Display', Georgia, serif",
                fontSize: "clamp(48px,6.3vw,84px)",
                lineHeight: 0.92,
                letterSpacing: "-0.06em",
                color: "white",
              }}
            >
              Your trusted cleaning team is reserved.
            </h1>

            <p
              className="hero-sub"
              style={{
                maxWidth: "675px", margin: "28px 0 32px",
                fontSize: "22px", lineHeight: 1.58,
                color: "rgba(255,255,255,.9)", fontWeight: 530,
              }}
            >
              One final step secures your appointment. No deposit. No charge today. Your card is encrypted by Stripe and only charged after the cleaning is completed.
            </p>

            <TrustStrip dark />
            <ReservationTimeline />
          </div>

          {/* Right — sticky form */}
          <aside className="hero-form" style={{ position: "sticky", top: "24px" }}>
            {formContent}
          </aside>
        </div>
      </section>

      {/* ── CONTENT SECTION ── */}
      <div
        className="content-section"
        style={{
          maxWidth: "1320px", margin: "0 auto",
          padding: "0 28px 92px",
          position: "relative", zIndex: 2,
        }}
      >
        {/* Story row: video + why card */}
        <div
          style={{
            marginTop: "-48px",
            display: "grid",
            gridTemplateColumns: "minmax(0,1fr) 340px",
            gap: "24px",
            alignItems: "stretch",
          }}
          className="story-row"
        >
          <StoryCard />

          {/* Social proof stat card */}
          <div
            className="rounded-[28px] p-7 flex flex-col justify-between stat-card"
            style={{ background: T.navy, border: "1px solid rgba(255,255,255,.08)", boxShadow: T.soft }}
          >
            <div>
              <div className="text-[#f59e0b] tracking-widest mb-3 text-sm">★★★★★</div>
              <h2
                className="text-[22px] leading-snug tracking-tight mb-2"
                style={{ fontFamily: "'Playfair Display', Georgia, serif", color: "white", margin: "0 0 8px" }}
              >
                Trusted by DC homeowners
              </h2>
              <p className="text-[13px] leading-relaxed" style={{ color: "#94a3b8", margin: 0 }}>
                Professional, insured, and on time — every single visit.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 mt-6">
              {[
                { value: "4.9★", label: "Average rating" },
                { value: "500+", label: "Homes cleaned" },
                { value: "100%", label: "Insured & bonded" },
                { value: "0¢", label: "Charged today" },
              ].map((s) => (
                <div
                  key={s.label}
                  className="rounded-[14px] p-4"
                  style={{ background: "rgba(255,255,255,.06)", border: "1px solid rgba(255,255,255,.1)" }}
                >
                  <div className="text-[26px] font-black text-white leading-none">{s.value}</div>
                  <div className="text-[11px] mt-1.5 font-bold" style={{ color: "#94a3b8" }}>{s.label}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Trust video card */}
        <div id="trust-video"><TrustVideoCard /></div>

        {/* Testimonial */}
        <Testimonial />

        {/* FAQ */}
        <div className="faq-section" style={{ maxWidth: "680px", margin: "36px auto 0" }}>
          <h2
            className="text-[28px] tracking-tight mb-5"
            style={{ fontFamily: "'Playfair Display', Georgia, serif", color: T.ink }}
          >
            Common questions
          </h2>
          {faqItems.map((f) => (
            <FaqItem key={f.q} q={f.q} a={f.a} />
          ))}
        </div>
      </div>

      {/* ── MOBILE LAYOUT ── */}
      <style>{`
        @keyframes pulsebar {
          from { width: 72% }
          to { width: 87% }
        }
        dialog::backdrop {
          background: rgba(17,24,39,.56);
        }

        /* ── Tablet (1040px) ── */
        @media (max-width: 1040px) {
          .hero-grid {
            grid-template-columns: 1fr !important;
            gap: 36px !important;
          }
          .story-row {
            grid-template-columns: 1fr !important;
            margin-top: -20px !important;
          }
        }

        /* ── Mobile (768px) ── */
        @media (max-width: 768px) {
          /* Hero section */
          .hero-grid {
            padding: 48px 16px 100px !important;
            gap: 28px !important;
          }
          .hero-headline {
            font-size: clamp(36px, 9vw, 52px) !important;
            line-height: 0.96 !important;
          }
          .hero-sub {
            font-size: 16px !important;
            margin: 20px 0 24px !important;
          }

          /* Nav */
          .page-nav {
            padding: 20px 16px 0 !important;
          }

          /* Content section */
          .content-section {
            padding: 0 16px 60px !important;
          }

          /* ReservationTimeline — 2-col on mobile */
          .reservation-timeline {
            grid-template-columns: repeat(2, 1fr) !important;
            gap: 6px !important;
          }

          /* Story row already collapses at 1040px, but tighten margin */
          .story-row {
            margin-top: -16px !important;
            gap: 16px !important;
          }

          /* TrustVideoCard checklist — 1-col on mobile */
          .trust-checklist {
            grid-template-columns: 1fr !important;
          }

          /* Testimonial — stack photo on top, copy below */
          .testimonial-card {
            grid-template-columns: 1fr !important;
            min-height: unset !important;
          }
          .testimonial-photo {
            height: 420px !important;
          }
          .testimonial-copy {
            padding: 28px 24px !important;
          }
          .testimonial-quote {
            font-size: 18px !important;
          }
          .testimonial-stats {
            gap: 20px !important;
          }
          /* Hide right-edge gradient on mobile (no longer needed when stacked) */
          .testimonial-gradient {
            display: none !important;
          }

          /* Stat card — stays 2-col but reduce padding */
          .stat-card {
            padding: 20px !important;
          }

          /* FAQ */
          .faq-section {
            margin: 28px auto 0 !important;
          }

          /* Stripe form card */
          .stripe-card {
            border-radius: 24px !important;
            padding: 24px 20px !important;
          }

          /* Form first on mobile */
          .hero-form {
            order: -1 !important;
            position: static !important;
          }
          .hero-left {
            order: 0 !important;
          }

          /* StoryCard copy — prevent text overflow */
          .story-copy {
            overflow: hidden !important;
            word-break: break-word !important;
          }
          .story-copy h2 {
            font-size: 17px !important;
          }
        }

        /* ── Small mobile (480px) ── */
        @media (max-width: 480px) {
          .hero-headline {
            font-size: 34px !important;
          }
          .reservation-timeline {
            grid-template-columns: 1fr 1fr !important;
          }
          .testimonial-photo {
            height: 380px !important;
          }
        }
      `}</style>

      {/* Mobile-only layout override */}
      <MobileLayout
        token={token}
        prefillName={prefillName}
        prefillDate={prefillDate}
        prefillAddress={prefillAddress}
        formContent={formContent}
        faqItems={faqItems}
      />
    </div>
  );
}

// ── Mobile layout (separate DOM tree, hidden on desktop) ─────────────────────
function MobileLayout({
  token: _token,
  prefillName: _prefillName,
  prefillDate: _prefillDate,
  prefillAddress: _prefillAddress,
  formContent,
  faqItems,
}: {
  token: string;
  prefillName: string;
  prefillDate: string;
  prefillAddress: string;
  formContent: React.ReactNode;
  faqItems: { q: string; a: string }[];
}) {
  // This component is intentionally empty — the responsive CSS grid handles mobile
  // via the hero-grid and story-row media queries above.
  // The existing mobile behavior is preserved through the CSS breakpoints.
  return null;
}

// ── Root component — FROZEN ──────────────────────────────────────────────────
export default function CardAuth() {
  const params = useParams<{ token: string }>();
  const search = useSearch();
  const urlParams = new URLSearchParams(search);
  const token = params.token ?? "";

  const urlName = urlParams.get("name") ?? "";
  const urlDate = urlParams.get("date") ?? "";
  const urlAddress = urlParams.get("address") ?? "";

  const tokenQuery = trpc.stripe.getCardAuthToken.useQuery(
    { token },
    { enabled: !!token, retry: false }
  );

  const walletBooking = tokenQuery.data && "bookingId" in tokenQuery.data ? tokenQuery.data : null;
  const applePay = urlParams.get("wallet") === "apple_pay" && walletBooking !== null
    && Number.isSafeInteger(walletBooking.bookingId) && walletBooking.bookingId > 0
    && Number.isSafeInteger(walletBooking.firstCleaningTotalCents) && walletBooking.firstCleaningTotalCents >= 0
    && Number.isFinite(walletBooking.requestedStartAt);
  const setupIntentMutation = trpc.stripe.createSetupIntent.useMutation();
  const [setupData, setSetupData] = useState<{ clientSecret: string } | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);

  useEffect(() => {
    if (applePay) return; // Existing wallet flow prepares setup only after the customer's wallet action.
    if (tokenQuery.data && !setupData && !setupError) {
      setupIntentMutation.mutate(
        { token },
        {
          onSuccess: (data) => setSetupData(data),
          onError: (err) => setSetupError(err.message),
        }
      );
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenQuery.data, applePay]);

  if (!token) return <TokenError message="No authorization token found in this link." />;

  if (tokenQuery.isLoading || (!applePay && !setupData && !setupError && !tokenQuery.error)) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ background: T.cream }}
      >
        <div className="flex flex-col items-center gap-3">
          <svg className="animate-spin w-10 h-10" style={{ color: T.orange }} viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
          </svg>
          <p className="font-bold text-sm" style={{ color: T.muted }}>Loading secure form…</p>
        </div>
      </div>
    );
  }

  if (tokenQuery.error) {
    const msg = tokenQuery.error.message;
    return (
      <TokenError
        message={
          msg === "This link has already been used"
            ? "This link has already been used to save a card."
            : msg === "This link has expired"
            ? "This link has expired. Please contact Maids in Black for a new one."
            : "This link is invalid or has expired."
        }
      />
    );
  }

  if (applePay && walletBooking) return (
    <CardAuthInner token={token} prefillName={walletBooking.customerName} prefillDate={walletBooking.jobDate} prefillAddress={walletBooking.jobAddress} clientSecret="" publishableKey={STRIPE_PK}
      walletContent={<div className="rounded-[32px] p-6 stripe-card" style={{ background: "rgba(255,255,255,0.92)", border: "1px solid rgba(255,255,255,0.62)", boxShadow: T.shadow }}>
        <BoardingPass name={walletBooking.customerName} date={walletBooking.jobDate} address={walletBooking.jobAddress} />
        <ApplePayCardAuth token={token} bookingId={walletBooking.bookingId} publicBookingNumber={walletBooking.publicBookingNumber} customerName={walletBooking.customerName} amountCents={walletBooking.firstCleaningTotalCents} requestedStartAt={walletBooking.requestedStartAt} />
      </div>}
    />
  );
  if (setupError) return <TokenError message={`Unable to load secure form: ${setupError}`} />;
  if (!setupData) return null;

  const serverData = tokenQuery.data;
  const prefillName = serverData?.customerName || urlName;
  const prefillDate = serverData?.jobDate || urlDate;
  const prefillAddress = serverData?.jobAddress || urlAddress;

  return (
    <CardAuthInner
      token={token}
      prefillName={prefillName}
      prefillDate={prefillDate}
      prefillAddress={prefillAddress}
      clientSecret={setupData.clientSecret}
      publishableKey={STRIPE_PK}
    />
  );
}
