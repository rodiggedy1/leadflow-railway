import { CLAUDE_CUSTOMER_TASK_ACTION } from "./claudeCustomerTasks";

/**
 * Cards the board feed never shows: the same rules as isHiddenCommandNotification / isServiceAlert in
 * client/src/pages/CommandChatExactLive.tsx (kept there unchanged). The sidebar board numbers use this copy so a number
 * never counts a card nobody can see (owner, 2026-12-21: "they should not come back after i read it").
 * server/boardNumbersHidden.test.ts fails if this copy and the page's rules ever disagree.
 */
export const HIDDEN_COMMAND_QUICK_ACTIONS = [
  "new_lead",
  "escalation_nudge",
  "call_summary",
  "call_ended",
  "call_debrief",
  "missed_call",
  "madison_sms_draft",
  "madison_email_draft",
  "madison_auto_sent",
] as const;

/** The fields the rules read. `role` is the stored authorRole. */
export type BoardCardFields = { quickAction?: string | null; role?: string | null; body?: string | null };

export function isHiddenCommandNotification(message: BoardCardFields): boolean {
  if (message.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return false;
  if (HIDDEN_COMMAND_QUICK_ACTIONS.includes(message.quickAction as (typeof HIDDEN_COMMAND_QUICK_ACTIONS)[number])) return true;
  if (message.quickAction === "sync_watchdog") return true;
  if (message.role === "system" && /\bSync Alert\b/i.test(message.body ?? "")) return true;
  return message.quickAction === "unanswered_alarm" && /new .*lead/i.test(message.body ?? "");
}

export function isServiceAlert(message: BoardCardFields): boolean {
  if (message.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return false;
  if (message.role !== "system") return false;
  return message.quickAction === "post_start_overdue"
    || message.quickAction === "possible_noshow"
    || /\bno\s*-?\s*check-?in\b/i.test(message.body ?? "");
}

/** True when the board feed leaves this card out. */
export function isHiddenBoardCard(message: BoardCardFields): boolean {
  return isHiddenCommandNotification(message) || isServiceAlert(message);
}
