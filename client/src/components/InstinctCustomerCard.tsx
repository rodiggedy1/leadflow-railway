import { useState } from "react";
import { BrainCircuit, ChevronDown } from "lucide-react";
import { trpc } from "@/lib/trpc";
import "./instinct-customer-card.css";

/** "What Instinct knows" (owner-approved 2026-12-01): the same booking information and customer card the AI reads with each
 * text, shown read-only in the SMS conversation. Collapsed to one line; nothing shows for a number with no LeadFlow booking. */
type Row = Record<string, unknown>;
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const day = (date: unknown) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
  ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`)) : null;
const clock = (time: string) => { const [h, m] = time.split(":").map(Number); return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const when = (row: Row) => {
  const window = text(row.arrivalWindow), time = text(row.time);
  const arrival = window ? window.split("-").map(clock).join("–") : time ? clock(time) : null;
  return [day(row.date), arrival].filter(Boolean).join(" · ");
};

export function InstinctCustomerCard({ sessionId }: { sessionId: number }) {
  const [open, setOpen] = useState(false);
  const card = trpc.instinctCustomerCard.get.useQuery({ sessionId }, { enabled: sessionId > 0, staleTime: 60_000, retry: false, refetchOnWindowFocus: false });
  const data = card.data;
  if (!data) return null;
  const bookings = data.customerCard?.bookings ?? [];
  const next = data.upcomingBooking as Row | null;
  const payment = text(bookings.find(row => row.status === "active")?.payment) ?? text(bookings[0]?.payment);
  const summary = [next ? `Next: ${when(next)}` : "No upcoming cleaning", payment].filter(Boolean).join(" · ");
  return <section className={`icc${open ? " icc-open" : ""}`} aria-label="What Instinct knows">
    <button type="button" className="icc-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <BrainCircuit aria-hidden="true" /><span><b>What Instinct knows</b><small>{summary}</small></span><ChevronDown aria-hidden="true" className="icc-chevron" />
    </button>
    {open && <div className="icc-body">
      <p className="icc-note">The same facts Instinct reads before it replies to this customer.</p>
      {/* The next two only (owner, 2026-12-01); Instinct itself still reads the longer list. */}
      {data.scheduledVisits.length > 0 && <div className="icc-block"><h4>Next cleanings</h4><ul>{data.scheduledVisits.slice(0, 2).map((visit, index) =>
        <li key={index}><b>{when(visit)}</b><span>{[text(visit.service), text(visit.team) ? `Team: ${visit.team}` : null].filter(Boolean).join(" · ")}</span></li>)}</ul></div>}
      {bookings.map(row => <div className="icc-block" key={String(row.booking)}>
        <h4>{String(row.booking)} <em className={`icc-status icc-${String(row.status)}`}>{String(row.status)}</em></h4>
        <dl>
          {text(row.service) && <><dt>Service</dt><dd>{String(row.service)}{text(row.home) ? ` · ${row.home}` : ""}</dd></>}
          <dt>Extras</dt><dd>{Array.isArray(row.extras) ? (row.extras as string[]).join(", ") : String(row.extras ?? "none")}</dd>
          {text(row.address) && <><dt>Address</dt><dd>{String(row.address)}</dd></>}
          <dt>How often</dt><dd>{String(row.howOften ?? "")}</dd>
          <dt>Prices</dt><dd className="icc-prices">{(() => {
            const next = row.nextCleaning as Row | undefined;
            const lines = [text(row.firstCleaningPrice) ? `First cleaning ${row.firstCleaningPrice}` : null, text(row.regularCleaningPrice) ? `Regular ${row.regularCleaningPrice}` : null,
              next && text(next.price) ? `Next (${day(next.date)}) ${next.price}` : null].filter(Boolean) as string[];
            return lines.length ? lines.map(line => <span key={line}>{line}</span>) : "—";
          })()}</dd>
          <dt>Payment</dt><dd>{String(row.payment ?? "")}</dd>
        </dl>
      </div>)}
      {data.customerCard?.lastCleaning && <div className="icc-block"><h4>Last cleaning</h4><p>{[day(data.customerCard.lastCleaning.date), data.customerCard.lastCleaning.price,
        data.customerCard.lastCleaning.team ? `Team: ${data.customerCard.lastCleaning.team}` : null].filter(Boolean).join(" · ")}</p></div>}
      {data.openRequests.length > 0 && <div className="icc-block"><h4>Open requests</h4><ul>{data.openRequests.map((request, index) =>
        <li key={index}><b>{request.title}</b><span>{request.status === "claimed" ? "Claimed" : "Unclaimed"}</span></li>)}</ul></div>}
    </div>}
  </section>;
}
