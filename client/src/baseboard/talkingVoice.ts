// Talking photos in the morning meeting (owner-approved 2026-12-20): how loud the teammate who is speaking is, right now.
// - Live call: Vapi's own "volume-level" reports (./useMeetingTalk).
// - A recorded update playing: the browser measures the clip as it plays (watchClipLevel), where it safely can.
// When nothing has been measured lately the mouth follows a steady talking rhythm (rhythmLevel) instead, and when the
// update is paused (voiceQuiet) it stays closed. Nothing here plays, stops or changes any sound.

/** A measured level counts for this long; after that the photo falls back to the talking rhythm. */
export const LEVEL_FRESH_MS = 400;

let measured = { level: 0, at: -Infinity };
let quiet = false;

/** A measured loudness, 0 (silent) … 1 (loud). */
export function setVoiceLevel(level: number, now: number = performance.now()) {
  measured = { level: Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0, at: now };
}
/** The update playing is paused (true) or playing again (false). */
export function setVoiceQuiet(value: boolean) {
  quiet = value;
}
/** The level to show now: the measured one while fresh, 0 while paused, else null (use the talking rhythm). */
export function currentVoiceLevel(now: number = performance.now()): number | null {
  if (now - measured.at <= LEVEL_FRESH_MS) return measured.level;
  return quiet ? 0 : null;
}

/** How far the mouth opens (0 … 1) for a loudness: quiet sounds keep it closed, loud ones open it wide. */
export function mouthOpenFor(level: number): number {
  const opened = (level - 0.04) / 0.5;
  return opened <= 0 ? 0 : Math.min(1, Math.pow(opened, 0.8));
}

/** A steady talking rhythm (about four syllables a second, with short pauses), for when no level is measured. */
export function rhythmLevel(seconds: number): number {
  const syllable = Math.max(0, Math.sin(2 * Math.PI * 4.2 * seconds + 1.3 * Math.sin(2 * Math.PI * 0.9 * seconds)));
  const phrase = 0.35 + 0.65 * Math.abs(Math.sin(2 * Math.PI * 0.33 * seconds));
  return 0.08 + 0.55 * syllable * phrase;
}

/** One step of easing the mouth toward where it should be: opens quickly, closes a little slower. */
export function easeMouth(current: number, target: number, dtSeconds: number): number {
  const rate = target > current ? 26 : 15;
  return current + (target - current) * (1 - Math.exp(-rate * Math.max(0, dtSeconds)));
}

type CapturingAudio = HTMLAudioElement & { captureStream?: () => MediaStream };
let context: AudioContext | null = null;

/** Measures a playing clip's loudness into setVoiceLevel until the returned stop is called. It listens to a copy of
 *  the sound (captureStream), so the clip itself always plays as before. Where the browser can't make that copy
 *  (Safari), or the copy stays silent (a clip from another site), nothing is measured and the photo uses the rhythm. */
export function watchClipLevel(audio: HTMLAudioElement): () => void {
  const element = audio as CapturingAudio;
  const Context = typeof window !== "undefined" ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) : undefined;
  if (typeof element.captureStream !== "function" || !Context) return () => undefined;
  let stopped = false;
  let frame = 0;
  let source: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  const start = () => {
    if (stopped || source) return;
    try {
      const stream = element.captureStream!();
      if (!stream.getAudioTracks().length) return;
      context = context ?? new Context();
      if (context.state === "suspended") void context.resume().catch(() => undefined);
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
    } catch {
      source = null; analyser = null;
      return;
    }
    const samples = new Float32Array(analyser.fftSize);
    const began = performance.now();
    let heard = false;
    const tick = () => {
      if (stopped || !analyser || !context) return;
      if (context.state === "running" && !element.paused) {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
        const rms = Math.sqrt(sum / samples.length);
        if (rms > 0.0005) heard = true;
        // Only trust the copy once it has carried sound; a copy that stays silent means it can't be measured.
        if (heard) setVoiceLevel(Math.min(1, rms * 6));
        else if (performance.now() - began > 2000) { stop(); return; }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    element.removeEventListener("playing", start);
    try { source?.disconnect(); } catch { /* already gone */ }
    source = null; analyser = null;
  };
  if (!element.paused && element.readyState >= 2) start();
  else element.addEventListener("playing", start);
  return stop;
}
