import { createContext, useContext, useId, useLayoutEffect, type ReactNode } from "react";

/**
 * Where a waiting message goes on its card (owner, 2026-12-30: "use the existing cards and add the buttons on there"): the
 * words in the card's own grey panel, the buttons in the card's own bottom row. The board gives the pieces (./CardSends);
 * the card's bottom row shows them, or else the card itself. Only one place does.
 */
export type CardSendParts = {
  /** The words, in the card's grey panel. */
  panels: ReactNode;
  /** The bottom row: `lead` before Don't send / Send it; `usual` is the card's normal row, for when there is nothing to click yet. */
  foot: (lead: ReactNode, usual: ReactNode) => ReactNode;
};
type Slot = { parts: CardSendParts; place: string | null; join: (id: string, level: number) => () => void };
export const CardSendSlot = createContext<Slot | null>(null);

/** 2 = the card's bottom row, 1 = the card itself. */
export function useCardSendSlot(level: 1 | 2): CardSendParts | null {
  const slot = useContext(CardSendSlot), id = useId(), join = slot?.join;
  useLayoutEffect(() => join?.(id, level), [join, id, level]);
  return slot?.place === id ? slot.parts : null;
}
