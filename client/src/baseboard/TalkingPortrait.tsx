// Talking photos in the morning meeting (owner-approved 2026-12-20): a teammate's photo that talks while they speak — the
// mouth follows how loud their voice is (./talkingVoice), they blink, and the head moves a little. The still photo is
// always there underneath; the moving picture is drawn over it only while they speak, and never when the teammate has
// no marks (./talkingFaces), the browser can't draw it, or the person asked their device for less motion.
import { useEffect, useRef, useState } from "react";
import { faceMarksFor } from "./talkingFaces";
import { createTalkingRenderer } from "./talkingPortraitGl";
import { currentVoiceLevel, easeMouth, mouthOpenFor, rhythmLevel } from "./talkingVoice";

const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function TalkingPortrait({ src, name, alt, talking }: { src: string; name: string; alt: string; talking: boolean }) {
  const marks = faceMarksFor(name);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [drawn, setDrawn] = useState(false);
  const active = talking && Boolean(marks) && !reducedMotion();

  useEffect(() => {
    if (!active || !marks || !canvas.current) return;
    const target = canvas.current;
    let stopped = false;
    let frame = 0;
    let dispose: (() => void) | null = null;
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      if (stopped) return;
      const renderer = createTalkingRenderer(target, image, marks);
      if (!renderer) return; // the still photo stays
      dispose = renderer.dispose;
      const began = performance.now();
      let last = began, open = 0, wide = 1, nextBlink = began + 900 + Math.random() * 1500, blinkAt = -1;
      const tick = (now: number) => {
        if (stopped) return;
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        const seconds = (now - began) / 1000;
        const level = currentVoiceLevel(now) ?? rhythmLevel(seconds);
        open = easeMouth(open, mouthOpenFor(level), dt);
        // The lips round and stretch a little as the sounds change.
        const shape = 0.94 + 0.12 * Math.sin(seconds * 5.3 + Math.sin(seconds * 1.7) * 2);
        wide = easeMouth(wide, open > 0.15 ? shape : 1, dt);
        let blink = 0;
        if (now >= nextBlink && blinkAt < 0) blinkAt = now;
        if (blinkAt >= 0) {
          const t = (now - blinkAt) / 170;
          blink = t < 0.45 ? t / 0.45 : t < 1 ? 1 - (t - 0.45) / 0.55 : 0;
          if (t >= 1) { blinkAt = -1; nextBlink = now + 2600 + Math.random() * 2800; }
        }
        renderer.draw(open, wide, blink);
        const tilt = Math.sin(seconds * 0.9) * 0.6 + Math.sin(seconds * 2.3) * 0.25;
        const lift = Math.sin(seconds * 1.3) * 0.8 + open * 0.6;
        target.style.transform = `translate(${(Math.sin(seconds * 0.7) * 0.8).toFixed(2)}px, ${lift.toFixed(2)}px) rotate(${tilt.toFixed(3)}deg) scale(1.02)`;
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame((now) => { setDrawn(true); tick(now); });
    };
    image.src = src;
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      dispose?.();
      setDrawn(false);
    };
  }, [active, src, marks]);

  return (
    <span className="bb-talkface">
      <img src={src} alt={alt} />
      {active ? <canvas ref={canvas} aria-hidden="true" className={drawn ? "bb-talkface-drawn" : undefined} /> : null}
    </span>
  );
}
