/**
 * Felix on his own (owner, 2026-12-30: "Temporarily disable Felix's autonomous AI activity immediately … Make this
 * reversible with a simple switch"). One switch in Settings, off from this release on:
 * - Off: Felix is never started by LeadFlow itself: not for a new card, not to look at a card again, not for a timer, not
 *   to pick up work cut short, not for another teammate's hand-off, not for the 7:00 AM morning check. His cards, alerts
 *   and texts to the office are made exactly as before, and close themselves on the team's tap as they did before AI
 *   teammates worked them. Nobody else is started in his place. A person who tags or replies to Felix still gets him.
 * - On: everything as before. Cards made while he was off are not picked up afterwards (only those made since).
 * Saved in app_settings (key below): "off", or "on:<time it was turned on>". No row: off.
 */
export const FELIX_NAME = "Felix";
export const FELIX_ON_OWN_SETTING = "felixOnOwn";
/** What a timer of his shows when it comes due while he is off. */
export const FELIX_PAUSED_NOTE = "Felix's own follow-ups are paused in Settings";

export type FelixSwitch = { on: boolean; since: number | null };

/** Reads the saved value: "on" or "on:<ms>" is on; anything else (no row, "off", an unreadable value) is off. */
export function readFelixSwitch(value: string | null | undefined): FelixSwitch {
  const text = String(value ?? "").trim().toLowerCase();
  if (text !== "on" && !text.startsWith("on:")) return { on: false, since: null };
  const since = Number(text.slice(3));
  return { on: true, since: Number.isFinite(since) && since > 0 ? since : null };
}

export const felixSwitchValue = (on: boolean, nowMs: number): string => (on ? `on:${nowMs}` : "off");

export const isFelix = (name: string | null | undefined): boolean => String(name ?? "").trim().replace(/^@/, "").toLowerCase() === FELIX_NAME.toLowerCase();

/** The switch as saved. A read that fails counts as off (nothing is started on his own). */
export async function felixSwitch(read?: (key: string, fallback: string) => Promise<string>): Promise<FelixSwitch> {
  try {
    return readFelixSwitch(await (read ?? (await import("../settingsRouter")).getSetting)(FELIX_ON_OWN_SETTING, "off"));
  } catch { return { on: false, since: null }; }
}

/** May LeadFlow start this teammate on its own? Always yes for everyone but Felix; for Felix, only while the switch is on.
 * `createdAt`: for a card, when it was made; one made before Felix was turned back on is left for people. */
export function mayStartAlone(name: string | null | undefined, felix: FelixSwitch, createdAt?: Date | string | number | null): boolean {
  if (!isFelix(name)) return true;
  if (!felix.on) return false;
  if (felix.since === null || createdAt === undefined || createdAt === null) return true;
  const at = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime();
  return !Number.isFinite(at) || at >= felix.since;
}
