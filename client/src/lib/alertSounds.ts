// Owner, 2026-12-26: "turn off all notifications ... sound only".
// While this is true, these alerts play no sound: chat chimes, reply chimes, reminder bells.
// A call from a teammate still rings. Desktop pop-ups still show, silently.
// Recordings, the morning update and meeting voices you start yourself still play.
// To bring those sounds back, set this to false.
export const ALERT_SOUNDS_OFF = true;

// Owner-approved 2026-12-26: "we need to turn back on audio for leads and mentions and super alerts".
// These three play again (one tab only, and the mute button still silences them), whatever ALERT_SOUNDS_OFF says.
export const LEAD_SOUND_ON = true;
export const MENTION_SOUND_ON = true;
export const SUPER_ALERT_SOUND_ON = true;
