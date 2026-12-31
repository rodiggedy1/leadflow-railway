/**
 * The change card (owner-approved demo "My Home change card", 2026-12-30; owner, same day: "Build groups A and B"): one look
 * for every card that says a cleaning was skipped, moved, cancelled or got a new team. The old date crossed out, an
 * arrow, the new date; small chips for the service, team and address; "What happened" ticking off; the DONE stamp; and
 * the fold into one green line once you scroll past it. A change nobody needs to touch arrives done; one that waits for
 * a person says "Over to you" and finishes the same way when they act. Display only: this file only reads cards.
 */
import type { DoneStep } from "./doneReceiptModel";

/** One box of the strip: a date (big day number), a team, or "none". */
export type ChangeTile = {
  label: string;
  /** YYYY-MM-DD: the box shows the weekday, the day number and the month. */
  date?: string | null;
  /** The line next to the box ("Sat, Jan 2 · 12:30 PM"); made from the date when left out. */
  text?: string | null;
  /** A time shown after the date ("12:30 PM"). */
  time?: string | null;
  /** What the box holds instead of a date. */
  kind?: "date" | "team" | "none" | "text";
  /** off: crossed out in red (what it was); new: green (what it is now); ask: dashed (what someone asked for); plain. */
  tone: "off" | "new" | "ask" | "plain";
};
export type ChangeStripData = { from: ChangeTile; to: ChangeTile | null };
export type ChangeChip = { text: string; tone?: "warn" | "reason" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const atNoon = (date: string) => new Date(`${date}T12:00:00Z`);

export const isIsoDate = (value: unknown): value is string => typeof value === "string" && ISO.test(value);
/** "Sat, Jan 2" */
export function shortDay(date: string): string {
  return atNoon(date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}
/** The box's three parts: "SAT", "2", "JAN". */
export function tileParts(date: string): { weekday: string; day: string; month: string } {
  const at = atNoon(date);
  return { weekday: at.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }).toUpperCase(),
    day: String(at.getUTCDate()), month: at.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase() };
}
/** "13:30" → "1:30 PM"; anything else is kept as written ("8-10 AM"), blank stays null. */
export function clockText(time: string | null | undefined): string | null {
  const text = String(time ?? "").trim();
  if (!text) return null;
  const match = TIME.exec(text);
  if (!match) return text;
  const hours = Number(match[1]);
  return `${hours % 12 || 12}:${match[2]} ${hours < 12 ? "AM" : "PM"}`;
}
/** The line next to a box: "Sat, Jan 2 · 12:30 PM". */
export function tileText(tile: ChangeTile): string {
  if (tile.text) return tile.text;
  if (tile.date && isIsoDate(tile.date)) return [shortDay(tile.date), tile.time].filter(Boolean).join(" · ");
  return tile.time ?? "";
}

// ── My Home: the customer moved, skipped or cancelled it themselves ─────────────────────────────────────────────────

export type MyHomeKind = "moved" | "skipped" | "cancelled";
export type MyHomeChange = {
  kind: MyHomeKind; customer: string; phone: string | null;
  from: { date: string | null; time: string | null; text: string | null };
  to: { date: string | null; time: string | null; text: string | null } | null;
  next: { date: string | null; text: string | null } | null;
  service: string | null; address: string | null; team: string | null; reason: string | null;
  oneTime: boolean; payment: boolean; lateFee: boolean;
};

const objectOf = (value: unknown): Record<string, any> => {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, any> : {};
  } catch { return {}; }
};
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const lineAfter = (lines: string[], label: string): string | null => {
  const found = lines.find(line => line.toLowerCase().startsWith(`${label.toLowerCase()}:`));
  return found ? found.slice(label.length + 1).trim() || null : null;
};

/**
 * What a My Home change card says. New cards carry the facts as data (metadata.card); older ones are read from their
 * lines ("Skipped: Saturday, January 2, 12:30 PM", "Service: …"), so they get the same card.
 */
