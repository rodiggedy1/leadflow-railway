// Board scroll pill and date bubble (owner approved the demo, 2026-12-18: "i still need some type of scroll bar to see
// where i am ... just not the big ugly ass shit" → "yes i like both of those fixes").
// A slim pill on the right edge of the board feed shows where you are; it widens when you point at it, you can drag it,
// and clicking the empty track jumps there. While you scroll, a bubble at the top shows the day you're looking at.
// Boards only; the old Command Chat page keeps its own scroll bar. Everything is drawn straight into the page on
// scroll (no React re-render), so scrolling stays smooth.
import { useEffect, useRef, type RefObject } from "react";
import { DATE_BUBBLE_HIDE_MS, dayAtTop, scrollPillGeometry, scrollTopForPillDrag, scrollTopForTrackPoint } from "./boardScroll";

const TRACK_INSET_PX = 8;
const BUBBLE_GAP_PX = 10;

export function BoardScrollPill({ streamRef }: { streamRef: RefObject<HTMLDivElement | null> }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stream = streamRef.current;
    const root = rootRef.current;
    const track = trackRef.current;
    const pill = pillRef.current;
    const bubble = bubbleRef.current;
    if (!stream || !root || !track || !pill || !bubble) return;

    let frame = 0;
    let hideTimer = 0;
    let drag: { y: number; scrollTop: number; pointerId: number } | null = null;

    const draw = () => {
      frame = 0;
      track.style.top = `${stream.offsetTop + TRACK_INSET_PX}px`;
      track.style.height = `${Math.max(0, stream.clientHeight - TRACK_INSET_PX * 2)}px`;
      bubble.style.top = `${stream.offsetTop + BUBBLE_GAP_PX}px`;
      const spot = scrollPillGeometry({ trackHeight: track.clientHeight, clientHeight: stream.clientHeight, scrollHeight: stream.scrollHeight, scrollTop: stream.scrollTop });
      track.style.visibility = spot.visible ? "visible" : "hidden";
      pill.style.height = `${spot.height}px`;
      pill.style.transform = `translateY(${spot.top}px)`;
    };
    const drawSoon = () => { if (!frame) frame = requestAnimationFrame(draw); };

    const showDay = () => {
      const streamTop = stream.getBoundingClientRect().top;
      const dividers = Array.from(stream.querySelectorAll<HTMLElement>(".bb-board-day")).map((divider) => ({ top: divider.getBoundingClientRect().top - streamTop, label: (divider.textContent ?? "").trim() }));
      const label = dayAtTop(dividers, TRACK_INSET_PX);
      if (!label) return;
      if (bubble.textContent !== label) bubble.textContent = label;
      root.classList.add("is-scrolling");
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => root.classList.remove("is-scrolling"), DATE_BUBBLE_HIDE_MS);
    };

    const onScroll = () => { drawSoon(); showDay(); };
    stream.addEventListener("scroll", onScroll, { passive: true });

    // The feed grows as cards, photos and agent lines arrive: watch the stream and each card for size changes.
    const resizeObserver = new ResizeObserver(drawSoon);
    const watchCards = () => {
      resizeObserver.disconnect();
      resizeObserver.observe(stream);
      for (const child of Array.from(stream.children)) resizeObserver.observe(child);
    };
    watchCards();
    const mutationObserver = new MutationObserver(() => { watchCards(); drawSoon(); });
    mutationObserver.observe(stream, { childList: true });

    const onPillDown = (event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      drag = { y: event.clientY, scrollTop: stream.scrollTop, pointerId: event.pointerId };
      pill.classList.add("is-dragging");
      pill.setPointerCapture(event.pointerId);
    };
    const onPillMove = (event: PointerEvent) => {
      if (!drag) return;
      stream.scrollTop = scrollTopForPillDrag({ startScrollTop: drag.scrollTop, movedPx: event.clientY - drag.y, trackHeight: track.clientHeight, pillHeight: pill.offsetHeight, clientHeight: stream.clientHeight, scrollHeight: stream.scrollHeight });
    };
    const onPillUp = (event: PointerEvent) => {
      if (drag && pill.hasPointerCapture(event.pointerId)) pill.releasePointerCapture(event.pointerId);
      drag = null;
      pill.classList.remove("is-dragging");
    };
    const onTrackDown = (event: PointerEvent) => {
      if (event.target !== track) return;
      const rect = track.getBoundingClientRect();
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      stream.scrollTo({ top: scrollTopForTrackPoint({ pointY: event.clientY - rect.top, trackHeight: rect.height, clientHeight: stream.clientHeight, scrollHeight: stream.scrollHeight }), behavior: reduceMotion ? "auto" : "smooth" });
    };
    pill.addEventListener("pointerdown", onPillDown);
    pill.addEventListener("pointermove", onPillMove);
    pill.addEventListener("pointerup", onPillUp);
    pill.addEventListener("pointercancel", onPillUp);
    track.addEventListener("pointerdown", onTrackDown);
    window.addEventListener("resize", drawSoon);
    draw();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.clearTimeout(hideTimer);
      stream.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      pill.removeEventListener("pointerdown", onPillDown);
      pill.removeEventListener("pointermove", onPillMove);
      pill.removeEventListener("pointerup", onPillUp);
      pill.removeEventListener("pointercancel", onPillUp);
      track.removeEventListener("pointerdown", onTrackDown);
      window.removeEventListener("resize", drawSoon);
    };
  }, [streamRef]);

  return (
    <div className="bb-scroll-pill-root" ref={rootRef} aria-hidden="true">
      <div className="bb-scroll-track" ref={trackRef}><div className="bb-scroll-pill" ref={pillRef} /></div>
      <div className="bb-scroll-day" ref={bubbleRef} />
    </div>
  );
}
