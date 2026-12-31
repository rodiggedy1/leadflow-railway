/**
 * The customer's photo page after a cleaning (owner-approved 2026-12-31: "need a page to send before after photos to a client
 * after the booking … mobile friendly … worldclass … add maids in black logo"). Opened from a link staff send (/photos/<token>).
 *
 * Round 2 (owner, 2026-12-31): "if the person already signed off saying it's great no need to ask how we do again", and for the
 * photos "simple two tabs and then a way to click each thumbnail" (no sliders, nothing to swipe):
 * - Photos: Before / After tabs, one large photo, and a row of thumbnails; tapping a thumbnail shows it, tapping the large photo
 *   opens it full size with Previous / Next buttons and the same thumbnails (pinch or double-tap to zoom also work there).
 * - A customer who signed off "great" is not asked again; they see a thank-you with the review link instead.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useParams } from "wouter";
import { trpc } from "@/lib/trpc";
import "./photo-page.css";

type Kind = "before" | "after" | "general";
type Photo = { url: string; thumb: string | null; kind: Kind };
const AREAS = ["Kitchen", "Bathrooms", "Bedrooms", "Living areas", "Floors", "Something else"] as const;
const LABEL: Record<Kind, string> = { before: "Before", after: "After", general: "Photo" };
const LOGO = "/mib-logo-240.png";
const MAX_PHOTOS = 3;

/** Our storage's photos go through LeadFlow's photo proxy, as on the board. */
export function shownPhoto(url: string): string {
  return url.includes(".r2.dev/") || url.includes("r2.cloudflarestorage.com") ? `/api/media-proxy?url=${encodeURIComponent(url)}` : url;
}
const dayOf = (date: string) => new Date(`${date}T12:00:00Z`);
export const longDate = (date: string) => dayOf(date).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
export const shortDate = (date: string) => dayOf(date).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const weekdayOf = (date: string) => dayOf(date).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long" });
const monthOf = (date: string) => dayOf(date).toLocaleDateString("en-US", { timeZone: "UTC", month: "short" }).toUpperCase();
const dayNumberOf = (date: string) => dayOf(date).getUTCDate();
export function time12(time: string | null): string | null {
  const match = time?.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}
export const clock = (ms: number | null) => ms === null ? null : new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
export function everyLabel(frequency: string | null): string | null {
  const value = (frequency ?? "").toLowerCase();
  if (!value) return null;
  if (value.includes("bi-weekly") || value.includes("biweekly") || value.includes("2 week")) return "every 2 weeks";
  if (value.includes("tri-weekly") || value.includes("3 week")) return "every 3 weeks";
  if (value.includes("four-weekly") || value.includes("4 week")) return "every 4 weeks";
  if (value.includes("weekly")) return "every week";
  if (value.includes("monthly")) return "every month";
  return null;
}
/** "Rita & Jo" → ["R", "J"]; up to two letters. */
export function initialsOf(team: string | null): string[] {
  return (team ?? "").split(/\s*(?:&|,|\band\b|\+|\/)\s*/i).map((name) => name.trim().charAt(0).toUpperCase()).filter((letter) => /[A-Z]/.test(letter)).slice(0, 2);
}
/** 2 h 33 min between arriving and finishing; null when it doesn't add up. */
export function durationLabel(from: number | null, to: number | null): string | null {
  if (from === null || to === null || to <= from || to - from > 16 * 3_600_000) return null;
  const minutes = Math.round((to - from) / 60_000);
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours ? `${hours} h${rest ? ` ${rest} min` : ""}` : `${rest} min`;
}
const tidyExtra = (value: string) => { const text = value.replace(/[_-]+/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };
const reducedMotion = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

/** A phone photo, made smaller (longest side 1600) and sent as JPEG. */
async function photoForUpload(file: File): Promise<{ type: "image/jpeg"; data: string } | null> {
  try {
    const url = URL.createObjectURL(file);
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => { const element = new Image(); element.onload = () => resolve(element); element.onerror = reject; element.src = url; });
      const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", 0.82).split(",")[1] ?? "";
      return data ? { type: "image/jpeg", data } : null;
    } finally { URL.revokeObjectURL(url); }
  } catch { return null; }
}

