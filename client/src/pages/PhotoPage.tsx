/**
 * The customer's photo page after a cleaning (owner-approved 2026-12-31: "need a page to send before after photos to a client
 * after the booking … mobile friendly … worldclass … add maids in black logo"). Opened from a link staff send (/photos/<token>).
 * The design is the approved demo: the logo's terracotta patch, the board's Before / After photo card, the team and sign-off,
 * the next visit (or Book again), "It's great" / "Something's not right", and the 24-hour re-clean promise.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useParams } from "wouter";
import { trpc } from "@/lib/trpc";
import "./photo-page.css";

type Kind = "before" | "after" | "general";
type Photo = { url: string; thumb: string | null; kind: Kind };
type Mode = "sbs" | "slider" | "single";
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
const tidyExtra = (value: string) => { const text = value.replace(/[_-]+/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };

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

function Icon({ name }: { name: "camera" | "check" | "shield" | "lock" | "pen" }) {
  const common = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, "aria-hidden": true } as const;
  if (name === "camera") return <svg {...common}><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>;
  if (name === "check") return <svg {...common} strokeWidth={2}><circle cx="12" cy="12" r="10" /><path d="m7 12 3.5 3.5L17 9" /></svg>;
  if (name === "shield") return <svg {...common}><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></svg>;
  if (name === "lock") return <svg viewBox="0 0 96 48" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden><rect x="30" y="12" width="36" height="28" rx="4" /><path d="M38 12V8a10 10 0 0 1 20 0v4" /></svg>;
  return <svg viewBox="0 0 96 48" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden><path d="M6 34c6-14 12-22 15-20s-6 22-2 22 9-18 13-18-2 14 2 14 6-10 10-10 1 8 5 8 8-12 14-12 4 6 8 6 10-4 15-6" /></svg>;
}

function MainPhoto({ photo, kind, index, count, onOpen }: { photo: Photo; kind: Kind; index: number; count: number; onOpen?: () => void }) {
  const inner = <><img src={shownPhoto(photo.url)} alt={`${LABEL[kind]} photo ${index + 1}`} loading="lazy" decoding="async" /><span className={`mibp-tag ${kind}`}>{LABEL[kind].toUpperCase()}</span>{count > 1 && <span className="mibp-pos">{index + 1}/{count}</span>}</>;
  return onOpen ? <button type="button" className="mibp-main" onClick={onOpen} aria-label={`Open ${LABEL[kind].toLowerCase()} photo`}>{inner}</button> : <div className="mibp-main">{inner}</div>;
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
    link.href = "https://fonts.googleapis.com/css2?family=Oswald:wght@500;600;700&family=Inter:wght@400;500;600&display=swap";
    document.head.appendChild(link);
  }, []);

  const lists = useMemo(() => {
    const photos = (data?.photos ?? []) as Photo[];
    return { before: photos.filter((p) => p.kind === "before"), after: photos.filter((p) => p.kind === "after"), general: photos.filter((p) => p.kind === "general") };
  }, [data?.photos]);
  const pairKinds: Kind[] = lists.before.length || lists.after.length ? (["before", "after"] as Kind[]).filter((kind) => lists[kind].length) : lists.general.length ? ["general"] : [];
  const thumbKinds: Kind[] = (["before", "after", "general"] as Kind[]).filter((kind) => lists[kind].length);
  const [picked, setPicked] = useState<Record<Kind, number>>({ before: 0, after: 0, general: 0 });
  const [viewer, setViewer] = useState<Mode | null>(null);
  const [slider, setSlider] = useState(50);
  const [singleKind, setSingleKind] = useState<Kind>("general");
  const closeRef = useRef<HTMLButtonElement>(null);
  const canCompare = lists.before.length > 0 && lists.after.length > 0;

  useEffect(() => {
    if (!viewer) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setViewer(null); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = previous; window.removeEventListener("keydown", onKey); };
  }, [viewer]);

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

  if (!token || page.isError || (page.isSuccess && !data)) {
    return <div className="mibp">
      <header className="mibp-hero is-short"><div className="mibp-wrap"><div className="mibp-brand"><img src={LOGO} alt="Maids in Black" /><div><b>Maids in Black</b><small>Your visit report</small></div></div>
        <h1>This link has expired.</h1><p className="mibp-sub">For your photos, text or call us at <a href="sms:+12028885362" style={{ color: "#fff" }}>202-888-5362</a> and we'll send a new link.</p></div></header>
    </div>;
  }
  if (!data) {
    return <div className="mibp" aria-busy="true">
      <header className="mibp-hero"><div className="mibp-wrap"><div className="mibp-brand"><img src={LOGO} alt="Maids in Black" /><div><b>Maids in Black</b><small>Your visit report</small></div></div><h1>Your visit report</h1></div></header>
      <main className="mibp-wrap"><section className="mibp-pcard"><div className="mibp-skel" style={{ height: 320 }} /></section></main>
    </div>;
  }

  const first = data.firstName;
  const time = time12(data.time);
  const teamLine = [data.team, time].filter(Boolean).join(" · ");
  const counts = [lists.before.length ? `${lists.before.length} before` : null, lists.after.length ? `${lists.after.length} after` : null, lists.general.length ? `${lists.general.length} ${pairKinds[0] === "general" ? "photos" : "more"}` : null].filter(Boolean).join(" · ");
  const serviceName = data.service.split(",")[0];
  const faces = initialsOf(data.team);
  const arrived = clock(data.arrivedAt), finished = clock(data.finishedAt);
  const every = data.recurring ? everyLabel(data.frequency) : null;
  const signoff = data.signoff;
  const signoffWords = signoff?.note ?? (signoff?.response === "touchup" ? "Signed off, with a touch-up noted for the team." : signoff?.response === "issue" ? "Signed off, with a concern noted for our office." : "Everything looked great.");
  const openSingle = (kind: Kind) => { setSingleKind(kind); setViewer("single"); };

  return <div className="mibp">
    <header className="mibp-hero">
      <div className="mibp-wrap">
        <div className="mibp-brand"><img src={LOGO} alt="Maids in Black" /><div><b>Maids in Black</b><small>Your visit report</small></div></div>
        <h1>{first ? `Your home is ready, ${first}.` : "Your home is ready."}</h1>
        <p className="mibp-sub">{serviceName} · {longDate(data.date)}</p>
      </div>
    </header>

    <main className="mibp-wrap">
      <section className="mibp-pcard" aria-label="Photos from your cleaning">
        <div className="mibp-phead">
          <span className="mibp-picon" aria-hidden="true"><Icon name="camera" /></span>
          <span className="mibp-ptitle"><strong>{shortDate(data.date)}</strong>{teamLine && <span className="mibp-small">{teamLine}</span>}</span>
          {counts && <span className="mibp-pcount">{counts}</span>}
        </div>
        {pairKinds.length ? <>
          <div className={`mibp-pair${pairKinds.length === 1 ? " is-one" : ""}`}>
            {pairKinds.map((kind) => <MainPhoto key={kind} photo={lists[kind][picked[kind]] ?? lists[kind][0]} kind={kind} index={picked[kind]} count={lists[kind].length}
              onOpen={() => canCompare ? setViewer("sbs") : openSingle(kind)} />)}
          </div>
          {lists.before.length + lists.after.length + lists.general.length > 1 && <div className="mibp-thumbs" role="group" aria-label="All photos">
            {thumbKinds.flatMap((kind) => lists[kind].map((photo, index) => <button type="button" key={`${kind}-${index}`} aria-pressed={picked[kind] === index && pairKinds.includes(kind)} aria-label={`${LABEL[kind]} photo ${index + 1}`}
              onClick={() => { setPicked((current) => ({ ...current, [kind]: index })); if (!pairKinds.includes(kind)) openSingle(kind); }}>
              <img src={shownPhoto(photo.thumb ?? photo.url)} alt="" loading="lazy" decoding="async" /><i className={kind} /></button>))}
          </div>}
          <div className="mibp-pfoot">
            {canCompare ? <><button type="button" className="mibp-btn" onClick={() => setViewer("sbs")}>Compare side by side</button><button type="button" className="mibp-btn alt" onClick={() => { setSlider(50); setViewer("slider"); }}>Slider</button></>
              : <button type="button" className="mibp-btn" onClick={() => openSingle(pairKinds[0])}>See full size</button>}
          </div>
        </> : <p className="mibp-empty">Your team's photos will appear here as soon as they're uploaded.</p>}
      </section>

      <section className="mibp-card">
        <div className="mibp-team">
          {faces.length > 0 && <div className="mibp-faces" aria-hidden="true">{faces.map((letter, index) => <b key={index}>{letter}</b>)}</div>}
          <div><p className="mibp-small">Cared for by</p><h2>{data.team ?? "Your Maids in Black team"}</h2></div>
        </div>
        {(arrived || finished || data.photos.length > 0) && <div className="mibp-times">
          {arrived && <div><span className="mibp-small">Arrived</span><b>{arrived}</b></div>}
          {finished && <div><span className="mibp-small">Finished</span><b>{finished}</b></div>}
          {data.photos.length > 0 && <div><span className="mibp-small">Photos</span><b>{data.photos.length}</b></div>}
        </div>}
        {signoff && (signoff.notHome
          ? <div className="mibp-sign"><Icon name="lock" /><div><q>You weren't home, so the team checked out and locked up.</q><p className="mibp-small" style={{ marginTop: 4 }}>Checked out at {clock(signoff.at)}</p></div></div>
          : <div className="mibp-sign">{signoff.signatureUrl ? <img src={shownPhoto(signoff.signatureUrl)} alt="Your signature" /> : <Icon name="pen" />}<div><q>{signoffWords}</q><p className="mibp-small" style={{ marginTop: 4 }}>Signed off{first ? ` by ${first}` : ""} at {clock(signoff.at)}</p></div></div>)}
      </section>

      <section className="mibp-card">
        <h2>What we did</h2>
        <ul className="mibp-list">
          <li>{data.service}</li>
          {data.extras.map((extra, index) => <li key={index}>{tidyExtra(extra)}</li>)}
        </ul>
      </section>

      {data.nextVisit ? <section className="mibp-next">
        <p className="mibp-small">Your next visit{every ? ` · ${every}` : ""}</p>
        <p className="mibp-when">{longDate(data.nextVisit.date)}{time12(data.nextVisit.time) ? ` · ${time12(data.nextVisit.time)}` : ""}</p>
        <p className="mibp-small">Same address, same service.</p>
        <div className="mibp-row">
          <button type="button" className="mibp-btn wide" disabled={Boolean(opening)} onClick={() => goMyHome("reschedule")}>{opening === "reschedule" ? "Opening…" : "Change or skip"}</button>
          <button type="button" className="mibp-btn alt wide" disabled={Boolean(opening)} onClick={() => goMyHome("calendar")}>{opening === "calendar" ? "Opening…" : "Add to calendar"}</button>
        </div>
        {openError && <p className="mibp-error" role="alert">{openError}</p>}
      </section> : <section className="mibp-next">
        <p className="mibp-small">Keep it this way</p>
        <p className="mibp-when">Book your next cleaning</p>
        <p className="mibp-small">Your address and home details are already on file.</p>
        <div className="mibp-row">
          <button type="button" className="mibp-btn wide" disabled={Boolean(opening)} onClick={() => goMyHome("book")}>{opening === "book" ? "Opening…" : "Book again"}</button>
          <button type="button" className="mibp-btn alt wide" disabled={Boolean(opening)} onClick={() => goMyHome("plans")}>{opening === "plans" ? "Opening…" : "See regular plans"}</button>
        </div>
        {openError && <p className="mibp-error" role="alert">{openError}</p>}
      </section>}

      <section className="mibp-card">
        <h2>How did we do?</h2>
        <div className="mibp-ask">
          <button type="button" aria-pressed={feeling === "good"} onClick={() => { setFeeling("good"); setSent(false); }}>It's great</button>
          <button type="button" aria-pressed={feeling === "bad"} onClick={() => { setFeeling("bad"); setSent(false); }}>Something's not right</button>
        </div>
        {feeling === "good" && <div className="mibp-panel">
          <p><b>Thank you{first ? `, ${first}` : ""}.</b> We'll pass that on to {data.team ?? "your team"}.</p>
          <p className="mibp-small" style={{ marginTop: 6 }}>If you have a minute, a short review helps other families find us.</p>
          <div className="mibp-row"><a className="mibp-btn" href={data.reviewUrl} target="_blank" rel="noopener noreferrer">Leave a Google review</a></div>
        </div>}
        {feeling === "bad" && !sent && <form className="mibp-panel" onSubmit={submit}>
          <p><b>We'll make it right.</b> Tell us where, and our office will arrange your re-clean.</p>
          <div className="mibp-chips" role="group" aria-label="Where">
            {AREAS.map((area) => <label key={area}><input type="checkbox" checked={areas.includes(area)} onChange={(event) => setAreas((current) => event.target.checked ? [...current, area] : current.filter((item) => item !== area))} /> {area}</label>)}
          </div>
          <label htmlFor="mibp-note" className="mibp-small">What should we fix?</label>
          <textarea id="mibp-note" value={note} maxLength={1500} onChange={(event) => setNote(event.target.value)} placeholder="For example: the shower glass still has spots" />
          <div className="mibp-file"><label htmlFor="mibp-pics">Add photos{files.length ? ` (${files.length})` : ""}</label>
            <input type="file" id="mibp-pics" accept="image/*" multiple onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, MAX_PHOTOS))} />
            <small>{files.length ? `${files.length} added` : `Up to ${MAX_PHOTOS}`}</small></div>
          {files.length >= MAX_PHOTOS && <p className="mibp-small" style={{ marginTop: 6 }}>Up to {MAX_PHOTOS} photos.</p>}
          <div className="mibp-row"><button className="mibp-btn" type="submit" disabled={preparing || report.isPending}>{preparing || report.isPending ? "Sending…" : "Send to our office"}</button></div>
          {formError && <p className="mibp-error" role="alert">{formError}</p>}
        </form>}
        {feeling === "bad" && sent && <div className="mibp-panel mibp-done" role="status">
          <Icon name="check" />
          <p><b>Thank you{first ? `, ${first}` : ""}. Our office has it.</b><br /><span className="mibp-small">We'll be in touch to set up your re-clean.</span></p>
        </div>}
        <div className="mibp-promise">
          <Icon name="shield" />
          <div>
            <p>Not thrilled with your clean? Let us know within 24 hours and we'll return to re-clean the missed areas.</p>
            <p className="mibp-small" style={{ marginTop: 6 }}>Our 200% satisfaction guarantee. Rather talk? Text or call <a href={data.officeSms}>{data.officePhone}</a>.</p>
          </div>
        </div>
      </section>
    </main>

    <footer className="mibp-foot">
      <img src={LOGO} alt="" />
      This page is just for you. Please don't share the link.
    </footer>

    {viewer && <div className="mibp-viewer" role="dialog" aria-modal="true" aria-label="Photos from your cleaning">
      <div className="mibp-vtop">
        <div className="t"><strong>{shortDate(data.date)}</strong>{teamLine && <small>{teamLine}</small>}</div>
        {canCompare && viewer !== "single" && <div className="mibp-modes" role="tablist" aria-label="How to show the photos">
          <button type="button" role="tab" aria-selected={viewer === "sbs"} onClick={() => setViewer("sbs")}>Side by side</button>
          <button type="button" role="tab" aria-selected={viewer === "slider"} onClick={() => { setSlider(50); setViewer("slider"); }}>Slider</button>
        </div>}
        <button type="button" className="mibp-close" ref={closeRef} onClick={() => setViewer(null)} aria-label="Close photos">×</button>
      </div>
      {viewer === "sbs" && <div className="mibp-stage sbs">
        {(["before", "after"] as Kind[]).map((kind) => <MainPhoto key={kind} photo={lists[kind][picked[kind]] ?? lists[kind][0]} kind={kind} index={picked[kind]} count={lists[kind].length} />)}
      </div>}
      {viewer === "slider" && <div className="mibp-stage">
        <div className="mibp-slider" style={{ ["--x" as string]: `${slider}%` }}>
          <img src={shownPhoto((lists.after[picked.after] ?? lists.after[0]).url)} alt="After" />
          <img className="b" src={shownPhoto((lists.before[picked.before] ?? lists.before[0]).url)} alt="Before" />
          <span className="line" /><span className="knob" aria-hidden="true">↔</span>
          <span className="mibp-tag before">BEFORE</span><span className="mibp-tag after">AFTER</span>
          <input type="range" min={0} max={100} value={slider} onChange={(event) => setSlider(Number(event.target.value))} aria-label="Drag to compare before and after" />
        </div>
      </div>}
      {viewer === "single" && lists[singleKind].length > 0 && <div className="mibp-stage is-one">
        <MainPhoto photo={lists[singleKind][picked[singleKind]] ?? lists[singleKind][0]} kind={singleKind} index={picked[singleKind]} count={lists[singleKind].length}
          onOpen={lists[singleKind].length > 1 ? () => setPicked((current) => ({ ...current, [singleKind]: (current[singleKind] + 1) % lists[singleKind].length })) : undefined} />
      </div>}
    </div>}
  </div>;
}
