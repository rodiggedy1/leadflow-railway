/**
 * "Live board updates" switch (owner-approved 2027-01-02, "Build upgraded stage 2"), Settings → General, admin staff only.
 *
 * On (the default, also when the setting was never saved): boards catch up on missed live signals after a reconnect, download
 * only what changed, show Claim / Mark done at once, and check in full every 2 minutes.
 * Off: boards work exactly as before this release. The setting is one app_settings row, written only when someone switches it.
 */
import { getDb } from "./db";
import { appSettings } from "../drizzle/schema";

export const LIVE_BOARD_UPDATES_SETTING = "liveBoardUpdates";

export function readLiveBoardUpdates(value: string | null | undefined): boolean {
  return (value ?? "true").trim() !== "false";
}

export async function liveBoardUpdatesOn(read?: (key: string, fallback: string) => Promise<string>): Promise<boolean> {
  try {
    const value = await (read ?? (await import("./settingsRouter")).getSetting)(LIVE_BOARD_UPDATES_SETTING, "true");
    return readLiveBoardUpdates(value);
  } catch { return true; }
}

export async function saveLiveBoardUpdates(enabled: boolean): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const value = enabled ? "true" : "false";
  await db.insert(appSettings).values({ key: LIVE_BOARD_UPDATES_SETTING, value, label: "Live board updates",
    description: "Boards catch up after a reconnect, download only what changed, and show card clicks at once. Off: boards work as before.", fieldType: "text" })
    .onDuplicateKeyUpdate({ set: { value } });
}
