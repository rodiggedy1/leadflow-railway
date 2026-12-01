/**
 * Book again by text (owner-approved 2026-12-01). A returning customer texts "I'd like to book again" with a date; Claude
 * proposes a "book_again" booking change; LeadFlow copies the customer's latest LeadFlow booking into a NEW one-time booking
 * with the existing Book again step (same service, rooms, extras, address and notes; the price of their last cleaning; the
 * saved card attached, nothing charged or pre-authorized), puts it on the schedule with the same team when that team has
 * no known conflict that day (otherwise Unassigned), and the customer gets the usual booking confirmation text.
 *
 * Read-only here: what would be made and why it may need staff (assessBookAgain). Making it: makeBookAgain, called by the
 * booking-change execute step inside its own record lock. Nothing here charges, holds or texts anyone.
 */
import { and, eq, inArray } from "drizzle-orm";
import { createHash } from "node:crypto";
import { bookingAssignments, bookings, leadflowJobs, schedulingTeams } from "../../drizzle/schema";
import { createBookingArrivalPreference } from "../../shared/bookingArrival";
import { formatBookingDate, type BookingActionAssessment, type BookingActionRequest } from "../../shared/claudeBookingActions";
import { PUBLIC_BOOKING_PRICED_EXTRAS } from "../../shared/publicBookingPricing";
import { bookAgain, bookAgainDraft, bookAgainTotalCents, type BookAgainInput } from "../bookAgainService";
import type { getDb } from "../db";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { normalizePhone } from "../utils/phone";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type BookingRow = typeof bookings.$inferSelect;
const TIME_ZONE = "America/New_York";
const INACTIVE_VISIT = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);
const NOT_A_TEMPLATE = new Set(["pending_payment", "expired"]);
const ENDED_BOOKING = new Set(["cancelled", "canceled", "expired"]);
const MAX_DAYS_AHEAD = 365;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const visitActive = (status: string) => !INACTIVE_VISIT.has(status.trim().toLowerCase());

export type BookAgainPlan = {
  /** The booking copied, and its latest cleaning (or its own date) and time, recorded as "copied from". */
  source: { bookingId: number; publicBookingNumber: string; date: string; time: string };
  input: Omit<BookAgainInput, "idempotencyKey">;
  preview: NonNullable<BookingActionAssessment["bookAgain"]>;
};
export type BookAgainAssessment = { manual: string[]; warnings: string[]; plan: BookAgainPlan | null };

/** The customer's booking to copy: the LeadFlow booking with their most recent cleaning (a past visit that was not cancelled
 * or moved), else their most recent booking. Bookings still at the payment step or expired are never copied. */
async function templateBooking(db: Db, phone: string, today: string): Promise<{ booking: BookingRow | null; all: BookingRow[]; visits: Array<typeof leadflowJobs.$inferSelect> }> {
  const all = await db.select().from(bookings).where(eq(bookings.customerPhone, phone));
  const usable = all.filter(row => !NOT_A_TEMPLATE.has(row.status));
  const visits = all.length ? await db.select().from(leadflowJobs).where(inArray(leadflowJobs.bookingId, all.map(row => row.id))) : [];
  const lastVisit = new Map<number, string>();
  for (const visit of visits) if (visit.bookingId && visitActive(visit.bookingStatus) && visit.jobDate <= today && visit.jobDate > (lastVisit.get(visit.bookingId) ?? ""))
    lastVisit.set(visit.bookingId, visit.jobDate);
  const ranked = [...usable].sort((a, b) => (lastVisit.get(b.id) ?? "").localeCompare(lastVisit.get(a.id) ?? "")
    || Number(ENDED_BOOKING.has(a.status)) - Number(ENDED_BOOKING.has(b.status)) || b.id - a.id);
  return { booking: ranked[0] ?? null, all, visits };
}

