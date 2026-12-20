// Talking photos in the morning meeting (owner-approved 2026-12-20): the speaking teammate's photo moves its mouth with
// their voice, blinks and moves a little. Screen only: the call, the voices and the server are unchanged.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FACE_MARKS, faceMarksFor } from "../client/src/baseboard/talkingFaces";
import {
  LEVEL_FRESH_MS, currentVoiceLevel, easeMouth, mouthOpenFor, rhythmLevel, setVoiceLevel, setVoiceQuiet,
} from "../client/src/baseboard/talkingVoice";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");

describe("every teammate photo has face marks", () => {
  const photoNames = [...read("client/src/baseboard/boardRoom.ts").match(/const PHOTOS[^=]*=\s*\{([^}]*)\}/)![1].matchAll(/(\w+):/g)].map((m) => m[1]);

  it("all 19 teammates", () => {
    expect(photoNames).toHaveLength(19);
    for (const name of photoNames) expect(faceMarksFor(name), name).not.toBeNull();
    expect(Object.keys(FACE_MARKS).sort()).toEqual(photoNames.map((name) => name.toLowerCase()).sort());
  });

  it("marks sit inside the photo, mouth below the eyes and above the chin", () => {
    for (const [name, m] of Object.entries(FACE_MARKS)) {
      for (const value of [m.x, m.y, m.hw, m.chin, m.nose, ...m.eyes.flatMap((eye) => [eye.x, eye.y, eye.a, eye.b])]) {
        expect(value, name).toBeGreaterThan(0);
        expect(value, name).toBeLessThan(1);
      }
      for (const eye of m.eyes) expect(eye.y, name).toBeLessThan(m.y);
      expect(m.y + m.chin, name).toBeLessThan(1);
    }
  });

  it("lookup ignores case and spaces; unknown names get none (the photo stays still)", () => {
    expect(faceMarksFor(" MAYA ")).toBe(FACE_MARKS.maya);
    expect(faceMarksFor("Sprig")).toBeNull();
  });

  it("teammates with glasses do not blink (it would bend the frames)", () => {
    expect(FACE_MARKS.mabel.glasses).toBe(true);
    expect(FACE_MARKS.maya.glasses).toBeUndefined();
    expect(read("client/src/baseboard/talkingPortraitGl.ts")).toMatch(/marks\.glasses \? 0 :/);
  });
});

describe("mouth follows the voice", () => {
  it("quiet keeps it closed, loud opens it, never past fully open", () => {
    expect(mouthOpenFor(0)).toBe(0);
    expect(mouthOpenFor(0.03)).toBe(0);
    expect(mouthOpenFor(0.3)).toBeGreaterThan(mouthOpenFor(0.1));
    expect(mouthOpenFor(1)).toBe(1);
  });

  it("the talking rhythm stays between closed and open", () => {
    let low = 1, high = 0;
    for (let t = 0; t < 10; t += 0.01) { const v = rhythmLevel(t); low = Math.min(low, v); high = Math.max(high, v); }
    expect(low).toBeGreaterThanOrEqual(0.08);
    expect(high).toBeLessThanOrEqual(0.63 + 1e-9);
    expect(high - low).toBeGreaterThan(0.3);
  });

  it("easing moves toward the target and opens faster than it closes", () => {
    const opening = easeMouth(0, 1, 0.016);
    const closing = 1 - easeMouth(1, 0, 0.016);
    expect(opening).toBeGreaterThan(0);
    expect(opening).toBeLessThan(1);
    expect(opening).toBeGreaterThan(closing);
    expect(easeMouth(0.4, 0.4, 0.5)).toBeCloseTo(0.4);
  });

  it("a measured level counts while fresh; then the rhythm, or closed while paused", () => {
    setVoiceQuiet(false);
    setVoiceLevel(0.7, 1000);
    expect(currentVoiceLevel(1000 + LEVEL_FRESH_MS)).toBe(0.7);
    expect(currentVoiceLevel(1001 + LEVEL_FRESH_MS)).toBeNull();
    setVoiceQuiet(true);
    expect(currentVoiceLevel(5000)).toBe(0);
    setVoiceLevel(5, 6000);
    expect(currentVoiceLevel(6000)).toBe(1);
    setVoiceLevel(Number.NaN, 7000);
    expect(currentVoiceLevel(7000)).toBe(0);
    setVoiceQuiet(false);
  });
});

describe("wiring (screen only)", () => {
  it("the meeting tile shows the talking photo for the teammate speaking", () => {
    const meeting = read("client/src/baseboard/MorningMeeting.tsx");
    expect(meeting).toContain('import { TalkingPortrait } from "./TalkingPortrait";');
    expect(meeting).toMatch(/<TalkingPortrait src=\{member\.portrait\} name=\{member\.name\} alt=\{member\.name\} talking=\{speakingNow === member\.key\} \/>/);
  });

  it("the still photo is always there; the moving one only while talking and not with reduced motion", () => {
    const portrait = read("client/src/baseboard/TalkingPortrait.tsx");
    expect(portrait).toMatch(/<img src=\{src\} alt=\{alt\}/);
    expect(portrait).toContain("prefers-reduced-motion");
  });

  it("the live call only reads Vapi's loudness, and not while muted", () => {
    const talk = read("client/src/baseboard/useMeetingTalk.ts");
    expect(talk).toMatch(/call\.on\("volume-level", \(level: number\) => \{ if \(vapi\.current === call && !muted\.current\) setVoiceLevel\(level\); \}\);/);
  });

  it("recorded updates are measured from a copy of the sound (never Firefox's muting version)", () => {
    const home = read("client/src/pages/BaseboardHome.tsx");
    expect(home).toContain("levelWatch.current = watchClipLevel(audio)");
    expect(home).toContain("setVoiceQuiet(true)");
    const voice = read("client/src/baseboard/talkingVoice.ts");
    expect(voice).toContain("captureStream");
    expect(voice).not.toMatch(/mozCaptureStream\s*\(/);
  });

  it("styles stay inside the Baseboard", () => {
    const css = read("client/src/baseboard/baseboard.css");
    expect(css).toContain(".bb-root .bb-talkface canvas {");
  });
});