export function readMyHomeChange(metadata: string | null | undefined, body: string | null | undefined): MyHomeChange | null {
  const meta = objectOf(metadata);
  const lines = String(body ?? "").split("\n").map(line => line.trim()).filter(Boolean);
  const kind: MyHomeKind | null = meta.change === "moved" || meta.change === "skipped" || meta.change === "cancelled" ? meta.change
    : /moved/i.test(lines[0] ?? "") ? "moved" : /skipped/i.test(lines[0] ?? "") ? "skipped" : /cancelled/i.test(lines[0] ?? "") ? "cancelled" : null;
  if (!kind) return null;
  const who = (lines[1] ?? "").split("·").map(part => part.trim());
  const customer = str(meta.customerName) ?? (who[0] || "The customer");
  const card = objectOf(meta.card);
  const has = Object.keys(card).length > 0;
  const payment = has ? Boolean(card.payment) : lines.some(line => /payment needs a look/i.test(line));
  if (has) {
    const from = objectOf(card.from), to = card.to ? objectOf(card.to) : null;
    return { kind, customer, phone: str(card.phone) ?? (who[1] || null),
      from: { date: isIsoDate(from.date) ? from.date : null, time: clockText(str(from.time)), text: null },
      to: to ? { date: isIsoDate(to.date) ? to.date : null, time: clockText(str(to.time)), text: null } : null,
      next: isIsoDate(card.next) ? { date: card.next, text: null } : null,
      service: str(card.service), address: str(card.address), team: str(card.team), reason: str(card.reason),
      oneTime: Boolean(card.oneTime), payment, lateFee: Boolean(card.lateFee) };
  }
  // An older card: the words as they were written.
  const moved = lineAfter(lines, "Moved");
  const [movedFrom, movedTo] = moved ? moved.split("→").map(part => part.trim()) : [null, null];
  const nextLine = lines.find(line => /next cleaning/i.test(line));
  const nextText = nextLine ? nextLine.replace(/^.*next cleaning\s*/i, "").replace(/\.$/, "").trim() || null : null;
  return { kind, customer, phone: who[1] || null,
    from: { date: null, time: null, text: kind === "moved" ? movedFrom ?? null : lineAfter(lines, kind === "skipped" ? "Skipped" : "Cancelled") },
    to: kind === "moved" ? { date: null, time: null, text: movedTo ?? null } : null,
    next: nextText ? { date: null, text: nextText } : null,
    service: lineAfter(lines, "Service"), address: lineAfter(lines, "Address"), team: (lineAfter(lines, "Team") ?? "").split(".")[0]?.trim() || null,
    reason: lineAfter(lines, "Reason"), oneTime: lines.some(line => /one-time cleaning/i.test(line)), payment,
    lateFee: lines.some(line => /^fee warning/i.test(line)) };
}

const VERB: Record<MyHomeKind, string> = { moved: "moved", skipped: "skipped", cancelled: "cancelled" };
const firstOf = (name: string) => name.trim().split(/\s+/)[0] || name;
const whenText = (part: { date: string | null; time: string | null; text: string | null }) =>
  part.text ?? [part.date ? shortDay(part.date) : null, part.time].filter(Boolean).join(" · ");

export type ChangeView = {
  /** "done": nothing for anyone to do; "you": a person has to look. */
  state: "done" | "you";
  title: string; sub: string; strip: ChangeStripData; chips: ChangeChip[]; steps: DoneStep[];
  /** The green line it folds into. */
  foldLine: string;
  /** What the agent's line is about (what the AI reads; never shown). */
  status: string;
};