/** A deterministic booking key for this request (same task and revision = same booking, however often it runs). */
export function bookAgainKey(taskId: number, revision: number): string {
  const hex = createHash("sha256").update(`claude-book-again:${taskId}:${revision}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** What would be booked, and anything that needs staff. Read-only. */
export async function assessBookAgain(db: Db, customerPhone: string | null | undefined, request: BookingActionRequest, now = new Date()): Promise<BookAgainAssessment> {
  const manual: string[] = [], warnings: string[] = [];
  const today = getEasternBusinessDate(now), date = request.visitDate;
  const phone = customerPhone ? normalizePhone(customerPhone) : null;
  if (!phone) return { manual: ["This task has no usable customer phone number."], warnings, plan: null };
  const { booking: source, all, visits } = await templateBooking(db, phone, today);
  if (!source) return { manual: ["There's no earlier LeadFlow booking under this phone number to copy. Book it from the Booking CRM, or send the quote link."], warnings, plan: null };
  if (date <= today) manual.push(date === today ? "The customer asked for today: check availability and book it by hand." : "The date has already passed: ask the customer for a new date.");
  if (date > addDays(today, MAX_DAYS_AHEAD)) manual.push("The date is more than a year ahead: check it with the customer.");
  const sameDay = visits.filter(visit => visit.jobDate === date && visitActive(visit.bookingStatus) && visit.bookingStatus.trim().toLowerCase() !== "completed");
  if (sameDay.length) manual.push(`They already have a cleaning on ${formatBookingDate(date)}. Check whether they want a second one.`);
  // An active regular schedule: "book again" usually means an extra cleaning. Staff confirm it (owner, 2026-12-01).
  const schedule = all.find(row => row.recurrence !== "one-time" && !ENDED_BOOKING.has(row.status)
    && visits.some(visit => visit.bookingId === row.id && visit.jobDate > today && visitActive(visit.bookingStatus)));
  if (schedule) manual.push(`They have a regular ${schedule.recurrence} schedule (${schedule.publicBookingNumber}). Check whether they want an extra cleaning, then use Book again.`);

  let draft: Awaited<ReturnType<typeof bookAgainDraft>>;
  try { draft = await bookAgainDraft(db, source.id, today); }
  catch { return { manual: [...manual, "The earlier booking could not be read. Use Book again in the Booking CRM."], warnings, plan: null }; }
  // One-time (owner, 2026-12-01). The customer's time when given (an exact arrival), else the same arrival as before.
  // A time that is one of the booking page's exact arrival windows keeps that window; any other time is booked as that time.
  const exact = (time: string) => { try { return createBookingArrivalPreference("exact", undefined, time); } catch { return null; } };
  const details = { ...draft.details, frequency: "one-time" as const,
    ...(request.newTime ? { requestedLocalTime: request.newTime, arrivalPreference: exact(request.newTime) } : {}) };
  const time = details.arrivalPreference?.startLocalTime ?? details.requestedLocalTime;
  const window = details.arrivalPreference && details.arrivalPreference.endLocalTime !== details.arrivalPreference.startLocalTime
    ? { start: details.arrivalPreference.startLocalTime, end: details.arrivalPreference.endLocalTime, label: details.arrivalPreference.mode === "preferred"
      ? details.arrivalPreference.period ?? "preferred" : details.arrivalPreference.mode === "flexible" ? "flexible" : "exact window" } : null;
  const base: Omit<BookAgainInput, "idempotencyKey"> = { sourceBookingId: source.id, requestedLocalDate: date, details, priceCents: null, expectedTotalCents: 0 };
  let input: Omit<BookAgainInput, "idempotencyKey">;
  try {
    // The price of their last cleaning, as the Book again button keeps it (the standard price when they are the same).
    const standard = bookAgainTotalCents(source, { ...base, idempotencyKey: "" });
    const custom = draft.priceCents !== standard ? draft.priceCents : null;
    input = { ...base, priceCents: custom, expectedTotalCents: bookAgainTotalCents(source, { ...base, priceCents: custom, idempotencyKey: "" }) };
  } catch { return { manual: [...manual, "The earlier booking's details can't be priced. Use Book again in the Booking CRM."], warnings, plan: null }; }
  if (date > today) try { businessLocalDateTimeToUtcMs(date, time, TIME_ZONE); } catch { manual.push("The time could not be read. Check it with the customer."); }

  // The same team, when it is still active (the conflict check for that day runs when the booking is made).
  let team = draft.team && draft.team.id !== null && draft.team.name ? { id: draft.team.id, name: draft.team.name } : null;
  if (team) {
    const [active] = await db.select({ id: schedulingTeams.id }).from(schedulingTeams)
      .where(and(eq(schedulingTeams.id, team.id), eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0))).limit(1);
    if (!active) { warnings.push(`${team.name} is no longer active: the booking goes on as Unassigned. Choose a team.`); team = null; }
  } else warnings.push("The earlier booking had no team: the booking goes on as Unassigned. Choose a team.");
  if (!draft.card) warnings.push("No saved card: the booking is made without one. Send the card link.");
  const extras = Object.entries(details.extras).map(([id, quantity]) => `${PUBLIC_BOOKING_PRICED_EXTRAS[id]?.label ?? id}${quantity > 1 ? ` × ${quantity}` : ""}`);
  return { manual, warnings, plan: {
    source: { bookingId: source.id, publicBookingNumber: source.publicBookingNumber,
      date: (() => { const past = visits.filter(visit => visit.bookingId === source.id && visitActive(visit.bookingStatus) && visit.jobDate <= today).map(visit => visit.jobDate).sort().at(-1);
        return past ?? source.requestedLocalDate; })(), time: /^([01]\d|2[0-3]):[0-5]\d$/.test(source.requestedLocalTime) ? source.requestedLocalTime : "08:30" }, input,
    preview: { sourceBookingId: source.id, sourcePublicBookingNumber: source.publicBookingNumber, date, time, arrivalWindow: window,
      serviceName: source.serviceName ?? null, address: details.address, bedrooms: details.bedrooms, bathrooms: details.bathrooms, extras,
      priceCents: input.expectedTotalCents, card: draft.card ? { brand: draft.card.brand, last4: draft.card.last4 } : null, team },
  } };
}

/** Makes the booking (once: the key is fixed per task and revision), with the same team when it has no known conflict that
 * day, and puts it on the schedule. Returns the new booking, its appointment and what was decided about the team. */
export async function makeBookAgain(db: Db, plan: BookAgainPlan, key: string, actor: { id: string; name: string }) {
  const agentId = /^[1-9]\d*$/.test(actor.id) ? Number(actor.id) : null;
  const made = await bookAgain(db, { ...plan.input, idempotencyKey: key }, { agentId, agentName: actor.name });
  let teamNote: string | null = null, team = plan.preview.team;
  if (team) {
    const { teamConflictsOn } = await import("./bookingAutopilot");
    const time = plan.preview.time;
    const conflicts = await teamConflictsOn(db, { teamId: team.id, teamName: team.name, date: plan.input.requestedLocalDate, leadflowTeam: true, jobId: null,
      serviceDateTime: new Date(businessLocalDateTimeToUtcMs(plan.input.requestedLocalDate, time, TIME_ZONE)).toISOString() });
    if (conflicts.length) { teamNote = `${conflicts[0]} The booking is Unassigned: choose a team.`; team = null; }
  }
  const { placeNativeBookingOnSchedule } = await import("../bookingLifecycleService");
  await db.transaction(async tx => {
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, made.bookingId)).limit(1).for("update");
    if (!booking) throw new Error("BOOK_AGAIN_BOOKING_MISSING");
    const [assigned] = await tx.select({ id: bookingAssignments.id }).from(bookingAssignments)
      .where(and(eq(bookingAssignments.bookingId, booking.id), eq(bookingAssignments.status, "assigned"))).limit(1);
    if (team && !assigned) {
      const now = new Date();
      await tx.insert(bookingAssignments).values({ bookingId: booking.id, teamId: team.id, teamName: team.name, status: "assigned",
        assignedByAgentId: agentId, assignedAt: now, createdAt: now, updatedAt: now });
      await tx.update(bookings).set({ assignmentStatus: "assigned", updatedAt: now }).where(eq(bookings.id, booking.id));
    }
    await placeNativeBookingOnSchedule(tx, booking.id);
  });
  const [visit] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, made.bookingId)).limit(1);
  const [assignment] = await db.select({ teamName: bookingAssignments.teamName }).from(bookingAssignments)
    .where(and(eq(bookingAssignments.bookingId, made.bookingId), eq(bookingAssignments.status, "assigned"))).limit(1);
  return { bookingId: made.bookingId, publicBookingNumber: made.publicBookingNumber, created: made.created, visit: visit ?? null,
    teamName: assignment?.teamName ?? null, teamNote: assignment ? null : teamNote ?? (plan.preview.team ? null : "No team: choose one.") };
}