type IconName = "check" | "shield" | "lock" | "pen" | "expand" | "close" | "left" | "right" | "heart" | "tool" | "star";
function Icon({ name }: { name: IconName }) {
  const common = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
  switch (name) {
    case "check": return <svg {...common} strokeWidth={2.2}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>;
    case "shield": return <svg {...common}><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></svg>;
    case "lock": return <svg {...common}><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>;
    case "expand": return <svg {...common}><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" /></svg>;
    case "close": return <svg {...common} strokeWidth={2}><path d="M6 6l12 12M18 6 6 18" /></svg>;
    case "left": return <svg {...common} strokeWidth={2}><path d="m15 5-7 7 7 7" /></svg>;
    case "right": return <svg {...common} strokeWidth={2}><path d="m9 5 7 7-7 7" /></svg>;
    case "heart": return <svg {...common}><path d="M12 20s-7-4.4-9-9a4.8 4.8 0 0 1 9-3 4.8 4.8 0 0 1 9 3c-2 4.6-9 9-9 9Z" /></svg>;
    case "tool": return <svg {...common}><path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17l3 3 5.2-5.2a4 4 0 0 0 5.3-5.3l-2.4 2.4-2.6-.6-.6-2.6Z" /></svg>;
    case "star": return <svg {...common} fill="currentColor" stroke="none"><path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6L12 16.7 6.6 19.6l1.1-6-4.5-4.2 6.1-.8Z" /></svg>;
    default: return <svg viewBox="0 0 96 48" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden><path d="M6 34c6-14 12-22 15-20s-6 22-2 22 9-18 13-18-2 14 2 14 6-10 10-10 1 8 5 8 8-12 14-12 4 6 8 6 10-4 15-6" /></svg>;
  }
}

/** Full-screen layers: lock the page, close on Escape and on the phone's Back gesture, give focus back afterwards. */
function useOverlay(onClose: () => void, focusRef: { current: HTMLElement | null }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    focusRef.current?.focus({ preventScroll: true });
    let pushed = false;
    try { window.history.pushState({ ...(window.history.state ?? {}), mibpViewer: true }, ""); pushed = true; } catch { pushed = false; }
    const onPop = () => { pushed = false; closeRef.current(); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); dismiss(); } };
    window.addEventListener("popstate", onPop);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
      if (pushed && window.history.state?.mibpViewer) window.history.back();
      opener?.focus?.({ preventScroll: true });
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Close by going Back, so the extra history step is used up; the Back listener then closes the layer. */
  const dismiss = () => { if (window.history.state?.mibpViewer) window.history.back(); else closeRef.current(); };
  return dismiss;
}

