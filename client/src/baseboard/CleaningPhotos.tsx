/**
 * Before/after photos from a cleaning, posted by an AI teammate (owner-approved 2026-12-23: "i want to be able for agents to
 * post photos", "post before after photos from a cleaning in boards or in threads"). The photos are the ones the team
 * uploaded in the team portal (the same ones the Booking CRM drawer shows); the teammate's reply carries them in its
 * metadata (cleaningPhotos). Display only: nothing here changes a booking or sends anything.
 *
 *   [camera] Hensley · Mon, Dec 22                        6 before · 6 after
 *            Team Blue · 9:00 AM
 *   ┌ BEFORE ───────────┐ ┌ AFTER ────────────┐
 *   │   big photo  1/6  │ │   big photo  1/6  │
 *   └───────────────────┘ └───────────────────┘
 *   [t][t][t][t][+2]       [t][t][t][t][+2]
 *   Compare side by side                         (opens the viewer: side by side, or a slider over one photo)
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Camera, ChevronLeft, ChevronRight, X } from "lucide-react";
import "./cleaning-photos.css";

export type CleaningPhotoKind = "before" | "after" | "general";
export type CleaningPhoto = { url: string; thumb: string | null; kind: CleaningPhotoKind };
export type CleaningPhotoSet = { customer: string; date: string | null; time: string | null; team: string | null; photos: CleaningPhoto[] };

const KINDS: CleaningPhotoKind[] = ["before", "after", "general"];
/** The most photos one post carries (the server keeps the same limit). */
export const MAX_CLEANING_PHOTOS = 12;

