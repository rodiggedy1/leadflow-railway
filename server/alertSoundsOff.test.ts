// Owner, 2026-12-26: "turn off all notifications ... sound only turned off".
// Every alert sound is off; desktop pop-ups still show, without a system sound.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const IMPORT = 'import { ALERT_SOUNDS_OFF } from "@/lib/alertSounds";';

describe("alert sounds", () => {
  it("one switch, set to off", () => {
    expect(read("client/src/lib/alertSounds.ts")).toContain("export const ALERT_SOUNDS_OFF = true;");
  });

  const guarded: Array<[string, string]> = [
    ["client/src/hooks/useNotificationSound.ts", "if (muted || ALERT_SOUNDS_OFF) return;"],
    ["client/src/components/CommandChat.tsx", "const playCelebrationSound = useCallback(() => {\n    if (ALERT_SOUNDS_OFF) return;"],
    ["client/src/pages/OpsChat.tsx", "return; }\n    if (ALERT_SOUNDS_OFF) return;"],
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

  // Owner-approved 2026-12-26: "we need to turn back on audio for leads and mentions and super alerts".
  it("lead, mention and super-alert sounds are back on, one tab only, and the mute button still silences them", () => {
    const switches = read("client/src/lib/alertSounds.ts");
    for (const name of ["LEAD_SOUND_ON", "MENTION_SOUND_ON", "SUPER_ALERT_SOUND_ON"]) expect(switches).toContain(`export const ${name} = true;`);
    const chat = read("client/src/pages/CommandChatExactLive.tsx");
    expect(chat).toContain('import { LEAD_SOUND_ON } from "@/lib/alertSounds";');
    expect(chat).toContain("if (newLeads.length > 0 && isNotifLeader && !notifMuted && LEAD_SOUND_ON) {");
    expect(chat).not.toContain("ALERT_SOUNDS_OFF");
    const boardLeads = read("client/src/baseboard/BoardLeadsRuntime.tsx");
    expect(boardLeads).toContain("function playChime() {\n  if (!LEAD_SOUND_ON) return;");
    expect(boardLeads).not.toContain("ALERT_SOUNDS_OFF");
    const mentions = read("client/src/components/MentionAlerts.tsx");
    expect(mentions).toContain("if (!MENTION_SOUND_ON || muted()) return;");
    expect(mentions).toContain("if (!SUPER_ALERT_SOUND_ON || muted()) return;");
    expect(mentions).toContain('const MUTE_KEY = "ops_notification_muted";');
    // Quieter mentions (owner, 2027-01-02): one sound per burst, only for people's mentions you aren't looking at.
    expect(mentions).toContain("if (claimSound(storage(), MENTION_SOUND_KEY, Math.max(...ringing)) && ringAllowed(storage(), Date.now())) playMentionSound();");
    expect(mentions).toContain("if (fresh.length && claimSound(storage(), SUPER_ALERT_SOUND_KEY, Math.max(...fresh))) playSuperAlertSound();");
  });

  it("the caller hears ringing on an outgoing staff call until it is answered, declined, missed or hung up", () => {
    const calls = read("client/src/components/StaffCalls.tsx");
    expect(calls).toContain('const ringback = call.role === "caller" && status === "ringing";');
    expect(calls).toContain("useEffect(() => ringback ? startRingback() : undefined, [ringback]);");
    expect(calls).toMatch(/function startRingback\(\): \(\) => void \{[\s\S]*?clearInterval[\s\S]*?close\(\)/);
  });

  it("a call from a teammate still rings (owner, 2026-12-26: \"a call from a teammate should ring\")", () => {
    const calls = read("client/src/components/StaffCalls.tsx");
    expect(calls).not.toContain("ALERT_SOUNDS_OFF");
    expect(calls).toContain("useEffect(() => (ringingId && silencedId !== ringingId ? startIncomingRing() : undefined), [ringingId, silencedId]);");
    // owner, 2026-12-26: "not hearing any ringing". The ring is made in the page and made ready at the first click or key.
    expect(calls).toContain('window.addEventListener("pointerdown", unlock, true);');
    expect(calls).toMatch(/function startIncomingRing\(\): \(\) => void \{[\s\S]*?return \(\) => window\.clearInterval\(timer\);/);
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
