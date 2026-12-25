// Money Desk (owner-approved 2026-12-25, "Build it overnight"): money we can win back, refreshed every morning at 7 AM.
// Maya's summary, Rafael's three sales lists and Sofia's money-at-risk list, each row with Text (or Text card link) and Open.
// Nothing is sent until staff press Send: texts go through the Inbox's existing send (leads.sendWorkspaceMessage), card
// links through the Booking CRM's existing card link send (bookingPaymentLink.create/send).
import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { BbShell } from "@/baseboard/BbShell";
import { teammatePhoto } from "@/baseboard/boardRoom";
import {
  CARD_INTRO, ROWS_FIRST, SUMMARY_LABEL, TEAMMATE_ROLE, initials, mayaGreeting, money, peopleLabel, sendKind, summaryAmount, textedKey,
  updatedLabel, whenLabel, type MoneyCard, type MoneyCardKey, type MoneyRow, type MoneySnapshot, type TextedMarks,
} from "@/baseboard/moneyDeskModel";
import "@/baseboard/money-desk.css";

type Composer = { card: MoneyCardKey; phone: string; kind: "text" | "card_link"; text: string; fromAi: boolean; token?: string; loading: boolean };

function Face({ name }: { name: string }) {
  const photo = teammatePhoto(name);
  return photo ? <img className="md-face" src={photo} alt="" /> : <span className="md-face md-face-letter" aria-hidden="true">{name[0]}</span>;
}

function Row({ card, row, texted, composer, onText, onCancel, onChange, onSend, sending, nowMs }: {
  card: MoneyCard; row: MoneyRow; texted: TextedMarks[string] | undefined; composer: Composer | null; nowMs: number; sending: boolean;
  onText: () => void; onCancel: () => void; onChange: (text: string) => void; onSend: () => void;
}) {
  const kind = sendKind(card.key, row);
  const open = composer?.card === card.key && composer.phone === row.phone;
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
          <button type="button" className={`md-b${texted ? "" : " is-primary"}`} disabled={open} onClick={onText}>{kind === "card_link" ? "Text card link" : "Text"}</button>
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

function CardMessage({ card, time, texted, composer, setComposer, startText, send, sending, nowMs }: {
  card: MoneyCard; time: string; texted: TextedMarks; composer: Composer | null; setComposer: (value: Composer | null) => void;
  startText: (card: MoneyCard, row: MoneyRow) => void; send: () => void; sending: boolean; nowMs: number;
}) {
  const [all, setAll] = useState(false);
  const rows = all ? card.rows : card.rows.slice(0, ROWS_FIRST);
  const index = ["quoted", "regulars", "one_time", "at_risk"].indexOf(card.key) + 1;
  return (
    <div className="md-msg">
      <Face name={card.teammate} />
      <div>
        <div className="md-whoami"><b>{card.teammate}</b>{TEAMMATE_ROLE[card.teammate]} · {time}</div>
        <p className="md-line">{CARD_INTRO[card.key]}</p>
        <section className="md-card" aria-label={card.title}>
          <header className="md-ch">
            <strong>{index} · {card.title}</strong>
            <span className="md-order">{card.order}</span>
            <span className="md-meta">{peopleLabel(card)}</span>
            <span className={`md-total${card.key === "at_risk" ? " is-red" : ""}`}>{summaryAmount(card)}</span>
          </header>
          {rows.length ? rows.map((row) => (
            <Row key={row.phone + (row.bookingId ?? "")} card={card} row={row} texted={texted[textedKey(card.key, row.phone)]} nowMs={nowMs}
              composer={composer} sending={sending} onText={() => startText(card, row)} onCancel={() => setComposer(null)}
              onChange={(text) => composer && setComposer({ ...composer, text })} onSend={send} />
          )) : <div className="md-empty">Nobody on this list today.</div>}
          {card.rows.length > ROWS_FIRST && !all ? <button type="button" className="md-more" onClick={() => setAll(true)}>Show all {card.count}</button> : null}
          {all && card.count > card.rows.length ? <div className="md-more is-note">Showing the first {card.rows.length} of {card.count}.</div> : null}
        </section>
      </div>
    </div>
  );
}

export default function BaseboardMoneyDesk() {
  const utils = trpc.useUtils();
  const board = trpc.moneyDesk.board.useQuery(undefined, { retry: false, refetchOnWindowFocus: false, staleTime: 5 * 60_000 });
  const draft = trpc.moneyDesk.draft.useMutation();
  const mark = trpc.moneyDesk.markTexted.useMutation();
  const sendText = trpc.leads.sendWorkspaceMessage.useMutation();
  const createLink = trpc.bookingPaymentLink.create.useMutation();
  const sendLink = trpc.bookingPaymentLink.send.useMutation();
  const [composer, setComposer] = useState<Composer | null>(null);
  const nowMs = Date.now();

  const data = board.data as { snapshot: MoneySnapshot; texted: TextedMarks } | undefined;
  const snapshot = data?.snapshot;
  const texted = data?.texted ?? {};
  const time = snapshot ? new Date(snapshot.builtAtMs).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) : "";
  const sending = sendText.isPending || sendLink.isPending || mark.isPending;

  const startText = async (card: MoneyCard, row: MoneyRow) => {
    const kind = sendKind(card.key, row);
    const base = { card: card.key, phone: row.phone, kind, text: "", fromAi: false, loading: true } as Composer;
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
    if (!composer || !snapshot) return;
    const card = snapshot.cards.find((item) => item.key === composer.card);
    const row = card?.rows.find((item) => item.phone === composer.phone);
    if (!card || !row) return;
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
      if (marks) utils.moneyDesk.board.setData(undefined, (current) => current ? { ...current, texted: marks.texted } : current);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The text wasn't sent.");
    }
  };

  return (
    <BbShell active="money">
      <div className="md-page">
        <div className="md-bar">
          <h1>💰 Money Desk</h1>
          <span className="md-sub">Money we can win back, refreshed every morning at 7 AM</span>
          {snapshot ? <span className="md-updated">{updatedLabel(snapshot, nowMs)}</span> : null}
        </div>
        <div className="md-feed">
          {board.isLoading ? <div className="md-loading">Getting today's lists…</div> : null}
          {board.error ? <div className="md-loading">The Money Desk couldn't load: {board.error.message}</div> : null}
          {snapshot ? (
            <>
              <div className="md-msg">
                <Face name="Maya" />
                <div>
                  <div className="md-whoami"><b>Maya</b>{time}</div>
                  <p className="md-line">{mayaGreeting(snapshot)}</p>
                  <div className="md-sum">
                    <p>Today's Money Desk</p>
                    {snapshot.cards.map((card) => (
                      <div key={card.key}><small>{SUMMARY_LABEL[card.key]}</small><strong>{summaryAmount(card)}</strong><span>{peopleLabel(card)}</span></div>
                    ))}
                  </div>
                </div>
              </div>
              {snapshot.cards.map((card) => (
                <CardMessage key={card.key} card={card} time={time} texted={texted} composer={composer} setComposer={setComposer} nowMs={nowMs}
                  startText={(c, r) => { void startText(c, r); }} send={() => { void send(); }} sending={sending} />
              ))}
            </>
          ) : null}
        </div>
      </div>
    </BbShell>
  );
}
