// Money Desk board cards (owner-approved 2026-12-25; a board since "money desk should be a board not a page").
// Shown under the board messages posted every morning at 7 AM: Maya's summary, and Rafael's and Sofia's lists, each row with
// Text (or Text card link) and Open. Nothing is sent until staff press Send: texts go through the Inbox's existing send
// (leads.sendWorkspaceMessage), card links through the Booking CRM's existing card link send (bookingPaymentLink.create/send).
// Text buttons show on today's lists only (a draft needs today's list); earlier days keep Open.
import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import {
  ROWS_FIRST, SUMMARY_LABEL, initials, money, moneyDeskCardFromMetadata, peopleLabel, sendKind, summaryAmount, textedKey, whenLabel,
  type MoneyCard, type MoneyCardKey, type MoneyRow, type TextedMarks,
} from "@/baseboard/moneyDeskModel";
import "@/baseboard/money-desk.css";

type Composer = { phone: string; kind: "text" | "card_link"; text: string; fromAi: boolean; token?: string; loading: boolean };

function Row({ card, row, texted, canText, composer, onText, onCancel, onChange, onSend, sending, nowMs }: {
  card: MoneyCard; row: MoneyRow; texted: TextedMarks[string] | undefined; canText: boolean; composer: Composer | null; nowMs: number;
  sending: boolean; onText: () => void; onCancel: () => void; onChange: (text: string) => void; onSend: () => void;
}) {
  const kind = sendKind(card.key, row);
  const open = composer?.phone === row.phone;
  const late = card.key === "regulars" && row.lateVisits;
  return (
    <div className="md-row" data-money-row={`${card.key}:${row.phone}`}>
      <span className="md-av" aria-hidden="true">{initials(row.name)}</span>
      <div className="md-who">
        <span className="md-nm">{row.name}</span>{row.tag ? <span className={`md-tag${card.key === "at_risk" ? " is-risk" : ""}`}>{row.tag}</span> : null}
        <div className="md-dt">{row.detail}</div>
        {texted ? <div className="md-sent">✓ Texted {whenLabel(texted.atMs, nowMs)} by {texted.by}</div> : null}
      </div>
      <div className="md-right">
        <div className={`md-amt${late || card.key === "at_risk" ? " is-late" : ""}`}>
          {late ? <>{row.lateVisits} visit{row.lateVisits === 1 ? "" : "s"} late{row.amountCents ? <small>{money(row.amountCents)} a year</small> : null}</>
            : row.amountCents ? <>{money(row.amountCents)}{row.amountLabel ? <small>{row.amountLabel}</small> : null}</> : <small>no amount</small>}
        </div>
        <div className="md-acts">
          {canText ? <button type="button" className={`md-b${texted ? "" : " is-primary"}`} disabled={open} onClick={onText}>{kind === "card_link" ? "Text card link" : "Text"}</button> : null}
          <a className="md-b" href={`/admin/customers?phone=${row.phone}`}>Open</a>
        </div>
      </div>
      {open && composer ? (
        <div className="md-compose" data-money-composer="true">
          <label htmlFor={`md-text-${card.key}-${row.phone}`}>Text to {row.name}{composer.kind === "card_link" ? " · card link" : composer.fromAi ? " · draft by Instinct" : ""}, edit before sending</label>
          {composer.loading ? <div className="md-txt is-loading">Writing a draft…</div>
            : <textarea id={`md-text-${card.key}-${row.phone}`} className="md-txt" value={composer.text} rows={composer.kind === "card_link" ? 6 : 3} maxLength={1600}
                onChange={(event) => onChange(event.target.value)} />}
          <div className="md-cb">
            <span className="md-hint">Nothing is sent until you press Send</span>
            <button type="button" className="md-b" onClick={onCancel} disabled={sending}>Cancel</button>
            <button type="button" className="md-b is-primary" onClick={onSend} disabled={sending || composer.loading || !composer.text.trim()}>{sending ? "Sending…" : "Send"}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ListCard({ card, index, isToday, texted }: { card: MoneyCard; index: number; isToday: boolean; texted: TextedMarks }) {
  const utils = trpc.useUtils();
  const draft = trpc.moneyDesk.draft.useMutation();
  const mark = trpc.moneyDesk.markTexted.useMutation();
  const sendText = trpc.leads.sendWorkspaceMessage.useMutation();
  const createLink = trpc.bookingPaymentLink.create.useMutation();
  const sendLink = trpc.bookingPaymentLink.send.useMutation();
  const [composer, setComposer] = useState<Composer | null>(null);
  const [all, setAll] = useState(false);
  const nowMs = Date.now();
  const sending = sendText.isPending || sendLink.isPending || mark.isPending;
  const rows = all ? card.rows : card.rows.slice(0, ROWS_FIRST);

  const startText = async (row: MoneyRow) => {
    const kind = sendKind(card.key, row);
    const base: Composer = { phone: row.phone, kind, text: "", fromAi: false, loading: true };
    setComposer(base);
    try {
      if (kind === "card_link") {
        const link = await createLink.mutateAsync({ bookingId: row.bookingId! });
        setComposer({ ...base, text: link.message, token: link.token, loading: false });
      } else {
        const result = await draft.mutateAsync({ card: card.key, phone: row.phone });
        setComposer({ ...base, text: result.text, fromAi: result.fromAi, loading: false });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't start the text.");
      setComposer(null);
    }
  };

  const send = async () => {
    const row = composer ? card.rows.find((item) => item.phone === composer.phone) : undefined;
    if (!composer || !row) return;
    try {
      if (composer.kind === "card_link") {
        const result = await sendLink.mutateAsync({ bookingId: row.bookingId!, token: composer.token!, message: composer.text, confirmed: true });
        if (!result.success) { toast.error(result.message ?? "The card link wasn't sent."); return; }
      } else {
        await sendText.mutateAsync({ phone: row.phone, message: composer.text.trim(), name: row.name === "(no name)" ? undefined : row.name });
      }
      toast.success(`Text sent to ${row.name}.`);
      setComposer(null);
      const marks = await mark.mutateAsync({ card: card.key, phone: row.phone }).catch(() => null);
      if (marks) utils.moneyDesk.texted.setData(undefined, (current) => current ? { ...current, texted: marks.texted } : current);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The text wasn't sent.");
    }
  };

  return (
    <section className="md-card" aria-label={card.title}>
      <header className="md-ch">
        <strong>{index} · {card.title}</strong>
        <span className="md-order">{card.order}</span>
        <span className="md-meta">{peopleLabel(card)}</span>
        <span className={`md-total${card.key === "at_risk" ? " is-red" : ""}`}>{summaryAmount(card)}</span>
      </header>
      {rows.length ? rows.map((row) => (
        <Row key={row.phone + (row.bookingId ?? "")} card={card} row={row} texted={texted[textedKey(card.key, row.phone)]} canText={isToday} nowMs={nowMs}
          composer={composer} sending={sending} onText={() => { void startText(row); }} onCancel={() => setComposer(null)}
          onChange={(text) => composer && setComposer({ ...composer, text })} onSend={() => { void send(); }} />
      )) : <div className="md-empty">Nobody on this list today.</div>}
      {card.rows.length > ROWS_FIRST && !all ? <button type="button" className="md-more" onClick={() => setAll(true)}>Show all {card.count}</button> : null}
      {all && card.count > card.rows.length ? <div className="md-more is-note">Showing the first {card.rows.length} of {card.count}.</div> : null}
    </section>
  );
}

const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The card under a Money Desk board message. */
function Totals({ day, totals }: { day: string; totals: Array<Pick<MoneyCard, "key" | "count" | "totalCents" | "totalLabel">> }) {
  return (
    <div className="md-sum">
      <p>Money Desk · {dayLabel(day)}</p>
      {totals.map((card) => (
        <div key={card.key}><small>{SUMMARY_LABEL[card.key as MoneyCardKey]}</small><strong>{summaryAmount(card)}</strong><span>{peopleLabel(card)}</span></div>
      ))}
    </div>
  );
}

export function MoneyDeskCard({ metadata }: { metadata: string | null | undefined }) {
  const meta = moneyDeskCardFromMetadata(metadata);
  const marks = trpc.moneyDesk.texted.useQuery(undefined, { enabled: meta?.kind === "list" || meta?.kind === "desk", retry: false, refetchOnWindowFocus: false, staleTime: 60_000 });
  if (!meta) return null;
  if (meta.kind === "summary") {
    return <div className="md-board-card"><Totals day={meta.day} totals={meta.totals} /></div>;
  }
  const isToday = Boolean(marks.data && marks.data.today === meta.day);
  const old = marks.data && !isToday ? <p className="md-old">This was the list on {dayLabel(meta.day)}. Today's lists are the newest ones on the board.</p> : null;
  if (meta.kind === "desk") {
    // Asked for on a board (owner, 2026-12-25: "Add post on request"): the totals, then the four lists, as in the morning posts.
    return (
      <div className="md-board-card">
        <Totals day={meta.day} totals={meta.cards} />
        {meta.cards.map((card, index) => (
          <ListCard key={card.key} card={card} index={index + 1} isToday={isToday} texted={marks.data?.texted ?? {}} />
        ))}
        {old}
      </div>
    );
  }
  return (
    <div className="md-board-card">
      <ListCard card={meta.card} index={meta.index} isToday={isToday} texted={marks.data?.texted ?? {}} />
      {old}
    </div>
  );
}
