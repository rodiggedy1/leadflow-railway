/**
 * Movement for the Leads and Follow-ups cards (owner-approved 2026-12-25). Look only: nothing here reads or sends data.
 * - The first time a card comes into view: the big numbers count up, the column lines draw in, and the people ease in
 *   one column after another. Once per card, never on the minute refresh or when scrolling back.
 * - When fresh data arrives: changed numbers tick to their new value, a person who just arrived in a column glows
 *   softly (green in Booked / Came back).
 * Nothing moves for people whose computer is set to reduce motion, or where the browser can't tell when the card is seen.
 */
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import "./ledger-motion.css";

/** Counts up from 0 once the card it sits in has come into view (0 = not yet / never). */
const LedgerEntered = createContext(0);
export const LedgerEnteredProvider = LedgerEntered.Provider;

const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const ENTER_MS = 650;
const TICK_MS = 600;
const GLOW_MS = 3000;

/** A big number that counts up on entrance and ticks to new values. Shows the real value when rendered on the server. */
export function RollingNumber({ value, format = (n: number) => String(Math.round(n)) }: { value: number; format?: (n: number) => string }) {
  const entered = useContext(LedgerEntered);
  const [shown, setShown] = useState(value);
  const [ticking, setTicking] = useState(false);
  const last = useRef(value);
  const frame = useRef(0);
  const run = (from: number, to: number, ms: number, tick: boolean) => {
    cancelAnimationFrame(frame.current);
    if (from === to || reducedMotion() || typeof requestAnimationFrame !== "function") { setShown(to); return; }
    const start = performance.now();
    if (tick) setTicking(true);
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / ms);
      setShown(from + (to - from) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) frame.current = requestAnimationFrame(step);
      else { setShown(to); setTicking(false); }
    };
    frame.current = requestAnimationFrame(step);
  };
  useEffect(() => { if (entered) run(0, last.current, ENTER_MS, false); }, [entered]);
  useEffect(() => {
    const from = last.current;
    last.current = value;
    if (from !== value) run(from, value, TICK_MS, true);
  }, [value]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return <span className={ticking ? "bb-motion-num bb-motion-tick" : "bb-motion-num"}>{format(shown)}</span>;
}

/** Plays the entrance the first time the card is a little on screen. Returns the value for LedgerEnteredProvider. */
export function useLedgerEntrance(ref: RefObject<HTMLElement | null>, ready: boolean): number {
  const [entered, setEntered] = useState(0);
  const done = useRef(false);
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card || !ready || done.current) return;
    if (typeof IntersectionObserver === "undefined" || reducedMotion()) { done.current = true; return; }
    card.classList.add("bb-motion-pre");
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      done.current = true;
      card.querySelectorAll<HTMLElement>(".bb-ledger-col").forEach((column, c) => {
        column.style.setProperty("--bb-motion-col", String(c));
        column.querySelectorAll<HTMLElement>(".bb-ledger-person, .bb-ledger-more, .bb-fu-none").forEach((row, i) => row.style.setProperty("--bb-motion-row", String(c * 2 + i)));
      });
      card.classList.remove("bb-motion-pre");
      card.classList.add("bb-motion-enter");
      window.setTimeout(() => card.classList.remove("bb-motion-enter"), 1800);
      setEntered(1);
    }, { threshold: 0.12 });
    observer.observe(card);
    return () => { observer.disconnect(); card.classList.remove("bb-motion-pre"); };
  }, [ready]);
  return entered;
}

/** After each refresh (a new `stamp`), a person who wasn't in that column before glows. Rows carry data-motion-key. */
export function useLedgerArrivals(ref: RefObject<HTMLElement | null>, stamp: number | null) {
  const seen = useRef<{ stamp: number | null; keys: Set<string> } | null>(null);
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const rows = Array.from(card.querySelectorAll<HTMLElement>("[data-motion-key]"));
    const keys = new Set(rows.map((row) => row.dataset.motionKey ?? ""));
    const before = seen.current;
    seen.current = { stamp, keys };
    if (!before || before.stamp === null || stamp === null || before.stamp === stamp || !before.keys.size || reducedMotion()) return;
    for (const row of rows) {
      if (before.keys.has(row.dataset.motionKey ?? "")) continue;
      const kind = row.dataset.motionGood ? "bb-motion-good" : "bb-motion-fresh";
      row.classList.add(kind);
      window.setTimeout(() => row.classList.remove(kind), GLOW_MS);
    }
  });
}
