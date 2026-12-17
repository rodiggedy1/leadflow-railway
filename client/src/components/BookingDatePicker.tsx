import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { rescheduleWhenLabel, todayInNewYork } from "./RescheduleCalendar";

/**
 * Booking CRM day picker (owner, 2026-12-17): replaces the browser's small date box, where only a tiny icon opened the
 * calendar. The whole box opens a month calendar in the same style as the Reschedule window: big day buttons, today
 * outlined, the chosen day in green, plus "Today" and "Tomorrow". Picking a day closes it; Esc or a click outside too.
 */
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const pad = (value: number) => String(value).padStart(2, "0");
const weekday = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).getUTCDay();

/** "2026-12-16" + 1 → "2026-12-17". */
export function addDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

export function BookingDatePicker({ value, onChange, today = todayInNewYork() }: {
  value: string;
  onChange: (value: string) => void;
  today?: string;
}) {
  const [open, setOpen] = useState(false);
  const start = isDate(value) ? value : today;
  const [view, setView] = useState(() => start.slice(0, 7));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) setView(start.slice(0, 7)); }, [open, start]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  const pick = (next: string) => { onChange(next); setOpen(false); };
  const [viewYear, viewMonth] = view.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
  const cells: Array<number | null> = [...Array(weekday(viewYear, viewMonth, 1)).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const shift = (by: number) => {
    const index = viewYear * 12 + (viewMonth - 1) + by;
    setView(`${Math.floor(index / 12)}-${pad((index % 12) + 1)}`);
  };
  const tomorrow = addDays(today, 1);
  return (
    <div className="bcr-dp" ref={box}>
      <button type="button" className={`bcr-dp-trigger${open ? " is-open" : ""}`} aria-label="Choose booking date" aria-haspopup="dialog"
        aria-expanded={open} onClick={() => setOpen(current => !current)}>
        <CalendarDays size={15} aria-hidden="true" />
        <span>{isDate(value) ? rescheduleWhenLabel(value, "") : "Pick a day"}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="bcr-dp-pop" role="dialog" aria-label="Pick a booking day">
          <div className="bcr-dp-month">
            <button type="button" className="bcr-dp-arrow" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft size={16} /></button>
            <strong>{MONTHS[viewMonth - 1]} {viewYear}</strong>
            <button type="button" className="bcr-dp-arrow" aria-label="Next month" onClick={() => shift(1)}><ChevronRight size={16} /></button>
          </div>
          <div className="bcr-dp-weekdays">{WEEKDAYS.map(name => <span key={name}>{name}</span>)}</div>
          <div className="bcr-dp-days">
            {cells.map((day, index) => {
              if (day === null) return <span key={`empty-${index}`} className="bcr-dp-day bcr-dp-empty" />;
              const option = `${view}-${pad(day)}`;
              const classes = ["bcr-dp-day"];
              if (option === today) classes.push("bcr-dp-today");
              if (option === value) classes.push("bcr-dp-picked");
              return (
                <button key={option} type="button" className={classes.join(" ")} aria-pressed={option === value}
                  aria-label={`${DAY_NAMES[weekday(viewYear, viewMonth, day)]}, ${MONTHS[viewMonth - 1]} ${day}, ${viewYear}`}
                  onClick={() => pick(option)}>{day}</button>
              );
            })}
          </div>
          <div className="bcr-dp-quick">
            <button type="button" className={value === today ? "is-on" : ""} onClick={() => pick(today)}>Today</button>
            <button type="button" className={value === tomorrow ? "is-on" : ""} onClick={() => pick(tomorrow)}>Tomorrow</button>
          </div>
        </div>
      )}
    </div>
  );
}