/** The card for a My Home change, as in the approved demo. `at`: when the card was posted. */
export function myHomeView(change: MyHomeChange, at: number | null): ChangeView {
  const first = firstOf(change.customer);
  const fromWhen = whenText(change.from);
  const team = change.team;
  const fromTile: ChangeTile = { label: change.kind === "moved" ? "Was" : change.kind === "skipped" ? "Skipped" : "Cancelled",
    date: change.from.date, time: change.from.time, text: change.from.date ? null : change.from.text, kind: change.from.date ? "date" : "text", tone: "off" };
  const toTile: ChangeTile = change.kind === "moved" && change.to
    ? { label: "Now", date: change.to.date, time: change.to.time, text: change.to.date ? null : change.to.text, kind: change.to.date ? "date" : "text", tone: "new" }
    : change.kind === "skipped" && change.next
      ? { label: "Next cleaning", date: change.next.date, time: change.next.date ? change.from.time : null, text: change.next.date ? null : change.next.text, kind: change.next.date ? "date" : "text", tone: "new" }
      : change.kind === "skipped" ? { label: "Regular schedule", kind: "none", text: "Continues as usual", tone: "plain" }
      : change.oneTime ? { label: "One-time", kind: "none", text: "No cleanings after this", tone: "plain" }
      : { label: "Next", kind: "none", text: "None booked", tone: "plain" };
  const nextWhen = change.next ? (change.next.date ? shortDay(change.next.date) : change.next.text) : null;
  const toWhen = change.to ? whenText(change.to) : null;
  const steps: DoneStep[] = [
    { text: `${first} ${VERB[change.kind]} it in My Home`, at, kind: "done" },
    change.kind === "moved"
      ? { text: `Schedule${team ? ` and ${team}'s app` : ""} updated`, at, kind: "done" }
      : { text: `Taken off the schedule${team ? ` and ${team}'s app` : ""}`, at, kind: "done" },
    change.kind === "moved" ? { text: team ? "Same price, same team" : "Same price", at, kind: "done" }
      : change.kind === "skipped" ? { text: nextWhen ? `Regular schedule continues ${nextWhen}` : "Regular schedule continues", at, kind: "done" }
      : { text: change.oneTime ? "It was a one-time cleaning" : "Nothing else changed", at, kind: "done" },
  ];
  if (change.lateFee) steps.push({ text: "Changed within 24 hours: the late fee was shown to them, not charged", at, kind: "done" });
  if (change.payment) steps.push({ text: "Payment needs a look (Cancelled tab)", at: null, kind: "you" });
  const chips: ChangeChip[] = [change.service, team ? `Team ${team.replace(/^team\s+/i, "")}` : null, change.address]
    .filter((text): text is string => Boolean(text)).map(text => ({ text }));
  if (change.reason) chips.push({ text: `Reason: ${change.reason}`, tone: "reason" });
  const foldLine = change.kind === "moved" ? `${change.customer} moved ${fromWhen || "a cleaning"}${toWhen ? ` to ${toWhen}` : ""} · nothing to do`
    : change.kind === "skipped" ? `${change.customer} skipped ${fromWhen || "a cleaning"}${nextWhen ? ` · next cleaning ${nextWhen}` : ""} · nothing to do`
    : `${change.customer} cancelled ${fromWhen || "a cleaning"} · nothing to do`;
  const done = !change.payment;
  const status = `${first} ${VERB[change.kind]} ${fromWhen || "a cleaning"} in My Home${change.kind === "moved" && toWhen ? ` (now ${toWhen})` : ""}`
    + `${change.kind === "skipped" && nextWhen ? `; the regular schedule picks up ${nextWhen}` : ""}. It's already off the old day on the schedule and in the team's app.`
    + (done ? " Nothing for us to do." : " The payment on that cleaning needs a look in the booking's Cancelled tab.");
  return { state: done ? "done" : "you", title: `${change.customer} ${VERB[change.kind]} ${change.kind === "skipped" ? "a cleaning" : "their cleaning"}`,
    sub: ["Changed by the customer in My Home", change.phone].filter(Boolean).join(" · "),
    strip: { from: fromTile, to: toTile }, chips, steps, foldLine: done ? foldLine : foldLine.replace(" · nothing to do", ""), status };
}

// ── My Home: the customer asked to move it (same day, or an office-only booking) ───────────────────────────────────

export function portalRequestView(body: string | null | undefined, metadata: string | null | undefined, at: number | null): ChangeView {
  const lines = String(body ?? "").split("\n").map(line => line.trim()).filter(Boolean);
  const who = (lines[1] ?? "").split("·").map(part => part.trim());
  const customer = who[0] || "The customer";
  const first = firstOf(customer);
  const booking = lineAfter(lines, "Booking") ?? "";
  const service = booking.split("·")[0]?.trim() || null;
  const original = booking.split("·").slice(1).map(part => part.trim());
  const wanted = (lineAfter(lines, "Requested change") ?? "").split("·").map(part => part.trim()).filter(Boolean);
  const late = objectOf(metadata).lateReschedule === true || lines.some(line => /^fee warning/i.test(line));
  const note = lineAfter(lines, "Note");
  const tile = (label: string, parts: string[], tone: ChangeTile["tone"]): ChangeTile => isIsoDate(parts[0])
    ? { label, date: parts[0], time: clockText(parts[1] ?? null), kind: "date", tone }
    : { label, text: parts.join(" · ") || "Not given", kind: "text", tone };
  const fromTile = tile("Booked for", original, "plain");
  const toTile = wanted.length ? tile("Asked for", wanted, "ask") : null;
  const steps: DoneStep[] = [
    { text: `${first} asked to move it in My Home`, detail: note ? `“${note}”` : null, at, kind: "done" },
    { text: "Nothing is changed yet: someone needs to set the new time", at: null, kind: "you" },
  ];
  if (late) steps.push({ text: "Within 24 hours: a late fee may apply. Not charged.", at: null, kind: "you" });
  return { state: "you", title: `${customer} asked to move a cleaning`, sub: ["Asked in My Home", who[1] || null].filter(Boolean).join(" · "),
    strip: { from: fromTile, to: toTile }, chips: [service, lineAfter(lines, "Address")].filter((text): text is string => Boolean(text)).map(text => ({ text })),
    steps, foldLine: `${customer}'s cleaning moved${toTile ? ` to ${tileText(toTile)}` : ""}`,
    status: `${first} asked through My Home to move their cleaning${toTile ? ` to ${tileText(toTile)}` : ""}. Nothing has been changed yet; someone needs to set the new time.` };
}

// ── New booking (owner, 2026-12-31: "i would rather use our new card… never close it") ──────────────────────────────

export type NewBooking = {
  customer: string; amount: string | null; service: string | null;
  date: string | null; time: string | null; whenText: string | null;
  bedrooms: number | null; bathrooms: number | null; address: string | null; recurrence: string | null;
  cashAppPaid: boolean;
  /** "online" (website), "staff" (a person booked it in LeadFlow), "my_home", or "posted" (someone announced it). */
  how: "online" | "staff" | "my_home" | "posted";
  bookedBy: string | null;
};

const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const RECURRENCE: Record<string, string> = { "one-time": "One-time", weekly: "Every week", biweekly: "Every 2 weeks", monthly: "Every month" };
/** Post authors that are not a person ("🎉 New Booking", "System", "Office"). */
const POSTER = /new booking|^system$|^office$/i;

/**
 * What a new-booking card says. Website bookings carry the facts as data (metadata.card); every other post (My Home,
 * an announced booking, older posts) is read from its name, amount and note ("Standard Cleaning · 2027-01-07 at 08:30").
 */
export function readNewBooking(metadata: string | null | undefined, body: string | null | undefined, from: string | null = null): NewBooking {
  const meta = objectOf(metadata);
  const card = objectOf(meta.card);
  const text = String(body ?? "").trim();
  const named = /new booking[!:]?\s*(.+?)(?:\s+[—·]\s+|$)/i.exec(text)?.[1]?.trim() || null;
  const customer = str(meta.personName) ?? named ?? "A customer";
  const amount = str(meta.amount) ?? (/\$\d[\d,]*(?:\.\d{2})?/.exec(text)?.[0] ?? null);
  // An older note: "Service · 2027-01-07 at 08:30", "Service · 2027-01-07 08:30", or words of its own.
  const note = str(meta.note);
  const noteParts = note ? note.split("·").map(part => part.trim()) : [];
  const noteWhen = noteParts.find(part => ISO.test(part.slice(0, 10))) ?? null;
  const noteDate = noteWhen ? noteWhen.slice(0, 10) : null;
  const noteTime = noteWhen ? noteWhen.slice(10).replace(/^\s*(at\s+)?/i, "").trim() || null : null;
  const hasCard = Object.keys(card).length > 0;
  const date = hasCard && isIsoDate(card.date) ? card.date : noteDate;
  const time = hasCard ? str(card.window) ?? clockText(str(card.time)) : noteTime ? clockText(noteTime) : null;
  // A note with no date (an announced booking: "Standard Cleaning", "Referred by…") shows as a chip.
  const service = hasCard ? str(card.service) : noteWhen ? noteParts.filter(part => part !== noteWhen).join(" · ") || null : note;
  // A LeadFlow booking (it has a booking id) was made online, or by staff in LeadFlow; anything else was announced.
  const staff = str(meta.bookedByAgentName);
  const poster = from && from.trim() && !POSTER.test(from.trim()) ? from.trim() : null;
  const how: NewBooking["how"] = meta.bookingId ? (staff ? "staff" : "online") : meta.publicRequestNumber ? "my_home" : "posted";
  return { customer, amount, service, date, time,
    whenText: null, bedrooms: hasCard ? count(card.bedrooms) : null, bathrooms: hasCard ? count(card.bathrooms) : null,
    address: hasCard ? str(card.address) : null, recurrence: hasCard ? str(card.recurrence) : null,
    cashAppPaid: hasCard ? card.cashAppPaid === true : /cash app paid/i.test(text), how,
    bookedBy: how === "staff" ? staff : how === "posted" ? str(meta.bookedByAgentMetricName) ?? poster : null };
}

/** The new-booking card: always done (nothing for anyone to do), and it stays open on the board and in threads. */
export function newBookingView(booking: NewBooking, at: number | null): ChangeView {
  const first = firstOf(booking.customer);
  // My Home also books other services (handyman, lawn care…); everything else is a cleaning.
  const cleaning = booking.how !== "my_home" || !booking.service || /clean/i.test(booking.service);
  const what = cleaning ? "a cleaning" : `a ${booking.service} visit`;
  const day = booking.date ? shortDay(booking.date) : null;
  const tile: ChangeTile = booking.date
    ? { label: cleaning ? "New cleaning" : "New booking", date: booking.date, time: booking.time, kind: "date", tone: "new" }
    : { label: "New booking", kind: "text", text: booking.whenText ?? "Date not on this post", tone: "new" };
  const steps: DoneStep[] = [
    { text: booking.how === "online" ? `${first} booked it online`
      : booking.how === "staff" ? `${firstOf(booking.bookedBy ?? "Staff")} booked it for ${first}`
      : booking.how === "my_home" ? `${first} booked it in My Home`
      : booking.bookedBy ? `${firstOf(booking.bookedBy)} booked ${first}` : `${first} is booked`, at, kind: "done" },
  ];
  // Every LeadFlow booking goes on the schedule (as Unassigned) when it is made.
  if (day && (booking.how === "online" || booking.how === "staff")) steps.push({ text: `On the schedule for ${day}`, at, kind: "done" });
  if (booking.cashAppPaid) steps.push({ text: `Cash App paid ${booking.amount ?? "the first cleaning"} today`, at, kind: "done" });
  else if (booking.how === "online" || booking.how === "staff") steps.push({ text: "Nothing charged until the cleaning is done", at, kind: "done" });
  else if (booking.how === "my_home") steps.push({ text: "Card on file, not charged today", at, kind: "done" });
  const rooms = booking.bedrooms !== null && booking.bathrooms !== null ? `${booking.bedrooms} bed / ${booking.bathrooms} bath` : null;
  const chips: ChangeChip[] = [booking.service, booking.amount ? (booking.cashAppPaid ? `${booking.amount} paid` : booking.amount) : null, rooms,
    booking.recurrence ? RECURRENCE[booking.recurrence] ?? booking.recurrence : null, booking.address]
    .filter((value): value is string => Boolean(value)).map(value => ({ text: value }));
  const when = [day, booking.time].filter(Boolean).join(" · ") || booking.whenText;
  const sub = booking.how === "online" ? "Booked online" : booking.how === "staff" ? `Booked by ${booking.bookedBy}`
    : booking.how === "my_home" ? "Booked in My Home" : booking.bookedBy ? `Booked by ${booking.bookedBy}` : "New booking";
  const status = `${first} just booked ${what}${when ? ` for ${when}` : ""}${booking.amount ? ` (${booking.amount})` : ""}`
    + `${booking.how === "online" ? " online" : booking.how === "my_home" ? " in My Home" : booking.how === "staff" ? `; ${firstOf(booking.bookedBy ?? "staff")} booked it` : ""}.`
    + `${booking.cashAppPaid ? " Paid by Cash App today." : ""} A new booking to celebrate; nothing for us to do.`;
  return { state: "done", title: `${booking.customer} booked ${what}`, sub, strip: { from: tile, to: null }, chips, steps,
    foldLine: `${booking.customer} booked ${what}${when ? ` · ${when}` : ""}`, status };
}

// ── Team strip (an emergency team swap, a team change) ──────────────────────────────────────────────────────────────

export function teamStrip(fromTeam: string | null, toTeam: string, toNote: string | null = null): ChangeStripData {
  return { from: { label: "Was", kind: "team", text: fromTeam || "No team", tone: "off" },
    to: { label: "Now", kind: "team", text: toNote ? `${toTeam} · ${toNote}` : toTeam, tone: "new" } };
}
