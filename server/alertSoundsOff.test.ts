// Owner, 2026-12-26: "turn off all notifications ... sound only turned off".
// Every alert sound is off; desktop pop-ups still show, without a system sound.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const IMPORT = 'import { ALERT_SOUNDS_OFF } from "@/lib/alertSounds";';

describe("alert sounds are off", () => {
  it("one switch, set to off", () => {
    expect(read("client/src/lib/alertSounds.ts")).toContain("export const ALERT_SOUNDS_OFF = true;");
  });

  const guarded: Array<[string, string]> = [
    ["client/src/hooks/useNotificationSound.ts", "if (muted || ALERT_SOUNDS_OFF) return;"],
    ["client/src/pages/CommandChatExactLive.tsx", "if (newLeads.length > 0 && isNotifLeader && !notifMuted && !ALERT_SOUNDS_OFF) {"],
    ["client/src/components/CommandChat.tsx", "const playCelebrationSound = useCallback(() => {\n    if (ALERT_SOUNDS_OFF) return;"],
    ["client/src/pages/OpsChat.tsx", "return; }\n    if (ALERT_SOUNDS_OFF) return;"],
    ["client/src/baseboard/BoardLeadsRuntime.tsx", "function playChime() {\n  if (ALERT_SOUNDS_OFF) return;"],
    ["client/src/baseboard/BoardReminderPopup.tsx", "function playBell() {\n  if (ALERT_SOUNDS_OFF) return;"],
    ["client/src/components/ReminderPopup.tsx", "if (!ALERT_SOUNDS_OFF) try {\n      const ctx = new (window.AudioContext"],
    ["client/src/hooks/useNewReplyNotifier.ts", "function playChime() {\n  if (ALERT_SOUNDS_OFF) return;"],
    ["client/src/components/SuperAlertWatcher.tsx", "if (muted || ALERT_SOUNDS_OFF) return;"],
  ];
  it.each(guarded)("%s checks the switch before playing", (path, line) => {
    const source = read(path);
    expect(source).toContain(IMPORT);
    expect(source).toContain(line);
  });

  it("a call from a teammate still rings (owner, 2026-12-26: \"a call from a teammate should ring\")", () => {
    const calls = read("client/src/components/StaffCalls.tsx");
    expect(calls).not.toContain("ALERT_SOUNDS_OFF");
    expect(calls).toContain("const ring = () => {\n      try {\n        const audio = new Audio(RING_URL);");
    expect(calls).not.toContain("silent: true");
  });

  it("desktop pop-ups still show, without a system sound", () => {
    expect(read("client/src/components/CommandChatSlack.tsx")).toContain("tag: alert.tag, silent: true });");
    expect(read("client/src/hooks/useOsNotification.ts").match(/silent: true,/g)).toHaveLength(2);
    const sw = read("client/public/sw.js");
    expect(sw).toContain("silent: true,");
    expect(sw).not.toContain("silent: false");
    expect(sw).toContain("self.registration.showNotification(title, {");
  });
});
