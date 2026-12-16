import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Reschedule window body (owner, 2026-12-16): a month calendar with large day buttons, the usual start times plus a
 * custom time, a "from → to" line and one Save button. It only shows and picks; the drawer saves.
 */
export const RESCHEDULE_TIMES = ["08:30", "10:30", "12:30", "14:30", "16:30"] as const;

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const pad = (value: number) => String(value).padStart(2, "0");
const parts = (value: string) => value.split("-").map(Number) as [number, number, number];
const weekday = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).getUTCDay();

/** Today's date in New York (the business's time zone), as YYYY-MM-DD. */
export function todayInNewYork(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** "08:30" → "8:30 AM". */
export function rescheduleTimeLabel(value: string): string {
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!match) return value;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

/** "2026-12-17" + "09:30" → "Thu, Dec 17 · 9:30 AM". */
export function rescheduleWhenLabel(date: string, time: string): string {
  if (!isDate(date)) return time ? rescheduleTimeLabel(time) : "";
  const [year, month, day] = parts(date);
  const label = `${DAY_NAMES[weekday(year, month, day)].slice(0, 3)}, ${MONTHS[month - 1].slice(0, 3)} ${day}`;
  return time ? `${label} · ${rescheduleTimeLabel(time)}` : label;
}

export function RescheduleCalendar({
  date,
  time,
  currentDate,
  currentTime,
  onDate,
  onTime,
  onSave,
  saving,
  saved,
  error,
  today = todayInNewYork(),
}: {
  date: string;
  time: string;
  /** The visit's date and time now (shown in amber, and struck through once a new one is picked). */
  currentDate: string;
  currentTime: string;
  onDate: (value: string) => void;
  onTime: (value: string) => void;
  onSave: () => void;
  saving: boolean;
  saved: boolean;
  error: string | null;
  today?: string;
}) {
  const start = isDate(date) ? date : isDate(currentDate) ? currentDate : today;
  const [view, setView] = useState(() => start.slice(0, 7));
  useEffect(() => { setView(start.slice(0, 7)); }, [start]);
  const [viewYear, viewMonth] = view.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
  const lead = weekday(viewYear, viewMonth, 1);
  const cells: Array<number | null> = [...Array(lead).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const shift = (by: number) => {
    const index = viewYear * 12 + (viewMonth - 1) + by;
    setView(`${Math.floor(index / 12)}-${pad((index % 12) + 1)}`);
  };
  const changed = Boolean(date && time) && (date !== currentDate || time !== currentTime);
  const customTime = RESCHEDULE_TIMES.includes(time as (typeof RESCHEDULE_TIMES)[number]) ? "" : time;
  return (
    <div className="bcr-rs">
      <div className="bcr-rs-grid">
        <div className="bcr-rs-cal">
          <div className="bcr-rs-month">
            <button type="button" className="bcr-rs-arrow" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft size={16} /></button>
            <strong>{MONTHS[viewMonth - 1]} {viewYear}</strong>
            <button type="button" className="bcr-rs-arrow" aria-label="Next month" onClick={() => shift(1)}><ChevronRight size={16} /></button>
          </div>
          <div className="bcr-rs-weekdays">{WEEKDAYS.map(name => <span key={name}>{name}</span>)}</div>
          <div className="bcr-rs-days">
            {cells.map((day, index) => {
              if (day === null) return <span key={`empty-${index}`} className="bcr-rs-day bcr-rs-empty" />;
              const value = `${view}-${pad(day)}`;
              const classes = ["bcr-rs-day"];
              if (value === today) classes.push("bcr-rs-today");
              if (value === currentDate) classes.push("bcr-rs-current");
              if (value === date) classes.push("bcr-rs-picked");
              return (
                <button key={value} type="button" className={classes.join(" ")} aria-pressed={value === date}
                  aria-label={`${DAY_NAMES[weekday(viewYear, viewMonth, day)]}, ${MONTHS[viewMonth - 1]} ${day}, ${viewYear}`}
                  onClick={() => onDate(value)}>{day}</button>
              );
            })}
          </div>
          <div className="bcr-rs-legend">
            <span><i className="bcr-rs-key-current" />Now</span>
            <span><i className="bcr-rs-key-picked" />New</span>
            <span><i className="bcr-rs-key-today" />Today</span>
          </div>
        </div>
        <div className="bcr-rs-times">
          <span className="bcr-rs-label">Time</span>
          {RESCHEDULE_TIMES.map(option => (
            <button key={option} type="button" aria-pressed={option === time}
              className={["bcr-rs-time", option === currentTime ? "bcr-rs-current" : "", option === time ? "bcr-rs-picked" : ""].filter(Boolean).join(" ")}
              onClick={() => onTime(option)}>{rescheduleTimeLabel(option)}</button>
          ))}
          <label className={`bcr-rs-custom${customTime ? " bcr-rs-custom-on" : ""}`}>
            <span>Custom time</span>
            <input aria-label="Custom time" type="time" value={customTime} onChange={event => { if (event.target.value) onTime(event.target.value); }} />
          </label>
        </div>
      </div>
      {error && <p className="bcr-rs-error" role="alert">{error}</p>}
      <div className="bcr-rs-summary">
        <div>
          {changed ? <>
            <div className="bcr-rs-from">{rescheduleWhenLabel(currentDate, currentTime)}</div>
            <div className="bcr-rs-to">→ {rescheduleWhenLabel(date, time)}</div>
          </> : <>
            <div className="bcr-rs-to">{rescheduleWhenLabel(date || currentDate, time || currentTime)}</div>
            <div className="bcr-rs-hint">{saved ? "Saved" : "Pick a new day or time"}</div>
          </>}
        </div>
        <button type="button" className={`bcr-rs-save${saved ? " bcr-rs-saved" : ""}`} disabled={saved || saving || !changed} onClick={onSave}>
          {saved ? "✓ Saved" : saving ? "Saving…" : "Save new date & time"}
        </button>
      </div>
    </div>
  );
}