/** The photos on a teammate's reply, or null (every other message). */
export function cleaningPhotosFromMetadata(metadata: string | null | undefined): CleaningPhotoSet | null {
  if (!metadata) return null;
  try {
    const raw = (JSON.parse(metadata) as { cleaningPhotos?: unknown }).cleaningPhotos as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.photos)) return null;
    const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
    const photos = raw.photos.flatMap((item): CleaningPhoto[] => {
      const photo = item as Record<string, unknown>;
      const url = text(photo?.url);
      if (!url || !/^https?:\/\//i.test(url)) return [];
      const thumb = text(photo.thumb);
      return [{ url, thumb: thumb && /^https?:\/\//i.test(thumb) ? thumb : null, kind: KINDS.includes(photo.kind as CleaningPhotoKind) ? photo.kind as CleaningPhotoKind : "general" }];
    }).slice(0, MAX_CLEANING_PHOTOS);
    if (!photos.length) return null;
    return { customer: text(raw.customer) ?? "Cleaning", date: text(raw.date), time: text(raw.time), team: text(raw.team), photos };
  } catch {
    return null;
  }
}

/** Photos stored on R2's public host go through the app's media proxy, like every other chat photo. */
function shown(url: string) {
  return url.includes(".r2.dev/") ? `/api/media-proxy?url=${encodeURIComponent(url)}` : url;
}

/** "2026-12-22" → "Mon, Dec 22". */
export function cleaningDateLabel(date: string | null): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

const LABEL: Record<CleaningPhotoKind, string> = { before: "Before", after: "After", general: "More photos" };
const THUMBS_SHOWN = 4;

export function CleaningPhotosCard({ set }: { set: CleaningPhotoSet }) {
  const groups = KINDS.map((kind) => ({ kind, photos: set.photos.filter((photo) => photo.kind === kind) })).filter((group) => group.photos.length > 0);
  const before = groups.find((group) => group.kind === "before")?.photos ?? [];
  const after = groups.find((group) => group.kind === "after")?.photos ?? [];
  const columns = groups.filter((group) => group.kind !== "general");
  const more = groups.find((group) => group.kind === "general")?.photos ?? [];
  const [picked, setPicked] = useState<Record<CleaningPhotoKind, number>>({ before: 0, after: 0, general: 0 });
  const [viewer, setViewer] = useState<{ mode: "compare" | "slider" | "single"; kind: CleaningPhotoKind } | null>(null);
  const canCompare = before.length > 0 && after.length > 0;
  const dateLabel = cleaningDateLabel(set.date);
  const pick = (kind: CleaningPhotoKind, index: number) => setPicked((current) => ({ ...current, [kind]: index }));
  const counts = groups.filter((group) => group.kind !== "general").map((group) => `${group.photos.length} ${group.kind}`);
  if (more.length) counts.push(`${more.length} more`);

  return <section className="bb-cphotos" aria-label={`Cleaning photos for ${set.customer}`}>
    <header className="bb-cphotos-head">
      <span className="bb-cphotos-icon" aria-hidden="true"><Camera /></span>
      <span className="bb-cphotos-titles">
        <strong>{set.customer}{dateLabel ? <span> · {dateLabel}</span> : null}</strong>
        {(set.team || set.time) && <small>{[set.team, set.time].filter(Boolean).join(" · ")}</small>}
      </span>
      <span className="bb-cphotos-counts">{counts.join(" · ")}</span>
    </header>
    {columns.length > 0 && <div className={`bb-cphotos-grid ${columns.length === 1 ? "is-single" : ""}`}>
      {columns.map(({ kind, photos }) => {
        const index = Math.min(picked[kind], photos.length - 1);
        const photo = photos[index];
        const hidden = photos.length - THUMBS_SHOWN;
        return <div className={`bb-cphotos-col is-${kind}`} key={kind}>
          <button type="button" className="bb-cphotos-main" onClick={() => setViewer({ mode: canCompare ? "compare" : "single", kind })} aria-label={`Open ${LABEL[kind].toLowerCase()} photo ${index + 1} of ${photos.length}`}>
            <img src={shown(photo.url)} alt={`${LABEL[kind]} photo ${index + 1}`} loading="lazy" />
            <span className="bb-cphotos-tag">{LABEL[kind]}</span>
            {photos.length > 1 && <span className="bb-cphotos-pos">{index + 1}/{photos.length}</span>}
          </button>
          {photos.length > 1 && <div className="bb-cphotos-thumbs" role="group" aria-label={`${LABEL[kind]} photos`}>
            {photos.slice(0, THUMBS_SHOWN).map((item, at) => {
              const last = at === THUMBS_SHOWN - 1 && hidden > 0;
              return <button type="button" key={item.url} className={at === index ? "is-on" : ""} aria-pressed={at === index}
                aria-label={last ? `${hidden + 1} more ${LABEL[kind].toLowerCase()} photos` : `${LABEL[kind]} photo ${at + 1}`}
                onClick={() => last ? setViewer({ mode: canCompare ? "compare" : "single", kind }) : pick(kind, at)}>
                <img src={shown(item.thumb ?? item.url)} alt="" loading="lazy" />
                {last && <span>+{hidden + 1}</span>}
              </button>;
            })}
          </div>}
        </div>;
      })}
    </div>}
    {more.length > 0 && <div className="bb-cphotos-more">
      <small>More photos</small>
      <div className="bb-cphotos-thumbs" role="group" aria-label="More photos">
        {more.map((item, at) => <button type="button" key={item.url} aria-label={`Photo ${at + 1}`} onClick={() => { pick("general", at); setViewer({ mode: "single", kind: "general" }); }}><img src={shown(item.thumb ?? item.url)} alt="" loading="lazy" /></button>)}
      </div>
    </div>}
    {canCompare && <footer className="bb-cphotos-foot">
      <button type="button" onClick={() => setViewer({ mode: "compare", kind: "before" })}>Compare side by side</button>
      <button type="button" onClick={() => setViewer({ mode: "slider", kind: "before" })}>Slider</button>
    </footer>}
    {viewer && createPortal(<CleaningPhotosViewer set={set} before={before} after={after} groups={groups} start={viewer} picked={picked} onPick={pick} onClose={() => setViewer(null)} />, document.body)}
  </section>;
}

type ViewerProps = { set: CleaningPhotoSet; before: CleaningPhoto[]; after: CleaningPhoto[]; groups: Array<{ kind: CleaningPhotoKind; photos: CleaningPhoto[] }>;
  start: { mode: "compare" | "slider" | "single"; kind: CleaningPhotoKind }; picked: Record<CleaningPhotoKind, number>;
  onPick: (kind: CleaningPhotoKind, index: number) => void; onClose: () => void };

/** Full screen: Before and After side by side (each with its own arrows), a slider over one pair, or one set on its own. */
function CleaningPhotosViewer({ set, before, after, groups, start, picked, onPick, onClose }: ViewerProps) {
  const [mode, setMode] = useState(start.mode);
  const [kind, setKind] = useState(start.kind);
  const canCompare = before.length > 0 && after.length > 0;
  const step = useCallback((which: CleaningPhotoKind, by: number) => {
    const list = groups.find((group) => group.kind === which)?.photos ?? [];
    if (list.length > 1) onPick(which, (Math.min(picked[which], list.length - 1) + by + list.length) % list.length);
  }, [groups, picked, onPick]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      else if (mode === "single" && event.key === "ArrowLeft") step(kind, -1);
      else if (mode === "single" && event.key === "ArrowRight") step(kind, 1);
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; };
  }, [mode, kind, step, onClose]);
  const dateLabel = cleaningDateLabel(set.date);
  const pane = (which: CleaningPhotoKind) => {
    const list = groups.find((group) => group.kind === which)?.photos ?? [];
    if (!list.length) return null;
    const index = Math.min(picked[which], list.length - 1);
    return <figure className={`bb-cphotos-pane is-${which}`} key={which}>
      <div className="bb-cphotos-stage">
        <img src={shown(list[index].url)} alt={`${LABEL[which]} photo ${index + 1} of ${list.length}`} />
        <span className="bb-cphotos-tag">{LABEL[which]}</span>
        {list.length > 1 && <>
          <button type="button" className="bb-cphotos-arrow is-prev" aria-label={`Previous ${LABEL[which].toLowerCase()} photo`} onClick={() => step(which, -1)}><ChevronLeft /></button>
          <button type="button" className="bb-cphotos-arrow is-next" aria-label={`Next ${LABEL[which].toLowerCase()} photo`} onClick={() => step(which, 1)}><ChevronRight /></button>
        </>}
      </div>
      <figcaption>
        <span>{index + 1} of {list.length}</span>
        {list.length > 1 && <div className="bb-cphotos-rail">{list.map((item, at) => <button type="button" key={item.url} className={at === index ? "is-on" : ""} aria-label={`${LABEL[which]} photo ${at + 1}`} aria-pressed={at === index} onClick={() => onPick(which, at)}><img src={shown(item.thumb ?? item.url)} alt="" /></button>)}</div>}
      </figcaption>
    </figure>;
  };
  return <div className="bb-cphotos-viewer" role="dialog" aria-modal="true" aria-label={`Photos from ${set.customer}'s cleaning`} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <header>
      <div className="bb-cphotos-viewer-title"><strong>{set.customer}{dateLabel ? ` · ${dateLabel}` : ""}</strong>{(set.team || set.time) && <small>{[set.team, set.time].filter(Boolean).join(" · ")}</small>}</div>
      <div className="bb-cphotos-modes" role="tablist" aria-label="How to show the photos">
        {canCompare && <button type="button" role="tab" aria-selected={mode === "compare"} onClick={() => setMode("compare")}>Side by side</button>}
        {canCompare && <button type="button" role="tab" aria-selected={mode === "slider"} onClick={() => setMode("slider")}>Slider</button>}
        {groups.map((group) => <button type="button" role="tab" key={group.kind} aria-selected={mode === "single" && kind === group.kind} onClick={() => { setMode("single"); setKind(group.kind); }}>{LABEL[group.kind]} <em>{group.photos.length}</em></button>)}
      </div>
      <button type="button" className="bb-cphotos-close" aria-label="Close photos" onClick={onClose}><X /></button>
    </header>
    <div className={`bb-cphotos-body is-${mode}`}>
      {mode === "compare" && canCompare ? <>{pane("before")}{pane("after")}</>
        : mode === "slider" && canCompare ? <BeforeAfterSlider before={before[Math.min(picked.before, before.length - 1)]} after={after[Math.min(picked.after, after.length - 1)]} onStep={step} beforeCount={before.length} afterCount={after.length} picked={picked} />
        : pane(kind)}
    </div>
  </div>;
}