/** One photo in the full-screen viewer: pinch or double-tap to zoom, drag to look around, swipe down to close, tap to hide the controls. */
function ZoomPhoto({ photo, active, eager, onZoom, onPull, onClose, onTap }: {
  photo: Photo; active: boolean; eager: boolean; onZoom: (zoomed: boolean) => void; onPull: (distance: number, settle?: boolean) => void; onClose: () => void; onTap: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  const [animate, setAnimate] = useState(false);
  const state = useRef({ s: 1, x: 0, y: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<null | { type: "pinch"; d0: number; s0: number; c0: { x: number; y: number }; o0: { x: number; y: number } }
    | { type: "pan" | "maybe" | "down"; p0: { x: number; y: number }; o0: { x: number; y: number }; t0: number; moved: boolean; dy: number }>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const tapTimer = useRef(0);

  const wasZoomed = useRef(false);
  const set = (next: { s: number; x: number; y: number }, smooth = false) => {
    state.current = next; setAnimate(smooth); setView(next);
    const zoomedNow = next.s > 1.01;
    if (zoomedNow !== wasZoomed.current) { wasZoomed.current = zoomedNow; onZoom(zoomedNow); }
  };
  const limit = (next: { s: number; x: number; y: number }) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return next;
    const maxX = (rect.width * next.s - rect.width) / 2, maxY = (rect.height * next.s - rect.height) / 2;
    return { s: next.s, x: Math.max(-maxX, Math.min(maxX, next.x)), y: Math.max(-maxY, Math.min(maxY, next.y)) };
  };
  const fromCenter = (point: { x: number; y: number }) => { const rect = box.current!.getBoundingClientRect(); return { x: point.x - (rect.left + rect.width / 2), y: point.y - (rect.top + rect.height / 2) }; };
  useEffect(() => { if (!active && state.current.s !== 1) set({ s: 1, x: 0, y: 0 }); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => window.clearTimeout(tapTimer.current), []);

  const startPinch = () => {
    const [a, b] = Array.from(pointers.current.values());
    gesture.current = { type: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: state.current.s, c0: fromCenter({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), o0: { x: state.current.x, y: state.current.y } };
  };
  const startOne = (point: { x: number; y: number }) => {
    gesture.current = { type: state.current.s > 1.01 ? "pan" : "maybe", p0: point, o0: { x: state.current.x, y: state.current.y }, t0: performance.now(), moved: false, dy: 0 };
  };

  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) { window.clearTimeout(tapTimer.current); lastTap.current = null; onPull(0, true); startPinch(); }
    else if (pointers.current.size === 1) startOne({ x: event.clientX, y: event.clientY });
  };
  const onMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const current = gesture.current;
    if (!current) return;
    if (current.type === "pinch") {
      if (pointers.current.size < 2) return;
      const [a, b] = Array.from(pointers.current.values());
      const s = Math.min(5, Math.max(0.8, current.s0 * (Math.hypot(a.x - b.x, a.y - b.y) / current.d0)));
      const c = fromCenter({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      set({ s, x: c.x - (current.c0.x - current.o0.x) * (s / current.s0), y: c.y - (current.c0.y - current.o0.y) * (s / current.s0) });
      return;
    }
    const dx = event.clientX - current.p0.x, dy = event.clientY - current.p0.y;
    if (!current.moved && Math.hypot(dx, dy) > 8) current.moved = true;
    if (current.type === "pan") { set(limit({ s: state.current.s, x: current.o0.x + dx, y: current.o0.y + dy })); return; }
    if (current.type === "maybe" && current.moved && dy > 0 && Math.abs(dy) > Math.abs(dx) * 1.2) current.type = "down";
    if (current.type === "down") { current.dy = Math.max(0, dy); onPull(current.dy); }
  };
  const onEnd = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    pointers.current.delete(event.pointerId);
    const current = gesture.current;
    if (!current) return;
    if (current.type === "pinch") {
      if (pointers.current.size >= 1) {
        const left = Array.from(pointers.current.values())[0];
        startOne(left);
        if (gesture.current && gesture.current.type !== "pinch") gesture.current.moved = true;
      } else gesture.current = null;
      if (state.current.s < 1.05) set({ s: 1, x: 0, y: 0 }, true); else if (pointers.current.size === 0) set(limit(state.current), true);
      return;
    }
    gesture.current = null;
    if (current.type === "down") {
      const speed = current.dy / Math.max(1, performance.now() - current.t0);
      if (!cancelled && (current.dy > 110 || (current.dy > 40 && speed > 0.6))) onClose(); else onPull(0, true);
      return;
    }
    if (cancelled || current.moved) return;
    const now = performance.now(), point = { x: event.clientX, y: event.clientY };
    const previous = lastTap.current;
    if (previous && now - previous.t < 300 && Math.hypot(point.x - previous.x, point.y - previous.y) < 30) {
      window.clearTimeout(tapTimer.current);
      lastTap.current = null;
      if (state.current.s > 1.01) set({ s: 1, x: 0, y: 0 }, true);
      else { const p = fromCenter(point), s = 2.5; set(limit({ s, x: -p.x * (s - 1), y: -p.y * (s - 1) }), true); }
      return;
    }
    lastTap.current = { t: now, ...point };
    tapTimer.current = window.setTimeout(() => { lastTap.current = null; onTap(); }, 280);
  };

  const zoomed = view.s > 1.01;
  return <div ref={box} className={`mibp-zoom${zoomed ? " is-zoomed" : ""}`} style={{ touchAction: zoomed ? "none" : "pan-x" }}
    onPointerDown={onDown} onPointerMove={onMove} onPointerUp={(event) => onEnd(event)} onPointerCancel={(event) => onEnd(event, true)}>
    <img src={shownPhoto(photo.url)} alt={`${LABEL[photo.kind]} photo`} loading={eager ? "eager" : "lazy"} decoding="async" draggable={false}
      className={animate ? "anim" : undefined} style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.s})` }} />
  </div>;
}

/** The full-screen viewer: every photo in one row, before photos first, then after, then the rest. */
function Viewer({ photos, start, heading, onClose }: { photos: Photo[]; start: number; heading: string; onClose: () => void }) {
  const [index, setIndex] = useState(start);
  const [chrome, setChrome] = useState(true);
  const [zoomed, setZoomed] = useState(false);
  const [pull, setPull] = useState({ distance: 0, settle: false });
  const track = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const indexRef = useRef(start);
  indexRef.current = index;
  const dismiss = useOverlay(onClose, closeButton);

  useLayoutEffect(() => { const element = track.current; if (element) element.scrollLeft = start * element.clientWidth; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const keep = () => { const element = track.current; if (element) element.scrollLeft = indexRef.current * element.clientWidth; };
    window.addEventListener("resize", keep);
    return () => window.removeEventListener("resize", keep);
  }, []);
  const go = (next: number) => { const element = track.current; if (!element || next < 0 || next >= photos.length) return; element.scrollTo({ left: next * element.clientWidth, behavior: reducedMotion() ? "auto" : "smooth" }); };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "ArrowLeft") go(indexRef.current - 1); if (event.key === "ArrowRight") go(indexRef.current + 1); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const row = strip.current, thumb = row?.children[index] as HTMLElement | undefined;
    if (row && thumb) row.scrollTo({ left: thumb.offsetLeft - row.clientWidth / 2 + thumb.clientWidth / 2, behavior: reducedMotion() ? "auto" : "smooth" });
  }, [index]);

  const photo = photos[index];
  const fade = Math.max(0, 1 - pull.distance / 420);
  return <div className={`mibp-viewer${chrome ? "" : " no-chrome"}`} role="dialog" aria-modal="true" aria-label="Photos from your cleaning" style={{ ["--fade" as string]: fade } as CSSProperties}>
    <div className="mibp-v-bg" aria-hidden="true" />
    <div className="mibp-v-top">
      <button type="button" className="mibp-v-btn" ref={closeButton} onClick={dismiss} aria-label="Close photos"><Icon name="close" /></button>
      <div className="mibp-v-title"><b>{index + 1} of {photos.length}</b><small>{heading}</small></div>
      <span className={`mibp-tag ${photo?.kind ?? "general"}`}>{LABEL[photo?.kind ?? "general"]}</span>
    </div>
    <div className={`mibp-v-track${zoomed ? " is-locked" : ""}`} ref={track}
      style={{ transform: pull.distance ? `translate3d(0, ${pull.distance}px, 0) scale(${1 - Math.min(0.15, pull.distance / 1600)})` : undefined, transition: pull.settle ? "transform .25s ease" : undefined }}
      onScroll={() => { const element = track.current; if (element) { const next = Math.round(element.scrollLeft / Math.max(1, element.clientWidth)); if (next !== indexRef.current) setIndex(next); } }}>
      {photos.map((item, position) => <div className="mibp-v-slide" key={`${item.url}-${position}`} aria-hidden={position !== index}>
        <ZoomPhoto photo={item} active={position === index} eager={Math.abs(position - start) <= 1 || Math.abs(position - index) <= 1}
          onZoom={(value) => { if (position === indexRef.current) setZoomed(value); }}
          onPull={(distance, settle) => setPull({ distance, settle: Boolean(settle) })}
          onClose={dismiss} onTap={() => setChrome((value) => !value)} />
      </div>)}
    </div>
    {photos.length > 1 && <>
      <button type="button" className="mibp-v-arrow prev" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous photo"><Icon name="left" /></button>
      <button type="button" className="mibp-v-arrow next" onClick={() => go(index + 1)} disabled={index === photos.length - 1} aria-label="Next photo"><Icon name="right" /></button>
    </>}
    <div className="mibp-v-foot">
      {photos.length > 1 && <div className="mibp-v-strip" ref={strip} role="group" aria-label="All photos">
        {photos.map((item, position) => <button type="button" key={`${item.url}-${position}`} aria-current={position === index} aria-label={`${LABEL[item.kind]} photo ${position + 1}`} onClick={() => go(position)}>
          <img src={shownPhoto(item.thumb ?? item.url)} alt="" loading="lazy" decoding="async" draggable={false} /><i className={item.kind} />
        </button>)}
      </div>}
      {zoomed && <p className="mibp-v-hint">Double-tap to zoom out</p>}
    </div>
  </div>;
}

export default function PhotoPage() {
  const { token = "" } = useParams<{ token: string }>();
  const page = trpc.photoPage.get.useQuery({ token }, { enabled: Boolean(token), retry: 1, refetchOnWindowFocus: false, staleTime: 5 * 60_000 });
  const data = page.data;

  useEffect(() => {
    document.title = "Your cleaning photos · Maids in Black";
    if (document.getElementById("mibp-fonts")) return;
    const link = document.createElement("link");
    link.id = "mibp-fonts"; link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=Oswald:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap";
    document.head.appendChild(link);
  }, []);

  const lists = useMemo(() => {
    const photos = (data?.photos ?? []) as Photo[];
    const before = photos.filter((p) => p.kind === "before"), after = photos.filter((p) => p.kind === "after"), general = photos.filter((p) => p.kind === "general");
    return { before, after, general, all: [...before, ...after, ...general] };
  }, [data?.photos]);
  const tabs = (["before", "after", "general"] as Kind[]).filter((kind) => lists[kind].length);
  const [tab, setTab] = useState<Kind | null>(null);
  const shownTab: Kind | undefined = tab && tabs.includes(tab) ? tab : (tabs.includes("after") ? "after" : tabs[0]);
  const [picked, setPicked] = useState(0);
  const [viewer, setViewer] = useState<null | { start: number }>(null);

  const [feeling, setFeeling] = useState<"good" | "bad" | null>(null);
  const [sent, setSent] = useState(false);
  const [areas, setAreas] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const report = trpc.photoPage.report.useMutation();
  const openMyHome = trpc.photoPage.openMyHome.useMutation();
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const goMyHome = (view: "reschedule" | "calendar" | "book" | "plans") => {
    setOpening(view); setOpenError(null);
    openMyHome.mutate({ token, view }, {
      onSuccess: ({ url }) => { window.location.href = url; },
      onError: () => { setOpening(null); setOpenError(`That didn't open. Please try again, or text us at ${data?.officePhone ?? "our office"}.`); },
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!note.trim() && !areas.length && !files.length) { setFormError("Tell us where, or what we should fix."); return; }
    setPreparing(true);
    const photos = (await Promise.all(files.slice(0, MAX_PHOTOS).map(photoForUpload))).filter((photo): photo is { type: "image/jpeg"; data: string } => photo !== null);
    setPreparing(false);
    report.mutate({ token, areas: areas as Array<(typeof AREAS)[number]>, note: note.trim(), photos }, {
      onSuccess: () => { setSent(true); setAreas([]); setNote(""); setFiles([]); },
      onError: (error) => setFormError(error.data?.code === "TOO_MANY_REQUESTS" ? error.message : `That didn't send. Please try again, or text us at ${data?.officePhone ?? "our office"}.`),
    });
  };

  const brand = <div className="mibp-brand"><img src={LOGO} alt="Maids in Black" width={48} height={48} /><b>Maids in Black</b></div>;
  if (!token || page.isError || (page.isSuccess && !data)) {
    return <div className="mibp">
      <header className="mibp-hero is-short"><div className="mibp-wrap">{brand}
        <p className="mibp-eyebrow is-light">Visit report</p>
        <h1>This link has expired.</h1><p className="mibp-sub">For your photos, text or call us at <a href="sms:+12028885362">202-888-5362</a> and we'll send a new link.</p></div></header>
    </div>;
  }
  if (!data) {
    return <div className="mibp" aria-busy="true">
      <header className="mibp-hero"><div className="mibp-wrap">{brand}<p className="mibp-eyebrow is-light">Visit report</p><h1>Your home is ready.</h1></div></header>
      <main className="mibp-wrap"><section className="mibp-photos"><div className="mibp-skel" style={{ aspectRatio: "4 / 5" }} /></section></main>
    </div>;
  }

  const first = data.firstName;
  const time = time12(data.time);
  const [serviceName, ...serviceRest] = data.service.split(",");
  const homeSize = serviceRest.join(",").trim();
  const faces = initialsOf(data.team);
  const arrived = clock(data.arrivedAt), finished = clock(data.finishedAt);
  const spent = durationLabel(data.arrivedAt, data.finishedAt);
  const every = data.recurring ? everyLabel(data.frequency) : null;
  const signoff = data.signoff;
  const signedGreat = Boolean(signoff && !signoff.notHome && (signoff.response ?? "").trim().toLowerCase() === "great");
  const signoffWords = signoff?.note ?? (signoff?.response === "touchup" ? "Signed off, with a touch-up noted for the team." : signoff?.response === "issue" ? "Signed off, with a concern noted for our office." : "Everything looked great.");
  const heading = [shortDate(data.date), data.team].filter(Boolean).join(" · ");
  const openPhoto = (photo: Photo) => setViewer({ start: Math.max(0, lists.all.indexOf(photo)) });
  const tabLabel = (value: Kind) => value === "general" ? (lists.before.length || lists.after.length ? "More" : "Photos") : LABEL[value];
  const shownList = shownTab ? lists[shownTab] : [];
  const main = shownList[Math.min(picked, shownList.length - 1)];
  const steps = [
    arrived && { label: "Arrived", value: arrived },
    finished && { label: "Finished", value: finished },
    signoff && { label: signoff.notHome ? "Locked up" : "Signed off", value: clock(signoff.at) ?? "" },
  ].filter(Boolean) as Array<{ label: string; value: string }>;

  const form = <form className="mibp-panel" onSubmit={submit}>
    <p><b>We'll make it right.</b> Tell us where, and our office will arrange your re-clean.</p>
    <div className="mibp-chips" role="group" aria-label="Where">
      {AREAS.map((area) => <label key={area} className={areas.includes(area) ? "on" : undefined}><input type="checkbox" checked={areas.includes(area)} onChange={(event) => setAreas((current) => event.target.checked ? [...current, area] : current.filter((item) => item !== area))} />{area}</label>)}
    </div>
    <label htmlFor="mibp-note" className="mibp-label">What should we fix?</label>
    <textarea id="mibp-note" value={note} maxLength={1500} onChange={(event) => setNote(event.target.value)} placeholder="For example: the shower glass still has spots" />
    <div className="mibp-file"><label htmlFor="mibp-pics">Add photos{files.length ? ` (${files.length})` : ""}</label>
      <input type="file" id="mibp-pics" accept="image/*" multiple onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, MAX_PHOTOS))} />
      <small>{files.length ? `${files.length} added` : `Up to ${MAX_PHOTOS}`}</small></div>
    <div className="mibp-row"><button className="mibp-btn" type="submit" disabled={preparing || report.isPending}>{preparing || report.isPending ? "Sending…" : "Send to our office"}</button></div>
    {formError && <p className="mibp-error" role="alert">{formError}</p>}
  </form>;
  const thanks = <div className="mibp-panel mibp-done" role="status">
    <span className="mibp-badge"><Icon name="check" /></span>
    <p><b>Thank you{first ? `, ${first}` : ""}. Our office has it.</b><br /><span className="mibp-small">We'll be in touch to set up your re-clean.</span></p>
  </div>;

  return <div className="mibp">
    <header className="mibp-hero">
      <div className="mibp-wrap">
        {brand}
        <p className="mibp-eyebrow is-light">Visit report · {shortDate(data.date)}</p>
        <h1>{first ? <>Your home is ready, <span>{first}.</span></> : "Your home is ready."}</h1>
        <p className="mibp-sub">{serviceName}{data.team ? ` by ${data.team}` : ""}{time ? ` · ${time}` : ""}</p>
      </div>
    </header>

    <main className="mibp-wrap">
      <section className="mibp-photos" aria-label="Photos from your cleaning">
        {shownTab && main ? <>
          {tabs.length > 1 && <div className="mibp-seg" role="tablist" aria-label="Which photos">
            {tabs.map((value) => <button type="button" role="tab" key={value} aria-selected={shownTab === value} onClick={() => { setTab(value); setPicked(0); }}>
              {tabLabel(value)}<small>{lists[value].length}</small></button>)}
          </div>}
          <button type="button" className="mibp-main" onClick={() => openPhoto(main)} aria-label={`Open ${LABEL[main.kind].toLowerCase()} photo full size`}>
            <img src={shownPhoto(main.url)} alt="" decoding="async" draggable={false} />
            <span className={`mibp-tag ${main.kind}`}>{LABEL[main.kind]}</span>
            <span className="mibp-open" aria-hidden="true"><Icon name="expand" /></span>
          </button>
          {shownList.length > 1 && <div className="mibp-thumbs" role="group" aria-label={`${tabLabel(shownTab)} photos`}>
            {shownList.map((photo, position) => <button type="button" key={`${photo.url}-${position}`} aria-pressed={photo === main} aria-label={`${LABEL[photo.kind]} photo ${position + 1}`} onClick={() => setPicked(position)}>
              <img src={shownPhoto(photo.thumb ?? photo.url)} alt="" loading="lazy" decoding="async" draggable={false} />
            </button>)}
          </div>}
          <p className="mibp-small mibp-photohint">Tap a photo to see it full size.</p>
        </> : <p className="mibp-empty">Your team's photos will appear here as soon as they're uploaded.</p>}
      </section>

      <div className="mibp-side">
      <section className="mibp-card">
        <p className="mibp-eyebrow">The visit</p>
        <div className="mibp-team">
          {faces.length > 0 && <div className="mibp-faces" aria-hidden="true">{faces.map((letter, index) => <b key={index}>{letter}</b>)}</div>}
          <div><h2>{data.team ?? "Your Maids in Black team"}</h2>{spent && <p className="mibp-small">{spent} on your home</p>}</div>
        </div>
        {steps.length > 0 && <ol className="mibp-steps" style={{ ["--n" as string]: steps.length } as CSSProperties}>
          {steps.map((step) => <li key={step.label}><i aria-hidden="true"><Icon name="check" /></i><small>{step.label}</small><b>{step.value}</b></li>)}
        </ol>}
        {signoff && (signoff.notHome
          ? <div className="mibp-sign is-away"><span className="mibp-badge"><Icon name="lock" /></span><div><p className="mibp-quote">You weren't home, so the team checked out and locked up.</p><p className="mibp-small">Checked out at {clock(signoff.at)}</p></div></div>
          : <figure className="mibp-sign">
            <blockquote className="mibp-quote">“{signoffWords}”</blockquote>
            <figcaption>{signoff.signatureUrl ? <img src={shownPhoto(signoff.signatureUrl)} alt="Your signature" /> : <span className="mibp-pen"><Icon name="pen" /></span>}
              <span className="mibp-small">Signed off{first ? ` by ${first}` : ""} at {clock(signoff.at)}</span></figcaption>
          </figure>)}
      </section>

      <section className="mibp-card">
        <p className="mibp-eyebrow">What we did</p>
        <ul className="mibp-list">
          <li><i aria-hidden="true"><Icon name="check" /></i><span><b>{serviceName}</b>{homeSize && <small>{homeSize}</small>}</span></li>
          {data.extras.map((extra, index) => <li key={index}><i aria-hidden="true"><Icon name="check" /></i><span>{tidyExtra(extra)}</span></li>)}
        </ul>
      </section>

      {data.nextVisit ? <section className="mibp-next">
        <p className="mibp-eyebrow is-light">Your next visit</p>
        <div className="mibp-nextrow">
          <div className="mibp-cal" aria-hidden="true"><span>{monthOf(data.nextVisit.date)}</span><b>{dayNumberOf(data.nextVisit.date)}</b></div>
          <div><p className="mibp-when">{weekdayOf(data.nextVisit.date)}{time12(data.nextVisit.time) ? `, ${time12(data.nextVisit.time)}` : ""}</p>
            <p className="mibp-small">{longDate(data.nextVisit.date)}{every ? ` · ${every}` : ""}</p><p className="mibp-small">Same address, same service.</p></div>
        </div>
        <div className="mibp-row">
          <button type="button" className="mibp-btn wide" disabled={Boolean(opening)} onClick={() => goMyHome("reschedule")}>{opening === "reschedule" ? "Opening…" : "Change or skip"}</button>
          <button type="button" className="mibp-btn alt wide" disabled={Boolean(opening)} onClick={() => goMyHome("calendar")}>{opening === "calendar" ? "Opening…" : "Add to calendar"}</button>
        </div>
        {openError && <p className="mibp-error" role="alert">{openError}</p>}
      </section> : <section className="mibp-next">
        <p className="mibp-eyebrow is-light">Keep it this way</p>
        <p className="mibp-when">Book your next cleaning</p>
        <p className="mibp-small">Your address and home details are already on file.</p>
        <div className="mibp-row">
          <button type="button" className="mibp-btn wide" disabled={Boolean(opening)} onClick={() => goMyHome("book")}>{opening === "book" ? "Opening…" : "Book again"}</button>
          <button type="button" className="mibp-btn alt wide" disabled={Boolean(opening)} onClick={() => goMyHome("plans")}>{opening === "plans" ? "Opening…" : "See regular plans"}</button>
        </div>
        {openError && <p className="mibp-error" role="alert">{openError}</p>}
      </section>}

      {signedGreat ? <section className="mibp-card mibp-love">
        <span className="mibp-stars" aria-hidden="true">{[0, 1, 2, 3, 4].map((star) => <Icon key={star} name="star" />)}</span>
        <h2>Glad you loved it{first ? `, ${first}` : ""}.</h2>
        <p className="mibp-small">You signed off that everything looked great. If you have a minute, a short review helps other families find {data.team ?? "us"}.</p>
        <div className="mibp-row"><a className="mibp-btn" href={data.reviewUrl} target="_blank" rel="noopener noreferrer">Leave a Google review</a></div>
      </section> : <section className="mibp-card">
        <p className="mibp-eyebrow">Your feedback</p>
        <h2>How did we do?</h2>
        <div className="mibp-ask">
          <button type="button" aria-pressed={feeling === "good"} onClick={() => { setFeeling("good"); setSent(false); }}><span className="mibp-badge"><Icon name="heart" /></span>It's great</button>
          <button type="button" aria-pressed={feeling === "bad"} onClick={() => { setFeeling("bad"); setSent(false); }}><span className="mibp-badge"><Icon name="tool" /></span>Something's not right</button>
        </div>
        {feeling === "good" && <div className="mibp-panel">
          <p><b>Thank you{first ? `, ${first}` : ""}.</b> We'll pass that on to {data.team ?? "your team"}.</p>
          <p className="mibp-small" style={{ marginTop: 6 }}>If you have a minute, a short review helps other families find us.</p>
          <div className="mibp-row"><a className="mibp-btn" href={data.reviewUrl} target="_blank" rel="noopener noreferrer">Leave a Google review</a></div>
        </div>}
        {feeling === "bad" && (sent ? thanks : form)}
      </section>}

      <section className="mibp-promise">
        <span className="mibp-badge is-clay"><Icon name="shield" /></span>
        <div>
          <p><b>Our 24-hour re-clean promise.</b> Not thrilled with your clean? Let us know within 24 hours and we'll return to re-clean the missed areas.</p>
          <p className="mibp-small" style={{ marginTop: 6 }}>Our 200% satisfaction guarantee. Rather talk? Text or call <a href={data.officeSms}>{data.officePhone}</a>
            {signedGreat && feeling !== "bad" && <>, or <button type="button" className="mibp-inline" onClick={() => { setFeeling("bad"); setSent(false); }}>tell us here</button></>}.</p>
          {signedGreat && feeling === "bad" && (sent ? thanks : form)}
        </div>
      </section>
      </div>
    </main>

    <footer className="mibp-foot">
      <img src={LOGO} alt="" width={56} height={56} />
      <p>This page is just for you. Please don't share the link.</p>
    </footer>

    {viewer && lists.all.length > 0 && <Viewer photos={lists.all} start={Math.min(viewer.start, lists.all.length - 1)} heading={heading} onClose={() => setViewer(null)} />}
  </div>;
}
