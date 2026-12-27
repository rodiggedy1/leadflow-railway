// Same-day card facts (owner, 2026-12-27: "make sure they post the card in the thread with good styling"): the team,
// the customer and the times a same-day card already holds in its details, shown in the card's grey box. Display only.
export const SAME_DAY_FACT_KINDS: ReadonlySet<string> = new Set(["possible_noshow", "noshow_alert", "stale_eta", "post_start_overdue", "eta_call_result"]);

export type SameDayFact = [label: string, value: string, className?: string];

function parse(metadata: string | null | undefined): Record<string, unknown> {
  if (!metadata) return {};
  try { const value = JSON.parse(metadata); return value && typeof value === "object" ? value as Record<string, unknown> : {}; } catch { return {}; }
}

const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

/** The facts for a same-day card (none for any other card, or when its details hold none). */
export function sameDayCardFacts(quickAction: string | null | undefined, metadata: string | null | undefined): SameDayFact[] {
  if (!quickAction || !SAME_DAY_FACT_KINDS.has(quickAction)) return [];
  const meta = parse(metadata);
  const late = typeof meta.minutesPast === "number" && Number.isFinite(meta.minutesPast) && meta.minutesPast > 0 ? `${Math.round(meta.minutesPast)} min` : null;
  const rows: Array<SameDayFact | null> = [
    text(meta.cleanerName) ? ["Team", text(meta.cleanerName)!] : null,
    text(meta.customerName) ? ["Customer", text(meta.customerName)!] : null,
    text(meta.timeStr) ?? text(meta.scheduledTime) ? ["Scheduled", (text(meta.timeStr) ?? text(meta.scheduledTime))!] : null,
    text(meta.etaStr) ?? text(meta.etaTimeStr) ? ["ETA", (text(meta.etaStr) ?? text(meta.etaTimeStr))!] : null,
    late ? ["Started", `${late} ago`, "is-warn"] : null,
  ];
  return rows.filter((row): row is SameDayFact => row !== null);
}