/** One before photo over one after photo, with a handle to drag between them. The arrows under it change either photo. */
function BeforeAfterSlider({ before, after, onStep, beforeCount, afterCount, picked }: { before: CleaningPhoto; after: CleaningPhoto; onStep: (kind: CleaningPhotoKind, by: number) => void; beforeCount: number; afterCount: number; picked: Record<CleaningPhotoKind, number> }) {
  const [split, setSplit] = useState(50);
  const box = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const move = (clientX: number) => {
    const rect = box.current?.getBoundingClientRect();
    if (rect && rect.width) setSplit(Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)));
  };
  const down = (event: ReactPointerEvent<HTMLDivElement>) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); move(event.clientX); };
  return <div className="bb-cphotos-slider-wrap">
    <div className="bb-cphotos-slider" ref={box} onPointerDown={down} onPointerMove={(event) => { if (dragging.current) move(event.clientX); }} onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }}>
      <img className="is-after" src={shown(after.url)} alt="After" draggable={false} />
      <img className="is-before" src={shown(before.url)} alt="Before" draggable={false} style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
      <span className="bb-cphotos-tag is-before">Before</span>
      <span className="bb-cphotos-tag is-after">After</span>
      <div className="bb-cphotos-handle" style={{ left: `${split}%` }} role="slider" tabIndex={0} aria-label="Drag to compare before and after" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)}
        onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); setSplit((value) => Math.max(0, value - 5)); } else if (event.key === "ArrowRight") { event.preventDefault(); setSplit((value) => Math.min(100, value + 5)); } }}>
        <span><ChevronLeft /><ChevronRight /></span>
      </div>
    </div>
    <div className="bb-cphotos-slider-picks">
      <span><button type="button" aria-label="Previous before photo" disabled={beforeCount < 2} onClick={() => onStep("before", -1)}><ChevronLeft /></button>Before {Math.min(picked.before, beforeCount - 1) + 1} of {beforeCount}<button type="button" aria-label="Next before photo" disabled={beforeCount < 2} onClick={() => onStep("before", 1)}><ChevronRight /></button></span>
      <span><button type="button" aria-label="Previous after photo" disabled={afterCount < 2} onClick={() => onStep("after", -1)}><ChevronLeft /></button>After {Math.min(picked.after, afterCount - 1) + 1} of {afterCount}<button type="button" aria-label="Next after photo" disabled={afterCount < 2} onClick={() => onStep("after", 1)}><ChevronRight /></button></span>
    </div>
  </div>;
}
