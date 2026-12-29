/**
 * Gmail notices answered without AI (AI cost change 6, corrected 2026-12-29 at the owner's request: "The purpose of rule-based
 * cards is to eliminate unnecessary AI spending, not eliminate actions that the AI previously performed").
 *
 * Only the cards where the AI has nothing to do but say what a person must do are answered here: Gmail signed out, and the
 * inbox alerts failing or ending (playbook item 39: "you can't fix these. Write one plain line on what broke and what a person
 * needs to do, once"). Every card where a teammate can look something up, text, call, follow up, set a timer or decide goes to
 * the AI: late and no-show cards, ETA results, Launch27 changes, sync alerts, customer tasks and all the rest.
 *
 * It only reads the card. It never texts, calls, emails, charges, closes a card or changes a booking.
 */
import type { ChatRow } from "./chat";

export type RuleState = "handled" | "checked" | "needs_you";
/** What LeadFlow says: which rule, how the card ends, the message, and the short line on the card. */
export type RuleAnswer = { rule: string; state: RuleState; text: string; summary: string };
type RuleCard = Pick<ChatRow, "id" | "quickAction" | "metadata" | "threadParentId">;

const answer = (rule: string, state: RuleState, text: string, summary: string): RuleAnswer => ({ rule, state, text, summary });
function parse(metadata: string | null | undefined): Record<string, unknown> {
  try { const value = JSON.parse(metadata ?? "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; }
}

export function systemAnswer(kind: string, meta: Record<string, unknown>): RuleAnswer | null {
  if (kind === "gmail_reauth_required") return answer("gmail_signin", "needs_you",
    "Gmail is signed out, so new emails aren't coming into LeadFlow. Someone with the Gmail login needs to open the two links on this card, in order: sign in again, then turn the inbox alerts back on.",
    "Sign in to Gmail again with the two links on this card.");
  if (kind === "cron_failure" && meta.cronName === "gmail-watch-renew") return answer("gmail_alerts", "needs_you",
    "LeadFlow couldn't renew the Gmail inbox alerts, so new emails may stop showing up. Someone needs to open the link on this card to renew them.",
    "Renew the Gmail inbox alerts with the link on this card.");
  if (kind === "gmail_watch_expiring") {
    const hours = Number(meta.hoursRemaining);
    if (meta.hoursRemaining == null || !Number.isFinite(hours) || hours <= 0) return answer("gmail_alerts", "needs_you",
      "The Gmail inbox alerts are off, so new emails may not show up. Someone needs to open the link on this card to turn them back on.",
      "Turn the Gmail inbox alerts back on with the link on this card.");
    // Renewed twice a day: with less than that left, a person should not wait for it, so the AI looks at it.
    if (hours < 13) return null;
    return answer("gmail_alerts", "checked", `The Gmail inbox alerts end in about ${Math.round(hours)} hours. LeadFlow renews them by itself at 6 AM and 6 PM, so there's nothing to do now. If emails stop coming in before that, open the link on this card.`,
      "LeadFlow renews the Gmail inbox alerts by itself at 6 AM and 6 PM.");
  }
  return null;
}

/** LeadFlow's own answer for this card, or null: the AI works it. */
export function ruleAnswer(card: RuleCard): RuleAnswer | null {
  return card.quickAction && !card.threadParentId ? systemAnswer(card.quickAction, parse(card.metadata)) : null;
}
