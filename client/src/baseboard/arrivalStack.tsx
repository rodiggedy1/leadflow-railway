// Arrival cards (owner-approved 2026-12-31, "let's do arrival cards"): one column at the top right of every board page.
// Top to bottom: the new-lead card (one at a time with "+N more"; it stays until someone claims or closes it, owner: "keep
// leads open until closed"), the mention cards (their own "+N more"), then new-text cards (the 3 newest, one under another,
// staying until closed or opened, on every page; owner-approved 2027-01-01, "Every page"). One column, so nothing covers anything else ("same location
// for mentions as well"); it never grows past the screen. Under them, the top bar's latest-10 list (owner-approved
// 2026-12-31, "Build the card look": Texts, Leads and Tasks slide their latest 10 in here as the same cards).
import React, { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./arrivals.css";

export type ArrivalSlots = { leads: HTMLElement | null; mentions: HTMLElement | null; texts: HTMLElement | null; list: HTMLElement | null };
const NO_SLOTS: ArrivalSlots = { leads: null, mentions: null, texts: null, list: null };
export const ArrivalSlotsContext = createContext<ArrivalSlots>(NO_SLOTS);

/** The column itself. Rendered once by the board shell; children get the slots through the context. */
export function ArrivalStack({ children }: { children: ReactNode }) {
  const [leads, setLeads] = useState<HTMLElement | null>(null);
  const [mentions, setMentions] = useState<HTMLElement | null>(null);
  const [texts, setTexts] = useState<HTMLElement | null>(null);
  const [list, setList] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => leads || mentions || texts || list ? { leads, mentions, texts, list } : NO_SLOTS, [leads, mentions, texts, list]);
  return (
    <ArrivalSlotsContext.Provider value={slots}>
      {children}
      <div className="bb-arrivals">
        <div className="bb-arrivals-leads" ref={setLeads} />
        <div className="bb-arrivals-mentions" ref={setMentions} />
        <div className="bb-arrivals-texts" ref={setTexts} />
        <div className="bb-arrivals-list" ref={setList} />
      </div>
    </ArrivalSlotsContext.Provider>
  );
}

/** Draws `card` into the leads, mentions, texts or list slot; where there is no column (a page without the shell), it stays in place. */
export function InArrivalSlot({ slot, children }: { slot: keyof ArrivalSlots; children: ReactNode }) {
  const target = useContext(ArrivalSlotsContext)[slot];
  return target ? createPortal(children, target) : <>{children}</>;
}
