/**
 * "Callbacks waiting" in Command Chat (owner-approved 2026-12-17, fix 4): callers who asked Madison for a callback and
 * have not been ticked done yet. Pure display rules; the list itself is read from callback_tasks.
 */
export const CALLBACK_OVERDUE_MINUTES = 120;

export type WaitingCallback = {
  id: number;
  callerName: string | null;
  callerPhone: string;
  preferredCallbackTime: string | null;
  notes: string | null;
  createdAtMs: number;
};

/** "Just now", "12 min ago", "3 h 5 min ago", "2 days ago"; orange (overdue) from 2 hours. */
export function callbackAge(createdAtMs: number, nowMs: number): { label: string; overdue: boolean } {
  const minutes = Math.max(0, Math.floor((nowMs - createdAtMs) / 60_000));
  const overdue = minutes >= CALLBACK_OVERDUE_MINUTES;
  if (minutes < 1) return { label: "Just now", overdue };
  if (minutes < 60) return { label: `${minutes} min ago`, overdue };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { label: `${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""} ago`, overdue };
  const days = Math.floor(hours / 24);
  return { label: `${days} day${days === 1 ? "" : "s"} ago`, overdue };
}

/** (202) 555-0101 for US numbers; anything else is shown as saved. */
export function formatCallbackPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : phone;
}
